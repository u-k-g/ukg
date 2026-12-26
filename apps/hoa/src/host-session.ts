// Browser-hosted screen session: loads game-core.wasm, runs the RoomBridge on
// a fixed timer (independent of rAF so hidden tabs keep simulating), relays
// via room Durable Object WebSocket, and negotiates per-phone WebRTC
// DataChannel links for direct P2P gameplay traffic.

import { DEFAULT_LAYOUTS_URL, DEFAULT_WASM_URL } from "./asset-urls";
import { RoomBridge } from "./room-bridge";
import { PeerLink, type PeerLinkState } from "./webrtc-link";
import { loadWasmGameCore, seedForRoom, type WasmGameCore } from "./wasm-core";
import type { LiveFrame } from "./frame-state";
import type { ConnStatus } from "./net";
import type { ServerMsg } from "./protocol";
import { ReliableCtrlReceiver } from "./reliable-ctrl";
import {
  OP_PEER_JOIN,
  OP_PEER_LEAVE,
  OP_RELAY_FROM,
  OP_REPLACED,
  OP_RTC_SIGNAL,
  OP_INIT,
  decodeClientMsg,
  decodeDoInit,
  decodePeerEvent,
  decodeRelayWithId,
  decodeRtcSignal,
  encodeClientMsg,
  encodeCtrlAck,
  encodeRelayAll,
  encodeRelayTo,
  encodeRtcSignal,
  encodeServerMsg,
  toBytes,
} from "./wire";

export const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 5;
export const RTC_START_REPLACE_AGE_MS = 3000;
const BG_SIM_INTERVAL_MS = 50;
const LINK_TICK_INTERVAL_MS = 100;
const HOST_MAX_STEPS = 2;
const CLIENT_KEY_RE = /^[A-Za-z0-9_-]{4,64}$/;

/** Application close code used by HoaRoom when a newer screen replaces this one. */
export const REPLACED_CLOSE_CODE = 4001;

export function generateRoomCode(random: () => number = Math.random): string {
  let out = "";
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    const raw = random();
    const r = Number.isFinite(raw) ? raw : 0;
    const idx = Math.min(
      ROOM_ALPHABET.length - 1,
      Math.max(0, Math.floor(r * ROOM_ALPHABET.length)),
    );
    out += ROOM_ALPHABET.charAt(idx);
  }
  return out;
}

/** Returns a sanitized uppercase room code, or null when invalid. */
export function normalizeRoomCode(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9]{4,12}$/.test(trimmed)) return trimmed.toUpperCase();
  return null;
}

export function chooseRoomCode(search: string, random: () => number = Math.random): string {
  try {
    const params = new URLSearchParams(search);
    const existing = normalizeRoomCode(params.get("room"));
    if (existing) return existing;
  } catch {
    // ignore malformed query strings
  }
  return generateRoomCode(random);
}

/** Rebuilds a query string with room=<CODE>, preserving other params. */
export function withRoomParam(search: string, room: string): string {
  const params = new URLSearchParams(search);
  params.set("room", room);
  const query = params.toString();
  return query ? `?${query}` : "";
}

function applyRoomToAddressBar(room: string): void {
  try {
    if (typeof window === "undefined") return;
    if (!window.history || typeof window.history.replaceState !== "function") return;
    const { pathname, search, hash } = window.location;
    const nextSearch = withRoomParam(search, room);
    window.history.replaceState(null, "", `${pathname}${nextSearch}${hash}`);
  } catch {
    // URL updates can fail in sandboxed frames; room code still works.
  }
}

/** Validates a phone-supplied stable client key; returns null when unusable. */
export function normalizeClientKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim();
  return CLIENT_KEY_RE.test(key) ? key : null;
}

/** True when a screen WS close means another tab took over hosting. */
export function isReplacedClose(code: number, reason: string, replacedFlag = false): boolean {
  return replacedFlag || code === REPLACED_CLOSE_CODE || reason === "replaced";
}

/**
 * Whether a host should accept an rtc-start and (re)create the PeerLink:
 * ignore while open, ignore fresh connecting links, allow retry once
 * connecting is stale (>3s) or failed/closed.
 */
export function shouldAcceptRtcStart(state: PeerLinkState | undefined, ageMs: number): boolean {
  if (state === undefined || state === "new" || state === "failed" || state === "closed") {
    return true;
  }
  if (state === "open") return false;
  return ageMs > RTC_START_REPLACE_AGE_MS;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export interface HostSessionOptions {
  /** Explicit room override; otherwise resolved from ?room= or generated. */
  room?: string;
  publicOrigin?: string;
  /** Local screen message sink (welcome/lobby/legacy snapshot). */
  onMessage: (msg: ServerMsg) => void;
  /** Zero-copy binary frame sink (avoids per-frame JSON snapshots). */
  onBinaryFrame?: (frame: LiveFrame) => void;
  /** When true, caller drives visible frames via stepFrame() in its single unified rAF loop. */
  externalRaf?: boolean;
  onStatus?: (status: ConnStatus) => void;
  /** Called when hosting is taken over by another tab (true) or reclaimed. */
  onReplaced?: (replaced: boolean) => void;
  wasmUrl?: string;
  layoutsUrl?: string;
  /** Optional hook receiving the fetched layouts.bin bytes (seeds PreviewLoader with zero duplicate fetch). */
  onLayoutsBin?: (bytes: Uint8Array) => void;
}

export interface HostLinkStats {
  p2pCount: number;
  wsCount: number;
  peerStates: Record<string, string>;
  peerRtts: Record<string, number | null>;
  p2pAimReceived: number;
  p2pCtrlReceived: number;
  ctrlForwarded: number;
  ctrlDuplicates: number;
}

export class HostSession {
  private readonly opts: HostSessionOptions;
  private readonly room: string;
  private readonly publicOrigin: string;

  private core: WasmGameCore | null = null;
  private bridge: RoomBridge | null = null;
  private ws: WebSocket | null = null;
  /** Socket id -> PeerLink (signaling is routed by DO socket id). */
  private readonly links = new Map<string, PeerLink>();
  /** Logical clientKey -> open/bound PeerLink (bound by phone __attach). */
  private readonly keyToLink = new Map<string, PeerLink>();
  /** PeerLink -> logical clientKey (bound by phone __attach). */
  private readonly linkKey = new Map<PeerLink, string>();
  /** DO socket id -> logical clientKey (learned from hello.clientKey). */
  private readonly socketToKey = new Map<string, string>();
  /** Logical clientKey -> latest DO socket id (WS route). */
  private readonly keyToSocket = new Map<string, string>();
  /** Live WS controller socket ids. */
  private readonly peers = new Set<string>();
  private readonly ctrlReceiver = new ReliableCtrlReceiver();
  private p2pAimReceived = 0;
  private p2pCtrlReceived = 0;
  private ctrlForwarded = 0;
  private ctrlDuplicates = 0;

  private status: ConnStatus | null = null;
  private closed = false;
  private replaced = false;
  private initPromise: Promise<void> | null = null;
  private simTimer: number | null = null;
  private simRaf: number | null = null;
  private lastFrameMs = 0;
  private lastLinkTickMs = 0;
  private attempt = 0;
  private retryTimer: number | null = null;
  private pageHideHandler: (() => void) | null = null;
  private visHandler: (() => void) | null = null;

  constructor(opts: HostSessionOptions) {
    this.opts = opts;
    const explicit = normalizeRoomCode(opts.room);
    if (explicit) {
      this.room = explicit;
    } else {
      const search = typeof location !== "undefined" ? location.search : "";
      this.room = chooseRoomCode(search);
    }
    applyRoomToAddressBar(this.room);
    this.publicOrigin =
      opts.publicOrigin ??
      (typeof location !== "undefined" ? location.origin : "https://hoa.ukg.one");
    this.setStatus("connecting");
  }

  getRoomCode(): string {
    return this.room;
  }

  getBridge(): RoomBridge | null {
    return this.bridge;
  }

  /** Whether the big screen can send local aim/action input right now. */
  canLocalControl(): boolean {
    return this.bridge?.canLocalControl() ?? false;
  }

  canLocalAim(): boolean {
    return this.canLocalControl();
  }

  getCore(): WasmGameCore | null {
    return this.core;
  }

  isReplaced(): boolean {
    return this.replaced;
  }

  getLinkStats(): HostLinkStats {
    const peerStates: Record<string, string> = {};
    const peerRtts: Record<string, number | null> = {};
    const keys = new Set<string>();
    for (const socketId of this.peers) {
      keys.add(this.socketToKey.get(socketId) ?? socketId);
    }
    for (const key of this.keyToLink.keys()) keys.add(key);
    let p2pCount = 0;
    let wsCount = 0;
    for (const key of keys) {
      const link = this.keyToLink.get(key);
      if (!link) {
        peerStates[key] = "none";
        peerRtts[key] = null;
        wsCount++;
        continue;
      }
      peerStates[key] = link.getState();
      peerRtts[key] = link.getRttMs();
      if (link.isOpen()) p2pCount++;
      else wsCount++;
    }
    return {
      p2pCount,
      wsCount,
      peerStates,
      peerRtts,
      p2pAimReceived: this.p2pAimReceived,
      p2pCtrlReceived: this.p2pCtrlReceived,
      ctrlForwarded: this.ctrlForwarded,
      ctrlDuplicates: this.ctrlDuplicates,
    };
  }

  async init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInit();
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    this.setStatus("connecting");
    let core: WasmGameCore | null = null;
    try {
      core = await loadWasmGameCore(this.opts.wasmUrl ?? DEFAULT_WASM_URL, {
        seed: seedForRoom(this.room),
      });
      if (this.closed) {
        core.close();
        return;
      }
      await this.loadLayouts(core);
      if (this.closed) {
        core.close();
        return;
      }
      this.core = core;
      this.bridge = new RoomBridge({
        core,
        opts: {
          room: this.room,
          publicOrigin: this.publicOrigin,
          maxSteps: HOST_MAX_STEPS,
          skipIdleSnapshots: true,
          binaryFrames: Boolean(this.opts.onBinaryFrame),
        },
        callbacks: {
          onToClient: (id, msg) => this.sendToController(id, msg),
          onToAllClients: (msg) => this.sendToAllControllers(msg),
          onLocalScreen: (msg) => this.opts.onMessage(msg as unknown as ServerMsg),
          onBinaryFrame: this.opts.onBinaryFrame,
        },
      });
      this.opts.onMessage({
        t: "welcome",
        id: "screen",
        role: "screen",
        room: this.room,
        master: false,
      });
      this.installPageHide();
      this.connectWs();
      this.startLoop();
    } catch (err) {
      const handle = this.core ?? core;
      this.core = null;
      if (handle) {
        try {
          handle.close();
        } catch {
          // ignore close failure while reporting the init error
        }
      }
      console.error("THE HOA: Blood WASM failed to load", err);
      this.showFatalError(err);
      this.setStatus("closed");
    }
  }

  private async loadLayouts(core: WasmGameCore): Promise<void> {
    try {
      const res = await fetch(this.opts.layoutsUrl ?? DEFAULT_LAYOUTS_URL);
      if (!res.ok) {
        console.warn(`THE HOA: layouts.bin HTTP ${res.status}`);
        return;
      }
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (bytes.byteLength === 0) return;
      try {
        core.loadLayoutsBin(bytes);
        this.opts.onLayoutsBin?.(bytes);
      } catch (err) {
        console.warn("THE HOA: core.loadLayoutsBin failed", err);
      }
    } catch (err) {
      console.warn("THE HOA: layouts.bin failed to load", err);
    }
  }

  private showFatalError(err: unknown): void {
    const detail = err instanceof Error ? err.message : String(err);
    try {
      if (typeof document === "undefined") return;
      let el = document.getElementById("host-error");
      if (!el) {
        el = document.createElement("div");
        el.id = "host-error";
        el.className = "host-error";
        el.setAttribute("role", "alert");
        document.body.appendChild(el);
      }
      el.textContent = `Blood WASM failed to load — ${detail}`;
    } catch {
      // ignore DOM errors
    }
  }

  private installPageHide(): void {
    if (typeof window === "undefined" || this.pageHideHandler) return;
    this.pageHideHandler = () => this.close();
    window.addEventListener("pagehide", this.pageHideHandler);
  }

  private setStatus(status: ConnStatus): void {
    if (this.status === status) return;
    this.status = status;
    try {
      this.opts.onStatus?.(status);
    } catch {
      // status UI errors must not break the session
    }
  }

  private notifyReplaced(replaced: boolean): void {
    try {
      this.opts.onReplaced?.(replaced);
    } catch {
      // replacement UI errors must not break the session
    }
  }

  // ---------- Screen WebSocket to Durable Object ----------

  private connectWs(): void {
    if (this.closed || this.replaced) return;
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    const url = `${proto}${location.host}/api/ws?room=${encodeURIComponent(this.room)}&role=screen`;
    this.setStatus(this.attempt === 0 ? "connecting" : "reconnecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    try {
      ws.binaryType = "arraybuffer";
    } catch {
      // Fake test WebSocket may omit binaryType.
    }
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.setStatus("open");
      this.sendWsBytes(encodeClientMsg({ t: "hello", role: "screen", room: this.room }));
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      const data = ev.data;
      if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return;
      this.handleWsBytes(toBytes(data as ArrayBuffer | ArrayBufferView));
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.closed) return;
      const code = typeof ev?.code === "number" ? ev.code : 0;
      const reason = typeof ev?.reason === "string" ? ev.reason : "";
      if (isReplacedClose(code, reason, this.replaced)) {
        this.markReplaced();
        return;
      }
      this.setStatus("reconnecting");
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      // onclose handles retry
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.replaced || this.retryTimer !== null) return;
    const delay = Math.min(3000, 500 * Math.pow(2, Math.min(this.attempt, 4)));
    this.attempt++;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.connectWs();
    }, delay);
  }

  private sendWsBytes(bytes: Uint8Array): boolean {
    if (bytes.byteLength === 0) return false;
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(bytes as unknown as ArrayBufferView<ArrayBuffer>);
      return true;
    } catch {
      return false;
    }
  }

  private sendRelayTo(socketId: string, inner: Uint8Array): boolean {
    if (inner.byteLength === 0) return false;
    return this.sendWsBytes(encodeRelayTo(socketId, inner));
  }

  private sendRelayAll(inner: Uint8Array): boolean {
    if (inner.byteLength === 0) return false;
    return this.sendWsBytes(encodeRelayAll(inner));
  }

  /** Another tab took over hosting: stop simulating and never auto-reconnect. */
  private markReplaced(): void {
    if (this.closed) return;
    const changed = !this.replaced;
    this.replaced = true;
    this.stopSim();
    this.closeAllLinks();
    this.peers.clear();
    this.socketToKey.clear();
    this.keyToSocket.clear();
    if (this.retryTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        ws.close(REPLACED_CLOSE_CODE, "replaced");
      } catch {
        // ignore
      }
    }
    this.setStatus("replaced");
    if (changed) this.notifyReplaced(true);
  }

  /** User clicked "Take back hosting": clear replaced state and reconnect. */
  takeOver(): void {
    if (this.closed || !this.replaced) return;
    this.replaced = false;
    this.attempt = 0;
    this.notifyReplaced(false);
    this.connectWs();
    this.startLoop();
  }

  private closeAllLinks(): void {
    for (const link of this.links.values()) {
      try {
        link.close();
      } catch {
        // ignore
      }
    }
    this.links.clear();
    this.keyToLink.clear();
    this.linkKey.clear();
  }

  private removeLink(link: PeerLink): void {
    for (const [socketId, l] of this.links) {
      if (l === link) this.links.delete(socketId);
    }
    this.linkKey.delete(link);
    for (const [key, l] of this.keyToLink) {
      if (l === link) this.keyToLink.delete(key);
    }
    try {
      link.close();
    } catch {
      // ignore
    }
  }

  private handleWsBytes(bytes: Uint8Array): void {
    if (bytes.byteLength < 1) return;
    const op = bytes[0]!;

    if (op === OP_REPLACED) {
      this.markReplaced();
      return;
    }
    if (op === OP_INIT) {
      const init = decodeDoInit(bytes);
      if (!init) return;
      const present = new Set(init.controllers);
      const currentPeers = Array.from(this.peers);
      for (const peer of currentPeers) {
        if (!present.has(peer)) this.dropPeer(peer);
      }
      for (const id of init.controllers) this.addPeer(id);
      return;
    }
    if (op === OP_PEER_JOIN) {
      const id = decodePeerEvent(bytes);
      if (id) this.addPeer(id);
      return;
    }
    if (op === OP_PEER_LEAVE) {
      const id = decodePeerEvent(bytes);
      if (id) this.dropPeer(id);
      return;
    }
    if (op === OP_RELAY_FROM) {
      const rel = decodeRelayWithId(bytes);
      if (!rel || rel.inner.byteLength < 1) return;
      if (rel.inner[0] === OP_RTC_SIGNAL) {
        const sig = decodeRtcSignal(rel.inner);
        if (sig) this.handleFromPeer(rel.id, sig);
        return;
      }
      const msg = decodeClientMsg(rel.inner);
      if (msg) this.handleFromPeer(rel.id, msg);
    }
  }

  private addPeer(socketId: string): void {
    this.peers.add(socketId);
    const key = this.socketToKey.get(socketId) ?? socketId;
    this.bridge?.handlePeerJoin(key);
  }

  private dropPeer(socketId: string): void {
    const had = this.peers.delete(socketId);
    const clientKey = this.socketToKey.get(socketId);
    const link = this.links.get(socketId);
    const boundLink = clientKey ? this.keyToLink.get(clientKey) : undefined;

    // A newer WS already reattached this clientKey; just tidy the old route.
    if (
      clientKey &&
      this.keyToSocket.has(clientKey) &&
      this.keyToSocket.get(clientKey) !== socketId
    ) {
      if (link) this.removeLink(link);
      return;
    }

    // Brief WS blip while the phone's P2P link is still open: keep the peer
    // and its link bound; the reattached WS will update keyToSocket via hello.
    if (clientKey && boundLink && boundLink.isOpen()) {
      if (this.keyToSocket.get(clientKey) === socketId) this.keyToSocket.delete(clientKey);
      return;
    }

    if (clientKey) {
      this.socketToKey.delete(socketId);
      if (this.keyToSocket.get(clientKey) === socketId) this.keyToSocket.delete(clientKey);
    }
    if (link) this.removeLink(link);
    const logicalKey = clientKey ?? socketId;
    if (had || link || clientKey) this.bridge?.handlePeerLeave(logicalKey);
  }

  private bindClientKeyFromHello(socketId: string, data: Record<string, unknown>): string {
    const key = normalizeClientKey(data.clientKey);
    if (!key) return this.socketToKey.get(socketId) ?? socketId;
    const prev = this.socketToKey.get(socketId);
    if (prev && prev !== key) {
      if (this.keyToSocket.get(prev) === socketId) this.keyToSocket.delete(prev);
    }
    // If this client reattached on a new WS socket after a brief blip, move
    // its preserved P2P link's signaling/tick route to the new socket.
    for (const [oldSocket, oldKey] of this.socketToKey) {
      if (oldKey !== key || oldSocket === socketId) continue;
      this.socketToKey.delete(oldSocket);
      const oldLink = this.links.get(oldSocket);
      if (oldLink) {
        this.links.delete(oldSocket);
        if (!this.links.has(socketId)) this.links.set(socketId, oldLink);
        this.linkKey.set(oldLink, key);
      }
    }
    this.socketToKey.set(socketId, key);
    this.keyToSocket.set(key, socketId);
    return key;
  }

  private handleFromPeer(socketId: string, data: Record<string, unknown>): void {
    if (!this.peers.has(socketId)) this.addPeer(socketId);
    const t = typeof data.t === "string" ? data.t : "";

    if (t === "hello") {
      this.bindClientKeyFromHello(socketId, data);
      this.handleIncomingPeerMessage(socketId, data, null);
      return;
    }
    if (t === "rtc-start") {
      const existing = this.links.get(socketId);
      if (existing) {
        const state = existing.getState();
        const startedAt = existing.getStartedAtMs();
        const ageMs = startedAt === null ? Number.POSITIVE_INFINITY : nowMs() - startedAt;
        if (!shouldAcceptRtcStart(state, ageMs)) return;
        this.removeLink(existing);
      }
      this.startHostLink(socketId);
      return;
    }
    if (t === "rtc-answer" || t === "rtc-ice") {
      const link = this.links.get(socketId);
      if (link) void link.handleSignal(data).catch(() => {});
      return;
    }
    if (t.startsWith("rtc-")) return;
    if (t === "__attach") return; // P2P-only transport binding
    this.handleIncomingPeerMessage(socketId, data, null);
  }

  private bindP2PKey(socketId: string, link: PeerLink, data: Record<string, unknown>): void {
    const key = normalizeClientKey(data.clientKey);
    if (!key) return;
    const oldKey = this.linkKey.get(link);
    if (oldKey && oldKey !== key && this.keyToLink.get(oldKey) === link) {
      this.keyToLink.delete(oldKey);
    }
    const existing = this.keyToLink.get(key);
    if (existing && existing !== link) this.removeLink(existing);
    this.linkKey.set(link, key);
    this.keyToLink.set(key, link);
    if (!this.socketToKey.has(socketId)) {
      this.socketToKey.set(socketId, key);
      this.keyToSocket.set(key, socketId);
    }
  }

  private handleIncomingPeerMessage(
    socketId: string,
    data: Record<string, unknown>,
    fromLink: PeerLink | null,
  ): void {
    const key =
      (fromLink ? this.linkKey.get(fromLink) : undefined) ??
      this.socketToKey.get(socketId) ??
      socketId;

    if (typeof data.msgId === "string") {
      const msgId = data.msgId;
      let acked = false;
      if (fromLink && fromLink.isOpen()) acked = fromLink.sendCtrlBytes(encodeCtrlAck(msgId));
      if (!acked) this.sendRelayTo(socketId, encodeCtrlAck(msgId));
      if (!this.ctrlReceiver.accept(key, msgId)) {
        this.ctrlDuplicates++;
        return;
      }
      this.ctrlForwarded++;
    }

    this.bridge?.handleClientMessage(key, data);
  }

  private startHostLink(socketId: string): void {
    let link: PeerLink | null = null;
    let prevState: PeerLinkState = "new";
    const peer = new PeerLink({
      role: "host",
      sendSignal: (sig) => {
        const ok = this.sendRelayTo(socketId, encodeRtcSignal(sig));
        if (!ok) link?.fail();
      },
      onGameMessage: (msg, channel) => {
        const l = link;
        if (!l) return;
        const t = typeof msg.t === "string" ? msg.t : "";
        if (t === "__attach") {
          this.bindP2PKey(socketId, l, msg);
          return;
        }
        if (channel === "aim") this.p2pAimReceived++;
        else this.p2pCtrlReceived++;
        this.handleIncomingPeerMessage(socketId, msg, l);
      },
      onStateChange: (state) => {
        const l = link;
        if (!l) return;
        const key = this.linkKey.get(l) ?? this.socketToKey.get(socketId) ?? socketId;
        if ((prevState === "open" && state !== "open") || state === "open") {
          this.bridge?.resyncPeer(key);
        }
        prevState = state;
        if (state === "failed" || state === "closed") {
          const wasBound = this.keyToLink.get(key) === l;
          if (wasBound) {
            this.keyToLink.delete(key);
            this.linkKey.delete(l);
          }
          // If there is no live WS route either, let RoomBridge's grace
          // window decide when to remove the player.
          const wsAlive = this.keyToSocket.has(key) || this.peers.has(key);
          if (!wsAlive) this.bridge?.handlePeerLeave(key);
        }
      },
    });
    link = peer;
    this.links.set(socketId, peer);
    void peer.startOffer().catch(() => {
      // Failure keeps the WS relay path active.
    });
  }

  private sendToController(key: string, msg: Record<string, unknown>): void {
    const t = typeof msg.t === "string" ? msg.t : "";
    const bytes = encodeServerMsg(msg, true);
    if (bytes.byteLength === 0) return;
    const link = this.keyToLink.get(key);
    if (link && link.isOpen() && t !== "lobby") {
      if (link.sendCtrlBytes(bytes)) return;
    }
    const target = this.keyToSocket.get(key) ?? (this.peers.has(key) ? key : null);
    if (target !== null) this.sendRelayTo(target, bytes);
  }

  private sendToAllControllers(msg: Record<string, unknown>): void {
    // Skip WS serialization/broadcast when no remote phones are connected (e.g. Pass & Play).
    if (this.peers.size === 0) return;
    // Lobby broadcasts stay on the reliable WS relay (tiny + infrequent).
    this.sendRelayAll(encodeServerMsg(msg));
  }

  // ---------- Local UI send API ----------

  sendLocal(msg: Record<string, unknown>): boolean {
    if (this.closed || this.replaced || !this.bridge) return false;
    this.bridge.handleLocalScreenMessage(msg);
    const t = typeof msg.t === "string" ? msg.t : "";
    // Immediate feedback for discrete action/match controls; drag `aim` updates are
    // picked up once per unified rAF right before rendering (no double flush).
    if (
      t === "trigger" ||
      t === "kamikaze" ||
      t === "pause" ||
      t === "start_pass" ||
      t === "next_round" ||
      t === "quit_match"
    ) {
      this.bridge.flushSnapshot();
    }
    return true;
  }

  /** Advance simulation + peer links once from an external unified rAF loop. */
  stepFrame(now: number): void {
    if (this.closed || this.replaced || !this.bridge) return;
    if (this.lastFrameMs === 0) {
      this.lastFrameMs = now;
      this.lastLinkTickMs = now;
    }
    this.stepSimulation(now);
  }

  // ---------- Simulation loop (unified rAF when visible, fallback timer when hidden) ----------

  private stepSimulation(now: number): void {
    if (this.closed || this.replaced) return;
    const dt = Math.max(0, (now - this.lastFrameMs) / 1000);
    this.lastFrameMs = now;
    if (this.bridge) {
      try {
        this.bridge.tickFrame(dt);
      } catch (err) {
        console.error("THE HOA: tickFrame failed", err);
      }
    }
    if (this.links.size > 0 && now - this.lastLinkTickMs >= LINK_TICK_INTERVAL_MS) {
      this.lastLinkTickMs = now;
      for (const link of this.links.values()) {
        try {
          link.tick(now);
        } catch {
          // ignore link tick errors
        }
      }
    }
  }

  private scheduleLoop(): void {
    if (this.closed || this.replaced) return;
    if (typeof window === "undefined") return;
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (!hidden && typeof window.requestAnimationFrame === "function") {
      if (this.simTimer !== null) {
        window.clearInterval(this.simTimer);
        this.simTimer = null;
      }
      if (this.opts.externalRaf) {
        if (this.simRaf !== null && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(this.simRaf);
          this.simRaf = null;
        }
        return;
      }
      if (this.simRaf === null) {
        const onRaf = (): void => {
          this.simRaf = null;
          if (this.closed || this.replaced) return;
          this.stepSimulation(performance.now());
          this.scheduleLoop();
        };
        this.simRaf = window.requestAnimationFrame(onRaf);
      }
    } else if (typeof window.setInterval === "function") {
      if (this.simRaf !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(this.simRaf);
        this.simRaf = null;
      }
      if (this.simTimer === null) {
        this.simTimer = window.setInterval(() => {
          this.stepSimulation(performance.now());
        }, BG_SIM_INTERVAL_MS);
      }
    }
  }

  private startLoop(): void {
    if (typeof window === "undefined") return;
    if (this.simTimer !== null || this.simRaf !== null) return;
    this.lastFrameMs = performance.now();
    this.lastLinkTickMs = this.lastFrameMs;
    if (typeof document !== "undefined" && !this.visHandler) {
      this.visHandler = () => {
        if (this.closed || this.replaced) return;
        this.lastFrameMs = performance.now();
        this.scheduleLoop();
      };
      document.addEventListener("visibilitychange", this.visHandler);
    }
    // Emit initial lobby/snapshot promptly on startup before waiting for first rAF.
    this.stepSimulation(this.lastFrameMs);
    this.scheduleLoop();
  }

  private stopSim(): void {
    if (typeof window !== "undefined") {
      if (this.simRaf !== null && typeof window.cancelAnimationFrame === "function") {
        try {
          window.cancelAnimationFrame(this.simRaf);
        } catch {
          // ignore
        }
        this.simRaf = null;
      }
      if (this.simTimer !== null) {
        try {
          window.clearInterval(this.simTimer);
        } catch {
          // ignore
        }
        this.simTimer = null;
      }
    }
    if (this.visHandler && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.visHandler);
      this.visHandler = null;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopSim();
    if (this.retryTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.pageHideHandler && typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.pageHideHandler);
      this.pageHideHandler = null;
    }
    this.closeAllLinks();
    this.peers.clear();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        ws.close();
      } catch {
        // ignore
      }
    }
    const core = this.core;
    this.core = null;
    if (core) {
      try {
        core.close();
      } catch {
        // ignore
      }
    }
    this.bridge = null;
    this.setStatus("closed");
  }
}

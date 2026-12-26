// WebSocket transport with reconnect/backoff, WebRTC DataChannel upgrade for
// phone controllers, reliable ctrl delivery (ack/retry), and offline fixtures.

import { ROOM_DEFAULT, type ClientMsg, type ServerMsg } from "./protocol";
import { parseBloodParam } from "./blood-core";
import { PeerLink } from "./webrtc-link";
import { CTRL_ACK_TYPE, ReliableCtrlSender } from "./reliable-ctrl";
import {
  OP_PING,
  OP_RTC_SIGNAL,
  decodeRtcSignal,
  decodeServerMsg,
  encodeAimScratch,
  encodeAttach,
  encodeClientMsg,
  encodeCtrlEnvelope,
  encodePingScratch,
  encodeRtcSignal,
  toBytes,
} from "./wire";

export type ConnStatus = "connecting" | "open" | "reconnecting" | "fixture" | "closed" | "replaced";

export type HostPresence = "online" | "waiting" | "offline";

export interface NetLinkStatus {
  transport: "p2p" | "cloud";
  rttMs: number | null;
}

export interface OutgoingEnvelope {
  transport: "ws" | "aim" | "ctrl";
  message: Record<string, unknown>;
}

export interface NetOptions {
  role: "screen" | "controller";
  room: string;
  name?: string;
  fixture?: ServerMsg[] | null;
  onMessage: (msg: ServerMsg) => void;
  onStatus?: (status: ConnStatus) => void;
  onFixture?: () => void;
  /** Controller only: host presence from __waiting_host / __host_offline / traffic. */
  onHostStatus?: (presence: HostPresence) => void;
  /** Controller only: active route (P2P DataChannel vs Cloud WS) and RTT. */
  onLinkStatus?: (status: NetLinkStatus) => void;
}

export const CLIENT_KEY_STORAGE = "hoa_client_key";
export const SEQ_STORAGE = "hoa_seq";
export const MAX_VALID_RTT_MS = 1500;
export const WS_PING_INTERVAL_MS = 1000;
export const WS_PING_IDLE_P2P_INTERVAL_MS = 15_000;
export const RTC_RETRY_DELAY_MS = 1500;
export const RTC_RETRY_MIN_INTERVAL_MS = 4000;

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultSessionStorage(): KeyValueStorage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function normalizeRoomCodeParam(raw: string | null | undefined): string {
  if (typeof raw !== "string") return ROOM_DEFAULT;
  const trimmed = raw.trim().toUpperCase();
  if (/^[A-Z0-9]{4,12}$/.test(trimmed)) return trimmed;
  return ROOM_DEFAULT;
}

export function getRtcEnabled(search?: string): boolean {
  try {
    const q =
      search !== undefined ? search : typeof location !== "undefined" ? location.search : "";
    return new URLSearchParams(q).get("rtc") !== "off";
  } catch {
    return true;
  }
}

export function makeSessionPrefix(random: () => number = Math.random): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < 8; i++) {
    const raw = random();
    const r = Number.isFinite(raw) ? raw : 0;
    const idx = Math.min(chars.length - 1, Math.max(0, Math.floor(r * chars.length)));
    out += chars.charAt(idx);
  }
  return out;
}

export function webRtcAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof location !== "undefined" &&
    typeof WebSocket !== "undefined" &&
    typeof RTCPeerConnection === "function"
  );
}

export function generateClientKey(uuid?: () => string): string {
  let raw = "";
  try {
    const fn = uuid ?? (() => crypto.randomUUID());
    raw = fn();
  } catch {
    raw = "";
  }
  const clean = String(raw || "")
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 24);
  if (clean.length >= 8) return `k_${clean}`;
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "k_";
  for (let i = 0; i < 24; i++) {
    const r = Math.random();
    out += chars.charAt(Math.min(chars.length - 1, Math.max(0, Math.floor(r * chars.length))));
  }
  return out;
}

/** Stable per-tab controller key persisted in sessionStorage (fallback: memory). */
export function loadOrCreateClientKey(
  storage: KeyValueStorage | null = defaultSessionStorage(),
  uuid?: () => string,
): string {
  try {
    const existing = storage?.getItem(CLIENT_KEY_STORAGE);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
  } catch {
    // storage access can throw in sandboxed frames
  }
  const key = generateClientKey(uuid);
  try {
    storage?.setItem(CLIENT_KEY_STORAGE, key);
  } catch {
    // ignore storage write failures; key remains stable in this page
  }
  return key;
}

/** Monotonic sequence counter persisted across reloads/reconnects. */
export class SeqCounter {
  private value: number;
  private readonly storage: KeyValueStorage | null;

  constructor(storage: KeyValueStorage | null = defaultSessionStorage()) {
    this.storage = storage;
    this.value = 0;
    try {
      const raw = storage?.getItem(SEQ_STORAGE) ?? "";
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed > 0) this.value = parsed;
    } catch {
      this.value = 0;
    }
  }

  next(): number {
    this.value += 1;
    try {
      this.storage?.setItem(SEQ_STORAGE, String(this.value));
    } catch {
      // keep in-memory monotonic value if storage is unavailable
    }
    return this.value;
  }

  peek(): number {
    return this.value;
  }
}

/** Validate a pong sample: matching ping ts, non-negative, not a stale outlier. */
export function evaluatePong(
  msg: Record<string, unknown>,
  lastPingTs: number | null,
  now: number,
): number | null {
  if (typeof msg.ts !== "number" || !Number.isFinite(msg.ts)) return null;
  if (lastPingTs === null || msg.ts !== lastPingTs) return null;
  const sample = now - msg.ts;
  if (!Number.isFinite(sample) || sample < 0 || sample > MAX_VALID_RTT_MS) return null;
  return sample;
}

/** Rolling median of the last 3 valid WS RTT samples (rejects outliers). */
export class RttTracker {
  private samples: number[] = [];

  push(sample: number): number | null {
    if (!Number.isFinite(sample) || sample < 0 || sample > MAX_VALID_RTT_MS) {
      return this.current();
    }
    this.samples.push(sample);
    if (this.samples.length > 3) this.samples.splice(0, this.samples.length - 3);
    return this.current();
  }

  current(): number | null {
    const n = this.samples.length;
    if (n === 0) return null;
    const sorted = [...this.samples].sort((a, b) => a - b);
    if (n % 2 === 1) return sorted[(n - 1) / 2]!;
    return (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
  }

  reset(): void {
    this.samples = [];
  }
}

/**
 * Pure send decision for phone -> host messages:
 * - ping / rtc-* / internal or pre-stamped messages always go via WS unchanged
 * - aim attaches seq and prefers unreliable aim DataChannel when open
 * - all other ctrl messages attach msgId and prefer reliable ctrl DataChannel
 */
export function chooseOutgoingEnvelope(
  msg: Record<string, unknown>,
  seq: number,
  msgId: string,
  p2pOpen: boolean,
): OutgoingEnvelope {
  const t = typeof msg.t === "string" ? msg.t : "";
  if (
    t === "ping" ||
    t.startsWith("rtc-") ||
    t.startsWith("__") ||
    "seq" in msg ||
    "msgId" in msg
  ) {
    return { transport: "ws", message: msg };
  }
  if (t === "aim") {
    return { transport: p2pOpen ? "aim" : "ws", message: { ...msg, seq } };
  }
  return { transport: p2pOpen ? "ctrl" : "ws", message: { ...msg, msgId } };
}

export class Net {
  private opts: NetOptions;
  private room: string;
  private ws: WebSocket | null = null;
  private attempt = 0;
  private retryTimer: number | null = null;
  private closed = false;
  status: ConnStatus = "connecting";

  // Controller identity + reliable delivery.
  private readonly clientKey: string;
  private readonly seqCounter: SeqCounter;
  private readonly sessionPrefix = makeSessionPrefix();
  private readonly reliableSender = new ReliableCtrlSender();
  private readonly rtt = new RttTracker();

  // Controller P2P + envelope state.
  private peerLink: PeerLink | null = null;
  private linkTicker: number | null = null;
  private storedHello: ClientMsg | null = null;
  private wsRttMs: number | null = null;
  private lastPingTs: number | null = null;
  private lastWsPingAt = 0;
  private dropAcksRemaining = 0;
  private rtcRetryTimer: number | null = null;
  private lastRtcRetryAt = 0;
  private lastLinkStatus: NetLinkStatus | null = null;
  private hostPresence: HostPresence = "online";

  // Debug counters for E2E and diagnostics.
  private helloCount = 0;
  private rehelloCount = 0;
  private welcomeCount = 0;
  private wsConnects = 0;

  constructor(opts: NetOptions) {
    this.opts = opts;
    this.room = normalizeRoomCodeParam(opts.room);
    this.clientKey = loadOrCreateClientKey();
    this.seqCounter = new SeqCounter();
  }

  get isFixture(): boolean {
    return Array.isArray(this.opts.fixture);
  }

  getRoom(): string {
    return this.room;
  }

  getClientKey(): string {
    return this.clientKey;
  }

  getHostPresence(): HostPresence {
    return this.hostPresence;
  }

  getLinkStatus(): NetLinkStatus {
    return this.lastLinkStatus ?? { transport: "cloud", rttMs: this.wsRttMs };
  }

  /** Exposes the active phone WebRTC link for diagnostics/E2E failover tests. */
  getPeerLink(): PeerLink | null {
    return this.peerLink;
  }

  setName(name: string): void {
    this.opts = { ...this.opts, name };
    this.storedHello = this.buildHello();
  }

  isWsOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  pendingCtrlCount(): number {
    return this.reliableSender.pendingCount();
  }

  getDebugStats(): Record<string, unknown> {
    return {
      clientKey: this.clientKey,
      helloCount: this.helloCount,
      rehelloCount: this.rehelloCount,
      welcomeCount: this.welcomeCount,
      wsConnects: this.wsConnects,
      wsOpen: this.isWsOpen(),
      pendingCtrl: this.reliableSender.pendingCount(),
      seq: this.seqCounter.peek(),
    };
  }

  /** E2E helper: drop the underlying WS while keeping the P2P link alive. */
  debugDropWs(): void {
    const ws = this.ws;
    if (!ws) return;
    try {
      ws.close(4000, "debug-drop");
    } catch {
      // already closing
    }
  }

  /** E2E helper: simulate lost ACKs so the sender retransmits. */
  debugDropAcks(count = 1): void {
    this.dropAcksRemaining = Math.max(0, Math.floor(count));
  }

  start(): void {
    if (this.isFixture) {
      this.setStatus("fixture");
      for (const msg of this.opts.fixture ?? []) this.opts.onMessage(msg);
      this.opts.onFixture?.();
      return;
    }
    if (this.opts.role === "controller") this.startLinkTicker();
    this.connect();
  }

  private setStatus(s: ConnStatus): void {
    this.status = s;
    this.opts.onStatus?.(s);
  }

  private wsUrl(): string {
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    const role = this.opts.role === "screen" ? "screen" : "controller";
    return `${proto}${location.host}/api/ws?room=${encodeURIComponent(this.room)}&role=${role}`;
  }

  private buildHello(): ClientMsg {
    const hello: ClientMsg = { t: "hello", role: this.opts.role, room: this.room };
    if (this.opts.role === "controller") {
      if (this.opts.name) hello.name = this.opts.name;
      (hello as unknown as Record<string, unknown>).clientKey = this.clientKey;
    }
    return hello;
  }

  private sendStoredHello(): void {
    // Always rebuild so the latest name/clientKey are used on reconnects.
    this.storedHello = this.buildHello();
    const wire = this.storedHello as unknown as Record<string, unknown>;
    if (this.sendRawWs(wire)) this.helloCount++;
  }

  private connect(): void {
    if (this.closed) return;
    this.setStatus(this.attempt === 0 ? "connecting" : "reconnecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.wsUrl());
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
      this.wsConnects++;
      this.setStatus("open");
      this.rtt.reset();
      this.lastPingTs = null;
      this.sendStoredHello();
      if (this.opts.role === "controller") {
        this.sendWsPing();
        // Never tear down a working P2P link just because WS reconnected:
        // keep carrying gameplay over P2P while WS is back for signaling.
        const linkState = this.peerLink?.getState();
        if (
          !this.peerLink ||
          linkState === "new" ||
          linkState === "failed" ||
          linkState === "closed"
        ) {
          this.ensureRtcLink();
          if (this.peerLink) this.sendRawWs({ t: "rtc-start" });
        } else if (linkState === "open") {
          this.sendAttach();
        } else {
          // Still connecting or heartbeat-stale with channels alive: keep the
          // existing PeerLink and let its negotiation/heartbeat recover.
          this.sendRawWs({ t: "rtc-start" });
        }
      }
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      const data = ev.data;
      if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return;
      const bytes = toBytes(data as ArrayBuffer | ArrayBufferView);
      if (bytes.byteLength < 1) return;
      if (bytes[0] === OP_RTC_SIGNAL) {
        const sig = decodeRtcSignal(bytes);
        if (sig) {
          const link = this.peerLink;
          if (link) void link.handleSignal(sig).catch(() => {});
        }
        return;
      }
      const msg = decodeServerMsg(bytes);
      if (msg) this.handleWsMessage(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      // WS blip: keep the P2P link (if open) alive; it continues carrying game
      // messages while WS reconnects in the background.
      if (!this.closed) this.scheduleReconnect();
    };
    ws.onerror = () => {
      // onclose handles retry.
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.retryTimer !== null) return;
    this.setStatus("reconnecting");
    const delay = Math.min(3000, 500 * Math.pow(2, Math.min(this.attempt, 4)));
    this.attempt++;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  // ---------- Controller WebRTC + WS message routing ----------

  private ensureRtcLink(): void {
    if (this.opts.role !== "controller" || this.isFixture) return;
    if (!getRtcEnabled() || !webRtcAvailable()) return;
    const old = this.peerLink;
    this.peerLink = null;
    if (old) {
      try {
        old.close();
      } catch {
        // ignore
      }
    }
    let link: PeerLink | null = null;
    const created = new PeerLink({
      role: "phone",
      sendSignal: (sig) => {
        const ok = this.sendRawWs(sig);
        if (!ok && link && this.peerLink === link) link.fail();
      },
      onGameMessage: (msg) => {
        if (this.peerLink !== link) return;
        this.handleDataChannelMessage(msg);
      },
      onStateChange: (state) => {
        if (this.peerLink !== link) return;
        if (state === "open") {
          // Bind this P2P link to the stable clientKey on the host.
          this.sendAttach();
          this.setHostPresence("online");
        } else if (state === "failed") {
          // Bounded P2P recovery; explicit close() stays "closed" and does not
          // schedule a retry (keeps manual failover deterministic).
          this.scheduleRtcRetry();
        }
        this.publishLinkStatus();
      },
    });
    link = created;
    this.peerLink = created;
    this.startLinkTicker();
    this.publishLinkStatus();
  }

  private sendAttach(): void {
    const link = this.peerLink;
    if (!link || !link.isOpen()) return;
    link.sendCtrlBytes(encodeAttach(this.clientKey));
  }

  private scheduleRtcRetry(): void {
    if (this.closed || this.isFixture || this.opts.role !== "controller") return;
    if (!getRtcEnabled() || !webRtcAvailable()) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.rtcRetryTimer !== null) return;
    const now = nowMs();
    const delay = Math.max(
      RTC_RETRY_DELAY_MS,
      this.lastRtcRetryAt + RTC_RETRY_MIN_INTERVAL_MS - now,
    );
    this.rtcRetryTimer = window.setTimeout(() => {
      this.rtcRetryTimer = null;
      this.attemptRtcRecovery();
    }, delay);
  }

  private attemptRtcRecovery(): void {
    if (this.closed || this.isFixture || this.opts.role !== "controller") return;
    if (!getRtcEnabled() || !webRtcAvailable()) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.peerLink && this.peerLink.isOpen()) return;
    this.lastRtcRetryAt = nowMs();
    this.ensureRtcLink();
    if (this.peerLink) this.sendRawWs({ t: "rtc-start" });
  }

  private startLinkTicker(): void {
    if (this.linkTicker !== null || typeof window === "undefined") return;
    this.linkTicker = window.setInterval(() => {
      const now = nowMs();
      if (this.opts.role === "controller") {
        try {
          this.reliableSender.tick(now, (wire) => this.sendCtrlWire(wire));
        } catch {
          // retry errors must not break the ticker
        }
        const wsPingInterval =
          this.peerLink && this.peerLink.isOpen()
            ? WS_PING_IDLE_P2P_INTERVAL_MS
            : WS_PING_INTERVAL_MS;
        if (this.isWsOpen() && now - this.lastWsPingAt >= wsPingInterval) {
          this.sendWsPing();
        }
      }
      const link = this.peerLink;
      if (link) {
        try {
          link.tick(now);
        } catch {
          // ignore heartbeat errors
        }
      }
      this.publishLinkStatus();
    }, 100);
  }

  private sendWsPing(): void {
    const ts = nowMs();
    this.lastPingTs = ts;
    this.lastWsPingAt = ts;
    this.sendRawWsBytes(encodePingScratch(OP_PING, ts));
  }

  private publishLinkStatus(): void {
    if (this.opts.role !== "controller") return;
    const link = this.peerLink;
    const next: NetLinkStatus =
      link && link.isOpen()
        ? { transport: "p2p", rttMs: link.getRttMs() }
        : { transport: "cloud", rttMs: this.wsRttMs };
    const prev = this.lastLinkStatus;
    if (prev && prev.transport === next.transport && prev.rttMs === next.rttMs) return;
    this.lastLinkStatus = next;
    try {
      this.opts.onLinkStatus?.(next);
    } catch {
      // UI callback errors must not break transport
    }
  }

  private setHostPresence(next: HostPresence): void {
    if (this.hostPresence === next) return;
    this.hostPresence = next;
    if (this.opts.role === "controller") {
      try {
        this.opts.onHostStatus?.(next);
      } catch {
        // ignore UI callback errors
      }
    }
  }

  private handleWsMessage(msg: Record<string, unknown>): void {
    const t = typeof msg.t === "string" ? msg.t : "";

    if (t === CTRL_ACK_TYPE) {
      if (this.dropAcksRemaining > 0) {
        this.dropAcksRemaining--;
        return;
      }
      this.reliableSender.handleAck(msg);
      return;
    }
    if (t === "__rehello") {
      if (this.opts.role === "controller") {
        this.rehelloCount++;
        // Monotonic seq counter is intentionally NOT reset here.
        this.sendStoredHello();
        // A new screen host replaced the old one: start a fresh PeerLink when
        // the previous one closed/failed so P2P can upgrade again.
        if (!this.peerLink || !this.peerLink.isOpen()) this.ensureRtcLink();
        if (this.peerLink) this.sendRawWs({ t: "rtc-start" });
      }
      return;
    }
    if (t === "__waiting_host") {
      this.setHostPresence("waiting");
      return;
    }
    if (t === "__host_offline") {
      this.setHostPresence("offline");
      return;
    }
    if (t === "rtc-offer" || t === "rtc-answer" || t === "rtc-ice") {
      const link = this.peerLink;
      if (link) void link.handleSignal(msg).catch(() => {});
      return;
    }
    if (t === "pong") {
      const sample = evaluatePong(msg, this.lastPingTs, nowMs());
      if (sample !== null) {
        const displayed = this.rtt.push(sample);
        if (displayed !== null) {
          this.wsRttMs = displayed;
          this.publishLinkStatus();
        }
      }
    }
    if (t === "welcome") this.welcomeCount++;
    if (t === "welcome" || t === "lobby" || t === "view") {
      this.setHostPresence("online");
    }
    if (t.length > 0) this.opts.onMessage(msg as unknown as ServerMsg);
  }

  private handleDataChannelMessage(msg: Record<string, unknown>): void {
    const t = typeof msg.t === "string" ? msg.t : "";
    if (t === CTRL_ACK_TYPE) {
      if (this.dropAcksRemaining > 0) {
        this.dropAcksRemaining--;
        return;
      }
      this.reliableSender.handleAck(msg);
      return;
    }
    if (t === "welcome") this.welcomeCount++;
    if (t === "welcome" || t === "lobby" || t === "view") {
      this.setHostPresence("online");
    }
    if (t.length > 0) this.opts.onMessage(msg as unknown as ServerMsg);
  }

  private sendRawWsBytes(bytes: Uint8Array): boolean {
    if (this.isFixture || bytes.byteLength === 0) return false;
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(bytes as unknown as ArrayBufferView<ArrayBuffer>);
      return true;
    } catch {
      return false;
    }
  }

  private sendRawWs(msg: Record<string, unknown>): boolean {
    const t = typeof msg.t === "string" ? msg.t : "";
    const bytes = t.startsWith("rtc-") ? encodeRtcSignal(msg) : encodeClientMsg(msg, true);
    return this.sendRawWsBytes(bytes);
  }

  private encodeCtrlWire(wire: Record<string, unknown>): Uint8Array {
    const msgId = typeof wire.msgId === "string" ? wire.msgId : "";
    const inner = encodeClientMsg(wire, false);
    if (inner.byteLength === 0) return inner;
    return msgId !== "" ? encodeCtrlEnvelope(msgId, inner) : inner;
  }

  private sendCtrlWire(wire: Record<string, unknown>): boolean {
    const bytes = this.encodeCtrlWire(wire);
    if (bytes.byteLength === 0) return false;
    const link = this.peerLink;
    if (link && link.isOpen() && link.sendCtrlBytes(bytes)) return true;
    return this.sendRawWsBytes(bytes);
  }

  send(msg: ClientMsg): boolean {
    if (this.isFixture) {
      // Fixture mode has no server; UI updates locally via its reducer.
      return false;
    }
    const rec = msg as unknown as Record<string, unknown>;
    const t = typeof rec.t === "string" ? rec.t : "";
    if (
      t === "ping" ||
      t.startsWith("rtc-") ||
      t.startsWith("__") ||
      "seq" in rec ||
      "msgId" in rec
    ) {
      return this.sendRawWs(rec);
    }
    if (t === "aim") {
      const deg = Number(rec.degree ?? 0);
      const dist = Number(rec.distance ?? 0);
      const touch = Boolean(rec.touch);
      const cancelled = Boolean(rec.cancelled);
      const bytes = encodeAimScratch(deg, dist, touch, cancelled);
      const link = this.peerLink;
      if (link && link.isOpen()) {
        // Immediate unqueued release-to-fire (touch === false) bypasses the
        // unreliable aim channel and sends directly on the reliable ctrl channel.
        if (!touch) {
          if (link.sendCtrlBytes(bytes)) return true;
        } else if (link.sendAimBytes(bytes, true)) {
          return true;
        }
      }
      return this.sendRawWsBytes(bytes);
    }
    const msgId = `${this.sessionPrefix}:${this.seqCounter.next()}`;
    return this.reliableSender.sendWithId(msgId, rec, (wire) => this.sendCtrlWire(wire), nowMs());
  }

  stop(): void {
    this.closed = true;
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.rtcRetryTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.rtcRetryTimer);
      this.rtcRetryTimer = null;
    }
    if (this.linkTicker !== null && typeof window !== "undefined") {
      window.clearInterval(this.linkTicker);
      this.linkTicker = null;
    }
    this.reliableSender.clear();
    const link = this.peerLink;
    this.peerLink = null;
    if (link) {
      try {
        link.close();
      } catch {
        // ignore
      }
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.setStatus("closed");
  }
}

export function getRoomParam(): string {
  try {
    const p = new URLSearchParams(location.search).get("room");
    return normalizeRoomCodeParam(p);
  } catch {
    // ignore
  }
  return ROOM_DEFAULT;
}

export function getTeamParam(search?: string): 0 | 1 | null {
  try {
    const q =
      search !== undefined ? search : typeof location !== "undefined" ? location.search : "";
    const raw = (new URLSearchParams(q).get("team") ?? "").trim().toLowerCase();
    if (raw === "0" || raw === "white") return 0;
    if (raw === "1" || raw === "red") return 1;
    return null;
  } catch {
    return null;
  }
}

export function getFixtureParam(): string | null {
  try {
    const p = new URLSearchParams(location.search).get("fixture");
    return p && p.trim() ? p.trim() : null;
  } catch {
    return null;
  }
}

export function getBloodParam(): boolean {
  try {
    return parseBloodParam(location.search);
  } catch {
    return false;
  }
}

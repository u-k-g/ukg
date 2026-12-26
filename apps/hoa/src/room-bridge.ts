// Transport-agnostic host room logic (port of apps/hoa/blood-server/main.blood
// bridge semantics for browser-hosted WASM core).

import type { GameCoreEngine } from "./wasm-core";
import {
  applyMetaToLiveFrame,
  createLiveFrame,
  updateLiveFrameFromBin,
  type FrameMeta,
  type LiveFrame,
} from "./frame-state";

import {
  decodeLobbyBin,
  decodeMetaBin,
  decodeViewBin,
  encodeClientMsg,
  encodeConfigureBin,
  LOBBY_FLAG_BLOOD_MODE,
} from "./wire";

export interface RoomBridgeOptions {
  room: string;
  publicOrigin: string;
  /** Cap fixed-step catch-up iterations per tickFrame (default 5). */
  maxSteps?: number;
  /** Skip snapshot/frame emission when no ticks or inputs ran (default false). */
  skipIdleSnapshots?: boolean;
  /** Use zero-copy frameBin() + binary meta/lobby/view/onMsg instead of JSON. */
  binaryFrames?: boolean;
}

export interface RoomBridgeCallbacks {
  onToClient(clientId: string, msg: Record<string, unknown>): void;
  onToAllClients(msg: Record<string, unknown>): void;
  onLocalScreen(msg: Record<string, unknown>): void;
  /** Zero-allocation binary frame sink (called instead of snapshot JSON when binaryFrames is active). */
  onBinaryFrame?(frame: LiveFrame): void;
}

export interface RoomBridgeDeps {
  core: GameCoreEngine;
  opts: RoomBridgeOptions;
  callbacks: RoomBridgeCallbacks;
  /** Injectable monotonic clock (ms) for reconnect-grace tests. */
  nowMs?: () => number;
}

const FIXED_DT = 0.02;
const MAX_STEPS = 5;
const MAX_DT = 0.1;
const MSG_ID_HISTORY = 64;
export const RECONNECT_GRACE_MS = 6000;

const ADMIN_TYPES = new Set([
  "start_game",
  "config",
  "set_weapons",
  "set_layouts",
  "preview_layout",
  "ui_page",
  "pause",
  "next_round",
  "quit_match",
  "join_team",
  "rename",
]);

function stripKeys(
  msg: Record<string, unknown>,
  extraKeys: readonly string[] = [],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(msg)) {
    if (key === "seq" || key === "msgId") continue;
    if (extraKeys.includes(key)) continue;
    out[key] = value;
  }
  return out;
}

function bytesEqual(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < b.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function parseObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    // Only reached by legacy mock tests without binary core methods.
    const value: unknown = (globalThis as unknown as { JSON: JSON }).JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // malformed JSON from the core: ignore
  }
  return null;
}

function stringifyObj(value: unknown): string {
  return (globalThis as unknown as { JSON: JSON }).JSON.stringify(value);
}

export class RoomBridge {
  private readonly core: GameCoreEngine;
  private readonly opts: RoomBridgeOptions;
  private readonly callbacks: RoomBridgeCallbacks;
  private readonly nowMs: () => number;

  private readonly connected = new Set<string>();
  private readonly addedPlayers = new Set<string>();
  private readonly welcomed = new Set<string>();
  private readonly pendingRemoval = new Map<string, number>();

  private readonly lastSeq = new Map<string, number>();
  private readonly seenMsgIds = new Map<string, string[]>();
  private readonly lastViewStr = new Map<string, string>();
  private readonly lastViewBytes = new Map<string, Uint8Array>();
  private readonly lastViewObj = new Map<string, Record<string, unknown>>();
  private readonly lastMasterSent = new Map<string, boolean>();

  private readonly maxSteps: number;
  private readonly skipIdleSnapshots: boolean;
  private readonly useBinaryFrames: boolean;
  private readonly useBinaryCore: boolean;
  private readonly liveFrame: LiveFrame;

  private bloodMode = false;
  private lobbyDirty = false;
  private forceLobby = true;
  private lastLobbyStr = "";
  private lastRawLobby = "";
  private lastLobbyBytes: Uint8Array | null = null;
  private lastLobbyBloodMode = false;
  private lastLobbyRev = -1;
  private lastMetaRev = -1;
  private lastMetaHeaderKey = -1;
  private cachedMeta: FrameMeta | null = null;
  private cachedLobbyObj: Record<string, unknown> | null = null;
  private cachedPassPlay = false;
  private cachedMasterId = "";
  private snapshotDirty = true;
  private lastSnapshotRaw = "";
  private accumulator = 0;

  constructor(deps: RoomBridgeDeps) {
    this.core = deps.core;
    this.opts = deps.opts;
    this.callbacks = deps.callbacks;
    this.nowMs =
      deps.nowMs ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
    this.maxSteps = Math.max(1, Math.floor(deps.opts.maxSteps ?? MAX_STEPS));
    this.skipIdleSnapshots = Boolean(deps.opts.skipIdleSnapshots);
    this.useBinaryCore = Boolean(
      typeof deps.core.onMsgBin === "function" &&
      typeof deps.core.lobbyBin === "function" &&
      typeof deps.core.viewBin === "function" &&
      typeof deps.core.metaBin === "function",
    );
    this.useBinaryFrames = Boolean(
      deps.opts.binaryFrames &&
      deps.callbacks.onBinaryFrame &&
      typeof deps.core.frameBin === "function" &&
      (typeof deps.core.metaBin === "function" || typeof deps.core.metaJson === "function"),
    );
    this.liveFrame = createLiveFrame();
    if (typeof this.core.configureBin === "function") {
      this.core.configureBin(
        encodeConfigureBin(this.opts.room, this.opts.publicOrigin, this.opts.publicOrigin),
      );
    } else {
      this.core.configure({
        room: this.opts.room,
        publicOrigin: this.opts.publicOrigin,
        lanOrigin: this.opts.publicOrigin,
      });
    }
  }

  getLiveFrame(): LiveFrame {
    return this.liveFrame;
  }

  // ---------- Peer lifecycle ----------

  handlePeerJoin(clientId: string): void {
    this.connected.add(clientId);
  }

  /**
   * Transport for this logical client dropped. Keep the player/core identity
   * alive for RECONNECT_GRACE_MS so a brief WS blip or P2P renegotiation can
   * reattach with the same id/team/master status; remove after the grace.
   */
  handlePeerLeave(clientId: string): void {
    this.connected.delete(clientId);
    this.welcomed.delete(clientId);
    if (this.addedPlayers.has(clientId)) {
      if (!this.pendingRemoval.has(clientId)) {
        this.pendingRemoval.set(clientId, this.nowMs() + RECONNECT_GRACE_MS);
      }
      return;
    }
    this.clearClientState(clientId);
  }

  private clearClientState(clientId: string): void {
    this.addedPlayers.delete(clientId);
    this.welcomed.delete(clientId);
    this.lastSeq.delete(clientId);
    this.seenMsgIds.delete(clientId);
    this.lastViewStr.delete(clientId);
    this.lastViewBytes.delete(clientId);
    this.lastViewObj.delete(clientId);
    this.lastMasterSent.delete(clientId);
  }

  private processPendingRemovals(): void {
    if (this.pendingRemoval.size === 0) return;
    const now = this.nowMs();
    for (const [clientId, deadline] of this.pendingRemoval) {
      if (now < deadline) continue;
      this.pendingRemoval.delete(clientId);
      this.connected.delete(clientId);
      this.clearClientState(clientId);
      try {
        this.core.removePlayer(clientId);
      } catch {
        // core removal failures should not tear down the room
      }
      this.lobbyDirty = true;
    }
  }

  /**
   * Forces the current view/master/lobby state to be re-sent to one client
   * (e.g. after a P2P link failed mid-delivery). Clears cached sent state so
   * the next tick also refreshes it.
   */
  resyncPeer(clientId: string): void {
    this.lastViewStr.delete(clientId);
    this.lastViewBytes.delete(clientId);
    this.lastViewObj.delete(clientId);
    this.lastMasterSent.delete(clientId);
    if (!this.welcomed.has(clientId)) return;
    const masterId = this.currentMasterId();
    const master = masterId === clientId;
    this.lastMasterSent.set(clientId, master);
    this.callbacks.onToClient(clientId, { t: "master", master });
    this.forceSendView(clientId);
    this.flushLobby(true);
    // Leave caches clear so the next tickFrame also refreshes state if the
    // immediate fallback delivery could not go out (e.g. WS still opening).
    this.lastViewStr.delete(clientId);
    this.lastViewBytes.delete(clientId);
    this.lastViewObj.delete(clientId);
    this.lastMasterSent.delete(clientId);
  }

  // ---------- Client (phone controller) messages ----------

  handleClientMessage(clientId: string, msg: Record<string, unknown>): void {
    if (!msg || typeof msg !== "object") return;
    if (!this.connected.has(clientId)) this.connected.add(clientId);
    const t = typeof msg.t === "string" ? msg.t : "";
    if (t === "hello") {
      // Reattach within the grace window cancels pending removal and keeps
      // the existing core player (id, team, master status).
      this.pendingRemoval.delete(clientId);
    }

    if (t === "ping") {
      this.callbacks.onToClient(clientId, { t: "pong", ts: msg.ts });
      return;
    }

    // Pass & play is started only from the local big screen menu.
    if (t === "start_pass") return;

    // Unreliable aim dedup: drop stale or duplicate sequence numbers.
    if (t === "aim" && typeof msg.seq === "number") {
      const seq = msg.seq;
      if (!Number.isFinite(seq)) return;
      const last = this.lastSeq.get(clientId);
      if (last !== undefined && seq <= last) return;
      this.lastSeq.set(clientId, seq);
    }

    // Reliable ctrl dedup: keep the last 64 msgIds per client.
    if (typeof msg.msgId === "string") {
      const msgId = msg.msgId;
      const seen = this.seenMsgIds.get(clientId) ?? [];
      if (seen.includes(msgId)) return;
      seen.push(msgId);
      if (seen.length > MSG_ID_HISTORY) seen.shift();
      this.seenMsgIds.set(clientId, seen);
    }

    const clean = stripKeys(msg);

    if (t === "hello") {
      this.handleHello(clientId, msg);
      return;
    }

    if (t === "config") {
      this.handleControllerConfig(clientId, clean);
      return;
    }

    this.lobbyDirty = t !== "aim";
    this.snapshotDirty = true;
    const reply = this.forwardToCore(clientId, clean);
    if (reply) this.deliverClientReply(clientId, reply);
    if (t !== "aim") this.flushLobbyIfDirty();
  }

  private handleHello(clientId: string, msg: Record<string, unknown>): void {
    if (msg.role !== "controller") return;
    const rawName = typeof msg.name === "string" ? msg.name.trim() : "";
    const name = rawName !== "" ? rawName : "Neighbor";
    if (!this.addedPlayers.has(clientId)) {
      this.core.addPlayer(clientId, name);
      this.addedPlayers.add(clientId);
    }
    this.welcomed.add(clientId);
    this.lobbyDirty = true;

    const masterId = this.currentMasterId();
    const master = masterId === clientId;
    this.callbacks.onToClient(clientId, {
      t: "welcome",
      id: clientId,
      role: "controller",
      room: this.opts.room,
      master,
    });
    this.lastMasterSent.set(clientId, master);
    this.flushLobby(true);
    this.forceSendView(clientId);
  }

  private handleControllerConfig(clientId: string, clean: Record<string, unknown>): void {
    let changed = false;
    if (typeof clean.bloodMode === "boolean") {
      const masterId = this.currentMasterId();
      if (masterId === clientId) {
        const next = clean.bloodMode;
        changed = next !== this.bloodMode;
        this.bloodMode = next;
      }
    }
    const withoutBlood = stripKeys(clean, ["bloodMode"]);
    this.lobbyDirty = true;
    const reply = this.forwardToCore(clientId, withoutBlood);
    if (reply) this.deliverClientReply(clientId, reply);
    if (changed) this.flushLobby(true);
    else this.flushLobbyIfDirty();
  }

  // ---------- Local big screen messages ----------

  handleLocalScreenMessage(msg: Record<string, unknown>): void {
    if (!msg || typeof msg !== "object") return;
    const t = typeof msg.t === "string" ? msg.t : "";
    if (t === "") return;

    if (t === "ping") {
      this.callbacks.onLocalScreen({ t: "pong", ts: msg.ts });
      return;
    }
    if (t === "hello") return;
    // The TV is a passive QR / game display outside pass-and-play. It cannot
    // join as a player, start a phone match, or toggle lobby settings.
    if (t === "local_join" || t === "local_leave" || t === "start_game") {
      return;
    }
    if (t === "start_pass") {
      const clean = stripKeys(msg, ["fromScreen"]);
      this.lobbyDirty = true;
      this.snapshotDirty = true;
      const reply = this.forwardToCore("__screen__", clean);
      if (reply) this.deliverLocalReply(reply);
      this.flushLobby(true);
      return;
    }
    if (t === "aim" || t === "trigger" || t === "kamikaze") {
      if (!this.canLocalControl()) return;
      const clean = stripKeys(msg, ["fromScreen"]);
      this.snapshotDirty = true;
      const reply = this.forwardToCore("__screen__", clean);
      if (reply) this.deliverLocalReply(reply);
      return;
    }
    if (t === "config") {
      this.handleLocalConfig(msg);
      return;
    }
    if (t === "pause" || t === "next_round" || t === "quit_match") {
      // The big screen may pause/resume/advance/quit from its own UI or the
      // Escape key regardless of which phone currently owns master.
      const clean = stripKeys(msg, ["fromScreen"]);
      this.lobbyDirty = true;
      this.snapshotDirty = true;
      const reply = this.forwardToCore("__screen__", clean);
      if (reply) this.deliverLocalReply(reply);
      this.flushLobbyIfDirty();
      return;
    }
    if (!ADMIN_TYPES.has(t)) return;

    const pid = this.adminPlayerId();
    const clean = stripKeys(msg, ["fromScreen"]);
    this.lobbyDirty = true;
    this.snapshotDirty = true;
    const reply = this.forwardToCore(pid, clean);
    if (reply) this.deliverLocalReply(reply);
    this.flushLobbyIfDirty();
  }

  private handleLocalConfig(msg: Record<string, unknown>): void {
    // Legacy dev/debug path; normal Blood Mode toggling lives on master phone.
    let changed = false;
    if (typeof msg.bloodMode === "boolean") {
      const next = msg.bloodMode;
      changed = next !== this.bloodMode;
      this.bloodMode = next;
    }
    const withoutBlood = stripKeys(msg, ["bloodMode", "fromScreen"]);
    const pid = this.adminPlayerId();
    this.lobbyDirty = true;
    const reply = this.forwardToCore(pid, withoutBlood);
    if (reply) this.deliverLocalReply(reply);
    if (changed) this.flushLobby(true);
    else this.flushLobbyIfDirty();
  }

  /** Big-screen local input is enabled only during pass-and-play on the TV. */
  canLocalControl(): boolean {
    if (!this.cachedLobbyObj || this.lobbyDirty) {
      const L = this.readCoreLobby();
      this.cachedPassPlay = L.passPlay === true;
      this.cachedMasterId = typeof L.masterId === "string" ? L.masterId : "";
    }
    return this.cachedPassPlay;
  }

  /** Immediately drain and emit a fresh snapshot (or binary frame) to the local screen. */
  flushSnapshot(): void {
    this.snapshotDirty = false;
    if (this.useBinaryFrames) {
      this.flushBinaryFrame();
      return;
    }
    let snapshotRaw = "";
    try {
      snapshotRaw = this.core.snapshotJson();
    } catch {
      snapshotRaw = "";
    }
    if (!snapshotRaw) return;
    if (this.skipIdleSnapshots && snapshotRaw === this.lastSnapshotRaw) return;
    const snap = parseObject(snapshotRaw);
    if (!snap) return;
    const hasFx = Array.isArray(snap.fx) && snap.fx.length > 0;
    const hasSounds = Array.isArray(snap.sounds) && snap.sounds.length > 0;
    this.lastSnapshotRaw = !hasFx && !hasSounds ? snapshotRaw : "";
    snap.t = "snapshot";
    this.callbacks.onLocalScreen(snap);
  }

  private flushBinaryFrame(): void {
    if (!this.core.frameBin) return;
    let bin: Float32Array;
    try {
      bin = this.core.frameBin();
    } catch {
      return;
    }
    if (!updateLiveFrameFromBin(bin, this.liveFrame)) return;

    // Only fetch + decode compact meta when metaRev changed, sounds are queued,
    // or a discrete header state field (phase/round/team/scores/passPlay) transitioned.
    const metaHeaderKey =
      (this.liveFrame.phaseCode & 15) |
      ((this.liveFrame.activeTeam + 2) << 4) |
      ((this.liveFrame.passPlay ? 1 : 0) << 7) |
      ((this.liveFrame.round & 63) << 8) |
      ((this.liveFrame.scoreA & 63) << 14) |
      ((this.liveFrame.scoreB & 63) << 20);
    if (
      this.cachedMeta === null ||
      this.liveFrame.metaRev !== this.lastMetaRev ||
      metaHeaderKey !== this.lastMetaHeaderKey ||
      this.liveFrame.hasSoundEvents
    ) {
      let parsed: FrameMeta | null = null;
      if (typeof this.core.metaBin === "function") {
        try {
          const mb = this.core.metaBin();
          parsed = decodeMetaBin(mb) as FrameMeta | null;
        } catch {
          parsed = null;
        }
      } else if (typeof this.core.metaJson === "function") {
        let metaRaw = "";
        try {
          metaRaw = this.core.metaJson();
        } catch {
          metaRaw = "";
        }
        parsed = parseObject(metaRaw) as FrameMeta | null;
      }
      if (parsed) {
        this.cachedMeta = parsed;
        this.lastMetaRev = this.liveFrame.metaRev;
        this.lastMetaHeaderKey = metaHeaderKey;
        applyMetaToLiveFrame(parsed, this.liveFrame);
        // Clear sounds on cached meta so they are never replayed if reused.
        parsed.sounds = undefined;
      }
    }

    // Only fetch lobbyJson when lobbyRev moved or host flags changed (0 calls/frame during play).
    const lobbyChanged =
      this.forceLobby ||
      this.lobbyDirty ||
      this.cachedLobbyObj === null ||
      this.liveFrame.lobbyRev !== this.lastLobbyRev ||
      this.bloodMode !== this.lastLobbyBloodMode;
    if (lobbyChanged) {
      this.flushLobby();
      this.lastLobbyRev = this.liveFrame.lobbyRev;
    }

    this.callbacks.onBinaryFrame?.(this.liveFrame);
  }

  // ---------- Frame tick ----------

  tickFrame(dtSeconds: number): void {
    this.processPendingRemovals();
    const rawDt = Number(dtSeconds);
    const dt = Number.isFinite(rawDt) ? Math.min(MAX_DT, Math.max(0, rawDt)) : 0;
    this.accumulator += dt;
    let steps = Math.floor((this.accumulator + 1e-9) / FIXED_DT);
    if (steps > this.maxSteps) {
      steps = this.maxSteps;
    }
    // Subtract only the time actually simulated; cap runaway backlog at one step.
    this.accumulator = Math.max(0, Math.min(this.accumulator - steps * FIXED_DT, FIXED_DT));
    if (steps > 0) {
      this.core.tick(steps);
      this.snapshotDirty = true;
    }

    if (this.useBinaryFrames) {
      const shouldFlushFrame = !(this.skipIdleSnapshots && steps === 0 && !this.snapshotDirty);
      if (shouldFlushFrame) {
        this.snapshotDirty = false;
        this.flushBinaryFrame();
      } else if (
        this.forceLobby ||
        this.lobbyDirty ||
        this.cachedLobbyObj === null ||
        this.bloodMode !== this.lastLobbyBloodMode
      ) {
        this.flushLobby();
      }

      if (this.welcomed.size > 0) {
        const masterId = this.cachedMasterId;
        for (const clientId of this.welcomed) {
          this.syncClientView(clientId);
          const master = masterId === clientId;
          if (this.lastMasterSent.get(clientId) !== master) {
            this.lastMasterSent.set(clientId, master);
            this.callbacks.onToClient(clientId, { t: "master", master });
          }
        }
      }
      return;
    }

    const L = this.flushLobby();
    if (this.welcomed.size > 0) {
      const masterId = typeof L.masterId === "string" ? L.masterId : "";
      for (const clientId of this.welcomed) {
        this.syncClientView(clientId);
        const master = masterId === clientId;
        if (this.lastMasterSent.get(clientId) !== master) {
          this.lastMasterSent.set(clientId, master);
          this.callbacks.onToClient(clientId, { t: "master", master });
        }
      }
    }

    // Snapshot drains fx & sounds inside the core: call at most once per frame.
    if (this.skipIdleSnapshots && steps === 0 && !this.snapshotDirty) {
      return;
    }
    this.flushSnapshot();
  }

  private syncClientView(clientId: string): void {
    if (this.useBinaryCore && typeof this.core.viewBin === "function") {
      let bytes: Uint8Array;
      try {
        bytes = this.core.viewBin(clientId);
      } catch {
        return;
      }
      if (bytes.byteLength === 0) return;
      if (bytesEqual(this.lastViewBytes.get(clientId) ?? null, bytes)) return;
      const view = decodeViewBin(bytes);
      if (!view) return;
      this.lastViewBytes.set(clientId, bytes);
      const obj = view as unknown as Record<string, unknown>;
      this.lastViewObj.set(clientId, obj);
      this.callbacks.onToClient(clientId, obj);
      return;
    }
    let raw: string;
    try {
      raw = this.core.viewJson(clientId);
    } catch {
      return;
    }
    if (!raw) return;
    if (this.lastViewStr.get(clientId) === raw) return;
    const view = parseObject(raw);
    if (!view) return;
    if (typeof view.t !== "string") view.t = "view";
    this.lastViewStr.set(clientId, raw);
    this.lastViewObj.set(clientId, view);
    this.callbacks.onToClient(clientId, view);
  }

  private forceSendView(clientId: string): void {
    if (this.useBinaryCore && typeof this.core.viewBin === "function") {
      let bytes: Uint8Array;
      try {
        bytes = this.core.viewBin(clientId);
      } catch {
        return;
      }
      if (bytes.byteLength === 0) return;
      const view = decodeViewBin(bytes);
      if (!view) return;
      this.lastViewBytes.set(clientId, bytes);
      const obj = view as unknown as Record<string, unknown>;
      this.lastViewObj.set(clientId, obj);
      this.callbacks.onToClient(clientId, obj);
      return;
    }
    let raw: string;
    try {
      raw = this.core.viewJson(clientId);
    } catch {
      return;
    }
    if (!raw) return;
    const view = parseObject(raw);
    if (!view) return;
    if (typeof view.t !== "string") view.t = "view";
    this.lastViewStr.set(clientId, raw);
    this.lastViewObj.set(clientId, view);
    this.callbacks.onToClient(clientId, view);
  }

  // ---------- Lobby / core helpers ----------

  private buildLobbyFromRaw(raw: string): { L: Record<string, unknown>; str: string } {
    let L = parseObject(raw);
    if (!L) L = { t: "lobby" };
    L.t = "lobby";
    L.publicOrigin = this.opts.publicOrigin;
    L.lanOrigin = this.opts.publicOrigin;
    L.joinPath = `/play?room=${this.opts.room}`;
    L.bloodMode = this.bloodMode;
    this.cachedLobbyObj = L;
    this.cachedPassPlay = L.passPlay === true;
    this.cachedMasterId = typeof L.masterId === "string" ? L.masterId : "";
    this.lastRawLobby = raw;
    this.lastLobbyBloodMode = this.bloodMode;
    return { L, str: stringifyObj(L) };
  }

  private flushLobby(force = false): Record<string, unknown> {
    if (this.useBinaryCore && typeof this.core.lobbyBin === "function") {
      let bytes: Uint8Array;
      try {
        bytes = this.core.lobbyBin();
      } catch {
        bytes = new Uint8Array(0);
      }
      // Patch host-owned bloodMode flag (byte 3, bit 5) in place.
      if (bytes.byteLength >= 4) {
        if (this.bloodMode) bytes[3] = bytes[3]! | LOBBY_FLAG_BLOOD_MODE;
        else bytes[3] = bytes[3]! & ~LOBBY_FLAG_BLOOD_MODE;
      }
      if (
        !force &&
        !this.forceLobby &&
        !this.lobbyDirty &&
        this.cachedLobbyObj !== null &&
        bytesEqual(this.lastLobbyBytes, bytes) &&
        this.bloodMode === this.lastLobbyBloodMode
      ) {
        return this.cachedLobbyObj;
      }
      const decoded = decodeLobbyBin(bytes);
      const L: Record<string, unknown> = decoded
        ? (decoded as unknown as Record<string, unknown>)
        : { t: "lobby" };
      L.t = "lobby";
      L.publicOrigin = this.opts.publicOrigin;
      L.lanOrigin = this.opts.publicOrigin;
      L.joinPath = `/play?room=${this.opts.room}`;
      L.bloodMode = this.bloodMode;
      this.cachedLobbyObj = L;
      this.cachedPassPlay = L.passPlay === true;
      this.cachedMasterId = typeof L.masterId === "string" ? L.masterId : "";
      const changed = !bytesEqual(this.lastLobbyBytes, bytes);
      this.lastLobbyBytes = bytes;
      this.lastLobbyBloodMode = this.bloodMode;
      if (force || this.forceLobby || this.lobbyDirty || changed) {
        this.forceLobby = false;
        this.lobbyDirty = false;
        this.callbacks.onLocalScreen(L);
        this.callbacks.onToAllClients(L);
      }
      return L;
    }
    let raw = "";
    try {
      raw = this.core.lobbyJson();
    } catch {
      raw = "";
    }
    // Fast path: raw core lobby string and host bloodMode are identical to last flush.
    if (
      !force &&
      !this.forceLobby &&
      !this.lobbyDirty &&
      this.cachedLobbyObj !== null &&
      raw === this.lastRawLobby &&
      this.bloodMode === this.lastLobbyBloodMode
    ) {
      return this.cachedLobbyObj;
    }
    const { L, str } = this.buildLobbyFromRaw(raw);
    if (force || this.forceLobby || this.lobbyDirty || str !== this.lastLobbyStr) {
      this.lastLobbyStr = str;
      this.forceLobby = false;
      this.lobbyDirty = false;
      this.callbacks.onLocalScreen(L);
      this.callbacks.onToAllClients(L);
    }
    return L;
  }

  private flushLobbyIfDirty(): void {
    if (this.lobbyDirty || this.forceLobby) this.flushLobby();
  }

  private readCoreLobby(): Record<string, unknown> {
    if (this.useBinaryCore && typeof this.core.lobbyBin === "function") {
      try {
        const decoded = decodeLobbyBin(this.core.lobbyBin());
        if (decoded) return decoded as unknown as Record<string, unknown>;
      } catch {
        // fall through
      }
      return { t: "lobby" };
    }
    try {
      return parseObject(this.core.lobbyJson()) ?? { t: "lobby" };
    } catch {
      return { t: "lobby" };
    }
  }

  private currentMasterId(): string {
    if (!this.cachedLobbyObj || this.lobbyDirty) {
      const L = this.readCoreLobby();
      this.cachedPassPlay = L.passPlay === true;
      this.cachedMasterId = typeof L.masterId === "string" ? L.masterId : "";
    }
    return this.cachedMasterId;
  }

  private adminPlayerId(): string {
    const masterId = this.currentMasterId();
    if (masterId !== "") return masterId;
    // No phone master remains (e.g. all phones left on the end overlay):
    // route host display actions as the synthetic screen id; never add a player.
    return "__screen__";
  }

  private forwardToCore(playerId: string, msg: Record<string, unknown>): string {
    if (this.useBinaryCore && typeof this.core.onMsgBin === "function") {
      try {
        const bytes = encodeClientMsg(msg, true);
        if (bytes.byteLength > 0) this.core.onMsgBin(playerId, bytes);
      } catch {
        // ignore core error
      }
      return "";
    }
    try {
      return this.core.onMessage(playerId, stringifyObj(msg));
    } catch {
      return "";
    }
  }

  private deliverClientReply(clientId: string, reply: string): void {
    const parsed = parseObject(reply);
    if (parsed) this.callbacks.onToClient(clientId, parsed);
  }

  private deliverLocalReply(reply: string): void {
    const parsed = parseObject(reply);
    if (parsed) this.callbacks.onLocalScreen(parsed);
  }
}

// Transport-agnostic host room logic (port of apps/hoa/blood-server/main.blood
// bridge semantics for browser-hosted WASM core).

import type { GameCoreEngine } from "./wasm-core";

export interface RoomBridgeOptions {
  room: string;
  publicOrigin: string;
}

export interface RoomBridgeCallbacks {
  onToClient(clientId: string, msg: Record<string, unknown>): void;
  onToAllClients(msg: Record<string, unknown>): void;
  onLocalScreen(msg: Record<string, unknown>): void;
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
  "start_solo",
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

function parseObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // malformed JSON from the core: ignore
  }
  return null;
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
  private readonly lastViewObj = new Map<string, Record<string, unknown>>();
  private readonly lastMasterSent = new Map<string, boolean>();

  private bloodMode = false;
  private lobbyDirty = false;
  private forceLobby = true;
  private lastLobbyStr = "";
  private accumulator = 0;

  private localJoined = false;
  private localPlayerAdded = false;
  private localPlayerId = "";
  private readonly localScreenId = "local-screen";

  constructor(deps: RoomBridgeDeps) {
    this.core = deps.core;
    this.opts = deps.opts;
    this.callbacks = deps.callbacks;
    this.nowMs =
      deps.nowMs ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
    this.core.configure({
      room: this.opts.room,
      publicOrigin: this.opts.publicOrigin,
      lanOrigin: this.opts.publicOrigin,
    });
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

    if (t === "local_join") {
      this.handleLocalJoin(msg);
      return;
    }
    if (t === "start_solo") {
      this.handleLocalStartSolo();
      return;
    }
    if (t === "start_game") {
      this.handleLocalStartGame();
      return;
    }
    if (t === "aim") {
      this.handleLocalAim(msg);
      return;
    }
    if (t === "trigger" || t === "kamikaze") {
      this.handleLocalAction(t, msg);
      return;
    }
    if (t === "config") {
      this.handleLocalConfig(msg);
      return;
    }
    if (!ADMIN_TYPES.has(t)) return;

    const pid = this.adminPlayerId();
    const clean = stripKeys(msg, ["fromScreen"]);
    this.lobbyDirty = true;
    const reply = this.forwardToCore(pid, clean);
    if (reply) this.deliverLocalReply(reply);
    this.flushLobbyIfDirty();
  }

  private ensureLocalPlayer(): void {
    if (this.localPlayerAdded) return;
    this.core.addPlayer(this.localScreenId, "This Screen");
    this.localPlayerAdded = true;
    this.localPlayerId = this.localScreenId;
    this.lobbyDirty = true;
  }

  private handleLocalJoin(msg: Record<string, unknown>): void {
    const team = msg.team === 1 ? 1 : 0;
    this.ensureLocalPlayer();
    this.localJoined = true;
    const reply = this.forwardToCore(this.localPlayerId, { t: "join_team", team });
    if (reply) this.deliverLocalReply(reply);
    this.lobbyDirty = true;
    this.flushLobbyIfDirty();
  }

  /**
   * Pick a team for the local screen: keep its current team, otherwise the
   * side with fewer humans (Green on ties).
   */
  private joinLocalToOpenTeam(): void {
    this.ensureLocalPlayer();
    const L = this.readCoreLobby();
    const players = Array.isArray(L.players) ? (L.players as Array<Record<string, unknown>>) : [];
    const me = players.find((p) => p.id === this.localScreenId);
    if (me && typeof me.team === "number" && me.team >= 0) {
      this.localJoined = true;
      return;
    }
    let green = 0;
    let purple = 0;
    for (const p of players) {
      if (p.ai === true || p.id === this.localScreenId) continue;
      if (p.team === 0) green++;
      else if (p.team === 1) purple++;
    }
    const team = green <= purple ? 0 : 1;
    this.localJoined = true;
    const reply = this.forwardToCore(this.localPlayerId, { t: "join_team", team });
    if (reply) this.deliverLocalReply(reply);
    this.lobbyDirty = true;
  }

  private handleLocalStartSolo(): void {
    // Solo always belongs to the big screen: ensure local-screen exists and
    // joins team 0, then make it the solo owner even when phones are present.
    this.ensureLocalPlayer();
    this.localJoined = true;
    this.forwardToCore(this.localPlayerId, { t: "join_team", team: 0 });
    this.lobbyDirty = true;
    const reply = this.forwardToCore(this.localPlayerId, { t: "start_solo" });
    if (reply) this.deliverLocalReply(reply);
    this.flushLobbyIfDirty();
  }

  private handleLocalStartGame(): void {
    this.joinLocalToOpenTeam();
    const masterId = this.currentMasterId();
    const pid = masterId !== "" ? masterId : this.localPlayerId || this.localScreenId;
    const reply = this.forwardToCore(pid, { t: "start_game" });
    if (reply) this.deliverLocalReply(reply);
    this.flushLobbyIfDirty();
  }

  private handleLocalAim(msg: Record<string, unknown>): void {
    if (!this.screenMayControl()) return;
    const pid = this.localJoined ? this.localPlayerId : this.adminPlayerId();
    const clean = stripKeys(msg, ["fromScreen"]);
    this.forwardToCore(pid, clean);
  }

  private handleLocalAction(t: string, msg: Record<string, unknown>): void {
    if (!this.screenMayControl()) return;
    const pid = this.localJoined ? this.localPlayerId : this.adminPlayerId();
    const clean = stripKeys(msg, ["fromScreen"]);
    this.lobbyDirty = true;
    const reply = this.forwardToCore(pid, { ...clean, t });
    if (reply) this.deliverLocalReply(reply);
    this.flushLobbyIfDirty();
  }

  private handleLocalConfig(msg: Record<string, unknown>): void {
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

  /** Public gate used by the big-screen input overlay during aim. */
  canLocalControl(): boolean {
    return this.screenMayControl();
  }

  private screenMayControl(): boolean {
    if (this.localPlayerAdded) {
      // Revalidate against the core's authoritative view for the local player
      // instead of trusting cached phone views.
      try {
        const raw = this.core.viewJson(this.localScreenId);
        const view = parseObject(raw);
        const v = view && typeof view.view === "string" ? view.view : "";
        return v === "yourturn" || v === "trigger";
      } catch {
        return false;
      }
    }
    // No local player: avoid hijacking a phone's active turn.
    for (const view of this.lastViewObj.values()) {
      const viewId = typeof view.view === "string" ? view.view : "";
      if (viewId === "yourturn" || viewId === "trigger") return false;
    }
    return true;
  }

  // ---------- Frame tick ----------

  tickFrame(dtSeconds: number): void {
    this.processPendingRemovals();
    const rawDt = Number(dtSeconds);
    const dt = Number.isFinite(rawDt) ? Math.min(MAX_DT, Math.max(0, rawDt)) : 0;
    this.accumulator += dt;
    let steps = Math.floor((this.accumulator + 1e-9) / FIXED_DT);
    if (steps > MAX_STEPS) {
      steps = MAX_STEPS;
      this.accumulator = 0;
    } else {
      this.accumulator = Math.max(0, this.accumulator - steps * FIXED_DT);
    }
    if (steps > 0) this.core.tick(steps);

    const L = this.flushLobby();
    const masterId = typeof L.masterId === "string" ? L.masterId : "";
    for (const clientId of this.welcomed) {
      this.syncClientView(clientId);
      const master = masterId === clientId;
      if (this.lastMasterSent.get(clientId) !== master) {
        this.lastMasterSent.set(clientId, master);
        this.callbacks.onToClient(clientId, { t: "master", master });
      }
    }

    // Snapshot drains fx & sounds inside the core: call exactly once per frame.
    let snapshotRaw = "";
    try {
      snapshotRaw = this.core.snapshotJson();
    } catch {
      snapshotRaw = "";
    }
    if (snapshotRaw) {
      const snap = parseObject(snapshotRaw);
      if (snap) this.callbacks.onLocalScreen({ ...snap, t: "snapshot" });
    }
  }

  private syncClientView(clientId: string): void {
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

  private buildLobby(): { L: Record<string, unknown>; str: string } {
    let raw = "";
    try {
      raw = this.core.lobbyJson();
    } catch {
      raw = "";
    }
    let L = parseObject(raw);
    if (!L) L = { t: "lobby" };
    L.t = "lobby";
    L.publicOrigin = this.opts.publicOrigin;
    L.lanOrigin = this.opts.publicOrigin;
    L.joinPath = `/play?room=${this.opts.room}`;
    L.bloodMode = this.bloodMode;
    return { L, str: JSON.stringify(L) };
  }

  private flushLobby(force = false): Record<string, unknown> {
    const { L, str } = this.buildLobby();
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
    try {
      return parseObject(this.core.lobbyJson()) ?? { t: "lobby" };
    } catch {
      return { t: "lobby" };
    }
  }

  private currentMasterId(): string {
    const L = this.readCoreLobby();
    return typeof L.masterId === "string" ? L.masterId : "";
  }

  private adminPlayerId(): string {
    if (this.localJoined) return this.localPlayerId;
    const masterId = this.currentMasterId();
    if (masterId !== "") return masterId;
    // No human master remains (e.g. all phones left on the end overlay):
    // promote the local screen player so Next Round / Quit / pause still work.
    this.ensureLocalPlayer();
    return this.localPlayerId;
  }

  private forwardToCore(playerId: string, msg: Record<string, unknown>): string {
    try {
      return this.core.onMessage(playerId, JSON.stringify(msg));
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

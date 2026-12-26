import { test } from "node:test";
import assert from "node:assert/strict";
import { RoomBridge } from "../src/room-bridge";
import {
  BODY_STRIDE,
  FRAME_FLAG_HAS_SOUND_EVENTS,
  FRAME_HEADER_FLOATS,
  FRAME_H_BODY_COUNT,
  FRAME_H_FLAGS,
  FRAME_H_LOBBY_REV,
  FRAME_H_META_REV,
  FRAME_H_PHASE_CODE,
  FRAME_H_TIMER,
  FRAME_H_VERSION,
  FRAME_PHASE_AIM,
  type GameCoreConfig,
  type GameCoreEngine,
} from "../src/wasm-core";
import { liveFrameToSnapshot, type LiveFrame } from "../src/frame-state";

interface MockPlayer {
  id: string;
  name: string;
  team: number;
  color: string;
  ai: boolean;
}

interface MockCoreCall {
  playerId: string;
  msg: Record<string, unknown>;
  raw: string;
}

class MockGameCore implements GameCoreEngine {
  cfg: GameCoreConfig | null = null;
  layouts: Record<string, string> = {};
  players: MockPlayer[] = [];
  masterId = "";
  phase: "lobby" | "playing" | "roundEnd" | "matchEnd" = "lobby";
  paused = false;
  passPlay = false;
  mode: "bo3" | "bo5" | "infinite" = "bo5";
  mirror = false;
  tutorial = false;
  weapons: string[] = ["flamingo", "leafblower"];
  layoutsSel = { teamA: "split-level", teamB: "mansion", central: "neighborhood" };
  previewSlot: string | null = null;
  uiPages = new Map<string, string>();
  activePlayerId = "";
  activeTeam = 0;
  triggerCount = 0;
  kamikazeCount = 0;

  configureCalls: GameCoreConfig[] = [];
  addPlayerCalls: Array<{ id: string; name: string }> = [];
  removePlayerCalls: string[] = [];
  onMessageCalls: MockCoreCall[] = [];
  tickCalls: number[] = [];
  snapshotCalls = 0;
  lobbyCalls = 0;
  viewCalls = 0;

  pendingFx: unknown[][] = [];
  pendingSounds: unknown[][] = [];

  configure(cfg: GameCoreConfig): void {
    this.cfg = { ...cfg };
    this.configureCalls.push({ ...cfg });
  }

  loadLayouts(bundle: Record<string, string>): number {
    this.layouts = { ...bundle };
    return Object.keys(this.layouts).length;
  }

  tick(steps: number): void {
    this.tickCalls.push(steps);
  }

  addPlayer(id: string, name: string): void {
    this.addPlayerCalls.push({ id, name });
    const existing = this.players.find((p) => p.id === id);
    if (existing) {
      existing.name = name || existing.name;
      return;
    }
    const palette = ["#f67c2b", "#e5b800", "#4be359", "#31b8c4", "#5468e8", "#b24be3"];
    this.players.push({
      id,
      name: name || "Neighbor",
      team: -1,
      color: palette[this.players.length % palette.length]!,
      ai: false,
    });
    if (!this.masterId || !this.players.some((p) => p.id === this.masterId)) {
      this.masterId = id;
    }
  }

  removePlayer(id: string): void {
    this.removePlayerCalls.push(id);
    const existed = this.players.some((p) => p.id === id);
    this.players = this.players.filter((p) => p.id !== id);
    if (!existed) return;
    if (this.masterId === id || !this.players.some((p) => p.id === this.masterId)) {
      this.masterId = this.players.find((p) => !p.ai)?.id ?? "";
    }
    this.uiPages.delete(id);
    if (this.phase !== "lobby" && this.activePlayerId === id) {
      this.phase = "lobby";
      this.activePlayerId = "";
    }
  }

  isMaster(playerId: string): boolean {
    return this.masterId !== "" && this.masterId === playerId;
  }

  onMessage(playerId: string, msgJson: string): string {
    let msg: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(msgJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        msg = parsed as Record<string, unknown>;
      }
    } catch {
      return "";
    }
    this.onMessageCalls.push({ playerId, msg, raw: msgJson });
    const t = typeof msg.t === "string" ? msg.t : "";
    if (t === "ping") return JSON.stringify({ t: "pong", ts: msg.ts ?? 0 });
    const player = this.players.find((p) => p.id === playerId);

    if (t === "join_team") {
      if (!player) return "";
      const team = typeof msg.team === "number" ? msg.team : -1;
      player.team = team === 0 || team === 1 ? team : -1;
      return "";
    }
    if (t === "rename") {
      if (player && typeof msg.name === "string") {
        player.name = msg.name.trim() || "Neighbor";
      }
      return "";
    }
    if (t === "start_pass") {
      if (playerId !== "__screen__") return "";
      this.players = this.players.filter((p) => p.id !== "pass-white" && p.id !== "pass-red");
      for (const p of this.players) p.team = -1;
      this.players.push(
        { id: "pass-white", name: "White", team: 0, color: "#f67c2b", ai: false },
        { id: "pass-red", name: "Red", team: 1, color: "#e5b800", ai: false },
      );
      this.masterId = "pass-white";
      this.phase = "playing";
      this.paused = false;
      this.passPlay = true;
      this.activeTeam = 0;
      this.activePlayerId = "pass-white";
      return "";
    }
    if (t === "start_game") {
      if (!this.isMaster(playerId)) return "";
      if (this.phase !== "lobby") return "";
      if (this.players.some((p) => !p.ai && p.team !== 0 && p.team !== 1)) return "";
      const team0 = this.players.find((p) => !p.ai && p.team === 0);
      const team1 = this.players.find((p) => !p.ai && p.team === 1);
      if (!team0 || !team1) return "";
      this.phase = "playing";
      this.paused = false;
      this.passPlay = false;
      this.activeTeam = 0;
      this.activePlayerId = team0.id;
      return "";
    }
    if (t === "config") {
      if (!this.isMaster(playerId)) return "";
      if (msg.mode === "bo3" || msg.mode === "bo5" || msg.mode === "infinite") {
        this.mode = msg.mode;
      }
      if (typeof msg.mirror === "boolean") this.mirror = msg.mirror;
      if (typeof msg.tutorial === "boolean") this.tutorial = msg.tutorial;
      return "";
    }
    if (t === "set_weapons") {
      if (this.isMaster(playerId) && Array.isArray(msg.ids)) {
        this.weapons = msg.ids.filter((x): x is string => typeof x === "string");
      }
      return "";
    }
    if (t === "set_layouts") {
      if (!this.isMaster(playerId)) return "";
      if (typeof msg.teamA === "string" && msg.teamA !== "") this.layoutsSel.teamA = msg.teamA;
      if (typeof msg.teamB === "string" && msg.teamB !== "") this.layoutsSel.teamB = msg.teamB;
      if (typeof msg.central === "string" && msg.central !== "")
        this.layoutsSel.central = msg.central;
      return "";
    }
    if (t === "preview_layout") {
      if (!this.isMaster(playerId)) return "";
      if (typeof msg.slot === "string") this.previewSlot = msg.slot;
      return "";
    }
    if (t === "ui_page") {
      if (!this.isMaster(playerId) || this.phase !== "lobby") return "";
      const page = typeof msg.page === "string" ? msg.page : "lobby";
      if (page === "settings" || page === "weapons" || page === "structures") {
        this.uiPages.set(playerId, page);
      } else {
        this.uiPages.set(playerId, "lobby");
      }
      return "";
    }
    if (t === "pause") {
      const paused = Boolean(msg.paused);
      if (this.isMaster(playerId) || playerId === "__screen__") {
        this.paused = paused;
      }
      return "";
    }
    if (t === "next_round") {
      if (
        (this.isMaster(playerId) || playerId === "__screen__") &&
        (this.phase === "roundEnd" || this.phase === "matchEnd")
      ) {
        this.phase = "playing";
      }
      return "";
    }
    if (t === "quit_match") {
      if (this.isMaster(playerId) || playerId === "__screen__") {
        this.phase = "lobby";
        this.paused = false;
        this.passPlay = false;
        this.activePlayerId = "";
        this.players = this.players.filter((p) => p.id !== "pass-white" && p.id !== "pass-red");
        if (this.masterId === "pass-white" || !this.players.some((p) => p.id === this.masterId)) {
          this.masterId = this.players.find((p) => !p.ai)?.id ?? "";
        }
        this.uiPages.clear();
      }
      return "";
    }
    if (t === "aim") {
      return "";
    }
    if (t === "trigger") {
      const pid = this.passPlay && playerId === "__screen__" ? this.activePlayerId : playerId;
      if (this.phase === "playing" && this.activePlayerId === pid && pid !== "") {
        this.triggerCount++;
      }
      return "";
    }
    if (t === "kamikaze") {
      const pid = this.passPlay && playerId === "__screen__" ? this.activePlayerId : playerId;
      if (this.phase === "playing" && this.activePlayerId === pid && pid !== "") {
        this.kamikazeCount++;
      }
      return "";
    }
    return "";
  }

  lobbyJson(): string {
    this.lobbyCalls++;
    const players = this.players.map((p) => ({
      id: p.id,
      name: p.name,
      team: p.team,
      color: p.color,
      ai: p.ai,
    }));
    const hasWhite = this.players.some((p) => !p.ai && p.team === 0);
    const hasRed = this.players.some((p) => !p.ai && p.team === 1);
    const unassigned = this.players.some((p) => !p.ai && p.team !== 0 && p.team !== 1);
    return JSON.stringify({
      t: "lobby",
      phase: this.phase,
      room: this.cfg?.room ?? "",
      mode: this.mode,
      mirror: this.mirror,
      tutorial: this.tutorial,
      masterId: this.masterId,
      players,
      weapons: [...this.weapons],
      layouts: { ...this.layoutsSel },
      previewSlot: this.previewSlot,
      canStart: this.phase === "lobby" && hasWhite && hasRed && !unassigned,
      scoreA: 0,
      scoreB: 0,
      publicOrigin: this.cfg?.publicOrigin ?? "",
      lanOrigin: this.cfg?.lanOrigin ?? "",
      joinPath: `/play?room=${this.cfg?.room ?? ""}`,
      paused: this.paused,
      passPlay: this.passPlay,
    });
  }

  viewJson(playerId: string): string {
    this.viewCalls++;
    const p = this.players.find((x) => x.id === playerId);
    const team = p ? p.team : -1;
    let view = "lobby";
    if (this.phase === "lobby") {
      const page = this.uiPages.get(playerId) ?? "lobby";
      view =
        this.isMaster(playerId) &&
        (page === "settings" || page === "weapons" || page === "structures")
          ? page
          : "lobby";
    } else if (this.phase === "playing") {
      if (this.activePlayerId === playerId) view = "yourturn";
      else if (team >= 0 && team === this.activeTeam) view = "mateturn";
      else view = "enemyturn";
    } else if (this.phase === "roundEnd") {
      view = "roundended";
    } else if (this.phase === "matchEnd") {
      view = "gameended";
    }
    return JSON.stringify({
      t: "view",
      view,
      nickname: p?.name ?? "",
      team,
      weaponId: "flamingo",
      weaponName: "Flamingo Fling",
      weaponDesc: "Pops on the fourth bounce!",
      canKamikaze: this.phase === "playing" && this.activePlayerId === playerId,
      timer: this.phase === "playing" ? 25 : 0,
      scoreA: 0,
      scoreB: 0,
      paused: this.paused,
      winnerText: "",
      tutorialTitle: "",
      tutorialText: "",
      progression: 0,
    });
  }

  snapshotJson(): string {
    this.snapshotCalls++;
    const fx = this.pendingFx.splice(0);
    const sounds = this.pendingSounds.splice(0);
    return JSON.stringify({
      t: "snapshot",
      phase: this.phase === "playing" ? "aim" : "lobby",
      room: this.cfg?.room ?? "",
      round: 1,
      mode: this.mode,
      scoreA: 0,
      scoreB: 0,
      seriesTarget: 2,
      activeTeam: this.activeTeam,
      activePlayerName: "",
      activeCharId: "",
      weaponId: "",
      weaponName: "",
      timer: 0,
      countdown: 0,
      sidesFlipped: false,
      paused: this.paused,
      passPlay: this.passPlay,
      tutorialTitle: "",
      tutorialText: "",
      triggerHint: false,
      canKamikaze: false,
      tapPrompt: null,
      banner: null,
      teams: [],
      cam: null,
      activeAim: null,
      traj: [],
      bodies: [],
      chars: [],
      bullets: [],
      fx,
      sounds,
      hazardTurns: null,
    });
  }

  queueFx(row: unknown[]): void {
    this.pendingFx.push(row);
  }

  queueSound(row: unknown[]): void {
    this.pendingSounds.push(row);
  }
}

interface ClientMsgRecord {
  id: string;
  msg: Record<string, unknown>;
}

function makeHarness(room = "ROOM", publicOrigin = "https://hoa.test", maxSteps?: number) {
  const core = new MockGameCore();
  const toClient: ClientMsgRecord[] = [];
  const toAll: Array<Record<string, unknown>> = [];
  const local: Array<Record<string, unknown>> = [];
  let clock = 0;
  const bridge = new RoomBridge({
    core,
    opts: { room, publicOrigin, ...(maxSteps === undefined ? {} : { maxSteps }) },
    callbacks: {
      onToClient: (id, msg) => toClient.push({ id, msg }),
      onToAllClients: (msg) => toAll.push(msg),
      onLocalScreen: (msg) => local.push(msg),
    },
    nowMs: () => clock,
  });
  const messagesFor = (id: string, type?: string): Array<Record<string, unknown>> =>
    toClient
      .filter((r) => r.id === id && (type === undefined || r.msg.t === type))
      .map((r) => r.msg);
  const localOfType = (type: string): Array<Record<string, unknown>> =>
    local.filter((m) => m.t === type);
  const allOfType = (type: string): Array<Record<string, unknown>> =>
    toAll.filter((m) => m.t === type);
  return {
    core,
    bridge,
    toClient,
    toAll,
    local,
    messagesFor,
    localOfType,
    allOfType,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

function joinAndHello(h: ReturnType<typeof makeHarness>, id: string, name = "Neighbor"): void {
  h.bridge.handlePeerJoin(id);
  h.bridge.handleClientMessage(id, { t: "hello", role: "controller", name, room: "ROOM" });
}

test("constructor configures core and hello registers player, welcome, lobby, view", () => {
  const h = makeHarness("Q7X2", "https://hoa.test");
  assert.deepEqual(h.core.configureCalls, [
    { room: "Q7X2", publicOrigin: "https://hoa.test", lanOrigin: "https://hoa.test" },
  ]);

  h.bridge.handlePeerJoin("c1");
  assert.equal(h.core.players.length, 0, "join alone does not add a Blood player");
  assert.equal(h.toClient.length, 0);

  h.bridge.handleClientMessage("c1", {
    t: "hello",
    role: "controller",
    name: "Alice",
    room: "Q7X2",
  });
  assert.deepEqual(h.core.addPlayerCalls, [{ id: "c1", name: "Alice" }]);
  assert.deepEqual(h.messagesFor("c1", "welcome")[0], {
    t: "welcome",
    id: "c1",
    role: "controller",
    room: "Q7X2",
    master: true,
  });
  const view = h.messagesFor("c1", "view")[0];
  assert.equal(view?.view, "lobby");
  assert.equal(view?.nickname, "Alice");

  const lobby = h.allOfType("lobby").at(-1)!;
  assert.equal(lobby.t, "lobby");
  assert.equal(lobby.publicOrigin, "https://hoa.test");
  assert.equal(lobby.lanOrigin, "https://hoa.test");
  assert.equal(lobby.joinPath, "/play?room=Q7X2");
  assert.equal(lobby.bloodMode, false);
  assert.equal(lobby.masterId, "c1");
  assert.equal(lobby.canStart, false);
  assert.ok(h.localOfType("lobby").length >= 1, "local screen receives lobby");

  // Duplicate hello does not add a second player but resends welcome/view.
  h.bridge.handleClientMessage("c1", { t: "hello", role: "controller", name: "Alice" });
  assert.equal(h.core.addPlayerCalls.length, 1);
  assert.equal(h.messagesFor("c1", "welcome").length, 2);

  // Default name when missing/blank.
  joinAndHello(h, "c2", "   ");
  assert.deepEqual(h.core.addPlayerCalls[1], { id: "c2", name: "Neighbor" });
  assert.equal(h.messagesFor("c2", "welcome")[0]!.master, false);

  // Non-controller hello ignored.
  h.bridge.handlePeerJoin("x");
  h.bridge.handleClientMessage("x", { t: "hello", role: "screen" });
  assert.equal(h.core.addPlayerCalls.length, 2);
});

test("ping gets an immediate pong reply and is not forwarded to core", () => {
  const h = makeHarness();
  joinAndHello(h, "c1");
  h.core.onMessageCalls.length = 0;
  h.bridge.handleClientMessage("c1", { t: "ping", ts: 1234 });
  assert.deepEqual(h.messagesFor("c1", "pong").at(-1), { t: "pong", ts: 1234 });
  assert.equal(h.core.onMessageCalls.length, 0);
});

test("steady tickFrame does not resend unchanged lobby, view, or master", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  h.bridge.tickFrame(0);
  const afterHello = h.toClient.length;
  const afterLobby = h.allOfType("lobby").length;
  for (let i = 0; i < 5; i++) h.bridge.tickFrame(0.016);
  assert.equal(h.toClient.length, afterHello, "no view/master resend while unchanged");
  assert.equal(h.allOfType("lobby").length, afterLobby, "no lobby resend while unchanged");
  assert.equal(h.localOfType("snapshot").length, 6, "one snapshot per frame");
});

test("disconnect keeps player for the 6s grace window then removes and reassigns master", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  joinAndHello(h, "c2", "Bob");
  joinAndHello(h, "c3", "Cara");
  assert.equal(h.core.masterId, "c1");

  // Record a sequence number for c1 before leaving.
  h.bridge.handleClientMessage("c1", {
    t: "aim",
    distance: 50,
    degree: 10,
    cancelled: false,
    touch: true,
    seq: 5,
  });

  h.bridge.handlePeerLeave("c1");
  assert.deepEqual(h.core.removePlayerCalls, [], "removal is deferred by grace window");
  assert.ok(
    h.core.players.some((p) => p.id === "c1"),
    "player still present during grace",
  );
  assert.equal(h.core.masterId, "c1", "master stays during grace");

  // Still inside the grace window: no removal, no master change.
  h.advance(5999);
  h.bridge.tickFrame(0);
  assert.deepEqual(h.core.removePlayerCalls, []);
  assert.equal(h.core.masterId, "c1");

  // Grace expires at 6000ms -> removed and master reassigned.
  h.advance(1);
  h.bridge.tickFrame(0.016);
  assert.deepEqual(h.core.removePlayerCalls, ["c1"]);
  assert.equal(h.core.masterId, "c2");

  h.bridge.tickFrame(0.016);
  assert.deepEqual(h.messagesFor("c2", "master").at(-1), { t: "master", master: true });
  assert.equal(
    h.messagesFor("c3", "master").some((m) => m.master === true),
    false,
    "non-masters do not get a spurious master true",
  );
  const lobby = h.allOfType("lobby").at(-1)!;
  assert.equal(lobby.masterId, "c2");
  assert.equal(
    (lobby.players as Array<{ id: string }>).some((p) => p.id === "c1"),
    false,
  );

  // Peer that joined but never sent hello does not call core.removePlayer.
  h.bridge.handlePeerJoin("ghost");
  h.bridge.handlePeerLeave("ghost");
  assert.deepEqual(h.core.removePlayerCalls, ["c1"]);

  // Rejoin accepts seq = 1 again because per-client seq state was cleared.
  joinAndHello(h, "c1", "Alice");
  h.core.onMessageCalls.length = 0;
  h.bridge.handleClientMessage("c1", {
    t: "aim",
    distance: 50,
    degree: 10,
    cancelled: false,
    touch: true,
    seq: 1,
  });
  assert.equal(h.core.onMessageCalls.length, 1);
  assert.equal(h.core.onMessageCalls[0]!.playerId, "c1");
});

test("reattach within grace keeps player id, team, master and cancels removal", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  joinAndHello(h, "c2", "Bob");
  h.bridge.handleClientMessage("c1", { t: "join_team", team: 1 });
  assert.equal(h.core.masterId, "c1");
  assert.equal(h.core.players.find((p) => p.id === "c1")!.team, 1);
  const addCallsBefore = h.core.addPlayerCalls.length;

  h.bridge.handlePeerLeave("c1");
  h.advance(3000);
  // New WS socket/transport reattaches with the same logical clientKey.
  joinAndHello(h, "c1", "Alice");
  assert.equal(h.core.addPlayerCalls.length, addCallsBefore, "no duplicate core player added");
  assert.deepEqual(h.core.removePlayerCalls, []);
  assert.equal(h.core.masterId, "c1", "master preserved across reconnect");
  assert.equal(h.core.players.find((p) => p.id === "c1")!.team, 1, "team preserved");
  assert.equal(h.messagesFor("c1", "welcome").at(-1)!.id, "c1");
  assert.equal(h.messagesFor("c1", "welcome").at(-1)!.master, true);
  assert.ok(h.messagesFor("c1", "view").length >= 1, "view refreshed on reattach");

  // Even well past the original deadline, the player is not removed.
  h.advance(10000);
  h.bridge.tickFrame(0.016);
  assert.deepEqual(h.core.removePlayerCalls, []);
  assert.ok(h.core.players.some((p) => p.id === "c1"));
});

test("resyncPeer re-sends current view and master even when cached as sent", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  h.bridge.tickFrame(0.016);
  const viewsBefore = h.messagesFor("c1", "view").length;
  const mastersBefore = h.messagesFor("c1", "master").length;
  assert.equal(viewsBefore, 1);
  assert.equal(mastersBefore, 0, "master unchanged since hello");
  const viewJson = JSON.stringify(h.messagesFor("c1", "view").at(-1));

  // Steady ticks send nothing new.
  h.bridge.tickFrame(0.016);
  assert.equal(h.messagesFor("c1", "view").length, viewsBefore);

  // Link failure resync must emit the same view and current master anyway.
  h.bridge.resyncPeer("c1");
  assert.equal(h.messagesFor("c1", "view").length, viewsBefore + 1);
  assert.equal(JSON.stringify(h.messagesFor("c1", "view").at(-1)), viewJson);
  assert.deepEqual(h.messagesFor("c1", "master").at(-1), { t: "master", master: true });
  // Next tick also refreshes view and master because caches were left clear.
  h.bridge.tickFrame(0.016);
  assert.equal(h.messagesFor("c1", "view").length, viewsBefore + 2);
  assert.equal(h.messagesFor("c1", "master").length, 2);
  // Steady after that.
  h.bridge.tickFrame(0.016);
  assert.equal(h.messagesFor("c1", "view").length, viewsBefore + 2);
  assert.equal(h.messagesFor("c1", "master").length, 2);
});

test("aim seq stale/duplicate drop and seq stripping before core.onMessage", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  h.core.onMessageCalls.length = 0;

  const aim = (seq: number) => ({
    t: "aim",
    distance: 120,
    degree: 45,
    cancelled: false,
    touch: true,
    seq,
  });

  h.bridge.handleClientMessage("c1", aim(1));
  assert.equal(h.core.onMessageCalls.length, 1);
  assert.deepEqual(h.core.onMessageCalls[0]!.msg, {
    t: "aim",
    distance: 120,
    degree: 45,
    cancelled: false,
    touch: true,
  });
  assert.equal("seq" in h.core.onMessageCalls[0]!.msg, false);

  h.bridge.handleClientMessage("c1", aim(1)); // duplicate
  h.bridge.handleClientMessage("c1", aim(2));
  h.bridge.handleClientMessage("c1", aim(2)); // duplicate
  h.bridge.handleClientMessage("c1", aim(4));
  h.bridge.handleClientMessage("c1", aim(3)); // out of order
  h.bridge.handleClientMessage("c1", aim(5));

  assert.equal(h.core.onMessageCalls.length, 4, "only seq 1,2,4,5 reach core");
  for (const call of h.core.onMessageCalls) {
    assert.equal("seq" in call.msg, false);
  }

  // Seq is tracked independently per client.
  joinAndHello(h, "c2", "Bob");
  h.core.onMessageCalls.length = 0;
  h.bridge.handleClientMessage("c2", aim(1));
  assert.equal(h.core.onMessageCalls.length, 1);
  assert.equal(h.core.onMessageCalls[0]!.playerId, "c2");

  // Non-numeric seq is not deduped but is still stripped.
  h.core.onMessageCalls.length = 0;
  h.bridge.handleClientMessage("c1", {
    t: "aim",
    distance: 10,
    degree: 20,
    cancelled: false,
    touch: true,
    seq: "bogus",
  });
  assert.equal(h.core.onMessageCalls.length, 1);
  assert.equal("seq" in h.core.onMessageCalls[0]!.msg, false);
});

test("msgId dedup keeps last 64 per client and strips msgId before core.onMessage", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  h.core.onMessageCalls.length = 0;
  const ctrl = (msgId: string, team: 0 | 1 = 0) => ({
    t: "join_team",
    team,
    msgId,
  });

  h.bridge.handleClientMessage("c1", ctrl("s:1", 0));
  assert.equal(h.core.onMessageCalls.length, 1);
  assert.deepEqual(h.core.onMessageCalls[0]!.msg, { t: "join_team", team: 0 });

  h.bridge.handleClientMessage("c1", ctrl("s:1", 1)); // duplicate dropped
  assert.equal(h.core.onMessageCalls.length, 1);

  for (let i = 2; i <= 65; i++) {
    h.bridge.handleClientMessage("c1", ctrl(`s:${i}`, i % 2 === 0 ? 1 : 0));
  }
  assert.equal(h.core.onMessageCalls.length, 65);

  // After 65 unique ids, s:1 was evicted (last 64 are s:2..s:65).
  h.bridge.handleClientMessage("c1", ctrl("s:1", 0));
  assert.equal(h.core.onMessageCalls.length, 66);
  // s:2 was evicted by the new s:1, s:65 is still remembered.
  h.bridge.handleClientMessage("c1", ctrl("s:65", 1));
  assert.equal(h.core.onMessageCalls.length, 66);
  h.bridge.handleClientMessage("c1", ctrl("s:2", 0));
  assert.equal(h.core.onMessageCalls.length, 67);
  for (const call of h.core.onMessageCalls) {
    assert.equal("msgId" in call.msg, false);
  }
});

test("bloodMode config is intercepted, stripped, permission-gated, and lobby updated", () => {
  const h = makeHarness("ROOM", "https://hoa.test");
  joinAndHello(h, "c1", "Alice");
  joinAndHello(h, "c2", "Bob");
  h.core.onMessageCalls.length = 0;

  const lobbyBefore = h.allOfType("lobby").length;
  h.bridge.handleClientMessage("c1", {
    t: "config",
    bloodMode: true,
    mirror: true,
    msgId: "p:1",
  });
  const configCall = h.core.onMessageCalls.find((c) => c.msg.t === "config")!;
  assert.equal(configCall.playerId, "c1");
  assert.deepEqual(configCall.msg, { t: "config", mirror: true });
  assert.equal("bloodMode" in configCall.msg, false);
  assert.equal(h.allOfType("lobby").at(-1)!.bloodMode, true);
  assert.equal(h.localOfType("lobby").at(-1)!.bloodMode, true);
  assert.ok(h.allOfType("lobby").length > lobbyBefore);
  assert.equal(h.core.mirror, true);

  // Non-master cannot toggle bloodMode, but stripped config still forwards.
  h.core.onMessageCalls.length = 0;
  h.core.mirror = false;
  h.bridge.handleClientMessage("c2", {
    t: "config",
    bloodMode: false,
    tutorial: true,
  });
  assert.equal(h.allOfType("lobby").at(-1)!.bloodMode, true);
  const c2call = h.core.onMessageCalls.find((c) => c.msg.t === "config")!;
  assert.equal(c2call.playerId, "c2");
  assert.deepEqual(c2call.msg, { t: "config", tutorial: true });
  assert.equal(h.core.tutorial, false, "core enforces master for other config keys");

  // Master toggles back off.
  h.bridge.handleClientMessage("c1", { t: "config", bloodMode: false });
  assert.equal(h.allOfType("lobby").at(-1)!.bloodMode, false);
});

test("tickFrame calls snapshotJson once per frame and drains to local screen only", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  joinAndHello(h, "c2", "Bob");
  h.core.queueFx([1, 2, 3, 4]);
  h.core.queueSound(["flamingo_fire", 0.5, 1]);

  const localSnapsBefore = h.localOfType("snapshot").length;
  const clientBefore = h.toClient.length;
  h.bridge.tickFrame(0.016);
  assert.equal(h.core.snapshotCalls, 1);
  const snap1 = h.localOfType("snapshot").at(-1)!;
  assert.equal(snap1.t, "snapshot");
  assert.equal((snap1.fx as unknown[][]).length, 1);
  assert.equal((snap1.sounds as unknown[][]).length, 1);
  assert.equal(h.toClient.length, clientBefore, "snapshots never go to controllers");
  assert.equal(
    h.toAll.some((m) => m.t === "snapshot"),
    false,
  );

  h.bridge.tickFrame(0.016);
  assert.equal(h.core.snapshotCalls, 2);
  const snap2 = h.localOfType("snapshot").at(-1)!;
  assert.equal((snap2.fx as unknown[][]).length, 0, "fx drained once");
  assert.equal((snap2.sounds as unknown[][]).length, 0, "sounds drained once");
  assert.equal(h.localOfType("snapshot").length, localSnapsBefore + 2);
});

test("tickFrame clamps dt and steps the core at fixed 0.02s (max 5 steps)", () => {
  const h = makeHarness();
  h.bridge.tickFrame(0);
  assert.deepEqual(h.core.tickCalls, []);
  h.bridge.tickFrame(0.02);
  assert.deepEqual(h.core.tickCalls, [1]);
  h.bridge.tickFrame(0.05); // 2 steps, 0.01s remainder
  assert.deepEqual(h.core.tickCalls, [1, 2]);
  h.bridge.tickFrame(0.009); // 0.019s accumulated -> 0 steps
  assert.deepEqual(h.core.tickCalls, [1, 2]);
  h.bridge.tickFrame(0.001); // reaches 0.02s -> 1 step
  assert.deepEqual(h.core.tickCalls, [1, 2, 1]);
  h.bridge.tickFrame(0.1); // 5 steps
  assert.deepEqual(h.core.tickCalls, [1, 2, 1, 5]);
  h.bridge.tickFrame(2.0); // clamped to 0.1 -> 5 steps
  assert.deepEqual(h.core.tickCalls, [1, 2, 1, 5, 5]);
  h.bridge.tickFrame(-1); // clamped to 0
  h.bridge.tickFrame(Number.NaN); // treated as 0
  assert.deepEqual(h.core.tickCalls, [1, 2, 1, 5, 5]);
  assert.equal(h.core.snapshotCalls, 9, "snapshot runs once for every tickFrame call");
});

test("tickFrame keeps realtime at 0.05s frames and retains capped backlog carry", () => {
  // 0.05s wall frames at fixed 0.02s: 20 frames = 1.0s = 50 simulation steps.
  const h = makeHarness();
  for (let i = 0; i < 20; i++) h.bridge.tickFrame(0.05);
  const total = h.core.tickCalls.reduce((sum, n) => sum + n, 0);
  assert.equal(total, 50, "0.05s frames must not fall into 0.8x slow motion");
  assert.equal(h.core.tickCalls.slice(0, 4).join(","), "2,3,2,3");

  // A capped catch-up subtracts consumed time and keeps at most one fixed step
  // of backlog instead of zeroing the accumulator.
  const capped = makeHarness("CAP", "https://hoa.test", 2);
  capped.bridge.tickFrame(0.05); // 2 steps consumed, 0.01s backlog
  assert.deepEqual(capped.core.tickCalls, [2]);
  capped.bridge.tickFrame(0.01); // backlog + 0.01 = 0.02 -> one more step
  assert.deepEqual(capped.core.tickCalls, [2, 1]);
});

test("passive TV screen never joins as a player or controls non-pass gameplay", () => {
  const h = makeHarness("HOME", "http://localhost:8787");
  for (const msg of [
    { t: "local_join", team: 0 },
    { t: "local_leave" },
    { t: "start_game" },
    { t: "aim", distance: 150, degree: 40, cancelled: false, touch: true, fromScreen: true },
    { t: "trigger" },
    { t: "kamikaze" },
  ]) {
    h.bridge.handleLocalScreenMessage(msg as Record<string, unknown>);
  }
  assert.equal(h.core.addPlayerCalls.length, 0, "big screen never adds local-screen");
  assert.equal(h.core.onMessageCalls.length, 0, "TV control messages are ignored");
  assert.equal(h.bridge.canLocalControl(), false, "TV local control disabled outside pass play");
  assert.equal(h.core.phase, "lobby");

  // With a phone master present, TV start_game stays ignored; phone starts.
  joinAndHello(h, "c1", "Alice");
  h.bridge.handleClientMessage("c1", { t: "join_team", team: 0 });
  joinAndHello(h, "c2", "Bob");
  h.bridge.handleClientMessage("c2", { t: "join_team", team: 1 });
  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({ t: "start_game" });
  assert.equal(h.core.onMessageCalls.length, 0, "TV start_game ignored");
  assert.equal(h.core.phase, "lobby");
  h.bridge.handleClientMessage("c1", { t: "start_game" });
  assert.equal(h.core.phase, "playing");
  assert.equal(
    h.core.players.some((p) => p.id === "local-screen"),
    false,
  );
  // Screen cannot aim/trigger while controller c1 has the active turn.
  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({
    t: "aim",
    distance: 150,
    degree: 45,
    cancelled: false,
    touch: true,
    fromScreen: true,
  });
  h.bridge.handleLocalScreenMessage({ t: "trigger" });
  h.bridge.handleLocalScreenMessage({ t: "kamikaze" });
  assert.equal(h.core.onMessageCalls.length, 0);
});

test("phone master Start requires both teams and no AI fill; Start disabled until White + Red", () => {
  const h = makeHarness("ROOM", "https://hoa.test");
  joinAndHello(h, "c1", "Alice");
  h.bridge.handleClientMessage("c1", { t: "join_team", team: 0 });
  const lobbyOneTeam = h.allOfType("lobby").at(-1)!;
  assert.equal(lobbyOneTeam.canStart, false, "one team cannot start");
  assert.equal(lobbyOneTeam.passPlay, false);
  h.core.onMessageCalls.length = 0;
  h.bridge.handleClientMessage("c1", { t: "start_game" });
  assert.equal(h.core.phase, "lobby", "Start with Red empty is rejected");

  // Second phone unassigned still blocks Start.
  joinAndHello(h, "c2", "Bob");
  h.bridge.handleClientMessage("c1", { t: "start_game" });
  assert.equal(h.core.phase, "lobby", "unassigned connected phone blocks start");
  h.bridge.handleClientMessage("c2", { t: "join_team", team: 0 });
  assert.equal(h.allOfType("lobby").at(-1)!.canStart, false, "same team cannot start");
  h.bridge.handleClientMessage("c2", { t: "join_team", team: 1 });
  assert.equal(h.allOfType("lobby").at(-1)!.canStart, true, "opposite teams can start");
  h.bridge.handleClientMessage("c1", { t: "start_game" });
  assert.equal(h.core.phase, "playing");
  assert.equal(
    h.core.players.some((p) => p.id === "local-screen"),
    false,
  );
  assert.equal(h.core.players.filter((p) => p.ai).length, 0, "no AI players exist");
  assert.equal(h.core.activePlayerId, "c1");
});

test("local screen starts pass and play; local controls enabled only in passPlay", () => {
  const h = makeHarness("PASS1", "https://hoa.test");
  joinAndHello(h, "c1", "Alice");
  h.bridge.handleClientMessage("c1", { t: "join_team", team: 0 });
  h.core.onMessageCalls.length = 0;
  // Phone cannot start pass play; only local screen path is accepted.
  h.bridge.handleClientMessage("c1", { t: "start_pass" });
  assert.equal(h.core.onMessageCalls.length, 0, "phone start_pass ignored");
  assert.equal(h.core.phase, "lobby");

  h.bridge.handleLocalScreenMessage({ t: "start_pass", fromScreen: true });
  assert.equal(h.core.phase, "playing");
  assert.equal(h.core.passPlay, true);
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "__screen__");
  assert.equal(h.core.onMessageCalls.at(-1)!.msg.t, "start_pass");
  assert.equal(h.bridge.canLocalControl(), true, "local control enabled in pass play");
  assert.equal(h.core.activePlayerId, "pass-white");

  // Local aim/trigger/kamikaze forward to core as __screen__ (core maps to active pass player).
  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({
    t: "aim",
    distance: 150,
    degree: 45,
    cancelled: false,
    touch: true,
    fromScreen: true,
  });
  h.bridge.handleLocalScreenMessage({ t: "trigger" });
  h.bridge.handleLocalScreenMessage({ t: "kamikaze" });
  assert.equal(h.core.onMessageCalls.length, 3);
  assert.ok(h.core.onMessageCalls.every((c) => c.playerId === "__screen__"));
  assert.deepEqual(
    h.core.onMessageCalls.map((c) => c.msg.t),
    ["aim", "trigger", "kamikaze"],
  );
  assert.equal("fromScreen" in h.core.onMessageCalls[0]!.msg, false);
  assert.equal(h.core.triggerCount, 1);
  assert.equal(h.core.kamikazeCount, 1);

  // Pause / next_round / quit_match from screen route via __screen__.
  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({ t: "pause", paused: true });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "__screen__");
  assert.equal(h.core.paused, true);
  h.bridge.handleLocalScreenMessage({ t: "pause", paused: false });
  assert.equal(h.core.paused, false);
  h.core.phase = "roundEnd";
  h.bridge.handleLocalScreenMessage({ t: "next_round" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "__screen__");
  assert.equal(h.core.phase, "playing");
  assert.equal(h.core.passPlay, true, "next round stays in pass play");
  h.bridge.handleLocalScreenMessage({ t: "quit_match" });
  assert.equal(h.core.phase, "lobby");
  assert.equal(h.core.passPlay, false);
  assert.equal(h.bridge.canLocalControl(), false, "local control disabled after quit");

  // Non-pass local aim/trigger are rejected again.
  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({
    t: "aim",
    distance: 120,
    degree: 30,
    cancelled: false,
    touch: true,
    fromScreen: true,
  });
  h.bridge.handleLocalScreenMessage({ t: "trigger" });
  assert.equal(h.core.onMessageCalls.length, 0);
});

test("big screen pause routes via __screen__ regardless of phone master", () => {
  const h = makeHarness("ROOM", "https://hoa.test");
  joinAndHello(h, "c1", "Alice");
  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({ t: "pause", paused: true });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "__screen__");
  assert.deepEqual(h.core.onMessageCalls.at(-1)!.msg, { t: "pause", paused: true });
  assert.equal(h.core.paused, true);
  h.bridge.handleLocalScreenMessage({ t: "pause", paused: false });
  assert.equal(h.core.paused, false);
});

test("canLocalControl stays false on passive big screen", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  assert.equal(h.bridge.canLocalControl(), false);
  h.core.phase = "playing";
  h.core.activePlayerId = "c1";
  h.bridge.tickFrame(0.016);
  assert.equal(h.bridge.canLocalControl(), false);
});

test("end overlay next_round and quit_match work after all phones leave without host player", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  h.bridge.handleClientMessage("c1", { t: "join_team", team: 0 });
  assert.equal(h.core.masterId, "c1");
  h.core.phase = "roundEnd";
  h.bridge.handlePeerLeave("c1");
  h.advance(6000);
  h.bridge.tickFrame(0.016);
  assert.deepEqual(h.core.removePlayerCalls, ["c1"]);
  assert.equal(h.core.masterId, "");

  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({ t: "next_round" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "__screen__");
  assert.equal(h.core.phase, "playing");
  assert.equal(
    h.core.addPlayerCalls.some((c) => c.id === "local-screen"),
    false,
  );

  h.bridge.handleLocalScreenMessage({ t: "quit_match" });
  assert.equal(h.core.phase, "lobby");
  assert.equal(
    h.core.addPlayerCalls.some((c) => c.id === "local-screen"),
    false,
  );
});

test("lobby is emitted on change and diffed across frames", () => {
  const h = makeHarness();
  h.bridge.tickFrame(0.016);
  const lobbyCount = h.localOfType("lobby").length;
  assert.equal(lobbyCount, 1, "first frame emits initial lobby");
  h.bridge.tickFrame(0.016);
  h.bridge.tickFrame(0.016);
  assert.equal(h.localOfType("lobby").length, lobbyCount, "unchanged lobby skipped");

  joinAndHello(h, "c1", "Alice");
  const afterHello = h.localOfType("lobby").length;
  assert.ok(afterHello > lobbyCount);
  h.bridge.tickFrame(0.016);
  assert.equal(h.localOfType("lobby").length, afterHello);

  h.bridge.handleClientMessage("c1", { t: "join_team", team: 1 });
  const afterTeam = h.localOfType("lobby").length;
  assert.equal(afterTeam, afterHello + 1, "team change emits lobby promptly");
  const lobby = h.localOfType("lobby").at(-1)!;
  const player = (lobby.players as Array<{ id: string; team: number }>).find((p) => p.id === "c1");
  assert.equal(player?.team, 1);
  h.bridge.tickFrame(0.016);
  assert.equal(h.localOfType("lobby").length, afterTeam);
});

test("binaryFrames path skips snapshotJson, metaJson, and lobbyJson when revs are unchanged", () => {
  const core = new MockGameCore();
  let metaRev = 1;
  let lobbyRev = 1;
  let frameBinCalls = 0;
  let metaJsonCalls = 0;
  let hasSounds = false;
  const binBuf = new Float32Array(FRAME_HEADER_FLOATS + BODY_STRIDE);
  const binCore: GameCoreEngine = Object.assign(core, {
    frameBin(): Float32Array {
      frameBinCalls++;
      binBuf.fill(0);
      binBuf[FRAME_H_VERSION] = 1;
      binBuf[FRAME_H_META_REV] = metaRev;
      binBuf[FRAME_H_LOBBY_REV] = lobbyRev;
      binBuf[FRAME_H_BODY_COUNT] = 1;
      binBuf[FRAME_H_TIMER] = 19.5;
      binBuf[FRAME_H_PHASE_CODE] = FRAME_PHASE_AIM;
      binBuf[FRAME_H_FLAGS] = hasSounds ? FRAME_FLAG_HAS_SOUND_EVENTS : 0;
      // 1 body row
      binBuf[FRAME_HEADER_FLOATS] = 42;
      binBuf[FRAME_HEADER_FLOATS + 1] = -10;
      binBuf[FRAME_HEADER_FLOATS + 2] = -38;
      binBuf[FRAME_HEADER_FLOATS + 4] = 4;
      binBuf[FRAME_HEADER_FLOATS + 5] = 2;
      binBuf[FRAME_HEADER_FLOATS + 8] = 1;
      binBuf[FRAME_HEADER_FLOATS + 10] = 0;
      return binBuf;
    },
    metaJson(): string {
      metaJsonCalls++;
      const sounds = hasSounds ? [["boom", 1, 1]] : [];
      hasSounds = false;
      return JSON.stringify({
        t: "meta",
        metaRev,
        lobbyRev,
        phase: "aim",
        room: "BIN1",
        round: 1,
        mode: "bo5",
        scoreA: 0,
        scoreB: 0,
        seriesTarget: 3,
        activeTeam: 0,
        activePlayerName: "White",
        activeCharId: "betty",
        weaponId: "flamingo",
        weaponName: "Flamingo Fling",
        sidesFlipped: false,
        paused: false,
        passPlay: true,
        tutorialTitle: "",
        tutorialText: "",
        canKamikaze: true,
        banner: { title: "", sub: "", kind: "none" },
        teams: [],
        sounds,
      });
    },
  });

  const frames: LiveFrame[] = [];
  const bridge = new RoomBridge({
    core: binCore,
    opts: { room: "BIN1", publicOrigin: "https://hoa.test", binaryFrames: true, maxSteps: 2 },
    callbacks: {
      onToClient: () => {},
      onToAllClients: () => {},
      onLocalScreen: () => {},
      onBinaryFrame: (f) => frames.push(f),
    },
  });

  // Frame 1: reads frameBin + initial metaJson + initial lobbyJson; never snapshotJson.
  bridge.tickFrame(0.02);
  assert.equal(core.snapshotCalls, 0);
  assert.equal(frameBinCalls, 1);
  assert.equal(metaJsonCalls, 1);
  assert.equal(core.lobbyCalls, 1);
  assert.equal(frames.length, 1);
  assert.equal(frames[0]!.bodyCount, 1);
  assert.equal(frames[0]!.weaponId, "flamingo");

  // Next 10 frames with unchanged revs: ZERO metaJson, ZERO lobbyJson, ZERO snapshotJson!
  for (let i = 0; i < 10; i++) bridge.tickFrame(0.02);
  assert.equal(core.snapshotCalls, 0);
  assert.equal(frameBinCalls, 11);
  assert.equal(metaJsonCalls, 1, "steady frames parse zero metaJson");
  assert.equal(core.lobbyCalls, 1, "steady frames call zero lobbyJson");

  // Sound event flag triggers metaJson once without bumping metaRev.
  hasSounds = true;
  bridge.tickFrame(0.02);
  assert.equal(metaJsonCalls, 2);
  assert.equal(frames.at(-1)!.sounds?.length, 1);

  // Next frame has no sounds -> metaJson skipped again.
  bridge.tickFrame(0.02);
  assert.equal(metaJsonCalls, 2);

  // Meta and lobby rev bumps trigger exactly one update each.
  metaRev = 2;
  lobbyRev = 2;
  bridge.tickFrame(0.02);
  assert.equal(metaJsonCalls, 3);
  assert.equal(core.lobbyCalls, 2);

  // On-demand SnapshotMsg synthesis matches binary contents.
  const snap = liveFrameToSnapshot(bridge.getLiveFrame());
  assert.ok(snap);
  assert.equal(snap.phase, "aim");
  assert.equal(snap.weaponId, "flamingo");
  assert.equal(snap.bodies?.length, 1);
  assert.equal(snap.bodies?.[0]?.[0], 42);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { RoomBridge } from "../src/room-bridge";
import type { GameCoreConfig, GameCoreEngine } from "../src/wasm-core";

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
  solo = false;
  mode: "bo3" | "bo5" | "infinite" = "bo5";
  stream = false;
  mirror = false;
  tutorial = false;
  weapons: string[] = ["flamingo", "leafblower"];
  layoutsSel = { teamA: "split-level", teamB: "mansion", central: "driveway-ramp" };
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
    if (t === "start_solo") {
      if (!player) return "";
      this.phase = "playing";
      this.paused = false;
      this.solo = true;
      player.team = 0;
      for (const p of this.players) {
        if (p.id !== playerId) p.team = p.ai ? 1 : -1;
      }
      if (!this.players.some((p) => p.ai)) {
        this.players.push({
          id: "ai-1",
          name: "AI Purple",
          team: 1,
          color: "#888888",
          ai: true,
        });
      }
      if (!this.masterId || !this.players.some((p) => p.id === this.masterId)) {
        this.masterId = playerId;
      }
      this.activeTeam = 0;
      this.activePlayerId = playerId;
      return "";
    }
    if (t === "start_game") {
      if (!this.isMaster(playerId)) return "";
      const team0 = this.players.find((p) => !p.ai && p.team === 0);
      const team1 = this.players.find((p) => !p.ai && p.team === 1);
      const first = team0 ?? team1;
      if (!first) return "";
      this.phase = "playing";
      this.paused = false;
      this.solo = false;
      this.activeTeam = first.team;
      this.activePlayerId = first.id;
      return "";
    }
    if (t === "config") {
      if (!this.isMaster(playerId)) return "";
      if (msg.mode === "bo3" || msg.mode === "bo5" || msg.mode === "infinite") {
        this.mode = msg.mode;
      }
      if (typeof msg.stream === "boolean") this.stream = msg.stream;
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
      if (this.isMaster(playerId) || playerId === "__screen__" || this.solo) {
        this.paused = paused;
      }
      return "";
    }
    if (t === "next_round") {
      if (this.isMaster(playerId) && (this.phase === "roundEnd" || this.phase === "matchEnd")) {
        this.phase = "playing";
      }
      return "";
    }
    if (t === "quit_match") {
      if (this.isMaster(playerId)) {
        this.phase = "lobby";
        this.paused = false;
        this.solo = false;
        this.activePlayerId = "";
        this.uiPages.clear();
      }
      return "";
    }
    if (t === "aim") {
      return "";
    }
    if (t === "trigger") {
      if (this.phase === "playing" && this.activePlayerId === playerId) this.triggerCount++;
      return "";
    }
    if (t === "kamikaze") {
      if (this.phase === "playing" && this.activePlayerId === playerId) this.kamikazeCount++;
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
    const humansOnTeams = this.players.filter((p) => !p.ai && p.team >= 0).length;
    return JSON.stringify({
      t: "lobby",
      phase: this.phase,
      room: this.cfg?.room ?? "",
      mode: this.mode,
      stream: this.stream,
      mirror: this.mirror,
      tutorial: this.tutorial,
      masterId: this.masterId,
      players,
      weapons: [...this.weapons],
      layouts: { ...this.layoutsSel },
      previewSlot: this.previewSlot,
      canStart: this.phase === "lobby" && humansOnTeams >= 1,
      scoreA: 0,
      scoreB: 0,
      publicOrigin: this.cfg?.publicOrigin ?? "",
      lanOrigin: this.cfg?.lanOrigin ?? "",
      joinPath: `/play?room=${this.cfg?.room ?? ""}`,
      paused: this.paused,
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

function makeHarness(room = "ROOM", publicOrigin = "https://hoa.test") {
  const core = new MockGameCore();
  const toClient: ClientMsgRecord[] = [];
  const toAll: Array<Record<string, unknown>> = [];
  const local: Array<Record<string, unknown>> = [];
  let clock = 0;
  const bridge = new RoomBridge({
    core,
    opts: { room, publicOrigin },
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
    stream: true,
    msgId: "p:1",
  });
  const configCall = h.core.onMessageCalls.find((c) => c.msg.t === "config")!;
  assert.equal(configCall.playerId, "c1");
  assert.deepEqual(configCall.msg, { t: "config", stream: true });
  assert.equal("bloodMode" in configCall.msg, false);
  assert.equal(h.allOfType("lobby").at(-1)!.bloodMode, true);
  assert.equal(h.localOfType("lobby").at(-1)!.bloodMode, true);
  assert.ok(h.allOfType("lobby").length > lobbyBefore);
  assert.equal(h.core.stream, true);

  // Non-master cannot toggle bloodMode, but stripped config still forwards.
  h.core.onMessageCalls.length = 0;
  h.core.stream = false;
  h.bridge.handleClientMessage("c2", {
    t: "config",
    bloodMode: false,
    stream: true,
  });
  assert.equal(h.allOfType("lobby").at(-1)!.bloodMode, true);
  const c2call = h.core.onMessageCalls.find((c) => c.msg.t === "config")!;
  assert.equal(c2call.playerId, "c2");
  assert.deepEqual(c2call.msg, { t: "config", stream: true });
  assert.equal(h.core.stream, false, "core enforces master for other config keys");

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

test("local screen Start Match auto-joins This Screen and starts without phones", () => {
  const h = makeHarness("HOME", "http://localhost:8787");

  // start_game with no players auto-adds local-screen on Green (becomes master).
  h.bridge.handleLocalScreenMessage({ t: "start_game" });
  assert.deepEqual(h.core.addPlayerCalls.at(-1), { id: "local-screen", name: "This Screen" });
  assert.equal(h.core.players.find((p) => p.id === "local-screen")!.team, 0);
  assert.equal(h.core.masterId, "local-screen");
  assert.equal(h.core.phase, "playing");
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "local-screen");
  assert.equal(h.core.onMessageCalls.at(-1)!.msg.t, "start_game");

  // Back to lobby for the join/solo checks.
  h.bridge.handleLocalScreenMessage({ t: "quit_match" });
  assert.equal(h.core.phase, "lobby");
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "local-screen");

  // local_join keeps the existing local player and joins the chosen team.
  h.bridge.handleLocalScreenMessage({ t: "local_join", team: 1 });
  assert.equal(h.core.players.find((p) => p.id === "local-screen")!.team, 1);
  assert.equal(h.core.masterId, "local-screen");
  let lobby = h.allOfType("lobby").at(-1)!;
  assert.equal(lobby.masterId, "local-screen");
  assert.equal(lobby.canStart, true);
  assert.equal((lobby.players as Array<{ id: string }>).length, 1);
  assert.equal(h.core.addPlayerCalls.filter((c) => c.id === "local-screen").length, 1);

  // Repeat local_join changes team without re-adding player.
  h.bridge.handleLocalScreenMessage({ t: "local_join", team: 0 });
  assert.equal(h.core.players.find((p) => p.id === "local-screen")!.team, 0);
  assert.equal(h.core.addPlayerCalls.filter((c) => c.id === "local-screen").length, 1);

  // Local screen starts solo, then aims/triggers/kamikazes on its own turn.
  h.bridge.handleLocalScreenMessage({ t: "start_solo" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "local-screen");
  assert.equal(h.core.phase, "playing");
  assert.equal(h.core.activePlayerId, "local-screen");
  h.bridge.tickFrame(0.016);

  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({
    t: "aim",
    distance: 150,
    degree: 40,
    cancelled: false,
    touch: true,
    fromScreen: true,
  });
  const aimCall = h.core.onMessageCalls.at(-1)!;
  assert.equal(aimCall.playerId, "local-screen");
  assert.deepEqual(aimCall.msg, {
    t: "aim",
    distance: 150,
    degree: 40,
    cancelled: false,
    touch: true,
  });
  assert.equal("fromScreen" in aimCall.msg, false);

  h.bridge.handleLocalScreenMessage({ t: "trigger" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "local-screen");
  assert.equal(h.core.onMessageCalls.at(-1)!.msg.t, "trigger");
  h.bridge.handleLocalScreenMessage({ t: "kamikaze" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "local-screen");
  assert.equal(h.core.onMessageCalls.at(-1)!.msg.t, "kamikaze");

  // Local screen bloodMode toggle updates immediately and strips bloodMode.
  const lobbyCount = h.allOfType("lobby").length;
  h.bridge.handleLocalScreenMessage({ t: "config", bloodMode: true });
  assert.equal(h.allOfType("lobby").at(-1)!.bloodMode, true);
  assert.equal(h.localOfType("lobby").at(-1)!.bloodMode, true);
  assert.ok(h.allOfType("lobby").length > lobbyCount);
  assert.deepEqual(h.core.onMessageCalls.at(-1)!.msg, { t: "config" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "local-screen");
  lobby = h.allOfType("lobby").at(-1)!;
  assert.equal(lobby.bloodMode, true);
});

test("local screen admin routes to master while controller owns the active turn", () => {
  const h = makeHarness("ROOM", "https://hoa.test");
  joinAndHello(h, "c1", "Alice");
  h.core.onMessageCalls.length = 0;

  // Screen UI messages route to masterId when local screen has not joined.
  h.bridge.handleLocalScreenMessage({ t: "ui_page", page: "settings" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "c1");
  assert.deepEqual(h.core.onMessageCalls.at(-1)!.msg, { t: "ui_page", page: "settings" });
  h.bridge.tickFrame(0.016);
  assert.equal(h.messagesFor("c1", "view").at(-1)!.view, "settings");

  h.bridge.handleLocalScreenMessage({ t: "preview_layout", slot: "central", dir: "right" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "c1");
  assert.equal(h.core.previewSlot, "central");
  h.bridge.handleLocalScreenMessage({ t: "pause", paused: true });
  assert.equal(h.core.paused, true);

  // Screen join_team/start_game admin actions go through master.
  h.bridge.handleLocalScreenMessage({ t: "join_team", team: 0 });
  assert.equal(h.core.players.find((p) => p.id === "c1")!.team, 0);
  h.bridge.handleLocalScreenMessage({ t: "start_game" });
  // Local screen auto-joins the team with fewer humans (Purple) while the
  // match still starts via controller master c1.
  assert.equal(h.core.players.find((p) => p.id === "local-screen")!.team, 1);
  assert.equal(h.core.phase, "playing");
  assert.equal(h.core.activePlayerId, "c1");
  h.bridge.tickFrame(0.016);
  assert.equal(h.messagesFor("c1", "view").at(-1)!.view, "yourturn");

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
  assert.equal(h.core.onMessageCalls.length, 0);
  h.bridge.handleLocalScreenMessage({ t: "trigger" });
  assert.equal(h.core.onMessageCalls.length, 0);

  // Controller aim still forwards with seq stripped.
  h.bridge.handleClientMessage("c1", {
    t: "aim",
    distance: 100,
    degree: 30,
    cancelled: false,
    touch: true,
    seq: 1,
  });
  assert.equal(h.core.onMessageCalls.length, 1);
  assert.equal(h.core.onMessageCalls[0]!.playerId, "c1");
  assert.equal("seq" in h.core.onMessageCalls[0]!.msg, false);
});

test("canLocalControl returns true on local screen turn and false during a phone turn", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  h.bridge.handleClientMessage("c1", { t: "join_team", team: 0 });
  h.bridge.handleLocalScreenMessage({ t: "local_join", team: 0 });
  h.bridge.handleLocalScreenMessage({ t: "start_solo" });
  assert.equal(h.core.players.find((p) => p.id === "local-screen")!.team, 0);
  assert.equal(h.core.activePlayerId, "local-screen");
  assert.equal(h.bridge.canLocalControl(), true, "yourturn allows local aim");

  // trigger view also allows local control (e.g. bouncing special shot).
  const origViewJson = h.core.viewJson.bind(h.core);
  h.core.viewJson = (id: string) =>
    id === "local-screen" ? JSON.stringify({ t: "view", view: "trigger" }) : origViewJson(id);
  assert.equal(h.bridge.canLocalControl(), true, "trigger view allows local aim");
  h.core.viewJson = origViewJson;

  // Phone on the same team has the active turn: local screen must not hijack.
  h.core.players.find((p) => p.id === "c1")!.team = 0;
  h.core.activeTeam = 0;
  h.core.activePlayerId = "c1";
  assert.equal(h.bridge.canLocalControl(), false, "phone turn blocks local aim");

  // No local player: reject when a phone currently has a yourturn/trigger view.
  const h2 = makeHarness();
  joinAndHello(h2, "c1", "Alice");
  h2.core.phase = "playing";
  h2.core.activeTeam = 0;
  h2.core.activePlayerId = "c1";
  h2.bridge.tickFrame(0.016);
  assert.equal(h2.bridge.canLocalControl(), false, "phone yourturn blocks local aim");
  h2.core.activePlayerId = "";
  h2.bridge.tickFrame(0.016);
  assert.equal(h2.bridge.canLocalControl(), true, "no active phone turn allows local aim");
});

test("local screen aim with no players promotes local-screen as admin", () => {
  const h = makeHarness();
  h.bridge.handleLocalScreenMessage({
    t: "aim",
    distance: 80,
    degree: 20,
    cancelled: false,
    touch: true,
    fromScreen: true,
  });
  assert.equal(h.core.onMessageCalls.length, 1);
  // No phone master exists, so the bridge registers This Screen and routes
  // admin actions through it instead of the synthetic __screen__ id.
  assert.deepEqual(h.core.addPlayerCalls.at(-1), { id: "local-screen", name: "This Screen" });
  assert.equal(h.core.onMessageCalls[0]!.playerId, "local-screen");
  assert.deepEqual(h.core.onMessageCalls[0]!.msg, {
    t: "aim",
    distance: 80,
    degree: 20,
    cancelled: false,
    touch: true,
  });
});

test("local Solo vs AI makes This Screen the solo owner even with a phone on Green", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  h.bridge.handleClientMessage("c1", { t: "join_team", team: 0 });
  assert.equal(h.core.masterId, "c1");
  h.bridge.tickFrame(0.016);
  assert.equal(h.messagesFor("c1", "view").at(-1)!.view, "lobby");

  h.bridge.handleLocalScreenMessage({ t: "start_solo" });
  assert.equal(h.core.masterId, "c1", "phone master is unchanged");
  assert.equal(h.core.phase, "playing");
  assert.equal(h.core.solo, true);
  assert.equal(h.core.players.find((p) => p.id === "local-screen")!.team, 0);
  assert.equal(h.core.players.find((p) => p.id === "c1")!.team, -1);
  assert.equal(h.core.activePlayerId, "local-screen");

  // Local aim/trigger work on the big screen's own turn.
  h.bridge.tickFrame(0.016);
  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({
    t: "aim",
    distance: 120,
    degree: 35,
    cancelled: false,
    touch: true,
    fromScreen: true,
  });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "local-screen");
  h.bridge.handleLocalScreenMessage({ t: "trigger" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "local-screen");
  assert.equal(h.core.triggerCount, 1);
});

test("end overlay next_round and quit_match work after all phones leave", () => {
  const h = makeHarness();
  joinAndHello(h, "c1", "Alice");
  h.bridge.handleClientMessage("c1", { t: "join_team", team: 0 });
  assert.equal(h.core.masterId, "c1");

  // Simulate roundEnd then the only phone disconnecting past grace.
  h.core.phase = "roundEnd";
  h.bridge.handlePeerLeave("c1");
  h.advance(6000);
  h.bridge.tickFrame(0.016);
  assert.deepEqual(h.core.removePlayerCalls, ["c1"]);
  assert.equal(h.core.masterId, "");

  // Big screen Next Round adds local-screen (becomes master) and succeeds.
  h.core.onMessageCalls.length = 0;
  h.bridge.handleLocalScreenMessage({ t: "next_round" });
  assert.equal(h.core.onMessageCalls.at(-1)!.playerId, "local-screen");
  assert.equal(h.core.phase, "playing");
  assert.equal(h.core.masterId, "local-screen");

  h.bridge.handleLocalScreenMessage({ t: "quit_match" });
  assert.equal(h.core.phase, "lobby");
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

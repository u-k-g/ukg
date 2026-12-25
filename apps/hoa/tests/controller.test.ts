import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WEAPON_IDS,
  SFX_IDS,
  type LobbyMsg,
  type ServerMsg,
  type ViewMsg,
  type ViewId,
} from "../src/protocol";
import {
  applyServerMessage,
  applyViewMessage,
  configMsg,
  createControllerState,
  createKamikazeState,
  cycleLayoutId,
  displayedView,
  hostBannerText,
  joinTeamMsg,
  linkBadgeText,
  openSubpage,
  previewDirMsg,
  renameMsg,
  resetKamikaze,
  tapKamikaze,
  toggleWeaponSelection,
  triggerCue,
} from "../src/controller-core";
import { hasFinderPatterns, makeQrMatrix } from "../src/qr";
import { getTeamParam } from "../src/net";
import {
  fixtureControllerMessages,
  fixtureLobby,
  fixtureScreenMessages,
  fixtureSnapshot,
  fixtureTick,
} from "../src/fixtures";

function sampleLobby(overrides: Partial<LobbyMsg> = {}): LobbyMsg {
  return { ...fixtureLobby(), ...overrides };
}

test("reducer handles welcome, master, lobby, hud, pong and unknown snapshot", () => {
  let s = createControllerState("HOME");
  assert.equal(displayedView(s), "lobby");
  s = applyServerMessage(s, {
    t: "welcome",
    id: "p9",
    role: "controller",
    room: "HOME",
    master: true,
  });
  assert.equal(s.id, "p9");
  assert.equal(s.isMaster, true);
  assert.equal(s.connected, true);
  s = applyServerMessage(s, { t: "master", master: false });
  assert.equal(s.isMaster, false);

  const lobby = sampleLobby({
    mode: "bo3",
    scoreA: 2,
    scoreB: 1,
    players: [
      { id: "p9", name: "Pat", team: 1, color: "#f67c2b", ai: false },
      { id: "p1", name: "Alex", team: 0, color: "#e5b800", ai: false },
    ],
    layouts: { teamA: "mansion", teamB: "townhomes", central: "neighborhood" },
  });
  s = applyServerMessage(s, lobby);
  assert.equal(s.lobby?.mode, "bo3");
  assert.equal(s.team, 1);
  assert.equal(s.nickname, "Pat");
  assert.equal(s.scoreA, 2);
  assert.equal(s.scoreB, 1);
  assert.equal(s.lobby?.layouts.central, "neighborhood");

  s = applyServerMessage(s, { t: "hud", timer: 12.4 });
  assert.equal(s.timer, 12.4);

  const before = s;
  s = applyServerMessage(s, { t: "pong", ts: 123 });
  assert.equal(s, before, "pong does not mutate controller state");
  s = applyServerMessage(s, {
    t: "snapshot",
    phase: "aim",
    activeTeam: 0,
    bodies: [],
  });
  assert.equal(s, before, "snapshots are ignored by controllers");
});

test("all viewIds apply and map to displayed views", () => {
  let s = createControllerState("HOME");
  s = applyServerMessage(s, {
    t: "welcome",
    id: "p1",
    role: "controller",
    room: "HOME",
    master: true,
  });
  const views: ViewId[] = [
    "lobby",
    "settings",
    "weapons",
    "structures",
    "yourturn",
    "trigger",
    "waiting",
    "mateturn",
    "enemyturn",
    "spectator",
    "roundended",
    "gameended",
    "menu",
  ];
  for (const view of views) {
    const msg: ViewMsg = {
      t: "view",
      view,
      nickname: "Alex",
      team: 0,
      weaponId: "leafblower",
      canKamikaze: view === "yourturn",
      timer: 17.5,
      scoreA: 1,
      scoreB: 2,
      paused: view === "trigger",
      winnerText: view === "roundended" || view === "gameended" ? "White wins!" : "",
      tutorialTitle: "Tutorial title",
      tutorialText: "Tutorial text",
      progression: 2,
    };
    s = applyServerMessage(s, msg);
    assert.equal(displayedView(s), view === "menu" ? "lobby" : view, `view ${view}`);
    assert.equal(s.weaponId, "leafblower");
    assert.equal(s.weaponName, "Leaf Blower Blast");
    assert.match(s.weaponDesc, /blast pod/i);
    assert.equal(s.canKamikaze, view === "yourturn");
    assert.equal(s.timer, 17.5);
    assert.equal(s.scoreA, 1);
    assert.equal(s.scoreB, 2);
    assert.equal(s.paused, view === "trigger");
    assert.equal(s.tutorialTitle, "Tutorial title");
    assert.equal(s.progression, 2);
  }
  // Timers from hud update without a view message.
  s = applyServerMessage(s, { t: "hud", timer: 4.2 });
  assert.equal(s.timer, 4.2);
  // Explicit weaponName/weaponDesc from server override lookups.
  s = applyServerMessage(s, {
    t: "view",
    view: "trigger",
    weaponId: "skyrocket",
    weaponName: "Skyrocket Loop",
    weaponDesc: "Custom server desc",
  });
  assert.equal(s.weaponName, "Skyrocket Loop");
  assert.equal(s.weaponDesc, "Custom server desc");
  assert.equal(s.serverView, "trigger");
});

test("optimistic subpage navigation is synced by authoritative views", () => {
  let s = createControllerState("HOME");
  s = applyServerMessage(s, { t: "view", view: "lobby" });
  const opened = openSubpage(s, "settings");
  assert.equal(opened.msg.t, "ui_page");
  assert.equal(opened.msg.page, "settings");
  s = opened.state;
  assert.equal(displayedView(s), "settings");
  assert.equal(s.serverView, "lobby");

  // Authoritative view echoes settings and clears the override.
  s = applyServerMessage(s, { t: "view", view: "settings" });
  assert.equal(displayedView(s), "settings");
  assert.equal(s.localOverride, null);

  // Local back to lobby is immediate, then synced.
  s = openSubpage(s, "lobby").state;
  assert.equal(displayedView(s), "lobby");
  s = applyServerMessage(s, { t: "view", view: "lobby" });
  assert.equal(s.localOverride, null);

  // An authoritative turn view overrides any local page.
  s = openSubpage(s, "weapons").state;
  assert.equal(displayedView(s), "weapons");
  s = applyServerMessage(s, { t: "view", view: "yourturn", canKamikaze: true });
  assert.equal(displayedView(s), "yourturn");
  assert.equal(s.localOverride, null);

  const direct = applyViewMessage(createControllerState("HOME"), { t: "view", view: "structures" });
  assert.equal(displayedView(direct), "structures");
});

test("weapon selection keeps canonical order and non-empty invariant", () => {
  const all = [...WEAPON_IDS];
  // Removing keeps canonical order.
  let res = toggleWeaponSelection([...all].reverse(), "boulder");
  assert.equal(res.rejected, false);
  assert.deepEqual(
    res.ids,
    WEAPON_IDS.filter((id) => id !== "boulder"),
  );
  // Adding back puts it in canonical position.
  res = toggleWeaponSelection(res.ids, "boulder");
  assert.deepEqual(res.ids, [...WEAPON_IDS]);
  // Deselecting the last one is rejected.
  res = toggleWeaponSelection(["granola"], "granola");
  assert.equal(res.rejected, true);
  assert.deepEqual(res.ids, ["granola"]);
  // Unknown IDs are ignored.
  res = toggleWeaponSelection(["flamingo", "not-a-weapon"], "bogus");
  assert.deepEqual(res.ids, ["flamingo"]);
  assert.equal(res.rejected, false);
  // Property: any random sequence never empties and always canonical.
  let selected = [...WEAPON_IDS];
  let seed = 1234567;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let i = 0; i < 300; i++) {
    const id = WEAPON_IDS[Math.floor(rnd() * WEAPON_IDS.length)]!;
    const out = toggleWeaponSelection(selected, id);
    assert.ok(out.ids.length >= 1);
    assert.deepEqual(
      out.ids,
      WEAPON_IDS.filter((w) => out.ids.includes(w)),
    );
    selected = out.ids;
  }
});

test("layout cycling wraps within slot kinds", () => {
  assert.equal(cycleLayoutId("teamA", "split-level", "right"), "mansion");
  assert.equal(cycleLayoutId("teamA", "split-level", "left"), "garden-court");
  assert.equal(cycleLayoutId("teamA", "garden-court", "down"), "split-level");
  assert.equal(cycleLayoutId("teamA", "mansion", "up"), "split-level");
  assert.equal(cycleLayoutId("teamA", "random", "right"), "split-level");
  assert.equal(cycleLayoutId("teamA", "random", "left"), "garden-court");
  assert.equal(cycleLayoutId("central", "neighborhood", "right"), "neighborhood");
  assert.equal(cycleLayoutId("central", "neighborhood", "left"), "neighborhood");
  assert.equal(cycleLayoutId("central", "random", "right"), "neighborhood");
  assert.equal(cycleLayoutId("central", "random", "left"), "neighborhood");
  assert.equal(cycleLayoutId("teamB", "garden-court", "right"), "split-level");
  assert.equal(previewDirMsg("teamB", "left").t, "preview_layout");
});

test("kamikaze two-tap confirm with expiry and reset", () => {
  let k = createKamikazeState();
  let r = tapKamikaze(k, 1000);
  assert.equal(r.fire, false);
  assert.equal(r.mode, "arm");
  assert.match(r.hint, /Confirm/);
  k = r.state;
  assert.equal(k.armedAt, 1000);
  // Second tap inside 3s fires exactly once.
  r = tapKamikaze(k, 2200);
  assert.equal(r.fire, true);
  assert.equal(r.mode, "fire");
  k = r.state;
  assert.equal(k.fired, true);
  assert.equal(k.armedAt, null);
  // Further taps ignored until reset.
  r = tapKamikaze(k, 2300);
  assert.equal(r.fire, false);
  assert.equal(r.mode, "ignored");

  // Tap after > 3s does not fire; it re-arms with expired mode.
  k = createKamikazeState();
  k = tapKamikaze(k, 0).state;
  r = tapKamikaze(k, 3001);
  assert.equal(r.fire, false);
  assert.equal(r.mode, "expired");
  assert.equal(r.state.armedAt, 3001);
  assert.equal(r.state.fired, false);
  // Boundary: exactly 3000ms still fires.
  k = tapKamikaze(createKamikazeState(), 500).state;
  r = tapKamikaze(k, 3500);
  assert.equal(r.fire, true);
  assert.equal(resetKamikaze().armedAt, null);
  assert.equal(resetKamikaze().fired, false);
});

test("action message builders match canonical shapes", () => {
  assert.deepEqual(joinTeamMsg(1), { t: "join_team", team: 1 });
  assert.deepEqual(joinTeamMsg(-1), { t: "join_team", team: -1 });
  assert.deepEqual(renameMsg("  Alex  "), { t: "rename", name: "Alex" });
  assert.deepEqual(renameMsg("   "), { t: "rename", name: "Neighbor" });
  const longRename = renameMsg("x".repeat(40));
  assert.ok(longRename.t === "rename" && longRename.name.length === 16);
  assert.deepEqual(configMsg({ mode: "bo3" }), { t: "config", mode: "bo3" });
  assert.deepEqual(configMsg({ tutorial: true }), { t: "config", tutorial: true });
  assert.deepEqual(previewDirMsg("central", "up"), {
    t: "preview_layout",
    slot: "central",
    dir: "up",
  });
});

test("host presence banner and link badge text helpers", () => {
  assert.equal(hostBannerText("online"), "");
  assert.equal(hostBannerText("waiting"), "Waiting");
  assert.equal(hostBannerText("offline"), "Offline");
  assert.equal(linkBadgeText("p2p", 4), "P2P · 4 ms");
  assert.equal(linkBadgeText("cloud", 23.4), "Cloud · 23 ms");
  assert.equal(linkBadgeText("p2p", null), "P2P");
  assert.equal(linkBadgeText("cloud", null), "Cloud");
  assert.equal(linkBadgeText("p2p", Number.NaN), "P2P");
  assert.equal(linkBadgeText("cloud", -5), "Cloud · 0 ms");
});

test("QR matrices have valid finder patterns and differ by URL", () => {
  const pub = makeQrMatrix("https://hoa.ukg.one/play?room=HOME");
  assert.ok(pub.size >= 21 && pub.size <= 177);
  assert.equal(pub.modules.length, pub.size);
  assert.equal(pub.modules[0]!.length, pub.size);
  assert.equal(hasFinderPatterns(pub), true);
  const lan = makeQrMatrix("http://192.168.68.100:8080/play?room=HOME");
  assert.equal(hasFinderPatterns(lan), true);
  assert.notDeepEqual(pub.modules, lan.modules);
  const same = makeQrMatrix("https://hoa.ukg.one/play?room=HOME");
  assert.deepEqual(pub.modules, same.modules);
  const roomB = makeQrMatrix("https://hoa.ukg.one/play?room=ABCD");
  assert.notDeepEqual(pub.modules, roomB.modules);
});

test("audio SFX_IDS contains only sound effects (no music/ambience)", () => {
  assert.ok(SFX_IDS.length > 40);
  for (const id of SFX_IDS) {
    assert.ok(!id.startsWith("music_"), `unexpected music id ${id}`);
    assert.ok(!id.includes("ambience"), `unexpected ambience id ${id}`);
  }
  for (const required of [
    "flamingo_fire",
    "flamingo_boom",
    "citation_hit",
    "break_brick",
    "neighbor_yell",
    "powerup_get",
  ]) {
    assert.ok(SFX_IDS.includes(required), `missing ${required}`);
  }
});

test("ingame fixture snapshot is rich and realistic", () => {
  const s = fixtureSnapshot("ingame");
  assert.equal(s.phase, "aim");
  assert.equal(s.activeTeam, 0);
  assert.equal(s.activeCharId, "betty");
  assert.equal(s.cam?.pip, true);
  const bodies = s.bodies ?? [];
  assert.ok(bodies.length > 300, `bodies ${bodies.length}`);
  const left = bodies.filter((b) => Number(b[1]) < -30).length;
  const right = bodies.filter((b) => Number(b[1]) > 30).length;
  assert.ok(left >= 150, `left house blocks ${left}`);
  assert.ok(right >= 150, `right house blocks ${right}`);
  // Rotated blocks exist in roofs, varied materials.
  assert.ok(bodies.some((b) => Math.abs(Number(b[3])) > 10));
  const mats = new Set(bodies.map((b) => Number(b[7])));
  assert.ok(mats.size >= 7, `materials ${[...mats].join(",")}`);
  // Damaged blocks.
  assert.ok(bodies.some((b) => Number(b[8]) < 0.4));
  // Crates of both kinds in neutral structure.
  assert.ok(bodies.some((b) => (Number(b[9]) & 2) !== 0));
  assert.ok(bodies.some((b) => (Number(b[9]) & 4) !== 0));
  // All body rows are 11 elements with structure team ownership (0/1/-1).
  for (const b of bodies) assert.equal(b.length, 11);
  assert.ok(
    bodies.some((b) => Number(b[10]) === 0),
    "team 0 house blocks",
  );
  assert.ok(
    bodies.some((b) => Number(b[10]) === 1),
    "team 1 house blocks",
  );
  assert.ok(
    bodies.some((b) => Number(b[10]) === -1),
    "neutral blocks",
  );
  // HUD badges: 6 per team with dead skull entries.
  assert.equal(s.teams?.length, 2);
  for (const team of s.teams ?? []) {
    assert.equal(team.chars.length, 6);
  }
  assert.ok((s.teams?.[0]?.chars ?? []).some((c) => !c.alive));
  assert.ok((s.teams?.[1]?.chars ?? []).some((c) => !c.alive));
  assert.ok((s.teams?.[0]?.chars ?? []).some((c) => c.active));
  // Active characters, aim and trajectory dots.
  const chars = s.chars ?? [];
  assert.ok(chars.length >= 6);
  for (const c of chars) assert.equal(c.length, 8);
  assert.ok(chars.some((c) => Number(c[7]) === 1));
  assert.ok(s.activeAim?.visible);
  assert.ok((s.traj ?? []).length >= 12);
  // Bullets, fx, sounds all non-empty.
  assert.ok((s.bullets ?? []).length >= 5);
  for (const b of s.bullets ?? []) {
    assert.equal(b.length, 6);
    const kind = Number(b[0]);
    assert.ok(kind >= 0 && kind <= 14);
  }
  assert.ok((s.fx ?? []).length >= 5);
  assert.ok((s.sounds ?? []).length >= 3);
  // Fixture tick keeps it alive and preserves trigger hint behavior.
  const t1 = fixtureTick(s, 1);
  assert.ok(Array.isArray(t1.fx));
  const tg = fixtureSnapshot("trigger");
  assert.equal(tg.triggerHint, true);
  assert.ok(tg.tapPrompt);
  const tg2 = fixtureTick(tg, 2);
  assert.equal(tg2.triggerHint, true);
  assert.ok(tg2.tapPrompt);
  assert.ok((tg2.bullets ?? []).length > 0);
});

test("fixtures cover screen/controller roles for required names", () => {
  for (const kind of ["lobby", "ingame", "trigger", "roundEnd", "structures-preview"]) {
    const msgs = fixtureScreenMessages(kind);
    assert.ok(msgs.length >= 1);
    assert.ok(msgs.every((m) => typeof m.t === "string"));
  }
  for (const kind of [
    "lobby",
    "yourturn",
    "trigger",
    "weapons",
    "structures",
    "settings",
    "roundEnd",
    "gameEnd",
  ]) {
    const msgs: ServerMsg[] = fixtureControllerMessages(kind);
    let state = createControllerState("HOME");
    for (const m of msgs) state = applyServerMessage(state, m);
    assert.ok(state.id.length > 0);
    assert.ok(state.lobby);
  }
});

test("team deep-link query parsing accepts 0/white and 1/red", () => {
  assert.equal(getTeamParam("?team=0"), 0);
  assert.equal(getTeamParam("?team=1"), 1);
  assert.equal(getTeamParam("?team=white"), 0);
  assert.equal(getTeamParam("?team=red"), 1);
  assert.equal(getTeamParam("?team=2"), null);
  assert.equal(getTeamParam(""), null);
});

test("trigger cues stay short for tap weapons", () => {
  assert.equal(triggerCue("skyrocket"), "Straighten");
  assert.equal(triggerCue("triples"), "Split");
  assert.equal(triggerCue("granola"), "Burst");
  assert.equal(triggerCue("squirrel"), "Hop");
  assert.equal(triggerCue("drone"), "Drop");
  assert.equal(triggerCue("flamingo"), "Now");
});

test("spectator and waiting views map to terse controller screens", () => {
  let s = applyServerMessage(createControllerState("HOME"), {
    t: "view",
    view: "spectator",
    team: -1,
  });
  assert.equal(displayedView(s), "spectator");
  s = applyServerMessage(s, { t: "view", view: "waiting", team: 0 });
  assert.equal(displayedView(s), "waiting");
});

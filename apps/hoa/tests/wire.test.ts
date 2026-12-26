import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AIM_PACKET_BYTES,
  HUD_PACKET_BYTES,
  OP_AIM,
  OP_KAMIKAZE,
  OP_MASTER,
  OP_NEXT_ROUND,
  OP_P2P_PING,
  OP_P2P_PONG,
  OP_PAUSE,
  OP_PING,
  OP_PONG,
  OP_RETURN_LOBBY,
  OP_START_GAME,
  OP_START_PASS,
  OP_TRIGGER,
  PING_PACKET_BYTES,
  decodeClientMsg,
  decodeCtrlEnvelope,
  decodeDoInit,
  decodeLobbyBin,
  decodeRelayWithId,
  decodeRtcSignal,
  decodeServerMsg,
  decodeViewBin,
  encodeAim,
  encodeAimScratch,
  encodeClientMsg,
  encodeCtrlAck,
  encodeCtrlEnvelope,
  encodeDoInit,
  encodeLobbyBin,
  encodePing,
  encodePingScratch,
  encodeRelayAll,
  encodeRelayFrom,
  encodeRelayTo,
  encodeRtcSignal,
  encodeServerMsg,
  encodeViewBin,
} from "../src/wire";
import type { LobbyMsg, ViewMsg } from "../src/protocol";

test("wire packet sizes match exact byte contract", () => {
  const aim = encodeAim(45.5, 123.25, true, false);
  assert.equal(aim.byteLength, AIM_PACKET_BYTES);
  assert.equal(AIM_PACKET_BYTES, 10);
  assert.equal(aim[0], OP_AIM);

  const aimScratch = encodeAimScratch(12, 50, false, true);
  assert.equal(aimScratch.byteLength, 10);
  const decodedAim = decodeClientMsg(aimScratch);
  assert.equal(decodedAim?.t, "aim");
  assert.equal(decodedAim?.degree, 12);
  assert.equal(decodedAim?.distance, 50);
  assert.equal(decodedAim?.touch, false);
  assert.equal(decodedAim?.cancelled, true);

  assert.equal(encodeClientMsg({ t: "trigger" }).byteLength, 1);
  assert.equal(encodeClientMsg({ t: "trigger" })[0], OP_TRIGGER);
  assert.equal(encodeClientMsg({ t: "kamikaze" }).byteLength, 1);
  assert.equal(encodeClientMsg({ t: "kamikaze" })[0], OP_KAMIKAZE);
  assert.equal(encodeClientMsg({ t: "start_game" }).byteLength, 1);
  assert.equal(encodeClientMsg({ t: "start_game" })[0], OP_START_GAME);
  assert.equal(encodeClientMsg({ t: "start_pass" }).byteLength, 1);
  assert.equal(encodeClientMsg({ t: "start_pass" })[0], OP_START_PASS);
  assert.equal(encodeClientMsg({ t: "next_round" }).byteLength, 1);
  assert.equal(encodeClientMsg({ t: "next_round" })[0], OP_NEXT_ROUND);
  assert.equal(encodeClientMsg({ t: "quit_match" }).byteLength, 1);
  assert.equal(encodeClientMsg({ t: "quit_match" })[0], OP_RETURN_LOBBY);

  const pause = encodeClientMsg({ t: "pause", paused: true });
  assert.equal(pause.byteLength, 2);
  assert.equal(pause[0], OP_PAUSE);
  assert.deepEqual(decodeClientMsg(pause), { t: "pause", paused: true });

  const join = encodeClientMsg({ t: "join_team", team: -1 });
  assert.equal(join.byteLength, 2);
  assert.deepEqual(decodeClientMsg(join), { t: "join_team", team: -1 });

  const hud = encodeServerMsg({ t: "hud", timer: 18.5 });
  assert.equal(hud.byteLength, HUD_PACKET_BYTES);
  assert.equal(HUD_PACKET_BYTES, 5);
  assert.equal(decodeServerMsg(hud)?.timer, 18.5);

  const master = encodeServerMsg({ t: "master", master: true });
  assert.equal(master.byteLength, 2);
  assert.equal(master[0], OP_MASTER);
  assert.deepEqual(decodeServerMsg(master), { t: "master", master: true });

  for (const op of [OP_PING, OP_PONG, OP_P2P_PING, OP_P2P_PONG]) {
    const p = encodePing(op, 123456.75);
    assert.equal(p.byteLength, PING_PACKET_BYTES);
    assert.equal(PING_PACKET_BYTES, 9);
    const ps = encodePingScratch(op, 999.5);
    assert.equal(ps.byteLength, 9);
  }
});

test("wire control messages, ctrl envelope, and rtc signals round-trip cleanly", () => {
  const msgs: Array<Record<string, unknown>> = [
    { t: "hello", role: "controller", room: "ABCD", name: "Alice", clientKey: "k_12345678" },
    { t: "rename", name: "Zoe" },
    { t: "config", mode: "bo3", mirror: true, tutorial: false, bloodMode: true },
    { t: "set_weapons", ids: ["flamingo", "boulder", "drone"] },
    { t: "set_layouts", teamA: "mansion", central: "neighborhood" },
    { t: "preview_layout", slot: "teamB", dir: "left" },
    { t: "ui_page", page: "weapons" },
    { t: "__attach", clientKey: "k_abc12345" },
    { t: "__ctrl_ack", msgId: "s1:42" },
  ];
  for (const m of msgs) {
    const enc = encodeClientMsg(m);
    assert.ok(enc.byteLength > 0);
    assert.deepEqual(decodeClientMsg(enc), m);
  }

  // Reliable ctrl envelope
  const env = encodeCtrlEnvelope("sess:7", encodeClientMsg({ t: "trigger" }));
  const unEnv = decodeCtrlEnvelope(env);
  assert.equal(unEnv?.msgId, "sess:7");
  assert.deepEqual(decodeClientMsg(unEnv!.inner), { t: "trigger" });
  assert.deepEqual(decodeClientMsg(env), { t: "trigger", msgId: "sess:7" });
  assert.deepEqual(decodeServerMsg(encodeCtrlAck("sess:7")), {
    t: "__ctrl_ack",
    msgId: "sess:7",
  });

  // WebRTC signaling binary (zero JSON even for SDP/ICE)
  const offer = { t: "rtc-offer", sdp: "v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n" };
  assert.deepEqual(decodeRtcSignal(encodeRtcSignal(offer)), offer);
  const answer = { t: "rtc-answer", sdp: "v=0\r\ns=answer\r\n" };
  assert.deepEqual(decodeRtcSignal(encodeRtcSignal(answer)), answer);
  const ice = {
    t: "rtc-ice",
    candidate: {
      candidate: "candidate:1 1 UDP 2122252543 127.0.0.1 5000 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "abcd",
    },
  };
  assert.deepEqual(decodeRtcSignal(encodeRtcSignal(ice)), ice);
  assert.deepEqual(decodeRtcSignal(encodeRtcSignal({ t: "rtc-ice", candidate: null })), {
    t: "rtc-ice",
    candidate: null,
  });
  assert.deepEqual(decodeRtcSignal(encodeRtcSignal({ t: "rtc-start" })), { t: "rtc-start" });
});

test("wire lobby, view, and DO relay envelopes round-trip", () => {
  const lobby: LobbyMsg = {
    t: "lobby",
    phase: "playing",
    room: "XY12",
    mode: "bo5",
    mirror: true,
    tutorial: false,
    masterId: "c_111",
    players: [{ id: "c_111", name: "Alice", team: 0, color: "#f67c2b", ai: false }],
    weapons: ["flamingo", "boulder"],
    layouts: { teamA: "mansion", teamB: "random", central: "neighborhood" },
    previewSlot: "central",
    canStart: false,
    scoreA: 2,
    scoreB: 1,
    publicOrigin: "https://hoa.ukg.one",
    lanOrigin: "https://hoa.ukg.one",
    joinPath: "/play?room=XY12",
    paused: true,
    passPlay: false,
    bloodMode: true,
  };
  assert.deepEqual(decodeLobbyBin(encodeLobbyBin(lobby)), lobby);

  const view: ViewMsg = {
    t: "view",
    view: "yourturn",
    nickname: "Alice",
    team: 0,
    weaponId: "flamingo",
    weaponName: "Flamingo",
    weaponDesc: "Bouncy bird",
    canKamikaze: true,
    timer: 22,
    scoreA: 2,
    scoreB: 1,
    paused: false,
    winnerText: "",
    tutorialTitle: "ROUND 1",
    tutorialText: "Pull back and release",
    progression: 3,
  };
  assert.deepEqual(decodeViewBin(encodeViewBin(view)), view);

  const inner = encodeClientMsg({ t: "trigger" });
  const to = encodeRelayTo("c_abc", inner);
  const toDec = decodeRelayWithId(to);
  assert.equal(toDec?.id, "c_abc");
  assert.deepEqual(toDec?.inner, inner);

  const from = encodeRelayFrom("c_xyz", inner);
  const fromDec = decodeRelayWithId(from);
  assert.equal(fromDec?.id, "c_xyz");
  assert.deepEqual(fromDec?.inner, inner);

  const all = encodeRelayAll(inner);
  assert.deepEqual(all.subarray(1), inner);

  const init = encodeDoInit("TEST", ["c_1", "c_2"]);
  assert.deepEqual(decodeDoInit(init), { room: "TEST", controllers: ["c_1", "c_2"] });
});

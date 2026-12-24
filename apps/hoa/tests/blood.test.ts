import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyForcedBlood,
  bayer4,
  bayerAt,
  bayerNormalized,
  bloodRemapColor,
  bloodToggle,
  mulberry32,
  parseBloodParam,
  stampPolygon,
} from "../src/blood-core";
import {
  applyServerMessage,
  configMsg,
  createControllerState,
  toggleWeaponSelection,
} from "../src/controller-core";
import { fixtureControllerMessages, fixtureLobby, fixtureScreenMessages } from "../src/fixtures";
import { WEAPON_IDS, type LobbyMsg } from "../src/protocol";

function lobbyWithoutBloodMode(): LobbyMsg {
  const l = fixtureLobby();
  delete l.bloodMode;
  return l;
}

test("bloodMode defaults to false when lobby field is absent", () => {
  assert.equal(createControllerState("HOME").bloodMode, false);
  const lobby = lobbyWithoutBloodMode();
  assert.equal(lobby.bloodMode, undefined);
  let state = createControllerState("HOME");
  state = applyServerMessage(state, lobby);
  assert.equal(state.bloodMode, false);
  assert.equal(state.lobby?.bloodMode, undefined);
  assert.equal(fixtureLobby().bloodMode, false);
});

test("lobby.bloodMode applies and resets through the controller reducer", () => {
  let state = createControllerState("HOME");
  state = applyServerMessage(state, { ...fixtureLobby(), bloodMode: true });
  assert.equal(state.bloodMode, true);
  assert.equal(state.lobby?.bloodMode, true);
  state = applyServerMessage(state, { ...fixtureLobby(), bloodMode: false });
  assert.equal(state.bloodMode, false);
  // Missing field on a later lobby message falls back to false.
  state = applyServerMessage(state, { ...fixtureLobby(), bloodMode: true });
  state = applyServerMessage(state, lobbyWithoutBloodMode());
  assert.equal(state.bloodMode, false);
});

test("blood toggle helpers emit {t:'config', bloodMode:boolean}", () => {
  const a = bloodToggle(undefined);
  assert.equal(a.next, true);
  assert.deepEqual(a.msg, { t: "config", bloodMode: true });
  const b = bloodToggle(false);
  assert.equal(b.next, true);
  assert.deepEqual(b.msg, { t: "config", bloodMode: true });
  const c = bloodToggle(true);
  assert.equal(c.next, false);
  assert.deepEqual(c.msg, { t: "config", bloodMode: false });
  assert.equal(typeof c.msg.bloodMode, "boolean");
  assert.deepEqual(configMsg({ bloodMode: true }), { t: "config", bloodMode: true });
  assert.deepEqual(configMsg({ bloodMode: false }), { t: "config", bloodMode: false });
  // Existing config partials remain unchanged.
  assert.deepEqual(configMsg({ mode: "bo5" }), { t: "config", mode: "bo5" });
});

test("weapon selection non-empty invariant is untouched by Blood Mode", () => {
  const res = toggleWeaponSelection(["flamingo"], "flamingo");
  assert.equal(res.rejected, true);
  assert.deepEqual(res.ids, ["flamingo"]);
  const added = toggleWeaponSelection(["flamingo"], "drone");
  assert.deepEqual(added.ids, ["flamingo", "drone"]);
  assert.equal(toggleWeaponSelection(WEAPON_IDS.slice(0, 1), WEAPON_IDS[0]!).rejected, true);
});

test("stamp polygon helper is deterministic and bounded", () => {
  const a = stampPolygon(240, 60, 7, 2.5);
  const b = stampPolygon(240, 60, 7, 2.5);
  assert.deepEqual(a, b);
  assert.ok(a.length >= 8);
  const other = stampPolygon(240, 60, 8, 2.5);
  assert.notDeepEqual(a, other);
  assert.equal(a.length, other.length);
  for (const [x, y] of a) {
    assert.ok(x >= 0 && x <= 240, `x out of bounds: ${x}`);
    assert.ok(y >= 0 && y <= 60, `y out of bounds: ${y}`);
  }
  // Small strips stay bounded too.
  const strip = stampPolygon(180, 4, 42, 0.9);
  assert.deepEqual(strip, stampPolygon(180, 4, 42, 0.9));
  for (const [x, y] of strip) {
    assert.ok(x >= 0 && x <= 180);
    assert.ok(y >= 0 && y <= 4);
  }
  // Seeded PRNG is deterministic.
  const r1 = mulberry32(123);
  const r2 = mulberry32(123);
  for (let i = 0; i < 6; i++) assert.equal(r1(), r2());
});

test("Bayer matrix helper is deterministic and covers 0..15", () => {
  const m = Array.from(bayer4());
  assert.deepEqual(m, [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]);
  assert.deepEqual(Array.from(bayer4()), m);
  assert.deepEqual(
    [...m].sort((x, y) => x - y),
    Array.from({ length: 16 }, (_, i) => i),
  );
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      assert.equal(bayerAt(x, y), bayerAt(x + 4, y + 4));
      const v = bayerNormalized(x, y);
      assert.ok(v > 0 && v < 1);
    }
  }
  assert.equal(bayerAt(0, 0), 0);
  assert.equal(bayerAt(1, 0), 8);
  assert.equal(bayerAt(3, 3), 5);
});

test("?blood=1 parsing and forced-blood fixture mapping", () => {
  assert.equal(parseBloodParam("?fixture=ingame&blood=1"), true);
  assert.equal(parseBloodParam("?fixture=ingame&blood=true"), true);
  assert.equal(parseBloodParam("?fixture=ingame&blood=0"), false);
  assert.equal(parseBloodParam("?fixture=ingame"), false);
  assert.equal(parseBloodParam(""), false);

  const screenOff = applyForcedBlood(fixtureScreenMessages("lobby"), false);
  assert.equal(screenOff[0]!.t, "lobby");
  if (screenOff[0]!.t === "lobby") assert.equal(screenOff[0]!.bloodMode, false);
  const screenOn = applyForcedBlood(fixtureScreenMessages("lobby"), true);
  if (screenOn[0]!.t === "lobby") assert.equal(screenOn[0]!.bloodMode, true);

  const controllerOff = applyForcedBlood(fixtureControllerMessages("settings"), false);
  const lobbyOff = controllerOff.find((m) => m.t === "lobby");
  assert.ok(lobbyOff && lobbyOff.t === "lobby" && lobbyOff.bloodMode === false);
  const controllerOn = applyForcedBlood(fixtureControllerMessages("settings"), true);
  const lobbyOn = controllerOn.find((m) => m.t === "lobby");
  assert.ok(lobbyOn && lobbyOn.t === "lobby" && lobbyOn.bloodMode === true);
  // Non-lobby messages are passed through untouched.
  assert.equal(controllerOn[0]!.t, "welcome");
});

test("color remap into the blood register is deterministic", () => {
  assert.equal(bloodRemapColor("#ffffff"), bloodRemapColor("#ffffff"));
  assert.notEqual(bloodRemapColor("#ffffff"), "#ffffff");
  assert.equal(bloodRemapColor("not-a-color"), "not-a-color");
  const semi = bloodRemapColor("rgba(255,120,110,0.45)");
  assert.match(semi, /^rgba\(\d+,\d+,\d+,0\.45\)$/);
  const skin = bloodRemapColor("#f9c9a3");
  assert.match(skin, /^#[0-9a-f]{6}$/);
});

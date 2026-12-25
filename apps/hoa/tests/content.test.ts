import { test } from "node:test";
import assert from "node:assert/strict";
import content from "../src/generated/content.json";
import {
  BULLET_KINDS,
  BULLET_KIND_INDEX,
  CHARACTERS,
  CHAR_IDS,
  CHAR_STATES,
  GRAVITY,
  LAYOUTS,
  LAYOUT_CENTRAL_IDS,
  LAYOUT_NAMES,
  LAYOUT_NEUTRAL_IDS,
  LAYOUT_TEAM_IDS,
  MATERIALS,
  MATERIAL_IDS,
  MAX_CHARACTERS_PER_TEAM,
  MAX_TURN_TIME,
  MODES,
  POWERUPS,
  SFX_IDS,
  SPECIAL_WEAPON_ID,
  TEAM_NAMES,
  WEAPON_IDS,
  WEAPONS,
  layoutKindForSlot,
  layoutName,
  layoutsForSlot,
  weaponDesc,
  weaponName,
} from "../src/protocol";

test("generated content matches canonical Blood tables", () => {
  assert.equal(content.characters.length, 9);
  assert.deepEqual(
    content.characters.map((c) => [c.id, c.name, c.defaultWeapon]),
    [
      ["betty", "Betty", "flamingo"],
      ["ron", "Ron", "leafblower"],
      ["hank", "Hank", "boulder"],
      ["pete", "Pete", "citation"],
      ["chad", "Chad", "skyrocket"],
      ["mort", "Mort", "triples"],
      ["nora", "Nora", "granola"],
      ["gus", "Gus", "squirrel"],
      ["twins", "The Twins", "drone"],
    ],
  );
  assert.deepEqual(content.characters[0], {
    id: "betty",
    name: "Betty",
    defaultWeapon: "flamingo",
    bio: "Lawn perfectionist",
    height: 2,
    width: 1.1,
  });
  for (const c of content.characters) {
    assert.ok(c.bio.length > 0);
    assert.ok(c.height > 0 && c.width > 0);
  }

  assert.deepEqual(content.weaponIds, [
    "flamingo",
    "leafblower",
    "boulder",
    "citation",
    "skyrocket",
    "triples",
    "granola",
    "squirrel",
    "drone",
  ]);
  assert.equal(content.specialWeaponId, "selflaunch");
  assert.deepEqual(Object.keys(content.weapons), [...content.weaponIds, content.specialWeaponId]);
  for (const id of Object.keys(content.weapons)) {
    const w = content.weapons[id as keyof typeof content.weapons];
    assert.equal(w.id, id);
    assert.ok(w.name.length > 0 && w.desc.length > 0);
  }
  assert.deepEqual(content.weapons.flamingo, {
    id: "flamingo",
    name: "Flamingo Fling",
    desc: "Bounces, pops on 4th hit",
  });
  assert.deepEqual(content.weapons.selflaunch, {
    id: "selflaunch",
    name: "Lawn Chair Launch",
    desc: "Launch yourself",
  });

  assert.deepEqual(
    content.materials.map((m) => m.id),
    [
      "thatch",
      "shrub",
      "furniture",
      "lumber",
      "brick",
      "concrete",
      "pumice",
      "granite",
      "foundation",
    ],
  );
  assert.deepEqual(
    content.materials.map((m) => m.hp),
    [10, 10, 1, 80, 120, 220, 120, 5000000, 5000000],
  );
  assert.equal(content.materials[0]!.name, "Thatch shingle");
  assert.equal(content.materials[8]!.name, "Bedrock foundation");

  assert.deepEqual(content.bulletKinds, [
    "flamingo",
    "leafblower",
    "boulder",
    "citation",
    "skyrocket",
    "tri_main",
    "tri_mini",
    "gran_main",
    "gran_mini",
    "squirrel",
    "squirrel_mini",
    "drone",
    "drone_bomb",
    "hail",
    "lawnchair",
  ]);

  assert.deepEqual(Object.keys(content.powerups), [
    "fence",
    "bouncecastle",
    "hailstorm",
    "upgrade",
  ]);
  assert.deepEqual(content.powerups, {
    fence: {
      id: "fence",
      name: "Privacy Fence",
      desc: "Three white picket panels absorb the next incoming shots for 2 turns.",
    },
    bouncecastle: {
      id: "bouncecastle",
      name: "Bounce House",
      desc: "A sliding bouncy bar patrols the yard for 2 turns and reflects shots.",
    },
    hailstorm: {
      id: "hailstorm",
      name: "Insurance Hailstorm",
      desc: "Breaks on your next turn — hail hits everyone!",
    },
    upgrade: {
      id: "upgrade",
      name: "Curb Appeal",
      desc: "Supercharges your launcher for your next shot.",
    },
  });

  assert.deepEqual(
    content.layouts.map((l) => [l.id, l.name, l.kind, l.approxBlocks]),
    [
      ["split-level", "Split-Level", "team", 150],
      ["mansion", "The McMansion", "team", 160],
      ["condo-tower", "Condo Tower", "team", 210],
      ["townhomes", "Townhomes Row", "team", 155],
      ["floating-lots", "Floating Lots", "team", 160],
      ["club-gazebo", "Clubhouse Gazebo", "team", 135],
      ["prepper-bunker", "Prepper Bunker", "team", 185],
      ["garden-court", "Garden Court", "team", 150],
      ["garden-maze", "Garden Maze", "neutral", 35],
      ["trampoline-park", "Bounce Yard", "neutral", 30],
      ["pump-well", "Pump House Well", "neutral", 70],
      ["sky-rocks", "Sky Rocks", "neutral", 30],
      ["teeter-pile", "Junk Pile", "neutral", 35],
      ["demolition-rig", "Demolition Rig", "special", 12],
    ],
  );

  assert.deepEqual(content.charStates, [
    "idle",
    "aim",
    "fire",
    "taunt",
    "dead",
    "dance",
    "afraid",
    "angry",
    "ready",
    "suicide",
  ]);

  assert.equal(content.sfxIds.length, 61);
  assert.equal(new Set(content.sfxIds).size, 61);
  assert.equal(content.sfxIds[0], "ui_click");
  assert.equal(content.sfxIds[60], "neighbor_panic");
  for (const id of content.sfxIds) {
    assert.ok(id !== "ambience" && !id.startsWith("music_"), `unexpected track ${id}`);
  }

  assert.deepEqual(content.modes, ["bo3", "bo5", "infinite"]);
  assert.deepEqual(content.teamNames, ["White", "Red"]);
  assert.deepEqual(content.constants, {
    maxTurnTime: 25,
    maxCharactersPerTeam: 6,
    gravity: 9.81,
  });
});

test("protocol exports derive from generated content with unchanged values and order", () => {
  assert.strictEqual(CHARACTERS, content.characters);
  assert.deepEqual(
    CHAR_IDS,
    content.characters.map((c) => c.id),
  );
  assert.strictEqual(WEAPON_IDS, content.weaponIds);
  assert.equal(SPECIAL_WEAPON_ID, "selflaunch");
  assert.strictEqual(WEAPONS, content.weapons);
  assert.strictEqual(MATERIALS, content.materials);
  assert.deepEqual(
    MATERIAL_IDS,
    content.materials.map((m) => m.id),
  );
  assert.strictEqual(BULLET_KINDS, content.bulletKinds);
  assert.deepEqual(
    BULLET_KIND_INDEX,
    Object.fromEntries(content.bulletKinds.map((k, i) => [k, i])),
  );
  assert.strictEqual(POWERUPS, content.powerups);
  assert.strictEqual(LAYOUTS, content.layouts);
  assert.strictEqual(CHAR_STATES, content.charStates);
  assert.strictEqual(SFX_IDS, content.sfxIds);
  assert.strictEqual(TEAM_NAMES, content.teamNames);
  assert.strictEqual(MODES, content.modes);

  assert.equal(MAX_TURN_TIME, 25);
  assert.equal(MAX_CHARACTERS_PER_TEAM, 6);
  assert.equal(GRAVITY, 9.81);
  assert.equal(MAX_TURN_TIME, content.constants.maxTurnTime);
  assert.equal(MAX_CHARACTERS_PER_TEAM, content.constants.maxCharactersPerTeam);
  assert.equal(GRAVITY, content.constants.gravity);

  assert.deepEqual(LAYOUT_NAMES, Object.fromEntries(content.layouts.map((l) => [l.id, l.name])));
  const expectedTeams = content.layouts.filter((l) => l.kind === "team").map((l) => l.id);
  const expectedNeutral = content.layouts.filter((l) => l.kind === "neutral").map((l) => l.id);
  assert.deepEqual(LAYOUT_TEAM_IDS, expectedTeams);
  assert.equal(LAYOUT_TEAM_IDS.length, 8);
  assert.deepEqual(LAYOUT_NEUTRAL_IDS, expectedNeutral);
  assert.equal(LAYOUT_NEUTRAL_IDS.length, 5);
  assert.equal(layoutName("driveway-ramp"), "driveway-ramp");
  assert.deepEqual(LAYOUT_CENTRAL_IDS, [...expectedNeutral, "demolition-rig"]);

  assert.equal(weaponName("flamingo"), "Flamingo Fling");
  assert.equal(weaponName("missing"), "missing");
  assert.equal(weaponDesc("flamingo"), "Bounces, pops on 4th hit");
  assert.equal(weaponDesc("missing"), "");
  assert.equal(layoutName("random"), "Random");
  assert.equal(layoutName("mansion"), "The McMansion");
  assert.equal(layoutName("missing"), "missing");
  assert.equal(layoutKindForSlot("teamA"), "team");
  assert.equal(layoutKindForSlot("teamB"), "team");
  assert.equal(layoutKindForSlot("central"), "central");
  assert.deepEqual(layoutsForSlot("teamA"), LAYOUT_TEAM_IDS);
  assert.deepEqual(layoutsForSlot("teamB"), LAYOUT_TEAM_IDS);
  assert.deepEqual(layoutsForSlot("central"), LAYOUT_CENTRAL_IDS);
});

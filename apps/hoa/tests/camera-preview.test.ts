import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FALLBACK_BOUNDS,
  GROUND_Y,
  boundsFromSnapshotBodies,
  computeGlobalFit,
  makePreviewTransform,
  makeSceneTransform,
} from "../src/camera";
import {
  PreviewLoader,
  activePreviewSlot,
  layoutToBodyRows,
  pickRandomPreviewId,
  previewLayoutBounds,
  previewSlotLabel,
  requestedPreviewId,
  type PreviewLayout,
} from "../src/lobby-preview";
import type { LobbyMsg } from "../src/protocol";

function bodyRow(
  id: number,
  x: number,
  y: number,
  w: number,
  h: number,
  flags = 0,
  angle = 0,
): number[] {
  return [id, x, y, angle, w, h, 0, 3, 1, flags, -1];
}

function lobbyWithPreview(
  slot: LobbyMsg["previewSlot"],
  layouts: LobbyMsg["layouts"],
  phase: LobbyMsg["phase"] = "lobby",
): LobbyMsg {
  return {
    t: "lobby",
    phase,
    room: "TEST",
    mode: "bo5",
    mirror: false,
    tutorial: false,
    masterId: "p1",
    players: [],
    weapons: ["flamingo"],
    layouts,
    previewSlot: slot,
    canStart: true,
    scoreA: 0,
    scoreB: 0,
    publicOrigin: "https://hoa.ukg.one",
    lanOrigin: "http://127.0.0.1:8080",
    joinPath: "/play?room=TEST",
    paused: false,
  };
}

test("camera bounds include structural houses and skip rig/crates", () => {
  const bodies = [
    bodyRow(1, -78, -30, 8, 20), // left house edge -82
    bodyRow(2, 78, -30, 8, 20), // right house edge 82
    bodyRow(3, 0, -30, 40, 10), // central structure
    bodyRow(4, 0, -10, 30, 10, 2 | 4), // crates (ignored)
    bodyRow(5, 120, -20, 30, 4, 64 | 128, 45), // rig cart/rail (ignored)
  ];
  const b = boundsFromSnapshotBodies(bodies);
  assert.ok(b.minX <= -82 && b.minX >= -110);
  assert.ok(b.maxX >= 82 && b.maxX <= 110);
  assert.equal(b.minY, GROUND_Y);
  assert.ok(b.maxY > -25);
  assert.deepEqual(boundsFromSnapshotBodies([]), FALLBACK_BOUNDS);
  assert.deepEqual(boundsFromSnapshotBodies(null), FALLBACK_BOUNDS);
});

test("global camera fits both houses on 16:9, 4:3, 16:10 and 844x390", () => {
  const bounds = { minX: -84, maxX: 84, minY: GROUND_Y, maxY: -18 };
  for (const [w, h] of [
    [1920, 1080],
    [1024, 768],
    [1920, 1200],
    [844, 390],
  ] as const) {
    const fit = computeGlobalFit(bounds, w, h);
    const t = makeSceneTransform(w, h, { x: 0, y: -14, zoom: 1, mode: "global" }, bounds);
    assert.ok(t.sx(bounds.minX) >= 0, `${w}x${h} left edge clipped`);
    assert.ok(t.sx(bounds.maxX) <= w, `${w}x${h} right edge clipped`);
    assert.ok(t.sy(GROUND_Y) <= h, `${w}x${h} ground below frame`);
    assert.ok(t.sy(GROUND_Y) >= h * 0.82, `${w}x${h} ground too high`);
    assert.ok(t.sy(bounds.maxY) >= 56, `${w}x${h} house top under HUD`);
    assert.ok(Math.abs(t.sx(0) - w / 2) < 1e-6);
    assert.ok(fit.scale > 0);
  }
});

test("global camera uses vertical fit for tall layouts in short viewports", () => {
  const tall = { minX: -40, maxX: 40, minY: GROUND_Y, maxY: 20 };
  const t = makeSceneTransform(844, 390, { x: 0, y: 0, zoom: 1, mode: "global" }, tall);
  const fit = computeGlobalFit(tall, 844, 390);
  assert.ok(t.sy(tall.maxY) >= 56, "tall house top must stay below HUD");
  assert.ok(t.sy(GROUND_Y) <= 390);
  assert.ok(t.scale <= (390 - 56) / (tall.maxY - tall.minY) + 1e-6);
  const zoomed = makeSceneTransform(844, 390, { x: 0, y: 0, zoom: 1.25, mode: "global" }, tall);
  assert.ok(Math.abs(zoomed.scale - fit.scale * 1.25) < 1e-6);
  assert.ok(Math.abs(zoomed.sx(0) - 844 / 2) < 1e-6);
  assert.ok(Math.abs(zoomed.sy(GROUND_Y) - t.sy(GROUND_Y)) < 1e-6);
});

test("aim camera keeps cam.zoom relative to the arena fit and anchors ground", () => {
  const bounds = { minX: -84, maxX: 84, minY: GROUND_Y, maxY: -18 };
  const base = makeSceneTransform(1920, 1080, { x: 0, y: -14, zoom: 1, mode: "global" }, bounds);
  const fit = computeGlobalFit(bounds, 1920, 1080);
  const aim = makeSceneTransform(1920, 1080, { x: -48.5, y: -40, zoom: 1.25, mode: "aim" }, bounds);
  assert.ok(Math.abs(aim.scale - base.scale * 1.25) < 1e-6);
  assert.ok(Math.abs(aim.sx(-48.5) - 960) < 1e-6);
  assert.ok(Math.abs(aim.sy(GROUND_Y) - fit.groundScreenY) < 1e-6);
  assert.ok(
    Math.abs(aim.sy(GROUND_Y - 10) - aim.sy(GROUND_Y) - 10 * aim.scale) < 1e-6,
    "zoom still scales objects above the ground",
  );
});

test("follow blast storm and aim anchor the ground baseline on desktop and portrait", () => {
  const bounds = { minX: -84, maxX: 84, minY: GROUND_Y, maxY: -18 };
  for (const [w, h] of [
    [1920, 1080],
    [390, 844],
    [844, 390],
  ] as const) {
    const fit = computeGlobalFit(bounds, w, h);
    const global = makeSceneTransform(w, h, { x: 0, y: -14, zoom: 1, mode: "global" }, bounds);
    assert.ok(Math.abs(global.sy(GROUND_Y) - fit.groundScreenY) < 1e-6);
    for (const mode of ["aim", "follow", "blast", "storm"] as const) {
      for (const [camX, camY, zoom] of [
        [-48, -40, 1],
        [52, -25, 1.25],
        [0, -14, 0.82],
        [30, 12, 1.6],
      ] as const) {
        const t = makeSceneTransform(w, h, { x: camX, y: camY, zoom, mode }, bounds);
        assert.ok(
          Math.abs(t.sy(GROUND_Y) - fit.groundScreenY) < 1e-6,
          `${w}x${h} ${mode} cam=(${camX},${camY}) zoom=${zoom} lifted ground to ${t.sy(GROUND_Y)} (baseline ${fit.groundScreenY})`,
        );
        assert.ok(
          Math.abs(t.sx(camX) - w / 2) < 1e-6,
          `${w}x${h} ${mode} horizontal pan follows cam.x`,
        );
        assert.ok(Math.abs(t.scale - fit.scale * zoom) < 1e-6, "cam.zoom still scales the world");
        assert.ok(
          Math.abs(t.sy(GROUND_Y - 10) - t.sy(GROUND_Y) - 10 * t.scale) < 1e-6,
          "objects above ground scale with zoom",
        );
      }
    }
  }
});

test("lobby preview slot resolution maps layouts and random fallback", async () => {
  const layouts = {
    teamA: "mansion",
    teamB: "condo-tower",
    central: "random",
  };
  assert.equal(requestedPreviewId(layouts, "teamA"), "mansion");
  assert.equal(requestedPreviewId(layouts, "central"), "random");
  assert.equal(previewSlotLabel("teamA"), "White House");
  assert.equal(previewSlotLabel("teamB"), "Red House");
  assert.equal(previewSlotLabel("central"), "Middle");
  assert.equal(
    pickRandomPreviewId("teamA", { team: ["split-level", "mansion"], neutral: [] }),
    "split-level",
  );
  assert.equal(
    pickRandomPreviewId("central", {
      team: ["mansion"],
      neutral: ["driveway-ramp", "pump-well"],
      special: ["demolition-rig"],
    }),
    "driveway-ramp",
  );
  assert.equal(
    pickRandomPreviewId("central", { neutral: [], special: ["demolition-rig"] }),
    "demolition-rig",
  );
  assert.equal(pickRandomPreviewId("teamA", {}), null);

  const calls: string[] = [];
  const docs: Record<string, unknown> = {
    "/layouts/index.json": {
      team: ["split-level", "mansion"],
      neutral: ["driveway-ramp"],
      special: ["demolition-rig"],
    },
    "/layouts/mansion.json": {
      id: "mansion",
      name: "The McMansion",
      kind: "team",
      blocks: [{ mat: "brick", x: 1, y: 2, w: 4, h: 2, angle: 0, fixedToGround: false }],
      spawnPoints: [{ x: 0, y: 3 }],
    },
    "/layouts/split-level.json": {
      id: "split-level",
      name: "Split-Level",
      kind: "team",
      blocks: [{ mat: "concrete", x: 0, y: 1, w: 3, h: 1, angle: 0, fixedToGround: true }],
    },
    "/layouts/driveway-ramp.json": {
      id: "driveway-ramp",
      name: "Driveway Ramp",
      kind: "neutral",
      blocks: [{ mat: "foundation", x: 0, y: 0.5, w: 8, h: 1, angle: 0, fixedToGround: true }],
    },
  };
  const loader = new PreviewLoader(async (url) => {
    calls.push(url);
    const doc = docs[url];
    if (!doc) return new Response("missing", { status: 404 });
    return new Response(JSON.stringify(doc), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  const direct = await loader.resolve(layouts, "teamA");
  assert.equal(direct.id, "mansion");
  assert.equal(direct.random, false);
  assert.equal(direct.layout.name, "The McMansion");
  // Second load uses the cache: no extra fetch.
  const again = await loader.resolve(layouts, "teamA");
  assert.equal(again.id, "mansion");
  assert.deepEqual(calls, ["/layouts/mansion.json"]);

  const random = await loader.resolve(layouts, "central");
  assert.equal(random.id, "driveway-ramp");
  assert.equal(random.random, true);
  assert.equal(random.layout.id, "driveway-ramp");
  assert.deepEqual(calls, [
    "/layouts/mansion.json",
    "/layouts/index.json",
    "/layouts/driveway-ramp.json",
  ]);

  await loader.resolve({ teamA: "split-level", teamB: "split-level", central: "random" }, "teamA");
  await loader.resolve(layouts, "central");
  // index is cached too; only split-level was newly fetched.
  assert.equal(calls.filter((u) => u === "/layouts/index.json").length, 1);
  assert.equal(calls.filter((u) => u === "/layouts/driveway-ramp.json").length, 1);
  assert.equal(calls.filter((u) => u === "/layouts/split-level.json").length, 1);

  const bad = new PreviewLoader(async () => new Response("missing", { status: 404 }));
  await assert.rejects(() =>
    bad.resolve({ teamA: "nope", teamB: "nope", central: "nope" }, "teamA"),
  );
});

test("preview active only in lobby phase and layout rows map blocks", () => {
  const layouts = { teamA: "mansion", teamB: "condo-tower", central: "driveway-ramp" };
  assert.equal(activePreviewSlot(lobbyWithPreview("teamA", layouts)), "teamA");
  assert.equal(activePreviewSlot(lobbyWithPreview(null, layouts)), null);
  assert.equal(activePreviewSlot(lobbyWithPreview("teamA", layouts, "playing")), null);
  assert.equal(activePreviewSlot(null), null);

  const layout: PreviewLayout = {
    id: "demo",
    name: "Demo",
    kind: "team",
    blocks: [
      { mat: "brick", x: -2, y: 1, w: 4, h: 2, angle: 0, fixedToGround: false },
      { mat: "foundation", x: 3, y: 0.5, w: 6, h: 1, angle: 90, fixedToGround: true },
    ],
    spawnPoints: [{ x: 0, y: 3 }],
  };
  const bounds = previewLayoutBounds(layout);
  assert.ok(bounds.minX <= -4 && bounds.maxX >= 3.5);
  assert.ok(bounds.maxY >= GROUND_Y + 3.5);
  assert.ok(bounds.maxY >= GROUND_Y + 2);
  const rows = layoutToBodyRows(layout);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0]!.slice(0, 10), [1, -2, GROUND_Y + 1, 0, 4, 2, 0, 4, 1, 0]);
  assert.equal(rows[1]![7], 8);
  assert.equal(rows[1]![9], 1);
  const pt = makePreviewTransform(1920, 1080, bounds, 980);
  const worldCenterX = (bounds.minX + bounds.maxX) / 2;
  assert.ok(Math.abs(pt.sx(worldCenterX) - 960) < 1e-6);
  assert.ok(Math.abs(pt.sy(GROUND_Y) - 980) < 1e-6);
});

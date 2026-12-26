import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GROUND_Y,
  GLOBAL_VISIBLE_HEIGHT,
  GLOBAL_VISIBLE_WIDTH,
  PORTRAIT_GROUND_FRACTION,
  SPEED_POS_NORMAL,
  SPEED_POS_TARGETING,
  SPEED_ZOOM_NORMAL,
  SPEED_ZOOM_TARGETING,
  clampCameraCenter,
  clampCameraZoom,
  computeGlobalFit,
  frameCameraTarget,
  makePreviewTransform,
  makeSceneTransform,
  mirrorSceneTransform,
  stepCameraState,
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

test("fixed original framing on 1600x900 and 1920x1080", () => {
  const f = computeGlobalFit(1600, 900);
  assert.ok(Math.abs(f.scale - 9.65) < 0.01, `1600x900 scale ${f.scale}`);
  assert.ok(Math.abs(f.globalCamY - 1.631) < 0.002, `globalCamY ${f.globalCamY}`);
  assert.ok(Math.abs(f.groundScreenY - 869.1) < 0.5, `ground ${f.groundScreenY}`);
  assert.ok(Math.abs(f.centerX - 800) < 1e-6);
  assert.ok(Math.abs(f.worldCenterX) < 1e-6);
  assert.equal(GLOBAL_VISIBLE_HEIGHT > 93 && GLOBAL_VISIBLE_HEIGHT < 93.3, true);
  const t = makeSceneTransform(1600, 900, { x: 0, y: f.globalCamY, zoom: 1, mode: "global" });
  assert.ok(Math.abs(t.sy(GROUND_Y) - f.groundScreenY) < 1e-6);
  assert.ok(Math.abs(t.sx(0) - 800) < 1e-6);
  // Global boundary ranges: x in [-17.1, 17.1], y in [1.63, 18.37].
  assert.ok(Math.abs(clampCameraCenter(500, 500, 1, 1600, 900).x - 17.101) < 0.01);
  assert.ok(Math.abs(clampCameraCenter(500, 500, 1, 1600, 900).y - 18.369) < 0.01);

  const f1080 = computeGlobalFit(1920, 1080);
  assert.ok(Math.abs(f1080.scale - 11.58) < 0.01, `1080p scale ${f1080.scale}`);
  assert.ok(Math.abs(f1080.groundScreenY - 1042.9) < 0.6, `1080p ground ${f1080.groundScreenY}`);
});

test("original speeds match targeting vs normal modes and zoom allows 10x", () => {
  assert.equal(SPEED_POS_NORMAL, 4);
  assert.equal(SPEED_POS_TARGETING, 10);
  assert.equal(SPEED_ZOOM_NORMAL, 6);
  assert.equal(SPEED_ZOOM_TARGETING, 10);
  assert.equal(clampCameraZoom(10), 10);
  assert.equal(clampCameraZoom(2), 2);
  assert.ok(clampCameraZoom(999) <= 12);
  assert.ok(clampCameraZoom(0.01) >= 0.35);
});

test("narrow/portrait viewports fit the full 16:9 global width with both houses visible", () => {
  for (const [w, h] of [
    [390, 844],
    [1024, 768],
    [1920, 1200],
  ] as const) {
    const fit = computeGlobalFit(w, h);
    assert.ok(
      Math.abs(fit.scale - w / GLOBAL_VISIBLE_WIDTH) < 1e-9,
      `${w}x${h} width-fit scale ${fit.scale}`,
    );
    const t = makeSceneTransform(w, h, { x: 0, y: fit.globalCamY, zoom: 1, mode: "global" });
    assert.ok(t.sx(-80) >= -1, `${w}x${h} left house clipped ${t.sx(-80)}`);
    assert.ok(t.sx(80) <= w + 1, `${w}x${h} right house clipped ${t.sx(80)}`);
    assert.ok(Math.abs(t.sx(0) - w / 2) < 1e-6);
    assert.ok(
      Math.abs(t.sy(GROUND_Y) - fit.groundScreenY) < 1e-6,
      `${w}x${h} global ground mismatch`,
    );
    const minGroundFrac = h > w ? 0.8 : 0.9;
    assert.ok(fit.groundScreenY <= h && fit.groundScreenY >= h * minGroundFrac);
  }
  const fp = computeGlobalFit(390, 844);
  assert.ok(Math.abs(fp.scale - 2.352) < 0.01, `portrait scale ${fp.scale}`);
  assert.ok(
    Math.abs(fp.groundScreenY / 844 - PORTRAIT_GROUND_FRACTION) < 0.01,
    `portrait ground ${fp.groundScreenY}`,
  );
  // Portrait global fallback camY must survive the boundary clamp (no valid y range).
  const kept = clampCameraCenter(0, fp.globalCamY, 1, 390, 844);
  assert.ok(Math.abs(kept.y - fp.globalCamY) < 1e-6);
});

test("flight follow keeps ground readable on landscape and centers subject on portrait", () => {
  // Desktop 1600x900 flight follow at 1.6x keeps ground near bottom for normal arc heights.
  const lowArc = frameCameraTarget(0, -18, 1.6, "follow", 1600, 900);
  const tLow = makeSceneTransform(1600, 900, {
    x: lowArc.x,
    y: lowArc.y,
    zoom: 1.6,
    mode: "follow",
  });
  const lowGround = tLow.sy(GROUND_Y);
  assert.ok(lowGround >= 780 && lowGround <= 900, `landscape low-arc ground ${lowGround}`);
  assert.ok(
    tLow.sy(-18) >= 150 && tLow.sy(-18) <= 780,
    `landscape low-arc projectile ${tLow.sy(-18)}`,
  );

  // High altitude projectile releases vertical clamp so projectile stays below HUD.
  const highArc = frameCameraTarget(0, 28, 1.6, "follow", 1600, 900);
  const tHigh = makeSceneTransform(1600, 900, {
    x: highArc.x,
    y: highArc.y,
    zoom: 1.6,
    mode: "follow",
  });
  assert.ok(
    tHigh.sy(28) >= 120 && tHigh.sy(28) <= 320,
    `landscape high-arc projectile ${tHigh.sy(28)}`,
  );

  // Portrait 390x844 turn close-up (3.2x) centers character cleanly above bottom pills.
  const pTarget = frameCameraTarget(-48, -38, 3.2, "target", 390, 844);
  const tPortraitTarget = makeSceneTransform(390, 844, {
    x: pTarget.x,
    y: pTarget.y,
    zoom: 3.2,
    mode: "target",
  });
  const pGround = tPortraitTarget.sy(GROUND_Y);
  const pCharY = tPortraitTarget.sy(-38);
  assert.ok(pGround >= 844 * 0.63 && pGround <= 844 * 0.86, `portrait target ground ${pGround}`);
  assert.ok(pCharY >= 844 * 0.35 && pCharY <= 844 * 0.72, `portrait target charY ${pCharY}`);

  // Smooth log-zoom interpolation moves monotonically without jarring snaps.
  let c: { x: number; y: number; zoom: number; mode?: string } = {
    x: 0,
    y: computeGlobalFit(1600, 900).globalCamY,
    zoom: 1,
    mode: "global",
  };
  let prevZoom = c.zoom;
  for (let i = 0; i < 30; i++) {
    c = stepCameraState(c, { x: -46, y: -38, zoom: 3.2, mode: "target" }, 0.016, 1600, 900);
    assert.ok(c.zoom > prevZoom && c.zoom <= 3.2, `step ${i} zoom ${c.zoom}`);
    assert.ok(c.zoom - prevZoom < 0.35, `step ${i} zoom jump too large: ${c.zoom - prevZoom}`);
    prevZoom = c.zoom;
  }
  assert.ok(c.zoom > 2.8, `target zoom converged smoothly: ${c.zoom}`);
});

test("wide landscape viewports keep 16:9 width framing instead of zooming out", () => {
  for (const [w, h] of [
    [844, 390],
    [1710, 676],
  ] as const) {
    const fit = computeGlobalFit(w, h);
    assert.ok(
      Math.abs(fit.scale - w / GLOBAL_VISIBLE_WIDTH) < 1e-9,
      `${w}x${h} width-fit scale ${fit.scale}`,
    );
    assert.ok(fit.scale > h / GLOBAL_VISIBLE_HEIGHT, `${w}x${h} should be closer than height-fit`);
    assert.ok(fit.groundScreenY > h * 0.94 && fit.groundScreenY <= h);
    const t = makeSceneTransform(w, h, { x: 0, y: fit.globalCamY, zoom: 1, mode: "global" });
    assert.ok(t.sx(-80) >= 0 && t.sx(80) <= w);
    assert.ok(Math.abs(t.sx(80) - t.sx(-80) - 160 * fit.scale) < 1e-6);
  }
});

test("target follow and blast zoom about the camera center and move the ground with cam.y", () => {
  const fit = computeGlobalFit(1600, 900);
  const baseScale = fit.scale;
  const target = makeSceneTransform(1600, 900, {
    x: -46,
    y: -38.53,
    zoom: 10,
    mode: "target",
  });
  assert.ok(Math.abs(target.scale - baseScale * 10) < 1e-6);
  assert.ok(Math.abs(target.sx(-46) - 800) < 1e-6);
  assert.ok(Math.abs(target.sy(-38.53) - 450) < 1e-6);
  assert.ok(Math.abs(target.sy(GROUND_Y) - (450 + (-38.53 - GROUND_Y) * target.scale)) < 1e-6);
  assert.ok(
    Math.abs(target.sy(GROUND_Y) - fit.groundScreenY) > 50,
    "target ground is not anchored",
  );

  for (const mode of ["follow", "blast"] as const) {
    const a = makeSceneTransform(1600, 900, { x: 12.5, y: -20, zoom: 2, mode });
    const b = makeSceneTransform(1600, 900, { x: 12.5, y: -10, zoom: 2, mode });
    assert.ok(Math.abs(a.scale - baseScale * 2) < 1e-6);
    assert.ok(Math.abs(a.sx(12.5) - 800) < 1e-6);
    assert.ok(Math.abs(a.sy(-20) - 450) < 1e-6);
    assert.ok(
      Math.abs(b.sy(GROUND_Y) - a.sy(GROUND_Y) - 10 * a.scale) < 1e-6,
      `${mode} ground moves with cam.y as the world zooms/pans`,
    );
    assert.ok(
      Math.abs(a.sy(GROUND_Y - 10) - a.sy(GROUND_Y) - 10 * a.scale) < 1e-6,
      `${mode} objects above ground scale with zoom`,
    );
  }
});

test("round side mirror flips scene x about screen center and round-trips world coords", () => {
  const base = makeSceneTransform(1600, 900, { x: 5, y: -20, zoom: 2, mode: "follow" });
  const mir = mirrorSceneTransform(base, 1600);
  for (const wx of [-48.5, -10, 0, 12.5, 48.5]) {
    assert.ok(Math.abs(mir.sx(wx) - (1600 - base.sx(wx))) < 1e-6, `mirror sx ${wx}`);
    assert.ok(Math.abs(mir.wx(1600 - base.sx(wx)) - wx) < 1e-6, `mirror wx ${wx}`);
    assert.ok(Math.abs(mir.wx(mir.sx(wx)) - wx) < 1e-6, `mirror round-trip ${wx}`);
  }
  assert.ok(Math.abs(mir.sy(-10) - base.sy(-10)) < 1e-6);
  assert.equal(mir.scale, base.scale);
});

test("boundary clamps follow/focus ranges at 2x and 10x on 16:9", () => {
  const at2 = {
    xLo: clampCameraCenter(-999, 0, 2, 1600, 900).x,
    xHi: clampCameraCenter(999, 0, 2, 1600, 900).x,
    yLo: clampCameraCenter(0, -999, 2, 1600, 900).y,
    yHi: clampCameraCenter(0, 999, 2, 1600, 900).y,
  };
  assert.ok(Math.abs(at2.xLo - -58.55) < 0.05, `2x xLo ${at2.xLo}`);
  assert.ok(Math.abs(at2.xHi - 58.55) < 0.05);
  assert.ok(Math.abs(at2.yLo - -21.69) < 0.05, `2x yLo ${at2.yLo}`);
  assert.ok(Math.abs(at2.yHi - 41.69) < 0.05);
  const at10 = {
    xLo: clampCameraCenter(-999, 0, 10, 1600, 900).x,
    xHi: clampCameraCenter(999, 0, 10, 1600, 900).x,
    yLo: clampCameraCenter(0, -999, 10, 1600, 900).y,
    yHi: clampCameraCenter(0, 999, 10, 1600, 900).y,
  };
  assert.ok(Math.abs(at10.xLo - -91.71) < 0.05, `10x xLo ${at10.xLo}`);
  assert.ok(Math.abs(at10.xHi - 91.71) < 0.05);
  assert.ok(Math.abs(at10.yLo - -40.34) < 0.05, `10x yLo ${at10.yLo}`);
  assert.ok(Math.abs(at10.yHi - 60.34) < 0.05);
  // A target inside the boundary is left untouched.
  const inside = clampCameraCenter(-46, -38.53, 10, 1600, 900);
  assert.ok(Math.abs(inside.x + 46) < 1e-6 && Math.abs(inside.y + 38.53) < 1e-6);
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
      neutral: ["neighborhood", "other-neutral"],
      special: ["special-one"],
    }),
    "neighborhood",
  );
  assert.equal(
    pickRandomPreviewId("central", { neutral: [], special: ["special-one"] }),
    "special-one",
  );
  assert.equal(pickRandomPreviewId("teamA", {}), null);

  const enc = new TextEncoder();
  const buildLayoutsBin = (): Uint8Array => {
    const out: number[] = [0x48, 0x4f, 0x41, 0x4c, 1, 0, 3, 0, 0, 0, 0, 0];
    const u16 = (v: number) => out.push(v & 0xff, (v >> 8) & 0xff);
    const f32 = (v: number) => {
      const b = new ArrayBuffer(4);
      new DataView(b).setFloat32(0, v, true);
      out.push(...new Uint8Array(b));
    };
    const str8 = (s: string) => {
      const raw = enc.encode(s);
      out.push(raw.length, ...raw);
    };
    const add = (
      id: string,
      name: string,
      kind: number,
      blocks: Array<[number, number, number, number, number, number, number]>,
      spawns: Array<[number, number]>,
    ) => {
      str8(id);
      str8(name);
      out.push(kind);
      u16(blocks.length);
      out.push(0); // flags
      u16(blocks.length);
      for (const [mat, fixed, x, y, w, h, ang] of blocks) {
        out.push(mat, fixed);
        u16(0);
        f32(x);
        f32(y);
        f32(w);
        f32(h);
        f32(ang);
      }
      out.push(spawns.length);
      for (const [sx, sy] of spawns) {
        f32(sx);
        f32(sy);
        out.push(0);
      }
      out.push(0); // shields
      out.push(0); // crates
    };
    add("split-level", "Split-Level", 0, [[5, 1, 0, 1, 3, 1, 0]], []);
    add("mansion", "The McMansion", 0, [[4, 0, 1, 2, 4, 2, 0]], [[0, 3]]);
    add("neighborhood", "The Neighborhood", 1, [[8, 1, 0, 0.5, 8, 1, 0]], []);
    return new Uint8Array(out);
  };
  const bin = buildLayoutsBin();
  const calls: string[] = [];
  const loader = new PreviewLoader(async (url) => {
    calls.push(url);
    if (url !== "/layouts.bin") return new Response("missing", { status: 404 });
    return new Response(bin.buffer as ArrayBuffer, {
      status: 200,
      headers: { "content-type": "application/octet-stream" },
    });
  });

  const direct = await loader.resolve(layouts, "teamA");
  assert.equal(direct.id, "mansion");
  assert.equal(direct.random, false);
  assert.equal(direct.layout.name, "The McMansion");
  // Second load uses the cache: no extra fetch.
  const again = await loader.resolve(layouts, "teamA");
  assert.equal(again.id, "mansion");
  assert.deepEqual(calls, ["/layouts.bin"]);

  const random = await loader.resolve(layouts, "central");
  assert.equal(random.id, "neighborhood");
  assert.equal(random.random, true);
  assert.equal(random.layout.id, "neighborhood");
  assert.deepEqual(calls, ["/layouts.bin"]);

  await loader.resolve({ teamA: "split-level", teamB: "split-level", central: "random" }, "teamA");
  await loader.resolve(layouts, "central");
  // Single fetch for the entire binary bundle.
  assert.equal(calls.length, 1);

  const bad = new PreviewLoader(async () => new Response("missing", { status: 404 }));
  await assert.rejects(() =>
    bad.resolve({ teamA: "nope", teamB: "nope", central: "nope" }, "teamA"),
  );
});

test("preview active only in lobby phase and layout rows map blocks", () => {
  const layouts = { teamA: "mansion", teamB: "condo-tower", central: "neighborhood" };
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

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  layoutTrajectory,
  trajectoryDotGap,
  trajectoryDotOutline,
  trajectoryDotRadius,
} from "../src/render/trajectory";
import { activeGhostTeam, GHOST_ALPHA } from "../src/render/world";
import { GROUND_Y, makeSceneTransform } from "../src/camera";
import { computeTraj } from "../src/fixtures";

const BOUNDS = { minX: -84, maxX: 84, minY: GROUND_Y, maxY: -18 };

test("trajectory dot radius scales 3px phone to 5px desktop", () => {
  assert.equal(trajectoryDotRadius(390), 3);
  assert.equal(trajectoryDotRadius(1920), 5);
  assert.equal(trajectoryDotRadius(0), 5);
  assert.equal(trajectoryDotRadius(320), 3);
  assert.ok(Math.abs(trajectoryDotRadius(844) - (3 + (454 * 2) / 1530)) < 1e-12);
  assert.equal(trajectoryDotGap(3), 10);
  assert.equal(trajectoryDotGap(5), 14);
  assert.ok(trajectoryDotOutline(3) < 2.2 && trajectoryDotOutline(5) <= 2.2);
});

test("390x844 phone arc has zero overlapping dots and a sensible count", () => {
  const t = makeSceneTransform(390, 844, { x: 0, y: -14, zoom: 1, mode: "global" }, BOUNDS);
  const traj = computeTraj(-27, -39.85, 38, 0.72);
  const r = trajectoryDotRadius(390);
  const outline = trajectoryDotOutline(r);
  const dots = layoutTrajectory(traj, t, r);
  assert.ok(dots.length >= 2, `dots ${dots.length}`);
  assert.ok(dots.length <= traj.length, "must not upsample beyond server points");
  // No pair of consecutive dots overlaps including the outline stroke.
  const minCenter = 2 * (r + outline / 2);
  for (let i = 1; i < dots.length; i++) {
    const d = Math.hypot(dots[i]!.x - dots[i - 1]!.x, dots[i]!.y - dots[i - 1]!.y);
    assert.ok(d >= minCenter, `pair ${i} center gap ${d} < ${minCenter}`);
    assert.ok(d >= trajectoryDotGap(r) - 1e-6, `pair ${i} gap ${d} < ${trajectoryDotGap(r)}`);
  }
  // Dots lie on the projected path (within one outline width).
  const first = dots[0]!;
  assert.ok(Math.abs(first.x - t.sx(traj[0]![0])) < 1e-6);
  assert.ok(Math.abs(first.y - t.sy(traj[0]![1])) < 1e-6);
});

test("1920x1080 straight arc keeps exact even spacing and radius 5", () => {
  const t = makeSceneTransform(1920, 1080, { x: 0, y: -14, zoom: 1, mode: "global" }, BOUNDS);
  const r = trajectoryDotRadius(1920);
  const outline = trajectoryDotOutline(r);
  const rows: Array<[number, number]> = [];
  for (let i = 0; i <= 20; i++) rows.push([-30 + i * 3, -30]);
  const dots = layoutTrajectory(rows, t, r);
  const L = Math.abs(t.sx(30) - t.sx(-30));
  const gap = trajectoryDotGap(r);
  const expectedCount = Math.min(rows.length, Math.floor(L / gap) + 1);
  assert.equal(dots.length, expectedCount);
  assert.ok(dots.length >= 8, `desktop dots ${dots.length}`);
  const expectedSpacing = L / (expectedCount - 1);
  assert.ok(expectedSpacing >= gap - 1e-9);
  for (let i = 1; i < dots.length; i++) {
    const d = Math.hypot(dots[i]!.x - dots[i - 1]!.x, dots[i]!.y - dots[i - 1]!.y);
    assert.ok(Math.abs(d - expectedSpacing) < 1e-6, `spacing ${d} != ${expectedSpacing}`);
    assert.ok(d >= 2 * (r + outline / 2));
  }
  assert.ok(Math.abs(dots[0]!.x - t.sx(-30)) < 1e-6);
  assert.ok(Math.abs(dots[dots.length - 1]!.x - t.sx(30)) < 1e-6);
});

test("1920x1080 curved sample arc is evenly dotted and non-overlapping", () => {
  const t = makeSceneTransform(1920, 1080, { x: 0, y: -14, zoom: 1, mode: "global" }, BOUNDS);
  const traj = computeTraj(-27, -39.85, 38, 0.72);
  const r = trajectoryDotRadius(1920);
  const dots = layoutTrajectory(traj, t, r);
  assert.ok(dots.length >= 6, `desktop curved dots ${dots.length}`);
  assert.ok(dots.length <= traj.length);
  let min = Infinity;
  let max = 0;
  for (let i = 1; i < dots.length; i++) {
    const d = Math.hypot(dots[i]!.x - dots[i - 1]!.x, dots[i]!.y - dots[i - 1]!.y);
    assert.ok(d >= trajectoryDotGap(r) - 1e-6);
    min = Math.min(min, d);
    max = Math.max(max, d);
  }
  assert.ok(max / min < 1.35, `uneven spacing min=${min} max=${max}`);
});

test("short, empty and single-point trajectories", () => {
  const t = makeSceneTransform(390, 844, { x: 0, y: -14, zoom: 1, mode: "global" }, BOUNDS);
  const r = trajectoryDotRadius(390);
  const gap = trajectoryDotGap(r);
  assert.deepEqual(layoutTrajectory([], t, r), []);
  const single = layoutTrajectory([[-27, -30]], t, r);
  assert.equal(single.length, 1);
  assert.ok(Math.abs(single[0]!.x - t.sx(-27)) < 1e-6);
  // Arc shorter than one gap keeps only the first dot (no overlap).
  const worldPerPx = 1 / t.scale;
  const shortArc: Array<[number, number]> = [
    [-27, -30],
    [-27 + 2 * worldPerPx, -30],
    [-27 + 4 * worldPerPx, -30],
  ];
  const shortDots = layoutTrajectory(shortArc, t, r);
  assert.equal(shortDots.length, 1);
  assert.ok(Math.abs(shortDots[0]!.x - t.sx(-27)) < 1e-6);
  // Two-point arc at exactly one gap keeps first and last.
  const exactArc: Array<[number, number]> = [
    [-27, -30],
    [-27 + gap * worldPerPx, -30],
  ];
  const exactDots = layoutTrajectory(exactArc, t, r);
  assert.equal(exactDots.length, 2);
  assert.ok(Math.abs(exactDots[1]!.x - t.sx(exactArc[1]![0])) < 1e-6);
  // Two-point arc longer than one gap and shorter than two keeps first/last.
  const midArc: Array<[number, number]> = [
    [-27, -30],
    [-27 + gap * 1.4 * worldPerPx, -30],
  ];
  const midDots = layoutTrajectory(midArc, t, r);
  assert.equal(midDots.length, 2);
});

test("activeGhostTeam only ghosts the active side during aim", () => {
  assert.equal(GHOST_ALPHA, 0.38);
  assert.equal(activeGhostTeam({ phase: "aim", activeTeam: 0 }), 0);
  assert.equal(activeGhostTeam({ phase: "aim", activeTeam: 1 }), 1);
  assert.equal(activeGhostTeam({ phase: "flight", activeTeam: 0 }), null);
  assert.equal(activeGhostTeam({ phase: "countdown", activeTeam: 1 }), null);
  assert.equal(activeGhostTeam({ phase: "aim", activeTeam: -1 }), null);
  assert.equal(activeGhostTeam(null), null);
});

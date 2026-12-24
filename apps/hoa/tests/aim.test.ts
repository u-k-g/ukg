import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AimThrottle,
  aimDegree,
  angleChanged,
  angleDelta,
  computeAim,
  type AimUpdate,
} from "../src/aim-core";

test("aim degree maps screen drag to CCW world degrees", () => {
  assert.equal(aimDegree(10, 0), 0);
  assert.equal(aimDegree(0, -10), 90);
  assert.equal(aimDegree(-10, 0), 180);
  assert.equal(aimDegree(0, 10), 270);
  assert.equal(aimDegree(10, -10), 45);
  assert.equal(aimDegree(-10, -10), 135);
  assert.equal(aimDegree(10, 10), 315);
  assert.equal(aimDegree(1, -Math.sqrt(3)), 60);
  // Rounding to 2 decimals.
  assert.equal(aimDegree(3, -1), 18.43);
});

test("distance, rounding, cancel threshold and touch defaults", () => {
  const short = computeAim(0, 0, 10, 0, true);
  assert.equal(short.distance, 10);
  assert.equal(short.cancelled, true);
  assert.equal(short.touch, true);
  const edge = computeAim(0, 0, 19.99, 0, true);
  assert.equal(edge.cancelled, true);
  const ok = computeAim(0, 0, 20, 0, true);
  assert.equal(ok.cancelled, false);
  assert.equal(ok.degree, 180);
  const release = computeAim(0, 0, 0, -40, false);
  assert.equal(release.degree, 270);
  assert.equal(release.distance, 40);
  assert.equal(release.cancelled, false);
  assert.equal(release.touch, false);
  const diag = computeAim(1.234, 2.345, 4.567, 8.901, true);
  assert.equal(diag.distance, Math.round(Math.hypot(3.333, 6.556) * 100) / 100);
});

test("pull-back slingshot launches opposite the drag vector", () => {
  // Drag down-left -> fire up-right (45).
  assert.equal(computeAim(0, 0, -10, 10, true).degree, 45);
  // Drag up-right -> fire down-left (225).
  assert.equal(computeAim(0, 0, 10, -10, true).degree, 225);
  // Drag right -> fire left (180).
  assert.equal(computeAim(0, 0, 10, 0, true).degree, 180);
  // Drag up -> fire down (270).
  assert.equal(computeAim(0, 0, 0, -10, true).degree, 270);
  // Drag down -> fire up (90).
  assert.equal(computeAim(0, 0, 0, 10, true).degree, 90);
  // Cancel threshold unchanged (strictly under 20px cancels).
  assert.equal(computeAim(0, 0, 0, 19.99, true).cancelled, true);
  assert.equal(computeAim(0, 0, 0, 20, true).cancelled, false);
});

test("angle wraparound delta: 359.5 vs 0.1 is 0.6, not 359.4", () => {
  assert.ok(Math.abs(angleDelta(359.5, 0.1) - 0.6) < 1e-9);
  assert.ok(Math.abs(angleDelta(0.1, 359.5) + 0.6) < 1e-9);
  assert.ok(Math.abs(angleDelta(359.9, 0.05) - 0.15) < 1e-9);
  assert.equal(angleChanged(359.5, 0.1, 0.2), true);
  assert.equal(angleChanged(359.5, 0.1, 0.7), false);
  assert.equal(angleChanged(359.5, 359.6, 0.2), false);
  assert.ok(Math.abs(angleDelta(170, -170) - 20) < 1e-9);
  assert.ok(Math.abs(angleDelta(10, 350) + 20) < 1e-9);
});

interface FakeTimer {
  id: number;
  at: number;
  fn: () => void;
}

function harness() {
  let clock = 0;
  let nextId = 1;
  const timers = new Map<number, FakeTimer>();
  const sent: Array<{ at: number; u: AimUpdate }> = [];
  const throttle = new AimThrottle((u) => sent.push({ at: clock, u }), {
    minIntervalMs: 100,
    minDistDelta: 2,
    minAngleDelta: 0.2,
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { id, at: clock + ms, fn });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
  });
  const tick = (ms: number) => {
    const target = clock + ms;
    // Fire timers in order while advancing clock.
    for (;;) {
      let earliest: FakeTimer | null = null;
      for (const t of timers.values()) {
        if (t.at <= target && (!earliest || t.at < earliest.at)) earliest = t;
      }
      if (!earliest) break;
      timers.delete(earliest.id);
      clock = earliest.at;
      earliest.fn();
    }
    clock = target;
  };
  return { throttle, sent, tick, timers, now: () => clock };
}

test("rate limiter: immediate leading send, trailing flush, <=10 per second", () => {
  const h = harness();
  h.throttle.pointerDown(100, 300, true);
  assert.equal(h.sent.length, 0);
  // First move sends immediately (leading).
  h.throttle.pointerMove(130, 300, true);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]!.u.distance, 30);
  assert.equal(h.sent[0]!.u.degree, 180);
  assert.equal(h.sent[0]!.u.cancelled, false);
  assert.equal(h.sent[0]!.u.touch, true);

  // Next move within 100ms is buffered, not sent immediately.
  h.tick(10);
  h.throttle.pointerMove(160, 300, true);
  assert.equal(h.sent.length, 1);
  assert.equal(h.throttle.pendingCount, 1);

  // At t=100 the trailing update flushes with the latest position.
  h.tick(90);
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1]!.at, 100);
  assert.equal(h.sent[1]!.u.distance, 60);
  assert.equal(h.throttle.pendingCount, 0);
});

test("rate limiter: sustained messages stay at <= 10/sec and spacing >= 100ms", () => {
  const h = harness();
  h.throttle.pointerDown(0, 0, true);
  let x = 0;
  for (let t = 0; t < 1000; t += 16) {
    x += 4;
    h.throttle.pointerMove(x, 0, true);
    h.tick(16);
  }
  const inFirstSecond = h.sent.filter((s) => s.at <= 990).length;
  assert.ok(inFirstSecond <= 10, `sent ${inFirstSecond} in first 990ms`);
  assert.ok(h.sent.length >= 8, "should keep streaming updates");
  for (let i = 1; i < h.sent.length; i++) {
    assert.ok(h.sent[i]!.at - h.sent[i - 1]!.at >= 100, "spacing must be >= 100ms");
  }
  // Release flushes immediately with touch: false.
  const before = h.sent.length;
  const lastAt = h.sent[h.sent.length - 1]!.at;
  h.throttle.pointerUp(x + 20, -25, true);
  assert.equal(h.sent.length, before + 1);
  const release = h.sent[h.sent.length - 1]!;
  assert.equal(release.u.touch, false);
  assert.equal(release.u.cancelled, false);
  assert.ok(release.at >= lastAt);
  assert.ok(release.u.distance > 20);
  // Moves after release are ignored.
  h.throttle.pointerMove(x + 100, 0, true);
  assert.equal(h.sent.length, before + 1);
});

test("rate limiter: release inside 20px cancels; tiny moves are not sent", () => {
  const h = harness();
  h.throttle.pointerDown(50, 50, true);
  h.throttle.pointerMove(51, 50, true); // 1px < 2 threshold -> not eligible
  assert.equal(h.sent.length, 0);
  h.tick(50);
  h.throttle.pointerUp(60, 50, true); // 10px < 20 -> cancelled
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]!.u.cancelled, true);
  assert.equal(h.sent[0]!.u.touch, false);
  assert.equal(h.sent[0]!.u.distance, 10);
});

test("rate limiter: small angle changes below 0.2deg and dist below 2px are skipped", () => {
  const h = harness();
  h.throttle.pointerDown(0, 0, true);
  h.throttle.pointerMove(100, 0, true);
  assert.equal(h.sent.length, 1);
  h.tick(150);
  // Move 1px only: below distance threshold and tiny angle delta.
  h.throttle.pointerMove(101, 0, true);
  assert.equal(h.sent.length, 1);
  // Move 0.1px sideways at long radius -> angle change ~0.057deg, below 0.2 and dist 0.
  h.throttle.pointerMove(100, 0.1, true);
  assert.equal(h.sent.length, 1);
  // Move 3px -> eligible, sent immediately since interval elapsed.
  h.throttle.pointerMove(103, 0, true);
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1]!.u.distance, 103);
});

test("rate limiter: wraparound angle change triggers flush and pointerCancel never fires", () => {
  const h = harness();
  h.throttle.pointerDown(0, 0, true);
  // Pull opposite a 359.5 deg shot (drag nearly left and slightly up).
  const r = 100;
  const a1 = (359.5 * Math.PI) / 180;
  h.throttle.pointerMove(-Math.cos(a1) * r, Math.sin(a1) * r, true);
  assert.equal(h.sent.length, 1);
  assert.ok(Math.abs(h.sent[0]!.u.degree - 359.5) < 0.05);
  h.tick(10);
  // Move to 0.1 deg -> crossing 0 must count as 0.6deg change.
  const a2 = (0.1 * Math.PI) / 180;
  h.throttle.pointerMove(-Math.cos(a2) * r, Math.sin(a2) * r, true);
  assert.equal(h.throttle.pendingCount, 1);
  h.tick(90);
  assert.equal(h.sent.length, 2);
  assert.ok(Math.abs(h.sent[1]!.u.degree - 0.1) < 0.05);

  // pointerCancel sends cancelled true with touch false.
  h.throttle.pointerCancel(50, -50);
  const cancel = h.sent[h.sent.length - 1]!;
  assert.equal(cancel.u.cancelled, true);
  assert.equal(cancel.u.touch, false);
  assert.equal(h.throttle.isDragging, false);
});

test("rate limiter: vertical pull-back drag maps to 270 degrees", () => {
  const h = harness();
  h.throttle.pointerDown(200, 400, true);
  h.throttle.pointerMove(200, 300, true);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]!.u.degree, 270);
  assert.equal(h.sent[0]!.u.distance, 100);
  assert.equal(h.sent[0]!.u.cancelled, false);
});

// Screen-space trajectory dot layout shared by the normal and Blood HUDs.
// Pure geometry: projects world trajectory points through the view transform,
// then resamples evenly along the projected polyline with a minimum chord gap
// based on dot radius so dots never overlap on narrow phone screens.

import type { ViewTransform } from "./common";

export interface ScreenPoint {
  x: number;
  y: number;
}

export function trajectoryDotRadius(cssW: number): number {
  const w = Number.isFinite(cssW) && cssW > 0 ? cssW : 1920;
  const clamped = Math.max(390, Math.min(1920, w));
  return 3 + ((clamped - 390) * 2) / (1920 - 390);
}

export function trajectoryDotOutline(radius: number): number {
  return Math.max(1.1, Math.min(2.2, radius * 0.38));
}

export function trajectoryDotGap(radius: number): number {
  return radius * 2 + 4;
}

export function layoutTrajectory(
  worldPoints: ReadonlyArray<readonly unknown[]>,
  t: ViewTransform,
  radius: number,
): ScreenPoint[] {
  const pts: ScreenPoint[] = [];
  for (const p of worldPoints) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const wx = Number(p[0]);
    const wy = Number(p[1]);
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) continue;
    const x = t.sx(wx);
    const y = t.sy(wy);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(x - prev.x, y - prev.y) < 1e-6) continue;
    pts.push({ x, y });
  }
  if (pts.length <= 1) return pts;

  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    cum.push(cum[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = cum[cum.length - 1]!;
  if (!(total > 0)) return [pts[0]!];

  const gap = trajectoryDotGap(radius);
  const maxDots = Math.min(pts.length, Math.floor(total / gap) + 1);
  if (maxDots <= 1) return [pts[0]!];

  const atDistance = (d: number): ScreenPoint => {
    const clamped = Math.max(0, Math.min(total, d));
    let i = 1;
    while (i < cum.length - 1 && cum[i]! < clamped) i++;
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const segStart = cum[i - 1]!;
    const segLen = cum[i]! - segStart;
    if (segLen <= 0) return { x: b.x, y: b.y };
    const u = (clamped - segStart) / segLen;
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  };

  const spacing = total / (maxDots - 1);
  const out: ScreenPoint[] = [pts[0]!];
  let d = spacing;
  while (out.length < maxDots && d <= total + 1e-9) {
    const last = out[out.length - 1]!;
    let target = Math.min(total, d);
    let q = atDistance(target);
    let dist = Math.hypot(q.x - last.x, q.y - last.y);
    // Curved polyline: advance until the Euclidean gap is safe even if the
    // arc-length interval is already >= gap.
    let guard = 0;
    while (dist < gap - 1e-9 && target < total - 1e-9 && guard < 12) {
      target = Math.min(total, target + Math.max(gap - dist, 0.5));
      q = atDistance(target);
      dist = Math.hypot(q.x - last.x, q.y - last.y);
      guard++;
    }
    if (dist < gap - 1e-9) break;
    out.push(q);
    d = target + spacing;
  }
  return out;
}

const binPtsX = new Float32Array(256);
const binPtsY = new Float32Array(256);
const binCum = new Float32Array(256);

/**
 * Zero-allocation trajectory dot layout directly from a packed Float32Array
 * slice `[x0, y0, x1, y1, ...]`. Writes interleaved `(x, y)` pairs into `out`
 * and returns the number of dots written.
 */
export function layoutTrajectoryBin(
  buf: Float32Array,
  off: number,
  count: number,
  t: ViewTransform,
  radius: number,
  out: Float32Array,
): number {
  const maxSrc = Math.min(count, binPtsX.length);
  let n = 0;
  for (let i = 0; i < maxSrc; i++) {
    const o = off + i * 2;
    const wx = buf[o]!;
    const wy = buf[o + 1]!;
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) continue;
    const x = t.sx(wx);
    const y = t.sy(wy);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (n > 0 && Math.hypot(x - binPtsX[n - 1]!, y - binPtsY[n - 1]!) < 1e-6) continue;
    binPtsX[n] = x;
    binPtsY[n] = y;
    n++;
  }
  const maxOut = out.length >>> 1;
  if (n === 0 || maxOut === 0) return 0;
  if (n === 1) {
    out[0] = binPtsX[0]!;
    out[1] = binPtsY[0]!;
    return 1;
  }

  binCum[0] = 0;
  for (let i = 1; i < n; i++) {
    binCum[i] =
      binCum[i - 1]! + Math.hypot(binPtsX[i]! - binPtsX[i - 1]!, binPtsY[i]! - binPtsY[i - 1]!);
  }
  const total = binCum[n - 1]!;
  if (!(total > 0)) {
    out[0] = binPtsX[0]!;
    out[1] = binPtsY[0]!;
    return 1;
  }

  const gap = trajectoryDotGap(radius);
  const maxDots = Math.min(n, maxOut, Math.floor(total / gap) + 1);
  if (maxDots <= 1) {
    out[0] = binPtsX[0]!;
    out[1] = binPtsY[0]!;
    return 1;
  }

  let qx = 0;
  let qy = 0;
  const sampleAt = (distVal: number): void => {
    const clamped = Math.max(0, Math.min(total, distVal));
    let i = 1;
    while (i < n - 1 && binCum[i]! < clamped) i++;
    const segStart = binCum[i - 1]!;
    const segLen = binCum[i]! - segStart;
    if (segLen <= 0) {
      qx = binPtsX[i]!;
      qy = binPtsY[i]!;
      return;
    }
    const u = (clamped - segStart) / segLen;
    qx = binPtsX[i - 1]! + (binPtsX[i]! - binPtsX[i - 1]!) * u;
    qy = binPtsY[i - 1]! + (binPtsY[i]! - binPtsY[i - 1]!) * u;
  };

  const spacing = total / (maxDots - 1);
  out[0] = binPtsX[0]!;
  out[1] = binPtsY[0]!;
  let outCount = 1;
  let d = spacing;
  while (outCount < maxDots && d <= total + 1e-9) {
    const lastX = out[(outCount - 1) * 2]!;
    const lastY = out[(outCount - 1) * 2 + 1]!;
    let target = Math.min(total, d);
    sampleAt(target);
    let dist = Math.hypot(qx - lastX, qy - lastY);
    let guard = 0;
    while (dist < gap - 1e-9 && target < total - 1e-9 && guard < 12) {
      target = Math.min(total, target + Math.max(gap - dist, 0.5));
      sampleAt(target);
      dist = Math.hypot(qx - lastX, qy - lastY);
      guard++;
    }
    if (dist < gap - 1e-9) break;
    out[outCount * 2] = qx;
    out[outCount * 2 + 1] = qy;
    outCount++;
    d = target + spacing;
  }
  return outCount;
}

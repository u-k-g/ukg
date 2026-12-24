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

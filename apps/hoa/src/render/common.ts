// Shared drawing helpers for the Canvas2D renderer.

export interface ViewTransform {
  scale: number;
  ox: number;
  oy: number;
  sx(wx: number): number;
  sy(wy: number): number;
  wx(sx: number): number;
  wy(sy: number): number;
}

export function makeTransform(
  cssW: number,
  cssH: number,
  camX: number,
  camY: number,
  zoom: number,
): ViewTransform {
  // Default fit: ~130 world units across the width, keeping the top HUD band
  // safely above the arena roofline.
  const fitW = cssW / 130;
  const fitH = cssH / 76;
  const base = Math.min(fitW, fitH);
  const scale = base * zoom;
  const ox = cssW / 2 - camX * scale;
  const oy = cssH / 2 + Math.min(34, cssH * 0.036) + camY * scale;
  return {
    scale,
    ox,
    oy,
    sx: (wx) => ox + wx * scale,
    sy: (wy) => oy - wy * scale,
    wx: (sx) => (sx - ox) / scale,
    wy: (sy) => (oy - sy) / scale,
  };
}

export function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

export function hash01(n: number): number {
  let x = (n | 0) * 374761393 + 668265263;
  x = (x ^ (x >>> 13)) * 1274126177;
  x = x ^ (x >>> 16);
  return ((x >>> 0) % 100000) / 100000;
}

export function segH(a: number, b: number, i: number): number {
  return hash01(a * 7919 + b * 104729 + i * 1299709);
}

const rgbaRgbCache = new Map<string, string>();

export function rgba(hex: string, alpha: number): string {
  let rgb = rgbaRgbCache.get(hex);
  if (rgb === undefined) {
    const h = hex.charCodeAt(0) === 35 ? hex.slice(1) : hex.replace("#", "");
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    rgb = `${r},${g},${b}`;
    if (rgbaRgbCache.size >= 256) rgbaRgbCache.clear();
    rgbaRgbCache.set(hex, rgb);
  }
  return `rgba(${rgb},${alpha})`;
}

const textWidthCache = new Map<string, number>();

export function measureTextWidth(
  ctx: CanvasRenderingContext2D,
  font: string,
  text: string,
): number {
  const key = `${font}\0${text}`;
  const hit = textWidthCache.get(key);
  if (hit !== undefined) {
    if (ctx.font !== font) ctx.font = font;
    return hit;
  }
  if (ctx.font !== font) ctx.font = font;
  const w = ctx.measureText(text).width;
  if (textWidthCache.size >= 512) textWidthCache.clear();
  textWidthCache.set(key, w);
  return w;
}

export function clearTextMeasureCache(): void {
  textWidthCache.clear();
}

export function shade(hex: string, amount: number): string {
  // amount < 0 darkens, > 0 lightens.
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const f = (v: number) => Math.round(amount >= 0 ? v + (255 - v) * amount : v * (1 + amount));
  const toHex = (v: number) => clamp(f(v), 0, 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
): void {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

export function fillEllipse(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  fill: string,
  rotation = 0,
): void {
  ctx.beginPath();
  ctx.ellipse(cx, cy, Math.abs(rx), Math.abs(ry), rotation, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

export function fillCircle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  fill: string,
): void {
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(0, r), 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

export function fillPoly(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<readonly [number, number]>,
  fill: string,
): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

export function strokeLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  width: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.stroke();
}

export function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outer: number,
  inner: number,
  points: number,
  fill: string,
): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (Math.PI * i) / points - Math.PI / 2;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

export function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const u = clamp(t, 0, 1) - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

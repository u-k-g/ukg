// Blood Mode pure helpers: palette, deterministic stamp/Bayer helpers, color
// remapping and protocol/config helpers. No DOM access here so unit tests can
// import this module directly in Node.

import { TEAM_NAMES, type ConfigMsg, type ServerMsg } from "./protocol";

export const BLOOD_COLORS = {
  bg: "#090909",
  bgDeep: "#060606",
  panel: "#0e0e0e",
  card: "#111011",
  card2: "#161315",
  red: "#dc1f3a",
  redBright: "#ff4057",
  redText: "#ff4258",
  redPressed: "#c0182f",
  deep: "#5e0b17",
  deep2: "#4c1f2e",
  offwhite: "#e3e1dd",
  grey: "#8a8a8a",
  greyDim: "#686868",
  rule: "#262626",
  black: "#050505",
  ground: "#141012",
  silhouette: "#060606",
} as const;

export const BLOOD_FONTS = {
  display: 'HoaAnton, "Arial Black", Impact, sans-serif',
  serif: 'HoaSerif, Georgia, "Times New Roman", serif',
  mono: 'HoaMono, "Courier New", ui-monospace, monospace',
} as const;

// ---------- Deterministic PRNG + geometry ----------

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(text: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Builds a deterministic jittered perimeter polygon for a rough rubber-stamp
// swatch in local coordinates [0..w] x [0..h].
export function stampPolygon(
  w: number,
  h: number,
  seed: number,
  jitter = 2.2,
): Array<[number, number]> {
  const W = Math.max(2, w);
  const H = Math.max(2, h);
  const j = Math.max(0, Math.min(jitter, W * 0.1, H * 0.22));
  const inset = j + 0.6;
  const x0 = inset;
  const y0 = inset;
  const x1 = Math.max(x0 + 1, W - inset);
  const y1 = Math.max(y0 + 1, H - inset);
  const rng = mulberry32(seed >>> 0 || 1);
  const step = Math.max(6, Math.min(18, Math.min(W, H) * 0.45));
  const edges: Array<[number, number, number, number]> = [
    [x0, y0, x1, y0],
    [x1, y0, x1, y1],
    [x1, y1, x0, y1],
    [x0, y1, x0, y0],
  ];
  const out: Array<[number, number]> = [];
  for (const [ax, ay, bx, by] of edges) {
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const count = Math.max(2, Math.round(len / step));
    // Outward normal for clockwise (in y-down) traversal.
    const nx = (by - ay) / len;
    const ny = -(bx - ax) / len;
    const tx = (bx - ax) / len;
    const ty = (by - ay) / len;
    for (let k = 0; k < count; k++) {
      const u = k / count;
      const baseX = ax + (bx - ax) * u;
      const baseY = ay + (by - ay) * u;
      const normalOff = (rng() * 2 - 1) * j;
      const tangentOff = k === 0 ? 0 : (rng() * 2 - 1) * j * 0.35;
      const px = baseX + nx * normalOff + tx * tangentOff;
      const py = baseY + ny * normalOff + ty * tangentOff;
      out.push([Math.min(W, Math.max(0, px)), Math.min(H, Math.max(0, py))]);
    }
  }
  return out;
}

// 4x4 ordered Bayer matrix (values 0..15). Fixed / deterministic.
const BAYER4: readonly number[] = Object.freeze([
  0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5,
]);

export function bayer4(): readonly number[] {
  return BAYER4;
}

export function bayerAt(x: number, y: number): number {
  return BAYER4[(Math.abs(y | 0) & 3) * 4 + (Math.abs(x | 0) & 3)]!;
}

export function bayerNormalized(x: number, y: number): number {
  return (bayerAt(x, y) + 0.5) / 16;
}

// ---------- Color remap into the black + crimson register ----------

interface Rgb {
  r: number;
  g: number;
  b: number;
  a: number;
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function parseColor(color: string): Rgb | null {
  const c = color.trim().toLowerCase();
  if (c.startsWith("#")) {
    const h = c.slice(1);
    if (h.length === 3) {
      const r = parseInt(h[0]! + h[0]!, 16);
      const g = parseInt(h[1]! + h[1]!, 16);
      const b = parseInt(h[2]! + h[2]!, 16);
      if (Number.isNaN(r + g + b)) return null;
      return { r, g, b, a: 1 };
    }
    if (h.length === 6) {
      const r = parseInt(h.slice(0, 2), 16);
      const g = parseInt(h.slice(2, 4), 16);
      const b = parseInt(h.slice(4, 6), 16);
      if (Number.isNaN(r + g + b)) return null;
      return { r, g, b, a: 1 };
    }
    return null;
  }
  const m = c.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (!m) return null;
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] === undefined ? 1 : Number(m[4]),
  };
}

function toHex(r: number, g: number, b: number): string {
  const h = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToHex(hDeg: number, s: number, l: number): string {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const sat = clamp01(s);
  const lum = clamp01(l);
  if (sat === 0) {
    const v = lum * 255;
    return toHex(v, v, v);
  }
  const q = lum < 0.5 ? lum * (1 + sat) : lum + sat - lum * sat;
  const p = 2 * lum - q;
  const channel = (t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return toHex(channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255);
}

const SKIN_MAP: Readonly<Record<string, string>> = {
  "#f9c9a3": "#e6c4b4",
  "#e8b58c": "#d4ab9a",
  "#f2c29d": "#dfbdae",
  "#dba77c": "#c29a88",
  "#f4c9a6": "#e2c0b0",
  "#f0c7a6": "#debcaa",
  "#9a623f": "#8a6558",
  "#e7b894": "#d2ab9a",
  "#f2c8a4": "#e0bfb0",
  "#d9a37e": "#c59d8c",
};

// Shapes all character/bullet/prop colors toward charcoal, crimson, rust and
// warm off-white while keeping luminance structure readable.
function remapRgb(r: number, g: number, b: number): string {
  const [h, s, l] = rgbToHsl(r, g, b);
  if (l > 0.84) {
    // Whites and paper highlights -> warm off-white family.
    return hslToHex(34, 0.12, Math.min(0.92, l * 0.9 + 0.03));
  }
  if (l < 0.13) return hslToHex(352, 0.22, Math.max(0.05, l * 0.8));
  if (s < 0.14) {
    return hslToHex(350, 0.07, Math.min(0.86, Math.max(0.1, l * 0.78)));
  }
  if (h >= 200 && h < 300) {
    // Blues / teals -> deep charcoal-plum crimson.
    return hslToHex(355, 0.42, Math.max(0.12, Math.min(0.4, l * 0.55)));
  }
  if (h >= 75 && h < 200) {
    // Greens / limes -> deep blood crimson.
    return hslToHex(352, 0.58, Math.max(0.14, Math.min(0.48, l * 0.58)));
  }
  if (h >= 300 && h < 345) {
    // Purples / pinks -> crimson.
    return hslToHex(356, 0.62, Math.max(0.2, Math.min(0.5, l * 0.66)));
  }
  if (h >= 45 && h < 75) {
    // Yellows / olives -> muted warm brass-cream accents.
    return hslToHex(34, 0.2, Math.max(0.32, Math.min(0.68, l * 0.62 + 0.18)));
  }
  if (h >= 25 && h < 45) {
    // Oranges / browns -> rust / dark oxblood.
    return hslToHex(355, 0.55, Math.max(0.16, Math.min(0.46, l * 0.58)));
  }
  // Reds and crimson-adjacent hues.
  return hslToHex(354, 0.64, Math.max(0.14, Math.min(0.5, l * 0.6)));
}

const remapCache = new Map<string, string>();

export function bloodRemapColor(color: string): string {
  const cached = remapCache.get(color);
  if (cached !== undefined) return cached;
  const parsed = parseColor(color);
  if (!parsed) {
    remapCache.set(color, color);
    return color;
  }
  const hex = toHex(parsed.r, parsed.g, parsed.b);
  let out = SKIN_MAP[hex];
  if (!out) out = remapRgb(parsed.r, parsed.g, parsed.b);
  if (parsed.a < 1) {
    const p2 = parseColor(out)!;
    out = `rgba(${Math.round(p2.r)},${Math.round(p2.g)},${Math.round(p2.b)},${Number(parsed.a.toFixed(3))})`;
  }
  remapCache.set(color, out);
  return out;
}

// ---------- Config / query helpers ----------

export function parseBloodParam(search: string): boolean {
  try {
    const v = new URLSearchParams(search).get("blood");
    if (!v) return false;
    const low = v.trim().toLowerCase();
    return low === "1" || low === "true";
  } catch {
    return false;
  }
}

export function applyForcedBlood(messages: ServerMsg[], forced: boolean): ServerMsg[] {
  if (!forced) return messages;
  return messages.map((m) => (m.t === "lobby" ? { ...m, bloodMode: true } : m));
}

export function bloodToggle(current: boolean | undefined): { next: boolean; msg: ConfigMsg } {
  const next = !current;
  return { next, msg: { t: "config", bloodMode: next } };
}

// ---------- Blood Mode team identity: White (team 0) vs Red (team 1) ----------

export const BLOOD_TEAM_NAMES = [TEAM_NAMES[0]!, TEAM_NAMES[1]!] as const;
export const BLOOD_TEAM_COLORS = ["#f4f0ea", "#ff4057"] as const;

export function bloodTeamName(team: number): string {
  return team === 1 ? BLOOD_TEAM_NAMES[1] : BLOOD_TEAM_NAMES[0];
}

export function bloodTeamColor(team: number): string {
  return team === 1 ? BLOOD_TEAM_COLORS[1] : BLOOD_TEAM_COLORS[0];
}

// Purely visual text mapping for Blood Mode: core winner/banner strings keep
// Green/Purple gameplay identity, while the skin shows White/Red.
export function bloodRemapTeamText(text: string): string {
  return String(text ?? "")
    .replace(/\bGREEN\b/g, "WHITE")
    .replace(/\bPURPLE\b/g, "RED")
    .replace(/\bGreen\b/g, "White")
    .replace(/\bPurple\b/g, "Red");
}

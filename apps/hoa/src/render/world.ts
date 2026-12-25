// Scenery background and destructible house blocks.

import { BLOOD_COLORS, BLOOD_FONTS, stampPolygon } from "../blood-core";
import { GROUND_Y, computeGlobalFit } from "../camera";
import {
  clamp,
  fillCircle,
  fillEllipse,
  fillPoly,
  fillRoundRect,
  hash01,
  rgba,
  roundRectPath,
  segH,
  strokeLine,
  type ViewTransform,
} from "./common";
import { drawGlow, drawHalftoneOrb, drawStamp } from "./blood";

type Ctx = CanvasRenderingContext2D;

function worldDpr(): number {
  try {
    return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  } catch {
    return 1;
  }
}

function makeOffscreen(
  cssW: number,
  cssH: number,
  dpr: number,
): { canvas: HTMLCanvasElement; ctx: Ctx } | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(cssW * dpr));
  canvas.height = Math.max(1, Math.ceil(cssH * dpr));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { canvas, ctx };
}

interface NormalSceneryCache {
  w: number;
  h: number;
  dpr: number;
  hy: number;
  flipped: boolean;
  sky: HTMLCanvasElement;
  fg: HTMLCanvasElement;
}

interface BloodSceneryCache {
  w: number;
  h: number;
  dpr: number;
  hy: number;
  flipped: boolean;
  sky: HTMLCanvasElement;
  fg: HTMLCanvasElement;
  full: HTMLCanvasElement;
}

interface GroundTileCache {
  dpr: number;
  blood: boolean;
  canvas: HTMLCanvasElement;
}

const GROUND_TILE_W = 512;
const GROUND_TILE_H = 256;

let normalSceneryCache: NormalSceneryCache | null = null;
let bloodSceneryCache: BloodSceneryCache | null = null;
let groundTileCache: GroundTileCache | null = null;

interface BlockSpriteEntry {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  drawW: number;
  drawH: number;
  halfW: number;
  halfH: number;
}

const ATLAS_SIZE = 1024;
// Canonical block sprite resolution in CSS px per world unit. Sprites are keyed
// by world dimensions (not screen zoom) and scaled when drawn, so camera pans
// and zooms never churn the atlas or re-render block art every frame.
const BLOCK_SPRITE_SCALE = 12;
const BLOCK_SPRITE_MAX_UPSCALE = 2.4;
const blockSpriteCache = new Map<string, BlockSpriteEntry>();
let atlasCanvas: HTMLCanvasElement | null = null;
let atlasCtx: Ctx | null = null;
let atlasX = 0;
let atlasY = 0;
let atlasRowH = 0;
let atlasDpr = 0;

function resetBlockAtlas(dpr: number): void {
  blockSpriteCache.clear();
  atlasX = 0;
  atlasY = 0;
  atlasRowH = 0;
  atlasDpr = dpr;
  if (atlasCanvas && atlasCtx) {
    atlasCtx.setTransform(1, 0, 0, 1, 0, 0);
    atlasCtx.clearRect(0, 0, ATLAS_SIZE, ATLAS_SIZE);
  }
}

interface WorldLayerState {
  key: string;
  prevKey: string;
  w: number;
  h: number;
  dpr: number;
  solidCanvas: HTMLCanvasElement | null;
  solidCtx: Ctx | null;
  ghostCanvas: HTMLCanvasElement | null;
  ghostCtx: Ctx | null;
  hasSolid: boolean;
  hasGhost: boolean;
  baked: boolean;
}

const worldLayer: WorldLayerState = {
  key: "",
  prevKey: "",
  w: 0,
  h: 0,
  dpr: 1,
  solidCanvas: null,
  solidCtx: null,
  ghostCanvas: null,
  ghostCtx: null,
  hasSolid: false,
  hasGhost: false,
  baked: false,
};

export function clearWorldCaches(): void {
  resetBlockAtlas(0);
  normalSceneryCache = null;
  bloodSceneryCache = null;
  groundTileCache = null;
  worldLayer.baked = false;
  worldLayer.key = "";
  worldLayer.prevKey = "";
}

function cloud(ctx: Ctx, x: number, y: number, s: number, alpha: number): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  fillRoundRect(ctx, x - 64 * s, y - 14 * s, 128 * s, 30 * s, 15 * s, "#ffffff");
  fillCircle(ctx, x - 30 * s, y - 16 * s, 22 * s, "#ffffff");
  fillCircle(ctx, x + 4 * s, y - 24 * s, 28 * s, "#ffffff");
  fillCircle(ctx, x + 36 * s, y - 12 * s, 18 * s, "#ffffff");
  ctx.restore();
}

function rollingHill(
  ctx: Ctx,
  w: number,
  baseY: number,
  amp: number,
  color: string,
  phase: number,
): void {
  ctx.beginPath();
  ctx.moveTo(0, baseY + 80);
  ctx.lineTo(0, baseY + Math.sin(phase) * amp);
  const steps = 6;
  for (let i = 0; i < steps; i++) {
    const x0 = (w * i) / steps;
    const x1 = (w * (i + 1)) / steps;
    const xm = (x0 + x1) / 2;
    const y1 = baseY + Math.sin(phase + (i + 1) * 1.7) * amp;
    const ym = baseY - amp * 0.65 + Math.sin(phase + i * 2.3) * amp * 0.3;
    ctx.quadraticCurveTo(xm, ym, x1, y1);
  }
  ctx.lineTo(w, baseY + 80);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function treeSilhouette(ctx: Ctx, x: number, y: number, s: number, c1: string, c2: string): void {
  fillRoundRect(ctx, x - 3 * s, y - 26 * s, 6 * s, 28 * s, 2 * s, "#6b5440");
  fillCircle(ctx, x, y - 38 * s, 17 * s, c1);
  fillCircle(ctx, x - 13 * s, y - 29 * s, 12 * s, c2);
  fillCircle(ctx, x + 13 * s, y - 30 * s, 13 * s, c1);
  fillCircle(ctx, x + 2 * s, y - 22 * s, 11 * s, c2);
}

function smallHouseSilhouette(
  ctx: Ctx,
  x: number,
  y: number,
  s: number,
  wall: string,
  roof: string,
): void {
  // Wall.
  ctx.fillStyle = wall;
  ctx.fillRect(x - 26 * s, y - 30 * s, 52 * s, 32 * s);
  // Gable roof.
  fillPoly(
    ctx,
    [
      [x - 34 * s, y - 28 * s],
      [x, y - 54 * s],
      [x + 34 * s, y - 28 * s],
    ],
    roof,
  );
  // Chimney.
  ctx.fillStyle = roof;
  ctx.fillRect(x + 14 * s, y - 56 * s, 8 * s, 18 * s);
  // Windows.
  fillRoundRect(ctx, x - 18 * s, y - 22 * s, 11 * s, 12 * s, 2 * s, "#f7e6b0");
  fillRoundRect(ctx, x + 7 * s, y - 22 * s, 11 * s, 12 * s, 2 * s, "#f7e6b0");
  ctx.fillStyle = "#5c7d5f";
  ctx.fillRect(x - 4 * s, y - 14 * s, 8 * s, 16 * s);
}

export interface BloodRipple {
  x: number;
  y: number;
  radius: number;
  alpha: number;
}

function bloodGlowPool(
  ctx: Ctx,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: string,
  alpha: number,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / Math.max(1, rx));
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
  grad.addColorStop(0, rgba(color, alpha));
  grad.addColorStop(0.55, rgba(color, alpha * 0.42));
  grad.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function bloodHouseSilhouette(ctx: Ctx, x: number, y: number, s: number, alt: boolean): void {
  const ink = BLOOD_COLORS.silhouette;
  ctx.fillStyle = ink;
  ctx.fillRect(x - 26 * s, y - 30 * s, 52 * s, 32 * s);
  fillPoly(
    ctx,
    [
      [x - 34 * s, y - 28 * s],
      [x, y - 54 * s],
      [x + 34 * s, y - 28 * s],
    ],
    ink,
  );
  ctx.fillStyle = ink;
  ctx.fillRect(x + 14 * s, y - 58 * s, 8 * s, 20 * s);
  // Tiny crimson-lit windows in the black silhouette.
  const win = alt ? "#5e0b17" : "#7c1424";
  fillRoundRect(ctx, x - 18 * s, y - 22 * s, 10 * s, 12 * s, 2 * s, win);
  fillRoundRect(ctx, x + 8 * s, y - 22 * s, 10 * s, 12 * s, 2 * s, win);
}

function bloodTreeSilhouette(ctx: Ctx, x: number, y: number, s: number): void {
  const ink = BLOOD_COLORS.silhouette;
  fillRoundRect(ctx, x - 3 * s, y - 26 * s, 6 * s, 28 * s, 2 * s, ink);
  fillCircle(ctx, x, y - 38 * s, 17 * s, ink);
  fillCircle(ctx, x - 13 * s, y - 29 * s, 12 * s, ink);
  fillCircle(ctx, x + 13 * s, y - 30 * s, 13 * s, ink);
  fillCircle(ctx, x + 2 * s, y - 22 * s, 11 * s, ink);
}

function paintBloodScenerySky(ctx: Ctx, w: number, h: number, hy: number): void {
  const sky = ctx.createLinearGradient(0, 0, 0, Math.max(hy + 60, 120));
  sky.addColorStop(0, "#090909");
  sky.addColorStop(0.55, "#100609");
  sky.addColorStop(1, "#16080c");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Soft crimson glow pools behind the two houses and the middle lot.
  bloodGlowPool(ctx, w * 0.24, hy * 0.86, w * 0.24, h * 0.34, BLOOD_COLORS.red, 0.17);
  bloodGlowPool(ctx, w * 0.76, hy * 0.86, w * 0.24, h * 0.34, BLOOD_COLORS.red, 0.14);
  bloodGlowPool(ctx, w * 0.5, hy * 0.62, w * 0.26, h * 0.26, BLOOD_COLORS.redBright, 0.1);
}

function paintBloodSceneryFg(ctx: Ctx, w: number, hy: number, sidesFlipped: boolean): void {
  // Crimson halftone blood moon high in the sky.
  const moonX = w * 0.82;
  const moonY = Math.max(70, Math.min(hy * 0.23, 176));
  const moonD = clamp(w * 0.088, 76, 176);
  drawGlow(ctx, moonX, moonY, moonD * 2.5, BLOOD_COLORS.red, 0.55);
  ctx.save();
  ctx.globalAlpha = 0.42;
  ctx.strokeStyle = BLOOD_COLORS.red;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(moonX, moonY, moonD * 0.62, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
  drawHalftoneOrb(ctx, moonX, moonY, moonD, 0, 1);

  ctx.save();
  if (sidesFlipped) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  // Layered black rolling hills with a thin crimson haze rim.
  rollingHill(ctx, w, hy - 118, 30, "#160a0e", 0.6);
  rollingHill(ctx, w, hy - 76, 26, "#10080a", 2.1);
  rollingHill(ctx, w, hy - 42, 20, "#0a0607", 4.0);

  // Black suburban skyline.
  const skylineY = hy - 12;
  const houses: Array<[number, number, number]> = [
    [0.07, 1.0, 0],
    [0.17, 0.82, 1],
    [0.28, 1.1, 0],
    [0.41, 0.7, 1],
    [0.56, 0.95, 0],
    [0.69, 0.78, 1],
    [0.83, 1.05, 0],
    [0.94, 0.85, 1],
  ];
  const scaleK = clamp(w / 1920, 0.8, 1.2);
  for (const [fx, s, alt] of houses) {
    bloodHouseSilhouette(ctx, fx * w, skylineY, s * scaleK, alt === 1);
  }
  bloodTreeSilhouette(ctx, w * 0.13, skylineY, 1.0);
  bloodTreeSilhouette(ctx, w * 0.34, skylineY, 0.85);
  bloodTreeSilhouette(ctx, w * 0.62, skylineY, 1.05);
  bloodTreeSilhouette(ctx, w * 0.77, skylineY, 0.8);
  bloodTreeSilhouette(ctx, w * 0.89, skylineY, 0.9);

  // Dark crimson ink creek ribbon winding across the haze.
  const pondY = hy - 24;
  ctx.beginPath();
  ctx.moveTo(w * 0.3, pondY + 12);
  ctx.bezierCurveTo(w * 0.4, pondY - 16, w * 0.52, pondY + 14, w * 0.64, pondY - 6);
  ctx.bezierCurveTo(w * 0.72, pondY - 18, w * 0.82, pondY - 4, w * 0.88, pondY + 4);
  ctx.lineWidth = clamp(w * 0.016, 12, 26);
  ctx.strokeStyle = "#4c0b16";
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineWidth = clamp(w * 0.005, 3, 8);
  ctx.strokeStyle = "rgba(220,31,58,0.5)";
  ctx.beginPath();
  ctx.moveTo(w * 0.36, pondY + 2);
  ctx.bezierCurveTo(w * 0.44, pondY - 10, w * 0.53, pondY + 8, w * 0.63, pondY - 6);
  ctx.stroke();

  // Dark horizon haze strip.
  ctx.fillStyle = "#0a0708";
  ctx.fillRect(0, hy - 10, w, 44);
  // Black grass silhouette spikes (batched).
  ctx.fillStyle = BLOOD_COLORS.silhouette;
  ctx.beginPath();
  for (let i = 0; i < 26; i++) {
    const gx = (((i * 373) % 1000) / 1000) * w;
    const gy = hy - 8 + ((i * 7) % 12);
    ctx.moveTo(gx, gy);
    ctx.lineTo(gx + 4, gy - 11);
    ctx.lineTo(gx + 7, gy);
    ctx.lineTo(gx + 12, gy - 8);
    ctx.lineTo(gx + 14, gy);
    ctx.closePath();
  }
  ctx.fill();
  // Thin crimson horizon rim.
  ctx.fillStyle = "rgba(220,31,58,0.45)";
  ctx.fillRect(0, hy - 10, w, 2);
  ctx.restore();

  // Soft crimson haze just above the ground.
  const haze = ctx.createLinearGradient(0, hy - 90, 0, hy + 20);
  haze.addColorStop(0, "rgba(220,31,58,0)");
  haze.addColorStop(1, "rgba(220,31,58,0.16)");
  ctx.fillStyle = haze;
  ctx.fillRect(0, hy - 90, w, 110);
}

function getBloodSceneryCache(
  w: number,
  h: number,
  horizonY: number,
  sidesFlipped: boolean,
): BloodSceneryCache | null {
  const dpr = worldDpr();
  const c = bloodSceneryCache;
  if (
    c &&
    c.w === w &&
    c.h === h &&
    c.dpr === dpr &&
    c.flipped === sidesFlipped &&
    Math.abs(horizonY - c.hy) <= 1
  ) {
    return c;
  }
  const skyOff = makeOffscreen(w, h, dpr);
  const fgOff = makeOffscreen(w, h, dpr);
  const fullOff = makeOffscreen(w, h, dpr);
  if (!skyOff || !fgOff || !fullOff) return null;
  const hy = Math.round(horizonY);
  paintBloodScenerySky(skyOff.ctx, w, h, hy);
  paintBloodSceneryFg(fgOff.ctx, w, hy, sidesFlipped);
  fullOff.ctx.drawImage(skyOff.canvas, 0, 0, w, h);
  fullOff.ctx.drawImage(fgOff.canvas, 0, 0, w, h);
  bloodSceneryCache = {
    w,
    h,
    dpr,
    hy,
    flipped: sidesFlipped,
    sky: skyOff.canvas,
    fg: fgOff.canvas,
    full: fullOff.canvas,
  };
  return bloodSceneryCache;
}

export interface SceneryView {
  zoom: number;
  camX: number;
  baseScale: number;
  refHorizonY: number;
  shakeX?: number;
}

/// Background transform: anchored to the world ground line (no independent
/// vertical drift or gaps), reduced zoom and mild horizontal parallax so the
/// cached scenery stays painted and stable while the whole world pans/zooms.
function applySceneryTransform(
  ctx: Ctx,
  w: number,
  horizonY: number,
  view: SceneryView | undefined,
  refHy: number,
): void {
  const zoom = view && Number.isFinite(view.zoom) ? clamp(view.zoom, 0.1, 20) : 1;
  const bgZoom = 1 + (zoom - 1) * 0.35;
  const camX = view && Number.isFinite(view.camX) ? view.camX : 0;
  const baseScale = view && Number.isFinite(view.baseScale) ? view.baseScale : 1;
  const shakeX = view && Number.isFinite(view.shakeX) ? view.shakeX! : 0;
  const panX = -camX * baseScale * 0.15 * bgZoom + shakeX;
  ctx.translate(w / 2 + panX, horizonY);
  ctx.scale(bgZoom, bgZoom);
  ctx.translate(-w / 2, -refHy);
}

function paintBloodRipples(
  ctx: Ctx,
  w: number,
  h: number,
  ripples?: ReadonlyArray<BloodRipple>,
): void {
  if (!ripples) return;
  for (const rp of ripples) {
    if (rp.alpha <= 0.01 || rp.radius <= 0) continue;
    const cx = rp.x * w;
    const cy = rp.y * h;
    const rx = rp.radius * clamp(w / 1920, 0.62, 1.1);
    const ry = rx * 0.36;
    ctx.save();
    ctx.globalAlpha = rp.alpha;
    ctx.strokeStyle = "#8f1c2b";
    ctx.lineWidth = Math.max(2, rx * 0.012);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(220,31,58,0.45)";
    ctx.lineWidth = Math.max(1, rx * 0.005);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.76, ry * 0.76, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

function drawBloodScenery(
  ctx: Ctx,
  w: number,
  h: number,
  horizonY: number,
  sidesFlipped: boolean,
  time: number,
  ripples?: ReadonlyArray<BloodRipple>,
  view?: SceneryView,
): void {
  const refHy = view && Number.isFinite(view.refHorizonY) ? view.refHorizonY : horizonY;
  ctx.fillStyle = "#090909";
  ctx.fillRect(0, 0, w, h);
  const hasRipples = Boolean(ripples && ripples.length > 0);
  const cache = getBloodSceneryCache(w, h, refHy, sidesFlipped);
  if (cache) {
    if (!hasRipples) {
      ctx.save();
      applySceneryTransform(ctx, w, horizonY, view, refHy);
      ctx.drawImage(cache.full, 0, 0, w, h);
      ctx.restore();
      void time;
      return;
    }
    ctx.save();
    applySceneryTransform(ctx, w, horizonY, view, refHy);
    ctx.drawImage(cache.sky, 0, 0, w, h);
    ctx.restore();
    paintBloodRipples(ctx, w, h, ripples);
    ctx.save();
    applySceneryTransform(ctx, w, horizonY, view, refHy);
    ctx.drawImage(cache.fg, 0, 0, w, h);
    ctx.restore();
    void time;
    return;
  }
  const hy = horizonY;
  ctx.save();
  paintBloodScenerySky(ctx, w, h, hy);
  paintBloodRipples(ctx, w, h, ripples);
  paintBloodSceneryFg(ctx, w, hy, sidesFlipped);
  ctx.restore();
  void time;
}

function paintNormalScenerySky(
  ctx: Ctx,
  w: number,
  h: number,
  hy: number,
  sidesFlipped: boolean,
): void {
  const sky = ctx.createLinearGradient(0, 0, 0, Math.max(hy + 60, 100));
  sky.addColorStop(0, "#9fdcf7");
  sky.addColorStop(0.65, "#c6ecfb");
  sky.addColorStop(1, "#dff6ff");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  if (sidesFlipped) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  const sunX = w * 0.8;
  const sunY = Math.max(66, Math.min(hy * 0.24, 170));
  const sunR = clamp(w * 0.042, 34, 86);
  fillCircle(ctx, sunX, sunY, sunR * 1.7, "rgba(255,244,180,0.28)");
  fillCircle(ctx, sunX, sunY, sunR * 1.28, "rgba(255,236,140,0.42)");
  fillCircle(ctx, sunX, sunY, sunR, "#ffe066");
  fillCircle(ctx, sunX - sunR * 0.25, sunY - sunR * 0.25, sunR * 0.55, "#fff3ad");
  ctx.restore();
}

function paintNormalSceneryFg(ctx: Ctx, w: number, hy: number, sidesFlipped: boolean): void {
  ctx.save();
  if (sidesFlipped) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  // Layered rolling hills.
  rollingHill(ctx, w, hy - 118, 30, "#b7d79f", 0.6);
  rollingHill(ctx, w, hy - 76, 26, "#93c184", 2.1);
  rollingHill(ctx, w, hy - 42, 20, "#78a96c", 4.0);

  // Distant suburban skyline peeking above the horizon.
  const skylineY = hy - 12;
  const houses: Array<[number, number, number]> = [
    [0.07, 1.0, 0],
    [0.17, 0.82, 1],
    [0.28, 1.1, 0],
    [0.41, 0.7, 1],
    [0.56, 0.95, 0],
    [0.69, 0.78, 1],
    [0.83, 1.05, 0],
    [0.94, 0.85, 1],
  ];
  const scaleK = clamp(w / 1920, 0.8, 1.2);
  for (const [fx, s, alt] of houses) {
    smallHouseSilhouette(
      ctx,
      fx * w,
      skylineY,
      s * scaleK,
      alt ? "#8fb39a" : "#9cbca2",
      alt ? "#6f9a7d" : "#7aa587",
    );
  }
  treeSilhouette(ctx, w * 0.13, skylineY, 1.0, "#6f9f64", "#86b377");
  treeSilhouette(ctx, w * 0.34, skylineY, 0.85, "#63945a", "#7cac6d");
  treeSilhouette(ctx, w * 0.62, skylineY, 1.05, "#6f9f64", "#86b377");
  treeSilhouette(ctx, w * 0.77, skylineY, 0.8, "#7aa86c", "#90bc82");
  treeSilhouette(ctx, w * 0.89, skylineY, 0.9, "#63945a", "#7cac6d");

  // Blue pond / creek ribbon winding across the meadow.
  const pondY = hy - 24;
  ctx.beginPath();
  ctx.moveTo(w * 0.3, pondY + 12);
  ctx.bezierCurveTo(w * 0.4, pondY - 16, w * 0.52, pondY + 14, w * 0.64, pondY - 6);
  ctx.bezierCurveTo(w * 0.72, pondY - 18, w * 0.82, pondY - 4, w * 0.88, pondY + 4);
  ctx.lineWidth = clamp(w * 0.018, 14, 28);
  ctx.strokeStyle = "#5fc8ef";
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineWidth = clamp(w * 0.006, 4, 9);
  ctx.strokeStyle = "#a6e8fb";
  ctx.beginPath();
  ctx.moveTo(w * 0.36, pondY + 2);
  ctx.bezierCurveTo(w * 0.44, pondY - 10, w * 0.53, pondY + 8, w * 0.63, pondY - 6);
  ctx.stroke();

  // Meadow strip behind the soil lip.
  ctx.fillStyle = "#9ed27a";
  ctx.fillRect(0, hy - 10, w, 44);
  ctx.fillStyle = "#7cb85c";
  ctx.beginPath();
  for (let i = 0; i < 26; i++) {
    const gx = (((i * 373) % 1000) / 1000) * w;
    const gy = hy - 8 + ((i * 7) % 12);
    ctx.moveTo(gx, gy);
    ctx.lineTo(gx + 4, gy - 10);
    ctx.lineTo(gx + 7, gy);
    ctx.lineTo(gx + 12, gy - 7);
    ctx.lineTo(gx + 14, gy);
    ctx.closePath();
  }
  ctx.fill();
  for (let i = 0; i < 18; i++) {
    const fx = (((i * 521 + 90) % 1000) / 1000) * w;
    const fy = hy - 12 + ((i * 5) % 9);
    fillCircle(ctx, fx, fy, 2.6, i % 3 === 0 ? "#ffe066" : "#ffffff");
  }
  ctx.restore();

  // Soft horizon haze.
  const haze = ctx.createLinearGradient(0, hy - 90, 0, hy + 20);
  haze.addColorStop(0, "rgba(223,246,255,0)");
  haze.addColorStop(1, "rgba(223,246,255,0.22)");
  ctx.fillStyle = haze;
  ctx.fillRect(0, hy - 90, w, 110);
}

function getNormalSceneryCache(
  w: number,
  h: number,
  horizonY: number,
  sidesFlipped: boolean,
): NormalSceneryCache | null {
  const dpr = worldDpr();
  const c = normalSceneryCache;
  if (
    c &&
    c.w === w &&
    c.h === h &&
    c.dpr === dpr &&
    c.flipped === sidesFlipped &&
    Math.abs(horizonY - c.hy) <= 1
  ) {
    return c;
  }
  const skyOff = makeOffscreen(w, h, dpr);
  const fgOff = makeOffscreen(w, h, dpr);
  if (!skyOff || !fgOff) return null;
  const hy = Math.round(horizonY);
  paintNormalScenerySky(skyOff.ctx, w, h, hy, sidesFlipped);
  paintNormalSceneryFg(fgOff.ctx, w, hy, sidesFlipped);
  normalSceneryCache = {
    w,
    h,
    dpr,
    hy,
    flipped: sidesFlipped,
    sky: skyOff.canvas,
    fg: fgOff.canvas,
  };
  return normalSceneryCache;
}

export function drawScenery(
  ctx: Ctx,
  w: number,
  h: number,
  horizonY: number,
  sidesFlipped: boolean,
  time: number,
  blood = false,
  ripples?: ReadonlyArray<BloodRipple>,
  view?: SceneryView,
): void {
  if (blood) {
    drawBloodScenery(ctx, w, h, horizonY, sidesFlipped, time, ripples, view);
    return;
  }
  const refHy = view && Number.isFinite(view.refHorizonY) ? view.refHorizonY : horizonY;
  // Fill sky behind edges so reduced zoom / wide aspect panning never exposes
  // transparent canvas.
  ctx.fillStyle = "#9fdcf7";
  ctx.fillRect(0, 0, w, h);
  const cache = getNormalSceneryCache(w, h, refHy, sidesFlipped);
  if (cache) {
    ctx.save();
    applySceneryTransform(ctx, w, horizonY, view, refHy);
    ctx.drawImage(cache.sky, 0, 0, w, h);
    ctx.save();
    if (sidesFlipped) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    const drift = (time * 6) % (w + 320);
    cloud(ctx, ((w * 0.12 + drift) % (w + 320)) - 160, Math.max(58, refHy * 0.18), 0.9, 0.9);
    cloud(ctx, w * 0.42 - ((drift * 0.35) % 200), Math.max(96, refHy * 0.32), 0.72, 0.82);
    cloud(ctx, w * 0.64 + ((drift * 0.2) % 160), Math.max(48, refHy * 0.13), 0.55, 0.75);
    cloud(ctx, w * 0.25 - ((drift * 0.15) % 120), Math.max(140, refHy * 0.46), 0.6, 0.68);
    cloud(ctx, w * 0.9 - ((drift * 0.25) % 160), Math.max(150, refHy * 0.42), 0.5, 0.62);
    ctx.restore();
    ctx.restore();
    ctx.save();
    applySceneryTransform(ctx, w, horizonY, view, refHy);
    ctx.drawImage(cache.fg, 0, 0, w, h);
    ctx.restore();
    return;
  }
  const hy = horizonY;
  ctx.save();
  paintNormalScenerySky(ctx, w, h, hy, sidesFlipped);
  ctx.save();
  if (sidesFlipped) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  const drift = (time * 6) % (w + 320);
  cloud(ctx, ((w * 0.12 + drift) % (w + 320)) - 160, Math.max(58, hy * 0.18), 0.9, 0.9);
  cloud(ctx, w * 0.42 - ((drift * 0.35) % 200), Math.max(96, hy * 0.32), 0.72, 0.82);
  cloud(ctx, w * 0.64 + ((drift * 0.2) % 160), Math.max(48, hy * 0.13), 0.55, 0.75);
  cloud(ctx, w * 0.25 - ((drift * 0.15) % 120), Math.max(140, hy * 0.46), 0.6, 0.68);
  cloud(ctx, w * 0.9 - ((drift * 0.25) % 160), Math.max(150, hy * 0.42), 0.5, 0.62);
  ctx.restore();
  paintNormalSceneryFg(ctx, w, hy, sidesFlipped);
  ctx.restore();
}

function paintGroundTile(ctx: Ctx, blood: boolean): void {
  const w = GROUND_TILE_W;
  const h = GROUND_TILE_H;
  if (blood) {
    ctx.fillStyle = BLOOD_COLORS.ground;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#0f0c0e";
    for (let y = 0; y < h; y += 32) ctx.fillRect(0, y, w, 7);
    for (let i = 0; i < 22; i++) {
      const px = hash01(i * 37 + 5) * w;
      const py = hash01(i * 91 + 3) * h;
      const rr = 2 + hash01(i * 17) * 4;
      const color = i % 3 === 0 ? "#2a1d22" : "#1a1215";
      for (const dx of [-w, 0, w]) {
        for (const dy of [-h, 0, h]) fillEllipse(ctx, px + dx, py + dy, rr * 1.5, rr, color);
      }
    }
    return;
  }
  ctx.fillStyle = "#8a5a3b";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#7c4d31";
  for (let y = 0; y < h; y += 32) ctx.fillRect(0, y, w, 7);
  for (let i = 0; i < 22; i++) {
    const px = hash01(i * 37 + 5) * w;
    const py = hash01(i * 91 + 3) * h;
    const rr = 2 + hash01(i * 17) * 4;
    const color = i % 3 === 0 ? "#9c6a48" : "#73462c";
    for (const dx of [-w, 0, w]) {
      for (const dy of [-h, 0, h]) fillEllipse(ctx, px + dx, py + dy, rr * 1.5, rr, color);
    }
  }
}

function getGroundTileCache(blood: boolean): GroundTileCache | null {
  const dpr = worldDpr();
  const c = groundTileCache;
  if (c && c.dpr === dpr && c.blood === blood) return c;
  const off = makeOffscreen(GROUND_TILE_W, GROUND_TILE_H, dpr);
  if (!off) return null;
  paintGroundTile(off.ctx, blood);
  groundTileCache = {
    dpr,
    blood,
    canvas: off.canvas,
  };
  return groundTileCache;
}

function paintStaticGroundFallback(
  ctx: Ctx,
  w: number,
  h: number,
  gy: number,
  blood: boolean,
  detailZoom: number,
): void {
  const d = detailZoom;
  if (blood) {
    ctx.fillStyle = BLOOD_COLORS.ground;
    ctx.fillRect(0, gy, w, Math.max(0, h - gy + 24));
    ctx.fillStyle = "#0f0c0e";
    const bandH = 26;
    for (let y = gy + 26; y < h + bandH + 24; y += bandH) ctx.fillRect(0, y, w, 7);
    const soilTop = Math.max(0, gy);
    const soilH = Math.max(1, h - soilTop);
    for (let i = 0; i < 46; i++) {
      const px = hash01(i * 37 + 5) * w;
      const py = gy + 20 + hash01(i * 91 + 3) * Math.max(40, soilH);
      const rr = 2 + hash01(i * 17) * 4;
      fillEllipse(ctx, px, py, rr * 1.5, rr, i % 3 === 0 ? "#2a1d22" : "#1a1215");
    }
    const lipH = clamp(Math.min(w, h) * 0.006, 5, 10) * d;
    const lipTop = gy - 3 * d;
    ctx.fillStyle = "#0a0809";
    ctx.fillRect(0, lipTop, w, lipH);
    ctx.fillStyle = BLOOD_COLORS.red;
    ctx.fillRect(0, lipTop, w, Math.max(2, lipH * 0.32));
    ctx.fillStyle = "rgba(255,64,87,0.18)";
    ctx.fillRect(0, lipTop + lipH - 4 * d, w, 5 * d);
    return;
  }
  ctx.fillStyle = "#8a5a3b";
  ctx.fillRect(0, gy, w, Math.max(0, h - gy + 24));
  ctx.fillStyle = "#7c4d31";
  const bandH = 26;
  for (let y = gy + 26; y < h + bandH + 24; y += bandH) ctx.fillRect(0, y, w, 7);
  const soilTop = Math.max(0, gy);
  const soilH = Math.max(1, h - soilTop);
  for (let i = 0; i < 46; i++) {
    const px = hash01(i * 37 + 5) * w;
    const py = gy + 20 + hash01(i * 91 + 3) * Math.max(40, soilH);
    const rr = 2 + hash01(i * 17) * 4;
    fillEllipse(ctx, px, py, rr * 1.5, rr, i % 3 === 0 ? "#9c6a48" : "#73462c");
  }
  const lipH = clamp(Math.min(w, h) * 0.01, 10, 18) * d;
  const lipTop = gy - 3 * d;
  ctx.fillStyle = "#7fc45a";
  ctx.fillRect(0, lipTop, w, lipH);
  ctx.fillStyle = "#5fa33f";
  ctx.fillRect(0, lipTop + lipH - 3 * d, w, 4 * d);
}

export function drawGround(
  ctx: Ctx,
  t: ViewTransform,
  w: number,
  h: number,
  time: number,
  blood = false,
): void {
  const gy = t.sy(GROUND_Y);
  if (gy > h + 40) return;
  const fitScale = computeGlobalFit(w, h).scale;
  const detailZoom = clamp(t.scale / Math.max(0.001, fitScale), 0.55, 3.2);
  const d = detailZoom;
  const ox = t.sx(0);
  const tile = getGroundTileCache(blood);
  if (tile) {
    const baseColor = blood ? BLOOD_COLORS.ground : "#8a5a3b";
    const topY = Math.max(0, gy);
    if (topY < h) {
      ctx.fillStyle = baseColor;
      ctx.fillRect(0, topY, w, h - topY);
    }
    const tileW = GROUND_TILE_W * d;
    const tileH = GROUND_TILE_H * d;
    const patternTop = gy + 22 * d;
    const kStart = Math.floor((0 - ox) / tileW) - 1;
    const kEnd = Math.ceil((w - ox) / tileW) + 1;
    for (let row = 0; row < 64; row++) {
      const y = patternTop + row * tileH;
      if (y >= h) break;
      for (let k = kStart; k <= kEnd; k++) {
        const x = ox + k * tileW;
        ctx.drawImage(tile.canvas, 0, 0, tile.canvas.width, tile.canvas.height, x, y, tileW, tileH);
      }
    }
  } else {
    paintStaticGroundFallback(ctx, w, h, gy, blood, d);
  }

  // Scaled ground lip. Top edge follows t.sy(GROUND_Y) so it moves/zooms with
  // the whole world (no anchored baseline).
  const lipTop = gy - 3 * d;
  if (blood) {
    const lipH = clamp(Math.min(w, h) * 0.006, 5, 10) * d;
    ctx.fillStyle = "#0a0809";
    ctx.fillRect(0, lipTop, w, lipH);
    ctx.fillStyle = BLOOD_COLORS.red;
    ctx.fillRect(0, lipTop, w, Math.max(2, lipH * 0.32));
    ctx.fillStyle = "rgba(255,64,87,0.18)";
    ctx.fillRect(0, lipTop + lipH - 4 * d, w, 5 * d);
    return;
  }
  const lipH = clamp(Math.min(w, h) * 0.01, 10, 18) * d;
  ctx.fillStyle = "#7fc45a";
  ctx.fillRect(0, lipTop, w, lipH);
  ctx.fillStyle = "#5fa33f";
  ctx.fillRect(0, lipTop + lipH - 3 * d, w, 4 * d);

  // Grass blades anchored to the same world-x tile, gently swaying.
  const tPhase = time * 1.6;
  const span = GROUND_TILE_W * d;
  const gkStart = Math.floor((0 - ox) / span) - 1;
  const gkEnd = Math.ceil((w - ox) / span) + 1;
  const bladeH = 7 * d;
  for (let phase = 0; phase < 2; phase++) {
    ctx.fillStyle = phase === 0 ? "#6db24b" : "#93d86c";
    ctx.beginPath();
    for (let k = gkStart; k <= gkEnd; k++) {
      for (let i = phase; i < 24; i += 2) {
        const baseX = ox + k * span + (((i * 241 + 13) % 1000) / 1000) * span;
        const sway = Math.sin(tPhase + k * 0.7 + i * 0.7) * 1.6 * d;
        ctx.moveTo(baseX, gy + 1 * d);
        ctx.lineTo(baseX + 3 * d + sway, gy - bladeH);
        ctx.lineTo(baseX + 6 * d, gy + 1 * d);
        ctx.closePath();
      }
    }
    ctx.fill();
  }
}

function crackPath(ctx: Ctx, pts: Array<[number, number]>, color: string, width: number): void {
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
}

function drawDamage(ctx: Ctx, w: number, h: number, id: number, hpFrac: number): void {
  if (hpFrac >= 0.85) return;
  const heavy = hpFrac < 0.4;
  const c1 = heavy ? rgba("#241b16", 0.72) : rgba("#2b211b", 0.5);
  const c2 = heavy ? rgba("#241b16", 0.6) : rgba("#2b211b", 0.38);
  // Crack 1 zig-zags from the top edge.
  const sx = (segH(id, 1, 0) - 0.5) * w * 0.5;
  const len = (heavy ? 0.85 : 0.55) * h;
  crackPath(
    ctx,
    [
      [sx, -h / 2 + 1],
      [sx + (hash01(id + 3) - 0.5) * w * 0.22, -h / 2 + len * 0.4],
      [sx + (hash01(id + 7) - 0.5) * w * 0.34, -h / 2 + len * 0.72],
      [sx + (hash01(id + 11) - 0.5) * w * 0.3, -h / 2 + len],
    ],
    c1,
    heavy ? Math.max(2, h * 0.055) : Math.max(1.4, h * 0.038),
  );
  if (heavy) {
    // Second crack from bottom and a chipped corner.
    const sx2 = (segH(id, 2, 0) - 0.5) * w * 0.6;
    crackPath(
      ctx,
      [
        [sx2, h / 2],
        [sx2 + (hash01(id + 13) - 0.5) * w * 0.3, h / 2 - h * 0.3],
        [sx2 + (hash01(id + 17) - 0.5) * w * 0.42, h / 2 - h * 0.62],
      ],
      c2,
      Math.max(1.5, h * 0.045),
    );
    const cx = segH(id, 5, 0) > 0.5 ? w / 2 : -w / 2;
    const cy = h / 2;
    const cs = Math.min(w, h) * 0.34;
    fillPoly(
      ctx,
      [
        [cx, cy],
        [cx, cy - cs],
        [cx, cy - cs * 0.55],
      ],
      "#2a221d",
    );
    fillPoly(
      ctx,
      [
        [cx, cy],
        [cx - Math.sign(cx) * cs * 0.8, cy],
        [cx - Math.sign(cx) * cs * 0.35, cy - cs * 0.25],
      ],
      "#2a221d",
    );
  }
}

function blockMatArt(ctx: Ctx, mat: number, w: number, h: number, id: number, time: number): void {
  const minS = Math.min(Math.abs(w), Math.abs(h));
  const x0 = -w / 2;
  const y0 = -h / 2;
  switch (mat) {
    case 0: {
      // Thatch shingle.
      ctx.fillStyle = "#e2b85e";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#f0cf82";
      ctx.fillRect(x0, y0, w, h * 0.2);
      ctx.fillStyle = "#c99a44";
      ctx.fillRect(x0, y0 + h * 0.82, w, h * 0.18);
      ctx.strokeStyle = "#b38336";
      ctx.lineWidth = Math.max(1, h * 0.05);
      const ticks = Math.max(3, Math.round(w / Math.max(8, h * 0.5)));
      ctx.beginPath();
      for (let i = 1; i < ticks; i++) {
        const tx = x0 + (w * i) / ticks;
        ctx.moveTo(tx, y0 + h * 0.08);
        ctx.lineTo(tx - h * 0.05, y0 + h * 0.62);
      }
      ctx.stroke();
      ctx.fillStyle = "#f7dea0";
      for (let i = 0; i < ticks; i++) {
        if ((id + i) % 3 === 0) {
          ctx.fillRect(x0 + (w * (i + 0.3)) / ticks, y0 + h * 0.28, (w / ticks) * 0.4, h * 0.08);
        }
      }
      break;
    }
    case 1: {
      // Hedge clump.
      const rr = Math.min(w, h) * 0.28;
      roundRectPath(ctx, x0, y0, w, h, rr);
      ctx.fillStyle = "#4f9c40";
      ctx.fill();
      ctx.fillStyle = "#3d8133";
      ctx.fillRect(x0 + 1, y0 + h * 0.72, w - 2, h * 0.24);
      // Scalloped lighter top clumps.
      const bumps = Math.max(2, Math.round(w / Math.max(10, h * 0.55)));
      for (let i = 0; i < bumps; i++) {
        const bx = x0 + (w * (i + 0.5)) / bumps;
        fillCircle(ctx, bx, y0 + h * 0.26, Math.min(h * 0.36, (w / bumps) * 0.55), "#68b955");
        fillCircle(ctx, bx - 2, y0 + h * 0.22, Math.min(h * 0.15, (w / bumps) * 0.22), "#88d175");
      }
      for (let i = 0; i < bumps; i++) {
        const lx = x0 + (w * ((i + 0.2) % 1)) / bumps;
        fillEllipse(
          ctx,
          lx + w * 0.1,
          y0 + h * (0.62 + (i % 2) * 0.12),
          (w / bumps) * 0.18,
          h * 0.07,
          "#3a7a30",
          0.5,
        );
      }
      break;
    }
    case 2: {
      // Patio furniture.
      ctx.fillStyle = "#c97b45";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#e09a63";
      ctx.fillRect(x0, y0, w, h * 0.2);
      ctx.fillStyle = "#9c5a2e";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      // Inner cushion detail.
      const iw = w * 0.62;
      const ih = h * 0.42;
      fillRoundRect(ctx, -iw / 2, -ih / 2 + h * 0.02, iw, ih, Math.min(iw, ih) * 0.2, "#ffe2b8");
      ctx.fillStyle = "#d9b48a";
      ctx.fillRect(-iw * 0.32, -ih * 0.16, iw * 0.64, Math.max(1.5, ih * 0.1));
      ctx.fillRect(-iw * 0.32, ih * 0.1, iw * 0.64, Math.max(1.5, ih * 0.1));
      break;
    }
    case 3: {
      // Cedar lumber.
      ctx.fillStyle = "#bb7a45";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#d59561";
      ctx.fillRect(x0, y0, w, h * 0.16);
      ctx.fillStyle = "#9f6234";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      ctx.fillStyle = "#985c31";
      const ly = y0 + h * (0.38 + hash01(id) * 0.14);
      ctx.fillRect(x0 + w * 0.08, ly, w * 0.84, Math.max(1.5, h * 0.07));
      ctx.fillRect(x0 + w * 0.18, ly + h * 0.24, w * 0.5, Math.max(1.2, h * 0.05));
      break;
    }
    case 4: {
      // Clay brick.
      ctx.fillStyle = "#c4553c";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#d96c52";
      ctx.fillRect(x0, y0, w, h * 0.16);
      ctx.fillStyle = "#a84530";
      const rows = Math.max(1, Math.round(h / Math.max(5, h * 0.45)));
      const rowH = h / rows;
      ctx.fillRect(x0, y0 + rowH * 0.94, w, Math.max(1.2, h * 0.07));
      for (let r = 1; r < rows; r++) {
        ctx.fillRect(x0, y0 + rowH * r - Math.max(0.8, h * 0.035), w, Math.max(1.2, h * 0.07));
      }
      const cols = Math.max(2, Math.round(w / Math.max(7, h * 0.62)));
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if ((r + c) % 2 === 0) continue;
          const vx = x0 + (w * (c + (r % 2 ? 0.25 : 0.75))) / cols;
          ctx.fillRect(clamp(vx, x0 + 1, x0 + w - 2), y0 + rowH * r, Math.max(1, h * 0.05), rowH);
        }
      }
      break;
    }
    case 5: {
      // Poured concrete.
      ctx.fillStyle = "#5d646d";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#7a828c";
      ctx.fillRect(x0, y0, w, h * 0.17);
      ctx.fillStyle = "#4a5159";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      ctx.fillStyle = "#6c747e";
      for (let i = 0; i < 4; i++) {
        const sx = x0 + 4 + hash01(id * 31 + i) * Math.max(1, w - 8);
        const sy = y0 + h * 0.25 + hash01(id * 13 + i * 7) * h * 0.55;
        ctx.fillRect(sx, sy, Math.max(2, h * 0.1), Math.max(1.5, h * 0.05));
      }
      break;
    }
    case 6: {
      // Pumice slab (batched into 2 paths instead of up to 60 fillCircle calls).
      ctx.fillStyle = "#aebfc8";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#c9d8df";
      ctx.fillRect(x0, y0, w, h * 0.18);
      ctx.fillStyle = "#93a7b1";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      const count = Math.max(3, Math.round(w * 0.5));
      const rr = Math.max(1, h * 0.045);
      const spanW = Math.max(1, w - 6);
      ctx.fillStyle = "#d5e2e8";
      ctx.beginPath();
      for (let i = 0; i < count; i += 2) {
        const sx = x0 + 3 + hash01(id * 17 + i * 3) * spanW;
        const sy = y0 + h * 0.24 + hash01(id * 23 + i * 5) * h * 0.58;
        ctx.moveTo(sx + rr, sy);
        ctx.arc(sx, sy, rr, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.fillStyle = "#8fa3ad";
      ctx.beginPath();
      for (let i = 1; i < count; i += 2) {
        const sx = x0 + 3 + hash01(id * 17 + i * 3) * spanW;
        const sy = y0 + h * 0.24 + hash01(id * 23 + i * 5) * h * 0.58;
        ctx.moveTo(sx + rr, sy);
        ctx.arc(sx, sy, rr, 0, Math.PI * 2);
      }
      ctx.fill();
      break;
    }
    case 7: {
      // Dark faceted granite.
      ctx.fillStyle = "#4a4f57";
      ctx.fillRect(x0, y0, w, h);
      fillPoly(
        ctx,
        [
          [x0 + w * 0.12, y0 + h * 0.15],
          [x0 + w * 0.52, y0 + h * 0.08],
          [x0 + w * 0.4, y0 + h * 0.48],
          [x0 + w * 0.08, y0 + h * 0.52],
        ],
        "#6b7280",
      );
      fillPoly(
        ctx,
        [
          [x0 + w * 0.55, y0 + h * 0.12],
          [x0 + w * 0.92, y0 + h * 0.28],
          [x0 + w * 0.84, y0 + h * 0.74],
          [x0 + w * 0.46, y0 + h * 0.6],
        ],
        "#5a616b",
      );
      fillPoly(
        ctx,
        [
          [x0 + w * 0.12, y0 + h * 0.58],
          [x0 + w * 0.42, y0 + h * 0.52],
          [x0 + w * 0.36, y0 + h * 0.9],
          [x0 + w * 0.1, y0 + h * 0.86],
        ],
        "#3b4048",
      );
      fillPoly(
        ctx,
        [
          [x0 + w * 0.62, y0 + h * 0.66],
          [x0 + w * 0.86, y0 + h * 0.78],
          [x0 + w * 0.8, y0 + h * 0.92],
          [x0 + w * 0.54, y0 + h * 0.86],
        ],
        "#737b86",
      );
      break;
    }
    default: {
      // Bedrock foundation.
      ctx.fillStyle = "#343a42";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#4a525c";
      ctx.fillRect(x0, y0, w, h * 0.17);
      ctx.fillStyle = "#272c33";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      const inset = Math.max(3, Math.min(w, h) * 0.18);
      const br = Math.max(1.2, minS * 0.07);
      fillCircle(ctx, x0 + inset, y0 + inset, br, "#8b949e");
      fillCircle(ctx, x0 + w - inset, y0 + inset, br, "#8b949e");
      fillCircle(ctx, x0 + inset, y0 + h - inset, br, "#8b949e");
      fillCircle(ctx, x0 + w - inset, y0 + h - inset, br, "#8b949e");
      break;
    }
  }
  void time;
}

function drawCrate(ctx: Ctx, w: number, h: number, dangerous: boolean): void {
  if (dangerous) {
    ctx.fillStyle = "#e2453c";
    ctx.fillRect(-w / 2, -h / 2, w, h);
    // Hazard stripe bands top & bottom.
    ctx.save();
    ctx.beginPath();
    ctx.rect(-w / 2, -h / 2, w, h * 0.2);
    ctx.rect(-w / 2, h / 2 - h * 0.2, w, h * 0.2);
    ctx.clip();
    ctx.fillStyle = "#ffcc01";
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.fillStyle = "#2b2520";
    const step = Math.max(6, w * 0.2);
    for (let sx = -w; sx < w * 1.2; sx += step) {
      fillPoly(
        ctx,
        [
          [sx, -h / 2],
          [sx + step * 0.45, -h / 2],
          [sx + step * 0.45 + h * 0.25, h / 2],
          [sx + h * 0.25, h / 2],
        ],
        "#2b2520",
      );
    }
    ctx.restore();
    ctx.fillStyle = "#ff6b62";
    ctx.fillRect(-w / 2, -h / 2 + h * 0.2, w, h * 0.06);
    // Bold exclamation.
    ctx.save();
    ctx.fillStyle = "#2b2520";
    ctx.font = `700 ${Math.round(h * 0.52)}px Bangers, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", 2.5, 4);
    ctx.fillStyle = "#ffffff";
    ctx.fillText("!", 0, 1);
    ctx.restore();
  } else {
    ctx.fillStyle = "#ffd23f";
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.fillStyle = "#ffe07a";
    ctx.fillRect(-w / 2, -h / 2, w, h * 0.18);
    ctx.fillStyle = "#e0aa1f";
    ctx.fillRect(-w / 2, h / 2 - h * 0.16, w, h * 0.16);
    // Tape strip and corner nails.
    ctx.fillStyle = "#f7ecb5";
    ctx.fillRect(-w * 0.09, -h / 2, w * 0.18, h);
    ctx.fillStyle = "#b98f1e";
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        fillCircle(
          ctx,
          sx * (w / 2 - w * 0.12),
          sy * (h / 2 - h * 0.12),
          Math.max(1.2, w * 0.03),
          "#b98f1e",
        );
      }
    }
    ctx.save();
    ctx.fillStyle = "#2c2416";
    ctx.font = `700 ${Math.round(h * 0.68)}px Bangers, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("?", 0, h * 0.04);
    ctx.restore();
  }
}

function drawFencePanel(ctx: Ctx, w: number, h: number): void {
  const slatCount = Math.max(4, Math.round(w / Math.max(8, h * 0.42)));
  const slatW = w / slatCount;
  // Rails behind.
  ctx.fillStyle = "#d9d5c6";
  ctx.fillRect(-w / 2, -h * 0.28, w, h * 0.16);
  ctx.fillRect(-w / 2, h * 0.14, w, h * 0.16);
  for (let i = 0; i < slatCount; i++) {
    const sx = -w / 2 + i * slatW + slatW * 0.08;
    const sw = slatW * 0.84;
    const top = -h / 2;
    fillPoly(
      ctx,
      [
        [sx, -h * 0.06],
        [sx + sw / 2, top],
        [sx + sw, -h * 0.06],
        [sx + sw, h / 2],
        [sx, h / 2],
      ],
      "#f7f5ec",
    );
    ctx.fillStyle = "#dcd8c8";
    ctx.fillRect(sx + sw * 0.78, -h * 0.02, sw * 0.22, h * 0.5);
    ctx.fillStyle = "#f7f5ec";
    ctx.fillRect(sx + sw * 0.78, -h * 0.04, sw * 0.08, h * 0.52);
  }
  // Subtle top highlight rail line omitted.
}

function drawBounceBar(ctx: Ctx, w: number, h: number, time: number): void {
  const r = h * 0.46;
  ctx.save();
  roundRectPath(ctx, -w / 2, -h / 2, w, h, r);
  ctx.clip();
  const colors = ["#e8483f", "#ffcc01", "#2e9fe0", "#f7f5ec"];
  const stripeW = Math.max(10, h * 0.55);
  const shift = Math.sin(time * 2) * 4;
  for (let i = -1, x = -w / 2 - stripeW; x < w / 2 + stripeW; i++, x += stripeW) {
    ctx.fillStyle = colors[((i % colors.length) + colors.length) % colors.length]!;
    ctx.fillRect(x + shift, -h / 2, stripeW + 1, h);
  }
  ctx.fillStyle = "rgba(255,255,255,0.34)";
  ctx.fillRect(-w / 2, -h / 2 + 2, w, h * 0.2);
  ctx.fillStyle = "rgba(0,0,0,0.14)";
  ctx.fillRect(-w / 2, h / 2 - h * 0.2, w, h * 0.2);
  ctx.restore();
  fillCircle(ctx, -w / 2 + r * 0.35, 0, r * 0.2, "rgba(255,255,255,0.55)");
}

function drawRigCart(ctx: Ctx, w: number, h: number): void {
  // Steel chassis.
  ctx.fillStyle = "#5a646e";
  ctx.fillRect(-w / 2, h * 0.1, w, h * 0.24);
  // Hazard body.
  ctx.save();
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h * 0.68);
  ctx.clip();
  ctx.fillStyle = "#f2c21b";
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.fillStyle = "#2b2520";
  const step = Math.max(8, w * 0.18);
  for (let sx = -w; sx < w * 1.2; sx += step) {
    fillPoly(
      ctx,
      [
        [sx, -h / 2],
        [sx + step * 0.45, -h / 2],
        [sx + step * 0.45 + h * 0.5, h / 2],
        [sx + h * 0.5, h / 2],
      ],
      "#2b2520",
    );
  }
  ctx.restore();
  fillRoundRect(ctx, -w / 2, h * 0.06, w, h * 0.1, 0.05, "#3f4750");
  // Wheels.
  fillCircle(ctx, -w * 0.28, h / 2 - 2, Math.max(3, h * 0.16), "#2b2f35");
  fillCircle(ctx, w * 0.28, h / 2 - 2, Math.max(3, h * 0.16), "#2b2f35");
  fillCircle(ctx, -w * 0.28, h / 2 - 2, Math.max(1.5, h * 0.06), "#9aa4ae");
  fillCircle(ctx, w * 0.28, h / 2 - 2, Math.max(1.5, h * 0.06), "#9aa4ae");
}

function drawRail(ctx: Ctx, w: number, h: number, id: number): void {
  ctx.fillStyle = "#5a646e";
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.fillStyle = "#b0bcc6";
  ctx.fillRect(-w / 2, -h / 2, w, h * 0.28);
  ctx.fillStyle = "#8a949e";
  ctx.fillRect(-w / 2, -h / 2 + h * 0.28, w, h * 0.44);
  ctx.fillStyle = "#3f4750";
  ctx.fillRect(-w / 2, h / 2 - h * 0.24, w, h * 0.24);
  const n = Math.max(2, Math.round(w / 18));
  for (let i = 0; i < n; i++) {
    const bx = -w / 2 + (w * (i + 0.5)) / n;
    fillCircle(ctx, bx, h * 0.02 + ((id + i) % 2) * 2, Math.max(1.5, h * 0.1), "#d5dde4");
  }
}

// ---------- Blood Mode block / prop art ----------

function drawDamageBlood(ctx: Ctx, w: number, h: number, id: number, hpFrac: number): void {
  if (hpFrac >= 0.85) return;
  const heavy = hpFrac < 0.42;
  const main = heavy ? "#ff4057" : "#ff6b7c";
  const core = heavy ? "#ffd0d6" : "#ff4057";
  const crack = (pts: Array<[number, number]>, width: number): void => {
    // Crisp layered crimson stroke glow (zero ctx.shadowBlur GPU pass, warm: 0).
    crackPath(ctx, pts, "rgba(255,64,87,0.22)", width * 2.5);
    crackPath(ctx, pts, "rgba(255,64,87,0.45)", width * 1.55);
    crackPath(ctx, pts, main, width);
    crackPath(ctx, pts, core, Math.max(1, width * 0.32));
  };
  const sx = (segH(id, 1, 0) - 0.5) * w * 0.5;
  const len = (heavy ? 0.85 : 0.55) * h;
  crack(
    [
      [sx, -h / 2 + 1],
      [sx + (hash01(id + 3) - 0.5) * w * 0.22, -h / 2 + len * 0.4],
      [sx + (hash01(id + 7) - 0.5) * w * 0.34, -h / 2 + len * 0.72],
      [sx + (hash01(id + 11) - 0.5) * w * 0.3, -h / 2 + len],
    ],
    heavy ? Math.max(2, h * 0.055) : Math.max(1.4, h * 0.036),
  );
  if (heavy) {
    const sx2 = (segH(id, 2, 0) - 0.5) * w * 0.6;
    crack(
      [
        [sx2, h / 2],
        [sx2 + (hash01(id + 13) - 0.5) * w * 0.3, h / 2 - h * 0.3],
        [sx2 + (hash01(id + 17) - 0.5) * w * 0.42, h / 2 - h * 0.62],
      ],
      Math.max(1.5, h * 0.045),
    );
    const cx = segH(id, 5, 0) > 0.5 ? w / 2 : -w / 2;
    const cy = h / 2;
    const cs = Math.min(w, h) * 0.34;
    fillPoly(
      ctx,
      [
        [cx, cy],
        [cx, cy - cs],
        [cx, cy - cs * 0.55],
      ],
      "#140a0d",
    );
    fillPoly(
      ctx,
      [
        [cx, cy],
        [cx - Math.sign(cx) * cs * 0.8, cy],
        [cx - Math.sign(cx) * cs * 0.35, cy - cs * 0.25],
      ],
      "#140a0d",
    );
  }
}

function blockMatArtBlood(
  ctx: Ctx,
  mat: number,
  w: number,
  h: number,
  id: number,
  time: number,
): void {
  const minS = Math.min(Math.abs(w), Math.abs(h));
  const x0 = -w / 2;
  const y0 = -h / 2;
  switch (mat) {
    case 0: {
      // Burnt rust thatch shingles.
      ctx.fillStyle = "#9c252e";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#b3313a";
      ctx.fillRect(x0, y0, w, h * 0.18);
      ctx.fillStyle = "#7b1b24";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      ctx.strokeStyle = "#4d0e15";
      ctx.lineWidth = Math.max(1, h * 0.055);
      const ticks = Math.max(3, Math.round(w / Math.max(8, h * 0.5)));
      ctx.beginPath();
      for (let i = 1; i < ticks; i++) {
        const tx = x0 + (w * i) / ticks;
        ctx.moveTo(tx, y0 + h * 0.08);
        ctx.lineTo(tx - h * 0.05, y0 + h * 0.62);
      }
      ctx.stroke();
      ctx.fillStyle = "#d75860";
      for (let i = 0; i < ticks; i++) {
        if ((id + i) % 3 === 0) {
          ctx.fillRect(x0 + (w * (i + 0.3)) / ticks, y0 + h * 0.28, (w / ticks) * 0.4, h * 0.075);
        }
      }
      break;
    }
    case 1: {
      // Dark crimson hedge clump with bright top tuft dots.
      const rr = Math.min(w, h) * 0.28;
      roundRectPath(ctx, x0, y0, w, h, rr);
      ctx.fillStyle = "#5e1022";
      ctx.fill();
      ctx.fillStyle = "#470b19";
      ctx.fillRect(x0 + 1, y0 + h * 0.72, w - 2, h * 0.24);
      const bumps = Math.max(2, Math.round(w / Math.max(10, h * 0.55)));
      for (let i = 0; i < bumps; i++) {
        const bx = x0 + (w * (i + 0.5)) / bumps;
        const br = Math.min(h * 0.36, (w / bumps) * 0.55);
        fillCircle(ctx, bx, y0 + h * 0.28, br, "#741428");
        fillCircle(
          ctx,
          bx,
          y0 + h * 0.22,
          Math.max(1.2, Math.min(h * 0.16, (w / bumps) * 0.24)),
          "#e02d45",
        );
        fillCircle(
          ctx,
          bx + (w / bumps) * 0.2,
          y0 + h * 0.33,
          Math.max(1, Math.min(h * 0.09, (w / bumps) * 0.14)),
          "#ff4057",
        );
      }
      for (let i = 0; i < bumps; i++) {
        const lx = x0 + (w * ((i + 0.2) % 1)) / bumps;
        fillEllipse(
          ctx,
          lx + w * 0.1,
          y0 + h * (0.62 + (i % 2) * 0.12),
          (w / bumps) * 0.18,
          h * 0.07,
          "#3b0914",
          0.5,
        );
      }
      break;
    }
    case 2: {
      // Warm rust patio furniture with off-white cushion.
      ctx.fillStyle = "#b32735";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#cf3b45";
      ctx.fillRect(x0, y0, w, h * 0.2);
      ctx.fillStyle = "#821b27";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      const iw = w * 0.62;
      const ih = h * 0.44;
      fillRoundRect(ctx, -iw / 2, -ih / 2 + h * 0.02, iw, ih, Math.min(iw, ih) * 0.2, "#d9c4be");
      ctx.fillStyle = "#5e0b17";
      ctx.fillRect(-iw * 0.32, -ih * 0.16, iw * 0.64, Math.max(1.5, ih * 0.1));
      ctx.fillRect(-iw * 0.32, ih * 0.1, iw * 0.64, Math.max(1.5, ih * 0.1));
      break;
    }
    case 3: {
      // Blood-stained dark crimson lumber with black grain.
      ctx.fillStyle = "#8f1c2b";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#a52939";
      ctx.fillRect(x0, y0, w, h * 0.16);
      ctx.fillStyle = "#6b1320";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      ctx.fillStyle = "#170608";
      const ly = y0 + h * (0.38 + hash01(id) * 0.14);
      ctx.fillRect(x0 + w * 0.08, ly, w * 0.84, Math.max(1.5, h * 0.075));
      ctx.fillRect(x0 + w * 0.18, ly + h * 0.24, w * 0.5, Math.max(1.2, h * 0.05));
      break;
    }
    case 4: {
      // Deep maroon brick with lighter red mortar lines.
      ctx.fillStyle = "#5a1624";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#6d1d2d";
      ctx.fillRect(x0, y0, w, h * 0.16);
      ctx.fillStyle = "#b83245";
      const rows = Math.max(1, Math.round(h / Math.max(5, h * 0.45)));
      const rowH = h / rows;
      ctx.fillRect(x0, y0 + rowH * 0.94, w, Math.max(1.2, h * 0.075));
      for (let r = 1; r < rows; r++) {
        ctx.fillRect(x0, y0 + rowH * r - Math.max(0.8, h * 0.04), w, Math.max(1.2, h * 0.075));
      }
      const cols = Math.max(2, Math.round(w / Math.max(7, h * 0.62)));
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if ((r + c) % 2 === 0) continue;
          const vx = x0 + (w * (c + (r % 2 ? 0.25 : 0.75))) / cols;
          ctx.fillRect(clamp(vx, x0 + 1, x0 + w - 2), y0 + rowH * r, Math.max(1, h * 0.06), rowH);
        }
      }
      break;
    }
    case 5: {
      // Near-black concrete with a crisp crimson top bevel.
      ctx.fillStyle = "#1d181b";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#c82338";
      ctx.fillRect(x0, y0, w, h * 0.17);
      ctx.fillStyle = "#0f0c0e";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      ctx.fillStyle = "#2e262a";
      for (let i = 0; i < 4; i++) {
        const sx = x0 + 4 + hash01(id * 31 + i) * Math.max(1, w - 8);
        const sy = y0 + h * 0.25 + hash01(id * 13 + i * 7) * h * 0.55;
        ctx.fillRect(sx, sy, Math.max(2, h * 0.1), Math.max(1.5, h * 0.05));
      }
      break;
    }
    case 6: {
      // Cool ash-grey pumice for neutral value contrast (batched into 2 paths).
      ctx.fillStyle = "#8a7a86";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#a596a1";
      ctx.fillRect(x0, y0, w, h * 0.18);
      ctx.fillStyle = "#6b5d68";
      ctx.fillRect(x0, y0 + h * 0.84, w, h * 0.16);
      const count = Math.max(3, Math.round(w * 0.5));
      const rr = Math.max(1, h * 0.045);
      const spanW = Math.max(1, w - 6);
      ctx.fillStyle = "#c4b6c0";
      ctx.beginPath();
      for (let i = 0; i < count; i += 2) {
        const sx = x0 + 3 + hash01(id * 17 + i * 3) * spanW;
        const sy = y0 + h * 0.24 + hash01(id * 23 + i * 5) * h * 0.58;
        ctx.moveTo(sx + rr, sy);
        ctx.arc(sx, sy, rr, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.fillStyle = "#564a54";
      ctx.beginPath();
      for (let i = 1; i < count; i += 2) {
        const sx = x0 + 3 + hash01(id * 17 + i * 3) * spanW;
        const sy = y0 + h * 0.24 + hash01(id * 23 + i * 5) * h * 0.58;
        ctx.moveTo(sx + rr, sy);
        ctx.arc(sx, sy, rr, 0, Math.PI * 2);
      }
      ctx.fill();
      break;
    }
    case 7: {
      // Obsidian granite with dark red facets.
      ctx.fillStyle = "#151115";
      ctx.fillRect(x0, y0, w, h);
      fillPoly(
        ctx,
        [
          [x0 + w * 0.12, y0 + h * 0.15],
          [x0 + w * 0.52, y0 + h * 0.08],
          [x0 + w * 0.4, y0 + h * 0.48],
          [x0 + w * 0.08, y0 + h * 0.52],
        ],
        "#2c1119",
      );
      fillPoly(
        ctx,
        [
          [x0 + w * 0.55, y0 + h * 0.12],
          [x0 + w * 0.92, y0 + h * 0.28],
          [x0 + w * 0.84, y0 + h * 0.74],
          [x0 + w * 0.46, y0 + h * 0.6],
        ],
        "#3d1521",
      );
      fillPoly(
        ctx,
        [
          [x0 + w * 0.12, y0 + h * 0.58],
          [x0 + w * 0.42, y0 + h * 0.52],
          [x0 + w * 0.36, y0 + h * 0.9],
          [x0 + w * 0.1, y0 + h * 0.86],
        ],
        "#0c090b",
      );
      fillPoly(
        ctx,
        [
          [x0 + w * 0.62, y0 + h * 0.66],
          [x0 + w * 0.86, y0 + h * 0.78],
          [x0 + w * 0.8, y0 + h * 0.92],
          [x0 + w * 0.54, y0 + h * 0.86],
        ],
        "#4c1f2e",
      );
      break;
    }
    default: {
      // Pitch-black foundation with double crimson border & red bolt dots.
      ctx.fillStyle = "#0b0b0b";
      ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = "#141012";
      ctx.fillRect(x0, y0, w, h * 0.16);
      ctx.fillStyle = "#070607";
      ctx.fillRect(x0, y0 + h * 0.86, w, h * 0.14);
      const bw = Math.max(1, minS * 0.06);
      ctx.save();
      ctx.strokeStyle = BLOOD_COLORS.red;
      ctx.lineWidth = Math.max(1.5, bw);
      ctx.strokeRect(x0 + bw * 0.9, y0 + bw * 0.9, w - bw * 1.8, h - bw * 1.8);
      ctx.strokeStyle = "#7c1424";
      ctx.lineWidth = Math.max(1, bw * 0.55);
      ctx.strokeRect(x0 + bw * 2.6, y0 + bw * 2.6, w - bw * 5.2, h - bw * 5.2);
      ctx.restore();
      const inset = Math.max(3, minS * 0.22);
      const br = Math.max(1.5, minS * 0.075);
      fillCircle(ctx, x0 + inset, y0 + inset, br, "#ff4057");
      fillCircle(ctx, x0 + w - inset, y0 + inset, br, "#ff4057");
      fillCircle(ctx, x0 + inset, y0 + h - inset, br, "#ff4057");
      fillCircle(ctx, x0 + w - inset, y0 + h - inset, br, "#ff4057");
      break;
    }
  }
  void time;
}

function drawCrateBlood(ctx: Ctx, w: number, h: number, dangerous: boolean): void {
  if (dangerous) {
    // Black hazard box with a bright crimson rough border and red "!".
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(-w / 2, -h / 2, w, h);
    const j = Math.max(0.8, Math.min(2.2, Math.min(w, h) * 0.05));
    const pts = stampPolygon(w, h, 4242 + Math.round(w * 3 + h * 5), j);
    ctx.save();
    ctx.translate(-w / 2, -h / 2);
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
    ctx.closePath();
    ctx.strokeStyle = BLOOD_COLORS.redBright;
    ctx.lineWidth = Math.max(2, Math.min(w, h) * 0.085);
    ctx.lineJoin = "miter";
    ctx.stroke();
    ctx.restore();
    // Subtle corner cut marks.
    ctx.strokeStyle = "rgba(220,31,58,0.55)";
    ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.03);
    ctx.strokeRect(-w * 0.34, -h * 0.34, w * 0.68, h * 0.68);
    ctx.save();
    ctx.fillStyle = BLOOD_COLORS.redBright;
    ctx.font = `${Math.round(h * 0.56)}px ${BLOOD_FONTS.display}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", 0, h * 0.02);
    ctx.restore();
  } else {
    // Crimson rough stamp box with a black question mark.
    ctx.save();
    ctx.translate(-w / 2, -h / 2);
    const seed = (Math.round(w * 7 + h * 13) % 997) + 3;
    drawStamp(
      ctx,
      0,
      0,
      w,
      h,
      BLOOD_COLORS.red,
      seed,
      Math.max(1, Math.min(3, Math.min(w, h) * 0.07)),
    );
    ctx.restore();
    ctx.save();
    ctx.fillStyle = "#0a0a0a";
    ctx.font = `${Math.round(h * 0.74)}px ${BLOOD_FONTS.display}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("?", 0, h * 0.04);
    ctx.restore();
  }
}

function drawFencePanelBlood(ctx: Ctx, w: number, h: number): void {
  const slatCount = Math.max(4, Math.round(w / Math.max(8, h * 0.42)));
  const slatW = w / slatCount;
  const lw = Math.max(1.2, Math.min(w, h) * 0.035);
  // Rails behind.
  ctx.fillStyle = "#0b0809";
  ctx.fillRect(-w / 2, -h * 0.28, w, h * 0.16);
  ctx.fillRect(-w / 2, h * 0.14, w, h * 0.16);
  ctx.strokeStyle = "#7c1424";
  ctx.lineWidth = Math.max(1, lw * 0.6);
  ctx.strokeRect(-w / 2, -h * 0.28, w, h * 0.16);
  ctx.strokeRect(-w / 2, h * 0.14, w, h * 0.16);
  for (let i = 0; i < slatCount; i++) {
    const sx = -w / 2 + i * slatW + slatW * 0.08;
    const sw = slatW * 0.84;
    const top = -h / 2;
    const pts: Array<[number, number]> = [
      [sx, -h * 0.06],
      [sx + sw / 2, top],
      [sx + sw, -h * 0.06],
      [sx + sw, h / 2],
      [sx, h / 2],
    ];
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0], pts[k]![1]);
    ctx.closePath();
    ctx.fillStyle = "#0a0a0a";
    ctx.fill();
    ctx.strokeStyle = BLOOD_COLORS.red;
    ctx.lineWidth = lw;
    ctx.lineJoin = "miter";
    ctx.stroke();
    // Subtle crimson inner highlight.
    ctx.fillStyle = "rgba(220,31,58,0.35)";
    ctx.fillRect(sx + sw * 0.12, -h * 0.02, Math.max(1, sw * 0.1), h * 0.44);
  }
}

function drawBounceBarBlood(ctx: Ctx, w: number, h: number, time: number): void {
  const r = h * 0.46;
  ctx.save();
  roundRectPath(ctx, -w / 2, -h / 2, w, h, r);
  ctx.clip();
  const colors = ["#dc1f3a", "#0a0a0a", "#5e0b17", "#ff4057", "#0a0a0a"];
  const bandH = Math.max(5, h / 4);
  const shift = Math.sin(time * 2) * 3;
  for (let i = -2, y = -h / 2 - bandH; y < h / 2 + bandH; i++, y += bandH) {
    ctx.fillStyle = colors[((i % colors.length) + colors.length) % colors.length]!;
    ctx.fillRect(-w / 2, y + shift, w, bandH + 1);
  }
  // Glossy top highlight + lower shade.
  ctx.fillStyle = "rgba(255,255,255,0.3)";
  ctx.fillRect(-w / 2, -h / 2 + 2, w, h * 0.2);
  ctx.fillStyle = "rgba(0,0,0,0.34)";
  ctx.fillRect(-w / 2, h / 2 - h * 0.2, w, h * 0.2);
  ctx.restore();
  fillCircle(ctx, -w / 2 + r * 0.35, -h * 0.1, r * 0.2, "rgba(255,255,255,0.5)");
}

function drawRigCartBlood(ctx: Ctx, w: number, h: number): void {
  // Charcoal chassis.
  ctx.fillStyle = "#1c181b";
  ctx.fillRect(-w / 2, h * 0.1, w, h * 0.24);
  // Crimson / black hazard body.
  ctx.save();
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h * 0.68);
  ctx.clip();
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.fillStyle = BLOOD_COLORS.red;
  const step = Math.max(8, w * 0.18);
  for (let sx = -w; sx < w * 1.2; sx += step) {
    fillPoly(
      ctx,
      [
        [sx, -h / 2],
        [sx + step * 0.45, -h / 2],
        [sx + step * 0.45 + h * 0.5, h / 2],
        [sx + h * 0.5, h / 2],
      ],
      BLOOD_COLORS.red,
    );
  }
  ctx.restore();
  fillRoundRect(ctx, -w / 2, h * 0.06, w, h * 0.1, 0.05, "#141012");
  fillCircle(ctx, -w * 0.28, h / 2 - 2, Math.max(3, h * 0.16), "#060606");
  fillCircle(ctx, w * 0.28, h / 2 - 2, Math.max(3, h * 0.16), "#060606");
  fillCircle(ctx, -w * 0.28, h / 2 - 2, Math.max(1.5, h * 0.06), "#ff4057");
  fillCircle(ctx, w * 0.28, h / 2 - 2, Math.max(1.5, h * 0.06), "#ff4057");
}

function drawRailBlood(ctx: Ctx, w: number, h: number, id: number): void {
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h);
  ctx.clip();
  ctx.fillStyle = BLOOD_COLORS.red;
  const step = Math.max(7, h * 1.4);
  for (let sx = -w; sx < w; sx += step) {
    fillPoly(
      ctx,
      [
        [sx, -h / 2],
        [sx + step * 0.5, -h / 2],
        [sx + step * 0.5 - h, h / 2],
        [sx - h, h / 2],
      ],
      BLOOD_COLORS.red,
    );
  }
  ctx.restore();
  ctx.fillStyle = "rgba(227,225,221,0.35)";
  ctx.fillRect(-w / 2, -h / 2, w, Math.max(1, h * 0.12));
  const n = Math.max(2, Math.round(w / 18));
  for (let i = 0; i < n; i++) {
    const bx = -w / 2 + (w * (i + 0.5)) / n;
    fillCircle(ctx, bx, h * 0.02 + ((id + i) % 2) * 2, Math.max(1.5, h * 0.1), "#e3e1dd");
  }
}

export const GHOST_ALPHA = 0.38;

/// Active team whose own structure is ghosted during aim, or null otherwise.
export function activeGhostTeam(
  snap: { phase?: unknown; activeTeam?: unknown } | null | undefined,
): number | null {
  if (!snap || String(snap.phase ?? "") !== "aim") return null;
  const team = Number(snap.activeTeam);
  return team === 0 || team === 1 ? team : null;
}

function blockDamageBucket(hpFrac: number, blood: boolean): number {
  if (hpFrac >= 0.85) return 0;
  return hpFrac < (blood ? 0.42 : 0.4) ? 2 : 1;
}

function drawBlockGeometry(
  ctx: Ctx,
  id: number,
  wpx: number,
  hpx: number,
  shape: number,
  mat: number,
  hpFrac: number,
  flags: number,
  team: number,
  blood: boolean,
  time: number,
): void {
  if (flags & 128 && !(flags & 64)) {
    if (blood) drawRailBlood(ctx, wpx, Math.max(2, hpx), id);
    else drawRail(ctx, wpx, Math.max(2, hpx), id);
  } else if (flags & 64) {
    if (blood) drawRigCartBlood(ctx, wpx, hpx);
    else drawRigCart(ctx, wpx, hpx);
  } else if (flags & 16) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(-wpx / 2 - 2, -hpx / 2 - 2, wpx + 4, hpx + 4);
    ctx.clip();
    if (blood) drawBounceBarBlood(ctx, wpx, hpx, time);
    else drawBounceBar(ctx, wpx, hpx, time);
    ctx.restore();
  } else if (flags & 8) {
    if (blood) drawFencePanelBlood(ctx, wpx, hpx);
    else drawFencePanel(ctx, wpx, hpx);
  } else if (flags & 4) {
    if (blood) drawCrateBlood(ctx, wpx, hpx, true);
    else drawCrate(ctx, wpx, hpx, true);
  } else if (flags & 2) {
    if (blood) drawCrateBlood(ctx, wpx, hpx, false);
    else drawCrate(ctx, wpx, hpx, false);
  } else if (shape === 1) {
    const r = wpx;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.clip();
    if (blood) blockMatArtBlood(ctx, mat, r * 2, r * 2, id, time);
    else blockMatArt(ctx, mat, r * 2, r * 2, id, time);
    fillCircle(
      ctx,
      -r * 0.3,
      -r * 0.32,
      r * 0.42,
      blood ? "rgba(255,64,87,0.2)" : "rgba(255,255,255,0.18)",
    );
    ctx.restore();
  } else {
    if (blood) blockMatArtBlood(ctx, mat, wpx, hpx, id, time);
    else blockMatArt(ctx, mat, wpx, hpx, id, time);
    if (hpFrac < 0.85) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(-wpx / 2, -hpx / 2, wpx, hpx);
      ctx.clip();
      if (blood) drawDamageBlood(ctx, wpx, hpx, id, hpFrac);
      else drawDamage(ctx, wpx, hpx, id, hpFrac);
      ctx.restore();
    }
  }
  // Team identity in both skins: White (team 0) vs Red (team 1) accents.
  if (team === 0 || team === 1) {
    const accent = blood
      ? team === 0
        ? "#f4f0ea"
        : "#ff4057"
      : team === 0
        ? "#fffaf0"
        : "#d21f33";
    const outline = blood ? accent : "#1d2a33";
    const tint = blood
      ? team === 0
        ? "rgba(244,240,234,0.10)"
        : "rgba(220,31,58,0.11)"
      : team === 0
        ? "rgba(255,250,240,0.12)"
        : "rgba(210,31,51,0.10)";
    const lw = Math.max(1.4, Math.min(wpx, hpx) * 0.05);
    ctx.save();
    if (shape === 1) {
      const rr = wpx;
      fillCircle(ctx, 0, 0, rr, tint);
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(1, rr - lw * 0.5), 0, Math.PI * 2);
      ctx.strokeStyle = outline;
      ctx.lineWidth = blood ? lw : lw * 2;
      ctx.stroke();
      if (!blood) {
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(1, rr - lw * 1.6), 0, Math.PI * 2);
        ctx.strokeStyle = accent;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
    } else {
      if (!(flags & (8 | 16 | 64 | 128))) {
        ctx.fillStyle = tint;
        ctx.fillRect(-wpx / 2, -hpx / 2, wpx, hpx);
      }
      ctx.strokeStyle = outline;
      ctx.lineWidth = blood ? lw : lw * 2;
      const insetO = blood ? lw * 0.5 : lw;
      ctx.strokeRect(
        -wpx / 2 + insetO,
        -hpx / 2 + insetO,
        Math.max(1, wpx - insetO * 2),
        Math.max(1, hpx - insetO * 2),
      );
      if (!blood) {
        const insetI = lw * 2.6;
        if (wpx > insetI * 2 + 1 && hpx > insetI * 2 + 1) {
          ctx.strokeStyle = accent;
          ctx.lineWidth = lw;
          ctx.strokeRect(
            -wpx / 2 + insetI,
            -hpx / 2 + insetI,
            Math.max(1, wpx - insetI * 2),
            Math.max(1, hpx - insetI * 2),
          );
        }
      }
    }
    ctx.restore();
  }
}

function getBlockSprite(
  id: number,
  worldW: number,
  worldH: number,
  shape: number,
  mat: number,
  hpFrac: number,
  flags: number,
  team: number,
  blood: boolean,
  dpr: number,
): BlockSpriteEntry | null {
  if (typeof document === "undefined") return null;
  // Bounce bars animate with time and damaged blocks are rare; draw those live.
  if (flags & 16) return null;
  const dmgBucket =
    shape === 1 || (flags & (2 | 4 | 8 | 16 | 64 | 128)) !== 0
      ? 0
      : blockDamageBucket(hpFrac, blood);
  if (dmgBucket > 0) return null;

  const wWorld = Math.max(0.05, Math.round(worldW * 20) / 20);
  const hWorld = Math.max(0.05, Math.round(worldH * 20) / 20);
  const wBase = wWorld * BLOCK_SPRITE_SCALE;
  const hBase = shape === 1 ? wBase : hWorld * BLOCK_SPRITE_SCALE;
  const effH = flags & 128 && !(flags & 64) ? Math.max(2, hBase) : hBase;
  const wQ = Math.max(1, Math.round(wBase * 2) / 2);
  const hQ = Math.max(1, Math.round(effH * 2) / 2);
  let variantId = 0;
  if (flags & 128 && !(flags & 64)) {
    variantId = id & 1;
  } else if ((flags & (2 | 4 | 8 | 64)) === 0) {
    if (mat === 0) variantId = ((id % 3) + 3) % 3;
    else if (mat === 3 || mat === 5 || mat === 6) variantId = id & 3;
  }
  if (atlasDpr !== dpr) resetBlockAtlas(dpr);
  const key = `${blood ? 1 : 0}|${flags}|${shape}|${mat}|${wQ}|${hQ}|${team}|${variantId}`;
  const hit = blockSpriteCache.get(key);
  if (hit) return hit;

  const pad = 2;
  const baseW = shape === 1 ? wQ * 2 : wQ;
  const baseH = shape === 1 ? wQ * 2 : hQ;
  const drawW = baseW + pad * 2;
  const drawH = baseH + pad * 2;
  const pw = Math.max(2, Math.ceil(drawW * dpr));
  const ph = Math.max(2, Math.ceil(drawH * dpr));
  // Large or oversized blocks draw directly without consuming atlas space.
  if (pw > 256 || ph > 256) return null;

  if (!atlasCanvas) {
    atlasCanvas = document.createElement("canvas");
    atlasCanvas.width = ATLAS_SIZE;
    atlasCanvas.height = ATLAS_SIZE;
    atlasCtx = atlasCanvas.getContext("2d");
  }
  const ag = atlasCtx;
  if (!ag) return null;

  // Shelf-pack into the single 1024x1024 atlas canvas.
  if (atlasX + pw + 1 > ATLAS_SIZE) {
    atlasX = 0;
    atlasY += atlasRowH + 1;
    atlasRowH = 0;
  }
  if (atlasY + ph + 1 > ATLAS_SIZE) {
    resetBlockAtlas(dpr);
  }
  const sx = atlasX;
  const sy = atlasY;
  atlasX += pw + 1;
  if (ph > atlasRowH) atlasRowH = ph;

  ag.save();
  ag.setTransform(1, 0, 0, 1, 0, 0);
  ag.beginPath();
  ag.rect(sx, sy, pw, ph);
  ag.clip();
  ag.clearRect(sx, sy, pw, ph);
  ag.setTransform(dpr, 0, 0, dpr, sx + (drawW * dpr) / 2, sy + (drawH * dpr) / 2);
  drawBlockGeometry(ag, id, wQ, hQ, shape, mat, 1, flags, team, blood, 0);
  ag.restore();

  const entry: BlockSpriteEntry = {
    sx,
    sy,
    sw: pw,
    sh: ph,
    drawW,
    drawH,
    halfW: drawW / 2,
    halfH: drawH / 2,
  };
  blockSpriteCache.set(key, entry);
  return entry;
}

function drawSingleBlock(
  ctx: Ctx,
  id: number,
  sx: number,
  sy: number,
  angle: number,
  wpx: number,
  hpx: number,
  worldW: number,
  worldH: number,
  shape: number,
  mat: number,
  hpFrac: number,
  flags: number,
  team: number,
  blood: boolean,
  time: number,
  dpr: number,
): void {
  const rotated = Math.abs(angle) >= 0.01;
  const sprite = getBlockSprite(id, worldW, worldH, shape, mat, hpFrac, flags, team, blood, dpr);
  if (sprite && atlasCanvas) {
    const baseW = Math.max(0.5, sprite.drawW - 4);
    const baseH = Math.max(0.5, sprite.drawH - 4);
    const desiredW = shape === 1 ? wpx * 2 : wpx;
    const desiredH = shape === 1 ? hpx * 2 : hpx;
    const scaleX = desiredW / baseW;
    const scaleY = desiredH / baseH;
    const maxScale = Math.max(scaleX, scaleY);
    if (maxScale <= BLOCK_SPRITE_MAX_UPSCALE && maxScale >= 0.02) {
      const dw = sprite.drawW * scaleX;
      const dh = sprite.drawH * scaleY;
      if (!rotated) {
        ctx.drawImage(
          atlasCanvas,
          sprite.sx,
          sprite.sy,
          sprite.sw,
          sprite.sh,
          sx - dw / 2,
          sy - dh / 2,
          dw,
          dh,
        );
      } else {
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate((-angle * Math.PI) / 180);
        ctx.drawImage(
          atlasCanvas,
          sprite.sx,
          sprite.sy,
          sprite.sw,
          sprite.sh,
          -dw / 2,
          -dh / 2,
          dw,
          dh,
        );
        ctx.restore();
      }
      return;
    }
  }
  // High zoom (or oversized sprite): draw the crisp vector block directly.
  // Only a few blocks are visible at high zoom.
  ctx.save();
  ctx.translate(sx, sy);
  if (rotated) ctx.rotate((-angle * Math.PI) / 180);
  drawBlockGeometry(ctx, id, wpx, hpx, shape, mat, hpFrac, flags, team, blood, time);
  ctx.restore();
}

function computeStaticBodiesKey(
  bodies: ReadonlyArray<readonly unknown[]>,
  t: ViewTransform,
  cssW: number,
  cssH: number,
  dpr: number,
  blood: boolean,
  ghostTeam: number | null,
): string {
  let h1 = 2166136261 | 0;
  let h2 = 33554467 | 0;
  let n = 0;
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    if (!Array.isArray(b) || b.length < 10) continue;
    const flags = Math.round(Number(b[9]));
    if (flags & 16) continue;
    const id = Number(b[0]) | 0;
    const wx = Math.round(Number(b[1]) * 100) | 0;
    const wy = Math.round(Number(b[2]) * 100) | 0;
    const ang = Math.round(Number(b[3]) * 50) | 0;
    const w = Math.round(Number(b[4]) * 100) | 0;
    const h = Math.round(Number(b[5]) * 100) | 0;
    const shape = Number(b[6]) | 0;
    const mat = clamp(Math.round(Number(b[7])), 0, 8) | 0;
    const dmg = blockDamageBucket(clamp(Number(b[8]), 0, 1), blood);
    const team = b.length >= 11 ? Number(b[10]) | 0 : -1;
    h1 = Math.imul(h1 ^ id, 16777619);
    h1 = Math.imul(h1 ^ wx, 16777619);
    h1 = Math.imul(h1 ^ wy, 16777619);
    h1 = Math.imul(h1 ^ ang, 16777619);
    h2 = Math.imul(h2 ^ w, 16777619);
    h2 = Math.imul(h2 ^ h, 16777619);
    h2 = Math.imul(
      h2 ^ ((flags << 12) ^ (mat << 6) ^ (dmg << 4) ^ (shape << 2) ^ (team + 2)),
      16777619,
    );
    n++;
  }
  const scaleQ = Math.round(t.scale * 1000);
  const oxQ = Math.round(t.ox * 10);
  const oyQ = Math.round(t.oy * 10);
  return `${cssW}|${cssH}|${dpr}|${blood ? 1 : 0}|${ghostTeam ?? -1}|${scaleQ}|${oxQ}|${oyQ}|${n}|${h1 >>> 0}|${h2 >>> 0}`;
}

function ensureLayerCanvas(
  which: "solid" | "ghost",
  cssW: number,
  cssH: number,
  dpr: number,
): Ctx | null {
  if (typeof document === "undefined") return null;
  const pw = Math.max(1, Math.ceil(cssW * dpr));
  const ph = Math.max(1, Math.ceil(cssH * dpr));
  let canvas = which === "solid" ? worldLayer.solidCanvas : worldLayer.ghostCanvas;
  let g = which === "solid" ? worldLayer.solidCtx : worldLayer.ghostCtx;
  if (!canvas) {
    canvas = document.createElement("canvas");
    if (which === "solid") worldLayer.solidCanvas = canvas;
    else worldLayer.ghostCanvas = canvas;
  }
  if (canvas.width !== pw || canvas.height !== ph || !g) {
    canvas.width = pw;
    canvas.height = ph;
    g = canvas.getContext("2d");
    if (which === "solid") worldLayer.solidCtx = g;
    else worldLayer.ghostCtx = g;
  }
  if (!g) return null;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, pw, ph);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return g;
}

export function drawBodies(
  ctx: Ctx,
  bodies: ReadonlyArray<readonly unknown[]>,
  t: ViewTransform,
  cssW: number,
  cssH: number,
  time: number,
  blood = false,
  ghostTeam: number | null = null,
): void {
  const dpr = worldDpr();
  const canCacheLayer = typeof document !== "undefined" && bodies.length >= 16;
  const bounceIndices: number[] = [];

  if (canCacheLayer) {
    const sceneKey = computeStaticBodiesKey(bodies, t, cssW, cssH, dpr, blood, ghostTeam);
    if (worldLayer.baked && worldLayer.key === sceneKey) {
      // Fast path: static scene — blit 1–2 pre-composited layers + live bounce bars.
      if (worldLayer.hasSolid && worldLayer.solidCanvas) {
        ctx.drawImage(worldLayer.solidCanvas, 0, 0, cssW, cssH);
      }
      if (worldLayer.hasGhost && worldLayer.ghostCanvas) {
        ctx.save();
        ctx.globalAlpha *= GHOST_ALPHA;
        ctx.drawImage(worldLayer.ghostCanvas, 0, 0, cssW, cssH);
        ctx.restore();
      }
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        if (!Array.isArray(b) || b.length < 10) continue;
        if ((Math.round(Number(b[9])) & 16) !== 0) bounceIndices.push(i);
      }
      if (bounceIndices.length > 0) {
        drawBouncePass(ctx, bodies, bounceIndices, t, cssW, cssH, time, blood, ghostTeam);
      }
      return;
    }

    // Bake into offscreen layers once the scene has settled for 2 consecutive frames
    // so actively zooming/panning/exploding frames do not pay double-blit cost.
    if (worldLayer.prevKey === sceneKey) {
      const solidG = ensureLayerCanvas("solid", cssW, cssH, dpr);
      const ghostG =
        ghostTeam === 0 || ghostTeam === 1 ? ensureLayerCanvas("ghost", cssW, cssH, dpr) : null;
      if (solidG) {
        let hasSolid = false;
        let hasGhost = false;
        for (let i = 0; i < bodies.length; i++) {
          const b = bodies[i];
          if (!Array.isArray(b) || b.length < 10) continue;
          const flags = Math.round(Number(b[9]));
          if (flags & 16) {
            bounceIndices.push(i);
            continue;
          }
          const id = Number(b[0]);
          const wx = Number(b[1]);
          const wy = Number(b[2]);
          const angle = Number(b[3]);
          const w = Number(b[4]);
          const h = Number(b[5]);
          const shape = Number(b[6]);
          const mat = clamp(Math.round(Number(b[7])), 0, 8);
          const hpFrac = clamp(Number(b[8]), 0, 1);
          const team = b.length >= 11 ? Number(b[10]) : -1;
          const sx = t.sx(wx);
          const sy = t.sy(wy);
          const margin = Math.max(w, h) * t.scale + 30;
          if (
            sx < -margin * 2 ||
            sx > cssW + margin * 2 ||
            sy < -margin * 2 ||
            sy > cssH + margin * 2
          ) {
            continue;
          }
          const wpx = w * t.scale;
          const hpx = h * t.scale;
          if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(wpx)) continue;
          const ghost = (ghostTeam === 0 || ghostTeam === 1) && team === ghostTeam;
          if (ghost && ghostG) {
            hasGhost = true;
            drawSingleBlock(
              ghostG,
              id,
              sx,
              sy,
              angle,
              wpx,
              hpx,
              w,
              h,
              shape,
              mat,
              hpFrac,
              flags,
              team,
              blood,
              time,
              dpr,
            );
          } else {
            hasSolid = true;
            drawSingleBlock(
              solidG,
              id,
              sx,
              sy,
              angle,
              wpx,
              hpx,
              w,
              h,
              shape,
              mat,
              hpFrac,
              flags,
              team,
              blood,
              time,
              dpr,
            );
          }
        }
        worldLayer.key = sceneKey;
        worldLayer.prevKey = sceneKey;
        worldLayer.w = cssW;
        worldLayer.h = cssH;
        worldLayer.dpr = dpr;
        worldLayer.hasSolid = hasSolid;
        worldLayer.hasGhost = hasGhost;
        worldLayer.baked = true;
        if (hasSolid && worldLayer.solidCanvas) {
          ctx.drawImage(worldLayer.solidCanvas, 0, 0, cssW, cssH);
        }
        if (hasGhost && worldLayer.ghostCanvas) {
          ctx.save();
          ctx.globalAlpha *= GHOST_ALPHA;
          ctx.drawImage(worldLayer.ghostCanvas, 0, 0, cssW, cssH);
          ctx.restore();
        }
        if (bounceIndices.length > 0) {
          drawBouncePass(ctx, bodies, bounceIndices, t, cssW, cssH, time, blood, ghostTeam);
        }
        return;
      }
    }
    worldLayer.prevKey = sceneKey;
    worldLayer.baked = false;
  }

  // Dynamic / moving frame: draw per-block sprites directly with batched ghost alpha.
  const ghostIndices: number[] = [];
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    if (!Array.isArray(b) || b.length < 10) continue;
    const team = b.length >= 11 ? Number(b[10]) : -1;
    if ((ghostTeam === 0 || ghostTeam === 1) && team === ghostTeam) {
      ghostIndices.push(i);
      continue;
    }
    const id = Number(b[0]);
    const wx = Number(b[1]);
    const wy = Number(b[2]);
    const angle = Number(b[3]);
    const w = Number(b[4]);
    const h = Number(b[5]);
    const shape = Number(b[6]);
    const mat = clamp(Math.round(Number(b[7])), 0, 8);
    const hpFrac = clamp(Number(b[8]), 0, 1);
    const flags = Math.round(Number(b[9]));
    const sx = t.sx(wx);
    const sy = t.sy(wy);
    const margin = Math.max(w, h) * t.scale + 30;
    if (sx < -margin * 2 || sx > cssW + margin * 2 || sy < -margin * 2 || sy > cssH + margin * 2) {
      continue;
    }
    const wpx = w * t.scale;
    const hpx = h * t.scale;
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(wpx)) continue;
    drawSingleBlock(
      ctx,
      id,
      sx,
      sy,
      angle,
      wpx,
      hpx,
      w,
      h,
      shape,
      mat,
      hpFrac,
      flags,
      team,
      blood,
      time,
      dpr,
    );
  }
  if (ghostIndices.length > 0) {
    ctx.save();
    ctx.globalAlpha *= GHOST_ALPHA;
    for (let gi = 0; gi < ghostIndices.length; gi++) {
      const b = bodies[ghostIndices[gi]!]!;
      const id = Number(b[0]);
      const wx = Number(b[1]);
      const wy = Number(b[2]);
      const angle = Number(b[3]);
      const w = Number(b[4]);
      const h = Number(b[5]);
      const shape = Number(b[6]);
      const mat = clamp(Math.round(Number(b[7])), 0, 8);
      const hpFrac = clamp(Number(b[8]), 0, 1);
      const flags = Math.round(Number(b[9]));
      const team = b.length >= 11 ? Number(b[10]) : -1;
      const sx = t.sx(wx);
      const sy = t.sy(wy);
      const margin = Math.max(w, h) * t.scale + 30;
      if (
        sx < -margin * 2 ||
        sx > cssW + margin * 2 ||
        sy < -margin * 2 ||
        sy > cssH + margin * 2
      ) {
        continue;
      }
      const wpx = w * t.scale;
      const hpx = h * t.scale;
      if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(wpx)) continue;
      drawSingleBlock(
        ctx,
        id,
        sx,
        sy,
        angle,
        wpx,
        hpx,
        w,
        h,
        shape,
        mat,
        hpFrac,
        flags,
        team,
        blood,
        time,
        dpr,
      );
    }
    ctx.restore();
  }
  void segH;
  void fillEllipse;
  void strokeLine;
}

function drawBouncePass(
  ctx: Ctx,
  bodies: ReadonlyArray<readonly unknown[]>,
  indices: number[],
  t: ViewTransform,
  cssW: number,
  cssH: number,
  time: number,
  blood: boolean,
  ghostTeam: number | null,
): void {
  for (let i = 0; i < indices.length; i++) {
    const b = bodies[indices[i]!]!;
    const id = Number(b[0]);
    const wx = Number(b[1]);
    const wy = Number(b[2]);
    const angle = Number(b[3]);
    const w = Number(b[4]);
    const h = Number(b[5]);
    const shape = Number(b[6]);
    const mat = clamp(Math.round(Number(b[7])), 0, 8);
    const hpFrac = clamp(Number(b[8]), 0, 1);
    const flags = Math.round(Number(b[9]));
    const team = b.length >= 11 ? Number(b[10]) : -1;
    const ghost = (ghostTeam === 0 || ghostTeam === 1) && team === ghostTeam;
    const sx = t.sx(wx);
    const sy = t.sy(wy);
    const margin = Math.max(w, h) * t.scale + 30;
    if (sx < -margin * 2 || sx > cssW + margin * 2 || sy < -margin * 2 || sy > cssH + margin * 2) {
      continue;
    }
    const wpx = w * t.scale;
    const hpx = h * t.scale;
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(wpx)) continue;
    ctx.save();
    if (ghost) ctx.globalAlpha *= GHOST_ALPHA;
    ctx.translate(sx, sy);
    if (Math.abs(angle) >= 0.01) ctx.rotate((-angle * Math.PI) / 180);
    drawBlockGeometry(ctx, id, wpx, hpx, shape, mat, hpFrac, flags, team, blood, time);
    ctx.restore();
  }
}

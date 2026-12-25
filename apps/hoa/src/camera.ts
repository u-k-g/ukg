// Global arena framing for the big screen. Computes the camera fit from the
// live snapshot's structural bodies so both houses and the central structure
// stay inside the frame below the HUD and above the ground band on any aspect
// ratio, while cam.zoom remains a relative multiplier on top of the fit.

import { clamp, type ViewTransform } from "./render/common";
import { hudTopInset, previewBannerBottom } from "./render/hud-layout";

export const GROUND_Y = -41.8;
export const SIDE_MARGIN_WORLD = 12;
export const TOP_PAD_WORLD = 4;
export const FALLBACK_BOUNDS: CameraBounds = { minX: -80, maxX: 80, minY: GROUND_Y, maxY: -18 };

const FLAG_CRATE_NORMAL = 2;
const FLAG_CRATE_HAZARD = 4;
const FLAG_CART = 64;
const FLAG_RAIL = 128;

export interface CameraBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
  mode?: string;
}

export function clampCameraZoom(zoom: number): number {
  return clamp(Number.isFinite(zoom) ? zoom : 1, 0.35, 3);
}

/// Structural world bounds from snapshot body rows (id, x, y, angle, w, h,
/// shape, mat, hpFrac, flags). Rig rails/cart and crates are skipped so moving
/// hazards do not chatter the global frame; every renderable house and central
/// block stays included.
export function boundsFromSnapshotBodies(bodies: unknown): CameraBounds {
  if (!Array.isArray(bodies)) return FALLBACK_BOUNDS;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const row of bodies) {
    if (!Array.isArray(row) || row.length < 10) continue;
    const wx = Number(row[1]);
    const wy = Number(row[2]);
    const angle = (Number(row[3]) * Math.PI) / 180;
    const w = Math.abs(Number(row[4]));
    const h = Math.abs(Number(row[5]));
    const shape = Math.round(Number(row[6]));
    const flags = Math.round(Number(row[9]));
    if (
      !Number.isFinite(wx) ||
      !Number.isFinite(wy) ||
      !Number.isFinite(angle) ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      !Number.isFinite(shape) ||
      !Number.isFinite(flags)
    ) {
      continue;
    }
    if ((flags & FLAG_CART) !== 0 || (flags & FLAG_RAIL) !== 0) continue;
    if ((flags & (FLAG_CRATE_NORMAL | FLAG_CRATE_HAZARD)) !== 0) continue;
    let ex: number;
    let ey: number;
    if (shape === 1) {
      // Circular bodies store the radius in w (and mirror it into h).
      ex = w;
      ey = w;
    } else {
      const c = Math.abs(Math.cos(angle));
      const s = Math.abs(Math.sin(angle));
      ex = c * w * 0.5 + s * h * 0.5;
      ey = s * w * 0.5 + c * h * 0.5;
    }
    minX = Math.min(minX, wx - ex);
    maxX = Math.max(maxX, wx + ex);
    minY = Math.min(minY, wy - ey);
    maxY = Math.max(maxY, wy + ey);
    count += 1;
  }
  if (count === 0) return FALLBACK_BOUNDS;
  return {
    minX: Math.max(-110, Math.min(-20, minX)),
    maxX: Math.min(110, Math.max(20, maxX)),
    minY: Math.min(GROUND_Y, minY),
    maxY: Math.max(-24, Math.min(48, maxY)),
  };
}

export interface GlobalFit {
  scale: number;
  groundScreenY: number;
  centerX: number;
  worldCenterX: number;
  minY: number;
  maxY: number;
}

export function computeGlobalFit(bounds: CameraBounds, cssW: number, cssH: number): GlobalFit {
  const w = Math.max(1, cssW);
  const h = Math.max(1, cssH);
  const safeTop = hudTopInset(w, h);
  const bottomReserve = clamp(h * 0.085, 26, 96);
  const groundScreenY = Math.max(safeTop + 80, h - bottomReserve);
  const usableH = Math.max(80, groundScreenY - safeTop);
  const worldW = Math.max(1, bounds.maxX - bounds.minX + SIDE_MARGIN_WORLD * 2);
  const worldH = Math.max(1, bounds.maxY - bounds.minY + TOP_PAD_WORLD);
  const scale = Math.max(0.01, Math.min(w / worldW, usableH / worldH));
  return {
    scale,
    groundScreenY,
    centerX: w / 2,
    worldCenterX: (bounds.minX + bounds.maxX) / 2,
    minY: bounds.minY,
    maxY: bounds.maxY,
  };
}

/// Builds the world->screen transform for the current snapshot camera mode.
/// Global frames fit the arena bounds. Aim/blast/follow/storm keep the same
/// arena-derived ground baseline and base scale times cam.zoom: horizontal pan
/// follows cam.x and world objects above the ground zoom, while the ground line
/// stays anchored at computeGlobalFit(bounds).groundScreenY so the background
/// and ground art never jump vertically during flight or zoom changes.
export function makeSceneTransform(
  cssW: number,
  cssH: number,
  cam: CameraState,
  bounds: CameraBounds,
): ViewTransform {
  const fit = computeGlobalFit(bounds, cssW, cssH);
  const zoom = clampCameraZoom(cam.zoom);
  const scale = fit.scale * zoom;
  const globalMode = !cam.mode || cam.mode === "global";
  // Anchor the world ground line (GROUND_Y) to the global fit baseline in every
  // mode so the ground art never drifts when bounds extents or zoom change.
  const anchoredOy = fit.groundScreenY + GROUND_Y * scale;
  let ox: number;
  let oy: number;
  if (globalMode) {
    ox = fit.centerX - fit.worldCenterX * scale;
    oy = anchoredOy;
  } else {
    ox = cssW / 2 - cam.x * scale;
    oy = anchoredOy;
  }
  const view: ViewTransform = {
    scale,
    ox,
    oy,
    sx: (wx) => view.ox + wx * view.scale,
    sy: (wy) => view.oy - wy * view.scale,
    wx: (sx) => (sx - view.ox) / view.scale,
    wy: (sy) => (view.oy - sy) / view.scale,
  };
  return view;
}

export function makePreviewTransform(
  cssW: number,
  cssH: number,
  layout: { minX: number; maxX: number; minY: number; maxY: number },
  groundScreenY: number,
): ViewTransform {
  const bannerBottom = previewBannerBottom(Math.max(1, cssW), Math.max(1, cssH));
  const top = bannerBottom + Math.max(18, cssH * 0.035);
  const usableH = Math.max(60, groundScreenY - top);
  const usableW = Math.max(120, cssW * 0.64);
  const workW = Math.max(1, layout.maxX - layout.minX);
  const workH = Math.max(1, layout.maxY - layout.minY);
  const scale = Math.max(0.01, Math.min(usableW / workW, (usableH * 0.76) / workH));
  const worldCenterX = (layout.minX + layout.maxX) / 2;
  const ox = cssW / 2 - worldCenterX * scale;
  const oy = groundScreenY + GROUND_Y * scale;
  const view: ViewTransform = {
    scale,
    ox,
    oy,
    sx: (wx) => view.ox + wx * view.scale,
    sy: (wy) => view.oy - wy * view.scale,
    wx: (sx) => (sx - view.ox) / view.scale,
    wy: (sy) => (view.oy - sy) / view.scale,
  };
  return view;
}

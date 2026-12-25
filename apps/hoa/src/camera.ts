// Fixed original The Neighborhood camera framing for the big screen.
//
// Original camera model (Unity):
//   Perspective FOV 50°, camera Z = position distance.
//   POSITION_GLOBAL = -100 (1x), POSITION_FOLLOWING = -50 (2x),
//   POSITION_TARGETING = -10 (10x).
//   Visible world height H(z) = 2 * |z| * tan(25°).
//   CameraBoundary size (200, 110) offset (0, 10).
//
// THE HOA keeps the original fixed landscape framing (16:9 width 165.798 world
// units). Every viewport fits that full global width so both houses stay on
// screen and wide landscape phones do not zoom out; portrait viewports stay
// width-fit too, with the ground line near the bottom of the frame.

import { clamp, type ViewTransform } from "./render/common";
import { hudTopInset, previewBannerBottom } from "./render/hud-layout";

export const GROUND_Y = -41.8;

export const CAMERA_FOV_DEG = 50;
const TAN_HALF_FOV = Math.tan((CAMERA_FOV_DEG * Math.PI) / 360);

export const POSITION_GLOBAL = -100;
export const POSITION_FOLLOWING = -50;
export const POSITION_TARGETING = -10;

export const SPEED_POS_NORMAL = 4;
export const SPEED_POS_TARGETING = 10;
export const SPEED_ZOOM_NORMAL = 6;
export const SPEED_ZOOM_TARGETING = 10;

export const GLOBAL_VISIBLE_HEIGHT = 2 * Math.abs(POSITION_GLOBAL) * TAN_HALF_FOV;
export const GLOBAL_VISIBLE_WIDTH = (GLOBAL_VISIBLE_HEIGHT * 16) / 9;

export const CAMERA_BOUNDARY_HALF_W = 100;
export const CAMERA_BOUNDARY_HALF_H = 55;
export const CAMERA_BOUNDARY_CENTER_X = 0;
export const CAMERA_BOUNDARY_CENTER_Y = 10;

export const GLOBAL_FALLBACK_GROUND_FRACTION = 0.94;
export const PORTRAIT_GROUND_FRACTION = 0.85;

export interface CameraBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export const FALLBACK_BOUNDS: CameraBounds = {
  minX: -80,
  maxX: 80,
  minY: GROUND_Y,
  maxY: -18,
};

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
  mode?: string;
}

export interface CameraCenter {
  x: number;
  y: number;
}

export interface GlobalFit {
  scale: number;
  groundScreenY: number;
  centerX: number;
  worldCenterX: number;
  globalCamX: number;
  globalCamY: number;
  minY: number;
  maxY: number;
}

export function clampCameraZoom(zoom: number): number {
  return clamp(Number.isFinite(zoom) ? zoom : 1, 0.35, 12);
}

/// Fixed 16:9-width framing on every viewport: wide landscape screens crop the
/// sky instead of zooming out, and portrait screens keep both houses in view.
/// The ground line stays near the bottom of the frame, clamped by the original
/// camera boundary when the visible height fits inside it.
export function computeGlobalFit(cssW: number, cssH: number): GlobalFit {
  const w = Math.max(1, cssW);
  const h = Math.max(1, cssH);
  const scale = w / GLOBAL_VISIBLE_WIDTH;
  const visibleW = w / scale;
  const visibleH = h / scale;
  const halfW = visibleW / 2;
  const halfH = visibleH / 2;
  const xLo = CAMERA_BOUNDARY_CENTER_X - CAMERA_BOUNDARY_HALF_W + halfW;
  const xHi = CAMERA_BOUNDARY_CENTER_X + CAMERA_BOUNDARY_HALF_W - halfW;
  const yLo = CAMERA_BOUNDARY_CENTER_Y - CAMERA_BOUNDARY_HALF_H + halfH;
  const yHi = CAMERA_BOUNDARY_CENTER_Y + CAMERA_BOUNDARY_HALF_H - halfH;
  const globalCamX = xLo <= xHi ? clamp(0, xLo, xHi) : 0;
  const groundFrac = h > w ? PORTRAIT_GROUND_FRACTION : GLOBAL_FALLBACK_GROUND_FRACTION;
  const targetGroundY = h * groundFrac;
  const targetCamY = GROUND_Y + (targetGroundY - h / 2) / scale;
  let globalCamY: number;
  let groundScreenY: number;
  if (yLo <= yHi) {
    globalCamY = clamp(targetCamY, yLo, yHi);
    groundScreenY = h / 2 + (globalCamY - GROUND_Y) * scale;
  } else {
    groundScreenY = targetGroundY;
    globalCamY = targetCamY;
  }
  return {
    scale,
    groundScreenY,
    centerX: w / 2,
    worldCenterX: 0,
    globalCamX,
    globalCamY,
    minY: globalCamY - visibleH / 2,
    maxY: globalCamY + visibleH / 2,
  };
}

/// Clamp a camera center to the original CameraBoundary (200x110 at (0,10))
/// after accounting for the visible world half-extents at the current zoom.
/// On viewports larger than the boundary on an axis the original clamp has no
/// valid range; leave that axis unclamped so follow/target/portrait framing
/// still tracks its subject.
export function clampCameraCenter(
  x: number,
  y: number,
  zoom: number,
  cssW: number,
  cssH: number,
): CameraCenter {
  const w = Math.max(1, cssW);
  const h = Math.max(1, cssH);
  const fit = computeGlobalFit(w, h);
  const scale = fit.scale * clampCameraZoom(zoom);
  const halfW = w / (2 * scale);
  const halfH = h / (2 * scale);
  const xLo = CAMERA_BOUNDARY_CENTER_X - CAMERA_BOUNDARY_HALF_W + halfW;
  const xHi = CAMERA_BOUNDARY_CENTER_X + CAMERA_BOUNDARY_HALF_W - halfW;
  const yLo = CAMERA_BOUNDARY_CENTER_Y - CAMERA_BOUNDARY_HALF_H + halfH;
  const yHi = CAMERA_BOUNDARY_CENTER_Y + CAMERA_BOUNDARY_HALF_H - halfH;
  return {
    x: xLo <= xHi ? clamp(x, xLo, xHi) : x,
    y: yLo <= yHi ? clamp(y, yLo, yHi) : y,
  };
}

/// Frame a camera target for the current mode and viewport so structures and
/// ground stay readable during flight follow (landscape + portrait) and active
/// characters stay centered cleanly on portrait viewports.
export function frameCameraTarget(
  x: number,
  y: number,
  zoom: number,
  mode: string,
  cssW: number,
  cssH: number,
): CameraCenter {
  const w = Math.max(1, cssW);
  const h = Math.max(1, cssH);
  const fit = computeGlobalFit(w, h);
  const z = clampCameraZoom(zoom);
  const scale = fit.scale * z;
  const portrait = h > w;
  const targeting = mode === "target";
  const followMode = mode === "follow" || mode === "blast";

  if (!targeting && !followMode) {
    return clampCameraCenter(0, fit.globalCamY, z, w, h);
  }

  if (targeting) {
    if (portrait) {
      const minGroundY = h * 0.64;
      const maxGroundY = fit.groundScreenY;
      const camYMin = GROUND_Y + (minGroundY - h / 2) / scale;
      const camYMax = GROUND_Y + (maxGroundY - h / 2) / scale;
      const rawCamY = y + (h * 0.52 - h / 2) / scale;
      return clampCameraCenter(x, clamp(rawCamY, camYMin, camYMax), z, w, h);
    }
    return clampCameraCenter(x, y, z, w, h);
  }

  // Flight follow / blast framing.
  if (z <= 1.02) {
    return clampCameraCenter(x, fit.globalCamY, z, w, h);
  }

  const topSafeY = Math.max(hudTopInset(w, h) + 32, h * 0.25);
  const minCamYForProjectile = y - (h / 2 - topSafeY) / scale;

  if (portrait) {
    const minGroundY = h * 0.68;
    const maxGroundY = fit.groundScreenY;
    const camYMin = GROUND_Y + (minGroundY - h / 2) / scale;
    const camYMax = GROUND_Y + (maxGroundY - h / 2) / scale;
    const rawCamY = y + (h * 0.52 - h / 2) / scale;
    const framedY = Math.max(clamp(rawCamY, camYMin, camYMax), minCamYForProjectile);
    return clampCameraCenter(x, framedY, z, w, h);
  }

  const groundBaseY = fit.groundScreenY;
  const minGroundY = Math.min(groundBaseY, h * 0.88);
  const maxGroundY = Math.min(h * 0.975, groundBaseY + 18);
  const camYMin = GROUND_Y + (minGroundY - h / 2) / scale;
  const camYMax = GROUND_Y + (maxGroundY - h / 2) / scale;
  const camYForGround = GROUND_Y + (groundBaseY - h / 2) / scale;
  const gentleLift = Math.max(0, y - (GROUND_Y + 14)) * 0.14;
  const baseY = clamp(camYForGround + gentleLift, camYMin, camYMax);
  const framedY = Math.max(baseY, minCamYForProjectile);
  return clampCameraCenter(x, framedY, z, w, h);
}

/// Smoothly step camera position and log-space zoom toward a target mode.
export function stepCameraState(
  cur: CameraState,
  target: { x: number; y: number; zoom: number; mode: string },
  dt: number,
  cssW: number,
  cssH: number,
): CameraState {
  const stepDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
  const targeting = target.mode === "target";
  const desiredZoom = clampCameraZoom(target.zoom);
  const curZoom = clampCameraZoom(cur.zoom);
  const posRate = targeting ? 7.5 : SPEED_POS_NORMAL;
  const zoomRate = targeting ? 6.5 : SPEED_ZOOM_NORMAL;
  const posK = 1 - Math.exp(-posRate * stepDt);
  const zoomK = 1 - Math.exp(-zoomRate * stepDt);
  const nextZoom = clampCameraZoom(
    Math.exp(Math.log(curZoom) + (Math.log(desiredZoom) - Math.log(curZoom)) * zoomK),
  );
  const framed = frameCameraTarget(target.x, target.y, nextZoom, target.mode, cssW, cssH);
  const nextX = cur.x + (framed.x - cur.x) * posK;
  const nextY = cur.y + (framed.y - cur.y) * posK;
  const clamped = clampCameraCenter(nextX, nextY, nextZoom, cssW, cssH);
  return { x: clamped.x, y: clamped.y, zoom: nextZoom, mode: target.mode };
}

/// World -> screen transform about the screen center. No ground anchoring:
/// the world (ground, scenery, houses, bullets) pans and zooms together.
export function makeSceneTransform(
  cssW: number,
  cssH: number,
  cam: CameraState,
  _bounds?: CameraBounds,
): ViewTransform {
  const w = Math.max(1, cssW);
  const h = Math.max(1, cssH);
  const fit = computeGlobalFit(w, h);
  const zoom = clampCameraZoom(cam.zoom);
  const scale = fit.scale * zoom;
  const ox = w / 2 - cam.x * scale;
  const oy = h / 2 + cam.y * scale;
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

/// Horizontally mirror a scene transform about screen center for round side swaps.
export function mirrorSceneTransform(t: ViewTransform, cssW: number): ViewTransform {
  const ox = Math.max(1, cssW) - t.ox;
  const view: ViewTransform = {
    scale: t.scale,
    ox,
    oy: t.oy,
    sx: (wx) => view.ox - wx * view.scale,
    sy: (wy) => view.oy - wy * view.scale,
    wx: (sx) => (view.ox - sx) / view.scale,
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

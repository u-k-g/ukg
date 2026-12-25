// Fifteen distinct projectile drawings for BULLET_KINDS order.

import {
  fillCircle,
  fillEllipse,
  fillPoly,
  fillRoundRect,
  roundRectPath,
  strokeLine,
} from "./common";
import { bloodRemapColor } from "../blood-core";
import { bloodCtx } from "./blood";

type Ctx = CanvasRenderingContext2D;

const BULLET_SIZES: readonly number[] = [
  1.55, 1.15, 1.35, 1.3, 1.35, 1.5, 0.62, 1.25, 0.55, 1.2, 0.62, 1.55, 0.85, 1.0, 2.0,
];

export const BULLET_COLORS: readonly string[] = [
  "#ff86b4",
  "#4bb4cc",
  "#9b7e66",
  "#f4ead2",
  "#e2453c",
  "#35b7ea",
  "#45c4f2",
  "#c9985a",
  "#d9b06a",
  "#a26a3c",
  "#c58846",
  "#4a5560",
  "#c9965a",
  "#cdeeff",
  "#4fae5a",
];

export const BLOOD_BULLET_COLORS: readonly string[] = BULLET_COLORS.map((c) => bloodRemapColor(c));

export function bulletVisualRadius(kindIndex: number, scale: number, pxPerWorld: number): number {
  const size = BULLET_SIZES[kindIndex] ?? 1.2;
  return size * Math.max(0.2, scale) * pxPerWorld;
}

export interface BulletDrawOptions {
  x: number;
  y: number;
  angleDeg: number;
  scale: number;
  boosted: number;
  time: number;
  pxPerWorld: number;
  blood?: boolean;
}

export function drawBullet(ctx: Ctx, kindIndex: number, o: BulletDrawOptions): void {
  const r = bulletVisualRadius(kindIndex, o.scale, o.pxPerWorld);
  if (o.blood) ctx = bloodCtx(ctx);
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate((-o.angleDeg * Math.PI) / 180);
  // Keep upright silhouettes right-side-up when fired leftward (Red team).
  if (kindIndex === 9 || kindIndex === 11 || kindIndex === 14) {
    const normDeg = ((o.angleDeg % 360) + 360) % 360;
    if (normDeg > 90 && normDeg < 270) ctx.scale(1, -1);
  }
  ctx.scale(r, r);
  switch (kindIndex) {
    case 0:
      drawFlamingo(ctx, o.time);
      break;
    case 1:
      drawLeafPod(ctx, o.time);
      break;
    case 2:
      drawBoulder(ctx);
      break;
    case 3:
      drawCitation(ctx);
      break;
    case 4:
      drawSkyrocket(ctx, o.time);
      break;
    case 5:
      drawWaterMain(ctx, o.time);
      break;
    case 6:
      drawWaterDrop(ctx);
      break;
    case 7:
      drawGranolaMain(ctx);
      break;
    case 8:
      drawGranolaMini(ctx);
      break;
    case 9:
      drawSquirrel(ctx, o.time);
      break;
    case 10:
      drawAcorn(ctx);
      break;
    case 11:
      drawDrone(ctx, o.time);
      break;
    case 12:
      drawPackage(ctx);
      break;
    case 13:
      drawHail(ctx);
      break;
    default:
      drawLawnChair(ctx, o.time);
      break;
  }
  ctx.restore();
}

function drawFlamingo(ctx: Ctx, time: number): void {
  const pink = "#ff7fb0";
  const lite = "#ffa6c9";
  const dark = "#d9558c";
  // Legs trailing behind.
  strokeLine(ctx, -0.25, 0.3, -0.66, 0.5, dark, 0.085);
  strokeLine(ctx, -0.66, 0.5, -0.5, 0.7 + Math.sin(time * 12) * 0.05, dark, 0.075);
  strokeLine(ctx, -0.1, 0.36, -0.48, 0.66, dark, 0.075);
  // Body + wing.
  fillEllipse(ctx, -0.12, 0.06, 0.52, 0.34, pink);
  fillEllipse(ctx, -0.18, -0.04, 0.32, 0.16, lite, -0.25);
  fillPoly(
    ctx,
    [
      [-0.58, 0.02],
      [-0.86, -0.12],
      [-0.72, 0.14],
      [-0.9, 0.2],
      [-0.5, 0.22],
    ],
    pink,
  );
  // Neck and head.
  ctx.beginPath();
  ctx.moveTo(0.24, -0.08);
  ctx.quadraticCurveTo(0.34, -0.5, 0.6, -0.52);
  ctx.strokeStyle = pink;
  ctx.lineWidth = 0.2;
  ctx.lineCap = "round";
  ctx.stroke();
  fillEllipse(ctx, 0.62, -0.52, 0.24, 0.2, pink);
  fillPoly(
    ctx,
    [
      [0.78, -0.6],
      [1.06, -0.46],
      [0.78, -0.42],
    ],
    "#3b2a24",
  );
  fillPoly(
    ctx,
    [
      [0.84, -0.52],
      [0.98, -0.48],
      [0.84, -0.46],
    ],
    "#f4f2ea",
  );
  fillCircle(ctx, 0.68, -0.58, 0.05, "#26212a");
  fillCircle(ctx, 0.7, -0.6, 0.018, "#ffffff");
}

function drawLeafPod(ctx: Ctx, time: number): void {
  // Blue exhaust flame.
  const flick = 0.16 + Math.abs(Math.sin(time * 28)) * 0.12;
  fillPoly(
    ctx,
    [
      [-0.62, 0],
      [-0.92 - flick, -0.3],
      [-0.8, 0],
      [-0.92 - flick, 0.3],
    ],
    "#3ba7ff",
  );
  fillPoly(
    ctx,
    [
      [-0.66, 0],
      [-0.84 - flick * 0.6, -0.18],
      [-0.76, 0],
      [-0.84 - flick * 0.6, 0.18],
    ],
    "#9bdcff",
  );
  fillPoly(
    ctx,
    [
      [-0.68, 0],
      [-0.78, -0.08],
      [-0.74, 0],
      [-0.78, 0.08],
    ],
    "#ffffff",
  );
  // Pod body.
  fillRoundRect(ctx, -0.66, -0.32, 0.92, 0.64, 0.24, "#3fa9bd");
  fillRoundRect(ctx, -0.5, -0.26, 0.56, 0.16, 0.08, "#7cd3df");
  fillRoundRect(ctx, 0.16, -0.34, 0.16, 0.68, 0.05, "#ef7f2c");
  // Nozzle.
  fillPoly(
    ctx,
    [
      [0.24, -0.24],
      [0.62, -0.4],
      [0.62, 0.4],
      [0.24, 0.24],
    ],
    "#8a949e",
  );
  fillRoundRect(ctx, 0.56, -0.42, 0.14, 0.84, 0.06, "#5a646e");
  fillRoundRect(ctx, -0.42, -0.42, 0.34, 0.12, 0.06, "#2f7a8a");
}

function drawBoulder(ctx: Ctx): void {
  const pts: Array<[number, number]> = [
    [0.92, 0.05],
    [0.58, -0.62],
    [-0.1, -0.82],
    [-0.72, -0.5],
    [-0.92, 0.14],
    [-0.5, 0.72],
    [0.16, 0.82],
    [0.7, 0.55],
  ];
  fillPoly(ctx, pts, "#8f7b6c");
  fillPoly(
    ctx,
    [
      [0.52, -0.44],
      [-0.06, -0.66],
      [-0.5, -0.36],
      [-0.02, -0.24],
    ],
    "#b3a091",
  );
  fillPoly(
    ctx,
    [
      [-0.02, -0.24],
      [-0.5, -0.36],
      [-0.56, 0.12],
      [-0.14, 0.26],
    ],
    "#7c6858",
  );
  fillPoly(
    ctx,
    [
      [0.56, 0.36],
      [0.16, 0.62],
      [-0.26, 0.5],
      [0.12, 0.22],
    ],
    "#a39081",
  );
  strokeLine(ctx, -0.14, 0.26, 0.18, 0.46, "#5e4d40", 0.06);
  strokeLine(ctx, 0.3, -0.16, 0.56, -0.28, "#5e4d40", 0.055);
  fillEllipse(ctx, -0.25, 0.02, 0.1, 0.07, "#6b8a4a", -0.4);
}

function drawCitation(ctx: Ctx): void {
  // Razor-flat folded notice dart.
  fillPoly(
    ctx,
    [
      [-0.95, -0.3],
      [0.85, 0.0],
      [-0.95, 0.3],
      [-0.55, 0.0],
    ],
    "#fff7e6",
  );
  fillPoly(
    ctx,
    [
      [-0.95, 0.0],
      [-0.55, 0.0],
      [0.85, 0.0],
      [-0.95, 0.3],
    ],
    "#ddd5c2",
  );
  fillPoly(
    ctx,
    [
      [-0.6, -0.15],
      [-0.15, -0.04],
      [-0.6, 0.02],
    ],
    "#ffffff",
  );
  fillRoundRect(ctx, -0.42, -0.1, 0.3, 0.2, 0.04, "#e2453c");
  strokeLine(ctx, -0.36, -0.04, -0.2, -0.04, "#ffffff", 0.045);
  strokeLine(ctx, -0.36, 0.04, -0.2, 0.04, "#ffffff", 0.045);
  fillPoly(
    ctx,
    [
      [-0.7, -0.12],
      [-0.56, -0.07],
      [-0.64, 0.02],
    ],
    "#3fae3a",
  );
}

function drawSkyrocket(ctx: Ctx, time: number): void {
  const flick = 0.2 + Math.abs(Math.sin(time * 30)) * 0.16;
  fillPoly(
    ctx,
    [
      [-0.48, 0],
      [-0.92 - flick, -0.3],
      [-0.74, 0],
      [-0.92 - flick, 0.3],
    ],
    "#ffcc01",
  );
  fillPoly(
    ctx,
    [
      [-0.52, 0],
      [-0.78 - flick * 0.5, -0.16],
      [-0.66, 0],
      [-0.78 - flick * 0.5, 0.16],
    ],
    "#ff7a26",
  );
  // Fins.
  fillPoly(
    ctx,
    [
      [-0.3, -0.28],
      [-0.58, -0.58],
      [-0.56, -0.16],
    ],
    "#b32d26",
  );
  fillPoly(
    ctx,
    [
      [-0.3, 0.28],
      [-0.58, 0.58],
      [-0.56, 0.16],
    ],
    "#b32d26",
  );
  // Body.
  fillRoundRect(ctx, -0.46, -0.3, 0.96, 0.6, 0.26, "#e2453c");
  fillRoundRect(ctx, -0.44, -0.2, 0.88, 0.14, 0.07, "#ff8276");
  fillRoundRect(ctx, -0.14, -0.3, 0.2, 0.6, 0.03, "#fff4ea");
  // Nose cone.
  ctx.beginPath();
  ctx.moveTo(0.46, -0.3);
  ctx.quadraticCurveTo(0.86, -0.2, 1.02, 0);
  ctx.quadraticCurveTo(0.86, 0.2, 0.46, 0.3);
  ctx.closePath();
  ctx.fillStyle = "#fff4ea";
  ctx.fill();
  fillCircle(ctx, 0.08, 0.02, 0.11, "#9fe0f0");
  fillCircle(ctx, 0.08, 0.02, 0.055, "#3f7f99");
}

function drawWaterMain(ctx: Ctx, time: number): void {
  const wob = Math.sin(time * 10) * 0.03;
  fillCircle(ctx, 0, 0, 0.96, "#1f95c7");
  fillCircle(ctx, -0.05, -0.05, 0.86, "#35b7ea");
  fillEllipse(ctx, -0.3, -0.38, 0.34 + wob, 0.2, "#8fe6ff", -0.5);
  fillCircle(ctx, -0.42, -0.46, 0.09, "#ffffff");
  fillEllipse(ctx, 0.35, 0.4, 0.28, 0.14, "#1f95c7", -0.5);
  fillCircle(ctx, 0.38, -0.26, 0.09, "#bff2ff");
  fillCircle(ctx, -0.1, 0.44, 0.06, "#bff2ff");
}

function drawWaterDrop(ctx: Ctx): void {
  ctx.beginPath();
  ctx.moveTo(1.05, 0);
  ctx.bezierCurveTo(0.2, -0.86, -0.78, -0.6, -0.66, 0.05);
  ctx.bezierCurveTo(-0.56, 0.66, 0.24, 0.8, 1.05, 0);
  ctx.closePath();
  ctx.fillStyle = "#45c4f2";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0.92, 0);
  ctx.bezierCurveTo(0.2, -0.6, -0.5, -0.42, -0.5, -0.02);
  ctx.bezierCurveTo(-0.3, -0.32, 0.3, -0.42, 0.92, 0);
  ctx.closePath();
  ctx.fillStyle = "#a6ecff";
  ctx.fill();
  fillCircle(ctx, -0.18, 0.14, 0.08, "#e8fbff");
}

function drawGranolaMain(ctx: Ctx): void {
  fillCircle(ctx, 0, 0, 0.86, "#a97742");
  fillCircle(ctx, -0.06, -0.06, 0.78, "#c9985a");
  // Bumpy oat clumps.
  const bumps: Array<[number, number, number]> = [
    [-0.5, -0.34, 0.2],
    [0.1, -0.56, 0.22],
    [0.56, -0.2, 0.2],
    [0.5, 0.36, 0.22],
    [-0.1, 0.56, 0.2],
    [-0.56, 0.24, 0.21],
    [0.02, -0.06, 0.24],
    [-0.28, 0.12, 0.16],
  ];
  for (const [x, y, r] of bumps) {
    fillCircle(ctx, x, y, r, "#d9b06a");
    fillEllipse(ctx, x - r * 0.2, y - r * 0.2, r * 0.5, r * 0.3, "#f1d494", -0.4);
  }
  strokeLine(ctx, -0.34, 0.34, 0.1, 0.08, "#8a5a2b", 0.07);
  strokeLine(ctx, -0.08, -0.32, 0.34, -0.1, "#8a5a2b", 0.06);
  fillCircle(ctx, 0.28, 0.16, 0.08, "#8a5a2b");
}

function drawGranolaMini(ctx: Ctx): void {
  fillCircle(ctx, 0, 0, 0.84, "#b9854e");
  fillCircle(ctx, -0.04, -0.05, 0.7, "#d9b06a");
  fillEllipse(ctx, -0.24, -0.26, 0.3, 0.17, "#f1d494", -0.5);
  fillCircle(ctx, 0.26, 0.2, 0.16, "#c9985a");
  fillCircle(ctx, -0.3, 0.28, 0.12, "#f1d494");
}

function drawSquirrel(ctx: Ctx, time: number): void {
  const fur = "#a26a3c";
  const lite = "#d9a36b";
  // Big bushy tail curling behind.
  ctx.beginPath();
  ctx.moveTo(-0.35, 0.2);
  ctx.bezierCurveTo(-1.15, 0.6, -1.22, -0.6, -0.55, -0.78);
  ctx.bezierCurveTo(-0.5, -0.4, -0.78, -0.15, -0.38, -0.06);
  ctx.closePath();
  ctx.fillStyle = fur;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.45, 0.12);
  ctx.bezierCurveTo(-0.96, 0.36, -1.0, -0.42, -0.62, -0.6);
  ctx.bezierCurveTo(-0.8, -0.2, -0.58, -0.02, -0.45, -0.02);
  ctx.closePath();
  ctx.fillStyle = lite;
  ctx.fill();
  // Body.
  fillEllipse(ctx, -0.02, 0.16, 0.52, 0.4, fur);
  fillEllipse(ctx, 0.08, 0.28, 0.3, 0.22, lite);
  // Feet trailing.
  fillEllipse(ctx, -0.35, 0.48, 0.2, 0.11, fur, 0.5);
  fillEllipse(ctx, 0.14, 0.5, 0.17, 0.1, lite, -0.2);
  // Head.
  fillCircle(ctx, 0.42, -0.2, 0.36, fur);
  fillEllipse(ctx, 0.56, -0.08, 0.2, 0.16, lite);
  // Ears.
  fillPoly(
    ctx,
    [
      [0.24, -0.46],
      [0.2, -0.78],
      [0.46, -0.54],
    ],
    fur,
  );
  fillPoly(
    ctx,
    [
      [0.58, -0.5],
      [0.78, -0.7],
      [0.74, -0.38],
    ],
    fur,
  );
  fillPoly(
    ctx,
    [
      [0.29, -0.5],
      [0.27, -0.68],
      [0.4, -0.54],
    ],
    "#e8b98c",
  );
  // Eye, nose, tooth, paw.
  fillCircle(ctx, 0.56, -0.28, 0.075, "#26212a");
  fillCircle(ctx, 0.58, -0.3, 0.026, "#ffffff");
  fillCircle(ctx, 0.82, -0.13, 0.065, "#3b2a24");
  fillRoundRect(ctx, 0.72, -0.02, 0.08, 0.11, 0.02, "#ffffff");
  fillEllipse(ctx, 0.3 + Math.sin(time * 16) * 0.03, 0.1, 0.14, 0.1, fur, -0.4);
  strokeLine(ctx, -0.35, -0.22, -0.36, 0.18, "#a26a3c", 0.2);
}

function drawAcorn(ctx: Ctx): void {
  // Nut body.
  ctx.beginPath();
  ctx.moveTo(-0.6, -0.02);
  ctx.quadraticCurveTo(-0.52, 0.75, 0.08, 0.84);
  ctx.quadraticCurveTo(0.72, 0.72, 0.82, -0.02);
  ctx.closePath();
  ctx.fillStyle = "#c58846";
  ctx.fill();
  fillEllipse(ctx, 0.16, 0.36, 0.34, 0.3, "#d9a25f", 0.2);
  // Cap.
  ctx.beginPath();
  ctx.moveTo(-0.74, 0.02);
  ctx.quadraticCurveTo(-0.64, -0.58, 0.1, -0.62);
  ctx.quadraticCurveTo(0.84, -0.58, 0.94, 0.02);
  ctx.quadraticCurveTo(0.5, 0.24, 0.1, 0.22);
  ctx.quadraticCurveTo(-0.42, 0.2, -0.74, 0.02);
  ctx.closePath();
  ctx.fillStyle = "#7a4b2a";
  ctx.fill();
  for (let i = 0; i < 5; i++) {
    strokeLine(ctx, -0.5 + i * 0.26, -0.08, -0.42 + i * 0.26, -0.44, "#5e3820", 0.06);
  }
  // Stem + fuse spark.
  strokeLine(ctx, 0.1, -0.6, 0.24, -0.86, "#5e3820", 0.09);
  fillCircle(ctx, 0.28, -0.9, 0.1, "#ffcc01");
  fillCircle(ctx, 0.28, -0.9, 0.05, "#fff3a8");
}

function drawDrone(ctx: Ctx, time: number): void {
  const frame = "#3f4752";
  // Rotor blur discs.
  const corners: Array<[number, number]> = [
    [-0.62, -0.6],
    [-0.62, 0.6],
    [0.62, -0.6],
    [0.62, 0.6],
  ];
  for (const [cx, cy] of corners) {
    fillEllipse(ctx, cx, cy, 0.46, 0.16, "rgba(180,205,220,0.42)", Math.sin(time * 36 + cx) * 0.12);
    fillEllipse(ctx, cx, cy, 0.3, 0.1, "rgba(235,248,255,0.5)");
    strokeLine(ctx, 0, 0, cx, cy, frame, 0.14);
    fillCircle(ctx, cx, cy, 0.09, frame);
  }
  // Body.
  fillRoundRect(ctx, -0.5, -0.34, 1.0, 0.68, 0.2, frame);
  fillRoundRect(ctx, -0.24, -0.44, 0.52, 0.24, 0.1, "#56616e");
  fillRoundRect(ctx, -0.34, -0.2, 0.3, 0.14, 0.06, "#8a98a6");
  fillCircle(ctx, 0.3, 0.02, 0.07, "#4be359");
  // Camera gimbal.
  fillCircle(ctx, 0.05, 0.26, 0.2, "#2c333c");
  fillCircle(ctx, 0.05, 0.26, 0.12, "#9fe0f0");
  fillCircle(ctx, 0.08, 0.29, 0.05, "#26323a");
  // Landing skids.
  strokeLine(ctx, -0.3, 0.34, -0.36, 0.6, frame, 0.07);
  strokeLine(ctx, 0.36, 0.34, 0.42, 0.6, frame, 0.07);
  strokeLine(ctx, -0.56, 0.6, -0.16, 0.6, frame, 0.07);
  strokeLine(ctx, 0.2, 0.6, 0.62, 0.6, frame, 0.07);
}

function drawPackage(ctx: Ctx): void {
  fillRoundRect(ctx, -0.72, -0.64, 1.44, 1.28, 0.1, "#b9834a");
  fillRoundRect(ctx, -0.72, -0.64, 1.44, 0.42, 0.1, "#d9a56a");
  fillPoly(
    ctx,
    [
      [-0.72, -0.22],
      [0.72, -0.22],
      [0.66, -0.1],
      [-0.66, -0.1],
    ],
    "#8f6436",
  );
  // Packing tape cross.
  fillRoundRect(ctx, -0.12, -0.64, 0.24, 1.28, 0.02, "#f2e2bc");
  fillRoundRect(ctx, -0.72, -0.08, 1.44, 0.2, 0.02, "#f2e2bc");
  // Label.
  fillRoundRect(ctx, 0.22, 0.16, 0.4, 0.32, 0.04, "#fff7e6");
  strokeLine(ctx, 0.28, 0.26, 0.54, 0.26, "#4a4f57", 0.05);
  strokeLine(ctx, 0.28, 0.38, 0.48, 0.38, "#4a4f57", 0.05);
  // Corner tape shine.
  fillPoly(
    ctx,
    [
      [-0.72, -0.64],
      [-0.42, -0.64],
      [-0.72, -0.34],
    ],
    "#e8c088",
  );
}

function drawHail(ctx: Ctx): void {
  fillPoly(
    ctx,
    [
      [0.82, 0.18],
      [0.34, -0.76],
      [-0.46, -0.86],
      [-0.9, -0.1],
      [-0.56, 0.72],
      [0.26, 0.86],
    ],
    "#cdeeff",
  );
  fillPoly(
    ctx,
    [
      [0.36, -0.52],
      [-0.2, -0.62],
      [-0.58, -0.12],
      [-0.2, 0.06],
      [0.3, -0.08],
    ],
    "#f0fbff",
  );
  fillPoly(
    ctx,
    [
      [-0.56, 0.72],
      [0.26, 0.86],
      [0.5, 0.42],
      [-0.16, 0.34],
    ],
    "#8fd0f0",
  );
  fillPoly(
    ctx,
    [
      [0.58, 0.1],
      [0.82, 0.18],
      [0.54, 0.38],
    ],
    "#a5dcf5",
  );
}

function drawLawnChair(ctx: Ctx, time: number): void {
  const metal = "#c9d2d9";
  // Folding chair frame.
  strokeLine(ctx, -0.72, 0.46, 0.56, 0.46, metal, 0.1);
  strokeLine(ctx, -0.72, 0.46, -0.34, -0.44, metal, 0.09);
  strokeLine(ctx, 0.56, 0.46, 0.26, -0.42, metal, 0.09);
  strokeLine(ctx, -0.34, -0.44, -0.44, -0.72, metal, 0.08);
  strokeLine(ctx, 0.26, -0.42, 0.44, -0.65, metal, 0.08);
  // Striped fabric seat/back.
  fillPoly(
    ctx,
    [
      [-0.64, 0.36],
      [0.5, 0.36],
      [0.24, -0.38],
      [-0.3, -0.4],
    ],
    "#4fae5a",
  );
  for (let i = 0; i < 4; i++) {
    fillPoly(
      ctx,
      [
        [-0.5 + i * 0.26, 0.36],
        [-0.37 + i * 0.26, 0.36],
        [-0.14 + i * 0.26, -0.38],
        [-0.27 + i * 0.26, -0.38],
      ],
      "#f4f2ea",
    );
  }
  // Neighbor silhouette riding along.
  const wave = Math.sin(time * 12) * 0.08;
  // Arms up waving.
  strokeLine(ctx, -0.06, -0.1, -0.34, -0.58 + wave, "#e8b58c", 0.13);
  strokeLine(ctx, 0.2, -0.12, 0.5, -0.56 - wave, "#e8b58c", 0.13);
  // Torso shirt.
  fillRoundRect(ctx, -0.16, -0.26, 0.44, 0.46, 0.14, "#ef7f2c");
  // Head.
  fillCircle(ctx, 0.06, -0.44, 0.24, "#e8b58c");
  ctx.beginPath();
  ctx.arc(0.06, -0.48, 0.25, Math.PI, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = "#5a3a24";
  ctx.fill();
  fillCircle(ctx, -0.02, -0.42, 0.045, "#26212a");
  fillCircle(ctx, 0.14, -0.42, 0.045, "#26212a");
  ctx.beginPath();
  ctx.arc(0.06, -0.36, 0.1, 0.15, Math.PI - 0.15);
  ctx.strokeStyle = "#7a2f30";
  ctx.lineWidth = 0.04;
  ctx.stroke();
  // Little wheels.
  fillCircle(ctx, -0.5, 0.62, 0.16, "#2f3640");
  fillCircle(ctx, -0.5, 0.62, 0.07, "#c9d2d9");
  fillCircle(ctx, 0.36, 0.62, 0.16, "#2f3640");
  fillCircle(ctx, 0.36, 0.62, 0.07, "#c9d2d9");
  // Rocket puff under seat.
  fillPoly(
    ctx,
    [
      [-0.2, 0.52],
      [0.02 + Math.sin(time * 26) * 0.08, 0.86],
      [0.24, 0.52],
      [0.02, 0.68],
    ],
    "#ffcc01",
  );
  void roundRectPath;
}

// Original neighbor character art, head portraits and launcher props.
// All art is drawn fresh from flat primitives for THE HOA.

import {
  clamp,
  fillCircle,
  fillEllipse,
  fillPoly,
  fillRoundRect,
  rgba,
  strokeLine,
} from "./common";
import { bloodActiveIris, bloodCtx, setBloodActiveIris } from "./blood";
import { BLOOD_COLORS, bloodTeamColor } from "../blood-core";

type Ctx = CanvasRenderingContext2D;

const PIE = Math.PI;

interface FaceCfg {
  dark: string;
  brow: string;
  lip: string;
  skin: string;
  ex: number;
  ey: number;
  rx: number;
  ry: number;
  mouthY: number;
  browY: number;
  browThick: number;
  bushyBrows?: boolean;
  lash?: boolean;
  noEyes?: boolean;
}

const CFG: FaceCfg[] = [
  {
    dark: "#402828",
    brow: "#6b3c22",
    lip: "#a83a3a",
    skin: "#f9c9a3",
    ex: 0.115,
    ey: -0.025,
    rx: 0.086,
    ry: 0.102,
    mouthY: 0.15,
    browY: -0.145,
    browThick: 0.03,
    lash: true,
  },
  {
    dark: "#2d2b2a",
    brow: "#5c3b22",
    lip: "#8a3a2e",
    skin: "#e8b58c",
    ex: 0.118,
    ey: -0.03,
    rx: 0.084,
    ry: 0.1,
    mouthY: 0.155,
    browY: -0.15,
    browThick: 0.04,
  },
  {
    dark: "#2c2521",
    brow: "#6b452c",
    lip: "#7d3b2b",
    skin: "#f2c29d",
    ex: 0.12,
    ey: -0.035,
    rx: 0.082,
    ry: 0.098,
    mouthY: 0.155,
    browY: -0.155,
    browThick: 0.055,
    bushyBrows: true,
  },
  {
    dark: "#272b30",
    brow: "#3a3530",
    lip: "#8f4032",
    skin: "#dba77c",
    ex: 0.11,
    ey: -0.025,
    rx: 0.08,
    ry: 0.096,
    mouthY: 0.155,
    browY: -0.145,
    browThick: 0.032,
  },
  {
    dark: "#26232b",
    brow: "#5a3a24",
    lip: "#8c3346",
    skin: "#f4c9a6",
    ex: 0.115,
    ey: -0.03,
    rx: 0.085,
    ry: 0.1,
    mouthY: 0.16,
    browY: -0.155,
    browThick: 0.038,
    noEyes: true,
  },
  {
    dark: "#30343a",
    brow: "#b9bec4",
    lip: "#8a4438",
    skin: "#f0c7a6",
    ex: 0.112,
    ey: -0.03,
    rx: 0.082,
    ry: 0.098,
    mouthY: 0.175,
    browY: -0.15,
    browThick: 0.042,
    bushyBrows: true,
  },
  {
    dark: "#2a1d19",
    brow: "#3d271b",
    lip: "#7a2f30",
    skin: "#9a623f",
    ex: 0.115,
    ey: -0.025,
    rx: 0.086,
    ry: 0.102,
    mouthY: 0.155,
    browY: -0.15,
    browThick: 0.034,
    lash: true,
  },
  {
    dark: "#2c2621",
    brow: "#d7dbe0",
    lip: "#864234",
    skin: "#e7b894",
    ex: 0.11,
    ey: -0.025,
    rx: 0.08,
    ry: 0.096,
    mouthY: 0.165,
    browY: -0.15,
    browThick: 0.065,
    bushyBrows: true,
  },
  {
    dark: "#262a33",
    brow: "#5a3a8a",
    lip: "#7a3a35",
    skin: "#f2c8a4",
    ex: 0.105,
    ey: -0.025,
    rx: 0.078,
    ry: 0.094,
    mouthY: 0.155,
    browY: -0.145,
    browThick: 0.03,
  },
];

export function isBlinking(time: number, seed: number): boolean {
  const phase = (time + seed * 0.733) % 3.7;
  return phase < 0.12;
}

type EyeMode = "open" | "wide" | "half" | "squint" | "closed" | "happy" | "dead";

function eyeModeFor(state: number, blink: boolean): EyeMode {
  if (state === 4) return "dead";
  if (state === 5) return "happy";
  if (state === 2) return "wide";
  if (state === 6 || state === 9) return "wide";
  if (state === 3) return "half";
  if (state === 7) return "squint";
  if (blink) return "closed";
  return "open";
}

function drawEyePair(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  blink: boolean,
  lookX: number,
  lookY: number,
): void {
  if (cfg.noEyes) return;
  const mode = eyeModeFor(state, blink);
  const eyes = [-1, 1];
  for (const s of eyes) {
    const cx = s * cfg.ex;
    const cy = cfg.ey;
    if (mode === "dead") {
      strokeLine(ctx, cx - 0.07, cy - 0.065, cx + 0.07, cy + 0.065, cfg.dark, 0.036);
      strokeLine(ctx, cx + 0.07, cy - 0.065, cx - 0.07, cy + 0.065, cfg.dark, 0.036);
      continue;
    }
    if (mode === "happy") {
      ctx.beginPath();
      ctx.moveTo(cx - 0.075, cy + 0.02);
      ctx.quadraticCurveTo(cx, cy - 0.075, cx + 0.075, cy + 0.02);
      ctx.strokeStyle = cfg.dark;
      ctx.lineWidth = 0.036;
      ctx.lineCap = "round";
      ctx.stroke();
      continue;
    }
    if (mode === "closed") {
      ctx.beginPath();
      ctx.moveTo(cx - 0.07, cy + 0.01);
      ctx.quadraticCurveTo(cx, cy + 0.04, cx + 0.07, cy + 0.01);
      ctx.strokeStyle = cfg.dark;
      ctx.lineWidth = 0.032;
      ctx.lineCap = "round";
      ctx.stroke();
      continue;
    }
    const wide = mode === "wide";
    const squint = mode === "squint";
    const rx = wide ? cfg.rx * 1.1 : squint ? cfg.rx : cfg.rx;
    const ry = wide ? cfg.ry * 1.12 : squint ? cfg.ry * 0.62 : cfg.ry;
    fillEllipse(ctx, cx, cy, rx, ry, "#ffffff");
    const pr = wide ? 0.036 : squint ? 0.045 : 0.048;
    const px = cx + clamp(lookX, -1, 1) * rx * 0.42;
    const py = cy + clamp(lookY, -1, 1) * ry * 0.38;
    if (bloodActiveIris()) {
      // Blood Mode active neighbor: subtle glowing crimson iris.
      fillCircle(ctx, px, py, pr * 2.1, "rgba(255,42,63,0.3)");
      fillCircle(ctx, px, py, pr, "#ff2a3f");
      fillCircle(ctx, px, py, pr * 0.45, "#ffb3ba");
    } else {
      fillCircle(ctx, px, py, pr, cfg.dark);
      fillCircle(ctx, px - pr * 0.32, py - pr * 0.35, pr * 0.34, "rgba(255,255,255,0.9)");
    }
    if (mode === "half") {
      ctx.save();
      ctx.beginPath();
      ctx.rect(cx - rx - 0.02, cy - ry - 0.02, rx * 2 + 0.04, ry + 0.01);
      ctx.clip();
      ctx.fillStyle = cfg.skin;
      ctx.fillRect(cx - rx - 0.02, cy - ry - 0.02, rx * 2 + 0.04, ry + 0.02);
      ctx.restore();
      ctx.beginPath();
      ctx.moveTo(cx - rx, cy - 0.005);
      ctx.lineTo(cx + rx, cy - 0.02);
      ctx.strokeStyle = cfg.dark;
      ctx.lineWidth = 0.034;
      ctx.lineCap = "round";
      ctx.stroke();
    }
    if (cfg.lash) {
      strokeLine(
        ctx,
        cx + s * (rx - 0.005),
        cy - ry * 0.55,
        cx + s * (rx + 0.04),
        cy - ry * 0.95,
        cfg.dark,
        0.022,
      );
    }
  }
}

function drawBrows(ctx: Ctx, cfg: FaceCfg, state: number): void {
  const thick = cfg.browThick;
  for (const s of [-1, 1] as const) {
    let outerY = cfg.browY;
    let innerY = cfg.browY + 0.015;
    if (state === 7) {
      outerY = cfg.browY - 0.02;
      innerY = cfg.browY + 0.07;
    } else if (state === 6 || state === 9) {
      outerY = cfg.browY + 0.045;
      innerY = cfg.browY - 0.02;
    } else if (state === 3) {
      if (s === 1) {
        outerY = cfg.browY - 0.03;
        innerY = cfg.browY - 0.01;
      }
    } else if (state === 2) {
      outerY = cfg.browY - 0.03;
      innerY = cfg.browY - 0.02;
    } else if (state === 1) {
      outerY = cfg.browY - 0.012;
      innerY = cfg.browY + 0.015;
    }
    // Local brow runs from outer (s*0.19) to inner (s*0.05).
    const x1 = s * (cfg.ex + 0.075);
    const x2 = s * (cfg.ex - 0.06);
    const y1 = outerY;
    const y2 = innerY;
    if (cfg.bushyBrows) {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const ang = Math.atan2(y2 - y1, x2 - x1);
      fillEllipse(ctx, mx, my, 0.095, thick * 0.62, cfg.brow, ang);
      fillEllipse(ctx, mx - s * 0.05, my - 0.012, 0.05, thick * 0.5, cfg.brow, ang - 0.15);
    } else {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo((x1 + x2) / 2, (y1 + y2) / 2 - 0.02, x2, y2);
      ctx.strokeStyle = cfg.brow;
      ctx.lineWidth = thick;
      ctx.lineCap = "round";
      ctx.stroke();
    }
  }
}

function drawMouth(ctx: Ctx, cfg: FaceCfg, state: number): void {
  const my = cfg.mouthY;
  const lip = cfg.lip;
  const dark = cfg.dark;
  if (state === 2 || state === 9) {
    const big = state === 9 ? 1.18 : 1;
    fillEllipse(ctx, 0, my + 0.018, 0.065 * big, 0.085 * big, dark);
    fillEllipse(ctx, 0, my + 0.06 * big, 0.036 * big, 0.03 * big, "#e0685a");
    return;
  }
  if (state === 5 || state === 8) {
    ctx.beginPath();
    ctx.moveTo(-0.115, my - 0.015);
    ctx.quadraticCurveTo(0, my + 0.15, 0.115, my - 0.015);
    ctx.closePath();
    ctx.fillStyle = dark;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(-0.095, my - 0.02, 0.19, 0.05);
    ctx.restore();
    return;
  }
  if (state === 7) {
    fillRoundRect(ctx, -0.095, my - 0.02, 0.19, 0.075, 0.022, "#ffffff");
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.025;
    ctx.beginPath();
    ctx.rect(-0.095, my - 0.02, 0.19, 0.075);
    ctx.stroke();
    strokeLine(ctx, -0.035, my - 0.02, -0.035, my + 0.055, dark, 0.016);
    strokeLine(ctx, 0.035, my - 0.02, 0.035, my + 0.055, dark, 0.016);
    strokeLine(ctx, -0.095, my + 0.018, 0.095, my + 0.018, dark, 0.016);
    return;
  }
  if (state === 6) {
    ctx.beginPath();
    ctx.moveTo(-0.1, my + 0.01);
    ctx.quadraticCurveTo(-0.075, my - 0.045, -0.05, my + 0.01);
    ctx.quadraticCurveTo(-0.025, my + 0.05, 0, my + 0.005);
    ctx.quadraticCurveTo(0.025, my - 0.04, 0.05, my + 0.01);
    ctx.quadraticCurveTo(0.075, my + 0.05, 0.1, my + 0.005);
    ctx.strokeStyle = lip;
    ctx.lineWidth = 0.03;
    ctx.lineCap = "round";
    ctx.stroke();
    return;
  }
  if (state === 3) {
    ctx.beginPath();
    ctx.moveTo(-0.085, my);
    ctx.quadraticCurveTo(0.015, my + 0.075, 0.115, my - 0.025);
    ctx.strokeStyle = lip;
    ctx.lineWidth = 0.034;
    ctx.lineCap = "round";
    ctx.stroke();
    return;
  }
  if (state === 4) {
    strokeLine(ctx, -0.07, my + 0.01, 0.07, my + 0.01, lip, 0.034);
    return;
  }
  if (state === 1) {
    ctx.beginPath();
    ctx.moveTo(-0.085, my + 0.015);
    ctx.quadraticCurveTo(0.01, my + 0.05, 0.085, my - 0.015);
    ctx.strokeStyle = lip;
    ctx.lineWidth = 0.034;
    ctx.lineCap = "round";
    ctx.stroke();
    return;
  }
  // idle smile
  ctx.beginPath();
  ctx.arc(0, my - 0.07, 0.105, 0.22 * PIE, 0.78 * PIE);
  ctx.strokeStyle = lip;
  ctx.lineWidth = 0.036;
  ctx.lineCap = "round";
  ctx.stroke();
}

function faceBase(ctx: Ctx, idx: number, rx = 0.295, ry = 0.315): void {
  const cfg = CFG[idx]!;
  fillEllipse(ctx, 0, 0.02, rx, ry, cfg.skin);
}

function drawHeadArt(
  ctx: Ctx,
  idx: number,
  state: number,
  time: number,
  lookX: number,
  lookY: number,
  blink: boolean,
): void {
  const cfg = CFG[idx]!;
  switch (idx) {
    case 0:
      drawBettyHead(ctx, cfg, state, time, lookX, lookY, blink);
      break;
    case 1:
      drawRonHead(ctx, cfg, state, lookX, lookY, blink);
      break;
    case 2:
      drawHankHead(ctx, cfg, state, lookX, lookY, blink);
      break;
    case 3:
      drawPeteHead(ctx, cfg, state, lookX, lookY, blink);
      break;
    case 4:
      drawChadHead(ctx, cfg, state, lookX, lookY, blink);
      break;
    case 5:
      drawMortHead(ctx, cfg, state, lookX, lookY, blink);
      break;
    case 6:
      drawNoraHead(ctx, cfg, state, lookX, lookY, blink);
      break;
    case 7:
      drawGusHead(ctx, cfg, state, lookX, lookY, blink);
      break;
    default:
      drawTwinHeadPair(ctx, cfg, state, time, lookX, lookY, blink);
      break;
  }
}

function drawBettyHead(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  time: number,
  lookX: number,
  lookY: number,
  blink: boolean,
): void {
  const hair = "#7c4a2d";
  const hairLite = "#935c3a";
  // Bob hair silhouette.
  fillEllipse(ctx, 0, -0.02, 0.405, 0.395, hair);
  fillRoundRect(ctx, -0.435, -0.02, 0.19, 0.34, 0.09, hair);
  fillRoundRect(ctx, 0.245, -0.02, 0.19, 0.34, 0.09, hair);
  fillEllipse(ctx, -0.36, 0.26, 0.1, 0.08, hairLite);
  fillEllipse(ctx, 0.36, 0.26, 0.1, 0.08, hairLite);
  faceBase(ctx, 0, 0.285, 0.305);
  // Fringe sweep.
  ctx.beginPath();
  ctx.moveTo(-0.3, -0.1);
  ctx.quadraticCurveTo(-0.25, -0.36, 0, -0.36);
  ctx.quadraticCurveTo(0.25, -0.36, 0.3, -0.09);
  ctx.quadraticCurveTo(0.18, -0.22, 0.02, -0.2);
  ctx.quadraticCurveTo(-0.16, -0.2, -0.3, -0.1);
  ctx.closePath();
  ctx.fillStyle = hair;
  ctx.fill();
  // Blush.
  fillEllipse(ctx, -0.205, 0.115, 0.06, 0.04, "rgba(255,120,110,0.45)");
  fillEllipse(ctx, 0.205, 0.115, 0.06, 0.04, "rgba(255,120,110,0.45)");
  drawEyePair(ctx, cfg, state, blink, lookX, lookY);
  drawMouth(ctx, cfg, state);
  drawBrows(ctx, cfg, state);
  // Cat-eye glasses.
  for (const s of [-1, 1] as const) {
    const cx = s * 0.122;
    const cy = -0.028;
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.105, cy + 0.02);
    ctx.quadraticCurveTo(cx - s * 0.1, cy - 0.06, cx - s * 0.045, cy - 0.08);
    ctx.lineTo(cx + s * 0.105, cy - 0.062);
    ctx.quadraticCurveTo(cx + s * 0.12, cy + 0.02, cx + s * 0.06, cy + 0.058);
    ctx.quadraticCurveTo(cx - s * 0.02, cy + 0.08, cx - s * 0.105, cy + 0.02);
    ctx.closePath();
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fill();
    ctx.strokeStyle = "#5a2f33";
    ctx.lineWidth = 0.026;
    ctx.stroke();
  }
  strokeLine(ctx, -0.02, -0.045, 0.02, -0.045, "#5a2f33", 0.024);
  // Yellow headband.
  ctx.beginPath();
  ctx.moveTo(-0.315, -0.145);
  ctx.quadraticCurveTo(0, -0.425, 0.315, -0.145);
  ctx.strokeStyle = "#ffcc01";
  ctx.lineWidth = 0.078;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-0.315, -0.145);
  ctx.quadraticCurveTo(0, -0.425, 0.315, -0.145);
  ctx.strokeStyle = "#e0a800";
  ctx.lineWidth = 0.018;
  ctx.stroke();
  // Headband knot.
  fillCircle(ctx, 0.255, -0.29, 0.055, "#ffcc01");
  if (state === 5) {
    fillCircle(ctx, 0.31 + Math.sin(time * 8) * 0.015, -0.335, 0.03, "#ffe36a");
  }
}

function drawRonHead(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  lookX: number,
  lookY: number,
  blink: boolean,
): void {
  fillEllipse(ctx, -0.3, 0.04, 0.07, 0.09, cfg.skin);
  fillEllipse(ctx, 0.3, 0.04, 0.07, 0.09, cfg.skin);
  fillEllipse(ctx, 0, 0.04, 0.305, 0.32, cfg.skin);
  // Jaw shadow hint.
  fillEllipse(ctx, 0, 0.175, 0.19, 0.13, "rgba(180,110,70,0.18)");
  // Sideburns.
  fillRoundRect(ctx, -0.3, -0.08, 0.1, 0.15, 0.04, "#5a3a24");
  fillRoundRect(ctx, 0.2, -0.08, 0.1, 0.15, 0.04, "#5a3a24");
  drawEyePair(ctx, cfg, state, blink, lookX, lookY);
  drawMouth(ctx, cfg, state);
  drawBrows(ctx, cfg, state);
  // Denim cap.
  ctx.beginPath();
  ctx.moveTo(-0.31, -0.105);
  ctx.quadraticCurveTo(-0.32, -0.4, 0, -0.425);
  ctx.quadraticCurveTo(0.32, -0.4, 0.31, -0.105);
  ctx.closePath();
  ctx.fillStyle = "#3f6fa8";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.31, -0.105);
  ctx.quadraticCurveTo(0, -0.06, 0.31, -0.105);
  ctx.lineTo(0.31, -0.16);
  ctx.quadraticCurveTo(0, -0.115, -0.31, -0.16);
  ctx.closePath();
  ctx.fillStyle = "#315a8c";
  ctx.fill();
  // Brim pointing forward (+x).
  ctx.beginPath();
  ctx.moveTo(0.04, -0.12);
  ctx.quadraticCurveTo(0.28, -0.13, 0.46, -0.06);
  ctx.quadraticCurveTo(0.28, -0.015, 0.02, -0.07);
  ctx.closePath();
  ctx.fillStyle = "#35649c";
  ctx.fill();
  strokeLine(ctx, 0, -0.42, 0, -0.17, "#2f588a", 0.022);
  fillCircle(ctx, 0, -0.425, 0.032, "#2f588a");
}

function drawHankHead(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  lookX: number,
  lookY: number,
  blink: boolean,
): void {
  fillEllipse(ctx, -0.31, 0.04, 0.075, 0.095, cfg.skin);
  fillEllipse(ctx, 0.31, 0.04, 0.075, 0.095, cfg.skin);
  fillEllipse(ctx, 0, 0.035, 0.32, 0.33, cfg.skin);
  drawEyePair(ctx, cfg, state, blink, lookX, lookY);
  drawMouth(ctx, cfg, state);
  // Beard + mustache.
  ctx.beginPath();
  ctx.moveTo(-0.325, -0.015);
  ctx.quadraticCurveTo(-0.36, 0.24, -0.2, 0.35);
  ctx.quadraticCurveTo(0, 0.45, 0.2, 0.35);
  ctx.quadraticCurveTo(0.36, 0.24, 0.325, -0.015);
  ctx.lineTo(0.245, -0.03);
  ctx.quadraticCurveTo(0.225, 0.11, 0.12, 0.145);
  ctx.quadraticCurveTo(0, 0.16, -0.12, 0.145);
  ctx.quadraticCurveTo(-0.225, 0.11, -0.245, -0.03);
  ctx.closePath();
  ctx.fillStyle = "#6b452c";
  ctx.fill();
  fillEllipse(ctx, -0.08, 0.09, 0.105, 0.045, "#7a5134", 0.22);
  fillEllipse(ctx, 0.08, 0.09, 0.105, 0.045, "#7a5134", -0.22);
  fillEllipse(ctx, 0, 0.25, 0.16, 0.065, "#7d5437");
  drawBrows(ctx, cfg, state);
  // Orange beanie.
  ctx.beginPath();
  ctx.moveTo(-0.335, -0.1);
  ctx.quadraticCurveTo(-0.35, -0.44, 0, -0.47);
  ctx.quadraticCurveTo(0.35, -0.44, 0.335, -0.1);
  ctx.closePath();
  ctx.fillStyle = "#f08a24";
  ctx.fill();
  fillRoundRect(ctx, -0.355, -0.17, 0.71, 0.125, 0.05, "#d97414");
  for (let i = -2; i <= 2; i++) {
    strokeLine(ctx, i * 0.115, -0.155, i * 0.115, -0.062, "#b8610d", 0.02);
  }
  fillCircle(ctx, 0, -0.465, 0.06, "#ffb347");
}

function drawPeteHead(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  lookX: number,
  lookY: number,
  blink: boolean,
): void {
  fillEllipse(ctx, -0.285, 0.04, 0.06, 0.08, cfg.skin);
  fillEllipse(ctx, 0.285, 0.04, 0.06, 0.08, cfg.skin);
  fillEllipse(ctx, 0, 0.025, 0.282, 0.305, cfg.skin);
  fillRoundRect(ctx, -0.285, -0.07, 0.09, 0.16, 0.035, "#3a3a3f");
  fillRoundRect(ctx, 0.195, -0.07, 0.09, 0.16, 0.035, "#3a3a3f");
  fillEllipse(ctx, -0.19, 0.115, 0.05, 0.032, "rgba(200,100,80,0.35)");
  fillEllipse(ctx, 0.19, 0.115, 0.05, 0.032, "rgba(200,100,80,0.35)");
  drawEyePair(ctx, cfg, state, blink, lookX, lookY);
  drawMouth(ctx, cfg, state);
  drawBrows(ctx, cfg, state);
  // White peaked cap.
  ctx.beginPath();
  ctx.moveTo(-0.305, -0.115);
  ctx.quadraticCurveTo(-0.29, -0.42, 0, -0.445);
  ctx.quadraticCurveTo(0.29, -0.42, 0.305, -0.115);
  ctx.closePath();
  ctx.fillStyle = "#f4f2ea";
  ctx.fill();
  fillRoundRect(ctx, -0.315, -0.175, 0.63, 0.085, 0.035, "#2f3e50");
  // Visor.
  ctx.beginPath();
  ctx.moveTo(-0.24, -0.115);
  ctx.quadraticCurveTo(0.06, -0.05, 0.44, -0.1);
  ctx.quadraticCurveTo(0.36, -0.005, 0.04, 0.02);
  ctx.quadraticCurveTo(-0.16, 0.015, -0.26, -0.06);
  ctx.closePath();
  ctx.fillStyle = "#2d3a4a";
  ctx.fill();
  // Cap badge.
  fillCircle(ctx, 0, -0.29, 0.058, "#ffcc01");
  fillCircle(ctx, 0, -0.29, 0.032, "#f4f2ea");
  fillCircle(ctx, 0, -0.29, 0.016, "#b88600");
}

function drawChadHead(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  lookX: number,
  _lookY: number,
  blink: boolean,
): void {
  fillEllipse(ctx, -0.29, 0.04, 0.065, 0.085, cfg.skin);
  fillEllipse(ctx, 0.29, 0.04, 0.065, 0.085, cfg.skin);
  fillEllipse(ctx, 0, 0.03, 0.295, 0.32, cfg.skin);
  // Hair tuft under cap front.
  ctx.beginPath();
  ctx.moveTo(-0.29, -0.09);
  ctx.quadraticCurveTo(-0.1, -0.24, 0.13, -0.2);
  ctx.quadraticCurveTo(0.27, -0.19, 0.3, -0.08);
  ctx.quadraticCurveTo(0.16, -0.1, 0.02, -0.11);
  ctx.quadraticCurveTo(-0.14, -0.1, -0.29, -0.09);
  ctx.closePath();
  ctx.fillStyle = "#5a3a24";
  ctx.fill();
  drawMouth(ctx, cfg, state);
  drawBrows(ctx, cfg, state);
  // Shutter shades.
  const slat = "#20232b";
  const gap = "#4c5566";
  for (const s of [-1, 1] as const) {
    const cx = s * 0.12;
    fillRoundRect(ctx, cx - 0.115, -0.105, 0.23, 0.145, 0.035, slat);
    if (state === 5) {
      ctx.beginPath();
      ctx.moveTo(cx - 0.08, -0.02);
      ctx.quadraticCurveTo(cx, 0.005, cx + 0.08, -0.02);
      ctx.strokeStyle = "#a6e62d";
      ctx.lineWidth = 0.022;
      ctx.stroke();
    } else if (blink) {
      strokeLine(ctx, cx - 0.07, -0.035, cx + 0.07, -0.035, gap, 0.02);
    } else {
      for (let i = 0; i < 2; i++) {
        strokeLine(ctx, cx - 0.075, -0.07 + i * 0.045, cx + 0.075, -0.07 + i * 0.045, gap, 0.018);
      }
    }
  }
  strokeLine(ctx, -0.015, -0.055, 0.015, -0.055, slat, 0.04);
  strokeLine(ctx, -0.245, -0.06, -0.305, -0.07, slat, 0.028);
  strokeLine(ctx, 0.245, -0.06, 0.305, -0.07, slat, 0.028);
  // Lime cap worn backwards.
  ctx.beginPath();
  ctx.moveTo(-0.31, -0.095);
  ctx.quadraticCurveTo(-0.31, -0.42, 0, -0.445);
  ctx.quadraticCurveTo(0.31, -0.42, 0.31, -0.095);
  ctx.closePath();
  ctx.fillStyle = "#a6e62d";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.09, -0.11);
  ctx.quadraticCurveTo(-0.4, -0.16, -0.49, -0.04);
  ctx.quadraticCurveTo(-0.33, 0.01, -0.07, -0.045);
  ctx.closePath();
  ctx.fillStyle = "#8fc91f";
  ctx.fill();
  fillRoundRect(ctx, -0.31, -0.165, 0.62, 0.07, 0.03, "#7aad18");
  fillRoundRect(ctx, -0.06, -0.15, 0.12, 0.035, 0.015, "#2b3a2b");
  fillCircle(ctx, 0, -0.445, 0.03, "#8fc91f");
}

function drawMortHead(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  lookX: number,
  lookY: number,
  blink: boolean,
): void {
  fillEllipse(ctx, -0.29, 0.04, 0.065, 0.085, cfg.skin);
  fillEllipse(ctx, 0.29, 0.04, 0.065, 0.085, cfg.skin);
  // Grey hair sides.
  fillRoundRect(ctx, -0.325, -0.08, 0.11, 0.22, 0.05, "#b9bec4");
  fillRoundRect(ctx, 0.215, -0.08, 0.11, 0.22, 0.05, "#b9bec4");
  fillEllipse(ctx, 0, 0.03, 0.29, 0.315, cfg.skin);
  drawEyePair(ctx, cfg, state, blink, lookX, lookY);
  // Round spectacles.
  for (const s of [-1, 1] as const) {
    ctx.beginPath();
    ctx.arc(s * 0.115, -0.025, 0.108, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.fill();
    ctx.strokeStyle = "#3a3f45";
    ctx.lineWidth = 0.026;
    ctx.stroke();
  }
  strokeLine(ctx, -0.01, -0.03, 0.01, -0.03, "#3a3f45", 0.024);
  strokeLine(ctx, -0.223, -0.035, -0.305, -0.055, "#3a3f45", 0.022);
  strokeLine(ctx, 0.223, -0.035, 0.305, -0.055, "#3a3f45", 0.022);
  drawMouth(ctx, cfg, state);
  drawBrows(ctx, cfg, state);
  // Grey mustache.
  fillEllipse(ctx, -0.085, 0.118, 0.1, 0.048, "#cfd3d7", 0.2);
  fillEllipse(ctx, 0.085, 0.118, 0.1, 0.048, "#cfd3d7", -0.2);
  // Flat cap.
  ctx.beginPath();
  ctx.moveTo(-0.33, -0.11);
  ctx.quadraticCurveTo(-0.3, -0.36, 0, -0.385);
  ctx.quadraticCurveTo(0.29, -0.36, 0.32, -0.11);
  ctx.closePath();
  ctx.fillStyle = "#8c9298";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.06, -0.13);
  ctx.quadraticCurveTo(0.34, -0.115, 0.49, -0.03);
  ctx.quadraticCurveTo(0.2, 0.015, -0.07, -0.045);
  ctx.closePath();
  ctx.fillStyle = "#7c8288";
  ctx.fill();
  strokeLine(ctx, -0.16, -0.33, 0.16, -0.33, "#767c82", 0.022);
  fillCircle(ctx, 0, -0.39, 0.028, "#767c82");
}

function drawNoraHead(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  lookX: number,
  lookY: number,
  blink: boolean,
): void {
  const hair = "#4f3120";
  // High bun.
  fillCircle(ctx, 0, -0.405, 0.16, hair);
  ctx.beginPath();
  ctx.arc(0, -0.405, 0.1, 0.2, 2.2);
  ctx.strokeStyle = "#6b4531";
  ctx.lineWidth = 0.028;
  ctx.lineCap = "round";
  ctx.stroke();
  fillEllipse(ctx, 0, -0.03, 0.36, 0.37, hair);
  fillEllipse(ctx, -0.3, 0.08, 0.075, 0.09, cfg.skin);
  fillEllipse(ctx, 0.3, 0.08, 0.075, 0.09, cfg.skin);
  // Gold hoop earrings.
  for (const s of [-1, 1] as const) {
    ctx.beginPath();
    ctx.arc(s * 0.315, 0.15, 0.045, 0, Math.PI * 2);
    ctx.strokeStyle = "#ffcc01";
    ctx.lineWidth = 0.026;
    ctx.stroke();
  }
  fillEllipse(ctx, 0, 0.025, 0.283, 0.305, cfg.skin);
  // Side-swept fringe.
  ctx.beginPath();
  ctx.moveTo(-0.3, -0.06);
  ctx.quadraticCurveTo(-0.26, -0.34, 0.02, -0.35);
  ctx.quadraticCurveTo(0.26, -0.34, 0.3, -0.05);
  ctx.quadraticCurveTo(0.16, -0.2, -0.02, -0.2);
  ctx.quadraticCurveTo(-0.16, -0.18, -0.3, -0.06);
  ctx.closePath();
  ctx.fillStyle = hair;
  ctx.fill();
  fillEllipse(ctx, -0.195, 0.12, 0.055, 0.036, "rgba(210,90,60,0.45)");
  fillEllipse(ctx, 0.195, 0.12, 0.055, 0.036, "rgba(210,90,60,0.45)");
  drawEyePair(ctx, cfg, state, blink, lookX, lookY);
  drawMouth(ctx, cfg, state);
  drawBrows(ctx, cfg, state);
  // Hair tie.
  fillRoundRect(ctx, -0.09, -0.33, 0.18, 0.045, 0.02, "#e2a62c");
}

function drawGusHead(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  lookX: number,
  lookY: number,
  blink: boolean,
): void {
  const fluff = "#dadde0";
  // Fluffy side whiskers.
  fillEllipse(ctx, -0.325, 0.04, 0.105, 0.155, fluff);
  fillEllipse(ctx, 0.325, 0.04, 0.105, 0.155, fluff);
  fillEllipse(ctx, -0.3, 0.15, 0.08, 0.1, fluff);
  fillEllipse(ctx, 0.3, 0.15, 0.08, 0.1, fluff);
  fillCircle(ctx, -0.37, 0.0, 0.06, "#e8ebee");
  fillCircle(ctx, 0.37, 0.0, 0.06, "#e8ebee");
  fillEllipse(ctx, 0, 0.03, 0.29, 0.315, cfg.skin);
  // Small grey hair tufts on top.
  fillEllipse(ctx, -0.21, -0.27, 0.09, 0.04, fluff, -0.5);
  fillEllipse(ctx, 0.2, -0.28, 0.085, 0.038, fluff, 0.45);
  fillEllipse(ctx, 0, -0.3, 0.07, 0.035, fluff, 0.1);
  drawEyePair(ctx, cfg, state, blink, lookX, lookY);
  // Big nose.
  fillEllipse(ctx, 0, 0.045, 0.068, 0.058, "#d9a37e");
  drawMouth(ctx, cfg, state);
  drawBrows(ctx, cfg, state);
}

function drawTwinFace(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  lookX: number,
  lookY: number,
  blink: boolean,
  variant: number,
): void {
  // Small purple cap.
  fillEllipse(ctx, 0, 0.03, 0.27, 0.295, cfg.skin);
  ctx.beginPath();
  ctx.moveTo(-0.28, -0.1);
  ctx.quadraticCurveTo(-0.28, -0.4, 0, -0.42);
  ctx.quadraticCurveTo(0.28, -0.4, 0.28, -0.1);
  ctx.closePath();
  ctx.fillStyle = variant === 0 ? "#7d3fc4" : "#6f35b2";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0.02, -0.115);
  ctx.quadraticCurveTo(0.26, -0.13, 0.42, -0.065);
  ctx.quadraticCurveTo(0.25, -0.015, 0.0, -0.07);
  ctx.closePath();
  ctx.fillStyle = "#6530a4";
  ctx.fill();
  fillCircle(ctx, 0, -0.42, 0.028, "#8f55d4");
  drawEyePair(ctx, cfg, state, blink, lookX, lookY);
  drawMouth(ctx, cfg, state);
  // Goggle strap + lenses.
  strokeLine(ctx, -0.27, -0.035, 0.27, -0.035, "#2b2f3a", 0.04);
  for (const s of [-1, 1] as const) {
    ctx.beginPath();
    ctx.arc(s * cfg.ex, cfg.ey, 0.1, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(140,220,240,0.22)";
    ctx.fill();
    ctx.strokeStyle = "#eef2f4";
    ctx.lineWidth = 0.032;
    ctx.stroke();
  }
}

function drawTwinHeadPair(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  _time: number,
  lookX: number,
  lookY: number,
  blink: boolean,
): void {
  for (const s of [-1, 1] as const) {
    ctx.save();
    ctx.translate(s * 0.185, 0.02);
    ctx.scale(0.75, 0.75);
    drawTwinFace(ctx, cfg, state, lookX * s, lookY, blink, s < 0 ? 0 : 1);
    ctx.restore();
  }
}

// ---------- Full body art ----------

function drawLegs(
  ctx: Ctx,
  left: string,
  right: string,
  shoes: string,
  legW = 0.16,
  legX = 0.115,
  shoeColor?: string,
): void {
  fillRoundRect(ctx, -legX - legW / 2, 0.5, legW, 0.38, 0.06, left);
  fillRoundRect(ctx, legX - legW / 2, 0.5, legW, 0.38, 0.06, right);
  fillRoundRect(ctx, -legX - legW / 2 - 0.03, 0.84, legW + 0.07, 0.13, 0.055, shoes);
  fillRoundRect(ctx, legX - legW / 2 - 0.015, 0.84, legW + 0.07, 0.13, 0.055, shoeColor ?? shoes);
}

function armAngleFor(state: number, side: -1 | 1, time: number): number {
  // 0 hangs straight down; negative swings toward +x (forward).
  if (state === 5) {
    return side === 1 ? -2.35 + Math.sin(time * 8) * 0.45 : 2.35 - Math.sin(time * 8) * 0.45;
  }
  if (state === 2) return side === 1 ? -2.2 : 2.0;
  if (state === 1) return side === 1 ? -1.55 : 0.28;
  if (state === 6 || state === 9) return side === 1 ? -2.0 : 2.05;
  if (state === 3) return side === 1 ? -0.3 : 0.28;
  if (state === 7) return side === 1 ? -0.8 : 0.8;
  return side === 1 ? -0.25 : 0.25;
}

function drawArm(
  ctx: Ctx,
  side: -1 | 1,
  sx: number,
  sy: number,
  angle: number,
  sleeveColor: string,
  sleeveLen: number,
  skin: string,
  width = 0.15,
  len = 0.5,
): void {
  ctx.save();
  ctx.translate(sx, sy);
  ctx.rotate(angle);
  fillRoundRect(ctx, -width / 2, -width * 0.3, width, sleeveLen, width * 0.45, sleeveColor);
  fillRoundRect(
    ctx,
    -width * 0.42,
    sleeveLen - 0.03,
    width * 0.84,
    len - sleeveLen,
    width * 0.4,
    skin,
  );
  fillCircle(ctx, 0, len + 0.015, width * 0.55, skin);
  ctx.restore();
  void side;
}

function drawStandardBody(ctx: Ctx, idx: number, state: number, time: number, cfg: FaceCfg): void {
  // Per-character clothing palette and arm placement.
  let shirt = "#ff6f61";
  let sleeve = shirt;
  let sleeveLen = 0.15;
  let armColor = cfg.skin;
  void armColor;
  switch (idx) {
    case 0:
      shirt = "#ff6f61";
      sleeve = "#ff6f61";
      sleeveLen = 0.16;
      break;
    case 1:
      shirt = "#58b6e9";
      sleeve = "#4aa6da";
      sleeveLen = 0.24;
      break;
    case 2:
      shirt = "#7c8f4b";
      sleeve = "#7c8f4b";
      sleeveLen = 0.26;
      break;
    case 3:
      shirt = "#c9b37a";
      sleeve = "#cfdde3";
      sleeveLen = 0.2;
      break;
    case 4:
      shirt = "#e33fa3";
      sleeve = "#e33fa3";
      sleeveLen = 0.15;
      break;
    case 5:
      shirt = "#8fd6b4";
      sleeve = "#8fd6b4";
      sleeveLen = 0.24;
      break;
    case 6:
      shirt = "#e2a62c";
      sleeve = "#e2a62c";
      sleeveLen = 0.2;
      break;
    default:
      shirt = "#b6542a";
      sleeve = "#b6542a";
      sleeveLen = 0.26;
      break;
  }
  const wide = idx === 2 ? 1.5 : idx === 7 ? 1.08 : 1;
  const tw = 0.52 * wide;
  const shoulderX = tw / 2 + 0.015;
  // Legs / bottoms.
  if (idx === 0) {
    drawLegs(ctx, "#f9c9a3", "#f9c9a3", "#fff1e3", 0.15, 0.105, "#fff1e3");
  } else if (idx === 1) {
    drawLegs(ctx, "#3c567a", "#3c567a", "#7a4b2a", 0.17, 0.115);
  } else if (idx === 2) {
    drawLegs(ctx, "#3c4a63", "#3c4a63", "#5d3c25", 0.24, 0.18);
  } else if (idx === 3) {
    drawLegs(ctx, "#a8945e", "#a8945e", "#343941", 0.14, 0.1);
  } else if (idx === 4) {
    drawLegs(ctx, "#46618e", "#46618e", "#f2f2ee", 0.16, 0.11, "#f2f2ee");
  } else if (idx === 5) {
    drawLegs(ctx, "#b6a074", "#b6a074", "#6b4428", 0.15, 0.1);
  } else if (idx === 6) {
    drawLegs(ctx, "#5c3a28", "#5c3a28", "#4a2c1c", 0.15, 0.105);
  } else {
    drawLegs(ctx, "#6c757d", "#6c757d", "#e8e8e2", 0.17, 0.115);
  }
  // Gus hood bulk behind neck.
  if (idx === 7) {
    fillEllipse(ctx, 0, -0.03, 0.35, 0.17, "#9c4420");
  }
  // Arms behind torso so hands peek beside it.
  const armL = armAngleFor(state, -1, time);
  const armR = armAngleFor(state, 1, time);
  drawArm(
    ctx,
    -1,
    -shoulderX,
    0.02,
    armL,
    sleeve,
    sleeveLen,
    cfg.skin,
    0.15 * (idx === 2 ? 1.35 : 1),
    idx === 2 ? 0.52 : 0.48,
  );
  drawArm(
    ctx,
    1,
    shoulderX,
    0.02,
    armR,
    sleeve,
    sleeveLen,
    cfg.skin,
    0.15 * (idx === 2 ? 1.35 : 1),
    idx === 2 ? 0.52 : 0.48,
  );
  // Torso.
  fillRoundRect(ctx, -tw / 2, -0.1, tw, 0.68, 0.13, shirt);
  // Character-specific clothing details.
  if (idx === 0) {
    fillRoundRect(ctx, -tw / 2, 0.49, tw, 0.09, 0.04, "#fff1e3");
    // White collar.
    fillPoly(
      ctx,
      [
        [-0.12, -0.09],
        [0, 0.05],
        [-0.19, 0.03],
      ],
      "#fff7ee",
    );
    fillPoly(
      ctx,
      [
        [0.12, -0.09],
        [0, 0.05],
        [0.19, 0.03],
      ],
      "#fff7ee",
    );
    for (let i = 0; i < 3; i++) fillCircle(ctx, 0, 0.12 + i * 0.13, 0.026, "#ffe9d6");
  } else if (idx === 1) {
    fillPoly(
      ctx,
      [
        [-0.14, -0.09],
        [0, 0.06],
        [0.14, -0.09],
      ],
      "#e8f4fb",
    );
    for (const s of [-1, 1] as const) {
      fillRoundRect(ctx, s * 0.13 - 0.075, 0.12, 0.15, 0.14, 0.025, "#46a2d6");
      strokeLine(ctx, s * 0.13 - 0.075, 0.15, s * 0.13 + 0.075, 0.15, "#2f86ba", 0.022);
    }
    for (let i = 0; i < 3; i++)
      fillCircle(ctx, 0.03 * (i % 2 ? 1 : -1), 0.12 + i * 0.13, 0.022, "#2b6f9e");
  } else if (idx === 2) {
    // Flannel plaid.
    for (let i = -2; i <= 2; i++) {
      strokeLine(ctx, i * 0.17, -0.06, i * 0.17, 0.55, "#5d6f35", 0.035);
    }
    for (let j = 0; j < 4; j++) {
      strokeLine(
        ctx,
        -tw / 2 + 0.04,
        0.04 + j * 0.15,
        tw / 2 - 0.04,
        0.04 + j * 0.15,
        "#5d6f35",
        0.035,
      );
    }
    fillPoly(
      ctx,
      [
        [-0.15, -0.09],
        [0, 0.07],
        [0.15, -0.09],
      ],
      "#9aab63",
    );
    for (let i = 0; i < 3; i++) fillCircle(ctx, 0, 0.11 + i * 0.15, 0.028, "#3f4d23");
  } else if (idx === 3) {
    fillRoundRect(ctx, -0.1, -0.08, 0.2, 0.62, 0.05, "#e8eef2");
    fillRoundRect(ctx, -tw / 2, -0.1, 0.16, 0.68, 0.07, "#c9b37a");
    fillRoundRect(ctx, tw / 2 - 0.16, -0.1, 0.16, 0.68, 0.07, "#c9b37a");
    fillPoly(
      ctx,
      [
        [-0.11, -0.09],
        [0, 0.06],
        [0.11, -0.09],
      ],
      "#e8eef2",
    );
    // Whistle cord + whistle.
    strokeLine(ctx, -0.14, 0.03, 0, 0.2, "#f2f2ea", 0.03);
    strokeLine(ctx, 0.14, 0.03, 0, 0.2, "#f2f2ea", 0.03);
    fillRoundRect(ctx, -0.055, 0.2, 0.11, 0.075, 0.03, "#c9d2d8");
    fillCircle(ctx, 0.028, 0.235, 0.018, "#4a5560");
    for (let j = 0; j < 2; j++) {
      fillRoundRect(ctx, -0.085, 0.13 + j * 0.16, 0.09, 0.08, 0.02, "#b29d63");
    }
  } else if (idx === 4) {
    fillEllipse(ctx, 0, 0.05, 0.13, 0.09, "#f062b8");
    // Tiny lightning-ish stripe.
    fillPoly(
      ctx,
      [
        [-0.05, 0.1],
        [0.03, 0.1],
        [-0.01, 0.2],
        [0.06, 0.2],
        [-0.04, 0.34],
        [0.0, 0.23],
        [-0.07, 0.23],
      ],
      "#ffcc01",
    );
  } else if (idx === 5) {
    for (let i = -1; i <= 1; i++) {
      strokeLine(ctx, i * 0.16, -0.06, i * 0.16, 0.55, "#5fa88a", 0.035);
    }
    for (let j = 0; j < 4; j++) {
      strokeLine(
        ctx,
        -tw / 2 + 0.04,
        0.04 + j * 0.15,
        tw / 2 - 0.04,
        0.04 + j * 0.15,
        "#5fa88a",
        0.035,
      );
    }
    fillPoly(
      ctx,
      [
        [-0.13, -0.09],
        [0, 0.06],
        [0.13, -0.09],
      ],
      "#b6efd2",
    );
    for (let i = 0; i < 3; i++) fillCircle(ctx, 0.01, 0.12 + i * 0.14, 0.024, "#3f7a62");
  } else if (idx === 6) {
    fillPoly(
      ctx,
      [
        [-0.13, -0.09],
        [0, 0.07],
        [0.13, -0.09],
      ],
      "#fff3da",
    );
    fillRoundRect(ctx, -0.17, 0.2, 0.34, 0.4, 0.06, "#8a5a3a");
    fillRoundRect(ctx, -0.2, 0.17, 0.4, 0.065, 0.03, "#744a2e");
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        fillCircle(
          ctx,
          -0.105 + c * 0.105 + (r % 2 ? 0.025 : 0),
          0.28 + r * 0.095,
          0.018,
          "#fff3da",
        );
      }
    }
    fillRoundRect(ctx, tw / 2 - 0.05, -0.1, 0.05, 0.68, 0.02, "#c08e1e");
    fillRoundRect(ctx, -tw / 2, -0.1, 0.05, 0.68, 0.02, "#c08e1e");
  } else {
    // Rust hoodie pocket + drawstrings.
    strokeLine(ctx, -0.09, 0.0, -0.11, 0.17, "#f2e6d8", 0.028);
    strokeLine(ctx, 0.09, 0.0, 0.11, 0.17, "#f2e6d8", 0.028);
    fillRoundRect(ctx, -0.16, 0.32, 0.32, 0.17, 0.07, "#9c4420");
    fillRoundRect(ctx, -tw / 2, 0.5, tw, 0.07, 0.03, "#a04823");
  }
  // Arms are redrawn in front for some states so raised hands show.
  if (state === 2 || state === 5 || state === 6 || state === 9) {
    // Already drawn behind; fine because they stick out from shoulders.
  }
}

/// Team-colored jersey vest with ink edging so White/Red teams read at global zoom.
function drawTeamJersey(ctx: Ctx, tw: number, accent: string, blood: boolean): void {
  const ink = blood ? "#0a0a0a" : "#1d2a33";
  ctx.save();
  ctx.globalAlpha *= 0.86;
  fillRoundRect(ctx, -tw / 2 + 0.005, -0.075, tw - 0.01, 0.62, 0.12, ink);
  ctx.restore();
  ctx.save();
  ctx.globalAlpha *= blood ? 0.82 : 0.78;
  fillRoundRect(ctx, -tw / 2 + 0.04, -0.038, tw - 0.08, 0.54, 0.09, accent);
  ctx.restore();
}

function drawTwins(
  ctx: Ctx,
  cfg: FaceCfg,
  state: number,
  time: number,
  lookX: number,
  lookY: number,
  blink: boolean,
  teamAccent: string | null = null,
  blood = false,
): void {
  for (const s of [-1, 1] as const) {
    ctx.save();
    ctx.translate(s * 0.24, 0.27);
    ctx.scale(0.72, 0.72);
    const subState = state === 0 && s === 1 ? 8 : state;
    drawLegs(ctx, "#1b5f63", "#1b5f63", "#f2f2ee", 0.16, 0.1);
    // Hoodie bulk behind neck.
    fillEllipse(ctx, 0, -0.05, 0.31, 0.13, s < 0 ? "#1b857c" : "#1e8f85");
    const armL = armAngleFor(subState, -1, time + (s < 0 ? 0 : 0.3));
    const armR = armAngleFor(subState, 1, time + (s < 0 ? 0 : 0.3));
    drawArm(ctx, -1, -0.26, 0.02, armL, "#229b91", 0.2, cfg.skin, 0.14, 0.4);
    drawArm(ctx, 1, 0.26, 0.02, armR, "#229b91", 0.2, cfg.skin, 0.14, 0.4);
    fillRoundRect(ctx, -0.25, -0.1, 0.5, 0.62, 0.13, s < 0 ? "#229b91" : "#1f9188");
    if (teamAccent) drawTeamJersey(ctx, 0.5, teamAccent, blood);
    fillRoundRect(ctx, -0.14, 0.27, 0.28, 0.14, 0.06, "#1a7a73");
    strokeLine(ctx, -0.08, 0.0, -0.09, 0.13, "#f2f2ea", 0.025);
    strokeLine(ctx, 0.08, 0.0, 0.09, 0.13, "#f2f2ea", 0.025);
    ctx.save();
    ctx.translate(0, -0.43);
    drawTwinFace(ctx, cfg, subState, lookX * s, lookY, blink, s < 0 ? 0 : 1);
    ctx.restore();
    ctx.restore();
  }
}

export interface DrawCharOptions {
  x: number;
  y: number;
  heightWorld: number;
  pxPerWorld: number;
  angleDeg: number;
  facing: number;
  stateIndex: number;
  time: number;
  lookAngleDeg: number;
  blood?: boolean;
  active?: boolean;
  team?: number;
}

export function drawCharacter(ctx: Ctx, charIndex: number, o: DrawCharOptions): void {
  const idx = clamp(Math.round(charIndex), 0, 8);
  const cfg = CFG[idx]!;
  const state = clamp(Math.round(o.stateIndex), 0, 9);
  if (o.blood) {
    ctx = bloodCtx(ctx);
    setBloodActiveIris(Boolean(o.active));
  }
  const pxH = Math.max(8, o.heightWorld * o.pxPerWorld);
  const teamAccent =
    o.team === 0 || o.team === 1
      ? o.blood
        ? bloodTeamColor(o.team)
        : o.team === 0
          ? "#fffaf0"
          : "#d21f33"
      : null;
  if (teamAccent) {
    // Strong team-colored halo behind the neighbor (White vs Red).
    ctx.save();
    ctx.globalAlpha *= o.blood ? 0.3 : 0.26;
    fillEllipse(ctx, o.x, o.y, pxH * 0.56, pxH * 0.66, teamAccent);
    ctx.restore();
  }
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate((-o.angleDeg * Math.PI) / 180);
  const unit = (o.heightWorld / 2) * o.pxPerWorld;
  ctx.scale(unit, unit);
  ctx.scale(o.facing >= 0 ? 1 : -1, 1);
  let oy = 0;
  if (state === 5) oy = -Math.abs(Math.sin(o.time * 6.4 + idx)) * 0.085;
  if (state === 6 || state === 9) oy = Math.sin(o.time * 32 + idx) * 0.012;
  ctx.translate(0, oy);
  const rad = (o.lookAngleDeg * Math.PI) / 180;
  const lookX = Math.cos(rad) * (o.facing >= 0 ? 1 : -1);
  const lookY = -Math.sin(rad);
  const blink = isBlinking(o.time, idx);
  if (idx === 8) {
    drawTwins(ctx, cfg, state, o.time, lookX, lookY, blink, teamAccent, Boolean(o.blood));
  } else {
    drawStandardBody(ctx, idx, state, o.time, cfg);
    if (teamAccent) {
      const wide = idx === 2 ? 1.5 : idx === 7 ? 1.08 : 1;
      drawTeamJersey(ctx, 0.52 * wide, teamAccent, Boolean(o.blood));
    }
    ctx.save();
    ctx.translate(0, -0.46);
    drawHeadArt(ctx, idx, state, o.time, lookX, lookY, blink);
    ctx.restore();
  }
  ctx.restore();
  if (teamAccent) {
    // Team ring at the feet + diamond marker above the head (ink-edged so
    // White team reads clearly on the bright sky too).
    const footY = o.y + pxH * 0.48;
    const ringStroke = o.blood ? teamAccent : "#1d2a33";
    ctx.save();
    ctx.globalAlpha *= 0.92;
    ctx.beginPath();
    ctx.ellipse(o.x, footY, Math.max(9, pxH * 0.38), Math.max(3.5, pxH * 0.09), 0, 0, Math.PI * 2);
    ctx.strokeStyle = ringStroke;
    ctx.lineWidth = Math.max(2.4, pxH * 0.05);
    ctx.stroke();
    if (!o.blood) {
      ctx.beginPath();
      ctx.ellipse(
        o.x,
        footY,
        Math.max(9, pxH * 0.38) - pxH * 0.05,
        Math.max(3.5, pxH * 0.09) - pxH * 0.04,
        0,
        0,
        Math.PI * 2,
      );
      ctx.strokeStyle = teamAccent;
      ctx.lineWidth = Math.max(1.6, pxH * 0.028);
      ctx.stroke();
    }
    const my = o.y - pxH * 0.62;
    const mr = Math.max(4, pxH * 0.075);
    ctx.fillStyle = teamAccent;
    ctx.strokeStyle = "#0a0a0a";
    ctx.lineWidth = Math.max(1.4, pxH * 0.02);
    ctx.beginPath();
    ctx.moveTo(o.x, my - mr);
    ctx.lineTo(o.x + mr, my);
    ctx.lineTo(o.x, my + mr);
    ctx.lineTo(o.x - mr, my);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  if (o.blood) setBloodActiveIris(false);
}

export interface HeadPortraitOptions {
  bg?: string;
  state?: number;
  time?: number;
  ring?: string;
  ringWidth?: number;
  blood?: boolean;
}

const portraitCache = new Map<string, { canvas: HTMLCanvasElement; pad: number; r: number }>();

function portraitDpr(): number {
  try {
    return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  } catch {
    return 1;
  }
}

function getPortraitSprite(
  idx: number,
  r: number,
  bg: string,
  ring: string,
  ringWidth: number,
  state: number,
  blood: boolean,
  blink: boolean,
): { canvas: HTMLCanvasElement; pad: number; r: number } | null {
  if (typeof document === "undefined") return null;
  const dpr = portraitDpr();
  const rQ = Math.max(4, Math.round(r * 2) / 2);
  const rwQ = Math.round(ringWidth * 2) / 2;
  const key = `${idx}|${rQ}|${dpr}|${bg}|${ring}|${rwQ}|${state}|${blood ? 1 : 0}|${blink ? 1 : 0}`;
  const hit = portraitCache.get(key);
  if (hit) return hit;
  const pad = Math.ceil(rwQ + 2);
  const cssSize = (rQ + pad) * 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(cssSize * dpr));
  canvas.height = Math.max(1, Math.ceil(cssSize * dpr));
  const raw = canvas.getContext("2d");
  if (!raw) return null;
  raw.setTransform(dpr, 0, 0, dpr, 0, 0);
  const g = blood ? bloodCtx(raw) : raw;
  const cx = rQ + pad;
  const cy = rQ + pad;
  g.save();
  g.beginPath();
  g.arc(cx, cy, rQ, 0, Math.PI * 2);
  g.closePath();
  g.clip();
  g.fillStyle = bg;
  g.fillRect(cx - rQ, cy - rQ, rQ * 2, rQ * 2);
  g.fillStyle = "rgba(255,255,255,0.28)";
  g.fillRect(cx - rQ, cy - rQ, rQ * 2, rQ * 0.45);
  g.translate(cx, cy + rQ * 0.03);
  const s = idx === 8 ? rQ / 0.56 : rQ / 0.44;
  g.scale(s, s);
  drawHeadArt(g, idx, state, 0, 0.35, 0.05, blink);
  g.restore();
  g.save();
  g.beginPath();
  g.arc(cx, cy, rQ - rwQ / 2, 0, Math.PI * 2);
  g.strokeStyle = ring;
  g.lineWidth = rwQ;
  g.stroke();
  g.restore();
  if (portraitCache.size >= 64) portraitCache.clear();
  const entry = { canvas, pad, r: rQ };
  portraitCache.set(key, entry);
  return entry;
}

export function drawHeadPortrait(
  ctx: Ctx,
  charIndex: number,
  cx: number,
  cy: number,
  r: number,
  opts: HeadPortraitOptions = {},
): void {
  const idx = clamp(Math.round(charIndex), 0, 8);
  const bg = opts.bg ?? "#fff4dc";
  const ring = opts.ring ?? "rgba(255,255,255,0.95)";
  const ringWidth = opts.ringWidth ?? 2;
  const state = opts.state ?? 0;
  const blood = Boolean(opts.blood);
  const blink = isBlinking(opts.time ?? 0, idx + 2);
  const sprite = getPortraitSprite(idx, r, bg, ring, ringWidth, state, blood, blink);
  if (sprite) {
    const scale = r / sprite.r;
    const drawHalf = (sprite.r + sprite.pad) * scale;
    ctx.drawImage(sprite.canvas, cx - drawHalf, cy - drawHalf, drawHalf * 2, drawHalf * 2);
    return;
  }
  const cfg = CFG[idx]!;
  if (blood) ctx = bloodCtx(ctx);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = bg;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  ctx.fillStyle = "rgba(255,255,255,0.28)";
  ctx.fillRect(cx - r, cy - r, r * 2, r * 0.45);
  ctx.translate(cx, cy + r * 0.03);
  const s = idx === 8 ? r / 0.56 : r / 0.44;
  ctx.scale(s, s);
  drawHeadArt(ctx, idx, state, opts.time ?? 0, 0.35, 0.05, blink);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r - ringWidth / 2, 0, Math.PI * 2);
  ctx.strokeStyle = ring;
  ctx.lineWidth = ringWidth;
  ctx.stroke();
  ctx.restore();
  void cfg;
}

export function drawSkull(ctx: Ctx, cx: number, cy: number, r: number, color = "#ffffff"): void {
  fillCircle(ctx, cx, cy - r * 0.1, r * 0.72, color);
  fillRoundRect(ctx, cx - r * 0.42, cy + r * 0.25, r * 0.84, r * 0.58, r * 0.18, color);
  fillEllipse(ctx, cx - r * 0.3, cy - r * 0.08, r * 0.2, r * 0.24, "#14171d");
  fillEllipse(ctx, cx + r * 0.3, cy - r * 0.08, r * 0.2, r * 0.24, "#14171d");
  fillPoly(
    ctx,
    [
      [cx, cy + r * 0.06],
      [cx - r * 0.1, cy + r * 0.28],
      [cx + r * 0.1, cy + r * 0.28],
    ],
    "#14171d",
  );
  for (const dx of [-0.22, 0, 0.22]) {
    strokeLine(ctx, cx + dx * r, cy + r * 0.55, cx + dx * r, cy + r * 0.8, "#14171d", r * 0.075);
  }
  void rgba;
}

// ---------- Launcher props ----------

export function drawLauncher(
  ctx: Ctx,
  weaponId: string,
  x: number,
  y: number,
  angleDeg: number,
  pxPerWorld: number,
  time: number,
  blood = false,
): void {
  const u = pxPerWorld * 1.35;
  if (blood) ctx = bloodCtx(ctx);
  const rad = (angleDeg * Math.PI) / 180;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-rad);
  if (Math.cos(rad) < 0) ctx.scale(1, -1);
  ctx.scale(u, u);
  const wood = "#a86a3d";
  const woodDark = "#7f4b28";
  const steel = "#8a949e";
  const steelDark = "#5a646e";
  switch (weaponId) {
    case "flamingo": {
      fillRoundRect(ctx, -0.42, -0.09, 0.52, 0.18, 0.07, wood);
      fillRoundRect(ctx, -0.06, -0.3, 0.14, 0.32, 0.06, woodDark);
      fillRoundRect(ctx, -0.06, 0.0, 0.14, 0.32, 0.06, woodDark);
      strokeLine(ctx, -0.3, -0.02, 0.02, -0.22, "#3b2a24", 0.045);
      strokeLine(ctx, -0.3, 0.02, 0.02, 0.22, "#3b2a24", 0.045);
      // Loaded pink flamingo.
      fillEllipse(ctx, 0.34, 0.02, 0.2, 0.14, "#ff7fb0");
      fillEllipse(ctx, 0.46, -0.08, 0.1, 0.09, "#ff8fbb");
      fillCircle(ctx, 0.53, -0.14, 0.075, "#ff8fbb");
      fillPoly(
        ctx,
        [
          [0.58, -0.16],
          [0.72, -0.11],
          [0.58, -0.08],
        ],
        "#3b2a24",
      );
      fillRoundRect(ctx, 0.3, 0.12, 0.03, 0.16, 0.015, "#e0588c");
      break;
    }
    case "leafblower": {
      fillRoundRect(ctx, -0.5, -0.24, 0.62, 0.44, 0.16, "#ef7f2c");
      fillRoundRect(ctx, -0.42, -0.18, 0.2, 0.16, 0.05, "#ffa24d");
      fillPoly(
        ctx,
        [
          [0.08, -0.18],
          [0.6, -0.26],
          [0.6, 0.06],
          [0.08, 0.1],
        ],
        steel,
      );
      fillRoundRect(ctx, 0.55, -0.29, 0.1, 0.38, 0.04, steelDark);
      fillCircle(ctx, -0.36, 0.16, 0.12, "#3f464e");
      fillCircle(ctx, -0.36, 0.16, 0.06, "#8a949e");
      fillRoundRect(ctx, -0.3, -0.36, 0.3, 0.12, 0.06, "#3f464e");
      break;
    }
    case "boulder": {
      fillRoundRect(ctx, -0.55, 0.2, 1.05, 0.16, 0.06, woodDark);
      fillPoly(
        ctx,
        [
          [-0.3, 0.2],
          [0.0, -0.18],
          [0.14, 0.2],
        ],
        wood,
      );
      fillCircle(ctx, 0.0, 0.18, 0.1, "#5d3a20");
      ctx.save();
      ctx.translate(0.02, 0.06);
      ctx.rotate(-0.45);
      fillRoundRect(ctx, -0.08, -0.42, 0.16, 0.64, 0.07, wood);
      fillRoundRect(ctx, -0.2, -0.55, 0.4, 0.16, 0.06, woodDark);
      fillCircle(ctx, -0.02, -0.66, 0.19, "#8f7b6c");
      fillEllipse(ctx, -0.08, -0.72, 0.08, 0.05, "#b3a091", -0.4);
      ctx.restore();
      break;
    }
    case "citation": {
      fillRoundRect(ctx, -0.5, -0.14, 1.1, 0.26, 0.05, "#f2e7cd");
      for (let i = 0; i < 5; i++) {
        strokeLine(
          ctx,
          0.0 + i * 0.13,
          -0.12,
          0.0 + i * 0.13,
          -0.04 + (i % 2) * 0.04,
          "#c9b98f",
          0.035,
        );
      }
      fillRoundRect(ctx, -0.55, -0.18, 0.2, 0.34, 0.05, "#c9403a");
      fillRoundRect(ctx, -0.55, -0.04, 0.2, 0.06, 0.02, "#8f2a26");
      fillPoly(
        ctx,
        [
          [0.56, -0.1],
          [0.86, 0.01],
          [0.56, 0.09],
          [0.64, 0.0],
        ],
        "#ffffff",
      );
      fillCircle(ctx, -0.12, 0.0, 0.055, "#ffcc01");
      fillCircle(ctx, -0.12, 0.0, 0.028, "#b88600");
      break;
    }
    case "skyrocket": {
      fillRoundRect(ctx, -0.48, -0.17, 0.86, 0.34, 0.07, "#e2453c");
      fillRoundRect(ctx, -0.3, -0.17, 0.14, 0.34, 0.02, "#fff4ea");
      fillRoundRect(ctx, -0.02, -0.17, 0.14, 0.34, 0.02, "#fff4ea");
      fillRoundRect(ctx, -0.52, -0.21, 0.1, 0.42, 0.03, "#8f2a26");
      fillPoly(
        ctx,
        [
          [-0.2, 0.17],
          [-0.1, 0.34],
          [0.06, 0.17],
        ],
        wood,
      );
      fillPoly(
        ctx,
        [
          [0.12, 0.17],
          [0.22, 0.3],
          [0.34, 0.17],
        ],
        wood,
      );
      strokeLine(ctx, -0.52, 0.02, -0.66, 0.1, "#3b2a24", 0.035);
      const spark = 0.045 + Math.abs(Math.sin(time * 14)) * 0.03;
      fillCircle(ctx, -0.68, 0.12, spark, "#ffcc01");
      fillCircle(ctx, -0.68, 0.12, spark * 0.5, "#fff3a8");
      break;
    }
    case "triples": {
      fillRoundRect(ctx, -0.48, -0.2, 0.5, 0.4, 0.1, "#5b9c6b");
      fillRoundRect(ctx, -0.38, -0.12, 0.22, 0.24, 0.05, "#8fc79c");
      fillCircle(ctx, -0.16, 0.0, 0.09, "#e0b33a");
      for (const a of [-0.42, 0, 0.42]) {
        ctx.save();
        ctx.translate(0.0, 0);
        ctx.rotate(a);
        fillRoundRect(ctx, 0.0, -0.075, 0.46, 0.15, 0.05, "#e0b33a");
        fillRoundRect(ctx, 0.4, -0.11, 0.16, 0.22, 0.06, "#3f8fa8");
        ctx.restore();
      }
      break;
    }
    case "granola": {
      fillRoundRect(ctx, -0.55, 0.16, 0.95, 0.16, 0.06, woodDark);
      fillRoundRect(ctx, -0.48, -0.02, 0.5, 0.22, 0.08, "#a9b2ba");
      fillRoundRect(ctx, -0.44, -0.06, 0.42, 0.1, 0.04, "#d9e0e5");
      ctx.save();
      ctx.translate(-0.28, 0.02);
      ctx.rotate(-0.55);
      fillRoundRect(ctx, -0.05, -0.66, 0.11, 0.7, 0.05, "#c9a06a");
      fillRoundRect(ctx, -0.16, -0.7, 0.33, 0.12, 0.05, "#a9b2ba");
      fillCircle(ctx, 0.0, -0.78, 0.17, "#c99a5c");
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        fillCircle(ctx, Math.cos(a) * 0.1, -0.78 + Math.sin(a) * 0.1, 0.045, "#e6c388");
      }
      ctx.restore();
      ctx.beginPath();
      ctx.moveTo(-0.3, 0.16);
      ctx.quadraticCurveTo(-0.12, -0.02, -0.3, -0.1);
      ctx.strokeStyle = "#8a949e";
      ctx.lineWidth = 0.045;
      ctx.stroke();
      break;
    }
    case "squirrel": {
      ctx.beginPath();
      ctx.moveTo(-0.55, 0.18);
      ctx.quadraticCurveTo(-0.1, 0.06, 0.28, 0.0);
      ctx.lineTo(0.28, 0.14);
      ctx.quadraticCurveTo(-0.08, 0.2, -0.55, 0.3);
      ctx.closePath();
      ctx.fillStyle = wood;
      ctx.fill();
      fillRoundRect(ctx, -0.08, -0.3, 0.12, 0.36, 0.05, woodDark);
      fillRoundRect(ctx, -0.08, 0.08, 0.12, 0.3, 0.05, woodDark);
      strokeLine(ctx, -0.24, 0.02, 0.1, -0.24, "#3b2a24", 0.04);
      strokeLine(ctx, -0.24, 0.06, 0.1, 0.26, "#3b2a24", 0.04);
      fillEllipse(ctx, 0.4, 0.02, 0.12, 0.15, "#a86a3d");
      fillCircle(ctx, 0.4, -0.12, 0.1, "#a86a3d");
      fillCircle(ctx, 0.4, -0.14, 0.055, "#e2c39c");
      break;
    }
    default: {
      // drone remote pad
      fillRoundRect(ctx, -0.48, -0.22, 0.7, 0.46, 0.1, "#5d6670");
      fillRoundRect(ctx, -0.4, -0.15, 0.3, 0.2, 0.04, "#9fe0f0");
      fillCircle(ctx, 0.02, 0.08, 0.085, "#2f3640");
      fillCircle(ctx, 0.02, 0.08, 0.04, "#8a949e");
      fillCircle(ctx, -0.14, 0.1, 0.05, "#ffcc01");
      fillCircle(ctx, 0.16, 0.12, 0.045, "#e2453c");
      strokeLine(ctx, -0.35, -0.22, -0.5, -0.5, "#2f3640", 0.035);
      fillCircle(ctx, -0.5, -0.52, 0.04, "#ffcc01");
      break;
    }
  }
  ctx.restore();
  void time;
}

// ---------- Cached full-body character, gravestone & launcher sprites ----------

export interface CachedCharSprite {
  canvas: HTMLCanvasElement;
  /** Canonical character height in CSS px (`pxH`) used when baking this sprite. */
  baseH: number;
  /** Sprite logical width in CSS px (centered on character center). */
  cssW: number;
  /** Sprite logical height in CSS px (centered on character center). */
  cssH: number;
}

const CHAR_SPRITE_BASE_H = 88;
const CHAR_SPRITE_W_RATIO = 1.5;
const CHAR_SPRITE_H_RATIO = 1.62;
const charSpriteCache = new Map<number, CachedCharSprite>();
const gravestoneCache = new Map<number, CachedCharSprite>();
const launcherSpriteCache = new Map<string, CachedCharSprite>();

export function clearCharacterCaches(): void {
  portraitCache.clear();
  charSpriteCache.clear();
  gravestoneCache.clear();
  launcherSpriteCache.clear();
}

export function drawGravestone(
  cx: Ctx,
  x: number,
  y: number,
  s: number,
  time: number,
  blood = false,
): void {
  cx.save();
  cx.translate(x, y);
  cx.scale(s, s);
  if (blood) {
    fillEllipse(cx, 0, 0, 0.75, 0.14, "rgba(0,0,0,0.5)");
    fillRoundRect(cx, -0.55, -1.25, 1.1, 1.28, 0.36, "#1a1417");
    fillRoundRect(cx, -0.55, -1.25, 1.1, 0.34, 0.34, "#2b1c21");
    cx.strokeStyle = BLOOD_COLORS.red;
    cx.lineWidth = 0.07;
    cx.strokeRect(-0.55, -1.25, 1.1, 1.28);
    fillRoundRect(cx, -0.25, -0.98, 0.5, 0.14, 0.05, "#ff4057");
    fillRoundRect(cx, -0.07, -1.16, 0.14, 0.5, 0.05, "#ff4057");
    cx.fillStyle = "#ff4057";
    cx.font = '700 0.21px "HoaMono", monospace';
    cx.textAlign = "center";
    cx.fillText("RIP", 0, -0.16);
    cx.restore();
    void time;
    return;
  }
  fillEllipse(cx, 0, 0, 0.75, 0.14, "rgba(20,30,25,0.18)");
  fillRoundRect(cx, -0.55, -1.25, 1.1, 1.28, 0.36, "#8a949e");
  fillRoundRect(cx, -0.55, -1.25, 1.1, 0.34, 0.34, "#a8b2bc");
  fillRoundRect(cx, -0.25, -0.98, 0.5, 0.14, 0.05, "#5c6670");
  fillRoundRect(cx, -0.07, -1.16, 0.14, 0.5, 0.05, "#5c6670");
  cx.fillStyle = "#5c6670";
  cx.font = "700 0.2px sans-serif";
  cx.textAlign = "center";
  cx.fillText("RIP", 0, -0.16);
  cx.restore();
  void time;
}

export function getGravestoneSprite(blood: boolean): CachedCharSprite | null {
  if (typeof document === "undefined") return null;
  const dpr = portraitDpr();
  const key = (blood ? 1 : 0) | (Math.round(dpr * 4) << 1);
  const hit = gravestoneCache.get(key);
  if (hit) return hit;
  const baseScale = 44; // world unit -> CSS px
  const cssW = Math.ceil(1.8 * baseScale);
  const cssH = Math.ceil(1.6 * baseScale);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(cssW * dpr);
  canvas.height = Math.ceil(cssH * dpr);
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Foot anchor is at (cssW / 2, cssH * 0.86)
  drawGravestone(g, cssW / 2, cssH * 0.86, baseScale, 0, blood);
  const entry: CachedCharSprite = { canvas, baseH: baseScale, cssW, cssH };
  gravestoneCache.set(key, entry);
  return entry;
}

export function getCharacterSprite(
  charIndex: number,
  team: number,
  stateIndex: number,
  blood: boolean,
  active: boolean,
): CachedCharSprite | null {
  if (typeof document === "undefined") return null;
  const idx = clamp(Math.round(charIndex), 0, 8);
  const st = clamp(Math.round(stateIndex), 0, 9);
  const tBucket = team === 0 ? 1 : team === 1 ? 2 : 0;
  const dpr = portraitDpr();
  const dprQ = Math.round(dpr * 4);
  const key =
    idx |
    (tBucket << 4) |
    (st << 6) |
    ((blood ? 1 : 0) << 10) |
    ((active ? 1 : 0) << 11) |
    (dprQ << 12);
  const hit = charSpriteCache.get(key);
  if (hit) return hit;

  const baseH = CHAR_SPRITE_BASE_H;
  const cssW = Math.ceil(baseH * CHAR_SPRITE_W_RATIO);
  const cssH = Math.ceil(baseH * CHAR_SPRITE_H_RATIO);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(cssW * dpr);
  canvas.height = Math.ceil(cssH * dpr);
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawCharacter(g, idx, {
    x: cssW / 2,
    y: cssH / 2,
    heightWorld: 2.0,
    pxPerWorld: baseH / 2,
    angleDeg: 0,
    facing: 1,
    stateIndex: st,
    time: 1.0, // non-blinking canonical frame
    lookAngleDeg: 0,
    blood,
    active,
    team: team === 0 || team === 1 ? team : undefined,
  });
  if (charSpriteCache.size >= 96) charSpriteCache.clear();
  const entry: CachedCharSprite = { canvas, baseH, cssW, cssH };
  charSpriteCache.set(key, entry);
  return entry;
}

export function drawCharacterCached(ctx: Ctx, charIndex: number, o: DrawCharOptions): void {
  const pxH = Math.max(8, o.heightWorld * o.pxPerWorld);
  const sprite = getCharacterSprite(
    charIndex,
    o.team ?? -1,
    o.stateIndex,
    Boolean(o.blood),
    Boolean(o.active),
  );
  if (!sprite || pxH > sprite.baseH * 2.6) {
    drawCharacter(ctx, charIndex, o);
    return;
  }
  const scale = pxH / sprite.baseH;
  const dw = sprite.cssW * scale;
  const dh = sprite.cssH * scale;
  const flipX = o.facing < 0;
  const rotated = Math.abs(o.angleDeg) >= 0.15;
  if (!flipX && !rotated) {
    ctx.drawImage(sprite.canvas, o.x - dw / 2, o.y - dh / 2, dw, dh);
    return;
  }
  ctx.save();
  ctx.translate(o.x, o.y);
  if (rotated) ctx.rotate((-o.angleDeg * Math.PI) / 180);
  if (flipX) ctx.scale(-1, 1);
  ctx.drawImage(sprite.canvas, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}

export function getLauncherSprite(weaponId: string, blood: boolean): CachedCharSprite | null {
  if (typeof document === "undefined") return null;
  const dpr = portraitDpr();
  const key = `${weaponId}|${blood ? 1 : 0}|${Math.round(dpr * 4)}`;
  const hit = launcherSpriteCache.get(key);
  if (hit) return hit;
  const basePxPerWorld = 32;
  const cssW = Math.ceil(basePxPerWorld * 2.8);
  const cssH = Math.ceil(basePxPerWorld * 2.4);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(cssW * dpr);
  canvas.height = Math.ceil(cssH * dpr);
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawLauncher(g, weaponId, cssW / 2, cssH / 2, 0, basePxPerWorld, 0, blood);
  if (launcherSpriteCache.size >= 36) launcherSpriteCache.clear();
  const entry: CachedCharSprite = { canvas, baseH: basePxPerWorld, cssW, cssH };
  launcherSpriteCache.set(key, entry);
  return entry;
}

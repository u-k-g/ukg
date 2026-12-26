// Screen-space HUD, Picture-in-Picture shooter cam, banners and world prompts.

import {
  CHAR_IDS,
  CHARACTERS,
  MAX_TURN_TIME,
  TEAM_COLORS,
  TEAM_DARK,
  TEAM_LIGHT,
  TEAM_NAMES,
  clamp as clampProto,
  modePennant,
  type SnapshotMsg,
} from "../protocol";
import {
  clamp,
  easeOutBack,
  fillCircle,
  fillPoly,
  fillRoundRect,
  measureTextWidth,
  rgba,
  strokeLine,
  type ViewTransform,
} from "./common";
import {
  drawCharacter,
  drawCharacterCached,
  drawHeadPortrait,
  drawLauncher,
  drawSkull,
} from "./characters";
import { drawStar } from "./common";
import {
  clearBloodHudCaches,
  drawBloodAimAndTraj,
  drawBloodAimAndTrajBin,
  drawBloodHud,
  drawBloodWorldPrompts,
} from "./blood-hud";
import { compactHudLayout, compactPipBox, hudTopInset, isCompactHudWidth } from "./hud-layout";
import {
  layoutTrajectory,
  layoutTrajectoryBin,
  trajectoryDotOutline,
  trajectoryDotRadius,
} from "./trajectory";
import type { LiveFrame } from "../frame-state";

type Ctx = CanvasRenderingContext2D;

export const BANGERS = 'Bangers, "Arial Black", Impact, sans-serif';
export const SANS = '"Trebuchet MS", "Segoe UI", system-ui, sans-serif';

function teamSideLeft(team: number, sidesFlipped: boolean): boolean {
  const whiteLeft = !sidesFlipped;
  return team === 0 ? whiteLeft : !whiteLeft;
}

function teamOnColor(team: number): string {
  return team === 0 ? "#232a33" : "#ffffff";
}

function teamChars(
  snap: SnapshotMsg,
  team: number,
): Array<{ charId: string; alive: boolean; active: boolean }> {
  const t = snap.teams?.find((x) => Number(x.team) === team) ?? snap.teams?.[team];
  return t?.chars ?? [];
}

function teamPlayerName(snap: SnapshotMsg, team: number): string {
  const t = snap.teams?.find((x) => Number(x.team) === team) ?? snap.teams?.[team];
  const name = t?.playerName;
  if (name && String(name).trim()) return String(name).trim();
  return team === 0 ? TEAM_NAMES[0]! : TEAM_NAMES[1]!;
}

function activeCharIndex(snap: SnapshotMsg): number {
  const teams = snap.teams ?? [];
  for (const t of teams) {
    if (Number(t.team) !== Number(snap.activeTeam ?? 0)) continue;
    for (const c of t.chars) {
      if (c.active) return Math.max(0, CHAR_IDS.indexOf(c.charId));
    }
  }
  if (snap.activeCharId) return Math.max(0, CHAR_IDS.indexOf(snap.activeCharId));
  return 0;
}

export function drawHud(
  ctx: Ctx,
  w: number,
  h: number,
  snap: SnapshotMsg,
  time: number,
  blood = false,
  weaponCalloutAlpha = 1,
  isDragging = false,
): void {
  if (blood) {
    drawBloodHud(ctx, w, h, snap, time, weaponCalloutAlpha, isDragging);
    return;
  }
  if (isCompactHudWidth(w)) {
    drawCompactHud(ctx, w, h, snap, time, weaponCalloutAlpha, isDragging);
    return;
  }
  const k = clamp(Math.min(w / 1920, h / 1080), 0.58, 1.3);
  const y0 = 14 * k;
  const flipped = Boolean(snap.sidesFlipped);
  const scoreA = snap.scoreA ?? 0;
  const scoreB = snap.scoreB ?? 0;
  const activeTeam = Number(snap.activeTeam ?? 0) === 1 ? 1 : 0;
  const timer = clamp(Number(snap.timer ?? 0), 0, MAX_TURN_TIME);

  ctx.save();
  ctx.textBaseline = "middle";

  // ---------- Team ribbons + 6 badges ----------
  const innerLeft = w * 0.5 - 178 * k;
  const ribbonTop = y0 + 2 * k;
  const ribbonH = 82 * k;
  for (const team of [0, 1] as const) {
    const left = teamSideLeft(team, flipped);
    const color = TEAM_COLORS[team]!;
    const dark = TEAM_DARK[team]!;
    const inner = innerLeft;
    const pts: Array<[number, number]> = left
      ? [
          [0, ribbonTop + 4 * k],
          [inner + 24 * k, ribbonTop + 20 * k],
          [inner - 4 * k, ribbonTop + ribbonH - 4 * k],
          [0, ribbonTop + ribbonH - 20 * k],
        ]
      : [
          [w, ribbonTop + 4 * k],
          [w - inner - 24 * k, ribbonTop + 20 * k],
          [w - inner + 4 * k, ribbonTop + ribbonH - 4 * k],
          [w, ribbonTop + ribbonH - 20 * k],
        ];
    // Shadow lip.
    ctx.save();
    ctx.translate(0, 5 * k);
    fillPoly(ctx, pts, rgba("#182018", 0.22));
    ctx.restore();
    fillPoly(ctx, pts, color);
    // Dark ink outline keeps the White team ribbon legible on the sky.
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let pi = 1; pi < pts.length; pi++) ctx.lineTo(pts[pi]![0], pts[pi]![1]);
    ctx.closePath();
    ctx.strokeStyle = "#1d2a33";
    ctx.lineWidth = 3 * k;
    ctx.stroke();
    ctx.restore();
    // Top sheen and bottom lip.
    const sheen: Array<[number, number]> = left
      ? [
          [0, ribbonTop + 4 * k],
          [inner + 24 * k, ribbonTop + 20 * k],
          [inner + 20 * k, ribbonTop + 29 * k],
          [0, ribbonTop + 13 * k],
        ]
      : [
          [w, ribbonTop + 4 * k],
          [w - inner - 24 * k, ribbonTop + 20 * k],
          [w - inner - 20 * k, ribbonTop + 29 * k],
          [w, ribbonTop + 13 * k],
        ];
    fillPoly(ctx, sheen, "rgba(255,255,255,0.18)");
    const lip: Array<[number, number]> = left
      ? [
          [0, ribbonTop + ribbonH - 26 * k],
          [inner + 6 * k, ribbonTop + ribbonH - 10 * k],
          [inner - 4 * k, ribbonTop + ribbonH - 4 * k],
          [0, ribbonTop + ribbonH - 20 * k],
        ]
      : [
          [w, ribbonTop + ribbonH - 26 * k],
          [w - inner - 6 * k, ribbonTop + ribbonH - 10 * k],
          [w - inner + 4 * k, ribbonTop + ribbonH - 4 * k],
          [w, ribbonTop + ribbonH - 20 * k],
        ];
    fillPoly(ctx, lip, dark);

    const chars = teamChars(snap, team);
    const badgeY = ribbonTop + 43 * k;
    const badgeR = 24 * k;
    // Outer team label block.
    const labelX = left ? 26 * k : w - 26 * k;
    ctx.textAlign = left ? "left" : "right";
    ctx.font = `${Math.round(28 * k)}px ${BANGERS}`;
    ctx.fillStyle = teamOnColor(team);
    ctx.fillText(TEAM_NAMES[team]!.toUpperCase(), labelX, badgeY - 15 * k);
    const aliveCount = chars.filter((c) => c.alive).length;
    ctx.font = `700 ${Math.round(13 * k)}px ${SANS}`;
    ctx.fillStyle = team === 0 ? "rgba(35,42,51,0.82)" : "rgba(255,255,255,0.9)";
    ctx.fillText(`${aliveCount} STANDING`, labelX, badgeY + 7 * k);

    const badgeStart = 166 * k;
    const badgeStep = Math.min(
      70 * k,
      Math.max(badgeR * 2 + 2 * k, (inner - badgeStart - badgeR - 8 * k) / 5),
    );
    for (let j = 0; j < 6; j++) {
      const c = chars[j];
      const bx = left ? badgeStart + j * badgeStep : w - badgeStart - j * badgeStep;
      const by = badgeY;
      if (!c) {
        // Empty slot: subtle translucent ring.
        ctx.beginPath();
        ctx.arc(bx, by, badgeR, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(0,0,0,0.14)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 2 * k;
        ctx.stroke();
        continue;
      }
      if (!c.alive) {
        fillCircle(ctx, bx, by, badgeR, "#14171d");
        ctx.beginPath();
        ctx.arc(bx, by, badgeR - 1.5 * k, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,255,255,0.22)";
        ctx.lineWidth = 2 * k;
        ctx.stroke();
        drawSkull(ctx, bx, by + 1 * k, badgeR * 0.66, "#f4f4ef");
        continue;
      }
      const charIdx = Math.max(0, CHAR_IDS.indexOf(c.charId));
      if (c.active) {
        const pulse = 1 + Math.sin(time * 4.2) * 0.035;
        ctx.beginPath();
        ctx.arc(bx, by, (badgeR + 8 * k) * pulse, 0, Math.PI * 2);
        ctx.fillStyle = rgba("#ffcc01", 0.28);
        ctx.fill();
        fillCircle(ctx, bx, by, badgeR + 4.5 * k, "#ffcc01");
        drawHeadPortrait(ctx, charIdx, bx, by, badgeR, {
          bg: TEAM_LIGHT[team]!,
          ring: "#fff8d0",
          ringWidth: 2.2 * k,
          time,
        });
      } else {
        fillCircle(ctx, bx, by, badgeR + 2.5 * k, "rgba(255,255,255,0.92)");
        drawHeadPortrait(ctx, charIdx, bx, by, badgeR, {
          bg: TEAM_LIGHT[team]!,
          time,
        });
      }
    }

    // Both player names below the team ribbons: active in team color, opponent dark.
    const pname = teamPlayerName(snap, team).toUpperCase().slice(0, 16);
    const nameSize = Math.round(clamp(21 * k, 14, 28));
    const nameFont = `${nameSize}px ${BANGERS}`;
    ctx.save();
    ctx.textAlign = left ? "left" : "right";
    ctx.lineJoin = "round";
    const nx = left ? 24 * k : w - 24 * k;
    const ny = ribbonTop + ribbonH + 13 * k;
    ctx.font = nameFont;
    const maxNameW = Math.max(90 * k, Math.min(inner - 40 * k, w * 0.2));
    let shownName = pname;
    while (shownName.length > 1 && measureTextWidth(ctx, nameFont, shownName) > maxNameW) {
      shownName = shownName.slice(0, -1);
    }
    if (team === activeTeam) {
      ctx.lineWidth = 5 * k;
      ctx.strokeStyle = "#1d2a33";
      ctx.strokeText(shownName, nx, ny);
      ctx.fillStyle = color;
      ctx.fillText(shownName, nx, ny);
    } else {
      ctx.lineWidth = 4 * k;
      ctx.strokeStyle = "rgba(255,250,240,0.88)";
      ctx.strokeText(shownName, nx, ny);
      ctx.fillStyle = "#232a33";
      ctx.fillText(shownName, nx, ny);
    }
    ctx.restore();
  }

  // ---------- Center pennant: series, score, wide timer bar ----------
  const cx = w / 2;
  const top = y0;
  const pennantPts: Array<[number, number]> = [
    [cx - 150 * k, top],
    [cx + 150 * k, top],
    [cx + 128 * k, top + 92 * k],
    [cx - 128 * k, top + 92 * k],
  ];
  ctx.save();
  ctx.translate(0, 6 * k);
  fillPoly(ctx, pennantPts, "rgba(16,24,32,0.2)");
  ctx.restore();
  fillPoly(ctx, pennantPts, "#ffffff");
  // Tiny colored piping top corners.
  fillPoly(
    ctx,
    [
      [cx - 150 * k, top],
      [cx - 132 * k, top],
      [cx - 115 * k, top + 9 * k],
      [cx - 150 * k, top + 9 * k],
    ],
    TEAM_COLORS[0]!,
  );
  fillPoly(
    ctx,
    [
      [cx + 150 * k, top],
      [cx + 132 * k, top],
      [cx + 115 * k, top + 9 * k],
      [cx + 150 * k, top + 9 * k],
    ],
    TEAM_COLORS[1]!,
  );

  ctx.textAlign = "center";
  ctx.font = `${Math.round(19 * k)}px ${BANGERS}`;
  ctx.fillStyle = "#465361";
  ctx.fillText(modePennant(String(snap.mode ?? "bo5")), cx, top + 27 * k);

  // Score.
  const scoreY = top + 62 * k;
  ctx.font = `${Math.round(46 * k)}px ${BANGERS}`;
  ctx.lineJoin = "round";
  ctx.lineWidth = 6 * k;
  ctx.strokeStyle = "#1d2a33";
  ctx.textAlign = "right";
  ctx.strokeText(String(scoreA), cx - 20 * k, scoreY);
  ctx.fillStyle = TEAM_COLORS[0]!;
  ctx.fillText(String(scoreA), cx - 20 * k, scoreY);
  ctx.textAlign = "center";
  ctx.fillStyle = "#2b3540";
  ctx.fillText("-", cx, scoreY - 1 * k);
  ctx.textAlign = "left";
  ctx.strokeText(String(scoreB), cx + 20 * k, scoreY);
  ctx.fillStyle = TEAM_COLORS[1]!;
  ctx.fillText(String(scoreB), cx + 20 * k, scoreY);

  // Wide timer bar (>=40% width) with clean white outline and fret caps.
  const barW = Math.max(w * 0.42, Math.min(w * 0.56, 560 * k));
  const barH = Math.max(9, 14 * k);
  const barX = cx - barW / 2;
  const barY = top + 106 * k;
  fillRoundRect(
    ctx,
    barX - 5 * k,
    barY - 5 * k,
    barW + 10 * k,
    barH + 10 * k,
    barH / 2 + 5 * k,
    "#1d2a33",
  );
  fillRoundRect(
    ctx,
    barX - 2 * k,
    barY - 2 * k,
    barW + 4 * k,
    barH + 4 * k,
    barH / 2 + 2 * k,
    "#ffffff",
  );
  fillRoundRect(ctx, barX, barY, barW, barH, barH / 2, "rgba(35,42,51,0.18)");
  const frac = clamp(timer / MAX_TURN_TIME, 0, 1);
  if (frac > 0.01) {
    const fillW = Math.max(barH, barW * frac);
    fillRoundRect(ctx, barX, barY, fillW, barH, barH / 2, TEAM_COLORS[activeTeam]!);
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.95)";
    ctx.lineWidth = 2 * k;
    ctx.strokeRect(barX + 1 * k, barY + 1 * k, fillW - 2 * k, barH - 2 * k);
    ctx.restore();
  }
  // Fret caps at both ends of the timer bar.
  for (const side of [-1, 1] as const) {
    const capX = side < 0 ? barX - 13 * k : barX + barW + 13 * k;
    ctx.save();
    fillRoundRect(ctx, capX - 7 * k, barY - 4 * k, 14 * k, barH + 8 * k, 3 * k, "#1d2a33");
    ctx.strokeStyle = "#fffaf0";
    ctx.lineWidth = 2 * k;
    ctx.beginPath();
    ctx.moveTo(capX - 3 * k, barY + barH + 2 * k);
    ctx.lineTo(capX - 3 * k, barY - 2 * k);
    ctx.lineTo(capX + 3 * k, barY - 2 * k);
    ctx.lineTo(capX + 3 * k, barY + barH * 0.35);
    ctx.lineTo(capX - 1 * k, barY + barH * 0.35);
    ctx.stroke();
    ctx.restore();
  }
  // Timer badge attached to the bar center; digit in active team color.
  const badgeR = 25 * k;
  const badgeY = barY + barH / 2;
  fillCircle(ctx, cx, badgeY + 3 * k, badgeR + 4 * k, "rgba(16,24,32,0.25)");
  fillCircle(ctx, cx, badgeY, badgeR + 4 * k, "#1d2a33");
  fillCircle(ctx, cx, badgeY, badgeR, activeTeam === 0 ? "#1d2a33" : "#fff7e6");
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, badgeY, badgeR - 2.5 * k, 0, Math.PI * 2);
  ctx.strokeStyle = activeTeam === 0 ? "#fffaf0" : TEAM_COLORS[1]!;
  ctx.lineWidth = 2.5 * k;
  ctx.stroke();
  ctx.restore();
  const timerInt = Math.max(0, Math.ceil(timer - 0.001));
  ctx.textAlign = "center";
  ctx.font = `${Math.round(31 * k)}px ${BANGERS}`;
  ctx.fillStyle = TEAM_COLORS[activeTeam]!;
  ctx.fillText(String(timerInt), cx, badgeY + 1 * k);

  ctx.restore();

  const isEndPhase = snap.phase === "roundEnd" || snap.phase === "matchEnd";

  // ---------- Picture-in-Picture shooter cam (independent of callout timer) ----------
  if (!isEndPhase && snap.cam?.pip) {
    drawPip(ctx, w, h, k, snap, time, activeTeam, flipped);
  }

  // ---------- Banners / tutorial / countdown / trigger hint ----------
  ctx.save();
  ctx.textBaseline = "middle";
  const banner = !isEndPhase ? snap.banner : null;
  if (banner && banner.title) {
    drawBannerCard(
      ctx,
      w,
      k,
      banner.title,
      banner.sub ?? "",
      String(banner.kind ?? "info"),
      activeTeam,
    );
  }
  if (!isEndPhase && snap.tutorialTitle && (!banner || !banner.title)) {
    drawTutorialCard(ctx, w, h, k, snap.tutorialTitle, snap.tutorialText ?? "", false);
  } else if (!isEndPhase && snap.tutorialTitle) {
    drawTutorialCard(ctx, w, h, k, snap.tutorialTitle, snap.tutorialText ?? "", true);
  }
  if (!isEndPhase && snap.phase === "aim" && snap.weaponName && weaponCalloutAlpha > 0.01) {
    const hasTurn = Boolean(banner && banner.title && banner.kind === "turn");
    const hasCard = Boolean(banner && banner.title && banner.kind !== "turn");
    const calloutTop = hasTurn
      ? 166 * k + 60 * k + 16 * k
      : hasCard
        ? 172 * k + (banner?.sub ? 112 * k : 84 * k) + 16 * k
        : snap.tutorialTitle
          ? 268 * k
          : 208 * k;
    drawWeaponCallout(
      ctx,
      w,
      calloutTop,
      String(snap.weaponName),
      activeTeam,
      weaponCalloutAlpha,
      k,
    );
  }
  if (!isEndPhase && snap.triggerHint) {
    const pulse = 1 + Math.sin(time * 9) * 0.03;
    const text = "TAP!";
    const tw = measureTextWidth(ctx, `${Math.round(27 * k)}px ${BANGERS}`, text);
    const bw = tw + 56 * k;
    const bh = 46 * k;
    const bx = cx - bw / 2;
    const by = h - 58 * k - bh / 2;
    ctx.save();
    ctx.translate(cx, by + bh / 2);
    ctx.scale(pulse, pulse);
    ctx.translate(-cx, -(by + bh / 2));
    fillRoundRect(ctx, bx + 3 * k, by + 4 * k, bw, bh, 23 * k, "rgba(0,0,0,0.28)");
    fillRoundRect(ctx, bx, by, bw, bh, 23 * k, "#232a33f2");
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffcc01";
    ctx.fillText(text, cx, by + bh / 2 + 1 * k);
    ctx.restore();
  } else if (
    !isEndPhase &&
    snap.phase === "aim" &&
    !snap.paused &&
    !snap.activeAim?.visible &&
    !isDragging
  ) {
    const text = "PULL BACK";
    const tw = measureTextWidth(ctx, `700 ${Math.round(13 * k)}px ${SANS}`, text);
    const py = h - 52 * k;
    fillRoundRect(ctx, cx - tw / 2 - 18 * k, py, tw + 36 * k, 26 * k, 13 * k, "rgba(35,42,51,0.5)");
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.fillText(text, cx, py + 13 * k);
  }
  ctx.restore();

  // ---------- Countdown overlay ----------
  if (!isEndPhase && snap.phase === "countdown" && (snap.countdown ?? 0) > 0) {
    drawCountdown(ctx, w, h, k, snap, time);
  }

  if (snap.paused) {
    ctx.save();
    ctx.fillStyle = "rgba(16,24,32,0.45)";
    ctx.fillRect(0, 0, w, h);
    const text = "PAUSED";
    ctx.font = `${Math.round(110 * k)}px ${BANGERS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#1b2229";
    ctx.lineWidth = 14 * k;
    ctx.strokeText(text, w / 2, h / 2);
    ctx.fillStyle = "#ffcc01";
    ctx.fillText(text, w / 2, h / 2);
    ctx.restore();
  }
  void clampProto;
}

function drawTurnRibbon(
  ctx: Ctx,
  w: number,
  y: number,
  h: number,
  k: number,
  title: string,
  activeTeam: number,
): void {
  const bg = TEAM_COLORS[activeTeam]!;
  const fg = teamOnColor(activeTeam);
  const trim = activeTeam === 0 ? "#232a33" : "#fffaf0";
  ctx.save();
  ctx.fillStyle = "rgba(16,24,32,0.28)";
  ctx.fillRect(0, y + 4 * k, w, h);
  ctx.fillStyle = "#1d2a33";
  ctx.fillRect(0, y + 3 * k, w, h);
  ctx.fillStyle = bg;
  ctx.fillRect(0, y, w, h);
  // Fret/stripe bands along top and bottom edges.
  ctx.fillStyle = trim;
  ctx.fillRect(0, y + 5 * k, w, 3 * k);
  ctx.fillRect(0, y + h - 8 * k, w, 3 * k);
  const step = Math.max(18 * k, 26 * k);
  for (let x = -step; x < w + step; x += step) {
    ctx.fillRect(x, y + 1 * k, step * 0.42, 3 * k);
    ctx.fillRect(x + step * 0.5, y + h - 4 * k, step * 0.42, 3 * k);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let size = Math.round(Math.min(44 * k, Math.max(22, h * 0.62)));
  ctx.font = `${size}px ${BANGERS}`;
  const maxW = Math.max(120, w - 36);
  while (size > 14 && measureTextWidth(ctx, `${size}px ${BANGERS}`, title) > maxW) {
    size -= 2;
    ctx.font = `${size}px ${BANGERS}`;
  }
  ctx.lineJoin = "round";
  ctx.lineWidth = 5 * k;
  ctx.strokeStyle = activeTeam === 0 ? "#fffaf0" : "#1d2a33";
  ctx.strokeText(title, w / 2, y + h / 2 + 1 * k);
  ctx.fillStyle = fg;
  ctx.fillText(title, w / 2, y + h / 2 + 1 * k);
  ctx.restore();
}

function drawWeaponCallout(
  ctx: Ctx,
  w: number,
  topY: number,
  weaponName: string,
  activeTeam: number,
  alpha: number,
  k: number,
): void {
  const label = weaponName.toUpperCase();
  if (!label || alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha *= clamp(alpha, 0, 1);
  const maxW = Math.max(160, w * 0.55);
  let size = Math.round(30 * k);
  const fontFor = (sz: number) => `italic ${sz}px ${BANGERS}`;
  while (size > 14 && measureTextWidth(ctx, fontFor(size), label) > maxW - 64 * k) {
    size -= 2;
  }
  const tw = measureTextWidth(ctx, fontFor(size), label);
  const bw = Math.min(maxW, Math.max(190 * k, tw + 64 * k));
  const bh = 42 * k;
  const bx = (w - bw) / 2;
  fillRoundRect(ctx, bx + 3 * k, topY + 4 * k, bw, bh, 10 * k, "rgba(0,0,0,0.24)");
  fillRoundRect(ctx, bx - 2 * k, topY - 2 * k, bw + 4 * k, bh + 4 * k, 11 * k, "#1d2a33");
  fillRoundRect(ctx, bx, topY, bw, bh, 9 * k, "#fff7e6");
  fillRoundRect(
    ctx,
    bx + 8 * k,
    topY + 7 * k,
    7 * k,
    bh - 14 * k,
    3.5 * k,
    TEAM_COLORS[activeTeam]!,
  );
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = fontFor(size);
  ctx.fillStyle = activeTeam === 1 ? "#8e1322" : "#232a33";
  ctx.fillText(label, w / 2 + 2 * k, topY + bh / 2 + 1 * k, bw - 40 * k);
  ctx.restore();
}

function drawBannerCard(
  ctx: Ctx,
  w: number,
  k: number,
  title: string,
  sub: string,
  kind: string,
  activeTeam: number,
): void {
  if (kind === "turn") {
    drawTurnRibbon(ctx, w, 166 * k, 60 * k, k, title, activeTeam);
    return;
  }
  const titleSize = 42 * k;
  const subSize = 20 * k;
  const tw = measureTextWidth(ctx, `${Math.round(titleSize)}px ${BANGERS}`, title);
  let sw = 0;
  if (sub) {
    sw = measureTextWidth(ctx, `700 ${Math.round(subSize)}px ${SANS}`, sub);
  }
  const bw = Math.max(300 * k, Math.max(tw, sw) + 110 * k);
  const bh = sub ? 112 * k : 84 * k;
  const bx = w / 2 - bw / 2;
  const by = 172 * k;
  let bg = "#fff7e6";
  let fg = "#232a33";
  let subFg = "#4a5866";
  let accent = TEAM_COLORS[activeTeam]!;
  if (kind === "winner") {
    const winnerTeam = /^\s*White\b/i.test(title) ? 0 : /^\s*Red\b/i.test(title) ? 1 : activeTeam;
    bg = TEAM_COLORS[winnerTeam]!;
    fg = teamOnColor(winnerTeam);
    subFg = winnerTeam === 0 ? "#3b4a58" : "rgba(255,255,255,0.92)";
    accent = winnerTeam === 0 ? "#232a33" : "#ffffff";
  } else if (kind === "powerup") {
    bg = TEAM_COLORS[activeTeam]!;
    fg = teamOnColor(activeTeam);
    subFg = activeTeam === 0 ? "#3b4a58" : "rgba(255,255,255,0.92)";
    accent = activeTeam === 0 ? "#232a33" : "rgba(255,255,255,0.9)";
  }
  fillRoundRect(ctx, bx + 5 * k, by + 6 * k, bw, bh, 18 * k, "rgba(0,0,0,0.2)");
  fillRoundRect(ctx, bx - 3 * k, by - 3 * k, bw + 6 * k, bh + 6 * k, 20 * k, "#1d2a33");
  fillRoundRect(ctx, bx, by, bw, bh, 18 * k, bg);
  // Accent stripe.
  fillRoundRect(ctx, bx + 14 * k, by + 16 * k, 10 * k, bh - 32 * k, 5 * k, accent);
  // Decorative stars for winners.
  if (kind === "winner") {
    const starCol = /^\s*White\b/i.test(title) ? "#d21f33" : "#ffffff";
    drawStar(ctx, bx + bw - 46 * k, by + 28 * k, 16 * k, 7 * k, 5, starCol);
    drawStar(ctx, bx + 56 * k, by + bh - 26 * k, 12 * k, 5 * k, 5, starCol);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `${Math.round(titleSize)}px ${BANGERS}`;
  ctx.fillStyle = fg;
  ctx.fillText(title, w / 2, by + (sub ? 44 * k : bh / 2 + 2 * k));
  if (sub) {
    ctx.font = `700 ${Math.round(subSize)}px ${SANS}`;
    ctx.fillStyle = subFg;
    ctx.fillText(sub, w / 2, by + 82 * k);
  }
}

function drawTutorialCard(
  ctx: Ctx,
  w: number,
  h: number,
  k: number,
  title: string,
  text: string,
  compact: boolean,
): void {
  const bw = 520 * k;
  const bh = 66 * k;
  const bx = w / 2 - bw / 2;
  const by = compact ? h - 122 * k : 190 * k;
  fillRoundRect(ctx, bx + 3 * k, by + 4 * k, bw, bh, 14 * k, "rgba(0,0,0,0.18)");
  fillRoundRect(ctx, bx, by, bw, bh, 14 * k, "#fff7e6");
  fillRoundRect(ctx, bx, by + 12 * k, 8 * k, bh - 24 * k, 4 * k, "#e2a62c");
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `${Math.round(22 * k)}px ${BANGERS}`;
  ctx.fillStyle = "#232a33";
  ctx.fillText(title, w / 2, by + 22 * k);
  ctx.font = `700 ${Math.round(14 * k)}px ${SANS}`;
  ctx.fillStyle = "#4a5866";
  ctx.fillText(text, w / 2, by + 45 * k);
}

function drawCountdown(
  ctx: Ctx,
  w: number,
  h: number,
  k: number,
  snap: SnapshotMsg,
  time: number,
): void {
  const countdown = Number(snap.countdown ?? 0);
  const round = Number(snap.round ?? 1);
  const num = Math.max(1, Math.ceil(countdown));
  const frac = countdown - Math.floor(countdown);
  const pop = 0.85 + 0.25 * (1 - easeOutBack(1 - frac));
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  const cx = w / 2;
  const cy = h * 0.36;
  // Round title.
  ctx.font = `${Math.round(86 * k)}px ${BANGERS}`;
  ctx.strokeStyle = "#1d2a33";
  ctx.lineWidth = 12 * k;
  ctx.strokeText(`ROUND ${round}`, cx, cy - 64 * k);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(`ROUND ${round}`, cx, cy - 64 * k);
  // Countdown number with pulse.
  ctx.save();
  ctx.translate(cx, cy + 36 * k);
  ctx.scale(pop, pop);
  ctx.font = `${Math.round(150 * k)}px ${BANGERS}`;
  ctx.strokeStyle = "#1d2a33";
  ctx.lineWidth = 18 * k;
  ctx.strokeText(String(num), 0, 0);
  ctx.fillStyle = "#ffcc01";
  ctx.fillText(String(num), 0, 0);
  ctx.restore();
  ctx.restore();
  void time;
}

export interface PipBox {
  x: number;
  y: number;
  width: number;
  height: number;
  k: number;
}

const normalPipBgCache = new Map<string, HTMLCanvasElement>();

function hudDpr(): number {
  try {
    return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  } catch {
    return 1;
  }
}

export function clearHudCaches(): void {
  normalPipBgCache.clear();
  clearBloodHudCaches();
}

function getNormalPipBg(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const dpr = hudDpr();
  const key = `${w}|${h}|${dpr}`;
  const hit = normalPipBgCache.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(w * dpr));
  canvas.height = Math.max(1, Math.ceil(h * dpr));
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, "#aee3fb");
  sky.addColorStop(0.7, "#e2f6ff");
  sky.addColorStop(1, "#bfe6a6");
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  fillCircle(g, w * 0.78, h * 0.22, h * 0.14, "#ffe066");
  g.fillStyle = "#8ac368";
  g.fillRect(0, h * 0.83, w, h * 0.17);
  g.fillStyle = "#7fc45a";
  g.fillRect(0, h * 0.88, w, h * 0.04);
  fillCircle(g, w * 0.14, h * 0.3, h * 0.14, "rgba(255,255,255,0.8)");
  fillCircle(g, w * 0.2, h * 0.28, h * 0.11, "rgba(255,255,255,0.8)");
  if (normalPipBgCache.size >= 8) normalPipBgCache.clear();
  normalPipBgCache.set(key, canvas);
  return canvas;
}

function drawPip(
  ctx: Ctx,
  w: number,
  h: number,
  baseK: number,
  snap: SnapshotMsg,
  time: number,
  activeTeam: number,
  flipped: boolean,
  box?: PipBox,
): void {
  const k = box?.k ?? baseK;
  const width = box?.width ?? clamp(Math.min(w * 0.175, h * 0.44), 148, 400);
  const height = box?.height ?? Math.round(width * 0.6);
  const signH = Math.round(clamp(width * 0.16, 22, 42));
  const left = teamSideLeft(activeTeam, flipped);
  const x = box?.x ?? (left ? 22 * k : w - width - 22 * k);
  const y = box?.y ?? 148 * k;
  const teamColor = TEAM_COLORS[activeTeam]!;
  ctx.save();
  // Frame shadow and white backing.
  fillRoundRect(ctx, x + 4 * k, y + 5 * k, width, height + signH, 14 * k, "rgba(0,0,0,0.22)");
  fillRoundRect(ctx, x - 8 * k, y - 8 * k, width + 16 * k, height + 16 * k, 16 * k, "#1d2a33");
  fillRoundRect(ctx, x - 5 * k, y - 5 * k, width + 10 * k, height + 10 * k, 14 * k, teamColor);
  // Inset clip.
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  const bg = getNormalPipBg(width, height);
  if (bg) {
    ctx.drawImage(bg, x, y, width, height);
  } else {
    const sky = ctx.createLinearGradient(0, y, 0, y + height);
    sky.addColorStop(0, "#aee3fb");
    sky.addColorStop(0.7, "#e2f6ff");
    sky.addColorStop(1, "#bfe6a6");
    ctx.fillStyle = sky;
    ctx.fillRect(x, y, width, height);
    fillCircle(ctx, x + width * 0.78, y + height * 0.22, height * 0.14, "#ffe066");
    ctx.fillStyle = "#8ac368";
    ctx.fillRect(x, y + height * 0.83, width, height * 0.17);
    ctx.fillStyle = "#7fc45a";
    ctx.fillRect(x, y + height * 0.88, width, height * 0.04);
    fillCircle(ctx, x + width * 0.14, y + height * 0.3, height * 0.14, "rgba(255,255,255,0.8)");
    fillCircle(ctx, x + width * 0.2, y + height * 0.28, height * 0.11, "rgba(255,255,255,0.8)");
  }

  const aim = snap.activeAim;
  const aimAngle = aim && aim.visible ? Number(aim.angle) : activeTeam === 0 ? 45 : 135;
  const aimRad = (aimAngle * Math.PI) / 180;
  const facing = Math.cos(aimRad) >= 0 ? 1 : -1;
  const charIdx = activeCharIndex(snap);
  const charH = height * 1.04;
  const charUnit = charH / 2;
  const charX = facing >= 0 ? x + width * 0.3 : x + width * 0.7;
  const charY = y + height * 0.61;
  const handX = charX + facing * charUnit * 0.56;
  const handY = charY + charUnit * 0.02;
  const launcherX = handX + Math.cos(aimRad) * height * 0.04;
  const launcherY = handY - Math.sin(aimRad) * height * 0.03;
  // Dotted arc hint from launcher muzzle toward reticle.
  const ox = launcherX + Math.cos(aimRad) * height * 0.22;
  const oy = launcherY - Math.sin(aimRad) * height * 0.18;
  const tx = facing >= 0 ? x + width * 0.83 : x + width * 0.17;
  const ty = y + height * 0.31;
  for (let i = 1; i <= 6; i++) {
    const u = i / 6;
    const px = ox + (tx - ox) * u;
    const py = oy + (ty - oy) * u - Math.sin(u * Math.PI) * height * 0.11;
    ctx.beginPath();
    ctx.arc(px, py, 3.6 * k, 0, Math.PI * 2);
    ctx.fillStyle = i % 2 === 0 ? "#ffffff" : "#ffcc01";
    ctx.fill();
  }
  // Draw the neighbor big (using cached sprite when within crisp scale).
  drawCharacterCached(ctx, charIdx, {
    x: charX,
    y: charY,
    heightWorld: 2.0,
    pxPerWorld: charUnit,
    angleDeg: 0,
    facing,
    stateIndex: 1,
    time,
    lookAngleDeg: aimAngle,
    team: activeTeam,
  });
  void drawCharacter;
  // Launcher prop gripped in the character's aiming hand.
  drawLauncher(
    ctx,
    String(snap.weaponId ?? "flamingo"),
    launcherX,
    launcherY,
    aimAngle,
    height / 4.8,
    time,
  );
  // Target reticle.
  const pulse = 1 + Math.sin(time * 5) * 0.08;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 3 * k;
  ctx.beginPath();
  ctx.arc(tx, ty, 16 * k * pulse, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = "#e2453c";
  ctx.lineWidth = 2.5 * k;
  ctx.beginPath();
  ctx.arc(tx, ty, 10 * k * pulse, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = "#e2453c";
  ctx.beginPath();
  ctx.arc(tx, ty, 3.4 * k, 0, Math.PI * 2);
  ctx.fill();
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    strokeLine(
      ctx,
      tx + dx * 12 * k * pulse,
      ty + dy * 12 * k * pulse,
      tx + dx * 23 * k * pulse,
      ty + dy * 23 * k * pulse,
      "#ffffff",
      3 * k,
    );
  }
  // Active player name tag inside desktop PiP only (compact PiP skips cramped tag).
  if (width >= 150) {
    const name = String(snap.activePlayerName ?? "PLAYER")
      .toUpperCase()
      .slice(0, 12);
    const pillFontSize = Math.round(clamp(height * 0.11, 11, 18));
    const pillH = Math.round(clamp(height * 0.16, 18, 26));
    const nw = Math.min(
      width * 0.54,
      measureTextWidth(ctx, `${pillFontSize}px ${BANGERS}`, name) + 20 * k,
    );
    const pillX = facing >= 0 ? x + 8 * k : x + width - nw - 8 * k;
    const pillY = y + 8 * k;
    fillRoundRect(
      ctx,
      pillX - 2.5 * k,
      pillY - 2.5 * k,
      nw + 5 * k,
      pillH + 5 * k,
      (pillH + 5 * k) / 2,
      "#1d2a33",
    );
    fillRoundRect(ctx, pillX, pillY, nw, pillH, pillH / 2, teamColor);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = teamOnColor(activeTeam);
    ctx.fillText(name, pillX + nw / 2, pillY + pillH / 2 + 0.5, nw - 10 * k);
  }
  ctx.restore();

  // Wooden fence-plank sign with weapon name.
  const sx = x - 2 * k;
  const sy = y + height - 2 * k;
  const sw = width + 4 * k;
  fillRoundRect(ctx, sx + 3 * k, sy + 4 * k, sw, signH, 8 * k, "rgba(0,0,0,0.22)");
  fillRoundRect(ctx, sx, sy, sw, signH, 8 * k, "#9a6238");
  // Plank seams & nails.
  for (let i = 1; i < 3; i++) {
    strokeLine(ctx, sx, sy + (signH * i) / 3, sx + sw, sy + (signH * i) / 3, "#7c4a28", 2.2 * k);
  }
  for (const nx of [12 * k, sw - 12 * k]) {
    fillCircle(ctx, sx + nx, sy + signH * 0.26, 2.2 * k, "#5f3a20");
    fillCircle(ctx, sx + nx, sy + signH * 0.76, 2.2 * k, "#5f3a20");
  }
  // Slight angle-cut ends.
  fillPoly(
    ctx,
    [
      [sx, sy],
      [sx + 10 * k, sy],
      [sx, sy + signH],
    ],
    "#7c4a28",
  );
  fillPoly(
    ctx,
    [
      [sx + sw, sy + signH],
      [sx + sw - 10 * k, sy + signH],
      [sx + sw, sy],
    ],
    "#7c4a28",
  );
  const wname = String(snap.weaponName ?? "").toUpperCase();
  let fontSize = Math.round(27 * k);
  let wFont = `italic ${fontSize}px ${BANGERS}`;
  while (measureTextWidth(ctx, wFont, wname) > sw - 34 * k && fontSize > 14) {
    fontSize -= 2;
    wFont = `italic ${fontSize}px ${BANGERS}`;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(40,20,8,0.6)";
  ctx.fillText(wname, sx + sw / 2 + 1.5 * k, sy + signH / 2 + 2 * k);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(wname, sx + sw / 2, sy + signH / 2 + 0.5 * k);
  ctx.restore();
}

// ---------- World-space overlays ----------

export interface LocalDrag {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cancelled: boolean;
}

export function drawAimAndTraj(
  ctx: Ctx,
  t: ViewTransform,
  snap: SnapshotMsg,
  time: number,
  localDrag?: LocalDrag | null,
  blood = false,
  cssW = 1920,
): void {
  if (blood) {
    drawBloodAimAndTraj(ctx, t, snap, time, localDrag, cssW);
    return;
  }
  const team = Number(snap.activeTeam ?? 0) === 1 ? 1 : 0;
  const color = TEAM_COLORS[team]!;
  const casing = team === 0 ? "#232a33" : "#ffffff";
  const aim = snap.activeAim;
  const traj = snap.traj ?? [];
  if (aim && aim.visible) {
    // Trajectory: solid White/Red team dots with contrasting ink/off-white
    // outline, resampled so dots never overlap on narrow viewports.
    const dotR = trajectoryDotRadius(cssW);
    const dots = layoutTrajectory(traj, t, dotR);
    if (dots.length > 0) {
      const outline = trajectoryDotOutline(dotR);
      ctx.save();
      for (const dot of dots) {
        ctx.beginPath();
        ctx.arc(dot.x, dot.y, dotR, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = casing;
        ctx.lineWidth = outline;
        ctx.stroke();
      }
      ctx.restore();
    }
    // Solid slingshot pull band opposite the shot direction, anchored at the launcher.
    const rad = (Number(aim.angle) * Math.PI) / 180;
    const originX = Number(aim.x);
    const originY = Number(aim.y);
    const len = 3.6 + clamp(Number(aim.power), 0, 1) * 6.2;
    const pullX = originX - Math.cos(rad) * len;
    const pullY = originY - Math.sin(rad) * len;
    const x0 = t.sx(originX);
    const y0 = t.sy(originY);
    const x1 = t.sx(pullX);
    const y1 = t.sy(pullY);
    const scaleK = clamp(t.scale / 14, 0.7, 1.4);
    // Single clean character-anchored slingshot band with dark + white outline.
    ctx.save();
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.strokeStyle = "#1d2a33";
    ctx.lineWidth = 11 * scaleK;
    ctx.stroke();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 8 * scaleK;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 5.4 * scaleK;
    ctx.stroke();
    ctx.restore();
    // Fork anchor ring at the launcher.
    ctx.beginPath();
    ctx.arc(x0, y0, 9 * scaleK, 0, Math.PI * 2);
    ctx.fillStyle = team === 0 ? "rgba(255,250,240,0.9)" : "rgba(255,255,255,0.78)";
    ctx.fill();
    ctx.strokeStyle = "#1d2a33";
    ctx.lineWidth = 3 * scaleK;
    ctx.stroke();
    // Pull knob at the finger end.
    const knobR = 12 * scaleK;
    fillCircle(ctx, x1, y1, knobR + 4 * scaleK, "#1d2a33");
    fillCircle(ctx, x1, y1, knobR + 2 * scaleK, "#ffffff");
    fillCircle(ctx, x1, y1, knobR, color);
    fillCircle(ctx, x1, y1, knobR * 0.42, team === 0 ? "#232a33" : "#ffffff");
  }
  void localDrag;
  void time;
}

const binTrajOut = new Float32Array(256);

export function drawAimAndTrajBin(
  ctx: Ctx,
  t: ViewTransform,
  frame: LiveFrame,
  time: number,
  localDrag?: LocalDrag | null,
  blood = false,
  cssW = 1920,
): void {
  if (!frame.aimVisible) return;
  if (blood) {
    drawBloodAimAndTrajBin(ctx, t, frame, time, localDrag, cssW);
    return;
  }
  const team = frame.activeTeam === 1 ? 1 : 0;
  const color = TEAM_COLORS[team]!;
  const casing = team === 0 ? "#232a33" : "#ffffff";
  const dotR = trajectoryDotRadius(cssW);
  const dotCount = layoutTrajectoryBin(
    frame.buf,
    frame.trajOff,
    frame.trajCount,
    t,
    dotR,
    binTrajOut,
  );
  if (dotCount > 0) {
    const outline = trajectoryDotOutline(dotR);
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = casing;
    ctx.lineWidth = outline;
    for (let i = 0; i < dotCount; i++) {
      ctx.beginPath();
      ctx.arc(binTrajOut[i * 2]!, binTrajOut[i * 2 + 1]!, dotR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
  const rad = (frame.aimAngle * Math.PI) / 180;
  const originX = frame.aimX;
  const originY = frame.aimY;
  const len = 3.6 + clamp(frame.aimPower, 0, 1) * 6.2;
  const x0 = t.sx(originX);
  const y0 = t.sy(originY);
  const x1 = t.sx(originX - Math.cos(rad) * len);
  const y1 = t.sy(originY - Math.sin(rad) * len);
  const scaleK = clamp(t.scale / 14, 0.7, 1.4);
  ctx.save();
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.strokeStyle = "#1d2a33";
  ctx.lineWidth = 11 * scaleK;
  ctx.stroke();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 8 * scaleK;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 5.4 * scaleK;
  ctx.stroke();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(x0, y0, 9 * scaleK, 0, Math.PI * 2);
  ctx.fillStyle = team === 0 ? "rgba(255,250,240,0.9)" : "rgba(255,255,255,0.78)";
  ctx.fill();
  ctx.strokeStyle = "#1d2a33";
  ctx.lineWidth = 3 * scaleK;
  ctx.stroke();
  const knobR = 12 * scaleK;
  fillCircle(ctx, x1, y1, knobR + 4 * scaleK, "#1d2a33");
  fillCircle(ctx, x1, y1, knobR + 2 * scaleK, "#ffffff");
  fillCircle(ctx, x1, y1, knobR, color);
  fillCircle(ctx, x1, y1, knobR * 0.42, team === 0 ? "#232a33" : "#ffffff");
  void localDrag;
  void time;
}

export function drawWorldPrompts(
  ctx: Ctx,
  t: ViewTransform,
  snap: SnapshotMsg,
  time: number,
  blood = false,
  cssW = 0,
  cssH = 0,
): void {
  if (blood) {
    drawBloodWorldPrompts(ctx, t, snap, time, cssW, cssH);
    return;
  }
  const scaleK = clamp(t.scale / 14, 0.72, 1.5);
  // Off-screen sky projectile indicator when a bullet rises above the top edge.
  if (cssW > 0 && cssH > 0 && Array.isArray(snap.bullets) && snap.bullets.length > 0) {
    const topEdge = hudTopInset(cssW, cssH) + 8;
    let shown = 0;
    for (const row of snap.bullets) {
      if (shown >= 4 || !Array.isArray(row) || row.length < 3) continue;
      const sx = t.sx(Number(row[1]));
      const sy = t.sy(Number(row[2]));
      if (!Number.isFinite(sx) || !Number.isFinite(sy) || sy >= topEdge - 4) continue;
      const mx = clamp(sx, 20, cssW - 20);
      const my = topEdge + 6;
      ctx.save();
      fillPoly(
        ctx,
        [
          [mx, my - 7],
          [mx + 8, my + 5],
          [mx - 8, my + 5],
        ],
        "#ffcc01",
      );
      ctx.beginPath();
      ctx.moveTo(mx, my - 7);
      ctx.lineTo(mx + 8, my + 5);
      ctx.lineTo(mx - 8, my + 5);
      ctx.closePath();
      ctx.strokeStyle = "#1d2a33";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
      shown += 1;
    }
  }
  // Demolition rig countdown numeral.
  const hz = snap.hazardTurns;
  if (hz) {
    const x = t.sx(Number(hz.x));
    const y = t.sy(Number(hz.y));
    const pulse = 1 + Math.sin(time * 6) * 0.05;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(pulse, pulse);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.font = `${Math.round(64 * scaleK)}px ${BANGERS}`;
    ctx.strokeStyle = "#2a1712";
    ctx.lineWidth = 11 * scaleK;
    ctx.strokeText(String(hz.turns), 0, 0);
    ctx.fillStyle = "#e0241c";
    ctx.fillText(String(hz.turns), 0, 0);
    ctx.font = `${Math.round(14 * scaleK)}px ${BANGERS}`;
    ctx.strokeStyle = "#2a1712";
    ctx.lineWidth = 5 * scaleK;
    ctx.strokeText("TURNS", 0, 38 * scaleK);
    ctx.fillStyle = "#fff3c2";
    ctx.fillText("TURNS", 0, 38 * scaleK);
    ctx.restore();
  }
  // Floating bounce countdown number above bullets with optional 7th element counter > 0.
  if (Array.isArray(snap.bullets) && snap.bullets.length > 0) {
    const safeTop = cssW > 0 && cssH > 0 ? hudTopInset(cssW, cssH) + 22 : 28;
    for (const row of snap.bullets) {
      if (!Array.isArray(row) || row.length < 7) continue;
      const counter = Math.round(Number(row[6]));
      if (!Number.isFinite(counter) || counter <= 0) continue;
      const rawX = t.sx(Number(row[1]));
      const rawY = t.sy(Number(row[2])) - 30 * scaleK;
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) continue;
      const cx = cssW > 0 ? clamp(rawX, 24, cssW - 24) : rawX;
      const cy = cssH > 0 ? clamp(rawY, safeTop, cssH - 36) : rawY;
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      ctx.font = `${Math.round(38 * scaleK)}px ${BANGERS}`;
      ctx.strokeStyle = "#232a33";
      ctx.lineWidth = 7 * scaleK;
      ctx.strokeText(String(counter), cx, cy);
      ctx.fillStyle = "#ff5a1f";
      ctx.fillText(String(counter), cx, cy);
      ctx.restore();
    }
  }
  // Tap prompt bouncy badge ("TAP !!" + optional remaining count), clamped inside viewport.
  const tp = snap.tapPrompt;
  if (tp) {
    const rawX = t.sx(Number(tp.x));
    const rawY = t.sy(Number(tp.y));
    const count =
      typeof tp.count === "number" && Number.isFinite(tp.count) && tp.count > 0
        ? Math.round(tp.count)
        : 0;
    const bounce = Math.abs(Math.sin(time * 6.2)) * 10 * scaleK;
    const bw = 112 * scaleK;
    const bh = count > 0 ? 78 * scaleK : 52 * scaleK;
    const safeTop = cssW > 0 && cssH > 0 ? hudTopInset(cssW, cssH) + 12 : 12;
    const x = cssW > 0 ? clamp(rawX, bw / 2 + 12, Math.max(bw / 2 + 12, cssW - bw / 2 - 12)) : rawX;
    const rawBy = rawY - bh - 20 * scaleK - bounce;
    const by = cssH > 0 ? clamp(rawBy, safeTop, Math.max(safeTop, cssH - bh - 68)) : rawBy;
    const bx = x - bw / 2;
    ctx.save();
    ctx.translate(x, by + bh + bounce * 0.35);
    ctx.rotate(Math.sin(time * 4) * 0.04);
    ctx.translate(-x, -(by + bh + bounce * 0.35));
    // Tail.
    fillPoly(
      ctx,
      [
        [x - 12 * scaleK, by + bh - 2],
        [x + 12 * scaleK, by + bh - 2],
        [x + 2 * scaleK, by + bh + 16 * scaleK],
      ],
      "#ffcc01",
    );
    fillRoundRect(ctx, bx + 4 * scaleK, by + 5 * scaleK, bw, bh, 16 * scaleK, "rgba(0,0,0,0.26)");
    fillRoundRect(
      ctx,
      bx - 2.5 * scaleK,
      by - 2.5 * scaleK,
      bw + 5 * scaleK,
      bh + 5 * scaleK,
      18 * scaleK,
      "#232a33",
    );
    fillRoundRect(ctx, bx, by, bw, bh, 16 * scaleK, "#ffcc01");
    fillRoundRect(
      ctx,
      bx + 5 * scaleK,
      by + 5 * scaleK,
      bw - 10 * scaleK,
      bh * 0.28,
      9 * scaleK,
      "rgba(255,255,255,0.32)",
    );
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.font = `${Math.round(34 * scaleK)}px ${BANGERS}`;
    ctx.fillStyle = "#232a33";
    ctx.fillText("TAP !!", x, count > 0 ? by + 25 * scaleK : by + bh / 2 + 2 * scaleK);
    if (count > 0) {
      ctx.font = `${Math.round(32 * scaleK)}px ${BANGERS}`;
      ctx.strokeStyle = "#232a33";
      ctx.lineWidth = 5 * scaleK;
      ctx.strokeText(String(count), x, by + 57 * scaleK);
      ctx.fillStyle = "#ff5a1f";
      ctx.fillText(String(count), x, by + 57 * scaleK);
    }
    ctx.restore();
  }
}

function drawCompactBannerCard(
  ctx: Ctx,
  w: number,
  topY: number,
  title: string,
  sub: string,
  kind: string,
  activeTeam: number,
): void {
  if (kind === "turn") {
    drawTurnRibbon(ctx, w, topY, 46, 0.8, title, activeTeam);
    return;
  }
  const maxTextW = Math.max(120, w - 56);
  let titleSize = clamp(w * 0.075, 20, 32);
  ctx.font = `${Math.round(titleSize)}px ${BANGERS}`;
  while (titleSize > 14 && ctx.measureText(title).width > maxTextW) {
    titleSize -= 1;
    ctx.font = `${Math.round(titleSize)}px ${BANGERS}`;
  }
  const tw = ctx.measureText(title).width;
  let subSize = clamp(w * 0.032, 10.5, 14);
  ctx.font = `700 ${Math.round(subSize)}px ${SANS}`;
  while (sub && subSize > 9 && ctx.measureText(sub).width > maxTextW) {
    subSize -= 1;
    ctx.font = `700 ${Math.round(subSize)}px ${SANS}`;
  }
  const sw = sub ? ctx.measureText(sub).width : 0;
  const bw = Math.min(w - 20, Math.max(190, Math.max(tw, sw) + 52));
  const bh = sub ? 78 : 58;
  const bx = (w - bw) / 2;
  let bg = "#fff7e6";
  let fg = "#232a33";
  let subFg = "#4a5866";
  let accent = TEAM_COLORS[activeTeam]!;
  if (kind === "winner") {
    const winnerTeam = /^\s*White\b/i.test(title) ? 0 : /^\s*Red\b/i.test(title) ? 1 : activeTeam;
    bg = TEAM_COLORS[winnerTeam]!;
    fg = teamOnColor(winnerTeam);
    subFg = winnerTeam === 0 ? "#3b4a58" : "rgba(255,255,255,0.92)";
    accent = winnerTeam === 0 ? "#232a33" : "#ffffff";
  } else if (kind === "powerup") {
    bg = TEAM_COLORS[activeTeam]!;
    fg = teamOnColor(activeTeam);
    subFg = activeTeam === 0 ? "#3b4a58" : "rgba(255,255,255,0.92)";
    accent = activeTeam === 0 ? "#232a33" : "rgba(255,255,255,0.9)";
  }
  fillRoundRect(ctx, bx + 3, topY + 4, bw, bh, 14, "rgba(0,0,0,0.2)");
  fillRoundRect(ctx, bx - 2, topY - 2, bw + 4, bh + 4, 15, "#1d2a33");
  fillRoundRect(ctx, bx, topY, bw, bh, 14, bg);
  fillRoundRect(ctx, bx + 10, topY + 12, 6, bh - 24, 3, accent);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `${Math.round(titleSize)}px ${BANGERS}`;
  ctx.fillStyle = fg;
  ctx.fillText(title, w / 2, topY + (sub ? 28 : bh / 2 + 1), bw - 34);
  if (sub) {
    ctx.font = `700 ${Math.round(subSize)}px ${SANS}`;
    ctx.fillStyle = subFg;
    ctx.fillText(sub, w / 2, topY + 55, bw - 34);
  }
}

function drawCompactTutorialCard(
  ctx: Ctx,
  w: number,
  h: number,
  topY: number,
  title: string,
  text: string,
  atBottom: boolean,
): void {
  const bw = Math.min(w - 20, 340);
  const bh = 52;
  const bx = (w - bw) / 2;
  const by = atBottom ? h - 166 : topY;
  fillRoundRect(ctx, bx + 2, by + 3, bw, bh, 12, "rgba(0,0,0,0.18)");
  fillRoundRect(ctx, bx, by, bw, bh, 12, "#fff7e6");
  fillRoundRect(ctx, bx, by + 10, 6, bh - 20, 3, "#e2a62c");
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `18px ${BANGERS}`;
  ctx.fillStyle = "#232a33";
  ctx.fillText(title, w / 2, by + 17, bw - 24);
  ctx.font = `700 11px ${SANS}`;
  ctx.fillStyle = "#4a5866";
  ctx.fillText(text, w / 2, by + 37, bw - 24);
}

function drawCompactWeaponCallout(
  ctx: Ctx,
  w: number,
  topY: number,
  weaponName: string,
  activeTeam: number,
  alpha: number,
): void {
  const label = weaponName.toUpperCase();
  if (!label || alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha *= clamp(alpha, 0, 1);
  let fontSize = 18;
  let calloutFont = `italic ${fontSize}px ${BANGERS}`;
  const maxW = Math.max(120, w - 44);
  while (fontSize > 12 && measureTextWidth(ctx, calloutFont, label) > maxW - 28) {
    fontSize -= 1;
    calloutFont = `italic ${fontSize}px ${BANGERS}`;
  }
  const tw = measureTextWidth(ctx, calloutFont, label);
  const bw = Math.min(maxW, Math.max(128, tw + 30));
  const bh = 30;
  const bx = (w - bw) / 2;
  fillRoundRect(ctx, bx + 2, topY + 3, bw, bh, 8, "rgba(0,0,0,0.2)");
  fillRoundRect(ctx, bx - 2, topY - 2, bw + 4, bh + 4, 9, "#1d2a33");
  fillRoundRect(ctx, bx, topY, bw, bh, 8, "#9a6238");
  fillRoundRect(ctx, bx + 6, topY + 6, 5, bh - 12, 2.5, TEAM_COLORS[activeTeam]!);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(40,20,8,0.55)";
  ctx.fillText(label, w / 2 + 1, topY + bh / 2 + 1.5, bw - 22);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(label, w / 2, topY + bh / 2 + 0.5, bw - 22);
  ctx.restore();
}

function drawCompactHud(
  ctx: Ctx,
  w: number,
  h: number,
  snap: SnapshotMsg,
  time: number,
  weaponCalloutAlpha = 1,
  isDragging = false,
): void {
  const L = compactHudLayout(w);
  const ck = L.ck;
  const flipped = Boolean(snap.sidesFlipped);
  const scoreA = snap.scoreA ?? 0;
  const scoreB = snap.scoreB ?? 0;
  const activeTeam = Number(snap.activeTeam ?? 0) === 1 ? 1 : 0;
  const timer = clamp(Number(snap.timer ?? 0), 0, MAX_TURN_TIME);

  ctx.save();
  ctx.textBaseline = "middle";

  for (const team of [0, 1] as const) {
    const left = teamSideLeft(team, flipped);
    const hx = left ? L.margin : w - L.margin - L.headerW;
    fillRoundRect(ctx, hx, L.headerY + 3, L.headerW, L.headerH, 10, "rgba(16,24,32,0.22)");
    fillRoundRect(ctx, hx, L.headerY, L.headerW, L.headerH, 10, "#232a33");
    fillRoundRect(ctx, hx + 2, L.headerY + 2, L.headerW - 4, L.headerH - 4, 8, TEAM_COLORS[team]!);
    fillRoundRect(
      ctx,
      hx + 7,
      L.headerY + 5,
      L.headerW - 14,
      Math.max(4, L.headerH * 0.14),
      3,
      "rgba(255,255,255,0.18)",
    );
    const padX = Math.max(6, Math.round(8 * ck));
    const tx = left ? hx + padX : hx + L.headerW - padX;
    const chars = teamChars(snap, team);
    const teamLabel = TEAM_NAMES[team]!.toUpperCase();
    const pname = teamPlayerName(snap, team).toUpperCase();
    const hasDistinctPlayer = pname.length > 0 && pname !== teamLabel;
    ctx.textAlign = left ? "left" : "right";
    ctx.font = `${Math.round(clamp(L.headerW * (hasDistinctPlayer ? 0.155 : 0.19), 13, 24))}px ${BANGERS}`;
    ctx.fillStyle = teamOnColor(team);
    ctx.fillText(
      teamLabel,
      tx,
      L.headerY + L.headerH * (hasDistinctPlayer ? 0.35 : 0.54),
      L.headerW - padX * 2 - 10,
    );
    if (hasDistinctPlayer) {
      ctx.font = `700 ${Math.round(clamp(L.headerW * 0.08, 9, 11.5))}px ${SANS}`;
      ctx.fillStyle = team === 0 ? "rgba(35,42,51,0.82)" : "rgba(255,255,255,0.92)";
      ctx.fillText(pname, tx, L.headerY + L.headerH * 0.72, L.headerW - padX * 2 - 10);
    }
    void chars;
    if (team === activeTeam) {
      const dotX = left ? hx + L.headerW - padX * 0.55 : hx + padX * 0.55;
      fillCircle(ctx, dotX, L.headerY + L.headerH * 0.33, Math.max(2.5, 3 * ck), "#ffcc01");
    }

    for (let j = 0; j < 6; j++) {
      const c = chars[j];
      const bx = left ? L.leftFirstBadgeX + j * L.badgeStep : L.rightFirstBadgeX - j * L.badgeStep;
      const by = L.badgeY;
      const r = L.badgeRadius;
      const bScale = r / 24;
      if (!c) {
        fillCircle(ctx, bx, by, r, "rgba(0,0,0,0.14)");
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        continue;
      }
      if (!c.alive) {
        fillCircle(ctx, bx, by, r, "#14171d");
        ctx.beginPath();
        ctx.arc(bx, by, r - 1.5 * bScale, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,255,255,0.22)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        drawSkull(ctx, bx, by + 1, r * 0.66, "#f4f4ef");
        continue;
      }
      const charIdx = Math.max(0, CHAR_IDS.indexOf(c.charId));
      if (c.active) {
        const pulse = 1 + Math.sin(time * 4.2) * 0.035;
        fillCircle(ctx, bx, by, (r + 4.5 * bScale + 1.5) * pulse, "rgba(255,204,1,0.28)");
        fillCircle(ctx, bx, by, r + 3 * bScale, "#ffcc01");
        drawHeadPortrait(ctx, charIdx, bx, by, r, {
          bg: TEAM_LIGHT[team]!,
          ring: "#fff8d0",
          ringWidth: 1.8 * bScale,
          time,
        });
      } else {
        fillCircle(ctx, bx, by, r + 2 * bScale, "rgba(255,255,255,0.92)");
        drawHeadPortrait(ctx, charIdx, bx, by, r, {
          bg: TEAM_LIGHT[team]!,
          time,
        });
      }
    }
  }

  // Compact center scoreboard card.
  const sx = L.scoreX;
  const sy = L.scoreY;
  const sw = L.scoreW;
  const sh = L.scoreH;
  fillRoundRect(ctx, sx, sy + 3, sw, sh, 10, "rgba(16,24,32,0.22)");
  fillRoundRect(ctx, sx, sy, sw, sh, 10, "#232a33");
  fillRoundRect(ctx, sx + 2, sy + 2, sw - 4, sh - 4, 8, "#ffffff");
  const innerPad = Math.max(6, Math.round(8 * ck));
  ctx.textAlign = "left";
  ctx.font = `${Math.round(clamp(sw * 0.085, 9, 12))}px ${BANGERS}`;
  ctx.fillStyle = "#465361";
  ctx.fillText(
    modePennant(String(snap.mode ?? "bo5")).toUpperCase(),
    sx + innerPad,
    sy + Math.round(sh * 0.18),
  );
  const timerText = `${Math.max(0, Math.ceil(timer - 0.001))}s`;
  ctx.textAlign = "right";
  ctx.fillStyle = timer <= 5 ? "#d13b2e" : "#232a33";
  ctx.fillText(timerText, sx + sw - innerPad, sy + Math.round(sh * 0.18));
  const scoreY = sy + Math.round(sh * 0.54);
  const scoreSize = Math.round(clamp(sw * 0.21, 18, 32));
  ctx.font = `${scoreSize}px ${BANGERS}`;
  const cx = w / 2;
  ctx.lineJoin = "round";
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#1d2a33";
  ctx.textAlign = "right";
  ctx.strokeText(String(scoreA), cx - 8, scoreY);
  ctx.fillStyle = TEAM_COLORS[0]!;
  ctx.fillText(String(scoreA), cx - 8, scoreY);
  ctx.textAlign = "center";
  ctx.fillStyle = "#2b3540";
  ctx.fillText("-", cx, scoreY - 1);
  ctx.textAlign = "left";
  ctx.strokeText(String(scoreB), cx + 8, scoreY);
  ctx.fillStyle = TEAM_COLORS[1]!;
  ctx.fillText(String(scoreB), cx + 8, scoreY);
  const barX = sx + innerPad;
  const barW = sw - innerPad * 2;
  const barH = Math.max(4, Math.round(5 * ck));
  const barY = sy + sh - Math.round(9 * ck) - barH;
  fillRoundRect(ctx, barX, barY, barW, barH, barH / 2, "rgba(35,42,51,0.14)");
  const frac = clamp(timer / MAX_TURN_TIME, 0, 1);
  if (frac > 0.01) {
    fillRoundRect(
      ctx,
      barX,
      barY,
      Math.max(barH, barW * frac),
      barH,
      barH / 2,
      TEAM_COLORS[activeTeam]!,
    );
    if (activeTeam === 0) {
      ctx.strokeStyle = "#1d2a33";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(barX, barY, Math.max(barH, barW * frac), barH);
    }
  }
  ctx.restore();

  const isEndPhase = snap.phase === "roundEnd" || snap.phase === "matchEnd";
  const k = clamp(Math.min(w / 1920, h / 1080), 0.58, 1.3);
  const compactBanner = !isEndPhase ? snap.banner : null;
  const compactHasBanner = Boolean(compactBanner && compactBanner.title);
  const compactCallout =
    !isEndPhase && snap.phase === "aim" && Boolean(snap.weaponName) && weaponCalloutAlpha > 0.01;
  const compactTutorial = !isEndPhase && Boolean(snap.tutorialTitle);
  if (!isEndPhase && snap.cam?.pip) {
    drawPip(
      ctx,
      w,
      h,
      k,
      snap,
      time,
      activeTeam,
      flipped,
      compactPipBox(
        w,
        h,
        L.hudBottom,
        activeTeam,
        flipped,
        compactHasBanner,
        Boolean(compactBanner?.sub),
        compactCallout,
        compactTutorial,
      ),
    );
  }

  ctx.save();
  ctx.textBaseline = "middle";
  const banner = !isEndPhase ? snap.banner : null;
  const hasBanner = Boolean(banner && banner.title);
  if (banner && banner.title) {
    drawCompactBannerCard(
      ctx,
      w,
      L.hudBottom + 10,
      banner.title,
      banner.sub ?? "",
      String(banner.kind ?? "info"),
      activeTeam,
    );
  }
  if (!isEndPhase && snap.phase === "aim" && snap.weaponName && weaponCalloutAlpha > 0.01) {
    const bannerH = hasBanner ? (banner?.kind === "turn" ? 54 : banner?.sub ? 86 : 66) : 0;
    const calloutTop = hasBanner ? L.hudBottom + 10 + bannerH + 8 : L.hudBottom + 10;
    drawCompactWeaponCallout(
      ctx,
      w,
      calloutTop,
      String(snap.weaponName),
      activeTeam,
      weaponCalloutAlpha,
    );
  }
  if (!isEndPhase && snap.tutorialTitle) {
    drawCompactTutorialCard(
      ctx,
      w,
      h,
      L.hudBottom + 10,
      snap.tutorialTitle,
      snap.tutorialText ?? "",
      Boolean(banner && banner.title),
    );
  }
  if (!isEndPhase && snap.triggerHint) {
    const text = "TAP!";
    const pulse = 1 + Math.sin(time * 9) * 0.03;
    const tw = measureTextWidth(ctx, `20px ${BANGERS}`, text);
    const bw = tw + 32;
    const bh = 38;
    const bx = cx - bw / 2;
    const by = h - 128;
    ctx.save();
    ctx.translate(cx, by + bh / 2);
    ctx.scale(pulse, pulse);
    ctx.translate(-cx, -(by + bh / 2));
    fillRoundRect(ctx, bx + 2, by + 3, bw, bh, 19, "rgba(0,0,0,0.28)");
    fillRoundRect(ctx, bx, by, bw, bh, 19, "#232a33f2");
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffcc01";
    ctx.fillText(text, cx, by + bh / 2 + 1);
    ctx.restore();
  } else if (
    !isEndPhase &&
    snap.phase === "aim" &&
    !snap.paused &&
    !snap.activeAim?.visible &&
    !isDragging
  ) {
    const text = "PULL BACK";
    const tw = measureTextWidth(ctx, `700 10.5px ${SANS}`, text);
    const bw = tw + 24;
    const bh = 24;
    const py = h - 76;
    fillRoundRect(ctx, cx - bw / 2, py, bw, bh, 12, "rgba(35,42,51,0.5)");
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.fillText(text, cx, py + bh / 2);
  }
  ctx.restore();

  if (!isEndPhase && snap.phase === "countdown" && (snap.countdown ?? 0) > 0) {
    drawCountdown(ctx, w, h, k, snap, time);
  }
  if (snap.paused) {
    ctx.save();
    ctx.fillStyle = "rgba(16,24,32,0.45)";
    ctx.fillRect(0, 0, w, h);
    const text = "PAUSED";
    ctx.font = `${Math.round(clamp(w * 0.14, 48, 74))}px ${BANGERS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#1b2229";
    ctx.lineWidth = 8;
    ctx.strokeText(text, w / 2, h / 2);
    ctx.fillStyle = "#ffcc01";
    ctx.fillText(text, w / 2, h / 2);
    ctx.restore();
  }
}

export function playerColorForTeam(_team: number, idx: number): string {
  const colors = [
    "#f67c2b",
    "#e5b800",
    "#4be359",
    "#31b8c4",
    "#5468e8",
    "#b24be3",
    "#e84bb4",
    "#e04848",
  ];
  return colors[idx % colors.length]!;
}

export { CHARACTERS };

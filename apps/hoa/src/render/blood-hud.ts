// Blood Mode HUD: black slanted ribbons with rough crimson stamp strips,
// serif glowing numerals, halftone PiP frame and stamped prompts.

import {
  CHAR_IDS,
  MAX_TURN_TIME,
  clamp as clampProto,
  modePennant,
  type SnapshotMsg,
} from "../protocol";
import {
  BLOOD_COLORS,
  BLOOD_FONTS,
  bloodRemapTeamText,
  bloodTeamColor,
  bloodTeamName,
} from "../blood-core";
import {
  clamp,
  drawStar,
  easeOutBack,
  fillCircle,
  fillEllipse,
  fillPoly,
  fillRoundRect,
  measureTextWidth,
  rgba,
  strokeLine,
  type ViewTransform,
} from "./common";
import { drawGlow, drawHalftoneOrb, drawRoughEdge, drawStamp, getGlowSprite } from "./blood";
import {
  drawCharacter,
  drawCharacterCached,
  drawHeadPortrait,
  drawLauncher,
  drawSkull,
} from "./characters";
import type { LocalDrag, PipBox } from "./hud";
import { compactHudLayout, compactPipBox, hudTopInset, isCompactHudWidth } from "./hud-layout";
import {
  layoutTrajectory,
  layoutTrajectoryBin,
  trajectoryDotOutline,
  trajectoryDotRadius,
} from "./trajectory";
import type { LiveFrame } from "../frame-state";

type Ctx = CanvasRenderingContext2D;

function teamSideLeft(team: number, sidesFlipped: boolean): boolean {
  const greenLeft = !sidesFlipped;
  return team === 0 ? greenLeft : !greenLeft;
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
  return team === 0 ? "White" : "Red";
}

function activeCharIndex(snap: SnapshotMsg): number {
  for (const t of snap.teams ?? []) {
    if (Number(t.team) !== Number(snap.activeTeam ?? 0)) continue;
    for (const c of t.chars) {
      if (c.active) return Math.max(0, CHAR_IDS.indexOf(c.charId));
    }
  }
  if (snap.activeCharId) return Math.max(0, CHAR_IDS.indexOf(snap.activeCharId));
  return 0;
}

function strokePoly(
  ctx: Ctx,
  pts: ReadonlyArray<readonly [number, number]>,
  color: string,
  width: number,
): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
  ctx.closePath();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function glowText(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  font: string,
  color: string,
  glowColor: string,
  blur: number,
): void {
  // Crisp layered alpha-stroke phosphor glow (zero ctx.shadowBlur GPU pass, warm: 0).
  ctx.save();
  ctx.font = font;
  if (blur > 0.5) {
    const outerW = Math.max(2, Math.min(10, blur * 0.45));
    ctx.lineJoin = "round";
    ctx.strokeStyle = glowColor;
    ctx.globalAlpha = 0.22;
    ctx.lineWidth = outerW;
    ctx.strokeText(text, x, y);
    ctx.globalAlpha = 0.42;
    ctx.lineWidth = outerW * 0.48;
    ctx.strokeText(text, x, y);
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function stampedLabel(
  ctx: Ctx,
  text: string,
  cx: number,
  cy: number,
  font: string,
  padX: number,
  h: number,
  seed: number,
): void {
  const tw = measureTextWidth(ctx, font, text);
  const bw = tw + padX * 2;
  drawStamp(ctx, cx - bw / 2, cy - h / 2, bw, h, BLOOD_COLORS.red, seed, 2);
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = font;
  ctx.fillStyle = "#0a0a0a";
  ctx.fillText(text, cx, cy + 1);
  ctx.restore();
}

export function drawBloodHud(
  ctx: Ctx,
  w: number,
  h: number,
  snap: SnapshotMsg,
  time: number,
  weaponCalloutAlpha = 1,
  isDragging = false,
): void {
  if (isCompactHudWidth(w)) {
    drawCompactBloodHud(ctx, w, h, snap, time, weaponCalloutAlpha, isDragging);
    return;
  }
  const k = clamp(Math.min(w / 1920, h / 1080), 0.58, 1.3);
  const y0 = 14 * k;
  const flipped = Boolean(snap.sidesFlipped);
  const scoreA = snap.scoreA ?? 0;
  const scoreB = snap.scoreB ?? 0;
  const activeTeam = Number(snap.activeTeam ?? 0) === 1 ? 1 : 0;
  const activeColor = bloodTeamColor(activeTeam);
  const timer = clamp(Number(snap.timer ?? 0), 0, MAX_TURN_TIME);

  ctx.save();
  ctx.textBaseline = "middle";

  // ---------- Team ribbons + 6 circular portrait badges ----------
  const innerLeft = w * 0.5 - 178 * k;
  const ribbonTop = y0 + 2 * k;
  const ribbonH = 82 * k;
  for (const team of [0, 1] as const) {
    const left = teamSideLeft(team, flipped);
    const teamColor = bloodTeamColor(team);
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
    // Shadow lip then near-black ribbon.
    ctx.save();
    ctx.translate(0, 5 * k);
    fillPoly(ctx, pts, "rgba(0,0,0,0.45)");
    ctx.restore();
    fillPoly(ctx, pts, BLOOD_COLORS.panel);
    strokePoly(ctx, pts, rgba(teamColor, 0.55), 1.4 * k);
    // Rough crimson stamp strips along top and bottom slanted edges.
    if (left) {
      drawRoughEdge(
        ctx,
        pts[0]![0],
        pts[0]![1] + 1,
        pts[1]![0],
        pts[1]![1] + 1,
        3.2 * k,
        BLOOD_COLORS.red,
        team * 2 + 3,
      );
      drawRoughEdge(
        ctx,
        pts[3]![0],
        pts[3]![1] - 1,
        pts[2]![0],
        pts[2]![1] - 1,
        3.2 * k,
        BLOOD_COLORS.red,
        team * 2 + 4,
      );
    } else {
      drawRoughEdge(
        ctx,
        pts[0]![0],
        pts[0]![1] + 1,
        pts[1]![0],
        pts[1]![1] + 1,
        3.2 * k,
        BLOOD_COLORS.red,
        team * 2 + 3,
      );
      drawRoughEdge(
        ctx,
        pts[3]![0],
        pts[3]![1] - 1,
        pts[2]![0],
        pts[2]![1] - 1,
        3.2 * k,
        BLOOD_COLORS.red,
        team * 2 + 4,
      );
    }

    const chars = teamChars(snap, team);
    const badgeY = ribbonTop + 43 * k;
    const badgeR = 24 * k;
    const labelX = left ? 26 * k : w - 26 * k;
    ctx.textAlign = left ? "left" : "right";
    ctx.font = `${Math.round(29 * k)}px ${BLOOD_FONTS.display}`;
    ctx.fillStyle = teamColor;
    ctx.fillText(bloodTeamName(team).toUpperCase(), labelX, badgeY - 15 * k);
    const aliveCount = chars.filter((c) => c.alive).length;
    ctx.font = `700 ${Math.round(12 * k)}px ${BLOOD_FONTS.mono}`;
    ctx.fillStyle = team === 0 ? "#cfc9c4" : "#ff8f9c";
    ctx.fillText(`${aliveCount} STANDING`, labelX, badgeY + 9 * k);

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
        ctx.beginPath();
        ctx.arc(bx, by, badgeR, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(0,0,0,0.42)";
        ctx.fill();
        ctx.strokeStyle = "rgba(227,225,221,0.18)";
        ctx.lineWidth = 1.6 * k;
        ctx.stroke();
        continue;
      }
      if (!c.alive) {
        fillCircle(ctx, bx, by, badgeR, "#050505");
        ctx.beginPath();
        ctx.arc(bx, by, badgeR - 1.5 * k, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,64,87,0.55)";
        ctx.lineWidth = 2 * k;
        ctx.stroke();
        drawSkull(ctx, bx, by + 1 * k, badgeR * 0.68, "#f4f0ea");
        continue;
      }
      const charIdx = Math.max(0, CHAR_IDS.indexOf(c.charId));
      if (c.active) {
        const pulse = 1 + Math.sin(time * 4.2) * 0.035;
        drawGlow(ctx, bx, by, (badgeR + 16 * k) * 2.6, teamColor, 0.8);
        ctx.beginPath();
        ctx.arc(bx, by, (badgeR + 6 * k) * pulse, 0, Math.PI * 2);
        ctx.fillStyle = rgba(teamColor, 0.32);
        ctx.fill();
        fillCircle(ctx, bx, by, badgeR + 4.2 * k, teamColor);
        drawHeadPortrait(ctx, charIdx, bx, by, badgeR, {
          bg: "#3a0d16",
          ring: "#ffe9e6",
          ringWidth: 2.2 * k,
          time,
          blood: true,
        });
      } else {
        fillCircle(ctx, bx, by, badgeR + 2.5 * k, "rgba(227,225,221,0.55)");
        drawHeadPortrait(ctx, charIdx, bx, by, badgeR, {
          bg: "#241014",
          ring: "#1a1214",
          ringWidth: 2 * k,
          time,
          blood: true,
        });
      }
    }

    // Both player names below the team ribbons (active team color, opponent muted).
    const pname = teamPlayerName(snap, team).toUpperCase().slice(0, 16);
    const nameSize = Math.round(clamp(22 * k, 14, 29));
    const nameFont = `${nameSize}px ${BLOOD_FONTS.display}`;
    ctx.save();
    ctx.textAlign = left ? "left" : "right";
    const nx = left ? 24 * k : w - 24 * k;
    const ny = ribbonTop + ribbonH + 14 * k;
    ctx.font = nameFont;
    const maxNameW = Math.max(90 * k, Math.min(inner - 40 * k, w * 0.2));
    let shownName = pname;
    while (shownName.length > 1 && measureTextWidth(ctx, nameFont, shownName) > maxNameW) {
      shownName = shownName.slice(0, -1);
    }
    ctx.lineWidth = 4 * k;
    ctx.strokeStyle = "#050505";
    ctx.strokeText(shownName, nx, ny);
    if (team === activeTeam) {
      ctx.fillStyle = teamColor;
      ctx.fillText(shownName, nx, ny);
    } else {
      ctx.fillStyle = BLOOD_COLORS.grey;
      ctx.fillText(shownName, nx, ny);
    }
    ctx.restore();
  }

  // ---------- Center pennant: series, serif score, wide timer bar ----------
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
  fillPoly(ctx, pennantPts, "rgba(0,0,0,0.45)");
  ctx.restore();
  fillPoly(ctx, pennantPts, "#0b0b0b");
  strokePoly(ctx, pennantPts, activeColor, 2 * k);
  fillPoly(
    ctx,
    [
      [cx - 150 * k, top],
      [cx - 132 * k, top],
      [cx - 115 * k, top + 9 * k],
      [cx - 150 * k, top + 9 * k],
    ],
    activeColor,
  );
  fillPoly(
    ctx,
    [
      [cx + 150 * k, top],
      [cx + 132 * k, top],
      [cx + 115 * k, top + 9 * k],
      [cx + 150 * k, top + 9 * k],
    ],
    activeColor,
  );

  ctx.textAlign = "center";
  ctx.font = `700 ${Math.round(12.5 * k)}px ${BLOOD_FONTS.mono}`;
  ctx.fillStyle = "#b8b0b1";
  ctx.fillText(modePennant(String(snap.mode ?? "bo5")).toUpperCase(), cx, top + 27 * k);

  const scoreY = top + 64 * k;
  const scoreFont = `${Math.round(56 * k)}px ${BLOOD_FONTS.serif}`;
  ctx.textAlign = "right";
  glowText(
    ctx,
    String(scoreA),
    cx - 20 * k,
    scoreY,
    scoreFont,
    BLOOD_COLORS.offwhite,
    "rgba(244,240,234,0.72)",
    18 * k,
  );
  ctx.textAlign = "center";
  ctx.font = `${Math.round(40 * k)}px ${BLOOD_FONTS.serif}`;
  ctx.fillStyle = BLOOD_COLORS.greyDim;
  ctx.fillText("-", cx, scoreY - 1 * k);
  ctx.textAlign = "left";
  glowText(
    ctx,
    String(scoreB),
    cx + 20 * k,
    scoreY,
    scoreFont,
    BLOOD_COLORS.redText,
    "rgba(255,32,56,0.85)",
    18 * k,
  );

  // Wide timer bar with off-white outline and fret caps.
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
    "#050505",
  );
  fillRoundRect(
    ctx,
    barX - 2 * k,
    barY - 2 * k,
    barW + 4 * k,
    barH + 4 * k,
    barH / 2 + 2 * k,
    BLOOD_COLORS.offwhite,
  );
  fillRoundRect(ctx, barX, barY, barW, barH, barH / 2, "#221619");
  const frac = clamp(timer / MAX_TURN_TIME, 0, 1);
  if (frac > 0.01) {
    const fillW = Math.max(barH, barW * frac);
    fillRoundRect(ctx, barX, barY, fillW, barH, barH / 2, activeColor);
  }
  for (const side of [-1, 1] as const) {
    const capX = side < 0 ? barX - 13 * k : barX + barW + 13 * k;
    ctx.save();
    fillRoundRect(ctx, capX - 7 * k, barY - 4 * k, 14 * k, barH + 8 * k, 3 * k, "#050505");
    ctx.strokeStyle = BLOOD_COLORS.offwhite;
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
  const badgeR = 25 * k;
  const badgeY = barY + barH / 2;
  fillCircle(ctx, cx, badgeY + 3 * k, badgeR + 4 * k, "rgba(0,0,0,0.5)");
  fillCircle(ctx, cx, badgeY, badgeR + 4 * k, "#050505");
  fillCircle(ctx, cx, badgeY, badgeR, "#0b0b0b");
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, badgeY, badgeR - 2.5 * k, 0, Math.PI * 2);
  ctx.strokeStyle = activeColor;
  ctx.lineWidth = 2.5 * k;
  ctx.stroke();
  ctx.restore();
  const timerInt = Math.max(0, Math.ceil(timer - 0.001));
  ctx.textAlign = "center";
  glowText(
    ctx,
    String(timerInt),
    cx,
    badgeY + 1 * k,
    `${Math.round(31 * k)}px ${BLOOD_FONTS.serif}`,
    activeColor,
    activeColor === BLOOD_COLORS.offwhite ? "rgba(244,240,234,0.7)" : "rgba(255,32,56,0.85)",
    12 * k,
  );

  ctx.restore();

  const isEndPhase = snap.phase === "roundEnd" || snap.phase === "matchEnd";

  // ---------- Picture-in-Picture shooter cam (independent of callout timer) ----------
  if (!isEndPhase && snap.cam?.pip) {
    drawBloodPip(ctx, w, h, k, snap, time, activeTeam, flipped);
  }

  // ---------- Banners / tutorial / countdown / prompts ----------
  ctx.save();
  ctx.textBaseline = "middle";
  const banner = !isEndPhase ? snap.banner : null;
  if (banner && banner.title) {
    drawBloodBanner(
      ctx,
      w,
      k,
      bloodRemapTeamText(String(banner.title)),
      bloodRemapTeamText(String(banner.sub ?? "")),
      String(banner.kind ?? "info"),
      activeTeam,
    );
  }
  if (!isEndPhase && snap.tutorialTitle && (!banner || !banner.title)) {
    drawBloodTutorial(
      ctx,
      w,
      h,
      k,
      bloodRemapTeamText(String(snap.tutorialTitle)),
      bloodRemapTeamText(String(snap.tutorialText ?? "")),
      false,
      activeTeam,
    );
  } else if (!isEndPhase && snap.tutorialTitle) {
    drawBloodTutorial(
      ctx,
      w,
      h,
      k,
      bloodRemapTeamText(String(snap.tutorialTitle)),
      bloodRemapTeamText(String(snap.tutorialText ?? "")),
      true,
      activeTeam,
    );
  }
  if (!isEndPhase && snap.phase === "aim" && snap.weaponName && weaponCalloutAlpha > 0.01) {
    const hasTurn = Boolean(banner && banner.title && banner.kind === "turn");
    const hasCard = Boolean(banner && banner.title && banner.kind !== "turn");
    const calloutTop = hasTurn
      ? 166 * k + 60 * k + 16 * k
      : hasCard
        ? 172 * k + (banner?.sub ? 116 * k : 86 * k) + 16 * k
        : snap.tutorialTitle
          ? 268 * k
          : 208 * k;
    drawBloodWeaponCallout(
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
    const pulse = 1 + Math.sin(time * 9) * 0.025;
    const text = "TAP!";
    const font = `${Math.round(27 * k)}px ${BLOOD_FONTS.display}`;
    const tw = measureTextWidth(ctx, font, text);
    const bw = tw + 64 * k;
    const bh = 48 * k;
    const bx = cx - bw / 2;
    const by = h - 58 * k - bh / 2;
    ctx.save();
    ctx.translate(cx, by + bh / 2);
    ctx.scale(pulse, pulse);
    ctx.translate(-cx, -(by + bh / 2));
    fillRoundRect(ctx, bx + 4 * k, by + 5 * k, bw, bh, 6 * k, "rgba(0,0,0,0.4)");
    drawStamp(ctx, bx, by, bw, bh, BLOOD_COLORS.red, 21, 2.4);
    ctx.textAlign = "center";
    ctx.font = font;
    ctx.fillStyle = "#0a0a0a";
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
    const pullFont = `700 ${Math.round(12 * k)}px ${BLOOD_FONTS.mono}`;
    const tw = measureTextWidth(ctx, pullFont, text);
    const py = h - 52 * k;
    fillRoundRect(ctx, cx - tw / 2 - 18 * k, py, tw + 36 * k, 25 * k, 4 * k, "#0e0e0e");
    ctx.strokeStyle = rgba(activeColor, 0.65);
    ctx.lineWidth = 1.2 * k;
    ctx.strokeRect(cx - tw / 2 - 18 * k, py, tw + 36 * k, 25 * k);
    ctx.textAlign = "center";
    ctx.fillStyle = BLOOD_COLORS.offwhite;
    ctx.fillText(text, cx, py + 13 * k);
  }
  ctx.restore();

  // ---------- Countdown overlay ----------
  if (!isEndPhase && snap.phase === "countdown" && (snap.countdown ?? 0) > 0) {
    drawBloodCountdown(ctx, w, h, k, snap);
  }

  if (snap.paused) {
    ctx.save();
    ctx.fillStyle = "rgba(9,9,9,0.68)";
    ctx.fillRect(0, 0, w, h);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    const text = "PAUSED";
    ctx.font = `${Math.round(112 * k)}px ${BLOOD_FONTS.display}`;
    ctx.strokeStyle = "#050505";
    ctx.lineWidth = 12 * k;
    ctx.strokeText(text, w / 2, h / 2);
    glowText(ctx, text, w / 2, h / 2, ctx.font, BLOOD_COLORS.red, "rgba(255,32,56,0.8)", 18 * k);
    ctx.restore();
  }
  void clampProto;
}

function drawBloodTurnRibbon(
  ctx: Ctx,
  w: number,
  y: number,
  h: number,
  k: number,
  title: string,
  activeTeam: number,
): void {
  const accent = bloodTeamColor(activeTeam);
  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,0.45)";
  ctx.fillRect(0, y + 4 * k, w, h);
  ctx.fillStyle = "#050505";
  ctx.fillRect(0, y + 3 * k, w, h);
  ctx.fillStyle = "#0b0b0b";
  ctx.fillRect(0, y, w, h);
  ctx.fillStyle = accent;
  ctx.fillRect(0, y + 5 * k, w, 2.5 * k);
  ctx.fillRect(0, y + h - 7.5 * k, w, 2.5 * k);
  const step = Math.max(18 * k, 26 * k);
  for (let x = -step; x < w + step; x += step) {
    ctx.fillStyle = accent;
    ctx.fillRect(x, y + 1 * k, step * 0.42, 3 * k);
    ctx.fillRect(x + step * 0.5, y + h - 4 * k, step * 0.42, 3 * k);
    ctx.fillStyle = "#0b0b0b";
    ctx.fillRect(x + step * 0.5, y + 1 * k, step * 0.25, 3 * k);
    ctx.fillRect(x, y + h - 4 * k, step * 0.25, 3 * k);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let size = Math.round(Math.min(44 * k, Math.max(22, h * 0.62)));
  ctx.font = `${size}px ${BLOOD_FONTS.display}`;
  const maxW = Math.max(120, w - 36);
  while (size > 14 && measureTextWidth(ctx, `${size}px ${BLOOD_FONTS.display}`, title) > maxW) {
    size -= 2;
    ctx.font = `${size}px ${BLOOD_FONTS.display}`;
  }
  ctx.lineJoin = "round";
  ctx.lineWidth = 5 * k;
  ctx.strokeStyle = "#050505";
  ctx.strokeText(title, w / 2, y + h / 2 + 1 * k);
  ctx.fillStyle = accent;
  ctx.fillText(title, w / 2, y + h / 2 + 1 * k);
  ctx.restore();
}

function drawBloodWeaponCallout(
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
  const accent = bloodTeamColor(activeTeam);
  ctx.save();
  ctx.globalAlpha *= clamp(alpha, 0, 1);
  const maxW = Math.max(180, w * 0.55);
  let size = Math.round(24 * k);
  const fontFor = (sz: number) => `700 ${sz}px ${BLOOD_FONTS.mono}`;
  while (size > 10 && measureTextWidth(ctx, fontFor(size), label) > maxW - 76 * k) {
    size -= 1;
  }
  const tw = measureTextWidth(ctx, fontFor(size), label);
  const bw = Math.min(maxW, Math.max(210 * k, tw + 76 * k));
  const bh = 42 * k;
  const bx = (w - bw) / 2;
  fillRoundRect(ctx, bx + 4 * k, topY + 4 * k, bw, bh, 5 * k, "rgba(0,0,0,0.45)");
  fillRoundRect(ctx, bx, topY, bw, bh, 4 * k, "#0b0b0b");
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2 * k;
  ctx.strokeRect(bx, topY, bw, bh);
  fillRoundRect(ctx, bx + 8 * k, topY + 7 * k, 7 * k, bh - 14 * k, 2 * k, accent);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = fontFor(size);
  ctx.fillStyle = accent;
  ctx.fillText(label, w / 2 + 2 * k, topY + bh / 2 + 1 * k, bw - 46 * k);
  ctx.restore();
}

function drawBloodBanner(
  ctx: Ctx,
  w: number,
  k: number,
  title: string,
  sub: string,
  kind: string,
  activeTeam = 0,
): void {
  if (kind === "turn") {
    drawBloodTurnRibbon(ctx, w, 166 * k, 60 * k, k, title, activeTeam);
    return;
  }
  const winner = kind === "winner";
  const accent = /^\s*White\b/i.test(title)
    ? BLOOD_COLORS.offwhite
    : /^\s*Red\b/i.test(title)
      ? BLOOD_COLORS.redBright
      : bloodTeamColor(activeTeam);
  const titleFont = winner
    ? `${Math.round(54 * k)}px ${BLOOD_FONTS.serif}`
    : `${Math.round(42 * k)}px ${BLOOD_FONTS.display}`;
  const subFont = `700 ${Math.round(16 * k)}px ${BLOOD_FONTS.mono}`;
  const tw = measureTextWidth(ctx, titleFont, title);
  let sw = 0;
  if (sub) {
    sw = measureTextWidth(ctx, subFont, sub);
  }
  const bw = Math.max(340 * k, Math.max(tw, sw) + 104 * k);
  const bh = sub ? 116 * k : 86 * k;
  const bx = w / 2 - bw / 2;
  const by = 172 * k;
  fillRoundRect(ctx, bx + 6 * k, by + 7 * k, bw, bh, 8 * k, "rgba(0,0,0,0.4)");
  if (winner) {
    drawStamp(ctx, bx, by, bw, bh, "#0c0c0c", 31, 3);
    ctx.save();
    ctx.strokeStyle = rgba(accent, 0.85);
    ctx.lineWidth = 1.5 * k;
    ctx.strokeRect(bx + 9 * k, by + 9 * k, bw - 18 * k, bh - 18 * k);
    ctx.restore();
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    glowText(
      ctx,
      title,
      w / 2,
      by + (sub ? 46 * k : bh / 2 + 2 * k),
      titleFont,
      accent,
      accent === BLOOD_COLORS.offwhite ? "rgba(244,240,234,0.7)" : "rgba(255,32,56,0.85)",
      18 * k,
    );
    if (sub) {
      ctx.font = subFont;
      ctx.fillStyle = BLOOD_COLORS.offwhite;
      ctx.fillText(sub, w / 2, by + 87 * k);
    }
    ctx.restore();
  } else {
    drawStamp(ctx, bx, by, bw, bh, accent, 31, 3);
    // Decorative dark star accents on the active-team stamp.
    drawStar(ctx, bx + bw - 34 * k, by + 24 * k, 11 * k, 5 * k, 5, "#0a0a0a");
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = titleFont;
    ctx.fillStyle = "#0a0a0a";
    ctx.fillText(title, w / 2, by + (sub ? 45 * k : bh / 2 + 2 * k));
    if (sub) {
      ctx.font = subFont;
      ctx.fillStyle = BLOOD_COLORS.offwhite;
      ctx.fillText(sub, w / 2, by + 86 * k);
    }
    ctx.restore();
  }
}

function drawBloodTutorial(
  ctx: Ctx,
  w: number,
  h: number,
  k: number,
  title: string,
  text: string,
  compact: boolean,
  activeTeam = 0,
): void {
  const accent = bloodTeamColor(activeTeam);
  const bw = 540 * k;
  const bh = 68 * k;
  const bx = w / 2 - bw / 2;
  const by = compact ? h - 126 * k : 190 * k;
  fillRoundRect(ctx, bx + 4 * k, by + 5 * k, bw, bh, 4 * k, "rgba(0,0,0,0.4)");
  fillRoundRect(ctx, bx, by, bw, bh, 4 * k, "#0e0e0e");
  ctx.strokeStyle = rgba(accent, 0.7);
  ctx.lineWidth = 1.5 * k;
  ctx.strokeRect(bx, by, bw, bh);
  drawRoughEdge(ctx, bx + 4 * k, by + 1.5, bx + bw - 4 * k, by + 1.5, 3 * k, accent, 71);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `${Math.round(23 * k)}px ${BLOOD_FONTS.display}`;
  ctx.fillStyle = accent;
  ctx.fillText(title, w / 2, by + 24 * k);
  ctx.font = `700 ${Math.round(13.5 * k)}px ${BLOOD_FONTS.mono}`;
  ctx.fillStyle = BLOOD_COLORS.offwhite;
  ctx.fillText(text, w / 2, by + 47 * k);
}

function drawBloodCountdown(ctx: Ctx, w: number, h: number, k: number, snap: SnapshotMsg): void {
  const countdown = Number(snap.countdown ?? 0);
  const round = Number(snap.round ?? 1);
  const num = Math.max(1, Math.ceil(countdown));
  const frac = countdown - Math.floor(countdown);
  const pop = 0.85 + 0.25 * (1 - easeOutBack(1 - frac));
  const cx = w / 2;
  const cy = h * 0.36;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Round title in a rough red stamp box with black uppercase display text.
  stampedLabel(
    ctx,
    `ROUND ${round}`,
    cx,
    cy - 66 * k,
    `${Math.round(62 * k)}px ${BLOOD_FONTS.display}`,
    28 * k,
    72 * k,
    81,
  );
  // Huge glowing serif countdown numeral.
  ctx.save();
  ctx.translate(cx, cy + 38 * k);
  ctx.scale(pop, pop);
  const numFont = `${Math.round(182 * k)}px ${BLOOD_FONTS.serif}`;
  ctx.font = numFont;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#2a080e";
  ctx.lineWidth = 10 * k;
  ctx.strokeText(String(num), 0, 0);
  glowText(ctx, String(num), 0, 0, numFont, BLOOD_COLORS.redBright, "rgba(255,32,56,0.9)", 32 * k);
  ctx.restore();
  ctx.restore();
}

const bloodPipBgCache = new Map<string, HTMLCanvasElement>();

function bloodHudDpr(): number {
  try {
    return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  } catch {
    return 1;
  }
}

export function clearBloodHudCaches(): void {
  bloodPipBgCache.clear();
}

function getBloodPipBg(width: number, height: number, k: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const dpr = bloodHudDpr();
  const kQ = Math.round(k * 20);
  const key = `${w}|${h}|${dpr}|${kQ}`;
  const hit = bloodPipBgCache.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(w * dpr));
  canvas.height = Math.max(1, Math.ceil(h * dpr));
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#0a0a0a";
  g.fillRect(0, 0, w, h);
  const pool = g.createRadialGradient(w * 0.5, h * 0.62, h * 0.04, w * 0.5, h * 0.62, h * 0.85);
  pool.addColorStop(0, "rgba(220,31,58,0.42)");
  pool.addColorStop(0.6, "rgba(220,31,58,0.14)");
  pool.addColorStop(1, "rgba(220,31,58,0)");
  g.fillStyle = pool;
  g.fillRect(0, 0, w, h);
  drawHalftoneOrb(g, w * 0.78, h * 0.22, h * 0.36, 0, 0.95);
  const skyY = h * 0.82;
  for (let i = 0; i < 5; i++) {
    const bhx = w * (0.08 + i * 0.2);
    const bhW = w * 0.14;
    const bhH = h * (0.1 + (i % 2) * 0.06);
    g.fillStyle = BLOOD_COLORS.silhouette;
    g.fillRect(bhx, skyY - bhH, bhW, bhH);
    fillPoly(
      g,
      [
        [bhx - 4 * k, skyY - bhH],
        [bhx + bhW / 2, skyY - bhH - h * 0.08],
        [bhx + bhW + 4 * k, skyY - bhH],
      ],
      BLOOD_COLORS.silhouette,
    );
  }
  g.fillStyle = BLOOD_COLORS.ground;
  g.fillRect(0, skyY, w, h - skyY);
  g.fillStyle = BLOOD_COLORS.red;
  g.fillRect(0, skyY - 1.5 * k, w, 2.4 * k);
  if (bloodPipBgCache.size >= 8) bloodPipBgCache.clear();
  bloodPipBgCache.set(key, canvas);
  return canvas;
}

function drawBloodPip(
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
  const accent = bloodTeamColor(activeTeam);
  const left = teamSideLeft(activeTeam, flipped);
  const x = box?.x ?? (left ? 22 * k : w - width - 22 * k);
  const y = box?.y ?? 148 * k;
  const charIdx = activeCharIndex(snap);
  const aim = snap.activeAim;
  const aimAngle = aim && aim.visible ? Number(aim.angle) : activeTeam === 0 ? 45 : 135;
  const aimRad = (aimAngle * Math.PI) / 180;
  const facing = Math.cos(aimRad) >= 0 ? 1 : -1;

  ctx.save();
  // Frame drop shadow.
  fillRoundRect(
    ctx,
    x + 5 * k,
    y + 6 * k,
    width + 16 * k,
    height + 16 * k,
    8 * k,
    "rgba(0,0,0,0.4)",
  );
  // Rough team-accent border frame.
  drawStamp(ctx, x - 8 * k, y - 8 * k, width + 16 * k, height + 16 * k, accent, 41, 3.2);
  // Inner clip.
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  const pipBg = getBloodPipBg(width, height, k);
  if (pipBg) {
    ctx.drawImage(pipBg, x, y, width, height);
  } else {
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(x, y, width, height);
    const pool = ctx.createRadialGradient(
      x + width * 0.5,
      y + height * 0.62,
      height * 0.04,
      x + width * 0.5,
      y + height * 0.62,
      height * 0.85,
    );
    pool.addColorStop(0, "rgba(220,31,58,0.42)");
    pool.addColorStop(0.6, "rgba(220,31,58,0.14)");
    pool.addColorStop(1, "rgba(220,31,58,0)");
    ctx.fillStyle = pool;
    ctx.fillRect(x, y, width, height);
    drawHalftoneOrb(ctx, x + width * 0.78, y + height * 0.22, height * 0.36, 0, 0.95);
    const skyY = y + height * 0.82;
    for (let i = 0; i < 5; i++) {
      const bhx = x + width * (0.08 + i * 0.2);
      const bhW = width * 0.14;
      const bhH = height * (0.1 + (i % 2) * 0.06);
      ctx.fillStyle = BLOOD_COLORS.silhouette;
      ctx.fillRect(bhx, skyY - bhH, bhW, bhH);
      fillPoly(
        ctx,
        [
          [bhx - 4 * k, skyY - bhH],
          [bhx + bhW / 2, skyY - bhH - height * 0.08],
          [bhx + bhW + 4 * k, skyY - bhH],
        ],
        BLOOD_COLORS.silhouette,
      );
    }
    ctx.fillStyle = BLOOD_COLORS.ground;
    ctx.fillRect(x, skyY, width, height - (skyY - y));
    ctx.fillStyle = BLOOD_COLORS.red;
    ctx.fillRect(x, skyY - 1.5 * k, width, 2.4 * k);
  }

  // Character + hand-anchored launcher + muzzle-to-reticle dotted arc.
  const charH = height * 1.04;
  const charUnit = charH / 2;
  const charX = facing >= 0 ? x + width * 0.3 : x + width * 0.7;
  const charY = y + height * 0.61;
  const handX = charX + facing * charUnit * 0.56;
  const handY = charY + charUnit * 0.02;
  const launcherX = handX + Math.cos(aimRad) * height * 0.04;
  const launcherY = handY - Math.sin(aimRad) * height * 0.03;
  const ox = launcherX + Math.cos(aimRad) * height * 0.22;
  const oy = launcherY - Math.sin(aimRad) * height * 0.18;
  const tx = facing >= 0 ? x + width * 0.83 : x + width * 0.17;
  const ty = y + height * 0.31;
  for (let i = 1; i <= 6; i++) {
    const u = i / 6;
    const px = ox + (tx - ox) * u;
    const py = oy + (ty - oy) * u - Math.sin(u * Math.PI) * height * 0.11;
    ctx.beginPath();
    ctx.arc(px, py, 3.8 * k, 0, Math.PI * 2);
    ctx.strokeStyle = i % 2 === 0 ? BLOOD_COLORS.redBright : BLOOD_COLORS.red;
    ctx.lineWidth = 1.8 * k;
    ctx.stroke();
  }
  // Neighbor in blood palette (active, crimson irises, cached sprite).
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
    blood: true,
    active: true,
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
    true,
  );
  // Team-accent target reticle.
  const pulse = 1 + Math.sin(time * 5) * 0.08;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2.6 * k;
  ctx.beginPath();
  ctx.arc(tx, ty, 16 * k * pulse, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = rgba(accent, 0.65);
  ctx.lineWidth = 2.2 * k;
  ctx.beginPath();
  ctx.arc(tx, ty, 9.5 * k * pulse, 0, Math.PI * 2);
  ctx.stroke();
  fillCircle(ctx, tx, ty, 3.2 * k, accent);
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
      accent,
      2.6 * k,
    );
  }
  // Active player name tag inside desktop PiP only (compact PiP skips cramped tag).
  if (width >= 150) {
    const name = String(snap.activePlayerName ?? "PLAYER")
      .toUpperCase()
      .slice(0, 12);
    const pillFontSize = Math.round(clamp(height * 0.085, 9, 12.5));
    const pillH = Math.round(clamp(height * 0.15, 17, 24));
    const nameFont = `700 ${pillFontSize}px ${BLOOD_FONTS.mono}`;
    const nw = Math.min(width * 0.54, measureTextWidth(ctx, nameFont, name) + 20 * k);
    const pillX = facing >= 0 ? x + 8 * k : x + width - nw - 8 * k;
    const pillY = y + 8 * k;
    fillRoundRect(ctx, pillX, pillY, nw, pillH, 4 * k, "#0c0c0c");
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.4 * k;
    ctx.strokeRect(pillX, pillY, nw, pillH);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = BLOOD_COLORS.offwhite;
    ctx.fillText(name, pillX + nw / 2, pillY + pillH / 2 + 0.5, nw - 10 * k);
  }
  ctx.restore();

  // Bottom sign: rough red stamp bar with black bold uppercase mono weapon name.
  const sx = x - 2 * k;
  const sy = y + height - 2 * k;
  const sw = width + 4 * k;
  fillRoundRect(ctx, sx + 3 * k, sy + 5 * k, sw, signH, 4 * k, "rgba(0,0,0,0.4)");
  drawStamp(ctx, sx, sy, sw, signH, accent, 51, 2.6);
  const wname = String(snap.weaponName ?? "").toUpperCase();
  let fontSize = Math.round(23 * k);
  let wFont = `700 ${fontSize}px ${BLOOD_FONTS.mono}`;
  while (measureTextWidth(ctx, wFont, wname) > sw - 34 * k && fontSize > 11) {
    fontSize -= 1;
    wFont = `700 ${fontSize}px ${BLOOD_FONTS.mono}`;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#0a0a0a";
  ctx.fillText(wname, sx + sw / 2, sy + signH / 2 + 1 * k);
  ctx.restore();
  void getGlowSprite;
}

function drawCompactBloodBanner(
  ctx: Ctx,
  w: number,
  topY: number,
  title: string,
  sub: string,
  kind: string,
  activeTeam = 0,
): void {
  if (kind === "turn") {
    drawBloodTurnRibbon(ctx, w, topY, 46, 0.8, title, activeTeam);
    return;
  }
  const accent = /^\s*White\b/i.test(title)
    ? BLOOD_COLORS.offwhite
    : /^\s*Red\b/i.test(title)
      ? BLOOD_COLORS.redBright
      : bloodTeamColor(activeTeam);
  const maxTextW = Math.max(120, w - 56);
  let titleSize = clamp(w * 0.08, 20, 32);
  const titleFont = (size: number) => `${Math.round(size)}px ${BLOOD_FONTS.display}`;
  ctx.font = titleFont(titleSize);
  while (titleSize > 14 && ctx.measureText(title).width > maxTextW) {
    titleSize -= 1;
    ctx.font = titleFont(titleSize);
  }
  const tw = ctx.measureText(title).width;
  let subSize = clamp(w * 0.03, 10, 13);
  const subFont = (size: number) => `700 ${Math.round(size)}px ${BLOOD_FONTS.mono}`;
  ctx.font = subFont(subSize);
  while (sub && subSize > 9 && ctx.measureText(sub).width > maxTextW) {
    subSize -= 1;
    ctx.font = subFont(subSize);
  }
  const sw = sub ? ctx.measureText(sub).width : 0;
  const bw = Math.min(w - 20, Math.max(200, Math.max(tw, sw) + 56));
  const bh = sub ? 80 : 60;
  const bx = (w - bw) / 2;
  fillRoundRect(ctx, bx + 4, topY + 5, bw, bh, 6, "rgba(0,0,0,0.4)");
  const winner = kind === "winner";
  if (winner) {
    fillRoundRect(ctx, bx, topY, bw, bh, 6, accent);
    fillRoundRect(ctx, bx + 2, topY + 2, bw - 4, bh - 4, 4, "#0b0b0b");
  } else {
    drawStamp(ctx, bx, topY, bw, bh, accent, 31, 2.6);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (winner) {
    glowText(
      ctx,
      title,
      w / 2,
      topY + (sub ? 28 : bh / 2 + 1),
      titleFont(titleSize),
      accent,
      accent === BLOOD_COLORS.offwhite ? "rgba(244,240,234,0.7)" : "rgba(255,32,56,0.85)",
      10,
    );
  } else {
    ctx.font = titleFont(titleSize);
    ctx.fillStyle = "#0a0a0a";
    ctx.fillText(title, w / 2, topY + (sub ? 28 : bh / 2 + 1), bw - 28);
  }
  if (sub) {
    ctx.font = subFont(subSize);
    ctx.fillStyle = BLOOD_COLORS.offwhite;
    ctx.fillText(sub, w / 2, topY + 56, bw - 28);
  }
}

function drawCompactBloodTutorial(
  ctx: Ctx,
  w: number,
  h: number,
  topY: number,
  title: string,
  text: string,
  atBottom: boolean,
  activeTeam = 0,
): void {
  const accent = bloodTeamColor(activeTeam);
  const bw = Math.min(w - 20, 340);
  const bh = 52;
  const bx = (w - bw) / 2;
  const by = atBottom ? h - 166 : topY;
  fillRoundRect(ctx, bx + 3, by + 4, bw, bh, 5, "rgba(0,0,0,0.4)");
  fillRoundRect(ctx, bx, by, bw, bh, 5, "#0e0e0e");
  ctx.save();
  ctx.strokeStyle = rgba(accent, 0.7);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(bx, by, bw, bh);
  ctx.restore();
  fillRoundRect(ctx, bx + 4, by + 1.5, bw - 8, 2.5, 1, accent);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `16px ${BLOOD_FONTS.display}`;
  ctx.fillStyle = accent;
  ctx.fillText(title, w / 2, by + 17, bw - 24);
  ctx.font = `700 10px ${BLOOD_FONTS.mono}`;
  ctx.fillStyle = BLOOD_COLORS.offwhite;
  ctx.fillText(text, w / 2, by + 37, bw - 24);
}

function drawCompactBloodWeaponCallout(
  ctx: Ctx,
  w: number,
  topY: number,
  weaponName: string,
  activeTeam: number,
  alpha: number,
): void {
  const label = weaponName.toUpperCase();
  if (!label || alpha <= 0.01) return;
  const accent = bloodTeamColor(activeTeam);
  ctx.save();
  ctx.globalAlpha *= clamp(alpha, 0, 1);
  let fontSize = 13;
  let calloutFont = `700 ${fontSize}px ${BLOOD_FONTS.mono}`;
  const maxW = Math.max(120, w - 44);
  while (fontSize > 9 && measureTextWidth(ctx, calloutFont, label) > maxW - 24) {
    fontSize -= 1;
    calloutFont = `700 ${fontSize}px ${BLOOD_FONTS.mono}`;
  }
  const tw = measureTextWidth(ctx, calloutFont, label);
  const bw = Math.min(maxW, Math.max(124, tw + 26));
  const bh = 28;
  const bx = (w - bw) / 2;
  fillRoundRect(ctx, bx + 2, topY + 3, bw, bh, 4, "rgba(0,0,0,0.45)");
  drawStamp(ctx, bx, topY, bw, bh, accent, 53, 2.0);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#0a0a0a";
  ctx.fillText(label, w / 2, topY + bh / 2 + 0.5, bw - 18);
  ctx.restore();
}

function drawCompactBloodHud(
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
  const k = clamp(Math.min(w / 1920, h / 1080), 0.58, 1.3);
  const flipped = Boolean(snap.sidesFlipped);
  const scoreA = snap.scoreA ?? 0;
  const scoreB = snap.scoreB ?? 0;
  const activeTeam = Number(snap.activeTeam ?? 0) === 1 ? 1 : 0;
  const activeColor = bloodTeamColor(activeTeam);
  const timer = clamp(Number(snap.timer ?? 0), 0, MAX_TURN_TIME);

  ctx.save();
  ctx.textBaseline = "middle";

  for (const team of [0, 1] as const) {
    const left = teamSideLeft(team, flipped);
    const teamColor = bloodTeamColor(team);
    const hx = left ? L.margin : w - L.margin - L.headerW;
    fillRoundRect(ctx, hx, L.headerY + 3, L.headerW, L.headerH, 8, "rgba(0,0,0,0.45)");
    fillRoundRect(ctx, hx, L.headerY, L.headerW, L.headerH, 8, teamColor);
    fillRoundRect(
      ctx,
      hx + 1.5,
      L.headerY + 1.5,
      L.headerW - 3,
      L.headerH - 3,
      6.5,
      team === 0 ? BLOOD_COLORS.offwhite : BLOOD_COLORS.red,
    );
    const padX = Math.max(6, Math.round(8 * ck));
    const tx = left ? hx + padX : hx + L.headerW - padX;
    const headFg = team === 0 ? "#0a0a0a" : "#fbf3f0";
    const chars = teamChars(snap, team);
    const teamLabel = bloodTeamName(team).toUpperCase();
    const pname = teamPlayerName(snap, team).toUpperCase();
    const hasDistinctPlayer = pname.length > 0 && pname !== teamLabel;
    ctx.textAlign = left ? "left" : "right";
    ctx.font = `${Math.round(clamp(L.headerW * (hasDistinctPlayer ? 0.16 : 0.195), 13, 24))}px ${BLOOD_FONTS.display}`;
    ctx.fillStyle = headFg;
    ctx.fillText(
      teamLabel,
      tx,
      L.headerY + L.headerH * (hasDistinctPlayer ? 0.35 : 0.54),
      L.headerW - padX * 2 - 10,
    );
    if (hasDistinctPlayer) {
      ctx.font = `700 ${Math.round(clamp(L.headerW * 0.08, 9, 11.5))}px ${BLOOD_FONTS.mono}`;
      ctx.fillStyle = team === 0 ? "rgba(10,10,10,0.78)" : "rgba(251,243,240,0.88)";
      ctx.fillText(pname, tx, L.headerY + L.headerH * 0.72, L.headerW - padX * 2 - 10);
    }
    void chars;
    if (team === activeTeam) {
      const dotX = left ? hx + L.headerW - padX * 0.55 : hx + padX * 0.55;
      fillCircle(
        ctx,
        dotX,
        L.headerY + L.headerH * 0.33,
        Math.max(2.5, 3 * ck),
        team === 0 ? "#0a0a0a" : "#fbf3f0",
      );
    }

    for (let j = 0; j < 6; j++) {
      const c = chars[j];
      const bx = left ? L.leftFirstBadgeX + j * L.badgeStep : L.rightFirstBadgeX - j * L.badgeStep;
      const by = L.badgeY;
      const r = L.badgeRadius;
      const bScale = r / 24;
      if (!c) {
        fillCircle(ctx, bx, by, r, "rgba(0,0,0,0.42)");
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(227,225,221,0.18)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        continue;
      }
      if (!c.alive) {
        fillCircle(ctx, bx, by, r, "#050505");
        ctx.beginPath();
        ctx.arc(bx, by, r - 1.5 * bScale, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,64,87,0.55)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        drawSkull(ctx, bx, by + 1, r * 0.68, "#f4f0ea");
        continue;
      }
      const charIdx = Math.max(0, CHAR_IDS.indexOf(c.charId));
      if (c.active) {
        const pulse = 1 + Math.sin(time * 4.2) * 0.035;
        drawGlow(ctx, bx, by, (r + 10 * bScale) * 2.6, teamColor, 0.7);
        fillCircle(ctx, bx, by, (r + 3.2 * bScale + 1.5) * pulse, rgba(teamColor, 0.34));
        fillCircle(ctx, bx, by, r + 3 * bScale, teamColor);
        drawHeadPortrait(ctx, charIdx, bx, by, r, {
          bg: "#3a0d16",
          ring: "#ffe9e6",
          ringWidth: 1.8 * bScale,
          time,
          blood: true,
        });
      } else {
        fillCircle(ctx, bx, by, r + 2 * bScale, "rgba(227,225,221,0.55)");
        drawHeadPortrait(ctx, charIdx, bx, by, r, {
          bg: "#241014",
          ring: "#1a1214",
          ringWidth: 1.5 * bScale,
          time,
          blood: true,
        });
      }
    }
  }

  // Compact black/crimson scoreboard card.
  const sx = L.scoreX;
  const sy = L.scoreY;
  const sw = L.scoreW;
  const sh = L.scoreH;
  fillRoundRect(ctx, sx, sy + 3, sw, sh, 8, "rgba(0,0,0,0.45)");
  fillRoundRect(ctx, sx, sy, sw, sh, 8, BLOOD_COLORS.red);
  fillRoundRect(ctx, sx + 1.5, sy + 1.5, sw - 3, sh - 3, 6.5, "#0b0b0b");
  const innerPad = Math.max(6, Math.round(8 * ck));
  ctx.textAlign = "left";
  ctx.font = `700 ${Math.round(clamp(sw * 0.075, 8.5, 11))}px ${BLOOD_FONTS.mono}`;
  ctx.fillStyle = "#b8b0b1";
  ctx.fillText(
    modePennant(String(snap.mode ?? "bo5")).toUpperCase(),
    sx + innerPad,
    sy + Math.round(sh * 0.18),
  );
  const timerText = `${Math.max(0, Math.ceil(timer - 0.001))}s`;
  ctx.textAlign = "right";
  ctx.fillStyle = timer <= 5 ? BLOOD_COLORS.redBright : BLOOD_COLORS.offwhite;
  ctx.fillText(timerText, sx + sw - innerPad, sy + Math.round(sh * 0.18));
  const scoreY = sy + Math.round(sh * 0.54);
  const scoreSize = Math.round(clamp(sw * 0.22, 19, 33));
  const scoreFont = `${scoreSize}px ${BLOOD_FONTS.serif}`;
  const cx = w / 2;
  ctx.textAlign = "right";
  glowText(
    ctx,
    String(scoreA),
    cx - 8,
    scoreY,
    scoreFont,
    BLOOD_COLORS.offwhite,
    "rgba(244,240,234,0.72)",
    8,
  );
  ctx.textAlign = "center";
  ctx.font = `${Math.round(clamp(sw * 0.15, 15, 24))}px ${BLOOD_FONTS.serif}`;
  ctx.fillStyle = BLOOD_COLORS.greyDim;
  ctx.fillText("-", cx, scoreY - 1);
  ctx.textAlign = "left";
  glowText(
    ctx,
    String(scoreB),
    cx + 8,
    scoreY,
    scoreFont,
    BLOOD_COLORS.redText,
    "rgba(255,32,56,0.85)",
    8,
  );
  const barX = sx + innerPad;
  const barW = sw - innerPad * 2;
  const barH = Math.max(4, Math.round(5 * ck));
  const barY = sy + sh - Math.round(9 * ck) - barH;
  fillRoundRect(ctx, barX, barY, barW, barH, 2, "#221619");
  const frac = clamp(timer / MAX_TURN_TIME, 0, 1);
  if (frac > 0.01) {
    fillRoundRect(
      ctx,
      barX,
      barY,
      Math.max(barH, barW * frac),
      barH,
      2,
      timer <= 5 ? BLOOD_COLORS.redText : activeColor,
    );
  }
  ctx.restore();

  const isEndPhase = snap.phase === "roundEnd" || snap.phase === "matchEnd";
  const compactK = clamp(Math.min(w / 1920, h / 1080), 0.58, 1.3);
  const compactBanner = !isEndPhase ? snap.banner : null;
  const compactHasBanner = Boolean(compactBanner && compactBanner.title);
  const compactCallout =
    !isEndPhase && snap.phase === "aim" && Boolean(snap.weaponName) && weaponCalloutAlpha > 0.01;
  const compactTutorial = !isEndPhase && Boolean(snap.tutorialTitle);
  if (!isEndPhase && snap.cam?.pip) {
    drawBloodPip(
      ctx,
      w,
      h,
      compactK,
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
    drawCompactBloodBanner(
      ctx,
      w,
      L.hudBottom + 10,
      bloodRemapTeamText(String(banner.title)),
      bloodRemapTeamText(String(banner.sub ?? "")),
      String(banner.kind ?? "info"),
      activeTeam,
    );
  }
  if (!isEndPhase && snap.phase === "aim" && snap.weaponName && weaponCalloutAlpha > 0.01) {
    const bannerH = hasBanner ? (banner?.kind === "turn" ? 54 : banner?.sub ? 86 : 66) : 0;
    const calloutTop = hasBanner ? L.hudBottom + 10 + bannerH + 8 : L.hudBottom + 10;
    drawCompactBloodWeaponCallout(
      ctx,
      w,
      calloutTop,
      String(snap.weaponName),
      activeTeam,
      weaponCalloutAlpha,
    );
  }
  if (!isEndPhase && snap.tutorialTitle) {
    drawCompactBloodTutorial(
      ctx,
      w,
      h,
      L.hudBottom + 10,
      bloodRemapTeamText(String(snap.tutorialTitle)),
      bloodRemapTeamText(String(snap.tutorialText ?? "")),
      Boolean(banner && banner.title),
      activeTeam,
    );
  }
  if (!isEndPhase && snap.triggerHint) {
    const text = "TAP!";
    const pulse = 1 + Math.sin(time * 9) * 0.025;
    const tw = measureTextWidth(ctx, `20px ${BLOOD_FONTS.display}`, text);
    const bw = tw + 34;
    const bh = 38;
    const bx = cx - bw / 2;
    const by = h - 128;
    ctx.save();
    ctx.translate(cx, by + bh / 2);
    ctx.scale(pulse, pulse);
    ctx.translate(-cx, -(by + bh / 2));
    fillRoundRect(ctx, bx + 3, by + 4, bw, bh, 5, "rgba(0,0,0,0.4)");
    drawStamp(ctx, bx, by, bw, bh, BLOOD_COLORS.red, 21, 2.4);
    ctx.textAlign = "center";
    ctx.font = `20px ${BLOOD_FONTS.display}`;
    ctx.fillStyle = "#0a0a0a";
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
    const tw = measureTextWidth(ctx, `700 10px ${BLOOD_FONTS.mono}`, text);
    const bw = tw + 22;
    const bh = 24;
    const py = h - 76;
    fillRoundRect(ctx, cx - bw / 2, py, bw, bh, 3, "#0e0e0e");
    ctx.save();
    ctx.strokeStyle = rgba(activeColor, 0.65);
    ctx.lineWidth = 1.2;
    ctx.strokeRect(cx - bw / 2, py, bw, bh);
    ctx.restore();
    ctx.textAlign = "center";
    ctx.fillStyle = BLOOD_COLORS.offwhite;
    ctx.fillText(text, cx, py + bh / 2);
  }
  ctx.restore();

  if (!isEndPhase && snap.phase === "countdown" && (snap.countdown ?? 0) > 0) {
    drawBloodCountdown(ctx, w, h, k, snap);
  }
  if (snap.paused) {
    ctx.save();
    ctx.fillStyle = "rgba(9,9,9,0.68)";
    ctx.fillRect(0, 0, w, h);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    const text = "PAUSED";
    const font = `${Math.round(clamp(w * 0.14, 48, 74))}px ${BLOOD_FONTS.display}`;
    const px = w / 2;
    const py = h / 2;
    ctx.font = font;
    ctx.strokeStyle = "#050505";
    ctx.lineWidth = 8;
    ctx.strokeText(text, px, py);
    glowText(ctx, text, px, py, font, BLOOD_COLORS.red, "rgba(255,32,56,0.8)", 12);
    ctx.restore();
  }
}

// ---------- World-space overlays (blood) ----------

export function drawBloodAimAndTraj(
  ctx: Ctx,
  t: ViewTransform,
  snap: SnapshotMsg,
  time: number,
  localDrag?: LocalDrag | null,
  cssW = 1920,
): void {
  const aim = snap.activeAim;
  const traj = snap.traj ?? [];
  const activeTeam = Number(snap.activeTeam ?? 0) === 1 ? 1 : 0;
  const accent = bloodTeamColor(activeTeam);
  const red = accent;
  if (aim && aim.visible) {
    // Trajectory: solid white/red dots with contrasting outlines, resampled in
    // screen space so dots never overlap on narrow viewports.
    const dotR = trajectoryDotRadius(cssW);
    const dots = layoutTrajectory(traj, t, dotR);
    if (dots.length > 0) {
      const outline = trajectoryDotOutline(dotR);
      ctx.save();
      for (const dot of dots) {
        ctx.beginPath();
        ctx.arc(dot.x, dot.y, dotR, 0, Math.PI * 2);
        ctx.fillStyle = activeTeam === 0 ? BLOOD_COLORS.offwhite : BLOOD_COLORS.red;
        ctx.fill();
        ctx.strokeStyle = activeTeam === 0 ? "#0a0a0a" : "rgba(244,240,234,0.92)";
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
    // Single clean character-anchored slingshot band with dark + off-white outline.
    ctx.save();
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.strokeStyle = "#050505";
    ctx.lineWidth = 11 * scaleK;
    ctx.stroke();
    ctx.strokeStyle = BLOOD_COLORS.offwhite;
    ctx.lineWidth = 8 * scaleK;
    ctx.stroke();
    ctx.strokeStyle = red;
    ctx.lineWidth = 5.4 * scaleK;
    ctx.stroke();
    ctx.restore();
    // Fork anchor ring at the launcher.
    ctx.beginPath();
    ctx.arc(x0, y0, 9 * scaleK, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(227,225,221,0.85)";
    ctx.fill();
    ctx.strokeStyle = "#050505";
    ctx.lineWidth = 3 * scaleK;
    ctx.stroke();
    // Pull knob at the finger end.
    const knobR = 12 * scaleK;
    drawGlow(ctx, x1, y1, knobR * 5, red, 0.55);
    fillCircle(ctx, x1, y1, knobR + 3 * scaleK, "#050505");
    fillCircle(ctx, x1, y1, knobR, red);
    ctx.beginPath();
    ctx.arc(x1, y1, knobR * 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.2 * scaleK;
    ctx.stroke();
    fillCircle(ctx, x1, y1, knobR * 0.24, "#ffffff");
  }
  void localDrag;
  void time;
}

const bloodBinTrajOut = new Float32Array(256);

export function drawBloodAimAndTrajBin(
  ctx: Ctx,
  t: ViewTransform,
  frame: LiveFrame,
  time: number,
  localDrag?: LocalDrag | null,
  cssW = 1920,
): void {
  if (!frame.aimVisible) return;
  const activeTeam = frame.activeTeam === 1 ? 1 : 0;
  const red = bloodTeamColor(activeTeam);
  const dotR = trajectoryDotRadius(cssW);
  const dotCount = layoutTrajectoryBin(
    frame.buf,
    frame.trajOff,
    frame.trajCount,
    t,
    dotR,
    bloodBinTrajOut,
  );
  if (dotCount > 0) {
    const outline = trajectoryDotOutline(dotR);
    ctx.save();
    ctx.fillStyle = activeTeam === 0 ? BLOOD_COLORS.offwhite : BLOOD_COLORS.red;
    ctx.strokeStyle = activeTeam === 0 ? "#0a0a0a" : "rgba(244,240,234,0.92)";
    ctx.lineWidth = outline;
    for (let i = 0; i < dotCount; i++) {
      ctx.beginPath();
      ctx.arc(bloodBinTrajOut[i * 2]!, bloodBinTrajOut[i * 2 + 1]!, dotR, 0, Math.PI * 2);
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
  ctx.strokeStyle = "#050505";
  ctx.lineWidth = 11 * scaleK;
  ctx.stroke();
  ctx.strokeStyle = BLOOD_COLORS.offwhite;
  ctx.lineWidth = 8 * scaleK;
  ctx.stroke();
  ctx.strokeStyle = red;
  ctx.lineWidth = 5.4 * scaleK;
  ctx.stroke();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(x0, y0, 9 * scaleK, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(227,225,221,0.85)";
  ctx.fill();
  ctx.strokeStyle = "#050505";
  ctx.lineWidth = 3 * scaleK;
  ctx.stroke();
  const knobR = 12 * scaleK;
  drawGlow(ctx, x1, y1, knobR * 5, red, 0.55);
  fillCircle(ctx, x1, y1, knobR + 3 * scaleK, "#050505");
  fillCircle(ctx, x1, y1, knobR, red);
  ctx.beginPath();
  ctx.arc(x1, y1, knobR * 0.5, 0, Math.PI * 2);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2.2 * scaleK;
  ctx.stroke();
  fillCircle(ctx, x1, y1, knobR * 0.24, "#ffffff");
  void localDrag;
  void time;
}

export function drawBloodWorldPrompts(
  ctx: Ctx,
  t: ViewTransform,
  snap: SnapshotMsg,
  time: number,
  cssW = 0,
  cssH = 0,
): void {
  const scaleK = clamp(t.scale / 14, 0.72, 1.5);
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
        BLOOD_COLORS.redBright,
      );
      ctx.beginPath();
      ctx.moveTo(mx, my - 7);
      ctx.lineTo(mx + 8, my + 5);
      ctx.lineTo(mx - 8, my + 5);
      ctx.closePath();
      ctx.strokeStyle = "#0a0a0a";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
      shown += 1;
    }
  }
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
    const numFont = `${Math.round(68 * scaleK)}px ${BLOOD_FONTS.serif}`;
    ctx.font = numFont;
    ctx.strokeStyle = "#0a0506";
    ctx.lineWidth = 10 * scaleK;
    ctx.strokeText(String(hz.turns), 0, 0);
    glowText(
      ctx,
      String(hz.turns),
      0,
      0,
      numFont,
      BLOOD_COLORS.redBright,
      "rgba(255,32,56,0.9)",
      16 * scaleK,
    );
    stampedLabel(
      ctx,
      "TURNS",
      0,
      42 * scaleK,
      `700 ${Math.round(13 * scaleK)}px ${BLOOD_FONTS.mono}`,
      10 * scaleK,
      22 * scaleK,
      91,
    );
    ctx.restore();
  }
  // Floating crimson bounce countdown above bullets with optional 7th element counter > 0.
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
      const cFont = `${Math.round(38 * scaleK)}px ${BLOOD_FONTS.display}`;
      ctx.font = cFont;
      ctx.strokeStyle = "#0a0a0a";
      ctx.lineWidth = 7 * scaleK;
      ctx.strokeText(String(counter), cx, cy);
      glowText(
        ctx,
        String(counter),
        cx,
        cy,
        cFont,
        BLOOD_COLORS.redBright,
        "rgba(255,32,56,0.85)",
        10 * scaleK,
      );
      ctx.restore();
    }
  }
  const tp = snap.tapPrompt;
  if (tp) {
    const rawX = t.sx(Number(tp.x));
    const rawY = t.sy(Number(tp.y));
    const count =
      typeof tp.count === "number" && Number.isFinite(tp.count) && tp.count > 0
        ? Math.round(tp.count)
        : 0;
    const bounce = Math.abs(Math.sin(time * 6.2)) * 10 * scaleK;
    const bw = 118 * scaleK;
    const bh = count > 0 ? 80 * scaleK : 54 * scaleK;
    const safeTop = cssW > 0 && cssH > 0 ? hudTopInset(cssW, cssH) + 12 : 12;
    const x = cssW > 0 ? clamp(rawX, bw / 2 + 12, Math.max(bw / 2 + 12, cssW - bw / 2 - 12)) : rawX;
    const rawBy = rawY - bh - 20 * scaleK - bounce;
    const by = cssH > 0 ? clamp(rawBy, safeTop, Math.max(safeTop, cssH - bh - 68)) : rawBy;
    const bx = x - bw / 2;
    ctx.save();
    ctx.translate(x, by + bh + bounce * 0.35);
    ctx.rotate(Math.sin(time * 4) * 0.04);
    ctx.translate(-x, -(by + bh + bounce * 0.35));
    // Dark shadow + tail.
    fillRoundRect(ctx, bx + 4 * scaleK, by + 5 * scaleK, bw, bh, 6 * scaleK, "rgba(0,0,0,0.4)");
    fillPoly(
      ctx,
      [
        [x - 12 * scaleK, by + bh - 2],
        [x + 12 * scaleK, by + bh - 2],
        [x + 2 * scaleK, by + bh + 16 * scaleK],
      ],
      BLOOD_COLORS.red,
    );
    drawStamp(ctx, bx, by, bw, bh, BLOOD_COLORS.red, 61, 2.6);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `${Math.round(34 * scaleK)}px ${BLOOD_FONTS.display}`;
    ctx.fillStyle = "#0a0a0a";
    ctx.fillText("TAP !!", x, count > 0 ? by + 26 * scaleK : by + bh / 2 + 2 * scaleK);
    if (count > 0) {
      ctx.font = `${Math.round(32 * scaleK)}px ${BLOOD_FONTS.display}`;
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#0a0a0a";
      ctx.lineWidth = 4.5 * scaleK;
      ctx.strokeText(String(count), x, by + 59 * scaleK);
      ctx.fillStyle = BLOOD_COLORS.offwhite;
      ctx.fillText(String(count), x, by + 59 * scaleK);
    }
    ctx.restore();
  }
  void fillEllipse;
}

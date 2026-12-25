// Pure layout geometry for the big-screen HUD.
//
// Desktop keeps the original ribbons/pennant geometry. Narrow phone screens
// switch to a compact two-row HUD: team headers + center scoreboard on top,
// then 6 badges per team with the active player name pill in the center gap.

export const COMPACT_HUD_WIDTH = 760;

export interface CompactHudLayout {
  ck: number;
  margin: number;
  headerY: number;
  headerW: number;
  headerH: number;
  headerGap: number;
  scoreX: number;
  scoreY: number;
  scoreW: number;
  scoreH: number;
  badgeRadius: number;
  badgeGap: number;
  badgeStep: number;
  badgeY: number;
  leftFirstBadgeX: number;
  rightFirstBadgeX: number;
  rowSpan: number;
  centerGapW: number;
  hudBottom: number;
}

function clampNum(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

export function isCompactHudWidth(width: number): boolean {
  return Number.isFinite(width) && width > 0 && width < COMPACT_HUD_WIDTH;
}

export function compactHudLayout(width: number): CompactHudLayout {
  const w = Number.isFinite(width) && width > 0 ? width : 390;
  const ck = clampNum(w / 390, 0.8, 1.1);
  const margin = Math.round(8 * ck);
  const headerGap = Math.max(3, Math.round(4 * ck));
  const headerW = Math.max(Math.round(84 * ck), Math.floor(w * 0.3));
  const headerH = Math.round(50 * ck);
  const headerY = margin;
  const scoreX = margin + headerW + headerGap;
  const scoreW = Math.max(72, w - scoreX * 2);
  const scoreY = Math.max(2, margin - Math.round(2 * ck));
  const scoreH = headerH + Math.round(8 * ck);
  const badgeRadius = clampNum(w * 0.028, 9, 13);
  const badgeGap = clampNum(w * 0.006, 2, 3.5);
  const badgeStep = 2 * badgeRadius + badgeGap;
  const rowSpan = 12 * badgeRadius + 5 * badgeGap;
  const rowGap = Math.max(4, Math.round(5 * ck));
  const badgeY = headerY + headerH + rowGap + badgeRadius;
  const leftFirstBadgeX = margin + badgeRadius;
  const rightFirstBadgeX = w - margin - badgeRadius;
  const centerGapW = Math.max(0, w - margin * 2 - rowSpan * 2);
  const hudBottom = Math.max(scoreY + scoreH, badgeY + badgeRadius) + margin;
  return {
    ck,
    margin,
    headerY,
    headerW,
    headerH,
    headerGap,
    scoreX,
    scoreY,
    scoreW,
    scoreH,
    badgeRadius,
    badgeGap,
    badgeStep,
    badgeY,
    leftFirstBadgeX,
    rightFirstBadgeX,
    rowSpan,
    centerGapW,
    hudBottom,
  };
}

/** Top of the arena safe area below the HUD, matching what drawHud renders. */
export function hudTopInset(width: number, height: number): number {
  if (isCompactHudWidth(width)) {
    return Math.min(
      compactHudLayout(width).hudBottom + 8,
      Math.max(72, Math.max(1, height) * 0.35),
    );
  }
  const k = clampNum(Math.min(width / 1920, height / 1080), 0.58, 1.3);
  return clampNum(104 * k, 58, 126);
}

/** Bottom of the top preview/banner band used by lobby layout previews. */
export function previewBannerBottom(width: number, height: number): number {
  if (isCompactHudWidth(width)) {
    return compactHudLayout(width).hudBottom + 4;
  }
  const k = clampNum(Math.min(width / 1920, height / 1080), 0.58, 1.3);
  return clampNum(104 * k, 60, 126);
}

export interface CompactPipBox {
  x: number;
  y: number;
  width: number;
  height: number;
  k: number;
}

/** Compact HUD PiP placement: active team's side below the HUD cards. */
export function compactPipBox(
  w: number,
  h: number,
  hudBottom: number,
  activeTeam: number,
  sidesFlipped: boolean,
  hasBanner: boolean,
  bannerSub: boolean,
  hasCallout: boolean,
  hasTutorial: boolean,
): CompactPipBox {
  const width = clampNum(Math.min(w * 0.26, h * 0.22), 92, 132);
  const height = Math.round(width * 0.6);
  const margin = clampNum(w * 0.02, 6, 10);
  const whiteLeft = !sidesFlipped;
  const left = activeTeam === 0 ? whiteLeft : !whiteLeft;
  const x = left ? margin : Math.max(margin, w - width - margin);
  let y = hudBottom + 8;
  if (hasBanner) {
    y = hudBottom + 10 + (bannerSub ? 88 : 68);
  }
  if (hasCallout) {
    const calloutBottom = hasBanner
      ? hudBottom + 10 + (bannerSub ? 86 : 66) + 8 + 30
      : hudBottom + 10 + 30;
    y = Math.max(y, calloutBottom + 8);
  } else if (!hasBanner && hasTutorial) {
    y = Math.max(y, hudBottom + 10 + 52 + 8);
  }
  const k = clampNum(Math.min(w / 1920, h / 1080), 0.58, 1.3);
  return { x, y, width, height, k };
}

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMPACT_HUD_WIDTH,
  compactHudLayout,
  hudTopInset,
  isCompactHudWidth,
  previewBannerBottom,
} from "../src/render/hud-layout";
import { computeGlobalFit } from "../src/camera";

test("compact HUD activates only for narrow widths", () => {
  assert.equal(isCompactHudWidth(390), true);
  assert.equal(isCompactHudWidth(320), true);
  assert.equal(isCompactHudWidth(COMPACT_HUD_WIDTH - 1), true);
  assert.equal(isCompactHudWidth(COMPACT_HUD_WIDTH), false);
  assert.equal(isCompactHudWidth(844), false);
  assert.equal(isCompactHudWidth(1920), false);
  assert.equal(isCompactHudWidth(0), false);
});

test("compact HUD geometry fits 390px without overlap and keeps symmetric rows", () => {
  for (const w of [320, 360, 390, 430, 760 - 1]) {
    const L = compactHudLayout(w);
    // Team headers and center card fit inside the viewport.
    assert.ok(L.margin >= 0, `${w} margin`);
    assert.ok(L.headerY >= 0, `${w} headerY`);
    assert.ok(L.headerW > 0 && L.headerH > 0, `${w} header size`);
    const leftHeaderEnd = L.margin + L.headerW;
    assert.ok(L.scoreX >= leftHeaderEnd + L.headerGap - 1e-6, `${w} score overlaps left header`);
    const rightHeaderStart = w - L.margin - L.headerW;
    assert.ok(
      L.scoreX + L.scoreW <= rightHeaderStart - L.headerGap + 1e-6,
      `${w} score overlaps right header`,
    );
    assert.ok(L.scoreX >= L.margin, `${w} score x`);
    assert.ok(L.scoreW >= 72, `${w} score width`);

    // Badges: 6 per team fit inside the viewport and both rows leave a center gap.
    const r = L.badgeRadius;
    const leftRowRight = L.margin + L.rowSpan;
    const rightRowLeft = w - L.margin - L.rowSpan;
    assert.ok(leftRowRight + 1 <= rightRowLeft, `${w} badge rows overlap`);
    assert.ok(Math.abs(L.centerGapW - (rightRowLeft - leftRowRight)) < 1e-6, `${w} center gap`);
    assert.ok(L.leftFirstBadgeX - r >= L.margin - 1e-6, `${w} left badge start`);
    assert.ok(L.rightFirstBadgeX + r <= w - L.margin + 1e-6, `${w} right badge end`);
    const lastLeft = L.leftFirstBadgeX + 5 * L.badgeStep;
    assert.ok(lastLeft + r <= w / 2, `${w} left badges cross center`);
    const lastRight = L.rightFirstBadgeX - 5 * L.badgeStep;
    assert.ok(lastRight - r >= w / 2, `${w} right badges cross center`);

    // Badge row sits below the header row.
    assert.ok(L.badgeY - r >= L.headerY + L.headerH, `${w} badges overlap headers`);
    assert.ok(L.hudBottom >= L.badgeY + r, `${w} hudBottom too small`);
    assert.ok(L.hudBottom < 130, `${w} compact HUD too tall`);
  }
});

test("compact camera safe-top and preview band clear the compact HUD", () => {
  for (const [w, h] of [
    [390, 844],
    [360, 780],
    [844, 390],
  ] as const) {
    const L = compactHudLayout(w);
    const inset = hudTopInset(w, h);
    const preview = previewBannerBottom(w, h);
    if (isCompactHudWidth(w)) {
      assert.ok(inset >= L.hudBottom, `${w}x${h} safeTop ${inset} below HUD ${L.hudBottom}`);
      assert.ok(preview >= L.hudBottom, `${w}x${h} preview ${preview} below HUD ${L.hudBottom}`);
      assert.ok(preview < inset, `${w}x${h} preview band should be above arena top`);
    } else {
      // Desktop / landscape keeps the original inset values.
      const k = Math.max(0.58, Math.min(1.3, Math.min(w / 1920, h / 1080)));
      assert.ok(Math.abs(inset - Math.max(58, Math.min(126, 104 * k))) < 1e-6);
      assert.ok(Math.abs(preview - Math.max(60, Math.min(126, 104 * k))) < 1e-6);
    }
  }
  const bounds = { minX: -84, maxX: 84, minY: -41.8, maxY: -18 };
  const fit = computeGlobalFit(bounds, 390, 844);
  assert.ok(fit.scale > 0);
  assert.ok(fit.groundScreenY > hudTopInset(390, 844));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMPACT_HUD_WIDTH,
  compactHudLayout,
  compactPipBox,
  hudTopInset,
  isCompactHudWidth,
  previewBannerBottom,
} from "../src/render/hud-layout";
import { computeGlobalFit } from "../src/camera";
import {
  WEAPON_CALLOUT_FADE_SECONDS,
  WEAPON_CALLOUT_SECONDS,
  createWeaponCalloutState,
  stepWeaponCallout,
} from "../src/render/weapon-callout";
import type { SnapshotMsg } from "../src/protocol";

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
  const fit = computeGlobalFit(390, 844);
  assert.ok(fit.scale > 0);
  assert.ok(fit.groundScreenY > hudTopInset(390, 844));
});

function aimSnap(overrides: Partial<SnapshotMsg> = {}): SnapshotMsg {
  return {
    t: "snapshot",
    phase: "aim",
    round: 1,
    activeTeam: 0,
    activeCharId: "pete",
    weaponId: "citation",
    weaponName: "Violation Notice",
    paused: false,
    ...overrides,
  };
}

test("compact PiP clears banner and callout cards without overlap", () => {
  for (const w of [320, 360, 390, 430]) {
    const L = compactHudLayout(w);
    const withBannerAndCallout = compactPipBox(
      w,
      844,
      L.hudBottom,
      0,
      false,
      true,
      false,
      true,
      false,
    );
    const bannerBottom = L.hudBottom + 10 + 66;
    const calloutTop = bannerBottom + 8;
    const calloutBottom = calloutTop + 30;
    assert.ok(withBannerAndCallout.y >= calloutBottom + 8 - 1e-6, `${w} PiP overlaps callout`);
    assert.ok(withBannerAndCallout.y + withBannerAndCallout.height <= 844, `${w} PiP off bottom`);
    const calloutOnly = compactPipBox(w, 844, L.hudBottom, 1, true, false, false, true, false);
    assert.ok(calloutOnly.y >= L.hudBottom + 10 + 30 + 8 - 1e-6, `${w} callout-only PiP overlap`);
    assert.ok(calloutOnly.x >= 0 && calloutOnly.x + calloutOnly.width <= w, `${w} PiP off side`);
  }
});

test("weapon callout stays visible then auto-hides after 5 seconds", () => {
  const state = createWeaponCalloutState();
  const s = aimSnap();

  const f0 = stepWeaponCallout(state, s, 0.016);
  assert.equal(f0.visible, true);
  assert.equal(f0.alpha, 1);
  assert.equal(f0.elapsed, 0);

  const beforeFade = WEAPON_CALLOUT_SECONDS - WEAPON_CALLOUT_FADE_SECONDS - 0.1;
  const f1 = stepWeaponCallout(state, s, beforeFade);
  assert.equal(f1.visible, true);
  assert.equal(f1.alpha, 1);

  const fMidFade = stepWeaponCallout(state, s, 0.25);
  assert.equal(fMidFade.visible, true);
  assert.ok(
    fMidFade.alpha > 0 && fMidFade.alpha < 1,
    `expected fading alpha, got ${fMidFade.alpha}`,
  );

  const fDone = stepWeaponCallout(state, s, 0.5);
  assert.equal(fDone.visible, false);
  assert.equal(fDone.alpha, 0);
  assert.ok(fDone.elapsed >= WEAPON_CALLOUT_SECONDS);
});

test("weapon callout pauses while paused and resets on turn or weapon change", () => {
  const state = createWeaponCalloutState();
  const s = aimSnap();
  stepWeaponCallout(state, s, 0.016);
  stepWeaponCallout(state, s, 2.0);
  assert.ok(Math.abs(state.elapsed - 2.0) < 1e-6);

  // Timer freezes while paused.
  const fPaused = stepWeaponCallout(state, aimSnap({ paused: true }), 4.0);
  assert.equal(fPaused.visible, true);
  assert.equal(fPaused.alpha, 1);
  assert.ok(Math.abs(state.elapsed - 2.0) < 1e-6);

  // Expire the callout.
  const fExpired = stepWeaponCallout(state, s, 3.5);
  assert.equal(fExpired.visible, false);

  // Switching turn or weapon resets cleanly.
  const fNextTeam = stepWeaponCallout(
    state,
    aimSnap({
      activeTeam: 1,
      activeCharId: "chad",
      weaponId: "skyrocket",
      weaponName: "Skyrocket Loop",
    }),
    0.016,
  );
  assert.equal(fNextTeam.visible, true);
  assert.equal(fNextTeam.alpha, 1);
  assert.equal(fNextTeam.elapsed, 0);

  // Leaving aim and returning to aim (even with the same character) resets cleanly.
  stepWeaponCallout(
    state,
    aimSnap({
      activeTeam: 1,
      activeCharId: "chad",
      weaponId: "skyrocket",
      weaponName: "Skyrocket Loop",
    }),
    6.0,
  );
  const fFlight = stepWeaponCallout(state, aimSnap({ phase: "flight" }), 0.016);
  assert.equal(fFlight.visible, false);
  const fNextAim = stepWeaponCallout(
    state,
    aimSnap({
      activeTeam: 1,
      activeCharId: "chad",
      weaponId: "skyrocket",
      weaponName: "Skyrocket Loop",
    }),
    0.016,
  );
  assert.equal(fNextAim.visible, true);
  assert.equal(fNextAim.alpha, 1);
  assert.equal(fNextAim.elapsed, 0);
});

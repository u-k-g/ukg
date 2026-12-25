// Pure 5-second auto-hide timer for the big-screen weapon callout (PiP card
// on desktop/landscape, compact weapon pill on mobile portrait).

import type { SnapshotMsg } from "../protocol";

export const WEAPON_CALLOUT_SECONDS = 5.0;
export const WEAPON_CALLOUT_FADE_SECONDS = 0.35;

export interface WeaponCalloutState {
  key: string;
  elapsed: number;
  active: boolean;
  weaponName: string;
}

export interface WeaponCalloutFrame {
  visible: boolean;
  alpha: number;
  elapsed: number;
  weaponName: string;
}

export function createWeaponCalloutState(): WeaponCalloutState {
  return { key: "", elapsed: 0, active: false, weaponName: "" };
}

export function weaponCalloutTurnKey(snap: SnapshotMsg): string {
  return `${snap.round ?? 0}|${snap.activeTeam ?? 0}|${snap.activeCharId ?? ""}|${snap.weaponId ?? ""}`;
}

export function stepWeaponCallout(
  state: WeaponCalloutState,
  snap: SnapshotMsg | null,
  dt: number,
): WeaponCalloutFrame {
  if (!snap || snap.phase !== "aim" || !snap.weaponName) {
    state.key = "";
    state.elapsed = 0;
    state.active = false;
    state.weaponName = "";
    return { visible: false, alpha: 0, elapsed: 0, weaponName: "" };
  }
  const key = weaponCalloutTurnKey(snap);
  const name = String(snap.weaponName);
  if (!state.active || state.key !== key) {
    state.key = key;
    state.elapsed = 0;
    state.active = true;
    state.weaponName = name;
  } else {
    state.weaponName = name;
    if (!snap.paused && Number.isFinite(dt) && dt > 0) {
      state.elapsed += dt;
    }
  }
  if (state.elapsed >= WEAPON_CALLOUT_SECONDS) {
    return { visible: false, alpha: 0, elapsed: state.elapsed, weaponName: name };
  }
  const fadeStart = WEAPON_CALLOUT_SECONDS - WEAPON_CALLOUT_FADE_SECONDS;
  const alpha =
    state.elapsed <= fadeStart
      ? 1
      : Math.max(0, (WEAPON_CALLOUT_SECONDS - state.elapsed) / WEAPON_CALLOUT_FADE_SECONDS);
  return { visible: alpha > 0.01, alpha, elapsed: state.elapsed, weaponName: name };
}

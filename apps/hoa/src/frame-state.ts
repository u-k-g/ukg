// Zero-allocation reusable frame state bridging WASM binary f32 frames
// (and legacy SnapshotMsg fixtures) to the WebGL2 / Canvas2D renderers and HUD.

import {
  BODY_STRIDE,
  BULLET_STRIDE,
  CHAR_STRIDE,
  FRAME_CAM_NAMES,
  FRAME_FLAG_AIM_VISIBLE,
  FRAME_FLAG_CAN_KAMIKAZE,
  FRAME_FLAG_CAM_PIP,
  FRAME_FLAG_HAS_HAZARD_TURNS,
  FRAME_FLAG_HAS_SOUND_EVENTS,
  FRAME_FLAG_HAS_TAP_PROMPT,
  FRAME_FLAG_PASS_PLAY,
  FRAME_FLAG_PAUSED,
  FRAME_FLAG_SIDES_FLIPPED,
  FRAME_FLAG_TRIGGER_HINT,
  FRAME_HEADER_FLOATS,
  FRAME_H_ACTIVE_TEAM,
  FRAME_H_AIM_ANGLE,
  FRAME_H_AIM_POWER,
  FRAME_H_AIM_X,
  FRAME_H_AIM_Y,
  FRAME_H_BODY_COUNT,
  FRAME_H_BODY_MOVE_SEQ,
  FRAME_H_BULLET_COUNT,
  FRAME_H_CAM_MODE,
  FRAME_H_CAM_SHAKE,
  FRAME_H_CAM_X,
  FRAME_H_CAM_Y,
  FRAME_H_CAM_ZOOM,
  FRAME_H_CHAR_COUNT,
  FRAME_H_COUNTDOWN,
  FRAME_H_FLAGS,
  FRAME_H_FX_COUNT,
  FRAME_H_HAZARD_TURNS,
  FRAME_H_HAZARD_X,
  FRAME_H_HAZARD_Y,
  FRAME_H_LOBBY_REV,
  FRAME_H_META_REV,
  FRAME_H_PHASE_CODE,
  FRAME_H_ROUND,
  FRAME_H_SCORE_A,
  FRAME_H_SCORE_B,
  FRAME_H_TAP_PROMPT_COUNT,
  FRAME_H_TAP_PROMPT_X,
  FRAME_H_TAP_PROMPT_Y,
  FRAME_H_TIMER,
  FRAME_H_TRAJ_COUNT,
  FX_STRIDE,
  TRAJ_STRIDE,
} from "./wasm-core";
import type { BannerInfo, SnapPhase, SnapshotMsg, Team, TeamCharsHud } from "./protocol";

export interface FrameMeta {
  metaRev: number;
  lobbyRev: number;
  phase: string;
  room: string;
  round: number;
  mode: string;
  scoreA: number;
  scoreB: number;
  seriesTarget: number;
  activeTeam: number;
  activePlayerName: string;
  activeCharId: string;
  weaponId: string;
  weaponName: string;
  sidesFlipped: boolean;
  paused: boolean;
  passPlay: boolean;
  tutorialTitle: string;
  tutorialText: string;
  canKamikaze: boolean;
  banner: BannerInfo | null;
  teams: TeamCharsHud[];
  sounds?: unknown[][];
}

export interface LiveFrame {
  /** Backing dense Float32Array (32-float header + bodies + chars + bullets + fx + traj). */
  buf: Float32Array;
  floatLen: number;
  hasData: boolean;
  /** Monotonic counter incremented each time frame data is updated. */
  frameSeq: number;

  // Header revisions & slice offsets
  metaRev: number;
  lobbyRev: number;
  bodyMoveSeq: number;
  bodiesOff: number;
  bodyCount: number;
  charsOff: number;
  charCount: number;
  bulletsOff: number;
  bulletCount: number;
  fxOff: number;
  fxCount: number;
  trajOff: number;
  trajCount: number;

  // Dynamic per-frame scalars
  phaseCode: number;
  phase: SnapPhase | "lobby";
  timer: number;
  countdown: number;
  activeTeam: number;
  flags: number;
  paused: boolean;
  passPlay: boolean;
  sidesFlipped: boolean;
  triggerHint: boolean;
  canKamikaze: boolean;
  camPip: boolean;
  aimVisible: boolean;
  hasTapPrompt: boolean;
  hasSoundEvents: boolean;
  hasHazardTurns: boolean;
  camMode: string;
  camX: number;
  camY: number;
  camZoom: number;
  camShake: number;
  aimX: number;
  aimY: number;
  aimAngle: number;
  aimPower: number;
  tapPromptX: number;
  tapPromptY: number;
  tapPromptCount: number;
  hazardX: number;
  hazardY: number;
  hazardTurns: number;
  scoreA: number;
  scoreB: number;
  round: number;

  // Cached low-frequency metadata (only updated when metaRev changes)
  room: string;
  mode: string;
  seriesTarget: number;
  activePlayerName: string;
  activeCharId: string;
  weaponId: string;
  weaponName: string;
  tutorialTitle: string;
  tutorialText: string;
  banner: BannerInfo | null;
  teams: TeamCharsHud[];
  /** Bitmask encoding alive (bits 0..11) and active (bits 12..23) for fast HUD dirty checks. */
  teamStateMask: number;

  /** Drained sound events for this tick only (cleared after consumption). */
  sounds: unknown[][] | null;
}

const INITIAL_BUF_FLOATS = 8192;

export function createLiveFrame(): LiveFrame {
  return {
    buf: new Float32Array(INITIAL_BUF_FLOATS),
    floatLen: 0,
    hasData: false,
    frameSeq: 0,

    metaRev: -1,
    lobbyRev: -1,
    bodyMoveSeq: 0,
    bodiesOff: FRAME_HEADER_FLOATS,
    bodyCount: 0,
    charsOff: FRAME_HEADER_FLOATS,
    charCount: 0,
    bulletsOff: FRAME_HEADER_FLOATS,
    bulletCount: 0,
    fxOff: FRAME_HEADER_FLOATS,
    fxCount: 0,
    trajOff: FRAME_HEADER_FLOATS,
    trajCount: 0,

    phaseCode: 6,
    phase: "lobby",
    timer: 0,
    countdown: 0,
    activeTeam: -1,
    flags: 0,
    paused: false,
    passPlay: false,
    sidesFlipped: false,
    triggerHint: false,
    canKamikaze: false,
    camPip: false,
    aimVisible: false,
    hasTapPrompt: false,
    hasSoundEvents: false,
    hasHazardTurns: false,
    camMode: "global",
    camX: 0,
    camY: -14,
    camZoom: 1,
    camShake: 0,
    aimX: 0,
    aimY: 0,
    aimAngle: 0,
    aimPower: 0,
    tapPromptX: 0,
    tapPromptY: 0,
    tapPromptCount: 0,
    hazardX: 0,
    hazardY: 0,
    hazardTurns: 0,
    scoreA: 0,
    scoreB: 0,
    round: 1,

    room: "",
    mode: "bo5",
    seriesTarget: 3,
    activePlayerName: "",
    activeCharId: "",
    weaponId: "",
    weaponName: "",
    tutorialTitle: "",
    tutorialText: "",
    banner: null,
    teams: [],
    teamStateMask: 0,
    sounds: null,
  };
}

function ensureCapacity(frame: LiveFrame, needed: number): Float32Array {
  if (frame.buf.length < needed) {
    let cap = frame.buf.length || INITIAL_BUF_FLOATS;
    while (cap < needed) cap *= 2;
    frame.buf = new Float32Array(cap);
  }
  return frame.buf;
}

const PHASE_LIST: readonly (SnapPhase | "lobby")[] = [
  "countdown",
  "aim",
  "flight",
  "settle",
  "roundEnd",
  "matchEnd",
  "lobby",
];

function computeTeamStateMask(teams: readonly TeamCharsHud[]): number {
  let mask = 0;
  for (let ti = 0; ti < teams.length && ti < 2; ti++) {
    const chars = teams[ti]?.chars;
    if (!chars) continue;
    for (let ci = 0; ci < chars.length && ci < 6; ci++) {
      const c = chars[ci];
      if (!c) continue;
      const bit = ti * 6 + ci;
      if (c.alive) mask |= 1 << bit;
      if (c.active) mask |= 1 << (bit + 12);
    }
  }
  return mask;
}

/**
 * Copies a live zero-copy WASM Float32Array view into `frame.buf` (pre-allocated,
 * zero GC allocation) and populates all header scalars and slice offsets in place.
 */
export function updateLiveFrameFromBin(bin: Float32Array, frame: LiveFrame): boolean {
  const n = bin.length;
  if (n < FRAME_HEADER_FLOATS) return false;
  const dst = ensureCapacity(frame, n);
  dst.set(bin);
  frame.floatLen = n;
  frame.hasData = true;
  frame.frameSeq++;

  frame.metaRev = Math.trunc(dst[FRAME_H_META_REV]!);
  frame.lobbyRev = Math.trunc(dst[FRAME_H_LOBBY_REV]!);
  const bodyCount = Math.max(0, Math.trunc(dst[FRAME_H_BODY_COUNT]!));
  const charCount = Math.max(0, Math.trunc(dst[FRAME_H_CHAR_COUNT]!));
  const bulletCount = Math.max(0, Math.trunc(dst[FRAME_H_BULLET_COUNT]!));
  const fxCount = Math.max(0, Math.trunc(dst[FRAME_H_FX_COUNT]!));
  const trajCount = Math.max(0, Math.trunc(dst[FRAME_H_TRAJ_COUNT]!));

  const bodiesOff = FRAME_HEADER_FLOATS;
  const charsOff = bodiesOff + bodyCount * BODY_STRIDE;
  const bulletsOff = charsOff + charCount * CHAR_STRIDE;
  const fxOff = bulletsOff + bulletCount * BULLET_STRIDE;
  const trajOff = fxOff + fxCount * FX_STRIDE;

  frame.bodiesOff = bodiesOff;
  frame.bodyCount = bodiesOff + bodyCount * BODY_STRIDE <= n ? bodyCount : 0;
  frame.charsOff = charsOff;
  frame.charCount = charsOff + charCount * CHAR_STRIDE <= n ? charCount : 0;
  frame.bulletsOff = bulletsOff;
  frame.bulletCount = bulletsOff + bulletCount * BULLET_STRIDE <= n ? bulletCount : 0;
  frame.fxOff = fxOff;
  frame.fxCount = fxOff + fxCount * FX_STRIDE <= n ? fxCount : 0;
  frame.trajOff = trajOff;
  frame.trajCount = trajOff + trajCount * TRAJ_STRIDE <= n ? trajCount : 0;

  frame.timer = dst[FRAME_H_TIMER]!;
  frame.countdown = dst[FRAME_H_COUNTDOWN]!;
  const pc = Math.trunc(dst[FRAME_H_PHASE_CODE]!);
  frame.phaseCode = pc;
  frame.phase = PHASE_LIST[pc] ?? "lobby";
  frame.activeTeam = Math.trunc(dst[FRAME_H_ACTIVE_TEAM]!);
  const flags = Math.trunc(dst[FRAME_H_FLAGS]!);
  frame.flags = flags;
  frame.paused = (flags & FRAME_FLAG_PAUSED) !== 0;
  frame.passPlay = (flags & FRAME_FLAG_PASS_PLAY) !== 0;
  frame.sidesFlipped = (flags & FRAME_FLAG_SIDES_FLIPPED) !== 0;
  frame.triggerHint = (flags & FRAME_FLAG_TRIGGER_HINT) !== 0;
  frame.canKamikaze = (flags & FRAME_FLAG_CAN_KAMIKAZE) !== 0;
  frame.camPip = (flags & FRAME_FLAG_CAM_PIP) !== 0;
  frame.aimVisible = (flags & FRAME_FLAG_AIM_VISIBLE) !== 0;
  frame.hasTapPrompt = (flags & FRAME_FLAG_HAS_TAP_PROMPT) !== 0;
  frame.hasSoundEvents = (flags & FRAME_FLAG_HAS_SOUND_EVENTS) !== 0;
  frame.hasHazardTurns = (flags & FRAME_FLAG_HAS_HAZARD_TURNS) !== 0;

  const cm = Math.trunc(dst[FRAME_H_CAM_MODE]!);
  frame.camMode = FRAME_CAM_NAMES[cm] ?? "global";
  frame.camX = dst[FRAME_H_CAM_X]!;
  frame.camY = dst[FRAME_H_CAM_Y]!;
  frame.camZoom = dst[FRAME_H_CAM_ZOOM]!;
  frame.camShake = dst[FRAME_H_CAM_SHAKE]!;
  frame.aimX = dst[FRAME_H_AIM_X]!;
  frame.aimY = dst[FRAME_H_AIM_Y]!;
  frame.aimAngle = dst[FRAME_H_AIM_ANGLE]!;
  frame.aimPower = dst[FRAME_H_AIM_POWER]!;
  frame.tapPromptX = dst[FRAME_H_TAP_PROMPT_X]!;
  frame.tapPromptY = dst[FRAME_H_TAP_PROMPT_Y]!;
  frame.tapPromptCount = Math.trunc(dst[FRAME_H_TAP_PROMPT_COUNT]!);
  frame.bodyMoveSeq = Math.trunc(dst[FRAME_H_BODY_MOVE_SEQ]!);
  frame.hazardX = dst[FRAME_H_HAZARD_X]!;
  frame.hazardY = dst[FRAME_H_HAZARD_Y]!;
  frame.hazardTurns = Math.trunc(dst[FRAME_H_HAZARD_TURNS]!);
  frame.scoreA = Math.trunc(dst[FRAME_H_SCORE_A]!);
  frame.scoreB = Math.trunc(dst[FRAME_H_SCORE_B]!);
  frame.round = Math.trunc(dst[FRAME_H_ROUND]!);
  frame.sounds = null;
  return true;
}

export function applyMetaToLiveFrame(meta: FrameMeta, frame: LiveFrame): void {
  frame.room = typeof meta.room === "string" ? meta.room : "";
  frame.mode = typeof meta.mode === "string" ? meta.mode : "bo5";
  frame.seriesTarget = typeof meta.seriesTarget === "number" ? meta.seriesTarget : 3;
  frame.activePlayerName = typeof meta.activePlayerName === "string" ? meta.activePlayerName : "";
  frame.activeCharId = typeof meta.activeCharId === "string" ? meta.activeCharId : "";
  frame.weaponId = typeof meta.weaponId === "string" ? meta.weaponId : "";
  frame.weaponName = typeof meta.weaponName === "string" ? meta.weaponName : "";
  frame.tutorialTitle = typeof meta.tutorialTitle === "string" ? meta.tutorialTitle : "";
  frame.tutorialText = typeof meta.tutorialText === "string" ? meta.tutorialText : "";
  frame.banner =
    meta.banner && typeof meta.banner === "object" && meta.banner.title ? meta.banner : null;
  frame.teams = Array.isArray(meta.teams) ? meta.teams : [];
  frame.teamStateMask = computeTeamStateMask(frame.teams);
  frame.sounds = Array.isArray(meta.sounds) && meta.sounds.length > 0 ? meta.sounds : null;
}

function phaseNameToCode(phase: string): number {
  const idx = PHASE_LIST.indexOf(phase as SnapPhase | "lobby");
  return idx >= 0 ? idx : 6;
}

function camModeToCode(mode: string): number {
  const idx = (FRAME_CAM_NAMES as readonly string[]).indexOf(mode);
  return idx >= 0 ? idx : 0;
}

/**
 * Packs a legacy JSON SnapshotMsg (used in ?fixture= mode) into the unified
 * LiveFrame Float32Array format so both WebGL2 and Canvas2D share one pipeline.
 */
export function packSnapshotToLiveFrame(snap: SnapshotMsg, frame: LiveFrame): void {
  const bodies = Array.isArray(snap.bodies) ? snap.bodies : [];
  const chars = Array.isArray(snap.chars) ? snap.chars : [];
  const bullets = Array.isArray(snap.bullets) ? snap.bullets : [];
  const fx = Array.isArray(snap.fx) ? snap.fx : [];
  const traj = Array.isArray(snap.traj) ? snap.traj : [];

  const totalFloats =
    FRAME_HEADER_FLOATS +
    bodies.length * BODY_STRIDE +
    chars.length * CHAR_STRIDE +
    bullets.length * BULLET_STRIDE +
    fx.length * FX_STRIDE +
    traj.length * TRAJ_STRIDE;

  const buf = ensureCapacity(frame, totalFloats);
  frame.floatLen = totalFloats;
  frame.hasData = true;
  frame.frameSeq++;

  let ptr = FRAME_HEADER_FLOATS;
  const bodiesOff = ptr;
  let bodyCount = 0;
  for (let i = 0; i < bodies.length; i++) {
    const r = bodies[i];
    if (!Array.isArray(r) || r.length < 10) continue;
    buf[ptr++] = Number(r[0]) || 0;
    buf[ptr++] = Number(r[1]) || 0;
    buf[ptr++] = Number(r[2]) || 0;
    buf[ptr++] = Number(r[3]) || 0;
    buf[ptr++] = Number(r[4]) || 0;
    buf[ptr++] = Number(r[5]) || 0;
    buf[ptr++] = Number(r[6]) || 0;
    buf[ptr++] = Number(r[7]) || 0;
    const hp = Number(r[8]);
    buf[ptr++] = Number.isFinite(hp) ? hp : 1;
    buf[ptr++] = Number(r[9]) || 0;
    buf[ptr++] = r.length >= 11 ? Number(r[10]) : -1;
    bodyCount++;
  }

  const charsOff = ptr;
  let charCount = 0;
  for (let i = 0; i < chars.length; i++) {
    const r = chars[i];
    if (!Array.isArray(r) || r.length < 8) continue;
    buf[ptr++] = Number(r[0]) || 0;
    buf[ptr++] = Number(r[1]) || 0;
    buf[ptr++] = Number(r[2]) || 0;
    buf[ptr++] = Number(r[3]) || 0;
    buf[ptr++] = Number(r[4]) || 1;
    buf[ptr++] = Number(r[5]) || 0;
    buf[ptr++] = Number(r[6]) || 0;
    buf[ptr++] = Number(r[7]) || 0;
    charCount++;
  }

  const bulletsOff = ptr;
  let bulletCount = 0;
  for (let i = 0; i < bullets.length; i++) {
    const r = bullets[i];
    if (!Array.isArray(r) || r.length < 6) continue;
    buf[ptr++] = Number(r[0]) || 0;
    buf[ptr++] = Number(r[1]) || 0;
    buf[ptr++] = Number(r[2]) || 0;
    buf[ptr++] = Number(r[3]) || 0;
    buf[ptr++] = Number(r[4]) || 1;
    buf[ptr++] = Number(r[5]) || 0;
    buf[ptr++] = r.length >= 7 ? Number(r[6]) || 0 : 0;
    bulletCount++;
  }

  const fxOff = ptr;
  let fxCount = 0;
  for (let i = 0; i < fx.length; i++) {
    const r = fx[i];
    if (!Array.isArray(r) || r.length < 4) continue;
    buf[ptr++] = Number(r[0]) || 0;
    buf[ptr++] = Number(r[1]) || 0;
    buf[ptr++] = Number(r[2]) || 0;
    buf[ptr++] = Number(r[3]) || 1;
    buf[ptr++] = r.length >= 5 ? Number(r[4]) || 0 : 0;
    fxCount++;
  }

  const trajOff = ptr;
  let trajCount = 0;
  for (let i = 0; i < traj.length; i++) {
    const r = traj[i];
    if (!Array.isArray(r) || r.length < 2) continue;
    buf[ptr++] = Number(r[0]) || 0;
    buf[ptr++] = Number(r[1]) || 0;
    trajCount++;
  }

  frame.bodiesOff = bodiesOff;
  frame.bodyCount = bodyCount;
  frame.charsOff = charsOff;
  frame.charCount = charCount;
  frame.bulletsOff = bulletsOff;
  frame.bulletCount = bulletCount;
  frame.fxOff = fxOff;
  frame.fxCount = fxCount;
  frame.trajOff = trajOff;
  frame.trajCount = trajCount;

  const phase = (snap.phase ?? "aim") as SnapPhase | "lobby";
  frame.phase = phase;
  frame.phaseCode = phaseNameToCode(phase);
  frame.timer = Number(snap.timer ?? 0);
  frame.countdown = Number(snap.countdown ?? 0);
  frame.activeTeam = snap.activeTeam ?? 0;
  frame.paused = Boolean(snap.paused);
  frame.passPlay = Boolean(snap.passPlay);
  frame.sidesFlipped = Boolean(snap.sidesFlipped);
  frame.triggerHint = Boolean(snap.triggerHint);
  frame.canKamikaze = Boolean(snap.canKamikaze);
  frame.camPip = Boolean(snap.cam?.pip);
  frame.aimVisible = Boolean(snap.activeAim?.visible);
  frame.hasTapPrompt = Boolean(snap.tapPrompt);
  frame.hasSoundEvents = Array.isArray(snap.sounds) && snap.sounds.length > 0;
  frame.hasHazardTurns = Boolean(snap.hazardTurns);
  frame.flags =
    (frame.paused ? FRAME_FLAG_PAUSED : 0) |
    (frame.passPlay ? FRAME_FLAG_PASS_PLAY : 0) |
    (frame.sidesFlipped ? FRAME_FLAG_SIDES_FLIPPED : 0) |
    (frame.triggerHint ? FRAME_FLAG_TRIGGER_HINT : 0) |
    (frame.canKamikaze ? FRAME_FLAG_CAN_KAMIKAZE : 0) |
    (frame.camPip ? FRAME_FLAG_CAM_PIP : 0) |
    (frame.aimVisible ? FRAME_FLAG_AIM_VISIBLE : 0) |
    (frame.hasTapPrompt ? FRAME_FLAG_HAS_TAP_PROMPT : 0) |
    (frame.hasSoundEvents ? FRAME_FLAG_HAS_SOUND_EVENTS : 0) |
    (frame.hasHazardTurns ? FRAME_FLAG_HAS_HAZARD_TURNS : 0);

  frame.camMode = String(snap.cam?.mode ?? "global");
  frame.camX = Number(snap.cam?.x ?? 0);
  frame.camY = Number(snap.cam?.y ?? -14);
  frame.camZoom = Number(snap.cam?.zoom ?? 1);
  frame.camShake = Number(snap.cam?.shake ?? 0);
  frame.aimX = Number(snap.activeAim?.x ?? 0);
  frame.aimY = Number(snap.activeAim?.y ?? 0);
  frame.aimAngle = Number(snap.activeAim?.angle ?? 0);
  frame.aimPower = Number(snap.activeAim?.power ?? 0);
  frame.tapPromptX = Number(snap.tapPrompt?.x ?? 0);
  frame.tapPromptY = Number(snap.tapPrompt?.y ?? 0);
  frame.tapPromptCount = Number(snap.tapPrompt?.count ?? 0);
  frame.hazardX = Number(snap.hazardTurns?.x ?? 0);
  frame.hazardY = Number(snap.hazardTurns?.y ?? 0);
  frame.hazardTurns = Number(snap.hazardTurns?.turns ?? 0);
  frame.scoreA = Number(snap.scoreA ?? 0);
  frame.scoreB = Number(snap.scoreB ?? 0);
  frame.round = Number(snap.round ?? 1);

  frame.room = String(snap.room ?? "");
  frame.mode = String(snap.mode ?? "bo5");
  frame.seriesTarget = Number(snap.seriesTarget ?? 3);
  frame.activePlayerName = String(snap.activePlayerName ?? "");
  frame.activeCharId = String(snap.activeCharId ?? "");
  frame.weaponId = String(snap.weaponId ?? "");
  frame.weaponName = String(snap.weaponName ?? "");
  frame.tutorialTitle = String(snap.tutorialTitle ?? "");
  frame.tutorialText = String(snap.tutorialText ?? "");
  frame.banner = snap.banner && snap.banner.title ? snap.banner : null;
  frame.teams = Array.isArray(snap.teams) ? snap.teams : [];
  frame.teamStateMask = computeTeamStateMask(frame.teams);
  frame.sounds = Array.isArray(snap.sounds) && snap.sounds.length > 0 ? snap.sounds : null;
  frame.metaRev = frame.frameSeq;

  // Keep header floats synchronized in case anything inspects header directly.
  buf[FRAME_H_CAM_MODE] = camModeToCode(frame.camMode);
}

/**
 * Reusable zero-allocation HUD SnapshotMsg view backed by a LiveFrame.
 * Mutated in place before drawing the dirty-flagged 2D HUD overlay.
 */
export interface ReusableHudSnapshot {
  snap: SnapshotMsg;
  sync(frame: LiveFrame): SnapshotMsg;
}

export function createReusableHudSnapshot(): ReusableHudSnapshot {
  const cam = { mode: "global", x: 0, y: -14, zoom: 1, shake: 0, pip: false };
  const activeAim = { visible: false, x: 0, y: 0, angle: 0, power: 0 };
  const tapPrompt = { x: 0, y: 0, count: 0 };
  const hazardTurns = { x: 0, y: 0, turns: 0 };
  const bulletRows: number[][] = [];
  const snap: SnapshotMsg = {
    t: "snapshot",
    phase: "aim",
    room: "",
    round: 1,
    mode: "bo5",
    scoreA: 0,
    scoreB: 0,
    seriesTarget: 3,
    activeTeam: 0,
    activePlayerName: "",
    activeCharId: "",
    weaponId: "",
    weaponName: "",
    timer: 0,
    countdown: 0,
    sidesFlipped: false,
    paused: false,
    passPlay: false,
    tutorialTitle: "",
    tutorialText: "",
    triggerHint: false,
    canKamikaze: false,
    tapPrompt: null,
    banner: undefined,
    teams: [],
    cam,
    activeAim,
    bullets: bulletRows,
    hazardTurns: null,
  };

  return {
    snap,
    sync(frame: LiveFrame): SnapshotMsg {
      snap.phase = (frame.phase === "lobby" ? "aim" : frame.phase) as SnapPhase;
      snap.room = frame.room;
      snap.round = frame.round;
      snap.mode = frame.mode;
      snap.scoreA = frame.scoreA;
      snap.scoreB = frame.scoreB;
      snap.seriesTarget = frame.seriesTarget;
      snap.activeTeam = (frame.activeTeam === 1 ? 1 : 0) as Team;
      snap.activePlayerName = frame.activePlayerName;
      snap.activeCharId = frame.activeCharId;
      snap.weaponId = frame.weaponId;
      snap.weaponName = frame.weaponName;
      snap.timer = frame.timer;
      snap.countdown = frame.countdown;
      snap.sidesFlipped = frame.sidesFlipped;
      snap.paused = frame.paused;
      snap.passPlay = frame.passPlay;
      snap.tutorialTitle = frame.tutorialTitle;
      snap.tutorialText = frame.tutorialText;
      snap.triggerHint = frame.triggerHint;
      snap.canKamikaze = frame.canKamikaze;
      if (frame.hasTapPrompt) {
        tapPrompt.x = frame.tapPromptX;
        tapPrompt.y = frame.tapPromptY;
        tapPrompt.count = frame.tapPromptCount;
        snap.tapPrompt = tapPrompt;
      } else {
        snap.tapPrompt = null;
      }
      snap.banner = frame.banner ?? undefined;
      snap.teams = frame.teams;
      cam.mode = frame.camMode;
      cam.x = frame.camX;
      cam.y = frame.camY;
      cam.zoom = frame.camZoom;
      cam.shake = frame.camShake;
      cam.pip = frame.camPip;
      activeAim.visible = frame.aimVisible;
      activeAim.x = frame.aimX;
      activeAim.y = frame.aimY;
      activeAim.angle = frame.aimAngle;
      activeAim.power = frame.aimPower;
      if (frame.hasHazardTurns) {
        hazardTurns.x = frame.hazardX;
        hazardTurns.y = frame.hazardY;
        hazardTurns.turns = frame.hazardTurns;
        snap.hazardTurns = hazardTurns;
      } else {
        snap.hazardTurns = null;
      }
      // Reuse tiny bullet row pool (typically 0..5 bullets) for world prompts.
      const bc = frame.bulletCount;
      const buf = frame.buf;
      bulletRows.length = bc;
      for (let i = 0; i < bc; i++) {
        const o = frame.bulletsOff + i * BULLET_STRIDE;
        let row = bulletRows[i];
        if (!row) {
          row = [0, 0, 0, 0, 1, 0, 0];
          bulletRows[i] = row;
        }
        row[0] = buf[o]!;
        row[1] = buf[o + 1]!;
        row[2] = buf[o + 2]!;
        row[3] = buf[o + 3]!;
        row[4] = buf[o + 4]!;
        row[5] = buf[o + 5]!;
        row[6] = buf[o + 6]!;
      }
      return snap;
    },
  };
}

/**
 * Synthesizes a full SnapshotMsg ON DEMAND for debug / E2E test accessors
 * (`window.__hoaHost.snap()`). Never called on the per-frame render path.
 */
export function liveFrameToSnapshot(frame: LiveFrame): SnapshotMsg | null {
  if (!frame.hasData) return null;
  const buf = frame.buf;
  const bodies: number[][] = [];
  for (let i = 0; i < frame.bodyCount; i++) {
    const o = frame.bodiesOff + i * BODY_STRIDE;
    bodies.push([
      buf[o]!,
      buf[o + 1]!,
      buf[o + 2]!,
      buf[o + 3]!,
      buf[o + 4]!,
      buf[o + 5]!,
      buf[o + 6]!,
      buf[o + 7]!,
      buf[o + 8]!,
      buf[o + 9]!,
      buf[o + 10]!,
    ]);
  }
  const chars: number[][] = [];
  for (let i = 0; i < frame.charCount; i++) {
    const o = frame.charsOff + i * CHAR_STRIDE;
    chars.push([
      buf[o]!,
      buf[o + 1]!,
      buf[o + 2]!,
      buf[o + 3]!,
      buf[o + 4]!,
      buf[o + 5]!,
      buf[o + 6]!,
      buf[o + 7]!,
    ]);
  }
  const bullets: number[][] = [];
  for (let i = 0; i < frame.bulletCount; i++) {
    const o = frame.bulletsOff + i * BULLET_STRIDE;
    bullets.push([
      buf[o]!,
      buf[o + 1]!,
      buf[o + 2]!,
      buf[o + 3]!,
      buf[o + 4]!,
      buf[o + 5]!,
      buf[o + 6]!,
    ]);
  }
  const fx: number[][] = [];
  for (let i = 0; i < frame.fxCount; i++) {
    const o = frame.fxOff + i * FX_STRIDE;
    fx.push([buf[o]!, buf[o + 1]!, buf[o + 2]!, buf[o + 3]!, buf[o + 4]!]);
  }
  const traj: Array<[number, number]> = [];
  for (let i = 0; i < frame.trajCount; i++) {
    const o = frame.trajOff + i * TRAJ_STRIDE;
    traj.push([buf[o]!, buf[o + 1]!]);
  }

  const r2 = (v: number): number => Math.round(v * 100) / 100;

  return {
    t: "snapshot",
    phase: frame.phase as SnapPhase,
    room: frame.room,
    round: frame.round,
    mode: frame.mode,
    scoreA: frame.scoreA,
    scoreB: frame.scoreB,
    seriesTarget: frame.seriesTarget,
    activeTeam: (frame.activeTeam === 1 ? 1 : 0) as Team,
    activePlayerName: frame.activePlayerName,
    activeCharId: frame.activeCharId,
    weaponId: frame.weaponId,
    weaponName: frame.weaponName,
    timer: r2(frame.timer),
    countdown: r2(frame.countdown),
    sidesFlipped: frame.sidesFlipped,
    paused: frame.paused,
    passPlay: frame.passPlay,
    tutorialTitle: frame.tutorialTitle,
    tutorialText: frame.tutorialText,
    triggerHint: frame.triggerHint,
    canKamikaze: frame.canKamikaze,
    tapPrompt: frame.hasTapPrompt
      ? { x: r2(frame.tapPromptX), y: r2(frame.tapPromptY), count: frame.tapPromptCount }
      : null,
    banner: frame.banner ?? undefined,
    teams: frame.teams,
    cam: {
      mode: frame.camMode,
      x: r2(frame.camX),
      y: r2(frame.camY),
      zoom: r2(frame.camZoom),
      shake: r2(frame.camShake),
      pip: frame.camPip,
    },
    activeAim: {
      visible: frame.aimVisible,
      x: r2(frame.aimX),
      y: r2(frame.aimY),
      angle: r2(frame.aimAngle),
      power: r2(frame.aimPower),
    },
    traj,
    bodies,
    chars,
    bullets,
    fx,
    sounds: frame.sounds ?? [],
    hazardTurns: frame.hasHazardTurns
      ? { x: r2(frame.hazardX), y: r2(frame.hazardY), turns: frame.hazardTurns }
      : null,
  };
}

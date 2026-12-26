// THE HOA big screen: WebGL2 instanced world renderer (with Canvas2D fallback),
// dirty-flagged 2D HUD overlay, zero-copy binary WASM frame loop, audio SFX, overlays.

import {
  CHAR_IDS,
  CHARACTERS,
  MAX_TURN_TIME,
  layoutName,
  type ClientMsg,
  type LobbyMsg,
  type LayoutSlot,
  type ServerMsg,
  type SnapshotMsg,
} from "./protocol";
import { Net, getBloodParam, getFixtureParam, getRoomParam, type ConnStatus } from "./net";
import { HostSession } from "./host-session";
import { AudioEngine, type AudioState } from "./audio";
import { fixtureScreenMessages, fixtureSnapshot, fixtureTick } from "./fixtures";
import { BLOOD_COLORS, BLOOD_FONTS, applyForcedBlood, bloodRemapTeamText } from "./blood-core";
import {
  createLiveFrame,
  createReusableHudSnapshot,
  liveFrameToSnapshot,
  packSnapshotToLiveFrame,
  type LiveFrame,
} from "./frame-state";
import { BULLET_STRIDE, CHAR_STRIDE, FX_STRIDE } from "./wasm-core";
import {
  clamp,
  clearTextMeasureCache,
  fillCircle,
  fillEllipse,
  fillPoly,
  fillRoundRect,
  rgba,
  type ViewTransform,
} from "./render/common";
import {
  activeGhostTeam,
  clearWorldCaches,
  drawBodiesBin,
  drawScenery,
  drawGround,
  drawBodies,
  type BloodRipple,
} from "./render/world";
import {
  clearCharacterCaches,
  drawCharacterCached,
  drawGravestone,
  drawLauncher,
} from "./render/characters";
import {
  drawBullet,
  BULLET_COLORS,
  BLOOD_BULLET_COLORS,
  bulletVisualRadius,
} from "./render/bullets";
import { FxSystem } from "./render/fx";
import {
  clearHudCaches,
  drawHud,
  drawAimAndTrajBin,
  drawWorldPrompts,
  type LocalDrag,
} from "./render/hud";
import { hudTopInset } from "./render/hud-layout";
import {
  createWeaponCalloutState,
  stepWeaponCallout,
  type WeaponCalloutFrame,
} from "./render/weapon-callout";
import { applyGlitchSlices, paintAllBloodDrops } from "./render/blood";
import { WebGLWorldRenderer, type BulletRenderItem } from "./render/webgl-world";
import { drawQrToCanvas } from "./qr";
import { AimThrottle, angleDelta, computeAim } from "./aim-core";
import {
  GROUND_Y,
  clampCameraZoom,
  computeGlobalFit,
  frameCameraTarget,
  makePreviewTransform,
  makeSceneTransform,
  mirrorSceneTransform,
  stepCameraState,
} from "./camera";
import {
  PreviewLoader,
  activePreviewSlot,
  layoutToBodyRows,
  previewLayoutBounds,
  previewSlotLabel,
  requestedPreviewId,
  type PreviewLayout,
} from "./lobby-preview";

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function handleReplaced(replaced: boolean): void {
  const overlay = document.getElementById("replaced-overlay");
  if (overlay) overlay.classList.toggle("hidden", !replaced);
  if (replaced) {
    // Old host tab stops local input while another tab hosts the room.
    localDrag = null;
    activePointerId = null;
  }
}

function num(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function joinUrl(origin: string, path: string): string {
  const o = String(origin || "").replace(/\/+$/, "");
  const p = String(path || "/");
  return `${o}${p.startsWith("/") ? p : `/${p}`}`;
}

let canvas = document.getElementById("stage") as HTMLCanvasElement;
const hudCanvas = document.getElementById("hud-stage") as HTMLCanvasElement;
const hudCtx = hudCanvas.getContext("2d")!;

function getRendererOverride(): "2d" | "webgl2" | null {
  try {
    const p = new URLSearchParams(location.search).get("renderer")?.trim().toLowerCase();
    if (p === "2d") return "2d";
    if (p === "webgl2") return "webgl2";
  } catch {
    // ignore malformed query strings
  }
  return null;
}

const rendererOverride = getRendererOverride();
let glRenderer: WebGLWorldRenderer | null =
  rendererOverride === "2d" ? null : WebGLWorldRenderer.tryCreate(canvas);
let ctx2d: CanvasRenderingContext2D | null = glRenderer
  ? null
  : canvas.getContext("2d", { alpha: false });
let rendererMode: "webgl2" | "2d" = glRenderer ? "webgl2" : "2d";
let glLostSinceMs = 0;

const lobbyOverlay = document.getElementById("lobby-overlay") as HTMLDivElement;
const endOverlay = document.getElementById("end-overlay") as HTMLDivElement;
const connPill = document.getElementById("conn-pill") as HTMLDivElement;
const fixtureBadge = document.getElementById("fixture-badge") as HTMLDivElement;
const muteBtn = document.getElementById("mute-btn") as HTMLButtonElement;
const soundBadge = document.getElementById("sound-badge") as HTMLButtonElement;
const pauseBtn = document.getElementById("pause-btn") as HTMLButtonElement | null;
const pauseOverlay = document.getElementById("pause-overlay") as HTMLDivElement | null;
const menuOverlay = document.getElementById("menu-overlay") as HTMLDivElement | null;
const menuPassPlay = document.getElementById("menu-pass-play") as HTMLButtonElement | null;
const menuSound = document.getElementById("menu-sound") as HTMLButtonElement | null;
const menuClose = document.getElementById("menu-close") as HTMLButtonElement | null;
const fullscreenBtn = document.getElementById("fullscreen-btn") as HTMLButtonElement | null;

const fixtureName = getFixtureParam();
const forcedBlood = getBloodParam();
const audio = new AudioEngine();
const fx = new FxSystem();
const previewLoader = new PreviewLoader();

interface PreviewUiState {
  key: string;
  slot: LayoutSlot;
  slotLabel: string;
  requestedId: string;
  id: string;
  random: boolean;
  layout: PreviewLayout | null;
  bodyRows: number[][] | null;
  error: string | null;
}
let previewUi: PreviewUiState | null = null;
let previewSeq = 0;

let lobby: LobbyMsg | null = null;
let liveFrame: LiveFrame | null = null;
const fixtureFrame = createLiveFrame();
const hudSnapHelper = createReusableHudSnapshot();
let hudSnap: SnapshotMsg | null = null;
let screenId = "";
let time = 0;
let lastFrameTs = performance.now();
let cam = { x: 0, y: -14, zoom: 1 };
let camInit = false;
let localDrag: LocalDrag | null = null;
type TapRipple = { x: number; y: number; life: number; maxLife: number };
let tapRipples: TapRipple[] = [];
let lobbyOverlayKey = "";
let endOverlayKey = "";
let menuOpen = false;
let debugGroundY = 0;
let debugHorizonY = 0;
let debugCam = { x: 0, y: -14, zoom: 1 };
let debugCamMode = "global";
let debugScale = 1;
let debugPip = false;
let lastHudKey = "";
let hudHasContent = false;
let hudRedraws = 0;
let hudSkips = 0;
let fontLoadRev = 0;
const weaponCalloutState = createWeaponCalloutState();
let lastWeaponCallout: WeaponCalloutFrame = {
  visible: false,
  alpha: 0,
  elapsed: 0,
  weaponName: "",
};
let bulletRecords: BulletRenderItem[] = [];
let fixtureTickIndex = 0;

// Blood Mode state (purely visual skin).
let bloodMode = false;
let reducedMotion = false;
try {
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedMotion = mq.matches;
  mq.addEventListener?.("change", (ev) => {
    reducedMotion = ev.matches;
  });
} catch {
  // ignore matchMedia failures
}
let glitchTimer = 0;
let glitchSeed = 1;
let lastPhaseKey = "";
let deadCharKeys = new Set<string>();
let bloodRipples: Array<{ wx: number; wy: number; r0: number; life: number; maxLife: number }> = [];

function getScreenDebug() {
  return {
    cam: { ...debugCam },
    mode: debugCamMode,
    scale: debugScale,
    groundY: debugGroundY,
    horizonY: debugHorizonY,
    pip: debugPip,
    renderer: rendererMode,
    renderStats: glRenderer ? glRenderer.getStats() : null,
    hudRedraws,
    hudSkips,
    weaponCallout: { ...lastWeaponCallout },
  };
}

// ---------- Networking ----------

interface ScreenTransport {
  send(msg: ClientMsg): boolean;
  start(): void;
  stop(): void;
}

const fixtureNet = fixtureName
  ? new Net({
      role: "screen",
      room: getRoomParam(),
      fixture: applyForcedBlood(fixtureScreenMessages(fixtureName), forcedBlood),
      onMessage: handleServerMessage,
      onStatus: handleStatus,
      onFixture: startFixtureLoop,
    })
  : null;

// Hosted mode (default): the big screen runs the Blood WASM core locally and
// relays via the room Durable Object + WebRTC DataChannels. Fixture mode keeps
// the offline fixture feed with zero WASM/network loading.
const hostSession = fixtureName
  ? null
  : new HostSession({
      onMessage: handleServerMessage,
      onBinaryFrame: applyBinaryFrame,
      onLayoutsBin: (bytes) => {
        previewLoader.loadFromBin(bytes);
      },
      externalRaf: true,
      onStatus: handleStatus,
      onReplaced: handleReplaced,
    });

const net: ScreenTransport =
  fixtureNet ??
  ({
    send: (msg: ClientMsg) =>
      hostSession ? hostSession.sendLocal(msg as unknown as Record<string, unknown>) : false,
    start: () => {
      if (hostSession) void hostSession.init();
    },
    stop: () => hostSession?.close(),
  } satisfies ScreenTransport);

if (hostSession && typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__hoaHost = {
    linkStats: () => hostSession.getLinkStats(),
    room: () => hostSession.getRoomCode(),
    bridge: () => hostSession.getBridge(),
    core: () => hostSession.getCore(),
    snap: () => (liveFrame ? liveFrameToSnapshot(liveFrame) : null),
    lobby: () => lobby,
    send: (msg: Record<string, unknown>) => hostSession.sendLocal(msg),
    screenDebug: getScreenDebug,
    takeOver: () => hostSession.takeOver(),
    isReplaced: () => hostSession.isReplaced(),
    session: hostSession,
  };
}

let lastNetStatusMs = 0;
let lastNetStatusText = "";
let cachedNetStatusEl: HTMLElement | null | undefined;
let prevBloodBody: boolean | null = null;
let prevStatusKey = "";
let prevInGame: boolean | null = null;
let prevLobbyHidden: boolean | null = null;
let prevEndHidden: boolean | null = null;
let prevPauseBtnHidden: boolean | null = null;
let prevPauseBtnPressed: string | null = null;
let prevPauseOverlayHidden: boolean | null = null;
let cachedCanvasRect: DOMRect | null = null;

function invalidateCanvasRect(): void {
  cachedCanvasRect = null;
}

function updateNetStatus(): void {
  if (typeof document === "undefined") return;
  if (cachedNetStatusEl === undefined || (cachedNetStatusEl && !cachedNetStatusEl.isConnected)) {
    cachedNetStatusEl = document.getElementById("net-status");
  }
  const el = cachedNetStatusEl;
  if (!el) return;
  let nextText = "";
  if (hostSession) {
    const stats = hostSession.getLinkStats();
    const total = stats.p2pCount + stats.wsCount;
    if (total > 0) {
      const parts: string[] = [];
      if (stats.p2pCount > 0) {
        parts.push(`${stats.p2pCount} ${stats.p2pCount === 1 ? "phone" : "phones"} on P2P`);
      }
      if (stats.wsCount > 0) parts.push(`${stats.wsCount} on Cloud`);
      nextText = parts.join(" · ");
    }
  }
  if (nextText !== lastNetStatusText) {
    lastNetStatusText = nextText;
    el.textContent = nextText;
  }
}

function syncBloodMode(): void {
  const next = forcedBlood || Boolean(lobby?.bloodMode);
  bloodMode = next;
  fx.blood = next;
  if (prevBloodBody !== next) {
    prevBloodBody = next;
    document.body.classList.toggle("blood-mode", next);
  }
  if (!next) {
    glitchTimer = 0;
    bloodRipples = [];
  }
}

function syncLobbyPreview(): void {
  const lounge = lobby;
  const slot = activePreviewSlot(lounge);
  if (!lounge || !slot) {
    previewUi = null;
    previewSeq += 1;
    return;
  }
  const requested = requestedPreviewId(lounge.layouts, slot);
  const key = `${slot}:${requested}`;
  if (previewUi && previewUi.key === key) return;
  const seq = ++previewSeq;
  const base: PreviewUiState = {
    key,
    slot,
    slotLabel: previewSlotLabel(slot),
    requestedId: requested,
    id: requested,
    random: requested === "random",
    layout: null,
    bodyRows: null,
    error: null,
  };
  previewUi = base;
  previewLoader
    .resolve(lounge.layouts, slot)
    .then((res) => {
      if (seq !== previewSeq) return;
      previewUi = {
        ...base,
        id: res.id,
        random: res.random,
        layout: res.layout,
        bodyRows: layoutToBodyRows(res.layout),
        error: null,
      };
    })
    .catch((err) => {
      if (seq !== previewSeq) return;
      previewUi = {
        ...base,
        error: err instanceof Error ? err.message : String(err),
      };
    });
}

function triggerGlitch(strength = 1): void {
  if (!bloodMode || reducedMotion) return;
  glitchTimer = Math.max(glitchTimer, 0.2 * strength);
  glitchSeed = (glitchSeed + 7919 + Math.floor(time * 997)) >>> 0;
}

function handleStatus(status: ConnStatus): void {
  if (status === prevStatusKey) return;
  prevStatusKey = status;
  if (status === "fixture") {
    connPill.classList.add("hidden");
    fixtureBadge.classList.remove("hidden");
  } else {
    fixtureBadge.classList.add("hidden");
    const replaced = status === "replaced";
    const disconnected = status !== "open" && !replaced;
    connPill.classList.toggle("hidden", !disconnected);
    connPill.textContent = replaced
      ? "Another tab is hosting"
      : status === "connecting"
        ? "Connecting…"
        : status === "reconnecting"
          ? "Reconnecting…"
          : "Disconnected";
  }
}

function handleServerMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "welcome":
      screenId = msg.id || screenId;
      break;
    case "lobby":
      lobby = msg;
      syncBloodMode();
      syncLobbyPreview();
      updateOverlays();
      break;
    case "snapshot":
      applySnapshot(msg);
      updateOverlays();
      break;
    case "master":
    case "view":
    case "hud":
    case "pong":
      break;
    default:
      break;
  }
}

function startFixtureLoop(): void {
  const kind = fixtureName;
  if (!kind) return;
  if (!["ingame", "trigger", "hazard", "banner"].includes(kind)) return;
  const base = fixtureSnapshot(kind === "ingame" ? "ingame" : kind);
  window.setInterval(() => {
    fixtureTickIndex++;
    const next = fixtureTick(base, fixtureTickIndex);
    handleServerMessage(next);
  }, 250);
}

// ---------- Binary frame & snapshot handling ----------

function applyBinaryFrame(frame: LiveFrame): void {
  liveFrame = frame;
  hudSnap = hudSnapHelper.sync(frame);
  lastWeaponCallout = stepWeaponCallout(weaponCalloutState, hudSnap, 0);
  fx.blood = bloodMode;
  const now = performance.now();
  const buf = frame.buf;

  // Drain FX directly from dense Float32Array slice (zero intermediate arrays).
  for (let i = 0; i < frame.fxCount; i++) {
    const o = frame.fxOff + i * FX_STRIDE;
    const kind = Math.round(buf[o]!);
    const wx = buf[o + 1]!;
    const wy = buf[o + 2]!;
    const radius = buf[o + 3]!;
    const extra = buf[o + 4]!;
    fx.spawn(kind, wx, wy, radius, extra);
    if (bloodMode && kind === 1) {
      if (radius >= 6.5) triggerGlitch(1);
      if (radius >= 2.5) {
        bloodRipples.push({ wx, wy, r0: radius * 2.2, life: 1.7, maxLife: 1.7 });
        if (bloodRipples.length > 8) bloodRipples.shift();
      }
    }
  }

  // Round transitions get a brief glitch slice too.
  const phaseKey = `${frame.phaseCode}:${frame.round}`;
  if (phaseKey !== lastPhaseKey) {
    lastPhaseKey = phaseKey;
    if (frame.phase === "countdown" || frame.phase === "roundEnd") triggerGlitch(0.85);
  }

  // Detect neighbors that just died -> ink splat droplets + puddle decal.
  if (bloodMode && frame.charCount > 0) {
    let anyDead = false;
    for (let i = 0; i < frame.charCount; i++) {
      if (Math.round(buf[frame.charsOff + i * CHAR_STRIDE + 5]!) === 4) {
        anyDead = true;
        break;
      }
    }
    if (anyDead || deadCharKeys.size > 0) {
      const nextDead = new Set<string>();
      for (let i = 0; i < frame.charCount; i++) {
        const o = frame.charsOff + i * CHAR_STRIDE;
        if (Math.round(buf[o + 5]!) !== 4) continue;
        const ci = clamp(Math.round(buf[o]!), 0, 8);
        const ch = CHARACTERS[ci]!;
        const wx = buf[o + 1]!;
        const wy = buf[o + 2]! - ch.height / 2;
        const key = `${ci}:${Math.round(wx * 10)}:${Math.round(wy * 10)}`;
        nextDead.add(key);
        if (!deadCharKeys.has(key)) fx.spawnBloodSplat(wx, wy, 1.7);
      }
      deadCharKeys = nextDead;
    }
  }

  if (frame.sounds && frame.sounds.length > 0) {
    audio.playSoundArray(frame.sounds);
    frame.sounds = null;
  }

  updateBulletsBin(buf, frame.bulletsOff, frame.bulletCount, now);
  updateOverlays();
}

function applySnapshot(msg: SnapshotMsg): void {
  packSnapshotToLiveFrame(msg, fixtureFrame);
  applyBinaryFrame(fixtureFrame);
}

function updateBulletsBin(buf: Float32Array, off: number, count: number, now: number): void {
  if (count === 0) {
    if (bulletRecords.length > 0) bulletRecords = [];
    return;
  }
  const old = bulletRecords;
  const used = new Set<number>();
  const next: BulletRenderItem[] = [];
  const interpMs = fixtureName ? 240 : 60;
  for (let bi = 0; bi < count; bi++) {
    const o = off + bi * BULLET_STRIDE;
    const kind = clamp(Math.round(buf[o]!), 0, 14);
    const x = buf[o + 1]!;
    const y = buf[o + 2]!;
    const angle = buf[o + 3]!;
    const scale = Math.max(0.1, buf[o + 4]!);
    const boosted = buf[o + 5]! !== 0;
    let bestIdx = -1;
    let bestDist = 42;
    for (let i = 0; i < old.length; i++) {
      if (used.has(i)) continue;
      const prev = old[i]!;
      if (prev.kind !== kind) continue;
      const d = Math.hypot(prev.toX - x, prev.toY - y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      used.add(bestIdx);
      const prev = old[bestIdx]!;
      next.push({
        kind,
        fromX: prev.toX,
        fromY: prev.toY,
        toX: x,
        toY: y,
        fromAngle: prev.toAngle,
        toAngle: angle,
        scale,
        boosted,
        start: now,
        interpMs,
        trail: [...prev.trail, { x, y }].slice(-7),
      });
    } else {
      next.push({
        kind,
        fromX: x,
        fromY: y,
        toX: x,
        toY: y,
        fromAngle: angle,
        toAngle: angle,
        scale,
        boosted,
        start: now,
        interpMs,
        trail: [{ x, y }],
      });
    }
  }
  bulletRecords = next;
}

// ---------- HTML overlays ----------

function deriveWinner(kind: "roundEnd" | "matchEnd", scoreA: number, scoreB: number): string {
  if (scoreA === scoreB) return "Draw!";
  const team = scoreA > scoreB ? "White" : "Red";
  return `${team} wins!`;
}

function isPausedNow(): boolean {
  return Boolean(liveFrame?.hasData ? liveFrame.paused : lobby?.paused);
}

function gameInProgress(): boolean {
  if (lobby) {
    if (lobby.phase === "lobby" || lobby.phase === "matchEnd") return false;
    if (lobby.phase === "roundEnd") return false;
  }
  if (liveFrame?.hasData && (liveFrame.phase === "roundEnd" || liveFrame.phase === "matchEnd")) {
    return false;
  }
  return Boolean((liveFrame && liveFrame.hasData) || (lobby && lobby.phase === "playing"));
}

function updatePauseUi(): void {
  const inGame = gameInProgress();
  const paused = isPausedNow();
  if (pauseBtn) {
    const hidePause = !(!fixtureName && Boolean(liveFrame?.hasData) && inGame && !paused);
    if (prevPauseBtnHidden !== hidePause) {
      prevPauseBtnHidden = hidePause;
      pauseBtn.classList.toggle("hidden", hidePause);
    }
    const pressed = paused ? "true" : "false";
    if (prevPauseBtnPressed !== pressed) {
      prevPauseBtnPressed = pressed;
      pauseBtn.setAttribute("aria-pressed", pressed);
    }
  }
  if (pauseOverlay) {
    const hideOverlay = !(paused && inGame);
    if (prevPauseOverlayHidden !== hideOverlay) {
      prevPauseOverlayHidden = hideOverlay;
      pauseOverlay.classList.toggle("hidden", hideOverlay);
      pauseOverlay.setAttribute("aria-hidden", hideOverlay ? "true" : "false");
    }
  }
}

function updateOverlays(): void {
  const inGame = lobby
    ? lobby.phase !== "lobby" && lobby.phase !== "matchEnd"
    : Boolean(
        liveFrame?.hasData && liveFrame.phase !== "roundEnd" && liveFrame.phase !== "matchEnd",
      );
  if (prevInGame !== inGame) {
    prevInGame = inGame;
    document.body.classList.toggle("in-game", inGame);
  }
  let mode: "none" | "lobby" | "end" = "none";
  let endKind: "roundEnd" | "matchEnd" = "roundEnd";
  if (lobby) {
    if (lobby.phase === "lobby") {
      // A non-null previewSlot means the host is cycling a structure on the
      // big screen; hide the lobby panel so the canvas preview is visible.
      mode = lobby.previewSlot ? "none" : "lobby";
    } else if (lobby.phase === "roundEnd") {
      mode = "end";
      endKind = "roundEnd";
    } else if (lobby.phase === "matchEnd") {
      mode = "end";
      endKind = "matchEnd";
    } else if (
      liveFrame?.hasData &&
      (liveFrame.phase === "roundEnd" || liveFrame.phase === "matchEnd")
    ) {
      mode = "end";
      endKind = liveFrame.phase === "matchEnd" ? "matchEnd" : "roundEnd";
    }
  }
  if (menuOpen && mode !== "lobby") closeMenu();
  const hideLobby = mode !== "lobby";
  if (prevLobbyHidden !== hideLobby) {
    prevLobbyHidden = hideLobby;
    lobbyOverlay.classList.toggle("hidden", hideLobby);
  }
  const hideEnd = mode !== "end";
  if (prevEndHidden !== hideEnd) {
    prevEndHidden = hideEnd;
    endOverlay.classList.toggle("hidden", hideEnd);
  }
  if (mode === "lobby" && lobby) {
    const key = `${lobby.phase}|${lobby.room}|${lobby.mode}|${lobby.mirror ? 1 : 0}|${lobby.tutorial ? 1 : 0}|${lobby.masterId}|${lobby.previewSlot ?? ""}|${lobby.canStart ? 1 : 0}|${lobby.publicOrigin}|${lobby.lanOrigin}|${lobby.joinPath}|${lobby.bloodMode ? 1 : 0}|${lobby.passPlay ? 1 : 0}|${screenId}|${lobby.layouts.teamA},${lobby.layouts.teamB},${lobby.layouts.central}|${lobby.weapons.join(",")}|${lobby.players.map((p) => `${p.id}:${p.name}:${p.team}:${p.ai ? 1 : 0}`).join(",")}`;
    if (key !== lobbyOverlayKey) {
      lobbyOverlayKey = key;
      renderLobbyOverlay(lobby);
    }
  } else if (mode === "lobby") {
    lobbyOverlayKey = "";
  }
  if (mode === "end" && lobby) {
    const snapIsEnd = Boolean(
      liveFrame?.hasData && (liveFrame.phase === "roundEnd" || liveFrame.phase === "matchEnd"),
    );
    const scoreA = snapIsEnd && liveFrame ? liveFrame.scoreA : lobby.scoreA;
    const scoreB = snapIsEnd && liveFrame ? liveFrame.scoreB : lobby.scoreB;
    const winner =
      (liveFrame?.banner && liveFrame.banner.title) || deriveWinner(endKind, scoreA, scoreB);
    const roundNo = liveFrame?.hasData ? liveFrame.round : 1;
    const blood = Boolean(lobby.bloodMode);
    const key = `${endKind}|${scoreA}|${scoreB}|${winner}|${roundNo}|${blood ? 1 : 0}`;
    if (key !== endOverlayKey) {
      endOverlayKey = key;
      renderEndOverlay(endKind, scoreA, scoreB, winner, roundNo);
    }
  } else if (mode !== "end") {
    endOverlayKey = "";
  }
  updatePauseUi();
}

function renderLobbyOverlay(l: LobbyMsg): void {
  const blood = Boolean(l.bloodMode) || forcedBlood;
  const join = joinUrl(l.publicOrigin || "https://hoa.ukg.one", l.joinPath || "/play");
  const room = l.room || "HOME";
  const bloodDrop = blood
    ? `<canvas class="blood-drop-logo" width="60" height="60" data-blood-drop data-drop-color="#dc1f3a" aria-hidden="true"></canvas>`
    : "";
  const humans = l.players.filter((p) => !p.ai);
  const whiteCount = humans.filter((p) => p.team === 0).length;
  const redCount = humans.filter((p) => p.team === 1).length;
  const waitCount = humans.length - whiteCount - redCount;
  const joinedHtml =
    humans.length > 0
      ? `<div class="lobby-joined" id="lobby-joined" aria-live="polite">
          <span class="joined-team white">WHITE <b>${whiteCount}</b></span>
          <span class="joined-sep">·</span>
          <span class="joined-team red">RED <b>${redCount}</b></span>${
            waitCount > 0
              ? `<span class="joined-sep">·</span><span class="joined-team wait">+${waitCount}</span>`
              : ""
          }
        </div>`
      : "";
  lobbyOverlay.innerHTML = `
    <div class="qr-board qr-board-single">
      <div class="qr-board-head">
        <div class="qr-title-wrap">
          ${bloodDrop}
          <h1 class="logo">THE HOA</h1>
        </div>
        <div class="room-code-block">
          <span class="room-code-label">ROOM</span>
          <b id="room-code" class="room-code-value">${esc(room)}</b>
        </div>
      </div>
      <div class="qr-single">
        <canvas id="qr-join" aria-label="QR code to join room ${esc(room)}"></canvas>
        <div class="qr-single-label">SCAN</div>
        ${joinedHtml}
      </div>
    </div>
    <button id="lobby-menu-btn" class="float-pill lobby-menu-btn" type="button" aria-haspopup="dialog">MENU</button>
  `;
  try {
    const qr = document.getElementById("qr-join") as HTMLCanvasElement | null;
    if (qr) drawQrToCanvas(qr, join, 420);
  } catch {
    // QR generation should never crash the screen.
  }
  try {
    paintAllBloodDrops(lobbyOverlay);
  } catch {
    // Decorative icon should never crash the screen.
  }
  updateNetStatus();
}

function renderEndOverlay(
  kind: "roundEnd" | "matchEnd",
  scoreA: number,
  scoreB: number,
  winner: string,
  roundNo: number,
): void {
  const seriesOver = kind === "matchEnd";
  const blood = Boolean(lobby?.bloodMode) || forcedBlood;
  const shownWinner = blood ? bloodRemapTeamText(winner) : winner;
  const shownUpper = shownWinner.replace(/[!?.]+$/g, "").toUpperCase();
  void roundNo;
  endOverlay.innerHTML = `
    <div class="end-panel">
      <div class="end-kicker">${seriesOver ? "MATCH OVER" : "ROUND OVER"}</div>
      <h2 class="end-title">${esc(shownUpper)}</h2>
      <div class="end-score">
        <span class="g">${scoreA}</span>
        <span class="dash">-</span>
        <span class="p">${scoreB}</span>
      </div>
      <div class="end-actions">
        <button class="btn primary" data-end-action="next" type="button">${seriesOver ? "Again" : "Next"}</button>
        <button class="btn" data-end-action="quit" type="button">Lobby</button>
      </div>
    </div>
  `;
}

endOverlay.addEventListener("click", (ev) => {
  const target = (ev.target as HTMLElement | null)?.closest("button[data-end-action]");
  if (!target) return;
  const action = target.getAttribute("data-end-action");
  if (action === "next") net.send({ t: "next_round" });
  else if (action === "quit") net.send({ t: "quit_match" });
});

function sendPause(paused: boolean): void {
  void audio.unlock();
  net.send({ t: "pause", paused });
}

pauseBtn?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  if (fixtureName || !gameInProgress()) return;
  sendPause(!isPausedNow());
});

document.getElementById("pause-resume")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  if (fixtureName) return;
  sendPause(false);
});

document.getElementById("pause-quit")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  if (fixtureName) return;
  net.send({ t: "quit_match" });
});

document.getElementById("take-back-btn")?.addEventListener("click", () => {
  hostSession?.takeOver();
});

// ---------- Lobby menu ----------

function syncMenuUi(): void {
  if (!menuOverlay) return;
  menuOverlay.classList.toggle("hidden", !menuOpen);
  menuOverlay.setAttribute("aria-hidden", menuOpen ? "false" : "true");
  if (menuSound) menuSound.textContent = audio.isMuted() ? "SOUND OFF" : "SOUND ON";
}

function openMenu(): void {
  if (!lobby || lobby.phase !== "lobby" || lobby.previewSlot) return;
  menuOpen = true;
  syncMenuUi();
}

function closeMenu(): void {
  if (!menuOpen) return;
  menuOpen = false;
  syncMenuUi();
}

lobbyOverlay.addEventListener("click", (ev) => {
  const target = (ev.target as HTMLElement | null)?.closest("#lobby-menu-btn");
  if (!target) return;
  ev.stopPropagation();
  openMenu();
});

menuPassPlay?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  closeMenu();
  void audio.unlock();
  net.send({ t: "start_pass" });
});

menuSound?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  void audio.unlock();
  audio.toggleMuted();
  syncMenuUi();
});

menuClose?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  closeMenu();
});

menuOverlay?.addEventListener("click", (ev) => {
  if (ev.target === menuOverlay) closeMenu();
});

// ---------- Fullscreen toggle ----------

function syncFullscreenUi(): void {
  if (!fullscreenBtn) return;
  const active = Boolean(document.fullscreenElement);
  const canEnter = typeof document.documentElement.requestFullscreen === "function";
  const canExit = typeof document.exitFullscreen === "function";
  fullscreenBtn.textContent = active ? "EXIT FULLSCREEN" : "FULLSCREEN";
  fullscreenBtn.setAttribute("aria-label", active ? "Exit fullscreen" : "Enter fullscreen");
  fullscreenBtn.setAttribute("aria-pressed", active ? "true" : "false");
  fullscreenBtn.disabled = active ? !canExit : !canEnter;
}

function runFullscreenAction(action: () => Promise<void> | void): void {
  try {
    const result = action();
    if (result && typeof result.catch === "function") {
      result.catch(() => {
        syncFullscreenUi();
      });
    }
  } catch {
    syncFullscreenUi();
  }
}

fullscreenBtn?.addEventListener("pointerdown", (ev) => {
  ev.stopPropagation();
});

fullscreenBtn?.addEventListener("click", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  if (document.fullscreenElement) {
    const exit = document.exitFullscreen;
    if (typeof exit !== "function") return;
    runFullscreenAction(() => exit.call(document));
  } else {
    const request = document.documentElement.requestFullscreen;
    if (typeof request !== "function") return;
    runFullscreenAction(() => request.call(document.documentElement));
  }
});

fullscreenBtn?.addEventListener("keydown", (ev) => {
  if (ev.code === "Space" || ev.key === " " || ev.key === "Enter") ev.stopPropagation();
});

syncFullscreenUi();
document.addEventListener("fullscreenchange", syncFullscreenUi);
document.addEventListener("fullscreenerror", syncFullscreenUi);

// ---------- Audio UI ----------

function isCompactOrTouchScreen(): boolean {
  if (typeof window === "undefined") return false;
  if (window.innerWidth <= 760) return true;
  try {
    if (window.matchMedia("(pointer: coarse)").matches) return true;
  } catch {
    // ignore matchMedia failures
  }
  return "ontouchstart" in window || (navigator?.maxTouchPoints ?? 0) > 0;
}

function updateAudioUi(state: AudioState, muted: boolean): void {
  const hideKeyHint = isCompactOrTouchScreen();
  muteBtn.textContent = muted
    ? hideKeyHint
      ? "SOUND OFF"
      : "SOUND OFF (M)"
    : hideKeyHint
      ? "SOUND ON"
      : "SOUND ON (M)";
  const showBadge = state === "locked" || state === "suspended";
  soundBadge.classList.toggle("hidden", !showBadge);
  if (menuSound) menuSound.textContent = muted ? "SOUND OFF" : "SOUND ON";
}

updateAudioUi(audio.getState(), audio.isMuted());
audio.onChange(updateAudioUi);

muteBtn.addEventListener("click", (ev) => {
  ev.stopPropagation();
  void audio.unlock();
  audio.toggleMuted();
});

soundBadge.addEventListener("click", (ev) => {
  ev.stopPropagation();
  void audio.unlock();
});

function unlockAudio(): void {
  if (audio.getState() === "locked" || audio.getState() === "suspended") {
    void audio.unlock();
  }
}

window.addEventListener("pointerdown", unlockAudio, { capture: true });
window.addEventListener("keydown", unlockAudio, { capture: true });

// ---------- Local keyboard & mouse controls ----------

const screenAimThrottle = new AimThrottle(
  (u) => {
    net.send({
      t: "aim",
      distance: u.distance,
      degree: u.degree,
      cancelled: u.cancelled,
      touch: u.touch,
      fromScreen: true,
    });
  },
  { minIntervalMs: 16 },
);

let activePointerId: number | null = null;

function canvasPoint(ev: PointerEvent): { x: number; y: number } {
  const rect = cachedCanvasRect ?? (cachedCanvasRect = canvas.getBoundingClientRect());
  return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
}

function canLocalControl(): boolean {
  return Boolean(
    liveFrame?.hasData &&
    !liveFrame.paused &&
    !(lobby && lobby.phase === "lobby") &&
    (hostSession ? hostSession.canLocalAim() : false),
  );
}

function canLocalAim(): boolean {
  return Boolean(liveFrame?.hasData && liveFrame.phase === "aim" && canLocalControl());
}

function canLocalTrigger(): boolean {
  return Boolean(liveFrame?.hasData && liveFrame.triggerHint && canLocalControl());
}

function addTapRipple(ev: PointerEvent): void {
  const p = canvasPoint(ev);
  tapRipples.push({ x: p.x, y: p.y, life: 0.32, maxLife: 0.32 });
  if (tapRipples.length > 6) tapRipples.shift();
}

function onStagePointerDown(ev: PointerEvent): void {
  if (ev.pointerType === "mouse" && ev.button !== 0) return;
  if (canLocalTrigger()) {
    ev.preventDefault();
    addTapRipple(ev);
    net.send({ t: "trigger" });
    return;
  }
  if (activePointerId !== null) return;
  if (!canLocalAim()) return;
  ev.preventDefault();
  const p = canvasPoint(ev);
  activePointerId = ev.pointerId;
  try {
    canvas.setPointerCapture(ev.pointerId);
  } catch {
    // ignore
  }
  localDrag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, cancelled: true };
  screenAimThrottle.pointerDown(p.x, p.y, true);
}

function onStagePointerMove(ev: PointerEvent): void {
  if (activePointerId !== ev.pointerId || !localDrag) return;
  ev.preventDefault();
  const p = canvasPoint(ev);
  const aim = computeAim(localDrag.x0, localDrag.y0, p.x, p.y, true);
  localDrag.x1 = p.x;
  localDrag.y1 = p.y;
  localDrag.cancelled = aim.cancelled;
  screenAimThrottle.pointerMove(p.x, p.y, true);
}

function finishLocalAim(ev: PointerEvent, cancelled: boolean): void {
  if (activePointerId !== ev.pointerId) return;
  const p = canvasPoint(ev);
  if (cancelled) screenAimThrottle.pointerCancel(p.x, p.y);
  else screenAimThrottle.pointerUp(p.x, p.y, true);
  localDrag = null;
  activePointerId = null;
  try {
    canvas.releasePointerCapture(ev.pointerId);
  } catch {
    // ignore
  }
}

function onStagePointerUp(ev: PointerEvent): void {
  finishLocalAim(ev, false);
}

function onStagePointerCancel(ev: PointerEvent): void {
  finishLocalAim(ev, true);
}

function onStageContextMenu(ev: Event): void {
  ev.preventDefault();
}

function bindStageListeners(el: HTMLCanvasElement): void {
  el.addEventListener("pointerdown", onStagePointerDown);
  el.addEventListener("pointermove", onStagePointerMove);
  el.addEventListener("pointerup", onStagePointerUp);
  el.addEventListener("pointercancel", onStagePointerCancel);
  el.addEventListener("lostpointercapture", onStagePointerCancel);
  el.addEventListener("contextmenu", onStageContextMenu);
}

bindStageListeners(canvas);

function fallbackTo2d(): void {
  if (rendererMode === "2d") return;
  if (glRenderer) {
    glRenderer.dispose();
    glRenderer = null;
  }
  const replacement = document.createElement("canvas");
  replacement.id = "stage";
  replacement.width = canvas.width;
  replacement.height = canvas.height;
  canvas.replaceWith(replacement);
  canvas = replacement;
  bindStageListeners(canvas);
  ctx2d = canvas.getContext("2d", { alpha: false });
  rendererMode = "2d";
  cachedCanvasRect = canvas.getBoundingClientRect();
  lastHudKey = "";
}

window.addEventListener("keydown", (ev) => {
  if (ev.repeat) return;
  if (ev.code === "Escape" || ev.key === "Escape") {
    if (menuOpen) {
      ev.preventDefault();
      closeMenu();
      return;
    }
    if (!fixtureName && liveFrame?.hasData && gameInProgress()) {
      ev.preventDefault();
      sendPause(!isPausedNow());
    }
    return;
  }
  if (ev.code === "Space") {
    if (canLocalTrigger()) {
      ev.preventDefault();
      net.send({ t: "trigger" });
    }
    return;
  }
  const k = ev.key.toLowerCase();
  if (k === "k") {
    if (
      liveFrame?.hasData &&
      liveFrame.phase === "aim" &&
      liveFrame.canKamikaze &&
      !liveFrame.paused
    ) {
      net.send({ t: "kamikaze" });
    }
  } else if (k === "m") {
    audio.toggleMuted();
  }
});

function refreshCanvasRect(): void {
  try {
    cachedCanvasRect = canvas.getBoundingClientRect();
  } catch {
    cachedCanvasRect = null;
  }
}

function onViewportResize(): void {
  refreshCanvasRect();
  lastHudKey = "";
  updateAudioUi(audio.getState(), audio.isMuted());
}

window.addEventListener("resize", onViewportResize);
window.addEventListener("orientationchange", onViewportResize);
window.addEventListener("scroll", invalidateCanvasRect, { passive: true });

// ---------- Canvas rendering ----------

const CHAR_VISUAL_SCALE = 1.45;

function drawSceneCharactersBin(
  cx: CanvasRenderingContext2D,
  t: ViewTransform,
  f: LiveFrame,
  nowTime: number,
): void {
  const buf = f.buf;
  const activeTeam = f.activeTeam;
  const aimAngle = f.aimVisible ? f.aimAngle : 0;
  for (let i = 0; i < f.charCount; i++) {
    const o = f.charsOff + i * CHAR_STRIDE;
    const ci = clamp(Math.round(buf[o]!), 0, 8);
    const ch = CHARACTERS[ci]!;
    const wx = buf[o + 1]!;
    const wy = buf[o + 2]!;
    const angle = buf[o + 3]!;
    const facing = buf[o + 4]! >= 0 ? 1 : -1;
    const stateIdx = clamp(Math.round(buf[o + 5]!), 0, 9);
    const team = Math.round(buf[o + 6]!);
    const active = buf[o + 7]! !== 0 || (team === activeTeam && f.activeCharId === ch.id);
    const px = t.sx(wx);
    const scale = t.scale;
    const footWorldY = wy - ch.height / 2;
    const footY = t.sy(footWorldY);
    if (stateIdx === 4) {
      drawGravestone(cx, px, footY, scale * 1.0, nowTime, bloodMode);
      continue;
    }
    const hDraw = ch.height * CHAR_VISUAL_SCALE;
    const centerY = t.sy(footWorldY + hDraw / 2);
    fillEllipse(
      cx,
      px,
      footY + 0.02 * scale,
      Math.max(3, ch.width * 0.56 * CHAR_VISUAL_SCALE * scale),
      Math.max(2, 0.18 * scale),
      bloodMode ? "rgba(0,0,0,0.5)" : "rgba(20,30,25,0.2)",
    );
    const lookAngle = active ? aimAngle : facing > 0 ? 0 : 180;
    drawCharacterCached(cx, ci, {
      x: px,
      y: centerY,
      heightWorld: hDraw,
      pxPerWorld: scale,
      angleDeg: angle,
      facing,
      stateIndex: stateIdx,
      time: nowTime,
      lookAngleDeg: lookAngle,
      blood: bloodMode,
      active,
      team,
    });
  }
}

function drawSceneLaunchersBin(
  cx: CanvasRenderingContext2D,
  t: ViewTransform,
  f: LiveFrame,
  nowTime: number,
): void {
  if (!f.aimVisible) return;
  const angle = f.aimAngle;
  const rad = (angle * Math.PI) / 180;
  const activeTeam = f.activeTeam;
  let weaponId = f.weaponId;
  let ax = f.aimX - Math.cos(rad) * 0.4;
  let ay = f.aimY - Math.sin(rad) * 0.3;
  const buf = f.buf;
  for (let i = 0; i < f.charCount; i++) {
    const o = f.charsOff + i * CHAR_STRIDE;
    const ci = clamp(Math.round(buf[o]!), 0, 8);
    const team = Math.round(buf[o + 6]!);
    const active = buf[o + 7]! !== 0 || (team === activeTeam && f.activeCharId === CHAR_IDS[ci]);
    if (!active) continue;
    const ch = CHARACTERS[ci]!;
    const facing = buf[o + 4]! >= 0 ? 1 : -1;
    if (!weaponId) weaponId = ch.defaultWeapon;
    const footWorldY = buf[o + 2]! - ch.height / 2;
    const hDraw = ch.height * CHAR_VISUAL_SCALE;
    ax = buf[o + 1]! + Math.cos(rad) * 0.55 + facing * 0.06;
    ay = footWorldY + hDraw * 0.62 + Math.sin(rad) * 0.35;
    break;
  }
  if (!weaponId) weaponId = "flamingo";
  drawLauncher(cx, weaponId, t.sx(ax), t.sy(ay), angle, t.scale, nowTime, bloodMode);
}

function drawSceneBullets(
  cx: CanvasRenderingContext2D,
  t: ViewTransform,
  nowMs: number,
  nowTime: number,
): void {
  const sf = clamp(t.scale / 14, 0.62, 1.5);
  const blood = bloodMode;
  for (const rec of bulletRecords) {
    const u = clamp((nowMs - rec.start) / rec.interpMs, 0, 1);
    const x = rec.fromX + (rec.toX - rec.fromX) * u;
    const y = rec.fromY + (rec.toY - rec.fromY) * u;
    const ang = rec.fromAngle + angleDelta(rec.fromAngle, rec.toAngle) * u;
    const color = (blood ? BLOOD_BULLET_COLORS : BULLET_COLORS)[rec.kind] ?? "#ffffff";
    const trail = rec.trail;
    // Fading motion trail.
    for (let i = 0; i < trail.length; i++) {
      const p = trail[i]!;
      const k = (i + 1) / trail.length;
      if (i === trail.length - 1) continue;
      fillCircle(cx, t.sx(p.x), t.sy(p.y), (1.6 + k * 3.2) * sf, rgba(color, 0.1 + k * 0.28));
    }
    if (trail.length > 1) {
      const prev = trail[trail.length - 2]!;
      cx.save();
      cx.strokeStyle = rgba(color, 0.22);
      cx.lineWidth = 3 * sf;
      cx.lineCap = "round";
      cx.beginPath();
      cx.moveTo(t.sx(prev.x), t.sy(prev.y));
      cx.lineTo(t.sx(x), t.sy(y));
      cx.stroke();
      cx.restore();
    }
    if (rec.boosted) {
      // Golden sparkle trail (crimson halo sparks in Blood Mode).
      for (let i = 0; i < trail.length; i++) {
        const p = trail[i]!;
        const k = (i + 1) / trail.length;
        const wob = Math.sin(nowTime * 10 + i * 1.9) * 4 * sf;
        const sx = t.sx(p.x) + wob;
        const sy = t.sy(p.y) - Math.cos(nowTime * 8 + i) * 4 * sf;
        fillCircle(
          cx,
          sx,
          sy,
          (1.5 + k * 2.2) * sf,
          blood ? rgba(BLOOD_COLORS.redBright, 0.4 + k * 0.5) : rgba("#ffcc01", 0.35 + k * 0.55),
        );
        if (i % 2 === 0)
          fillCircle(
            cx,
            sx,
            sy,
            (0.7 + k) * sf,
            blood ? "rgba(255,225,225,0.8)" : "rgba(255,255,255,0.85)",
          );
      }
    }
    const sx = t.sx(x);
    const sy = t.sy(y);
    if (rec.boosted) {
      const rad = bulletVisualRadius(rec.kind, rec.scale, t.scale);
      if (blood) {
        // Bright crimson-red halo ring.
        fillCircle(cx, sx, sy, rad * 1.45, rgba(BLOOD_COLORS.red, 0.25));
        cx.save();
        cx.beginPath();
        cx.arc(sx, sy, rad * 1.5, 0, Math.PI * 2);
        cx.strokeStyle = rgba(BLOOD_COLORS.redBright, 0.95);
        cx.lineWidth = Math.max(2, 2.4 * sf);
        cx.stroke();
        cx.restore();
        for (let j = 0; j < 3; j++) {
          const a = nowTime * 5 + (j * Math.PI * 2) / 3;
          fillCircle(
            cx,
            sx + Math.cos(a) * rad * 1.62,
            sy + Math.sin(a) * rad * 1.62,
            2.4 * sf,
            j % 2 === 0 ? BLOOD_COLORS.redText : BLOOD_COLORS.offwhite,
          );
        }
      } else {
        fillCircle(cx, sx, sy, rad * 1.32, "rgba(255,204,1,0.2)");
        for (let j = 0; j < 3; j++) {
          const a = nowTime * 5 + (j * Math.PI * 2) / 3;
          fillCircle(
            cx,
            sx + Math.cos(a) * rad * 1.35,
            sy + Math.sin(a) * rad * 1.35,
            2.6 * sf,
            "#ffe066",
          );
        }
      }
    }
    drawBullet(cx, rec.kind, {
      x: sx,
      y: sy,
      angleDeg: ang,
      scale: rec.scale,
      boosted: rec.boosted ? 1 : 0,
      time: nowTime,
      pxPerWorld: t.scale,
      blood,
    });
  }
}

function drawPreviewSpawns(
  ctx: CanvasRenderingContext2D,
  layout: PreviewLayout,
  t: ViewTransform,
  slot: LayoutSlot,
  blood: boolean,
): void {
  const spawns = layout.spawnPoints ?? [];
  if (spawns.length === 0) return;
  const isWhite = slot === "teamA";
  const fillCol = blood
    ? isWhite
      ? BLOOD_COLORS.offwhite
      : BLOOD_COLORS.redBright
    : isWhite
      ? "#f7f3ea"
      : slot === "teamB"
        ? "#d21f33"
        : "#d9a520";
  const strokeCol = blood
    ? isWhite
      ? BLOOD_COLORS.offwhite
      : BLOOD_COLORS.redBright
    : isWhite
      ? "#232a33"
      : slot === "teamB"
        ? "#d21f33"
        : "#d9a520";
  const dotCol = blood ? strokeCol : isWhite ? "#232a33" : strokeCol;
  ctx.save();
  for (const sp of spawns) {
    const x = Number(sp.x) || 0;
    const y = Number(sp.y) || 0;
    const sx = t.sx(x);
    const sy = t.sy(GROUND_Y + y);
    const r = Math.max(3, 0.42 * t.scale);
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = rgba(fillCol, blood ? 0.32 : isWhite ? 0.82 : 0.24);
    ctx.fill();
    ctx.lineWidth = Math.max(1.4, 0.11 * t.scale);
    ctx.strokeStyle = rgba(strokeCol, blood ? 0.9 : 0.92);
    ctx.stroke();
    fillCircle(ctx, sx, sy, Math.max(1.5, r * 0.34), rgba(dotCol, 0.95));
  }
  ctx.restore();
}

function drawPreviewBanner(
  ctx: CanvasRenderingContext2D,
  cssW: number,
  cssH: number,
  pv: PreviewUiState | null,
  blood: boolean,
): void {
  const k = clamp(Math.min(cssW / 1920, cssH / 1080), 0.58, 1.3);
  const titleSize = Math.max(16, 34 * k);
  const subSize = Math.max(10, 15 * k);
  const slot = pv?.slot ?? "central";
  const slotLabel = pv?.slotLabel ?? "Layout";
  const layoutTitle = pv?.layout
    ? pv.layout.name || layoutName(pv.id)
    : pv?.error
      ? layoutName(pv.id)
      : "Loading…";
  const title = `${slotLabel} · ${layoutTitle}`;
  const sub = pv?.error ? pv.error : pv?.random ? "RANDOM" : "";
  const titleFont = blood
    ? `700 ${titleSize}px ${BLOOD_FONTS.display}`
    : `${titleSize}px Bangers, "Arial Black", Impact, sans-serif`;
  const subFont = blood
    ? `600 ${subSize}px ${BLOOD_FONTS.mono}`
    : `${subSize}px HoaMono, ui-monospace, monospace`;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = titleFont;
  const titleW = ctx.measureText(title).width;
  ctx.font = subFont;
  const subW = ctx.measureText(sub).width;
  const padX = Math.max(18, 28 * k);
  const padY = Math.max(8, 12 * k);
  const gap = sub ? Math.max(3, 5 * k) : 0;
  const panelW = Math.min(cssW * 0.86, Math.max(titleW, subW) + padX * 2);
  const panelH = titleSize + (sub ? subSize + gap : 0) + padY * 2;
  const x = (cssW - panelW) / 2;
  const y = clamp(cssH * 0.022, 8, 24);
  const isWhite = slot === "teamA";
  const border = blood
    ? isWhite
      ? BLOOD_COLORS.offwhite
      : BLOOD_COLORS.red
    : isWhite
      ? "#232a33"
      : slot === "teamB"
        ? "#d21f33"
        : "#d9a520";
  const panel = blood
    ? "rgba(5,5,5,0.92)"
    : isWhite
      ? "rgba(247,243,234,0.96)"
      : "rgba(35,42,51,0.92)";
  fillRoundRect(ctx, x, y, panelW, panelH, 14 * k, border);
  fillRoundRect(ctx, x + 2.5, y + 2.5, panelW - 5, panelH - 5, 11.5 * k, panel);
  ctx.fillStyle = blood
    ? isWhite
      ? BLOOD_COLORS.offwhite
      : BLOOD_COLORS.redBright
    : isWhite
      ? "#232a33"
      : "#fffaf0";
  ctx.font = titleFont;
  ctx.fillText(title, cssW / 2, y + padY + titleSize * 0.5, panelW - padX * 2);
  if (sub) {
    ctx.fillStyle = blood ? BLOOD_COLORS.offwhite : isWhite ? "#52606d" : "#fde3e6";
    ctx.font = subFont;
    ctx.fillText(sub, cssW / 2, y + padY + titleSize + gap + subSize * 0.5, panelW - padX * 2);
  }
  ctx.restore();
}

function resizeCanvas(): { cssW: number; cssH: number; dpr: number } {
  const cssW = Math.max(1, window.innerWidth);
  const cssH = Math.max(1, window.innerHeight);
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const pw = Math.round(cssW * dpr);
  const ph = Math.round(cssH * dpr);
  let resized = false;
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
    resized = true;
  }
  if (hudCanvas.width !== pw || hudCanvas.height !== ph) {
    hudCanvas.width = pw;
    hudCanvas.height = ph;
    resized = true;
  }
  if (resized) {
    refreshCanvasRect();
    lastHudKey = "";
  }
  if (ctx2d) ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { cssW, cssH, dpr };
}

function computeBulletPromptsKey(
  f: LiveFrame,
  tWorld: ViewTransform,
  cssW: number,
  cssH: number,
): string {
  if (f.bulletCount === 0) return "";
  const topEdge = hudTopInset(cssW, cssH) + 8;
  const buf = f.buf;
  let out = "";
  for (let i = 0; i < f.bulletCount; i++) {
    const o = f.bulletsOff + i * BULLET_STRIDE;
    const sx = tWorld.sx(buf[o + 1]!);
    const sy = tWorld.sy(buf[o + 2]!);
    const counter = Math.round(buf[o + 6]!);
    if (counter > 0 || sy < topEdge - 4) {
      out += `${Math.round(sx)},${Math.round(sy)},${counter};`;
    }
  }
  return out;
}

function renderHudLayer(
  cssW: number,
  cssH: number,
  dpr: number,
  blood: boolean,
  previewActive: boolean,
  lobbyOnly: boolean,
  tWorld: ViewTransform,
): void {
  if (previewActive) {
    const pv = previewUi;
    const key = `pv|${cssW}|${cssH}|${dpr}|${blood ? 1 : 0}|${fontLoadRev}|${pv?.key ?? ""}|${pv?.id ?? ""}|${pv?.layout?.name ?? ""}|${pv?.error ?? ""}|${pv?.random ? 1 : 0}`;
    if (key === lastHudKey) {
      hudSkips++;
      return;
    }
    lastHudKey = key;
    hudRedraws++;
    hudHasContent = true;
    hudCtx.clearRect(0, 0, cssW, cssH);
    drawPreviewBanner(hudCtx, cssW, cssH, pv, blood);
    return;
  }

  const f = liveFrame;
  if (!f || !f.hasData || lobbyOnly || !hudSnap) {
    if (hudHasContent) {
      hudCtx.clearRect(0, 0, cssW, cssH);
      hudHasContent = false;
      lastHudKey = "";
    } else {
      hudSkips++;
    }
    return;
  }

  const timer = clamp(f.timer, 0, MAX_TURN_TIME);
  const timerInt = Math.max(0, Math.ceil(timer - 0.001));
  const barMaxPx = Math.max(cssW * 0.42, Math.min(cssW * 0.56, 560));
  const timerBarPx = Math.round((timer / MAX_TURN_TIME) * barMaxPx);
  const countdownQ = f.phase === "countdown" && f.countdown > 0 ? Math.round(f.countdown * 30) : 0;
  const calloutQ = Math.round(lastWeaponCallout.alpha * 100);
  const aimAngleQ = f.camPip && f.aimVisible ? Math.round(f.aimAngle * 2) : -9999;
  const trigPulseQ = f.triggerHint ? Math.floor(time * 20) : 0;
  const tapKey = f.hasTapPrompt
    ? `${Math.round(tWorld.sx(f.tapPromptX))},${Math.round(tWorld.sy(f.tapPromptY))},${f.tapPromptCount},${Math.floor(time * 24)}`
    : "";
  const hazKey = f.hasHazardTurns
    ? `${Math.round(tWorld.sx(f.hazardX))},${Math.round(tWorld.sy(f.hazardY))},${f.hazardTurns}`
    : "";
  const bulKey = computeBulletPromptsKey(f, tWorld, cssW, cssH);
  const dragging = Boolean(localDrag);

  const key =
    `gm|${cssW}|${cssH}|${dpr}|${blood ? 1 : 0}|${fontLoadRev}` +
    `|${f.phaseCode}|${f.round}|${f.scoreA}|${f.scoreB}|${f.activeTeam}` +
    `|${f.sidesFlipped ? 1 : 0}|${f.paused ? 1 : 0}|${f.metaRev}|${f.teamStateMask}` +
    `|${timerInt}|${timerBarPx}|${countdownQ}|${calloutQ}` +
    `|${dragging ? 1 : 0}|${f.aimVisible ? 1 : 0}|${f.camPip ? 1 : 0}|${aimAngleQ}` +
    `|${f.triggerHint ? 1 : 0}|${trigPulseQ}|${tapKey}|${hazKey}|${bulKey}`;

  if (key === lastHudKey) {
    hudSkips++;
    return;
  }
  lastHudKey = key;
  hudRedraws++;
  hudHasContent = true;
  hudCtx.clearRect(0, 0, cssW, cssH);
  drawWorldPrompts(hudCtx, tWorld, hudSnap, time, blood, cssW, cssH);
  drawHud(hudCtx, cssW, cssH, hudSnap, time, blood, lastWeaponCallout.alpha, dragging);
}

function renderFrame(nowMs: number, dt: number): void {
  if (glRenderer && glRenderer.isLost()) {
    if (glLostSinceMs === 0) glLostSinceMs = nowMs;
    else if (nowMs - glLostSinceMs > 600) fallbackTo2d();
  } else {
    glLostSinceMs = 0;
  }

  const { cssW, cssH, dpr } = resizeCanvas();
  const fit = computeGlobalFit(cssW, cssH);
  const previewActive = Boolean(lobby && lobby.phase === "lobby" && lobby.previewSlot);
  const lobbyOnly = Boolean(lobby && lobby.phase === "lobby" && !previewActive);
  const f = liveFrame && liveFrame.hasData ? liveFrame : null;
  const camMode = previewActive ? "global" : f ? f.camMode : "global";
  const targetX = f ? f.camX : 0;
  const targetY = f ? f.camY : -14;
  const targetZoom = f ? clampCameraZoom(f.camZoom) : 1;
  if (!camInit) {
    const initCenter = frameCameraTarget(targetX, targetY, targetZoom, camMode, cssW, cssH);
    cam = { x: initCenter.x, y: initCenter.y, zoom: targetZoom };
    camInit = true;
  } else {
    const nextCam = stepCameraState(
      cam,
      { x: targetX, y: targetY, zoom: targetZoom, mode: camMode },
      dt,
      cssW,
      cssH,
    );
    cam.x = nextCam.x;
    cam.y = nextCam.y;
    cam.zoom = nextCam.zoom;
  }

  const blood = bloodMode;
  const t = makeSceneTransform(cssW, cssH, {
    x: cam.x,
    y: cam.y,
    zoom: cam.zoom,
    mode: camMode,
  });
  // Unshaken debug values for camera-stability tests.
  const unshakenGroundY = t.sy(GROUND_Y);
  debugGroundY = unshakenGroundY;
  debugHorizonY = unshakenGroundY;
  debugCam = { x: cam.x, y: cam.y, zoom: cam.zoom };
  debugCamMode = camMode;
  debugScale = t.scale;
  debugPip = Boolean(f?.camPip);

  // Server-decayed shake in world units, applied around the camera center.
  const shakeAmp = f ? clamp(f.camShake, 0, 2) : 0;
  const shakeScale = blood && reducedMotion ? 0 : 1;
  const shakeX = Math.sin(time * 68) * shakeAmp * shakeScale * t.scale;
  const shakeY = Math.cos(time * 55) * shakeAmp * shakeScale * t.scale;
  t.ox += shakeX;
  t.oy += shakeY;

  const horizonY = t.sy(GROUND_Y);
  const flipped = Boolean(f?.sidesFlipped);
  const tWorld = flipped ? mirrorSceneTransform(t, cssW) : t;
  let ripples: BloodRipple[] | undefined;
  if (blood && bloodRipples.length > 0) {
    ripples = bloodRipples.map((r) => {
      const k = 1 - Math.max(0, r.life) / r.maxLife;
      const radius = r.r0 + (1 - (1 - k) * (1 - k)) * 190;
      return {
        x: tWorld.sx(r.wx) / cssW,
        y: clamp(t.sy(r.wy) / cssH, 0.08, 0.9),
        radius,
        alpha: Math.max(0, 1 - k) * 0.55,
      };
    });
  }
  const sceneryView = {
    zoom: cam.zoom,
    camX: cam.x,
    baseScale: fit.scale,
    refHorizonY: fit.groundScreenY,
    shakeX,
  };
  const ghostTeam = f ? activeGhostTeam(f) : null;
  const pv = previewActive ? previewUi : null;
  const pt = pv?.layout
    ? makePreviewTransform(cssW, cssH, previewLayoutBounds(pv.layout), horizonY)
    : null;

  if (glRenderer && !glRenderer.isLost()) {
    const glitchStrength =
      blood && glitchTimer > 0 && !reducedMotion ? clamp(glitchTimer / 0.2, 0, 1) : 0;
    glRenderer.renderWorld({
      cssW,
      cssH,
      dpr,
      time,
      nowMs,
      blood,
      flipped,
      horizonY,
      sceneryView,
      tWorld,
      tUnflipped: t,
      frame: f,
      lobbyOnly,
      previewActive,
      previewLayout: pv?.layout ?? null,
      previewSlot: pv?.slot ?? null,
      previewTransform: pt,
      previewBodyRows: pv?.bodyRows ?? null,
      ghostTeam,
      bullets: bulletRecords,
      fx,
      bloodRipples: ripples,
      tapRipples,
      glitchStrength,
      glitchSeed: glitchSeed + Math.floor(time * 30),
    });
  } else if (ctx2d) {
    const ctx = ctx2d;
    drawScenery(ctx, cssW, cssH, horizonY, flipped, time, blood, ripples, sceneryView);
    drawGround(ctx, tWorld, cssW, cssH, time, blood);
    if (previewActive) {
      if (pv?.layout && pt) {
        const rows = pv.bodyRows ?? layoutToBodyRows(pv.layout);
        drawBodies(ctx, rows, pt, cssW, cssH, time, blood);
        drawPreviewSpawns(ctx, pv.layout, pt, pv.slot, blood);
      }
    } else if (f && !lobbyOnly) {
      drawBodiesBin(
        ctx,
        f.buf,
        f.bodiesOff,
        f.bodyCount,
        tWorld,
        cssW,
        cssH,
        time,
        blood,
        ghostTeam,
      );
      drawSceneCharactersBin(ctx, tWorld, f, time);
      drawSceneLaunchersBin(ctx, tWorld, f, time);
      drawAimAndTrajBin(ctx, tWorld, f, time, localDrag, blood, cssW);
      drawSceneBullets(ctx, tWorld, nowMs, time);
      fx.draw(ctx, tWorld);
    } else {
      fx.draw(ctx, t);
    }
    if (tapRipples.length > 0) {
      ctx.save();
      for (const rip of tapRipples) {
        const k = 1 - Math.max(0, rip.life) / rip.maxLife;
        ctx.beginPath();
        ctx.arc(rip.x, rip.y, 14 + k * 46, 0, Math.PI * 2);
        ctx.strokeStyle = blood
          ? `rgba(255,64,87,${(1 - k) * 0.85})`
          : `rgba(255,204,1,${(1 - k) * 0.9})`;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      ctx.restore();
    }
    // Brief horizontal slice glitch on big explosions / round transitions.
    if (blood && glitchTimer > 0 && !reducedMotion) {
      const strength = clamp(glitchTimer / 0.2, 0, 1);
      applyGlitchSlices(ctx, canvas, strength, glitchSeed + Math.floor(time * 30));
    }
  }

  renderHudLayer(cssW, cssH, dpr, blood, previewActive, lobbyOnly, tWorld);
}

// Synchronous composite capture helper for E2E pixel verification (works with
// both WebGL2 preserveDrawingBuffer:false and Canvas 2D + #hud-stage overlay).
let captureCanvas: HTMLCanvasElement | null = null;
let captureCtx: CanvasRenderingContext2D | null = null;

function captureCompositeImageData(): ImageData {
  // Ensure WebGL2 drawing buffer is freshly drawn in this same turn.
  renderFrame(performance.now(), 0);
  const w = canvas.width;
  const h = canvas.height;
  if (!captureCanvas) {
    captureCanvas = document.createElement("canvas");
    captureCtx = captureCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (captureCanvas.width !== w || captureCanvas.height !== h) {
    captureCanvas.width = w;
    captureCanvas.height = h;
    captureCtx = captureCanvas.getContext("2d", { willReadFrequently: true });
  }
  const cg = captureCtx!;
  cg.setTransform(1, 0, 0, 1, 0, 0);
  cg.clearRect(0, 0, w, h);
  cg.drawImage(canvas, 0, 0, w, h);
  if (hudCanvas.width > 0 && hudCanvas.height > 0) {
    cg.drawImage(hudCanvas, 0, 0, w, h);
  }
  return cg.getImageData(0, 0, w, h);
}

if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__hoaCaptureComposite = captureCompositeImageData;
  (window as unknown as Record<string, unknown>).__hoaScreenDebug = getScreenDebug;
}

function frame(nowMs: number): void {
  const rawDt = Math.max(0.001, (nowMs - lastFrameTs) / 1000);
  const dt = Math.min(0.05, rawDt);
  lastFrameTs = nowMs;
  // Unified single-rAF: advance WASM simulation + binary frame right before render.
  if (hostSession) hostSession.stepFrame(nowMs);
  time += dt;
  fx.update(dt);
  if (localDrag !== null && !canLocalAim()) {
    screenAimThrottle.pointerCancel(localDrag.x1, localDrag.y1);
    localDrag = null;
    activePointerId = null;
  }
  lastWeaponCallout = stepWeaponCallout(weaponCalloutState, hudSnap, Math.min(0.5, rawDt));
  if (glitchTimer > 0) glitchTimer = Math.max(0, glitchTimer - dt);
  if (bloodRipples.length > 0) {
    for (let i = bloodRipples.length - 1; i >= 0; i--) {
      bloodRipples[i]!.life -= dt;
      if (bloodRipples[i]!.life <= 0) {
        const last = bloodRipples.length - 1;
        if (i !== last) bloodRipples[i] = bloodRipples[last]!;
        bloodRipples.pop();
      }
    }
  }
  if (tapRipples.length > 0) {
    for (let i = tapRipples.length - 1; i >= 0; i--) {
      tapRipples[i]!.life -= dt;
      if (tapRipples[i]!.life <= 0) {
        const last = tapRipples.length - 1;
        if (i !== last) tapRipples[i] = tapRipples[last]!;
        tapRipples.pop();
      }
    }
  }
  if (hostSession && nowMs - lastNetStatusMs >= 500) {
    lastNetStatusMs = nowMs;
    updateNetStatus();
  }
  renderFrame(nowMs, dt);
  window.requestAnimationFrame(frame);
}

// Kick off.
if (typeof document !== "undefined" && "fonts" in document) {
  try {
    void document.fonts.load('20px "Bangers"');
    void document.fonts.load('20px "HoaAnton"');
    void document.fonts.load('20px "HoaSerif"');
    void document.fonts.load('20px "HoaMono"');
    void document.fonts.load('700 20px "HoaMono"');
    void document.fonts.ready.then(() => {
      clearTextMeasureCache();
      clearWorldCaches();
      clearCharacterCaches();
      clearHudCaches();
      glRenderer?.clearCaches();
      fontLoadRev++;
      lastHudKey = "";
      try {
        paintAllBloodDrops(lobbyOverlay);
      } catch {
        // ignore icon repaint failures
      }
    });
  } catch {
    // ignore font loading failures
  }
}
resizeCanvas();
refreshCanvasRect();
syncBloodMode();
updateAudioUi(audio.getState(), audio.isMuted());
net.start();
lastFrameTs = performance.now();
window.requestAnimationFrame(frame);
void fillPoly;
void num;

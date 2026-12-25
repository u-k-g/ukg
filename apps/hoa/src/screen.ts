// THE HOA big screen: Canvas2D renderer, local controls, audio SFX, overlays.

import {
  CHAR_IDS,
  CHARACTERS,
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
  drawScenery,
  drawGround,
  drawBodies,
  type BloodRipple,
} from "./render/world";
import { drawCharacter, drawLauncher } from "./render/characters";
import {
  drawBullet,
  BULLET_COLORS,
  BLOOD_BULLET_COLORS,
  bulletVisualRadius,
} from "./render/bullets";
import { FxSystem } from "./render/fx";
import { drawHud, drawAimAndTraj, drawWorldPrompts, type LocalDrag } from "./render/hud";
import {
  createWeaponCalloutState,
  stepWeaponCallout,
  type WeaponCalloutFrame,
} from "./render/weapon-callout";
import { applyGlitchSlices, paintAllBloodDrops } from "./render/blood";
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

const canvas = document.getElementById("stage") as HTMLCanvasElement;
const ctx = canvas.getContext("2d", { alpha: false })!;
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
  error: string | null;
}
let previewUi: PreviewUiState | null = null;
let previewSeq = 0;

let lobby: LobbyMsg | null = null;
let snap: SnapshotMsg | null = null;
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
const weaponCalloutState = createWeaponCalloutState();
let lastWeaponCallout: WeaponCalloutFrame = {
  visible: false,
  alpha: 0,
  elapsed: 0,
  weaponName: "",
};
let bulletRecords: BulletRec[] = [];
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

interface BulletRec {
  kind: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  fromAngle: number;
  toAngle: number;
  scale: number;
  boosted: boolean;
  start: number;
  interpMs: number;
  trail: Array<{ x: number; y: number }>;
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
    snap: () => snap,
    lobby: () => lobby,
    send: (msg: Record<string, unknown>) => hostSession.sendLocal(msg),
    screenDebug: () => ({
      cam: { ...debugCam },
      mode: debugCamMode,
      scale: debugScale,
      groundY: debugGroundY,
      horizonY: debugHorizonY,
      pip: debugPip,
      weaponCallout: { ...lastWeaponCallout },
    }),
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

// ---------- Snapshot handling ----------

function applySnapshot(msg: SnapshotMsg): void {
  snap = msg;
  lastWeaponCallout = stepWeaponCallout(weaponCalloutState, snap, 0);
  fx.blood = bloodMode;
  const now = performance.now();
  const events = msg.fx ?? [];
  for (const row of events) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const kind = Math.round(num(row[0], 0));
    const wx = num(row[1], 0);
    const wy = num(row[2], 0);
    const radius = num(row[3], 1);
    const extra = num(row[4], 0);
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
  const phaseKey = `${msg.phase}:${msg.round ?? 1}`;
  if (phaseKey !== lastPhaseKey) {
    lastPhaseKey = phaseKey;
    if (msg.phase === "countdown" || msg.phase === "roundEnd") triggerGlitch(0.85);
  }
  // Detect neighbors that just died -> ink splat droplets + puddle decal.
  if (bloodMode) {
    const nextDead = new Set<string>();
    for (const row of msg.chars ?? []) {
      if (!Array.isArray(row) || row.length < 8) continue;
      if (Math.round(num(row[5], 0)) !== 4) continue;
      const ci = clamp(Math.round(num(row[0], 0)), 0, 8);
      const ch = CHARACTERS[ci]!;
      const wx = num(row[1], 0);
      const wy = num(row[2], 0) - ch.height / 2;
      const key = `${ci}:${Math.round(wx * 10)}:${Math.round(wy * 10)}`;
      nextDead.add(key);
      if (!deadCharKeys.has(key)) fx.spawnBloodSplat(wx, wy, 1.7);
    }
    deadCharKeys = nextDead;
  }
  if (Array.isArray(msg.sounds) && msg.sounds.length > 0) {
    audio.playSoundArray(msg.sounds);
  }
  updateBullets(msg.bullets ?? [], now);
}

function updateBullets(rows: ReadonlyArray<readonly unknown[]>, now: number): void {
  const old = bulletRecords;
  const used = new Set<number>();
  const next: BulletRec[] = [];
  const interpMs = fixtureName ? 240 : 60;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const kind = clamp(Math.round(num(row[0], 0)), 0, 14);
    const x = num(row[1], 0);
    const y = num(row[2], 0);
    const angle = num(row[3], 0);
    const scale = Math.max(0.1, num(row[4], 1));
    const boosted = num(row[5], 0) !== 0;
    let bestIdx = -1;
    let bestDist = 42;
    for (let i = 0; i < old.length; i++) {
      if (used.has(i)) continue;
      const o = old[i]!;
      if (o.kind !== kind) continue;
      const d = Math.hypot(o.toX - x, o.toY - y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      used.add(bestIdx);
      const o = old[bestIdx]!;
      next.push({
        kind,
        fromX: o.toX,
        fromY: o.toY,
        toX: x,
        toY: y,
        fromAngle: o.toAngle,
        toAngle: angle,
        scale,
        boosted,
        start: now,
        interpMs,
        trail: [...o.trail, { x, y }].slice(-7),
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
  return Boolean(snap ? snap.paused : lobby?.paused);
}

function gameInProgress(): boolean {
  if (lobby) {
    if (lobby.phase === "lobby" || lobby.phase === "matchEnd") return false;
    if (lobby.phase === "roundEnd") return false;
  }
  if (snap && (snap.phase === "roundEnd" || snap.phase === "matchEnd")) return false;
  return Boolean(snap || (lobby && lobby.phase === "playing"));
}

function updatePauseUi(): void {
  const inGame = gameInProgress();
  const paused = isPausedNow();
  if (pauseBtn) {
    const hidePause = !(!fixtureName && Boolean(snap) && inGame && !paused);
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
    : Boolean(snap && snap.phase !== "roundEnd" && snap.phase !== "matchEnd");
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
    } else if (snap && (snap.phase === "roundEnd" || snap.phase === "matchEnd")) {
      mode = "end";
      endKind = snap.phase === "matchEnd" ? "matchEnd" : "roundEnd";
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
    const key = JSON.stringify([
      lobby.phase,
      lobby.room,
      lobby.mode,
      lobby.mirror,
      lobby.tutorial,
      lobby.masterId,
      lobby.players,
      lobby.weapons,
      lobby.layouts,
      lobby.previewSlot,
      lobby.canStart,
      lobby.publicOrigin,
      lobby.lanOrigin,
      lobby.joinPath,
      lobby.bloodMode,
      lobby.passPlay,
      screenId,
    ]);
    if (key !== lobbyOverlayKey) {
      lobbyOverlayKey = key;
      renderLobbyOverlay(lobby);
    }
  } else if (mode === "lobby") {
    lobbyOverlayKey = "";
  }
  if (mode === "end" && lobby) {
    const snapIsEnd = snap && (snap.phase === "roundEnd" || snap.phase === "matchEnd");
    const scoreA = snapIsEnd ? num(snap?.scoreA, lobby.scoreA) : lobby.scoreA;
    const scoreB = snapIsEnd ? num(snap?.scoreB, lobby.scoreB) : lobby.scoreB;
    const winner = (snap?.banner && snap.banner.title) || deriveWinner(endKind, scoreA, scoreB);
    const roundNo = num(snap?.round, 1);
    const blood = Boolean(lobby.bloodMode);
    const key = JSON.stringify([endKind, scoreA, scoreB, winner, roundNo, blood]);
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
    snap &&
    !snap.paused &&
    !(lobby && lobby.phase === "lobby") &&
    (hostSession ? hostSession.canLocalAim() : false),
  );
}

function canLocalAim(): boolean {
  return Boolean(snap && snap.phase === "aim" && canLocalControl());
}

function canLocalTrigger(): boolean {
  return Boolean(snap?.triggerHint && canLocalControl());
}

function addTapRipple(ev: PointerEvent): void {
  const p = canvasPoint(ev);
  tapRipples.push({ x: p.x, y: p.y, life: 0.32, maxLife: 0.32 });
  if (tapRipples.length > 6) tapRipples.shift();
}

canvas.addEventListener("pointerdown", (ev) => {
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
});

canvas.addEventListener("pointermove", (ev) => {
  if (activePointerId !== ev.pointerId || !localDrag) return;
  ev.preventDefault();
  const p = canvasPoint(ev);
  const aim = computeAim(localDrag.x0, localDrag.y0, p.x, p.y, true);
  localDrag.x1 = p.x;
  localDrag.y1 = p.y;
  localDrag.cancelled = aim.cancelled;
  screenAimThrottle.pointerMove(p.x, p.y, true);
});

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

canvas.addEventListener("pointerup", (ev) => finishLocalAim(ev, false));
canvas.addEventListener("pointercancel", (ev) => finishLocalAim(ev, true));
canvas.addEventListener("lostpointercapture", (ev) => finishLocalAim(ev, true));
canvas.addEventListener("contextmenu", (ev) => ev.preventDefault());

window.addEventListener("keydown", (ev) => {
  if (ev.repeat) return;
  if (ev.code === "Escape" || ev.key === "Escape") {
    if (menuOpen) {
      ev.preventDefault();
      closeMenu();
      return;
    }
    if (!fixtureName && snap && gameInProgress()) {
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
    if (snap && snap.phase === "aim" && snap.canKamikaze && !snap.paused) {
      net.send({ t: "kamikaze" });
    }
  } else if (k === "m") {
    audio.toggleMuted();
  }
});

function onViewportResize(): void {
  invalidateCanvasRect();
  updateAudioUi(audio.getState(), audio.isMuted());
}

window.addEventListener("resize", onViewportResize);
window.addEventListener("orientationchange", onViewportResize);
window.addEventListener("scroll", invalidateCanvasRect, { passive: true });

// ---------- Canvas rendering ----------

function drawGravestone(
  cx: Ctx2D,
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

type Ctx2D = CanvasRenderingContext2D;

const CHAR_VISUAL_SCALE = 1.45;

function drawSceneCharacters(
  cx: CanvasRenderingContext2D,
  t: ViewTransform,
  s: SnapshotMsg,
  nowTime: number,
): void {
  const rows = s.chars ?? [];
  const activeTeam = Number(s.activeTeam ?? 0);
  const aimAngle = s.activeAim?.visible ? Number(s.activeAim.angle) : 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 8) continue;
    const ci = clamp(Math.round(num(row[0], 0)), 0, 8);
    const ch = CHARACTERS[ci]!;
    const wx = num(row[1], 0);
    const wy = num(row[2], 0);
    const angle = num(row[3], 0);
    const facing = num(row[4], 1) >= 0 ? 1 : -1;
    const stateIdx = clamp(Math.round(num(row[5], 0)), 0, 9);
    const team = num(row[6], 0);
    const active = num(row[7], 0) !== 0 || (team === activeTeam && s.activeCharId === ch.id);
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
    // Ground shadow.
    fillEllipse(
      cx,
      px,
      footY + 0.02 * scale,
      Math.max(3, ch.width * 0.56 * CHAR_VISUAL_SCALE * scale),
      Math.max(2, 0.18 * scale),
      bloodMode ? "rgba(0,0,0,0.5)" : "rgba(20,30,25,0.2)",
    );
    const lookAngle = active ? aimAngle : facing > 0 ? 0 : 180;
    drawCharacter(cx, ci, {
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

function drawSceneLaunchers(
  cx: CanvasRenderingContext2D,
  t: ViewTransform,
  s: SnapshotMsg,
  nowTime: number,
): void {
  const aim = s.activeAim;
  if (!aim || !aim.visible) return;
  const angle = num(aim.angle, 0);
  const rad = (angle * Math.PI) / 180;
  const activeTeam = Number(s.activeTeam ?? 0);
  let weaponId = String(s.weaponId ?? "");
  let anchor: { x: number; y: number } | null = null;
  for (const row of s.chars ?? []) {
    if (!Array.isArray(row) || row.length < 8) continue;
    const ci = clamp(Math.round(num(row[0], 0)), 0, 8);
    const team = num(row[6], 0);
    const active = num(row[7], 0) !== 0 || (team === activeTeam && s.activeCharId === CHAR_IDS[ci]);
    if (!active) continue;
    const ch = CHARACTERS[ci]!;
    const facing = num(row[4], 1) >= 0 ? 1 : -1;
    if (!weaponId) weaponId = ch.defaultWeapon;
    const footWorldY = num(row[2], 0) - ch.height / 2;
    const hDraw = ch.height * CHAR_VISUAL_SCALE;
    anchor = {
      x: num(row[1], 0) + Math.cos(rad) * 0.55 + facing * 0.06,
      y: footWorldY + hDraw * 0.62 + Math.sin(rad) * 0.35,
    };
    break;
  }
  if (!anchor) {
    if (!weaponId) weaponId = "flamingo";
    anchor = {
      x: num(aim.x, 0) - Math.cos(rad) * 0.4,
      y: num(aim.y, 0) - Math.sin(rad) * 0.3,
    };
  }
  drawLauncher(cx, weaponId, t.sx(anchor.x), t.sy(anchor.y), angle, t.scale, nowTime, bloodMode);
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

function resizeCanvas(): { cssW: number; cssH: number } {
  const cssW = Math.max(1, window.innerWidth);
  const cssH = Math.max(1, window.innerHeight);
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const pw = Math.round(cssW * dpr);
  const ph = Math.round(cssH * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
    cachedCanvasRect = null;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { cssW, cssH };
}

function renderFrame(nowMs: number, dt: number): void {
  const { cssW, cssH } = resizeCanvas();
  const fit = computeGlobalFit(cssW, cssH);
  const previewActive = Boolean(lobby && lobby.phase === "lobby" && lobby.previewSlot);
  const lobbyOnly = Boolean(lobby && lobby.phase === "lobby" && !previewActive);
  const camMode = previewActive ? "global" : String(snap?.cam?.mode ?? "global");
  const serverCam = snap?.cam;
  const targetX = serverCam ? num(serverCam.x, 0) : 0;
  const targetY = serverCam ? num(serverCam.y, -14) : -14;
  const targetZoom = serverCam ? clampCameraZoom(num(serverCam.zoom, 1)) : 1;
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
  debugPip = Boolean(snap?.cam?.pip);

  // Server-decayed shake in world units, applied around the camera center.
  const shakeAmp = serverCam ? clamp(num(serverCam.shake, 0), 0, 2) : 0;
  const shakeScale = blood && reducedMotion ? 0 : 1;
  const shakeX = Math.sin(time * 68) * shakeAmp * shakeScale * t.scale;
  const shakeY = Math.cos(time * 55) * shakeAmp * shakeScale * t.scale;
  t.ox += shakeX;
  t.oy += shakeY;

  const horizonY = t.sy(GROUND_Y);
  const flipped = Boolean(snap?.sidesFlipped);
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
  drawScenery(ctx, cssW, cssH, horizonY, flipped, time, blood, ripples, {
    zoom: cam.zoom,
    camX: cam.x,
    baseScale: fit.scale,
    refHorizonY: fit.groundScreenY,
    shakeX,
  });
  drawGround(ctx, tWorld, cssW, cssH, time, blood);
  if (previewActive) {
    const pv = previewUi;
    if (pv?.layout) {
      const pb = previewLayoutBounds(pv.layout);
      const pt = makePreviewTransform(cssW, cssH, pb, t.sy(GROUND_Y));
      const rows = layoutToBodyRows(pv.layout);
      drawBodies(ctx, rows, pt, cssW, cssH, time, blood);
      drawPreviewSpawns(ctx, pv.layout, pt, pv.slot, blood);
    }
    drawPreviewBanner(ctx, cssW, cssH, pv, blood);
  } else if (snap && !lobbyOnly) {
    drawBodies(ctx, snap.bodies ?? [], tWorld, cssW, cssH, time, blood, activeGhostTeam(snap));
    drawSceneCharacters(ctx, tWorld, snap, time);
    drawSceneLaunchers(ctx, tWorld, snap, time);
    drawAimAndTraj(ctx, tWorld, snap, time, localDrag, blood, cssW);
    drawSceneBullets(ctx, tWorld, nowMs, time);
    fx.draw(ctx, tWorld);
    drawWorldPrompts(ctx, tWorld, snap, time, blood, cssW, cssH);
    drawHud(ctx, cssW, cssH, snap, time, blood, lastWeaponCallout.alpha, Boolean(localDrag));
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

function frame(nowMs: number): void {
  const rawDt = Math.max(0.001, (nowMs - lastFrameTs) / 1000);
  const dt = Math.min(0.05, rawDt);
  lastFrameTs = nowMs;
  time += dt;
  fx.update(dt);
  if (localDrag !== null && !canLocalAim()) {
    screenAimThrottle.pointerCancel(localDrag.x1, localDrag.y1);
    localDrag = null;
    activePointerId = null;
  }
  lastWeaponCallout = stepWeaponCallout(weaponCalloutState, snap, Math.min(0.5, rawDt));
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
  renderFrame(performance.now(), dt);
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
syncBloodMode();
updateAudioUi(audio.getState(), audio.isMuted());
net.start();
lastFrameTs = performance.now();
window.requestAnimationFrame(frame);
void fillPoly;

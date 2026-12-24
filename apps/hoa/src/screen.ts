// THE HOA big screen: Canvas2D renderer, local controls, audio SFX, overlays.

import {
  CHAR_IDS,
  CHARACTERS,
  TEAM_NAMES,
  layoutName,
  modeLabel,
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
import { BLOOD_COLORS, BLOOD_FONTS, applyForcedBlood, bloodToggle } from "./blood-core";
import {
  clamp,
  fillCircle,
  fillEllipse,
  fillPoly,
  fillRoundRect,
  rgba,
  type ViewTransform,
} from "./render/common";
import {
  activeGhostTeam,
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
import { applyGlitchSlices, paintAllBloodDrops } from "./render/blood";
import { drawQrToCanvas } from "./qr";
import { AimThrottle, angleDelta, computeAim } from "./aim-core";
import {
  FALLBACK_BOUNDS,
  GROUND_Y,
  boundsFromSnapshotBodies,
  clampCameraZoom,
  makePreviewTransform,
  makeSceneTransform,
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

function breakableUrl(url: string): string {
  return url
    .split(/(?<=[/?&=])/)
    .map((part) => esc(part))
    .join("<wbr>");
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
let shake = 0;
let localDrag: LocalDrag | null = null;
let lobbyOverlayKey = "";
let endOverlayKey = "";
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
    takeOver: () => hostSession.takeOver(),
    isReplaced: () => hostSession.isReplaced(),
    session: hostSession,
  };
}

let lastNetStatusMs = 0;

function updateNetStatus(): void {
  if (typeof document === "undefined") return;
  const el = document.getElementById("net-status");
  if (!el) return;
  if (!hostSession) {
    el.textContent = "";
    return;
  }
  const stats = hostSession.getLinkStats();
  const total = stats.p2pCount + stats.wsCount;
  if (total === 0) {
    el.textContent = "";
    return;
  }
  const parts: string[] = [];
  if (stats.p2pCount > 0) {
    parts.push(`${stats.p2pCount} ${stats.p2pCount === 1 ? "phone" : "phones"} on P2P`);
  }
  if (stats.wsCount > 0) parts.push(`${stats.wsCount} on Cloud`);
  el.textContent = parts.join(" · ");
}

function syncBloodMode(): void {
  const next = Boolean(lobby?.bloodMode);
  bloodMode = next;
  fx.blood = next;
  document.body.classList.toggle("blood-mode", next);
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
  const camMsg = msg.cam;
  if (camMsg && Number.isFinite(Number(camMsg.shake))) {
    shake = Math.max(shake, clamp(Number(camMsg.shake), 0, 2));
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
  if (scoreA === scoreB) return kind === "matchEnd" ? "Series tied!" : "Round tied — nobody wins!";
  const team = scoreA > scoreB ? "Green" : "Purple";
  return kind === "matchEnd" ? `${team} wins the series!` : `${team} takes the round!`;
}

function updateOverlays(): void {
  const inGame = lobby
    ? lobby.phase !== "lobby" && lobby.phase !== "matchEnd"
    : Boolean(snap && snap.phase !== "roundEnd" && snap.phase !== "matchEnd");
  document.body.classList.toggle("in-game", inGame);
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
  lobbyOverlay.classList.toggle("hidden", mode !== "lobby");
  endOverlay.classList.toggle("hidden", mode !== "end");
  if (mode === "lobby" && lobby) {
    const key = JSON.stringify([
      lobby.phase,
      lobby.room,
      lobby.mode,
      lobby.stream,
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
    const key = JSON.stringify([endKind, scoreA, scoreB, winner, roundNo]);
    if (key !== endOverlayKey) {
      endOverlayKey = key;
      renderEndOverlay(endKind, scoreA, scoreB, winner, roundNo);
    }
  } else if (mode !== "end") {
    endOverlayKey = "";
  }
}

function renderLobbyOverlay(l: LobbyMsg): void {
  const teamCard = (team: 0 | 1): string => {
    const humans = l.players.filter((p) => !p.ai && p.team === team);
    const pills = humans
      .map(
        (p) => `
          <span class="member-pill">
            <span class="member-dot" style="background:${esc(p.color)}"></span>
            ${esc(p.name)}
            ${p.id === l.masterId ? '<span class="member-host">HOST</span>' : ""}
          </span>`,
      )
      .join("");
    const countLabel = `${humans.length} ${humans.length === 1 ? "neighbor" : "neighbors"}`;
    return `
      <div class="team-card ${team === 0 ? "green" : "purple"}">
        <div class="team-head">
          <span class="team-head-name">${TEAM_NAMES[team]!.toUpperCase()}</span>
          <span class="team-head-count">${countLabel}</span>
        </div>
        <div class="team-body">
          <div class="member-list">${pills || '<span class="empty-note">Open — scan a QR and pick this side!</span>'}</div>
          <div class="ai-note">${humans.length < 4 ? "AI neighbors fill empty spots at start." : "Full house!"}</div>
        </div>
      </div>
    `;
  };
  const publicUrl = joinUrl(l.publicOrigin || "https://hoa.ukg.one", l.joinPath || "/play");
  const previewChip = l.previewSlot
    ? `<span class="sum-chip yellow">PREVIEW · ${esc(
        l.previewSlot === "teamA"
          ? "Green House"
          : l.previewSlot === "teamB"
            ? "Purple House"
            : "Middle",
      )}</span>`
    : "";
  const blood = Boolean(l.bloodMode);
  const bloodDrop = blood
    ? `<canvas class="blood-drop-logo" width="84" height="84" data-blood-drop data-drop-color="#dc1f3a" aria-hidden="true"></canvas>`
    : "";
  const bloodStampChip = blood ? `<span class="blood-stamp-chip">[BLOOD MODE]</span>` : "";
  const bloodToggleHtml = `<button class="sum-chip blood-toggle ${blood ? "on" : ""}" id="blood-toggle" type="button" aria-pressed="${blood}">${
    blood
      ? `<canvas class="toggle-drop" width="20" height="20" data-blood-drop data-drop-color="#0a0a0a" aria-hidden="true"></canvas>`
      : ""
  }[BLOOD MODE · ${blood ? "ON" : "OFF"}]</button>`;
  lobbyOverlay.innerHTML = `
    <div class="lobby-panel">
      <div class="lobby-head">
        <div class="lobby-title-wrap">
          ${bloodDrop}
          <h1 class="logo">THE HOA</h1>
          ${bloodStampChip}
          <p class="tagline">Homeowners Association Block Battle</p>
        </div>
        <div class="room-chip">ROOM <b>${esc(l.room || "HOME")}</b></div>
      </div>
      <div class="lobby-grid">
        <div class="lobby-left">
          <div class="teams-row">${teamCard(0)}${teamCard(1)}</div>
          <div class="summary-bar">
            ${bloodToggleHtml}
            <span class="sum-chip yellow">MODE · ${esc(modeLabel(l.mode))}</span>
            <span class="sum-chip">STREAM · ${l.stream ? "ON" : "OFF"}</span>
            <span class="sum-chip">MIRROR · ${l.mirror ? "ON" : "OFF"}</span>
            <span class="sum-chip">TUTORIAL · ${l.tutorial ? "ON" : "OFF"}</span>
            <span class="sum-chip">LAUNCHERS · ${l.weapons.length}/9</span>
            <span class="sum-chip green">GREEN HOUSE · ${esc(layoutName(l.layouts.teamA))}</span>
            <span class="sum-chip">MIDDLE · ${esc(layoutName(l.layouts.central))}</span>
            <span class="sum-chip purple">PURPLE HOUSE · ${esc(layoutName(l.layouts.teamB))}</span>
            ${previewChip}
          </div>
          <div class="play-here-hint">
            <span class="play-here-tag">PLAY HERE</span>
            Pull back on the big screen to aim and release to launch · SPACE taps special shots · K fires your Lawn Chair · M mutes
          </div>
        </div>
        <div class="qr-panel">
          <div class="qr-heading">
            <h2>Join From Your Phone</h2>
            <span>Same room · no app</span>
          </div>
          <div class="qr-cards">
            <div class="qr-card">
              <div class="qr-title">Scan to join</div>
              <canvas id="qr-public" aria-label="QR code for the join link"></canvas>
              <div class="qr-url">${breakableUrl(publicUrl)}</div>
            </div>
            <div class="qr-card invite-card" id="invite-card">
              <div class="qr-title">Join with code</div>
              <div class="invite-code" id="invite-code">${esc(l.room || "HOME")}</div>
              <button class="invite-copy" id="copy-invite" type="button">Copy invite link</button>
              <div class="invite-sub">WiFi P2P or cloud · works anywhere</div>
              <div class="invite-feedback" id="copy-feedback" aria-live="polite"></div>
            </div>
          </div>
        </div>
      </div>
      <div class="lobby-actions">
        <button class="btn primary" id="btn-start" type="button" ${l.phase === "lobby" ? "" : "disabled"}>Start Match</button>
        <button class="btn purple" id="btn-solo" type="button">Solo vs AI</button>
        <button class="btn" id="btn-play-here" type="button">Play here (join Green)</button>
        <span class="net-status" id="net-status"></span>
        <div class="lobby-note">
          ${
            l.canStart
              ? (() => {
                  const green = l.players.filter((p) => !p.ai && p.team === 0).length;
                  const purple = l.players.filter((p) => !p.ai && p.team === 1).length;
                  return green > 0 && purple > 0
                    ? "Both sides look ready. Grab a phone or start right here!"
                    : "Waiting for the other side — AI fills empty spots at start.";
                })()
              : "Waiting for players — scan a QR to join the block."
          }
        </div>
      </div>
    </div>
  `;
  const pubCanvas = document.getElementById("qr-public") as HTMLCanvasElement | null;
  try {
    if (pubCanvas) drawQrToCanvas(pubCanvas, publicUrl, 152);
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

let inviteCopyTimer = 0;

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea fallback
  }
  try {
    if (typeof document === "undefined") return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try {
      ok = typeof document.execCommand === "function" && document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function copyInviteLink(): Promise<void> {
  if (!lobby) return;
  const url = joinUrl(lobby.publicOrigin || "https://hoa.ukg.one", lobby.joinPath || "/play");
  const ok = await copyTextToClipboard(url);
  const btn = document.getElementById("copy-invite") as HTMLButtonElement | null;
  const fb = document.getElementById("copy-feedback");
  if (btn) btn.textContent = ok ? "Copied!" : "Copy invite link";
  if (fb) {
    fb.textContent = ok ? "Invite link copied" : url;
    fb.classList.toggle("show", true);
    fb.classList.toggle("error", !ok);
    fb.title = ok ? "" : "Copy this link manually";
  }
  window.clearTimeout(inviteCopyTimer);
  inviteCopyTimer = window.setTimeout(() => {
    const b2 = document.getElementById("copy-invite") as HTMLButtonElement | null;
    const f2 = document.getElementById("copy-feedback");
    if (b2) b2.textContent = "Copy invite link";
    if (f2) {
      f2.textContent = "";
      f2.classList.remove("show", "error");
      f2.title = "";
    }
  }, 2600);
}

function renderEndOverlay(
  kind: "roundEnd" | "matchEnd",
  scoreA: number,
  scoreB: number,
  winner: string,
  roundNo: number,
): void {
  const seriesOver = kind === "matchEnd";
  endOverlay.innerHTML = `
    <div class="end-panel">
      <div class="end-kicker">${seriesOver ? "Series Complete" : `Round ${roundNo} Complete`}</div>
      <h2 class="end-title">${esc(winner)}</h2>
      <div class="end-score">
        <span class="g">${scoreA}</span>
        <span class="dash">-</span>
        <span class="p">${scoreB}</span>
      </div>
      <div class="end-actions">
        <button class="btn primary" data-end-action="next" type="button">${seriesOver ? "Play Again" : "Next Round"}</button>
        <button class="btn" data-end-action="quit" type="button">${seriesOver ? "Lobby" : "Back to Lobby"}</button>
      </div>
    </div>
  `;
}

lobbyOverlay.addEventListener("click", (ev) => {
  const target = (ev.target as HTMLElement | null)?.closest("button");
  if (!target || !lobby) return;
  if (target.id === "copy-invite") {
    void copyInviteLink();
    return;
  }
  if (target.id === "btn-start") {
    if (!lobby || lobby.phase !== "lobby") return;
    net.send({ t: "start_game" });
  } else if (target.id === "btn-solo") {
    net.send({ t: "start_solo" });
  } else if (target.id === "btn-play-here") {
    net.send({ t: "local_join", team: 0 });
  } else if (target.id === "blood-toggle") {
    const res = bloodToggle(lobby.bloodMode);
    if (fixtureName) {
      // Offline fixtures have no server broadcast; apply the skin locally.
      lobby = { ...lobby, bloodMode: res.next };
      syncBloodMode();
      updateOverlays();
    }
    net.send(res.msg);
  }
});

endOverlay.addEventListener("click", (ev) => {
  const target = (ev.target as HTMLElement | null)?.closest("button[data-end-action]");
  if (!target) return;
  const action = target.getAttribute("data-end-action");
  if (action === "next") net.send({ t: "next_round" });
  else if (action === "quit") net.send({ t: "quit_match" });
});

document.getElementById("take-back-btn")?.addEventListener("click", () => {
  hostSession?.takeOver();
});

// ---------- Audio UI ----------

function updateAudioUi(state: AudioState, muted: boolean): void {
  muteBtn.textContent = muted ? "SOUND OFF (M)" : "SOUND ON (M)";
  const showBadge = state === "locked" || state === "suspended";
  soundBadge.classList.toggle("hidden", !showBadge);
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

const screenAimThrottle = new AimThrottle((u) => {
  net.send({
    t: "aim",
    distance: u.distance,
    degree: u.degree,
    cancelled: u.cancelled,
    touch: u.touch,
    fromScreen: true,
  });
});

let activePointerId: number | null = null;

function canvasPoint(ev: PointerEvent): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
}

function canLocalAim(): boolean {
  return Boolean(
    snap &&
    snap.phase === "aim" &&
    !snap.paused &&
    !(lobby && lobby.phase === "lobby") &&
    (hostSession ? hostSession.canLocalAim() : true),
  );
}

canvas.addEventListener("pointerdown", (ev) => {
  if (ev.pointerType === "mouse" && ev.button !== 0) return;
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
  localDrag = { ...localDrag, x1: p.x, y1: p.y, cancelled: aim.cancelled };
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
canvas.addEventListener("contextmenu", (ev) => ev.preventDefault());

window.addEventListener("keydown", (ev) => {
  if (ev.repeat) return;
  if (ev.code === "Space") {
    if (snap?.triggerHint && !(lobby && lobby.phase === "lobby")) {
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

window.addEventListener("resize", () => {
  // Canvas is resized each frame; nothing else needed.
});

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
  const base = blood
    ? BLOOD_COLORS.redBright
    : slot === "teamA"
      ? "#3fae3a"
      : slot === "teamB"
        ? "#8e3cc9"
        : "#d9a520";
  ctx.save();
  for (const sp of spawns) {
    const x = Number(sp.x) || 0;
    const y = Number(sp.y) || 0;
    const sx = t.sx(x);
    const sy = t.sy(GROUND_Y + y);
    const r = Math.max(3, 0.42 * t.scale);
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = rgba(base, blood ? 0.32 : 0.24);
    ctx.fill();
    ctx.lineWidth = Math.max(1.2, 0.1 * t.scale);
    ctx.strokeStyle = rgba(base, blood ? 0.9 : 0.8);
    ctx.stroke();
    fillCircle(ctx, sx, sy, Math.max(1.4, r * 0.34), rgba(base, 0.95));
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
  const title = `${slotLabel} Preview: ${layoutTitle}`;
  const baseSub = pv?.error
    ? `Preview unavailable: ${pv.error}`
    : "Browse layouts on the controller · Press Back on phone to return";
  const sub = pv?.random && !pv.error ? `${baseSub} · Random at match start` : baseSub;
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
  const gap = Math.max(3, 5 * k);
  const panelW = Math.min(cssW * 0.86, Math.max(titleW, subW) + padX * 2);
  const panelH = titleSize + subSize + gap + padY * 2;
  const x = (cssW - panelW) / 2;
  const y = clamp(cssH * 0.022, 8, 24);
  const border = blood
    ? BLOOD_COLORS.red
    : slot === "teamA"
      ? "#3fae3a"
      : slot === "teamB"
        ? "#8e3cc9"
        : "#d9a520";
  const panel = blood ? "rgba(5,5,5,0.92)" : "rgba(18,26,22,0.88)";
  fillRoundRect(ctx, x, y, panelW, panelH, 14 * k, border);
  fillRoundRect(ctx, x + 2, y + 2, panelW - 4, panelH - 4, 12 * k, panel);
  ctx.fillStyle = blood ? BLOOD_COLORS.redBright : "#fff7e8";
  ctx.font = titleFont;
  ctx.fillText(title, cssW / 2, y + padY + titleSize * 0.5, panelW - padX * 2);
  ctx.fillStyle = blood ? BLOOD_COLORS.offwhite : "#dbe8dd";
  ctx.font = subFont;
  ctx.fillText(sub, cssW / 2, y + padY + titleSize + gap + subSize * 0.5, panelW - padX * 2);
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
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { cssW, cssH };
}

function renderFrame(nowMs: number, dt: number): void {
  const { cssW, cssH } = resizeCanvas();
  // Camera smoothing.
  const targetX = snap?.cam ? num(snap.cam.x, 0) : 0;
  const targetY = snap?.cam ? num(snap.cam.y, -14) : -14;
  const targetZoom = snap?.cam ? clampCameraZoom(num(snap.cam.zoom, 1)) : 1;
  if (!camInit) {
    cam = { x: targetX, y: targetY, zoom: targetZoom };
    camInit = true;
  } else {
    const k = 1 - Math.exp(-dt * 4.2);
    cam.x += (targetX - cam.x) * k;
    cam.y += (targetY - cam.y) * k;
    cam.zoom += (targetZoom - cam.zoom) * k;
  }
  shake = Math.max(0, shake - dt * 3.0);
  const blood = bloodMode;
  const shakeScale = blood && reducedMotion ? 0 : 1;
  const shakeX = Math.sin(time * 68) * shake * 11 * shakeScale;
  const shakeY = Math.cos(time * 55) * shake * 8 * shakeScale;
  const previewActive = Boolean(lobby && lobby.phase === "lobby" && lobby.previewSlot);
  const bounds = previewActive ? FALLBACK_BOUNDS : boundsFromSnapshotBodies(snap?.bodies);
  const t = makeSceneTransform(
    cssW,
    cssH,
    {
      x: cam.x,
      y: cam.y,
      zoom: cam.zoom,
      mode: previewActive ? "global" : String(snap?.cam?.mode ?? "global"),
    },
    bounds,
  );
  t.ox += shakeX;
  t.oy += shakeY;
  const horizonY = clamp(t.sy(-41.8), cssH * 0.34, cssH * 1.05);
  const flipped = Boolean(snap?.sidesFlipped);
  let ripples: BloodRipple[] | undefined;
  if (blood && bloodRipples.length > 0) {
    ripples = bloodRipples.map((r) => {
      const k = 1 - Math.max(0, r.life) / r.maxLife;
      const radius = r.r0 + (1 - (1 - k) * (1 - k)) * 190;
      return {
        x: t.sx(r.wx) / cssW,
        y: clamp(t.sy(r.wy) / cssH, 0.08, 0.9),
        radius,
        alpha: Math.max(0, 1 - k) * 0.55,
      };
    });
  }
  drawScenery(ctx, cssW, cssH, horizonY, flipped, time, blood, ripples);
  drawGround(ctx, t, cssW, cssH, time, blood);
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
  } else if (snap) {
    drawBodies(ctx, snap.bodies ?? [], t, cssW, cssH, time, blood, activeGhostTeam(snap));
    drawSceneCharacters(ctx, t, snap, time);
    drawSceneLaunchers(ctx, t, snap, time);
    drawAimAndTraj(ctx, t, snap, time, localDrag, blood, cssW);
    drawSceneBullets(ctx, t, nowMs, time);
    fx.draw(ctx, t);
    drawWorldPrompts(ctx, t, snap, time, blood);
    drawHud(ctx, cssW, cssH, snap, time, blood);
  } else {
    fx.draw(ctx, t);
  }
  // Brief horizontal slice glitch on big explosions / round transitions.
  if (blood && glitchTimer > 0 && !reducedMotion) {
    const strength = clamp(glitchTimer / 0.2, 0, 1);
    applyGlitchSlices(ctx, canvas, strength, glitchSeed + Math.floor(time * 30));
  }
}

function frame(nowMs: number): void {
  const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameTs) / 1000));
  lastFrameTs = nowMs;
  time += dt;
  fx.update(dt);
  if (glitchTimer > 0) glitchTimer = Math.max(0, glitchTimer - dt);
  if (bloodRipples.length > 0) {
    for (let i = bloodRipples.length - 1; i >= 0; i--) {
      bloodRipples[i]!.life -= dt;
      if (bloodRipples[i]!.life <= 0) bloodRipples.splice(i, 1);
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
void TEAM_NAMES;
void fillPoly;

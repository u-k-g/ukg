// THE HOA phone controller UI (plain TypeScript, no framework).

import {
  CHARACTERS,
  TEAM_COLORS,
  TEAM_NAMES,
  WEAPONS,
  WEAPON_IDS,
  layoutName,
  weaponDesc,
  type LayoutSlot,
  type PreviewDir,
  type ServerMsg,
} from "./protocol";
import {
  applyServerMessage,
  configMsg,
  createControllerState,
  createKamikazeState,
  cycleLayoutId,
  displayedView,
  hostBannerText,
  joinTeamMsg,
  linkBadgeText,
  openSubpage,
  playerCounts,
  previewDirMsg,
  renameMsg,
  resetKamikaze,
  tapKamikaze,
  toggleWeaponSelection,
  triggerCue,
  type ControllerState,
  type HostStatus,
  type KamikazeState,
  type PageId,
} from "./controller-core";
import { computeAim, angleChanged, CANCEL_DISTANCE } from "./aim-core";
import {
  Net,
  getBloodParam,
  getFixtureParam,
  getRoomParam,
  getTeamParam,
  type NetLinkStatus,
} from "./net";
import { fixtureControllerMessages } from "./fixtures";
import { drawHeadPortrait } from "./render/characters";
import {
  BLOOD_COLORS,
  applyForcedBlood,
  bloodRemapTeamText,
  bloodTeamColor,
  bloodToggle,
} from "./blood-core";
import { paintAllBloodDrops } from "./render/blood";

const WEAPON_CHAR: Record<string, string> = {};
for (const c of CHARACTERS) WEAPON_CHAR[c.defaultWeapon] = c.id;

const WEAPON_CHAR_INDEX: number[] = WEAPON_IDS.map((id) => {
  const cid = WEAPON_CHAR[id] ?? "";
  const idx = CHARACTERS.findIndex((c) => c.id === cid);
  return idx >= 0 ? idx : 0;
});

const CHAR_NAME: Record<string, string> = {};
for (const c of CHARACTERS) CHAR_NAME[c.id] = c.name;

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

function loadSavedName(): string {
  try {
    return localStorage.getItem("hoa.name") || "Neighbor";
  } catch {
    return "Neighbor";
  }
}

function saveName(name: string): void {
  try {
    localStorage.setItem("hoa.name", name);
  } catch {
    // ignore storage failures
  }
}

const fixture = getFixtureParam();
const forcedBlood = getBloodParam();
let state: ControllerState = createControllerState(getRoomParam());
state.nickname = loadSavedName();
let slot: LayoutSlot = "teamA";
let kamikaze: KamikazeState = createKamikazeState();
let lastTurnKey = "";
let lastRenderKey = "";
let cleanupView: (() => void) | null = null;
let activeAimDragging = false;
let toastTimer = 0;
let hostStatus: HostStatus = "online";
let linkStatus: NetLinkStatus = { transport: "cloud", rttMs: null };
// Deep link ?team=0|1 auto-joins once the server welcomes this controller.
let pendingTeam: 0 | 1 | null = getTeamParam();
let autoJoinSent = false;

function teamDisplayName(team: number): string {
  return team === 0 || team === 1 ? TEAM_NAMES[team]! : "Spectator";
}

function teamDisplayColor(team: number, blood: boolean): string {
  if (team !== 0 && team !== 1) return "#52606d";
  return blood ? bloodTeamColor(team) : TEAM_COLORS[team]!;
}

function shownText(text: string): string {
  // Core strings are already White/Red; remap keeps legacy fixtures clean too.
  return bloodRemapTeamText(text);
}

function slotLabel(slot: LayoutSlot): string {
  if (slot === "teamA") return `${teamDisplayName(0)} House`;
  if (slot === "teamB") return `${teamDisplayName(1)} House`;
  return "Middle";
}

const net = new Net({
  role: "controller",
  room: state.room,
  name: state.nickname,
  fixture: fixture ? applyForcedBlood(fixtureControllerMessages(fixture), forcedBlood) : null,
  onMessage: handleServerMessage,
  onStatus: handleStatus,
  onHostStatus: handleHostStatus,
  onLinkStatus: handleLinkStatus,
});

if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__hoaController = {
    hostPresence: () => net.getHostPresence(),
    linkStatus: () => net.getLinkStatus(),
    peerLink: () => net.getPeerLink(),
    state: () => state,
    net,
  };
}

function handleHostStatus(next: HostStatus): void {
  if (hostStatus === next) return;
  hostStatus = next;
  const el = document.getElementById("host-banner");
  if (!el) return;
  const text = hostBannerText(hostStatus);
  el.textContent = text;
  el.classList.toggle("hidden", text === "");
}

function handleLinkStatus(next: NetLinkStatus): void {
  if (linkStatus.transport === next.transport && linkStatus.rttMs === next.rttMs) return;
  linkStatus = next;
  updateLive();
}

function showToast(message: string, ms = 2000): void {
  const el = document.getElementById("toast-root");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), ms);
}

function handleStatus(status: string): void {
  const connected = status === "open" || status === "fixture";
  let label = "Connecting…";
  if (status === "open") label = "Connected";
  else if (status === "fixture") label = "Demo";
  else if (status === "reconnecting") label = "Reconnecting…";
  else if (status === "closed") label = "Offline";
  if (state.connected === connected && state.connectionLabel === label) return;
  state = { ...state, connected, connectionLabel: label };
  render();
}

function handleServerMessage(msg: ServerMsg): void {
  if (msg.t === "pong") {
    const rtt = Math.max(0, Math.round(performance.now() - msg.ts));
    state = { ...state, rttMs: rtt };
    updateLive();
    return;
  }
  state = applyServerMessage(state, msg);
  if (msg.t === "welcome") {
    if (pendingTeam !== null && !autoJoinSent) {
      autoJoinSent = true;
      const team = pendingTeam;
      state = { ...state, team };
      net.send(joinTeamMsg(team));
    }
  }
  if (msg.t === "lobby" && pendingTeam !== null) {
    const me = state.id ? msg.players.find((p) => p.id === state.id) : undefined;
    if (me && me.team === pendingTeam) {
      pendingTeam = null;
    } else {
      // Keep the optimistic selection until the server lobby reflects it.
      state = { ...state, team: pendingTeam };
    }
  }
  if (msg.t === "hud") {
    updateLive();
    return;
  }
  if (msg.t === "view") {
    const turnKey = `${state.serverView}|${state.weaponId}|${state.canKamikaze ? 1 : 0}`;
    if (turnKey !== lastTurnKey) {
      lastTurnKey = turnKey;
      kamikaze = resetKamikaze();
    }
  }
  if (msg.t === "lobby") {
    // Keep local slot valid; nothing else.
  }
  render();
}

const PLAYING_VIEWS = new Set([
  "yourturn",
  "trigger",
  "waiting",
  "mateturn",
  "enemyturn",
  "spectator",
]);

function isPlayingView(view: string): boolean {
  return PLAYING_VIEWS.has(view);
}

function currentTeam(): number {
  return state.team === 0 || state.team === 1 ? state.team : -1;
}

function showScorebar(view: string): boolean {
  const lobby = state.lobby;
  return (
    isPlayingView(view) ||
    (lobby?.phase === "playing" &&
      !["lobby", "settings", "weapons", "structures", "roundended", "gameended"].includes(view))
  );
}

function topbarHtml(view: string): string {
  const lobby = state.lobby;
  const blood = Boolean(state.lobby?.bloodMode);
  const showScore = showScorebar(view);
  const canPause =
    state.isMaster && !state.paused && (isPlayingView(view) || lobby?.phase === "playing");
  const rtt = `<span class="rtt-tag${fixture ? "" : " link-badge"}" id="rtt-tag"></span>`;
  return `
    <header class="topbar">
      <div class="top-left">
        <span class="logo-mini">${
          blood
            ? `<canvas class="logo-drop" width="30" height="30" data-blood-drop data-drop-color="#dc1f3a" aria-hidden="true"></canvas>`
            : ""
        }THE HOA</span>
        <span class="room-badge">ROOM ${esc(state.room)}</span>
      </div>
      <div class="top-center">
        ${
          showScore
            ? `<div class="score-mini"><span class="g">${state.scoreA}</span><span class="dash">-</span><span class="p">${state.scoreB}</span></div>
               <div class="timer-mini" data-timer></div>`
            : ""
        }
      </div>
      <div class="top-right">
        ${!state.connected ? `<span class="status-pill">${esc(state.connectionLabel)}</span>` : ""}
        ${rtt}
        ${canPause ? `<button class="pause-btn" id="pause-btn" type="button" aria-label="Pause match">II</button>` : ""}
      </div>
    </header>
  `;
}

function lobbyHtml(): string {
  const lobby = state.lobby;
  if (!lobby) {
    return `
      <main class="view wait-view">
        <div class="wait-card">
          <h1>JOIN</h1>
          <p>${esc(state.room)}</p>
        </div>
      </main>
    `;
  }
  const counts = playerCounts(lobby);
  const team = currentTeam();
  const hasUnassigned = lobby.players.some((p) => !p.ai && p.team !== 0 && p.team !== 1);
  const startHint = hasUnassigned
    ? "Pick teams"
    : counts.white === 0 || counts.red === 0
      ? "Need White + Red"
      : "";
  const mode = lobby.mode === "bo3" ? "BO3" : lobby.mode === "infinite" ? "INF" : "BO5";
  const chips = `
    <div class="chips">
      <span class="chip yellow">${esc(lobby.room || state.room)}</span>
      <span class="chip">${mode}</span>
      <span class="chip ${lobby.mirror ? "on" : ""}">Mirror ${lobby.mirror ? "On" : "Off"}</span>
      <span class="chip ${lobby.tutorial ? "on" : ""}">Tutorial ${lobby.tutorial ? "On" : "Off"}</span>
      <span class="chip ${lobby.bloodMode ? "blood on" : "blood"}">Blood ${lobby.bloodMode ? "On" : "Off"}</span>
      <span class="chip">${lobby.weapons.length}/9</span>
      <span class="chip team-white">${esc(teamDisplayName(0))} ${esc(layoutName(lobby.layouts.teamA))}</span>
      <span class="chip team-red">${esc(teamDisplayName(1))} ${esc(layoutName(lobby.layouts.teamB))}</span>
      <span class="chip">Mid ${esc(layoutName(lobby.layouts.central))}</span>
    </div>
  `;
  const right = state.isMaster
    ? `
      <section class="card">
        ${chips}
        <div class="master-panel">
          <div class="nav-row">
            <button class="btn" data-nav="settings" type="button">Settings</button>
            <button class="btn" data-nav="weapons" type="button">Weapons</button>
            <button class="btn" data-nav="structures" type="button">Layouts</button>
          </div>
          <div class="action-row">
            <button class="btn primary" id="start-match" type="button" ${lobby.canStart ? "" : "disabled"}>Start</button>
          </div>
          ${lobby.canStart ? "" : `<div class="start-hint" id="start-hint">${esc(startHint)}</div>`}
        </div>
      </section>
    `
    : `
      <section class="card">
        <div class="waiting-box">Waiting<span>${team === 0 || team === 1 ? esc(teamDisplayName(team)) : ""}</span></div>
      </section>
    `;
  return `
    <main class="view lobby-view">
      <div class="lobby-cols">
        <section class="card">
          <div class="team-buttons">
            <button class="team-btn white ${team === 0 ? "selected" : ""}" data-team="0" type="button">
              <span class="team-name">${esc(teamDisplayName(0).toUpperCase())}</span>
              <span class="team-count">${counts.white}</span>
              ${team === 0 ? '<span class="team-check">✓</span>' : ""}
            </button>
            <button class="team-btn red ${team === 1 ? "selected" : ""}" data-team="1" type="button">
              <span class="team-name">${esc(teamDisplayName(1).toUpperCase())}</span>
              <span class="team-count">${counts.red}</span>
              ${team === 1 ? '<span class="team-check">✓</span>' : ""}
            </button>
          </div>
          <div class="nick-row">
            <input id="nick-input" type="text" maxlength="16" placeholder="Name" value="${esc(state.nickname)}" autocomplete="off" autocapitalize="words" spellcheck="false" />
            <button class="btn" id="nick-save" type="button">OK</button>
          </div>
        </section>
        ${right}
      </div>
    </main>
  `;
}
function settingsHtml(): string {
  const lobby = state.lobby;
  if (!lobby) return lobbyHtml();
  const disabled = state.isMaster ? "" : "disabled";
  const modeBtn = (m: "bo3" | "bo5" | "infinite", label: string): string =>
    `<button class="seg-btn ${lobby.mode === m ? "on" : ""}" data-mode="${m}" type="button" ${disabled}>${label}</button>`;
  const toggle = (key: "mirror" | "tutorial", label: string, on: boolean): string => `
    <button class="toggle-row ${on ? "on" : ""}" data-toggle="${key}" type="button" ${disabled} aria-pressed="${on}">
      <span class="toggle-text"><span class="t-label">${label}</span></span>
      <span class="toggle-pill">${on ? "ON" : "OFF"}</span>
    </button>
  `;
  return `
    <main class="view subpage settings-view">
      <header class="sub-head">
        <button class="back-btn" data-nav="lobby" type="button">Back</button>
        <h1>Settings</h1>
      </header>
      <div class="settings-body">
        <section class="panel">
          <div class="panel-label">Mode</div>
          <div class="seg">
            ${modeBtn("bo3", "BO3")}
            ${modeBtn("bo5", "BO5")}
            ${modeBtn("infinite", "INF")}
          </div>
          <div class="sub-nav">
            <button class="btn" data-nav="weapons" type="button">Weapons</button>
            <button class="btn" data-nav="structures" type="button">Layouts</button>
          </div>
        </section>
        <section class="toggles">
          ${toggle("mirror", "Mirror", lobby.mirror)}
          ${toggle("tutorial", "Tutorial", lobby.tutorial)}
          <button class="toggle-row blood-toggle-row ${lobby.bloodMode ? "on" : ""}" data-toggle="bloodMode" type="button" ${disabled} aria-pressed="${Boolean(lobby.bloodMode)}">
            <span class="toggle-text"><span class="t-label">Blood</span></span>
            <span class="toggle-pill">${lobby.bloodMode ? "ON" : "OFF"}</span>
          </button>
        </section>
      </div>
    </main>
  `;
}
function weaponsHtml(): string {
  const lobby = state.lobby;
  if (!lobby) return lobbyHtml();
  const disabled = state.isMaster ? "" : "disabled";
  const selected = new Set(lobby.weapons);
  const tiles = WEAPON_IDS.map((id, i) => {
    const w = WEAPONS[id]!;
    const hint = weaponDesc(id);
    const charIdx = WEAPON_CHAR_INDEX[i] ?? 0;
    const isSel = selected.has(id);
    return `
      <button class="weapon-tile ${isSel ? "selected" : ""}" data-weapon="${id}" type="button" ${disabled} aria-pressed="${isSel}">
        <span class="tick">✓</span>
        <canvas class="w-icon" data-char="${charIdx}" width="44" height="44"></canvas>
        <span class="w-name">${esc(w.name)}</span>
        ${hint ? `<span class="w-desc">${esc(hint)}</span>` : ""}
      </button>
    `;
  }).join("");
  return `
    <main class="view subpage weapons-view">
      <header class="sub-head">
        <button class="back-btn" data-nav="lobby" type="button">Back</button>
        <h1>Weapons</h1>
        <span class="sub-note">${lobby.weapons.length}/9</span>
      </header>
      <div class="weapon-grid">${tiles}</div>
    </main>
  `;
}

function structuresHtml(): string {
  const lobby = state.lobby;
  if (!lobby) return lobbyHtml();
  const disabled = state.isMaster ? "" : "disabled";
  const tabs = (["teamA", "central", "teamB"] as LayoutSlot[])
    .map(
      (s) =>
        `<button class="slot-tab ${slot === s ? "on" : ""}" data-slot="${s}" type="button">${slotLabel(s)}</button>`,
    )
    .join("");
  const currentId = lobby.layouts[slot];
  return `
    <main class="view subpage structures-view">
      <header class="sub-head">
        <button class="back-btn" data-nav="lobby" type="button">Back</button>
        <h1>Layouts</h1>
      </header>
      <div class="slot-tabs">${tabs}</div>
      <div class="stage">
        <button class="arrow-btn" data-dir="left" type="button" aria-label="Previous layout" ${disabled}>
          <span class="arrow-glyph">◀</span><span class="arrow-label">Prev</span>
        </button>
        <div class="layout-box">
          <small>${slotLabel(slot)}</small>
          <strong>${esc(layoutName(currentId))}</strong>
        </div>
        <button class="arrow-btn" data-dir="right" type="button" aria-label="Next layout" ${disabled}>
          <span class="arrow-glyph">▶</span><span class="arrow-label">Next</span>
        </button>
      </div>
    </main>
  `;
}

function waitHtml(mark: string, title: string, sub: string, extra = ""): string {
  return `
    <main class="view wait-view">
      <div class="wait-card">
        <div class="wait-mark">${mark}</div>
        <h1>${esc(title)}</h1>
        <p>${esc(sub)}</p>
        ${extra}
      </div>
    </main>
  `;
}

function kamikazeLabel(): string {
  if (kamikaze.fired) return "…";
  if (kamikaze.armedAt !== null) return "CONFIRM";
  return "KAMIKAZE";
}

function yourturnHtml(): string {
  const team = currentTeam();
  const teamName = teamDisplayName(team);
  const weaponLabel = state.weaponName || WEAPONS[state.weaponId]?.name || "Launcher";
  const desc = state.weaponDesc || WEAPONS[state.weaponId]?.desc || "";
  const kBtn = state.canKamikaze
    ? `<button class="kamikaze-btn ${kamikaze.armedAt !== null ? "armed" : ""}" id="kamikaze-btn" type="button" ${kamikaze.fired ? "disabled" : ""}>${kamikazeLabel()}</button>`
    : "";
  return `
    <main class="view play-view yourturn-view">
      <div class="aim-pad" id="aim-pad">
        <canvas id="aim-canvas"></canvas>
        <div class="pad-copy">
          <div class="pad-kicker">${esc(state.nickname)} · ${teamName}</div>
          <div class="pad-weapon">${esc(weaponLabel)}</div>
          ${desc ? `<div class="pad-desc">${esc(desc)}</div>` : ""}
          <div class="pad-hint">Pull back</div>
        </div>
        ${kBtn}
      </div>
    </main>
  `;
}

function triggerHtml(): string {
  return `
    <main class="view play-view trigger-view">
      <button class="trigger-pad" id="trigger-pad" type="button">
        <span class="trigger-kicker">${esc(state.weaponName || "")}</span>
        <span class="trigger-big">TAP!</span>
        <span class="trigger-sub">${esc(triggerCue(state.weaponId))}</span>
      </button>
    </main>
  `;
}
function endHtml(seriesOver: boolean): string {
  const winner = shownText(state.winnerText) || "Draw!";
  const masterActions = seriesOver
    ? `<button class="btn primary" id="next-round" type="button">Again</button>
       <button class="btn" id="quit-match" type="button">Lobby</button>`
    : `<button class="btn primary" id="next-round" type="button">Next</button>
       <button class="btn" id="quit-match" type="button">Lobby</button>`;
  return `
    <main class="view end-view">
      <div class="end-card">
        <h1>${esc(winner.toUpperCase())}</h1>
        <div class="big-score">
          <span class="g">${state.scoreA}</span>
          <span class="dash">-</span>
          <span class="p">${state.scoreB}</span>
        </div>
        ${
          state.isMaster
            ? `<div class="end-actions">${masterActions}</div>`
            : `<div class="waiting-host">Waiting</div>`
        }
      </div>
    </main>
  `;
}

function pauseOverlayHtml(): string {
  return `
    <div class="pause-overlay" role="dialog" aria-modal="true" aria-label="Paused">
      <div class="pause-card">
        <h1>PAUSED</h1>
        ${
          state.isMaster
            ? `<div class="pause-actions">
                 <button class="btn primary" id="resume-btn" type="button">Resume</button>
                 <button class="btn" id="pause-quit" type="button">Quit</button>
               </div>`
            : `<div class="waiting-host">Waiting</div>`
        }
      </div>
    </div>
  `;
}
function viewHtml(view: string): string {
  switch (view) {
    case "settings":
      return settingsHtml();
    case "weapons":
      return weaponsHtml();
    case "structures":
      return structuresHtml();
    case "yourturn":
      return yourturnHtml();
    case "trigger":
      return triggerHtml();
    case "waiting":
      return waitHtml("…", "Waiting", "");
    case "mateturn":
      return waitHtml("…", "Teammate's turn", "");
    case "enemyturn":
      return waitHtml("…", "Their turn", "");
    case "spectator":
      return waitHtml("…", "Spectating", "");
    case "roundended":
      return endHtml(false);
    case "gameended":
      return endHtml(true);
    case "lobby":
    case "menu":
    default:
      return lobbyHtml();
  }
}

function makeRenderKey(view: string): string {
  const l = state.lobby;
  const lobbyKey = l
    ? `${l.phase}|${l.room}|${l.mode}|${l.mirror ? 1 : 0}|${l.tutorial ? 1 : 0}|${l.masterId}|${l.previewSlot ?? ""}|${l.canStart ? 1 : 0}|${l.scoreA}|${l.scoreB}|${l.paused ? 1 : 0}|${l.passPlay ? 1 : 0}|${l.bloodMode ? 1 : 0}|${l.layouts.teamA},${l.layouts.teamB},${l.layouts.central}|${l.weapons.join(",")}|${l.players.map((p) => `${p.id}:${p.name}:${p.team}:${p.ai ? 1 : 0}`).join(",")}`
    : "";
  return [
    view,
    slot,
    state.connected ? 1 : 0,
    state.connectionLabel,
    state.id,
    state.room,
    state.isMaster ? 1 : 0,
    state.nickname,
    state.team,
    state.serverView,
    state.localOverride,
    state.weaponId,
    state.weaponName,
    state.weaponDesc,
    state.canKamikaze ? 1 : 0,
    state.scoreA,
    state.scoreB,
    state.paused ? 1 : 0,
    state.winnerText,
    state.tutorialTitle,
    state.tutorialText,
    lobbyKey,
    state.bloodMode ? 1 : 0,
  ].join("\x1f");
}

let cachedTimerEls: HTMLElement[] = [];
let cachedRttEl: HTMLElement | null = null;
let prevTimerText = "";
let prevTimerLow: boolean | null = null;
let prevRttText = "";
let prevRttTransport = "";
let prevBloodModeBody: boolean | null = null;
let prevScoreBarBody: boolean | null = null;

function refreshLiveElements(): void {
  cachedTimerEls = Array.from(document.querySelectorAll<HTMLElement>("[data-timer]"));
  cachedRttEl = document.getElementById("rtt-tag");
  prevTimerText = "";
  prevTimerLow = null;
  prevRttText = "";
  prevRttTransport = "";
}

function updateLive(): void {
  const timer = Math.max(0, Math.ceil(state.timer - 0.001));
  const timerText = `${timer}s`;
  const isLow = timer <= 5;
  if (timerText !== prevTimerText || isLow !== prevTimerLow) {
    prevTimerText = timerText;
    prevTimerLow = isLow;
    for (let i = 0; i < cachedTimerEls.length; i++) {
      const el = cachedTimerEls[i]!;
      el.textContent = timerText;
      el.classList.toggle("low", isLow);
    }
  }
  const rtt = cachedRttEl;
  if (rtt) {
    if (fixture) {
      const text = state.rttMs !== null ? `${state.rttMs} ms` : "";
      if (text !== prevRttText) {
        prevRttText = text;
        rtt.textContent = text;
      }
    } else {
      const text = linkBadgeText(linkStatus.transport, linkStatus.rttMs);
      if (text !== prevRttText) {
        prevRttText = text;
        rtt.textContent = text;
      }
      if (linkStatus.transport !== prevRttTransport) {
        prevRttTransport = linkStatus.transport;
        rtt.classList.toggle("p2p", linkStatus.transport === "p2p");
        rtt.classList.toggle("cloud", linkStatus.transport === "cloud");
      }
    }
  }
}

function hostBannerHtml(): string {
  const text = hostBannerText(hostStatus);
  return `<div id="host-banner" class="host-banner${text ? "" : " hidden"}" role="status">${esc(text)}</div>`;
}

function render(): void {
  const app = document.getElementById("app");
  if (!app) return;
  const nextBlood = Boolean(state.lobby?.bloodMode);
  if (prevBloodModeBody !== nextBlood) {
    prevBloodModeBody = nextBlood;
    document.body.classList.toggle("blood-mode", nextBlood);
  }
  const view = String(displayedView(state));
  const nextScoreBar = showScorebar(view);
  if (prevScoreBarBody !== nextScoreBar) {
    prevScoreBarBody = nextScoreBar;
    document.body.classList.toggle("score-bar", nextScoreBar);
  }
  const key = makeRenderKey(view);
  if (key === lastRenderKey) {
    updateLive();
    return;
  }
  lastRenderKey = key;
  if (cleanupView) {
    cleanupView();
    cleanupView = null;
  }
  app.className = `team-${state.team === 1 ? 1 : 0}${currentTeam() < 0 ? " no-team" : ""}`;
  app.innerHTML =
    topbarHtml(view) + hostBannerHtml() + viewHtml(view) + (state.paused ? pauseOverlayHtml() : "");
  refreshLiveElements();
  bindTopbar();
  bindCommon();
  switch (view) {
    case "lobby":
    case "menu":
      bindLobby();
      break;
    case "settings":
      bindSettings();
      break;
    case "weapons":
      bindWeapons();
      break;
    case "structures":
      bindStructures();
      break;
    case "yourturn":
      bindYourturn();
      break;
    case "trigger":
      bindTrigger();
      break;
    case "roundended":
    case "gameended":
      bindEnd();
      break;
    default:
      break;
  }
  bindPauseOverlay();
  updateLive();
  paintAllBloodDrops(app);
}

function onEl<T extends HTMLElement>(
  id: string,
  event: string,
  handler: (ev: Event, el: T) => void,
): void {
  const el = document.getElementById(id) as T | null;
  if (!el) return;
  el.addEventListener(event, (ev) => handler(ev, el));
}

function eachEl<T extends HTMLElement>(selector: string, handler: (el: T) => void): void {
  for (const el of Array.from(document.querySelectorAll<T>(selector))) handler(el);
}

function bindTopbar(): void {
  onEl<HTMLButtonElement>("pause-btn", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "pause", paused: true });
    showToast("Paused", 700);
  });
}

function sendCurrentSlotPreview(targetSlot: LayoutSlot): void {
  if (!state.isMaster || !state.lobby) return;
  const currentId = state.lobby.layouts[targetSlot];
  net.send(previewDirMsg(targetSlot, "right"));
  if (currentId) {
    net.send({ t: "set_layouts", [targetSlot]: currentId });
  }
}

function bindCommon(): void {
  eachEl<HTMLButtonElement>("[data-nav]", (el) => {
    el.addEventListener("click", () => {
      const page = (el.dataset.nav ?? "lobby") as PageId;
      const res = openSubpage(state, page);
      state = res.state;
      net.send(res.msg);
      if (page === "structures") sendCurrentSlotPreview(slot);
      render();
    });
  });
}

function sendName(name: string): void {
  const clean = name.trim().slice(0, 16) || "Neighbor";
  if (clean !== state.nickname) {
    state = { ...state, nickname: clean };
    saveName(clean);
    net.setName(clean);
    net.send(renameMsg(clean));
    render();
  }
}

function bindLobby(): void {
  eachEl<HTMLButtonElement>(".team-btn", (el) => {
    el.addEventListener("click", () => {
      const team = Number(el.dataset.team) === 1 ? 1 : 0;
      state = { ...state, team };
      net.send(joinTeamMsg(team));
      pendingTeam = null;
      autoJoinSent = true;
      showToast(teamDisplayName(team), 700);
      render();
    });
  });
  const input = document.getElementById("nick-input") as HTMLInputElement | null;
  if (input) {
    input.addEventListener("change", () => sendName(input.value));
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        input.blur();
        sendName(input.value);
      }
    });
  }
  onEl<HTMLButtonElement>("nick-save", "click", () => {
    if (input) sendName(input.value);
  });
  const lobby = state.lobby;
  onEl<HTMLButtonElement>("start-match", "click", () => {
    if (!lobby || !state.isMaster) return;
    if (!lobby.canStart) {
      const unassigned = lobby.players.some((p) => !p.ai && p.team !== 0 && p.team !== 1);
      const counts = playerCounts(lobby);
      showToast(
        unassigned
          ? "Pick teams"
          : counts.white === 0 || counts.red === 0
            ? "Need White + Red"
            : "Need White + Red",
        800,
      );
      return;
    }
    net.send({ t: "start_game" });
    showToast("Start", 700);
  });
}

function bindSettings(): void {
  eachEl<HTMLButtonElement>("[data-mode]", (el) => {
    el.addEventListener("click", () => {
      if (!state.isMaster || !state.lobby) return;
      const mode = el.dataset.mode as "bo3" | "bo5" | "infinite";
      state = { ...state, lobby: { ...state.lobby, mode } };
      net.send(configMsg({ mode }));
      render();
    });
  });
  eachEl<HTMLButtonElement>("[data-toggle]", (el) => {
    el.addEventListener("click", () => {
      if (!state.isMaster || !state.lobby) return;
      const key = el.dataset.toggle as "mirror" | "tutorial" | "bloodMode";
      if (key === "bloodMode") {
        const res = bloodToggle(state.lobby.bloodMode);
        if (fixture) {
          // Offline fixtures have no server broadcast; apply the skin locally.
          state = {
            ...state,
            lobby: { ...state.lobby, bloodMode: res.next },
            bloodMode: res.next,
          };
        }
        net.send(res.msg);
        render();
        return;
      }
      const next = !state.lobby[key];
      state = { ...state, lobby: { ...state.lobby, [key]: next } };
      net.send(configMsg({ [key]: next }));
      render();
    });
  });
}

function bindWeapons(): void {
  eachEl<HTMLButtonElement>("[data-weapon]", (el) => {
    const idx = Number(el.dataset.charIndex);
    void idx;
    el.addEventListener("click", () => {
      if (!state.isMaster) {
        showToast("Host only", 700);
        return;
      }
      const lobby = state.lobby;
      if (!lobby) return;
      const id = el.dataset.weapon ?? "";
      const res = toggleWeaponSelection(lobby.weapons, id);
      if (res.rejected) {
        showToast("Keep 1", 700);
        return;
      }
      state = { ...state, lobby: { ...lobby, weapons: res.ids } };
      net.send({ t: "set_weapons", ids: res.ids });
      render();
    });
  });
  drawWeaponIcons();
}

function drawWeaponIcons(): void {
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  eachEl<HTMLCanvasElement>("canvas.w-icon", (canvas) => {
    const size = canvas.clientWidth || 54;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    const idx = Number(canvas.dataset.char ?? 0);
    const blood = Boolean(state.lobby?.bloodMode);
    const team = currentTeam();
    const teamColor =
      team === 0 || team === 1
        ? teamDisplayColor(team, blood)
        : blood
          ? BLOOD_COLORS.offwhite
          : "#232a33";
    const bg = blood
      ? team === 1
        ? "#2a1014"
        : "#151315"
      : team === 1
        ? "#fde3e6"
        : team === 0
          ? "#fffaf0"
          : "#f6efe2";
    drawHeadPortrait(ctx, idx, size / 2, size / 2, size * 0.47, {
      bg,
      ring: blood ? (team === 1 ? "#ff4057" : "#f4f0ea") : "#232a33",
      ringWidth: Math.max(2, size * 0.045),
      time: 0.5,
      blood,
    });
    void teamColor;
  });
}

function bindStructures(): void {
  eachEl<HTMLButtonElement>(".slot-tab", (el) => {
    el.addEventListener("click", () => {
      const s = el.dataset.slot as LayoutSlot;
      if (s === "teamA" || s === "teamB" || s === "central") {
        slot = s;
        sendCurrentSlotPreview(slot);
        render();
      }
    });
  });
  eachEl<HTMLButtonElement>("[data-dir]", (el) => {
    el.addEventListener("click", () => {
      if (!state.isMaster) {
        showToast("Host only", 700);
        return;
      }
      const lobby = state.lobby;
      if (!lobby) return;
      const dir = el.dataset.dir as PreviewDir;
      const current = lobby.layouts[slot];
      const next = cycleLayoutId(slot, current, dir);
      state = {
        ...state,
        lobby: { ...lobby, layouts: { ...lobby.layouts, [slot]: next } },
      };
      net.send(previewDirMsg(slot, dir));
      render();
    });
  });
}

function updateKamikazeBtn(): void {
  const btn = document.getElementById("kamikaze-btn") as HTMLButtonElement | null;
  if (!btn) return;
  btn.textContent = kamikazeLabel();
  btn.classList.toggle("armed", kamikaze.armedAt !== null && !kamikaze.fired);
  btn.disabled = kamikaze.fired;
}

function bindYourturn(): void {
  const kBtn = document.getElementById("kamikaze-btn") as HTMLButtonElement | null;
  if (kBtn) {
    kBtn.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    kBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!state.canKamikaze) return;
      const res = tapKamikaze(kamikaze, performance.now());
      kamikaze = res.state;
      if (res.fire) {
        net.send({ t: "kamikaze" });
        showToast("Launch", 700);
      } else {
        showToast(res.hint, 700);
      }
      updateKamikazeBtn();
    });
  }
  setupAimPad();
}

function setupAimPad(): void {
  const pad = document.getElementById("aim-pad");
  const canvas = document.getElementById("aim-canvas") as HTMLCanvasElement | null;
  if (!pad || !canvas) return;
  // Request desynchronized 2D context for minimal compositor delay on mobile Chromium.
  const ctx = canvas.getContext("2d", { desynchronized: true }) ?? canvas.getContext("2d");
  if (!ctx) return;
  let activePointerId: number | null = null;
  let drag: {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    dist: number;
    cancelled: boolean;
  } | null = null;
  let raf = 0;
  let disposed = false;

  // Per-frame coalesced aim sender: sends immediately on the first move of a
  // frame when no send has gone out yet this frame, and coalesces subsequent
  // raw/coalesced pointer samples into at most one packet per animation frame.
  let hasSentDrag = false;
  let sentThisFrame = false;
  let lastSentDeg = 0;
  let lastSentDist = 0;
  let pendingAim: { distance: number; degree: number; cancelled: boolean } | null = null;
  const MIN_DIST_DELTA = 2;
  const MIN_ANGLE_DELTA = 0.2;

  const emitAim = (distance: number, degree: number, cancelled: boolean, touch: boolean): void => {
    net.send({ t: "aim", distance, degree, cancelled, touch });
    lastSentDeg = degree;
    lastSentDist = distance;
    if (touch) hasSentDrag = true;
  };

  const queueDragSample = (x: number, y: number): void => {
    if (!drag) return;
    const dx = x - drag.x0;
    const dy = y - drag.y0;
    const dist = Math.hypot(dx, dy);
    drag.x1 = x;
    drag.y1 = y;
    drag.dist = dist;
    drag.cancelled = dist < CANCEL_DISTANCE;
    const u = computeAim(drag.x0, drag.y0, x, y, true);
    const eligible = hasSentDrag
      ? Math.abs(u.distance - lastSentDist) > MIN_DIST_DELTA ||
        angleChanged(lastSentDeg, u.degree, MIN_ANGLE_DELTA)
      : u.distance > MIN_DIST_DELTA;
    if (!eligible) return;
    if (!sentThisFrame) {
      sentThisFrame = true;
      pendingAim = null;
      emitAim(u.distance, u.degree, u.cancelled, true);
    } else {
      pendingAim = { distance: u.distance, degree: u.degree, cancelled: u.cancelled };
    }
  };

  let cachedRect: DOMRect | null = null;
  const invalidateRect = (): void => {
    cachedRect = null;
  };
  const getRect = (): DOMRect => cachedRect ?? (cachedRect = pad.getBoundingClientRect());
  const pointXY = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = getRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };
  const point = (ev: PointerEvent): { x: number; y: number } => pointXY(ev.clientX, ev.clientY);

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(invalidateRect);
    resizeObserver.observe(pad);
  }
  window.addEventListener("resize", invalidateRect);
  window.addEventListener("orientationchange", invalidateRect);
  window.addEventListener("scroll", invalidateRect, { passive: true });

  const onDown = (ev: PointerEvent): void => {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    if (activePointerId !== null) return;
    const target = ev.target as HTMLElement | null;
    if (target && target.closest("#kamikaze-btn")) return;
    ev.preventDefault();
    const p = point(ev);
    activePointerId = ev.pointerId;
    activeAimDragging = true;
    hasSentDrag = false;
    sentThisFrame = false;
    pendingAim = null;
    drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, dist: 0, cancelled: true };
    pad.classList.add("dragging");
    try {
      pad.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
  };

  const applyMoveEvent = (ev: PointerEvent): void => {
    if (!drag || ev.pointerId !== activePointerId) return;
    ev.preventDefault();
    const coalesced =
      typeof ev.getCoalescedEvents === "function" ? ev.getCoalescedEvents() : undefined;
    if (coalesced && coalesced.length > 0) {
      // Update drag visuals & latest sample from every coalesced raw event.
      for (let i = 0; i < coalesced.length; i++) {
        const ce = coalesced[i]!;
        const p = point(ce);
        queueDragSample(p.x, p.y);
      }
      return;
    }
    const p = point(ev);
    queueDragSample(p.x, p.y);
  };

  const onUp = (ev: PointerEvent): void => {
    if (!drag || ev.pointerId !== activePointerId) return;
    ev.preventDefault();
    const p = point(ev);
    const u = computeAim(drag.x0, drag.y0, p.x, p.y, false);
    pendingAim = null;
    hasSentDrag = false;
    drag = null;
    activePointerId = null;
    activeAimDragging = false;
    pad.classList.remove("dragging");
    // Immediate unqueued release-to-fire bypasses the per-frame aim coalescer.
    emitAim(u.distance, u.degree, u.cancelled, false);
    try {
      pad.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
  };

  const onCancel = (ev: PointerEvent): void => {
    if (!drag || ev.pointerId !== activePointerId) return;
    const p = point(ev);
    const u = computeAim(drag.x0, drag.y0, p.x, p.y, false);
    pendingAim = null;
    hasSentDrag = false;
    drag = null;
    activePointerId = null;
    activeAimDragging = false;
    pad.classList.remove("dragging");
    emitAim(u.distance, u.degree, true, false);
  };

  const useRawUpdate =
    typeof window !== "undefined" &&
    ("onpointerrawupdate" in pad || "onpointerrawupdate" in window);
  const moveEventName = useRawUpdate ? "pointerrawupdate" : "pointermove";
  pad.addEventListener("pointerdown", onDown as EventListener);
  pad.addEventListener(moveEventName, applyMoveEvent as EventListener);
  pad.addEventListener("pointerup", onUp as EventListener);
  pad.addEventListener("pointercancel", onCancel as EventListener);
  pad.addEventListener("lostpointercapture", onCancel as EventListener);

  const draw = (time: number): void => {
    const rect = getRect();
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w <= 0 || h <= 0) return;
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const blood = Boolean(state.lobby?.bloodMode);
    const myTeam = currentTeam();
    const teamAccent = blood ? BLOOD_COLORS.redBright : myTeam === 1 ? "#d21f33" : "#232a33";
    if (drag) {
      const { x0, y0, x1, y1, cancelled } = drag;
      const col = cancelled ? (blood ? BLOOD_COLORS.offwhite : "#e2453c") : teamAccent;
      // Cancel threshold ring around the touch origin.
      ctx.beginPath();
      ctx.arc(x0, y0, CANCEL_DISTANCE, 0, Math.PI * 2);
      ctx.strokeStyle = blood ? "rgba(227,225,221,0.32)" : "rgba(35,42,51,0.28)";
      ctx.lineWidth = 3;
      ctx.stroke();
      // Dashed pull band from anchor knob to finger.
      ctx.save();
      ctx.lineCap = "round";
      ctx.setLineDash([12, 11]);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = blood ? "#1a070a" : "#232a33";
      ctx.lineWidth = 11;
      ctx.stroke();
      ctx.strokeStyle = col;
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.restore();
      // Anchor knob at the touch origin.
      if (blood) {
        ctx.beginPath();
        ctx.arc(x0, y0, 13, 0, Math.PI * 2);
        ctx.fillStyle = "#0a0a0a";
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x0, y0, 5, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(x0, y0, 13, 0, Math.PI * 2);
        ctx.fillStyle = "#fffaf0";
        ctx.fill();
        ctx.strokeStyle = "#232a33";
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.strokeStyle = col;
        ctx.lineWidth = 3.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x0, y0, 5, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      }
      // Smaller finger ring at the pull position.
      if (blood) {
        ctx.beginPath();
        ctx.arc(x1, y1, 9, 0, Math.PI * 2);
        ctx.fillStyle = "#0a0a0a";
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x1, y1, 3, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(x1, y1, 9, 0, Math.PI * 2);
        ctx.fillStyle = "#fffaf0";
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x1, y1, 3, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      }
      if (cancelled) {
        ctx.strokeStyle = blood ? BLOOD_COLORS.offwhite : "#e2453c";
        ctx.lineWidth = 4;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x1 - 8, y1 - 8);
        ctx.lineTo(x1 + 8, y1 + 8);
        ctx.moveTo(x1 + 8, y1 - 8);
        ctx.lineTo(x1 - 8, y1 + 8);
        ctx.stroke();
      }
    } else {
      // Idle invitation: pulsing ring in upper-middle of pad for plenty of pull-back room.
      const cx = w / 2;
      const cy = h * 0.45;
      const pulse = (Math.sin(time * 0.004) + 1) / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 48 + pulse * 12, 0, Math.PI * 2);
      ctx.strokeStyle = blood
        ? `rgba(255,64,87,${0.46 - pulse * 0.16})`
        : myTeam === 1
          ? `rgba(210,31,51,${0.46 - pulse * 0.16})`
          : `rgba(35,42,51,${0.34 - pulse * 0.1})`;
      ctx.lineWidth = 4;
      ctx.setLineDash([8, 8]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(cx, cy, 18, 0, Math.PI * 2);
      ctx.fillStyle = blood
        ? `rgba(255,64,87,${0.62 + pulse * 0.33})`
        : myTeam === 1
          ? `rgba(210,31,51,${0.68 + pulse * 0.28})`
          : `rgba(35,42,51,${0.6 + pulse * 0.3})`;
      ctx.fill();
      ctx.strokeStyle = blood ? "rgba(227,225,221,0.55)" : "rgba(255,250,240,0.9)";
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  };

  const loop = (time: number): void => {
    if (disposed) return;
    if (pendingAim && drag) {
      const p = pendingAim;
      pendingAim = null;
      sentThisFrame = true;
      emitAim(p.distance, p.degree, p.cancelled, true);
    } else {
      sentThisFrame = false;
    }
    draw(time);
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  cleanupView = () => {
    disposed = true;
    activeAimDragging = false;
    cancelAnimationFrame(raf);
    pendingAim = null;
    resizeObserver?.disconnect();
    window.removeEventListener("resize", invalidateRect);
    window.removeEventListener("orientationchange", invalidateRect);
    window.removeEventListener("scroll", invalidateRect);
    pad.removeEventListener("pointerdown", onDown as EventListener);
    pad.removeEventListener(moveEventName, applyMoveEvent as EventListener);
    pad.removeEventListener("pointerup", onUp as EventListener);
    pad.removeEventListener("pointercancel", onCancel as EventListener);
    pad.removeEventListener("lostpointercapture", onCancel as EventListener);
  };
}

function bindTrigger(): void {
  const pad = document.getElementById("trigger-pad");
  if (!pad) return;
  let cachedRect: DOMRect | null = null;
  const invalidateRect = (): void => {
    cachedRect = null;
  };
  window.addEventListener("resize", invalidateRect);
  window.addEventListener("orientationchange", invalidateRect);
  pad.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    ev.preventDefault();
    net.send({ t: "trigger" });
    const rect = cachedRect ?? (cachedRect = pad.getBoundingClientRect());
    const rip = document.createElement("span");
    rip.className = "trigger-ripple";
    rip.style.left = `${ev.clientX - rect.left}px`;
    rip.style.top = `${ev.clientY - rect.top}px`;
    pad.appendChild(rip);
    window.setTimeout(() => rip.remove(), 380);
  });
  cleanupView = () => {
    window.removeEventListener("resize", invalidateRect);
    window.removeEventListener("orientationchange", invalidateRect);
  };
}

function bindEnd(): void {
  onEl<HTMLButtonElement>("next-round", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "next_round" });
    showToast("Next", 700);
  });
  onEl<HTMLButtonElement>("quit-match", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "quit_match" });
    showToast("Lobby", 700);
  });
}

function bindPauseOverlay(): void {
  onEl<HTMLButtonElement>("resume-btn", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "pause", paused: false });
    showToast("Resumed", 700);
  });
  onEl<HTMLButtonElement>("pause-quit", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "quit_match" });
    showToast("Lobby", 700);
  });
}

// Net.startLinkTicker() already drives WS and P2P heartbeats and publishes RTT
// via onLinkStatus; no separate ping interval is needed here.
void fixture;
void ({} as PreviewDir);

// Redraw canvas icons and head portraits once webfonts are ready.
if (typeof document !== "undefined" && "fonts" in document) {
  try {
    void document.fonts.load('20px "HoaAnton"');
    void document.fonts.load('20px "HoaSerif"');
    void document.fonts.load('20px "HoaMono"');
    void document.fonts.ready.then(() => {
      if (activeAimDragging) return;
      lastRenderKey = "";
      render();
    });
  } catch {
    // ignore font loading failures
  }
}

net.start();
render();

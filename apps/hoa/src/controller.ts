// THE HOA phone controller UI (plain TypeScript, no framework).

import {
  CHARACTERS,
  TEAM_COLORS,
  TEAM_NAMES,
  WEAPONS,
  WEAPON_IDS,
  layoutName,
  modeLabel,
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
  type ControllerState,
  type HostStatus,
  type KamikazeState,
  type PageId,
} from "./controller-core";
import { AimThrottle, aimDegree, CANCEL_DISTANCE } from "./aim-core";
import { Net, getBloodParam, getFixtureParam, getRoomParam, type NetLinkStatus } from "./net";
import { fixtureControllerMessages } from "./fixtures";
import { drawHeadPortrait } from "./render/characters";
import { BLOOD_COLORS, applyForcedBlood, bloodToggle } from "./blood-core";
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
let toastTimer = 0;
let hostStatus: HostStatus = "online";
let linkStatus: NetLinkStatus = { transport: "cloud", rttMs: null };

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

const PLAYING_VIEWS = new Set(["yourturn", "trigger", "mateturn", "enemyturn"]);

function isPlayingView(view: string): boolean {
  return PLAYING_VIEWS.has(view);
}

function currentTeam(): number {
  return state.team === 0 || state.team === 1 ? state.team : -1;
}

function topbarHtml(view: string): string {
  const lobby = state.lobby;
  const blood = Boolean(state.lobby?.bloodMode);
  const showScore =
    isPlayingView(view) ||
    (lobby?.phase === "playing" &&
      !["lobby", "settings", "weapons", "structures", "roundended", "gameended"].includes(view));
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

function tutorialStripHtml(): string {
  if (!state.tutorialTitle) return "";
  return `<div class="tutorial-strip">${esc(state.tutorialTitle)}<span>${esc(state.tutorialText)}</span></div>`;
}

function lobbyHtml(): string {
  const lobby = state.lobby;
  if (!lobby) {
    return `
      <main class="view wait-view">
        <div class="wait-card">
          <div class="wait-mark">…</div>
          <h1>Joining room ${esc(state.room)}…</h1>
          <p>${state.connected ? "Waiting for the host." : "Connecting to the big screen."}</p>
        </div>
      </main>
    `;
  }
  const counts = playerCounts(lobby);
  const team = currentTeam();
  const greenNames = lobby.players.filter((p) => !p.ai && p.team === 0).map((p) => p.name);
  const purpleNames = lobby.players.filter((p) => !p.ai && p.team === 1).map((p) => p.name);
  const roster = (names: string[]): string =>
    names.length > 0 ? names.map((n) => esc(n)).join(", ") : "Open — join this side!";
  const chips = `
    <div class="chips">
      <span class="chip yellow">ROOM ${esc(lobby.room || state.room)}</span>
      <span class="chip">MODE ${esc(modeLabel(lobby.mode))}</span>
      <span class="chip ${lobby.stream ? "green" : ""}">Stream ${lobby.stream ? "On" : "Off"}</span>
      <span class="chip ${lobby.mirror ? "green" : ""}">Mirror ${lobby.mirror ? "On" : "Off"}</span>
      <span class="chip ${lobby.tutorial ? "green" : ""}">Tutorial ${lobby.tutorial ? "On" : "Off"}</span>
      <span class="chip">Launchers ${lobby.weapons.length}/9</span>
      <span class="chip green">Green: ${esc(layoutName(lobby.layouts.teamA))}</span>
      <span class="chip">Middle: ${esc(layoutName(lobby.layouts.central))}</span>
      <span class="chip purple">Purple: ${esc(layoutName(lobby.layouts.teamB))}</span>
      <span class="chip ${lobby.bloodMode ? "blood on" : "blood"}">Blood Mode ${lobby.bloodMode ? "On" : "Off"}</span>
    </div>
  `;
  const right = state.isMaster
    ? `
      <section class="card">
        <h2 class="card-title">Host Panel</h2>
        ${chips}
        <div class="master-panel">
          <div class="nav-row">
            <button class="btn" data-nav="settings" type="button">Settings</button>
            <button class="btn" data-nav="weapons" type="button">Launchers</button>
            <button class="btn" data-nav="structures" type="button">Layouts</button>
          </div>
          <div class="action-row">
            <button class="btn primary" id="start-match" type="button" ${lobby.canStart ? "" : "disabled"}>Start Match</button>
            <button class="btn purple" id="start-solo" type="button">Solo vs AI</button>
          </div>
        </div>
      </section>
    `
    : `
      <section class="card">
        <h2 class="card-title">Room Settings</h2>
        ${chips}
        <div class="waiting-box">
          Waiting for host…
          <span>${team === 0 ? "You're on Green." : team === 1 ? "You're on Purple." : "Pick a side to join a team."}</span>
        </div>
      </section>
    `;
  return `
    <main class="view lobby-view">
      <div class="lobby-cols">
        <section class="card">
          <h2 class="card-title">Pick Your Side</h2>
          <div class="team-buttons">
            <button class="team-btn green ${team === 0 ? "selected" : ""}" data-team="0" type="button">
              <span class="team-name">GREEN</span>
              <span class="team-count">${counts.green} ${counts.green === 1 ? "neighbor" : "neighbors"}</span>
              ${team === 0 ? '<span class="team-check">✓</span>' : ""}
            </button>
            <button class="team-btn purple ${team === 1 ? "selected" : ""}" data-team="1" type="button">
              <span class="team-name">PURPLE</span>
              <span class="team-count">${counts.purple} ${counts.purple === 1 ? "neighbor" : "neighbors"}</span>
              ${team === 1 ? '<span class="team-check">✓</span>' : ""}
            </button>
          </div>
          <div class="roster-line">Green: ${roster(greenNames)}</div>
          <div class="roster-line">Purple: ${roster(purpleNames)}</div>
          <label class="field-label" for="nick-input">Nickname</label>
          <div class="nick-row">
            <input id="nick-input" type="text" maxlength="16" value="${esc(state.nickname)}" autocomplete="off" autocapitalize="words" spellcheck="false" />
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
  const toggle = (
    key: "stream" | "mirror" | "tutorial",
    label: string,
    sub: string,
    on: boolean,
  ): string => `
    <button class="toggle-row ${on ? "on" : ""}" data-toggle="${key}" type="button" ${disabled} aria-pressed="${on}">
      <span class="toggle-text">
        <span class="t-label">${label}</span>
        <span class="t-sub">${sub}</span>
      </span>
      <span class="toggle-pill">${on ? "ON" : "OFF"}</span>
    </button>
  `;
  return `
    <main class="view subpage settings-view">
      <header class="sub-head">
        <button class="back-btn" data-nav="lobby" type="button">◀ Back</button>
        <h1>Settings</h1>
        <span class="sub-note">${state.isMaster ? "Host controls" : "Only the host can change settings"}</span>
      </header>
      ${tutorialStripHtml()}
      <div class="settings-body">
        <section class="panel">
          <div class="panel-label">Series Length</div>
          <div class="seg">
            ${modeBtn("bo3", "BO3")}
            ${modeBtn("bo5", "BO5")}
            ${modeBtn("infinite", "Infinite")}
          </div>
          <div class="sub-nav">
            <button class="btn" data-nav="weapons" type="button">Launchers ▶</button>
            <button class="btn" data-nav="structures" type="button">Layouts ▶</button>
          </div>
        </section>
        <section class="toggles">
          ${toggle("stream", "Stream mode", "Low-latency: hides Skyrocket & Squirrel", lobby.stream)}
          ${toggle("mirror", "Mirror houses", "Both teams use the same house layout", lobby.mirror)}
          ${toggle("tutorial", "Tutorial mode", "Four guided rounds unlock all 9 launchers", lobby.tutorial)}
          <button class="toggle-row blood-toggle-row ${lobby.bloodMode ? "on" : ""}" data-toggle="bloodMode" type="button" ${disabled} aria-pressed="${Boolean(lobby.bloodMode)}">
            <span class="toggle-text">
              <span class="t-label">${
                lobby.bloodMode
                  ? `<canvas class="row-drop" width="22" height="22" data-blood-drop data-drop-color="#ff4057" aria-hidden="true"></canvas>`
                  : ""
              }Blood Mode</span>
              <span class="t-sub">Crimson ink skin for screen &amp; phones</span>
            </span>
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
    const charIdx = WEAPON_CHAR_INDEX[i] ?? 0;
    const charId = WEAPON_CHAR[id] ?? "";
    const isSel = selected.has(id);
    return `
      <button class="weapon-tile ${isSel ? "selected" : ""}" data-weapon="${id}" type="button" ${disabled} aria-pressed="${isSel}">
        <span class="tick">✓</span>
        <canvas class="w-icon" data-char="${charIdx}" width="44" height="44"></canvas>
        <span class="w-name">${esc(w.name)}</span>
        <span class="w-char">${esc(CHAR_NAME[charId] ?? "")}</span>
      </button>
    `;
  }).join("");
  return `
    <main class="view subpage weapons-view">
      <header class="sub-head">
        <button class="back-btn" data-nav="lobby" type="button">◀ Back</button>
        <h1>Launchers</h1>
        <span class="sub-note">${state.isMaster ? `${lobby.weapons.length}/9 picked · pick at least one` : "Only the host picks launchers"}</span>
      </header>
      <div class="weapon-grid">${tiles}</div>
    </main>
  `;
}

const SLOT_LABEL: Record<LayoutSlot, string> = {
  teamA: "Green House",
  teamB: "Purple House",
  central: "Middle",
};

function structuresHtml(): string {
  const lobby = state.lobby;
  if (!lobby) return lobbyHtml();
  const disabled = state.isMaster ? "" : "disabled";
  const tabs = (["teamA", "central", "teamB"] as LayoutSlot[])
    .map(
      (s) =>
        `<button class="slot-tab ${slot === s ? "on" : ""}" data-slot="${s}" type="button">${SLOT_LABEL[s]}</button>`,
    )
    .join("");
  const currentId = lobby.layouts[slot];
  const sub =
    slot === "central"
      ? "Central structure between both houses"
      : slot === "teamA"
        ? "Green team's house layout"
        : "Purple team's house layout";
  return `
    <main class="view subpage structures-view">
      <header class="sub-head">
        <button class="back-btn" data-nav="lobby" type="button">◀ Back</button>
        <h1>Layouts</h1>
        <span class="sub-note">${state.isMaster ? "Host controls" : "Only the host picks layouts"}</span>
      </header>
      <div class="slot-tabs">${tabs}</div>
      <div class="stage">
        <button class="arrow-btn" data-dir="left" type="button" aria-label="Previous layout" ${disabled}>
          <span class="arrow-glyph">◀</span><span class="arrow-label">Prev</span>
        </button>
        <div class="layout-box">
          <small>${SLOT_LABEL[slot]}</small>
          <strong>${esc(layoutName(currentId))}</strong>
          <span>${sub}</span>
        </div>
        <button class="arrow-btn" data-dir="right" type="button" aria-label="Next layout" ${disabled}>
          <span class="arrow-glyph">▶</span><span class="arrow-label">Next</span>
        </button>
      </div>
      <div class="arrow-row">
        <button class="mini-arrow" data-dir="up" type="button" ${disabled}>▲ Prev</button>
        <button class="mini-arrow" data-dir="down" type="button" ${disabled}>▼ Next</button>
      </div>
      <p class="hint-line">Watch the big screen for live preview</p>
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
  if (kamikaze.fired) return "LAUNCHING…";
  if (kamikaze.armedAt !== null) return "TAP AGAIN TO CONFIRM LAWN CHAIR!";
  return "LAWN CHAIR LAUNCH";
}

function yourturnHtml(): string {
  const team = currentTeam();
  const teamName = team === 0 ? "Green" : team === 1 ? "Purple" : "Spectator";
  const kBtn = state.canKamikaze
    ? `<button class="kamikaze-btn ${kamikaze.armedAt !== null ? "armed" : ""}" id="kamikaze-btn" type="button" ${kamikaze.fired ? "disabled" : ""}>${kamikazeLabel()}</button>`
    : "";
  return `
    <main class="view play-view yourturn-view">
      <div class="aim-pad" id="aim-pad">
        <canvas id="aim-canvas"></canvas>
        <div class="pad-copy">
          <div class="pad-kicker">YOUR TURN · ${esc(state.nickname)} · ${teamName}</div>
          <div class="pad-weapon">${esc(state.weaponName || WEAPONS[state.weaponId]?.name || "Launcher")}</div>
          <div class="pad-desc">${esc(state.weaponDesc || WEAPONS[state.weaponId]?.desc || "")}</div>
          <div class="pad-hint">Pull back to aim, release to launch</div>
        </div>
        <div class="pad-footnote">Short pull = soft shot · stay inside the ring to cancel</div>
        ${kBtn}
      </div>
    </main>
  `;
}

function triggerHtml(): string {
  return `
    <main class="view play-view trigger-view">
      <button class="trigger-pad" id="trigger-pad" type="button">
        <span class="trigger-kicker">${esc(state.weaponName || "SPECIAL SHOT")}</span>
        <span class="trigger-big">TAP!</span>
        <span class="trigger-sub">Tap anywhere to control it!</span>
        <span class="trigger-note">Hit it fast — every tap changes the shot</span>
      </button>
    </main>
  `;
}

function endHtml(seriesOver: boolean): string {
  const winner = state.winnerText || (seriesOver ? "Series complete" : "Round complete");
  const masterActions = seriesOver
    ? `<button class="btn primary" id="next-round" type="button">Play Again</button>
       <button class="btn" id="quit-match" type="button">Lobby</button>`
    : `<button class="btn primary" id="next-round" type="button">Next Round</button>
       <button class="btn" id="quit-match" type="button">Quit</button>`;
  return `
    <main class="view end-view">
      <div class="end-card">
        <div class="end-kicker">${seriesOver ? "Series Over" : "Round Over"}</div>
        <h1>${esc(winner)}</h1>
        <div class="big-score">
          <span class="g">${state.scoreA}</span>
          <span class="dash">-</span>
          <span class="p">${state.scoreB}</span>
        </div>
        ${
          state.isMaster
            ? `<div class="end-actions">${masterActions}</div>`
            : `<div class="waiting-host">Waiting for host…</div>`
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
            ? `<p>The block is holding its breath.</p>
               <div class="pause-actions">
                 <button class="btn primary" id="resume-btn" type="button">Resume</button>
                 <button class="btn" id="pause-quit" type="button">Quit Match</button>
               </div>`
            : `<div class="waiting-host">Waiting for host to resume…</div>`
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
    case "solowaiting":
      return waitHtml(
        "…",
        "Solo Game In Progress",
        "A solo game is in progress — join next round!",
        `<button class="btn" data-nav="lobby" type="button">Back to Lobby</button>`,
      );
    case "yourturn":
      return yourturnHtml();
    case "trigger":
      return triggerHtml();
    case "mateturn":
      return waitHtml(
        "Z",
        "Your Neighbor Is Taking This Turn",
        "Hold tight and watch the big screen.",
        tutorialStripHtml(),
      );
    case "enemyturn":
      return waitHtml(
        "!",
        "Other Side's Turn — Hold Tight",
        "Watch the big screen for their shot.",
        tutorialStripHtml(),
      );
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
  return JSON.stringify([
    view,
    slot,
    state.connected,
    state.connectionLabel,
    state.id,
    state.room,
    state.isMaster,
    state.nickname,
    state.team,
    state.serverView,
    state.localOverride,
    state.weaponId,
    state.weaponName,
    state.weaponDesc,
    state.canKamikaze,
    state.scoreA,
    state.scoreB,
    state.paused,
    state.winnerText,
    state.tutorialTitle,
    state.tutorialText,
    state.lobby,
    state.bloodMode,
    state.lobby?.bloodMode,
  ]);
}

function updateLive(): void {
  const timer = Math.max(0, Math.ceil(state.timer - 0.001));
  for (const el of document.querySelectorAll<HTMLElement>("[data-timer]")) {
    el.textContent = `${timer}s`;
    el.classList.toggle("low", timer <= 5);
  }
  const rtt = document.getElementById("rtt-tag");
  if (rtt) {
    if (fixture) {
      rtt.textContent = state.rttMs !== null ? `${state.rttMs} ms` : "";
    } else {
      rtt.textContent = linkBadgeText(linkStatus.transport, linkStatus.rttMs);
      rtt.classList.toggle("p2p", linkStatus.transport === "p2p");
      rtt.classList.toggle("cloud", linkStatus.transport === "cloud");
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
  document.body.classList.toggle("blood-mode", Boolean(state.lobby?.bloodMode));
  const view = String(displayedView(state));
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
  app.className = `team-${state.team === 1 ? 1 : 0}`;
  app.innerHTML =
    topbarHtml(view) + hostBannerHtml() + viewHtml(view) + (state.paused ? pauseOverlayHtml() : "");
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
    showToast("Pausing…", 1000);
  });
}

function bindCommon(): void {
  eachEl<HTMLButtonElement>("[data-nav]", (el) => {
    el.addEventListener("click", () => {
      const page = (el.dataset.nav ?? "lobby") as PageId;
      const res = openSubpage(state, page);
      state = res.state;
      net.send(res.msg);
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
      showToast(`Joined ${TEAM_NAMES[team]}`);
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
      showToast("Join a team to start");
      return;
    }
    net.send({ t: "start_game" });
    showToast("Starting match…", 1400);
  });
  onEl<HTMLButtonElement>("start-solo", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "start_solo" });
    showToast("Starting solo match…", 1400);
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
      const key = el.dataset.toggle as "stream" | "mirror" | "tutorial" | "bloodMode";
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
        showToast("Only the host picks launchers");
        return;
      }
      const lobby = state.lobby;
      if (!lobby) return;
      const id = el.dataset.weapon ?? "";
      const res = toggleWeaponSelection(lobby.weapons, id);
      if (res.rejected) {
        showToast("Keep at least one launcher selected!");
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
    const bg = blood ? "#2a1014" : team === 1 ? "#efe2fb" : team === 0 ? "#e4f5df" : "#f6efe2";
    drawHeadPortrait(ctx, idx, size / 2, size / 2, size * 0.47, {
      bg,
      ring: blood ? "#dc1f3a" : "#232a33",
      ringWidth: Math.max(2, size * 0.045),
      time: 0.5,
      blood,
    });
  });
}

function bindStructures(): void {
  eachEl<HTMLButtonElement>(".slot-tab", (el) => {
    el.addEventListener("click", () => {
      const s = el.dataset.slot as LayoutSlot;
      if (s === "teamA" || s === "teamB" || s === "central") {
        slot = s;
        render();
      }
    });
  });
  eachEl<HTMLButtonElement>("[data-dir]", (el) => {
    el.addEventListener("click", () => {
      if (!state.isMaster) {
        showToast("Only the host picks layouts");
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
        showToast("Lawn Chair launched!");
      } else {
        showToast(res.hint);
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
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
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
  const throttle = new AimThrottle((u) => {
    net.send({
      t: "aim",
      distance: u.distance,
      degree: u.degree,
      cancelled: u.cancelled,
      touch: u.touch,
    });
  });

  const point = (ev: PointerEvent): { x: number; y: number } => {
    const rect = pad.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  };

  const onDown = (ev: PointerEvent): void => {
    const target = ev.target as HTMLElement | null;
    if (target && target.closest("#kamikaze-btn")) return;
    ev.preventDefault();
    const p = point(ev);
    drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, dist: 0, cancelled: true };
    try {
      pad.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    throttle.pointerDown(p.x, p.y, true);
  };

  const onMove = (ev: PointerEvent): void => {
    if (!drag) return;
    ev.preventDefault();
    const p = point(ev);
    const dx = p.x - drag.x0;
    const dy = p.y - drag.y0;
    const dist = Math.hypot(dx, dy);
    drag.x1 = p.x;
    drag.y1 = p.y;
    drag.dist = dist;
    drag.cancelled = dist < CANCEL_DISTANCE;
    throttle.pointerMove(p.x, p.y, true);
  };

  const onUp = (ev: PointerEvent): void => {
    if (!drag) return;
    ev.preventDefault();
    const p = point(ev);
    throttle.pointerUp(p.x, p.y, true);
    drag = null;
    try {
      pad.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
  };

  const onCancel = (ev: PointerEvent): void => {
    if (!drag) return;
    const p = point(ev);
    throttle.pointerCancel(p.x, p.y);
    drag = null;
  };

  pad.addEventListener("pointerdown", onDown as EventListener);
  pad.addEventListener("pointermove", onMove as EventListener);
  pad.addEventListener("pointerup", onUp as EventListener);
  pad.addEventListener("pointercancel", onCancel as EventListener);

  const draw = (time: number): void => {
    const w = pad.clientWidth;
    const h = pad.clientHeight;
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
    if (drag) {
      const { x0, y0, x1, y1, cancelled } = drag;
      const col = blood
        ? cancelled
          ? BLOOD_COLORS.offwhite
          : BLOOD_COLORS.redBright
        : cancelled
          ? "#e2453c"
          : "#ffcc01";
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
      // Idle invitation: pulsing ring in the lower-middle of the pad.
      const cx = w / 2;
      const cy = h * 0.66;
      const pulse = (Math.sin(time * 0.004) + 1) / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 44 + pulse * 10, 0, Math.PI * 2);
      ctx.strokeStyle = blood
        ? `rgba(255,64,87,${0.42 - pulse * 0.16})`
        : `rgba(35,42,51,${0.22 - pulse * 0.08})`;
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 8]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(cx, cy, 15, 0, Math.PI * 2);
      ctx.fillStyle = blood
        ? `rgba(255,64,87,${0.55 + pulse * 0.35})`
        : `rgba(255,204,1,${0.5 + pulse * 0.3})`;
      ctx.fill();
      ctx.strokeStyle = blood ? "rgba(227,225,221,0.5)" : "rgba(35,42,51,0.55)";
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  };

  const loop = (time: number): void => {
    if (disposed) return;
    draw(time);
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  cleanupView = () => {
    disposed = true;
    cancelAnimationFrame(raf);
    throttle.dispose();
    pad.removeEventListener("pointerdown", onDown as EventListener);
    pad.removeEventListener("pointermove", onMove as EventListener);
    pad.removeEventListener("pointerup", onUp as EventListener);
    pad.removeEventListener("pointercancel", onCancel as EventListener);
  };
  void aimDegree;
}

function bindTrigger(): void {
  const pad = document.getElementById("trigger-pad");
  if (!pad) return;
  pad.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    net.send({ t: "trigger" });
    const rect = pad.getBoundingClientRect();
    const rip = document.createElement("span");
    rip.className = "trigger-ripple";
    rip.style.left = `${ev.clientX - rect.left}px`;
    rip.style.top = `${ev.clientY - rect.top}px`;
    pad.appendChild(rip);
    window.setTimeout(() => rip.remove(), 380);
  });
}

function bindEnd(): void {
  onEl<HTMLButtonElement>("next-round", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "next_round" });
    showToast("Starting next round…", 1200);
  });
  onEl<HTMLButtonElement>("quit-match", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "quit_match" });
    showToast("Back to lobby…", 1200);
  });
}

function bindPauseOverlay(): void {
  onEl<HTMLButtonElement>("resume-btn", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "pause", paused: false });
    showToast("Resuming…", 900);
  });
  onEl<HTMLButtonElement>("pause-quit", "click", () => {
    if (!state.isMaster) return;
    net.send({ t: "quit_match" });
    showToast("Back to lobby…", 900);
  });
}

// Ping loop for RTT display.
if (!fixture) {
  window.setInterval(() => {
    if (net.status === "open") net.send({ t: "ping", ts: performance.now() });
  }, 5000);
}

// Track fixture mode without any music/audio concerns on the controller.
void fixture;
void TEAM_COLORS;
void ({} as PreviewDir);

// Redraw canvas icons and head portraits once webfonts are ready.
if (typeof document !== "undefined" && "fonts" in document) {
  try {
    void document.fonts.load('20px "HoaAnton"');
    void document.fonts.load('20px "HoaSerif"');
    void document.fonts.load('20px "HoaMono"');
    void document.fonts.ready.then(() => {
      lastRenderKey = "";
      render();
    });
  } catch {
    // ignore font loading failures
  }
}

net.start();
render();

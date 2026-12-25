// Pure controller state + message reducers (no DOM), testable in Node.

import {
  WEAPON_IDS,
  WEAPONS,
  layoutsForSlot,
  weaponDesc,
  weaponName,
  type ClientMsg,
  type LobbyMsg,
  type PreviewDir,
  type ServerMsg,
  type UiPageMsg,
  type ViewId,
  type ViewMsg,
} from "./protocol";

export type PageId = "lobby" | "settings" | "weapons" | "structures";

export interface ControllerState {
  connected: boolean;
  connectionLabel: string;
  id: string;
  room: string;
  isMaster: boolean;
  lobby: LobbyMsg | null;
  serverView: ViewId;
  localOverride: PageId | null;
  nickname: string;
  team: number;
  weaponId: string;
  weaponName: string;
  weaponDesc: string;
  canKamikaze: boolean;
  timer: number;
  scoreA: number;
  scoreB: number;
  paused: boolean;
  winnerText: string;
  tutorialTitle: string;
  tutorialText: string;
  progression: number;
  rttMs: number | null;
  bloodMode: boolean;
}

export function createControllerState(room: string): ControllerState {
  return {
    connected: false,
    connectionLabel: "Connecting…",
    id: "",
    room,
    isMaster: false,
    lobby: null,
    serverView: "lobby",
    localOverride: null,
    nickname: "Neighbor",
    team: -1,
    weaponId: "flamingo",
    weaponName: WEAPONS.flamingo!.name,
    weaponDesc: WEAPONS.flamingo!.desc,
    canKamikaze: false,
    timer: 25,
    scoreA: 0,
    scoreB: 0,
    paused: false,
    winnerText: "",
    tutorialTitle: "",
    tutorialText: "",
    progression: 0,
    rttMs: null,
    bloodMode: false,
  };
}

export function displayedView(state: ControllerState): PageId | ViewId {
  if (state.localOverride) return state.localOverride;
  const v = state.serverView;
  return v === "menu" ? "lobby" : v;
}

export function applyServerMessage(state: ControllerState, msg: ServerMsg): ControllerState {
  switch (msg.t) {
    case "welcome": {
      return {
        ...state,
        connected: true,
        connectionLabel: "Connected",
        id: msg.id || state.id,
        room: msg.room || state.room,
        isMaster: Boolean(msg.master),
      };
    }
    case "master": {
      return { ...state, isMaster: Boolean(msg.master) };
    }
    case "lobby": {
      const lobby = msg;
      const me = state.id ? lobby.players.find((p) => p.id === state.id) : undefined;
      let team = state.team;
      let nickname = state.nickname;
      if (me) {
        team = me.team;
        nickname = me.name || nickname;
      }
      return {
        ...state,
        lobby,
        room: lobby.room || state.room,
        team,
        nickname,
        scoreA: typeof lobby.scoreA === "number" ? lobby.scoreA : state.scoreA,
        scoreB: typeof lobby.scoreB === "number" ? lobby.scoreB : state.scoreB,
        paused: Boolean(lobby.paused),
        bloodMode: Boolean(lobby.bloodMode),
      };
    }
    case "view": {
      return applyViewMessage(state, msg);
    }
    case "hud": {
      return { ...state, timer: Number.isFinite(msg.timer) ? msg.timer : state.timer };
    }
    case "pong":
    case "snapshot":
    default:
      return state;
  }
}

export function applyViewMessage(state: ControllerState, msg: ViewMsg): ControllerState {
  // Authoritative server views always win and close any optimistic subpage.
  const v: ViewId = msg.view === "menu" ? "lobby" : msg.view;
  const weaponId = msg.weaponId ?? state.weaponId;
  return {
    ...state,
    serverView: v,
    localOverride: null,
    nickname: msg.nickname ?? state.nickname,
    team: typeof msg.team === "number" ? msg.team : state.team,
    weaponId,
    weaponName: msg.weaponName ?? (msg.weaponId ? weaponName(weaponId) : state.weaponName),
    weaponDesc: msg.weaponDesc ?? (msg.weaponId ? weaponDesc(weaponId) : state.weaponDesc),
    canKamikaze: typeof msg.canKamikaze === "boolean" ? msg.canKamikaze : false,
    timer: typeof msg.timer === "number" ? msg.timer : state.timer,
    scoreA: typeof msg.scoreA === "number" ? msg.scoreA : state.scoreA,
    scoreB: typeof msg.scoreB === "number" ? msg.scoreB : state.scoreB,
    paused: typeof msg.paused === "boolean" ? msg.paused : state.paused,
    winnerText: msg.winnerText ?? state.winnerText,
    tutorialTitle: msg.tutorialTitle ?? state.tutorialTitle,
    tutorialText: msg.tutorialText ?? state.tutorialText,
    progression: typeof msg.progression === "number" ? msg.progression : state.progression,
  };
}

export function openSubpage(
  state: ControllerState,
  page: PageId,
): { state: ControllerState; msg: UiPageMsg } {
  return {
    state: { ...state, localOverride: page },
    msg: { t: "ui_page", page },
  };
}

// ---------- Action helpers ----------

export function joinTeamMsg(team: 0 | 1 | -1): ClientMsg {
  return { t: "join_team", team };
}

export function renameMsg(name: string): ClientMsg {
  const clean = name.trim().slice(0, 16);
  return { t: "rename", name: clean || "Neighbor" };
}

export function toggleWeaponSelection(
  ids: readonly string[],
  id: string,
): { ids: string[]; rejected: boolean } {
  const set = new Set(ids.filter((x) => WEAPON_IDS.includes(x)));
  if (!WEAPON_IDS.includes(id)) {
    return { ids: WEAPON_IDS.filter((w) => set.has(w)), rejected: false };
  }
  if (set.has(id)) {
    if (set.size <= 1) {
      return { ids: WEAPON_IDS.filter((w) => set.has(w)), rejected: true };
    }
    set.delete(id);
  } else {
    set.add(id);
  }
  return { ids: WEAPON_IDS.filter((w) => set.has(w)), rejected: false };
}

export function cycleLayoutId(
  slot: "teamA" | "teamB" | "central",
  current: string,
  dir: PreviewDir,
): string {
  const list = layoutsForSlot(slot);
  if (list.length === 0) return current;
  const delta = dir === "left" || dir === "up" ? -1 : 1;
  const idx = list.indexOf(current);
  if (idx < 0) return list[delta < 0 ? list.length - 1 : 0]!;
  return list[(idx + delta + list.length) % list.length]!;
}

export function previewDirMsg(slot: "teamA" | "teamB" | "central", dir: PreviewDir): ClientMsg {
  return { t: "preview_layout", slot, dir };
}

export function configMsg(partial: {
  mode?: "bo3" | "bo5" | "infinite";
  mirror?: boolean;
  tutorial?: boolean;
  bloodMode?: boolean;
}): ClientMsg {
  return { t: "config", ...partial };
}

// ---------- Kamikaze two-tap confirm ----------

export interface KamikazeState {
  armedAt: number | null;
  fired: boolean;
}

export interface KamikazeTapResult {
  state: KamikazeState;
  fire: boolean;
  mode: "arm" | "fire" | "expired" | "ignored";
  hint: string;
}

export const KAMIKAZE_WINDOW_MS = 3000;

export function createKamikazeState(): KamikazeState {
  return { armedAt: null, fired: false };
}

export function resetKamikaze(): KamikazeState {
  return createKamikazeState();
}

export function tapKamikaze(
  state: KamikazeState,
  now: number,
  windowMs = KAMIKAZE_WINDOW_MS,
): KamikazeTapResult {
  if (state.fired) {
    return { state, fire: false, mode: "ignored", hint: "" };
  }
  if (state.armedAt !== null) {
    const elapsed = now - state.armedAt;
    if (elapsed >= 0 && elapsed <= windowMs) {
      return {
        state: { armedAt: null, fired: true },
        fire: true,
        mode: "fire",
        hint: "Launch",
      };
    }
    return {
      state: { armedAt: now, fired: false },
      fire: false,
      mode: "expired",
      hint: "Confirm",
    };
  }
  return {
    state: { armedAt: now, fired: false },
    fire: false,
    mode: "arm",
    hint: "Confirm",
  };
}

// Sanity helpers for UI.
export function sortedWeapons(ids: readonly string[]): string[] {
  const set = new Set(ids);
  const out = WEAPON_IDS.filter((w) => set.has(w));
  return out.length > 0 ? out : [...WEAPON_IDS];
}

export function triggerCue(weaponId: string): string {
  switch (weaponId) {
    case "skyrocket":
      return "Straighten";
    case "triples":
      return "Split";
    case "granola":
      return "Burst";
    case "squirrel":
      return "Hop";
    case "drone":
      return "Drop";
    default:
      return "Now";
  }
}

export function playerCounts(lobby: LobbyMsg | null): {
  white: number;
  red: number;
  humans: number;
} {
  if (!lobby) return { white: 0, red: 0, humans: 0 };
  let white = 0;
  let red = 0;
  let humans = 0;
  for (const p of lobby.players) {
    if (p.ai) continue;
    humans++;
    if (p.team === 0) white++;
    else if (p.team === 1) red++;
  }
  return { white, red, humans };
}

// ---------- Transport status helpers ----------

export type HostStatus = "online" | "waiting" | "offline";
export type LinkTransport = "p2p" | "cloud";

export function hostBannerText(status: HostStatus): string {
  if (status === "waiting") return "Waiting";
  if (status === "offline") return "Offline";
  return "";
}

export function linkBadgeText(transport: LinkTransport, rttMs: number | null): string {
  const label = transport === "p2p" ? "P2P" : "Cloud";
  if (rttMs === null || !Number.isFinite(rttMs)) return label;
  return `${label} · ${Math.max(0, Math.round(rttMs))} ms`;
}

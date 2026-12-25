// Canonical protocol constants and message shapes for THE HOA.
// Content tables come from src/generated/content.json, generated from
// blood-server/data.blood by scripts/generate-content.cjs. Do not edit the
// generated file by hand. Do not reorder arrays.

import content from "./generated/content.json";

export type Team = 0 | 1;

export const TEAM_NAMES: readonly string[] = content.teamNames;
export const TEAM_COLORS: readonly string[] = ["#f7f3ea", "#d21f33"];
export const TEAM_DARK: readonly string[] = ["#232a33", "#8e1322"];
export const TEAM_LIGHT: readonly string[] = ["#ffffff", "#fde3e6"];
export const PLAYER_COLORS: readonly string[] = [
  "#f67c2b",
  "#e5b800",
  "#39b8c4",
  "#4b7be8",
  "#e84bb4",
  "#d9a441",
  "#8a9bb0",
  "#e04848",
];

export const ROOM_DEFAULT = "HOME";
export const MAX_CHARACTERS_PER_TEAM = content.constants.maxCharactersPerTeam;
export const MAX_TURN_TIME = content.constants.maxTurnTime;
export const GRAVITY = content.constants.gravity;

export interface CharacterDef {
  id: string;
  name: string;
  defaultWeapon: string;
  bio: string;
  height: number;
  width: number;
}

export const CHARACTERS: readonly CharacterDef[] = content.characters;

export const CHAR_IDS: readonly string[] = CHARACTERS.map((c) => c.id);

export interface WeaponDef {
  id: string;
  name: string;
  desc: string;
}

export const WEAPON_IDS: readonly string[] = content.weaponIds;

export const SPECIAL_WEAPON_ID = content.specialWeaponId;

export const WEAPONS: Readonly<Record<string, WeaponDef>> = content.weapons;

export function weaponName(id: string): string {
  return WEAPONS[id]?.name ?? id;
}

export function weaponDesc(id: string): string {
  return WEAPONS[id]?.desc ?? "";
}

export const CHAR_STATES: readonly string[] = content.charStates;

export interface MaterialDef {
  id: string;
  name: string;
  hp: number;
}

export const MATERIALS: readonly MaterialDef[] = content.materials;

export const MATERIAL_IDS: readonly string[] = MATERIALS.map((m) => m.id);

export const BULLET_KINDS: readonly string[] = content.bulletKinds;

export const BULLET_KIND_INDEX: Readonly<Record<string, number>> = Object.fromEntries(
  BULLET_KINDS.map((k, i) => [k, i]),
);

export interface PowerupDef {
  id: string;
  name: string;
  desc: string;
}

export const POWERUPS: Readonly<Record<string, PowerupDef>> = content.powerups;

export interface LayoutMeta {
  id: string;
  name: string;
  kind: "team" | "neutral" | "special";
  approxBlocks: number;
}

export const LAYOUTS: readonly LayoutMeta[] = content.layouts as readonly LayoutMeta[];

export const LAYOUT_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  LAYOUTS.map((l) => [l.id, l.name]),
);

export const LAYOUT_TEAM_IDS: readonly string[] = LAYOUTS.filter((l) => l.kind === "team").map(
  (l) => l.id,
);
export const LAYOUT_NEUTRAL_IDS: readonly string[] = LAYOUTS.filter(
  (l) => l.kind === "neutral",
).map((l) => l.id);
export const LAYOUT_CENTRAL_IDS: readonly string[] = LAYOUTS.filter((l) => l.kind !== "team").map(
  (l) => l.id,
);

export function layoutKindForSlot(slot: LayoutSlot): "team" | "central" {
  return slot === "central" ? "central" : "team";
}

export function layoutName(id: string): string {
  if (id === "random") return "Random";
  return LAYOUT_NAMES[id] ?? id;
}

export function layoutsForSlot(slot: LayoutSlot): readonly string[] {
  return slot === "central" ? LAYOUT_CENTRAL_IDS : LAYOUT_TEAM_IDS;
}

export type LayoutSlot = "teamA" | "teamB" | "central";

export const MODES: readonly string[] = content.modes;

// SFX only: no music or ambience tracks exist in THE HOA.
export const SFX_IDS: readonly string[] = content.sfxIds;

// ---- Client -> Server messages ----

export interface HelloMsg {
  t: "hello";
  role: "screen" | "controller";
  room?: string;
  name?: string;
  joinTeam?: Team;
}

export interface JoinTeamMsg {
  t: "join_team";
  team: Team | -1;
}

export interface RenameMsg {
  t: "rename";
  name: string;
}

export interface StartPassMsg {
  t: "start_pass";
}

export interface StartGameMsg {
  t: "start_game";
}

export interface ConfigMsg {
  t: "config";
  mode?: "bo3" | "bo5" | "infinite";
  mirror?: boolean;
  tutorial?: boolean;
  bloodMode?: boolean;
}

export interface SetWeaponsMsg {
  t: "set_weapons";
  ids: string[];
}

export interface SetLayoutsMsg {
  t: "set_layouts";
  teamA?: string;
  teamB?: string;
  central?: string;
}

export type PreviewDir = "up" | "down" | "left" | "right";

export interface PreviewLayoutMsg {
  t: "preview_layout";
  slot: LayoutSlot;
  dir: PreviewDir;
}

export interface UiPageMsg {
  t: "ui_page";
  page: "lobby" | "settings" | "weapons" | "structures";
}

export interface AimMsg {
  t: "aim";
  distance: number;
  degree: number;
  cancelled: boolean;
  touch: boolean;
  fromScreen?: boolean;
}

export interface TriggerMsg {
  t: "trigger";
}

export interface KamikazeMsg {
  t: "kamikaze";
}

export interface PauseMsg {
  t: "pause";
  paused: boolean;
}

export interface NextRoundMsg {
  t: "next_round";
}

export interface QuitMatchMsg {
  t: "quit_match";
}

export interface PingMsg {
  t: "ping";
  ts: number;
}

export interface LocalJoinMsg {
  t: "local_join";
  team?: Team;
}

export interface LocalLeaveMsg {
  t: "local_leave";
}

export type ClientMsg =
  | HelloMsg
  | JoinTeamMsg
  | RenameMsg
  | StartPassMsg
  | StartGameMsg
  | ConfigMsg
  | SetWeaponsMsg
  | SetLayoutsMsg
  | PreviewLayoutMsg
  | UiPageMsg
  | AimMsg
  | TriggerMsg
  | KamikazeMsg
  | PauseMsg
  | NextRoundMsg
  | QuitMatchMsg
  | PingMsg
  | LocalJoinMsg
  | LocalLeaveMsg;

// ---- Server -> Client messages ----

export interface PlayerInfo {
  id: string;
  name: string;
  team: Team | -1;
  color: string;
  ai?: boolean;
}

export interface LobbyLayouts {
  teamA: string;
  teamB: string;
  central: string;
}

export type LobbyPhase = "lobby" | "playing" | "roundEnd" | "matchEnd";
export type GameMode = "bo3" | "bo5" | "infinite";

export interface LobbyMsg {
  t: "lobby";
  phase: LobbyPhase;
  room: string;
  mode: GameMode;
  mirror: boolean;
  tutorial: boolean;
  masterId: string;
  players: PlayerInfo[];
  weapons: string[];
  layouts: LobbyLayouts;
  previewSlot: LayoutSlot | null;
  canStart: boolean;
  scoreA: number;
  scoreB: number;
  publicOrigin: string;
  lanOrigin: string;
  joinPath: string;
  paused: boolean;
  // True while the host device is running local pass-and-play.
  passPlay?: boolean;
  // Blood Mode skin toggle (purely visual). Absent means false.
  bloodMode?: boolean;
}

export interface WelcomeMsg {
  t: "welcome";
  id: string;
  role: "screen" | "controller";
  room: string;
  master: boolean;
}

export interface MasterMsg {
  t: "master";
  master: boolean;
}

export type ViewId =
  | "menu"
  | "lobby"
  | "settings"
  | "weapons"
  | "structures"
  | "yourturn"
  | "trigger"
  | "waiting"
  | "mateturn"
  | "enemyturn"
  | "spectator"
  | "roundended"
  | "gameended";

export interface ViewMsg {
  t: "view";
  view: ViewId;
  nickname?: string;
  team?: Team | -1;
  weaponId?: string;
  weaponName?: string;
  weaponDesc?: string;
  canKamikaze?: boolean;
  timer?: number;
  scoreA?: number;
  scoreB?: number;
  paused?: boolean;
  winnerText?: string;
  tutorialTitle?: string;
  tutorialText?: string;
  progression?: number;
  sub?: string;
}

export interface HudMsg {
  t: "hud";
  timer: number;
}

export interface PongMsg {
  t: "pong";
  ts: number;
}

export type SnapPhase = "countdown" | "aim" | "flight" | "settle" | "roundEnd" | "matchEnd";

export interface TeamCharsHud {
  team: Team;
  playerName?: string;
  layout: string;
  aliveCount: number;
  chars: Array<{ charId: string; alive: boolean; active: boolean }>;
}

export interface BannerInfo {
  title: string;
  sub: string;
  kind: "none" | "info" | "powerup" | "winner" | string;
}

export interface HazardTurns {
  x: number;
  y: number;
  turns: number;
}

export interface SnapshotMsg {
  t: "snapshot";
  phase: SnapPhase;
  room?: string;
  round?: number;
  mode?: string;
  scoreA?: number;
  scoreB?: number;
  seriesTarget?: number;
  activeTeam?: Team;
  activePlayerName?: string;
  activeCharId?: string;
  weaponId?: string;
  weaponName?: string;
  timer?: number;
  countdown?: number;
  sidesFlipped?: boolean;
  paused?: boolean;
  passPlay?: boolean;
  tutorialTitle?: string;
  tutorialText?: string;
  triggerHint?: boolean;
  canKamikaze?: boolean;
  tapPrompt?: { x: number; y: number; count?: number } | null;
  banner?: BannerInfo;
  teams?: TeamCharsHud[];
  cam?: { mode?: string; x: number; y: number; zoom: number; shake?: number; pip?: boolean };
  activeAim?: { visible: boolean; x: number; y: number; angle: number; power: number } | null;
  traj?: Array<[number, number]>;
  bodies?: unknown[][];
  chars?: unknown[][];
  bullets?: unknown[][];
  fx?: unknown[][];
  sounds?: unknown[][];
  hazardTurns?: HazardTurns | null;
}

export type ServerMsg =
  | WelcomeMsg
  | MasterMsg
  | LobbyMsg
  | ViewMsg
  | HudMsg
  | PongMsg
  | SnapshotMsg;

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

export function modeLabel(mode: string): string {
  if (mode === "bo3") return "Best of 3";
  if (mode === "bo5") return "Best of 5";
  if (mode === "infinite") return "Infinite";
  return mode;
}

export function modePennant(mode: string): string {
  if (mode === "bo3") return "- BEST OF 3 -";
  if (mode === "bo5") return "- BEST OF 5 -";
  if (mode === "infinite") return "- ENDLESS -";
  return "- BEST OF 5 -";
}

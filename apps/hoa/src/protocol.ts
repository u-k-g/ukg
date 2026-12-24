// Canonical protocol constants and message shapes for THE HOA.
// Mirrors work/CANONICAL-SPEC.md exactly. Do not reorder arrays.

export type Team = 0 | 1;

export const TEAM_NAMES: readonly string[] = ["Green", "Purple"];
export const TEAM_COLORS: readonly string[] = ["#3fae3a", "#8e3cc9"];
export const TEAM_DARK: readonly string[] = ["#2b7f28", "#632a9c"];
export const TEAM_LIGHT: readonly string[] = ["#dff3da", "#ecdcf7"];
export const PLAYER_COLORS: readonly string[] = [
  "#f67c2b",
  "#e5b800",
  "#4be359",
  "#31b8c4",
  "#5468e8",
  "#b24be3",
  "#e84bb4",
  "#e04848",
];

export const ROOM_DEFAULT = "HOME";
export const MAX_CHARACTERS_PER_TEAM = 6;
export const MAX_TURN_TIME = 25;
export const GRAVITY = 9.81;

export interface CharacterDef {
  id: string;
  name: string;
  defaultWeapon: string;
  bio: string;
  height: number;
  width: number;
}

export const CHARACTERS: readonly CharacterDef[] = [
  {
    id: "betty",
    name: "Betty",
    defaultWeapon: "flamingo",
    bio: "Prize-winning lawn perfectionist; armed with ceramic pink lawn flamingos.",
    height: 2.0,
    width: 1.1,
  },
  {
    id: "ron",
    name: "Ron",
    defaultWeapon: "leafblower",
    bio: "Never met a leaf he couldn't blast into next door's yard.",
    height: 2.3,
    width: 1.3,
  },
  {
    id: "hank",
    name: "Hank",
    defaultWeapon: "boulder",
    bio: "Landscapes with a pickup truck and strong opinions about rocks.",
    height: 3.2,
    width: 1.8,
  },
  {
    id: "pete",
    name: "Pete",
    defaultWeapon: "citation",
    bio: "Self-appointed street captain with an obsessive ruler-straight arm.",
    height: 1.65,
    width: 1.05,
  },
  {
    id: "chad",
    name: "Chad",
    defaultWeapon: "skyrocket",
    bio: "Bought a permit for fireworks. Frame was not in the permit.",
    height: 2.2,
    width: 1.2,
  },
  {
    id: "mort",
    name: "Mort",
    defaultWeapon: "triples",
    bio: "Retired irrigation guy; three streams at once, by habit.",
    height: 2.5,
    width: 1.35,
  },
  {
    id: "nora",
    name: "Nora",
    defaultWeapon: "granola",
    bio: "Bakes for the block party; her granola clusters crunch dangerously.",
    height: 2.1,
    width: 1.25,
  },
  {
    id: "gus",
    name: "Gus",
    defaultWeapon: "squirrel",
    bio: "Feeds the backyard squirrels. They have formed a committee.",
    height: 2.2,
    width: 1.3,
  },
  {
    id: "twins",
    name: "The Twins",
    defaultWeapon: "drone",
    bio: "Two siblings sharing one very nosy quadcopter.",
    height: 2.0,
    width: 1.4,
  },
];

export const CHAR_IDS: readonly string[] = CHARACTERS.map((c) => c.id);

export interface WeaponDef {
  id: string;
  name: string;
  desc: string;
}

export const WEAPON_IDS: readonly string[] = [
  "flamingo",
  "leafblower",
  "boulder",
  "citation",
  "skyrocket",
  "triples",
  "granola",
  "squirrel",
  "drone",
];

export const SPECIAL_WEAPON_ID = "selflaunch";

export const WEAPONS: Readonly<Record<string, WeaponDef>> = {
  flamingo: {
    id: "flamingo",
    name: "Flamingo Fling",
    desc: "Launches a bouncy lawn flamingo. Pops on the fourth bounce!",
  },
  leafblower: {
    id: "leafblower",
    name: "Leaf Blower Blast",
    desc: "Launches a high-pressure blast pod that bursts on impact.",
  },
  boulder: {
    id: "boulder",
    name: "Mulch Boulder",
    desc: "Hurls a heavy yard boulder that plows through structures.",
  },
  citation: {
    id: "citation",
    name: "Violation Notice",
    desc: "Fires a razor-flat citation dart that pierces straight through walls.",
  },
  skyrocket: {
    id: "skyrocket",
    name: "Skyrocket Loop",
    desc: "Flies straight, then loops in circles. Tap to straighten and slow down!",
  },
  triples: {
    id: "triples",
    name: "Triple Sprinkler",
    desc: "Hurls a giant water pod. Tap to split into three heavy droplets!",
  },
  granola: {
    id: "granola",
    name: "Granola Cluster",
    desc: "Lobs a granola pod. Tap to burst it into bouncing granola bombs!",
  },
  squirrel: {
    id: "squirrel",
    name: "Angry Squirrel",
    desc: "Hurls a squirrel. Tap up to three times to make it hop and drop nut bombs!",
  },
  drone: {
    id: "drone",
    name: "Nosey Drone",
    desc: "Flies over the yard and hovers back and forth. Tap to drop up to five packages!",
  },
  selflaunch: {
    id: "selflaunch",
    name: "Lawn Chair Launch",
    desc: "Strap into the patio cannon! One giant blast — and one less neighbor.",
  },
};

export function weaponName(id: string): string {
  return WEAPONS[id]?.name ?? id;
}

export function weaponDesc(id: string): string {
  return WEAPONS[id]?.desc ?? "";
}

export const CHAR_STATES: readonly string[] = [
  "idle",
  "aim",
  "fire",
  "taunt",
  "dead",
  "dance",
  "afraid",
  "angry",
  "ready",
  "suicide",
];

export interface MaterialDef {
  id: string;
  name: string;
  hp: number;
}

export const MATERIALS: readonly MaterialDef[] = [
  { id: "thatch", name: "Thatch shingle", hp: 10 },
  { id: "shrub", name: "Hedge clump", hp: 10 },
  { id: "furniture", name: "Patio furniture", hp: 1 },
  { id: "lumber", name: "Cedar lumber", hp: 80 },
  { id: "brick", name: "Clay brick", hp: 120 },
  { id: "concrete", name: "Poured concrete", hp: 220 },
  { id: "pumice", name: "Pumice slab", hp: 120 },
  { id: "granite", name: "Giant boulder", hp: 5000000 },
  { id: "foundation", name: "Bedrock foundation", hp: 5000000 },
];

export const MATERIAL_IDS: readonly string[] = MATERIALS.map((m) => m.id);

export const BULLET_KINDS: readonly string[] = [
  "flamingo",
  "leafblower",
  "boulder",
  "citation",
  "skyrocket",
  "tri_main",
  "tri_mini",
  "gran_main",
  "gran_mini",
  "squirrel",
  "squirrel_mini",
  "drone",
  "drone_bomb",
  "hail",
  "lawnchair",
];

export const BULLET_KIND_INDEX: Readonly<Record<string, number>> = Object.fromEntries(
  BULLET_KINDS.map((k, i) => [k, i]),
);

export interface PowerupDef {
  id: string;
  name: string;
  desc: string;
}

export const POWERUPS: Readonly<Record<string, PowerupDef>> = {
  fence: {
    id: "fence",
    name: "Privacy Fence",
    desc: "Three white picket panels absorb the next incoming shots for 2 turns.",
  },
  bouncecastle: {
    id: "bouncecastle",
    name: "Bounce House",
    desc: "A sliding bouncy bar patrols the yard for 2 turns and reflects shots.",
  },
  hailstorm: {
    id: "hailstorm",
    name: "Insurance Hailstorm",
    desc: "Breaks on your next turn — hail hits everyone!",
  },
  upgrade: {
    id: "upgrade",
    name: "Curb Appeal",
    desc: "Supercharges your launcher for your next shot.",
  },
};

export interface LayoutMeta {
  id: string;
  name: string;
  kind: "team" | "neutral" | "special";
  approxBlocks: number;
}

export const LAYOUTS: readonly LayoutMeta[] = [
  { id: "split-level", name: "Split-Level", kind: "team", approxBlocks: 150 },
  { id: "mansion", name: "The McMansion", kind: "team", approxBlocks: 160 },
  { id: "condo-tower", name: "Condo Tower", kind: "team", approxBlocks: 210 },
  { id: "townhomes", name: "Townhomes Row", kind: "team", approxBlocks: 155 },
  { id: "floating-lots", name: "Floating Lots", kind: "team", approxBlocks: 160 },
  { id: "club-gazebo", name: "Clubhouse Gazebo", kind: "team", approxBlocks: 135 },
  { id: "prepper-bunker", name: "Prepper Bunker", kind: "team", approxBlocks: 185 },
  { id: "garden-court", name: "Garden Court", kind: "team", approxBlocks: 150 },
  { id: "driveway-ramp", name: "Driveway Ramp", kind: "neutral", approxBlocks: 65 },
  { id: "garden-maze", name: "Garden Maze", kind: "neutral", approxBlocks: 35 },
  { id: "trampoline-park", name: "Bounce Yard", kind: "neutral", approxBlocks: 30 },
  { id: "pump-well", name: "Pump House Well", kind: "neutral", approxBlocks: 70 },
  { id: "sky-rocks", name: "Sky Rocks", kind: "neutral", approxBlocks: 30 },
  { id: "teeter-pile", name: "Junk Pile", kind: "neutral", approxBlocks: 35 },
  { id: "demolition-rig", name: "Demolition Rig", kind: "special", approxBlocks: 12 },
];

export const LAYOUT_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  LAYOUTS.map((l) => [l.id, l.name]),
);

export const LAYOUT_TEAM_IDS: readonly string[] = LAYOUTS.filter((l) => l.kind === "team").map(
  (l) => l.id,
);
export const LAYOUT_NEUTRAL_IDS: readonly string[] = LAYOUTS.filter(
  (l) => l.kind === "neutral",
).map((l) => l.id);
export const LAYOUT_CENTRAL_IDS: readonly string[] = [...LAYOUT_NEUTRAL_IDS, "demolition-rig"];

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

// SFX only: no music or ambience tracks exist in THE HOA.
export const SFX_IDS: readonly string[] = [
  "ui_click",
  "ui_pop",
  "turn_change",
  "countdown_beep",
  "countdown_tick",
  "powerup_get",
  "fence_up",
  "fence_break",
  "boing",
  "crowd_cheer",
  "round_win",
  "alarm",
  "flamingo_aim",
  "flamingo_fire",
  "flamingo_bounce",
  "flamingo_boom",
  "leafblower_aim",
  "leafblower_fire",
  "leafblower_boom",
  "boulder_aim",
  "boulder_fire",
  "boulder_hit",
  "citation_aim",
  "citation_fire",
  "citation_hit",
  "skyrocket_aim",
  "skyrocket_fire",
  "skyrocket_loop",
  "skyrocket_boom",
  "triples_aim",
  "triples_fire",
  "triples_split",
  "triples_hit",
  "granola_aim",
  "granola_fire",
  "granola_split",
  "granola_mini_boom",
  "granola_boom",
  "squirrel_aim",
  "squirrel_fire",
  "squirrel_hop",
  "squirrel_boom",
  "drone_aim",
  "drone_fire",
  "drone_drop",
  "drone_boom",
  "lawnchair_aim",
  "lawnchair_fire",
  "lawnchair_boom",
  "hail_impact",
  "demolition_boom",
  "break_thatch",
  "break_shrub",
  "break_wood",
  "break_brick",
  "break_concrete",
  "break_foam",
  "break_furniture",
  "neighbor_yell",
  "neighbor_happy",
  "neighbor_panic",
];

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

export interface StartSoloMsg {
  t: "start_solo";
}

export interface StartGameMsg {
  t: "start_game";
}

export interface ConfigMsg {
  t: "config";
  mode?: "bo3" | "bo5" | "infinite";
  stream?: boolean;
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

export type ClientMsg =
  | HelloMsg
  | JoinTeamMsg
  | RenameMsg
  | StartSoloMsg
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
  | LocalJoinMsg;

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
  stream: boolean;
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
  | "solowaiting"
  | "yourturn"
  | "trigger"
  | "mateturn"
  | "enemyturn"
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
  tutorialTitle?: string;
  tutorialText?: string;
  triggerHint?: boolean;
  canKamikaze?: boolean;
  tapPrompt?: { x: number; y: number } | null;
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

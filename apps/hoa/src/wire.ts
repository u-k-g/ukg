// Shared zero-dependency binary wire codec for THE HOA.
// Used identically by the browser screen host, phone controller (/play),
// Cloudflare Durable Object relay (worker/room-do.ts), and matches
// blood-server/wire_bin.blood byte-for-byte. All multi-byte fields are
// little-endian. Strings are UTF-8 length-prefixed (str8: u8, str16: u16LE).

import type {
  BannerInfo,
  ClientMsg,
  GameMode,
  LayoutSlot,
  LobbyMsg,
  LobbyPhase,
  MasterMsg,
  PlayerInfo,
  PongMsg,
  PreviewDir,
  ServerMsg,
  Team,
  TeamCharsHud,
  ViewId,
  ViewMsg,
} from "./protocol";

// ---------------------------------------------------------------------------
// Opcodes
// ---------------------------------------------------------------------------

// Hot gameplay & immediate control actions
export const OP_AIM = 0x01; // 10 B fixed: [op, flags, f32 angleDeg, f32 distance]
export const OP_TRIGGER = 0x02; // 1 B
export const OP_KAMIKAZE = 0x03; // 1 B
export const OP_START_GAME = 0x04; // 1 B
export const OP_START_PASS = 0x05; // 1 B
export const OP_NEXT_ROUND = 0x06; // 1 B
export const OP_RETURN_LOBBY = 0x07; // 1 B (maps to quit_match)
export const OP_PAUSE = 0x08; // 2 B: [op, u8 paused]
export const OP_JOIN_TEAM = 0x09; // 2 B: [op, i8 team]
export const OP_HUD = 0x0a; // 5 B: [op, f32 timer]
export const OP_PING = 0x0b; // 9 B: [op, f64 ts]
export const OP_PONG = 0x0c; // 9 B: [op, f64 ts]
export const OP_P2P_PING = 0x0d; // 9 B: [op, f64 ts]
export const OP_P2P_PONG = 0x0e; // 9 B: [op, f64 ts]
export const OP_MASTER = 0x0f; // 2 B: [op, u8 master]

// Variable-length control & state messages
export const OP_HELLO = 0x10;
export const OP_WELCOME = 0x11;
export const OP_RENAME = 0x12;
export const OP_CONFIG = 0x13; // 3 B fixed: [op, flags, mode]
export const OP_SET_WEAPONS = 0x14;
export const OP_SET_LAYOUTS = 0x15;
export const OP_PREVIEW_LAYOUT = 0x16; // 3 B fixed: [op, slot, dir]
export const OP_UI_PAGE = 0x17; // 2 B fixed: [op, page]
export const OP_LOBBY = 0x18;
export const OP_VIEW = 0x19;
export const OP_META = 0x1a;

// Transport / reliability / WebRTC signaling
export const OP_ATTACH = 0x20;
export const OP_CTRL_ACK = 0x21;
export const OP_CTRL_ENV = 0x22;
export const OP_RTC_SIGNAL = 0x23;

// Durable Object relay envelopes (WS only)
export const OP_RELAY_TO = 0x30;
export const OP_RELAY_FROM = 0x31;
export const OP_RELAY_ALL = 0x32;
export const OP_PEER_JOIN = 0x33;
export const OP_PEER_LEAVE = 0x34;
export const OP_INIT = 0x35;
export const OP_REPLACED = 0x36;
export const OP_REHELLO = 0x37;
export const OP_WAITING_HOST = 0x38;
export const OP_HOST_OFFLINE = 0x39;

// Fixed packet byte sizes
export const AIM_PACKET_BYTES = 10;
export const PING_PACKET_BYTES = 9;
export const HUD_PACKET_BYTES = 5;
export const CONFIG_PACKET_BYTES = 3;
export const PREVIEW_LAYOUT_PACKET_BYTES = 3;
export const UI_PAGE_PACKET_BYTES = 2;

// AIM flags
export const AIM_FLAG_TOUCH = 1;
export const AIM_FLAG_CANCELLED = 2;

// CONFIG flags
export const CFG_HAS_MODE = 1;
export const CFG_HAS_MIRROR = 2;
export const CFG_MIRROR_VAL = 4;
export const CFG_HAS_TUTORIAL = 8;
export const CFG_TUTORIAL_VAL = 16;
export const CFG_HAS_BLOOD = 32;
export const CFG_BLOOD_VAL = 64;

// SET_LAYOUTS flags
export const LAYOUT_FLAG_A = 1;
export const LAYOUT_FLAG_B = 2;
export const LAYOUT_FLAG_CENTRAL = 4;

// LOBBY flags
export const LOBBY_FLAG_MIRROR = 1;
export const LOBBY_FLAG_TUTORIAL = 2;
export const LOBBY_FLAG_CAN_START = 4;
export const LOBBY_FLAG_PAUSED = 8;
export const LOBBY_FLAG_PASS_PLAY = 16;
export const LOBBY_FLAG_BLOOD_MODE = 32;

// RTC signal kinds
export const RTC_SIG_START = 0;
export const RTC_SIG_OFFER = 1;
export const RTC_SIG_ANSWER = 2;
export const RTC_SIG_ICE = 3;
export const RTC_SIG_ICE_NULL = 4;

// layouts.bin magic "HOAL" and version
export const LAYOUTS_BIN_MAGIC_0 = 0x48; // 'H'
export const LAYOUTS_BIN_MAGIC_1 = 0x4f; // 'O'
export const LAYOUTS_BIN_MAGIC_2 = 0x41; // 'A'
export const LAYOUTS_BIN_MAGIC_3 = 0x4c; // 'L'
export const LAYOUTS_BIN_VERSION = 1;

// Enum tables matching blood-server/data.blood and json.blood
export const WIRE_MODES: readonly GameMode[] = ["bo3", "bo5", "infinite"];
export const WIRE_LOBBY_PHASES: readonly LobbyPhase[] = [
  "lobby",
  "playing",
  "roundEnd",
  "matchEnd",
];
export const WIRE_FRAME_PHASES = [
  "countdown",
  "aim",
  "flight",
  "settle",
  "roundEnd",
  "matchEnd",
  "lobby",
] as const;
export const WIRE_SLOTS: readonly LayoutSlot[] = ["teamA", "teamB", "central"];
export const WIRE_DIRS: readonly PreviewDir[] = ["right", "left", "up", "down"];
export const WIRE_UI_PAGES = ["lobby", "settings", "weapons", "structures"] as const;
export const WIRE_VIEWS: readonly ViewId[] = [
  "menu",
  "lobby",
  "settings",
  "weapons",
  "structures",
  "yourturn",
  "trigger",
  "waiting",
  "mateturn",
  "enemyturn",
  "spectator",
  "roundended",
  "gameended",
];
export const WIRE_MATERIALS: readonly string[] = [
  "thatch",
  "shrub",
  "furniture",
  "lumber",
  "brick",
  "concrete",
  "pumice",
  "granite",
  "foundation",
];
export const WIRE_LAYOUT_KINDS = ["team", "neutral", "special"] as const;

// ---------------------------------------------------------------------------
// Shared UTF-8 encoder/decoder and pre-allocated hot-path scratch buffers
// ---------------------------------------------------------------------------

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder();

// Zero-allocation scratch buffers for hot fixed-size packets.
// WebSocket.send() and RTCDataChannel.send() synchronously copy bytes.
const SCRATCH_AIM = new Uint8Array(AIM_PACKET_BYTES);
const SCRATCH_AIM_DV = new DataView(SCRATCH_AIM.buffer);

const SCRATCH_PING = new Uint8Array(PING_PACKET_BYTES);
const SCRATCH_PING_DV = new DataView(SCRATCH_PING.buffer);

const SCRATCH_1B = new Uint8Array(1);
const SCRATCH_2B = new Uint8Array(2);
const SCRATCH_3B = new Uint8Array(3);
const SCRATCH_HUD = new Uint8Array(HUD_PACKET_BYTES);
const SCRATCH_HUD_DV = new DataView(SCRATCH_HUD.buffer);

export function toBytes(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

// ---------------------------------------------------------------------------
// Low-level growable binary writer & bounds-checked reader
// ---------------------------------------------------------------------------

class BinWriter {
  buf: Uint8Array;
  dv: DataView;
  pos = 0;

  constructor(initial = 128) {
    this.buf = new Uint8Array(initial);
    this.dv = new DataView(this.buf.buffer);
  }

  private ensure(n: number): void {
    const need = this.pos + n;
    if (need <= this.buf.length) return;
    let cap = this.buf.length || 64;
    while (cap < need) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.dv = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  i8(v: number): void {
    this.ensure(1);
    this.dv.setInt8(this.pos++, v);
  }

  i16(v: number): void {
    this.ensure(2);
    this.dv.setInt16(this.pos, v, true);
    this.pos += 2;
  }

  u16(v: number): void {
    this.ensure(2);
    this.dv.setUint16(this.pos, v, true);
    this.pos += 2;
  }

  u32(v: number): void {
    this.ensure(4);
    this.dv.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }

  f32(v: number): void {
    this.ensure(4);
    this.dv.setFloat32(this.pos, v, true);
    this.pos += 4;
  }

  f64(v: number): void {
    this.ensure(8);
    this.dv.setFloat64(this.pos, v, true);
    this.pos += 8;
  }

  bytes(src: Uint8Array): void {
    if (src.length === 0) return;
    this.ensure(src.length);
    this.buf.set(src, this.pos);
    this.pos += src.length;
  }

  str8(s: string): void {
    const raw = utf8Enc.encode(s);
    const len = raw.length > 255 ? 255 : raw.length;
    this.u8(len);
    if (len > 0) {
      this.ensure(len);
      this.buf.set(raw.subarray(0, len), this.pos);
      this.pos += len;
    }
  }

  str16(s: string): void {
    const raw = utf8Enc.encode(s);
    const len = raw.length > 65535 ? 65535 : raw.length;
    this.u16(len);
    if (len > 0) {
      this.ensure(len);
      this.buf.set(raw.subarray(0, len), this.pos);
      this.pos += len;
    }
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

class BinReader {
  readonly buf: Uint8Array;
  readonly dv: DataView;
  pos = 0;

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get remaining(): number {
    return this.buf.byteLength - this.pos;
  }

  has(n: number): boolean {
    return this.pos + n <= this.buf.byteLength;
  }

  u8(): number {
    if (this.pos >= this.buf.byteLength) return 0;
    return this.buf[this.pos++]!;
  }

  i8(): number {
    if (!this.has(1)) return 0;
    return this.dv.getInt8(this.pos++);
  }

  i16(): number {
    if (!this.has(2)) return 0;
    const v = this.dv.getInt16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u16(): number {
    if (!this.has(2)) return 0;
    const v = this.dv.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32(): number {
    if (!this.has(4)) return 0;
    const v = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f32(): number {
    if (!this.has(4)) return 0;
    const v = this.dv.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f64(): number {
    if (!this.has(8)) return 0;
    const v = this.dv.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  str8(): string {
    const len = this.u8();
    if (len === 0 || !this.has(len)) return "";
    const out = utf8Dec.decode(this.buf.subarray(this.pos, this.pos + len));
    this.pos += len;
    return out;
  }

  str16(): string {
    const len = this.u16();
    if (len === 0 || !this.has(len)) return "";
    const out = utf8Dec.decode(this.buf.subarray(this.pos, this.pos + len));
    this.pos += len;
    return out;
  }

  rest(): Uint8Array {
    const out = this.buf.subarray(this.pos);
    this.pos = this.buf.byteLength;
    return out;
  }
}

function indexOfOr(list: readonly string[], val: string, fallback = 0): number {
  const i = list.indexOf(val);
  return i >= 0 ? i : fallback;
}

// ---------------------------------------------------------------------------
// Zero-allocation hot packet encoders
// ---------------------------------------------------------------------------

/** Encodes OP_AIM into a pre-allocated 10-byte scratch buffer (copy before storing!). */
export function encodeAimScratch(
  angleDeg: number,
  distance: number,
  touch: boolean,
  cancelled: boolean,
): Uint8Array {
  SCRATCH_AIM[0] = OP_AIM;
  SCRATCH_AIM[1] = (touch ? AIM_FLAG_TOUCH : 0) | (cancelled ? AIM_FLAG_CANCELLED : 0);
  SCRATCH_AIM_DV.setFloat32(2, Number.isFinite(angleDeg) ? angleDeg : 0, true);
  SCRATCH_AIM_DV.setFloat32(6, Number.isFinite(distance) ? distance : 0, true);
  return SCRATCH_AIM;
}

/** Encodes OP_AIM into a fresh 10-byte Uint8Array (safe to store/retain). */
export function encodeAim(
  angleDeg: number,
  distance: number,
  touch: boolean,
  cancelled: boolean,
): Uint8Array {
  const out = new Uint8Array(AIM_PACKET_BYTES);
  const dv = new DataView(out.buffer);
  out[0] = OP_AIM;
  out[1] = (touch ? AIM_FLAG_TOUCH : 0) | (cancelled ? AIM_FLAG_CANCELLED : 0);
  dv.setFloat32(2, Number.isFinite(angleDeg) ? angleDeg : 0, true);
  dv.setFloat32(6, Number.isFinite(distance) ? distance : 0, true);
  return out;
}

export function encodePingScratch(op: number, ts: number): Uint8Array {
  SCRATCH_PING[0] = op & 0xff;
  SCRATCH_PING_DV.setFloat64(1, Number.isFinite(ts) ? ts : 0, true);
  return SCRATCH_PING;
}

export function encodePing(op: number, ts: number): Uint8Array {
  const out = new Uint8Array(PING_PACKET_BYTES);
  const dv = new DataView(out.buffer);
  out[0] = op & 0xff;
  dv.setFloat64(1, Number.isFinite(ts) ? ts : 0, true);
  return out;
}

export function encodeOp1(op: number): Uint8Array {
  SCRATCH_1B[0] = op & 0xff;
  return SCRATCH_1B;
}

export function encodeOp1Copy(op: number): Uint8Array {
  return new Uint8Array([op & 0xff]);
}

export function encodeOpU8(op: number, val: number): Uint8Array {
  SCRATCH_2B[0] = op & 0xff;
  SCRATCH_2B[1] = val & 0xff;
  return SCRATCH_2B;
}

export function encodeHudScratch(timer: number): Uint8Array {
  SCRATCH_HUD[0] = OP_HUD;
  SCRATCH_HUD_DV.setFloat32(1, Number.isFinite(timer) ? timer : 0, true);
  return SCRATCH_HUD;
}

// ---------------------------------------------------------------------------
// Configure binary (for WASM hoa_configure_bin)
// ---------------------------------------------------------------------------

export function encodeConfigureBin(
  room: string,
  publicOrigin: string,
  lanOrigin: string,
): Uint8Array {
  const w = new BinWriter(96);
  w.str8(room);
  w.str8(publicOrigin);
  w.str8(lanOrigin);
  return w.finish();
}

// ---------------------------------------------------------------------------
// Client message encoder / decoder (phone/screen -> host / WASM)
// ---------------------------------------------------------------------------

export function encodeClientMsg(
  msg: ClientMsg | Record<string, unknown>,
  scratch = false,
): Uint8Array {
  const rec = msg as Record<string, unknown>;
  const t = typeof rec.t === "string" ? rec.t : "";
  switch (t) {
    case "aim": {
      const deg = Number(rec.degree ?? 0);
      const dist = Number(rec.distance ?? 0);
      const touch = Boolean(rec.touch);
      const cancelled = Boolean(rec.cancelled);
      return scratch
        ? encodeAimScratch(deg, dist, touch, cancelled)
        : encodeAim(deg, dist, touch, cancelled);
    }
    case "trigger":
      return scratch ? encodeOp1(OP_TRIGGER) : encodeOp1Copy(OP_TRIGGER);
    case "kamikaze":
      return scratch ? encodeOp1(OP_KAMIKAZE) : encodeOp1Copy(OP_KAMIKAZE);
    case "start_game":
      return scratch ? encodeOp1(OP_START_GAME) : encodeOp1Copy(OP_START_GAME);
    case "start_pass":
      return scratch ? encodeOp1(OP_START_PASS) : encodeOp1Copy(OP_START_PASS);
    case "next_round":
      return scratch ? encodeOp1(OP_NEXT_ROUND) : encodeOp1Copy(OP_NEXT_ROUND);
    case "quit_match":
      return scratch ? encodeOp1(OP_RETURN_LOBBY) : encodeOp1Copy(OP_RETURN_LOBBY);
    case "pause":
      return scratch
        ? encodeOpU8(OP_PAUSE, rec.paused ? 1 : 0)
        : new Uint8Array([OP_PAUSE, rec.paused ? 1 : 0]);
    case "join_team": {
      const team = rec.team === 0 ? 0 : rec.team === 1 ? 1 : -1;
      const b = team & 0xff;
      return scratch ? encodeOpU8(OP_JOIN_TEAM, b) : new Uint8Array([OP_JOIN_TEAM, b]);
    }
    case "ping": {
      const ts = Number(rec.ts ?? 0);
      return scratch ? encodePingScratch(OP_PING, ts) : encodePing(OP_PING, ts);
    }
    case "hello": {
      const w = new BinWriter(80);
      w.u8(OP_HELLO);
      w.u8(rec.role === "screen" ? 0 : 1);
      w.str8(typeof rec.room === "string" ? rec.room : "");
      w.str8(typeof rec.name === "string" ? rec.name : "");
      w.str8(typeof rec.clientKey === "string" ? rec.clientKey : "");
      return w.finish();
    }
    case "rename": {
      const w = new BinWriter(32);
      w.u8(OP_RENAME);
      w.str8(typeof rec.name === "string" ? rec.name : "");
      return w.finish();
    }
    case "config": {
      let flags = 0;
      let mode = 1; // bo5 default
      if (typeof rec.mode === "string") {
        flags |= CFG_HAS_MODE;
        mode = indexOfOr(WIRE_MODES, rec.mode, 1);
      }
      if (typeof rec.mirror === "boolean") {
        flags |= CFG_HAS_MIRROR | (rec.mirror ? CFG_MIRROR_VAL : 0);
      }
      if (typeof rec.tutorial === "boolean") {
        flags |= CFG_HAS_TUTORIAL | (rec.tutorial ? CFG_TUTORIAL_VAL : 0);
      }
      if (typeof rec.bloodMode === "boolean") {
        flags |= CFG_HAS_BLOOD | (rec.bloodMode ? CFG_BLOOD_VAL : 0);
      }
      if (scratch) {
        SCRATCH_3B[0] = OP_CONFIG;
        SCRATCH_3B[1] = flags;
        SCRATCH_3B[2] = mode;
        return SCRATCH_3B;
      }
      return new Uint8Array([OP_CONFIG, flags, mode]);
    }
    case "set_weapons": {
      const ids = Array.isArray(rec.ids) ? rec.ids : [];
      const count = Math.min(255, ids.length);
      const w = new BinWriter(2 + count * 12);
      w.u8(OP_SET_WEAPONS);
      w.u8(count);
      for (let i = 0; i < count; i++) {
        w.str8(typeof ids[i] === "string" ? (ids[i] as string) : "");
      }
      return w.finish();
    }
    case "set_layouts": {
      let flags = 0;
      const a = typeof rec.teamA === "string" ? rec.teamA : "";
      const b = typeof rec.teamB === "string" ? rec.teamB : "";
      const c = typeof rec.central === "string" ? rec.central : "";
      if (a) flags |= LAYOUT_FLAG_A;
      if (b) flags |= LAYOUT_FLAG_B;
      if (c) flags |= LAYOUT_FLAG_CENTRAL;
      const w = new BinWriter(64);
      w.u8(OP_SET_LAYOUTS);
      w.u8(flags);
      if (flags & LAYOUT_FLAG_A) w.str8(a);
      if (flags & LAYOUT_FLAG_B) w.str8(b);
      if (flags & LAYOUT_FLAG_CENTRAL) w.str8(c);
      return w.finish();
    }
    case "preview_layout": {
      const slot = indexOfOr(WIRE_SLOTS, typeof rec.slot === "string" ? rec.slot : "teamA", 0);
      const dir = indexOfOr(WIRE_DIRS, typeof rec.dir === "string" ? rec.dir : "right", 0);
      if (scratch) {
        SCRATCH_3B[0] = OP_PREVIEW_LAYOUT;
        SCRATCH_3B[1] = slot;
        SCRATCH_3B[2] = dir;
        return SCRATCH_3B;
      }
      return new Uint8Array([OP_PREVIEW_LAYOUT, slot, dir]);
    }
    case "ui_page": {
      const page = indexOfOr(WIRE_UI_PAGES, typeof rec.page === "string" ? rec.page : "lobby", 0);
      return scratch ? encodeOpU8(OP_UI_PAGE, page) : new Uint8Array([OP_UI_PAGE, page]);
    }
    case "__attach": {
      const w = new BinWriter(40);
      w.u8(OP_ATTACH);
      w.str8(typeof rec.clientKey === "string" ? rec.clientKey : "");
      return w.finish();
    }
    case "__ctrl_ack": {
      const w = new BinWriter(32);
      w.u8(OP_CTRL_ACK);
      w.str8(typeof rec.msgId === "string" ? rec.msgId : "");
      return w.finish();
    }
    default:
      return new Uint8Array(0);
  }
}

export function decodeClientMsg(bytes: Uint8Array): Record<string, unknown> | null {
  if (bytes.byteLength < 1) return null;
  const r = new BinReader(bytes);
  const op = r.u8();
  switch (op) {
    case OP_AIM: {
      if (bytes.byteLength < AIM_PACKET_BYTES) return null;
      const flags = r.u8();
      const degree = r.f32();
      const distance = r.f32();
      return {
        t: "aim",
        degree,
        distance,
        touch: (flags & AIM_FLAG_TOUCH) !== 0,
        cancelled: (flags & AIM_FLAG_CANCELLED) !== 0,
      };
    }
    case OP_TRIGGER:
      return { t: "trigger" };
    case OP_KAMIKAZE:
      return { t: "kamikaze" };
    case OP_START_GAME:
      return { t: "start_game" };
    case OP_START_PASS:
      return { t: "start_pass" };
    case OP_NEXT_ROUND:
      return { t: "next_round" };
    case OP_RETURN_LOBBY:
      return { t: "quit_match" };
    case OP_PAUSE:
      return { t: "pause", paused: r.u8() !== 0 };
    case OP_JOIN_TEAM: {
      const v = r.i8();
      return { t: "join_team", team: v === 0 ? 0 : v === 1 ? 1 : -1 };
    }
    case OP_PING: {
      if (bytes.byteLength < PING_PACKET_BYTES) return null;
      return { t: "ping", ts: r.f64() };
    }
    case OP_HELLO: {
      const role = r.u8() === 0 ? "screen" : "controller";
      const room = r.str8();
      const name = r.str8();
      const clientKey = r.str8();
      const out: Record<string, unknown> = { t: "hello", role };
      if (room) out.room = room;
      if (name) out.name = name;
      if (clientKey) out.clientKey = clientKey;
      return out;
    }
    case OP_RENAME:
      return { t: "rename", name: r.str8() };
    case OP_CONFIG: {
      const flags = r.u8();
      const modeCode = r.u8();
      const out: Record<string, unknown> = { t: "config" };
      if (flags & CFG_HAS_MODE) out.mode = WIRE_MODES[modeCode] ?? "bo5";
      if (flags & CFG_HAS_MIRROR) out.mirror = (flags & CFG_MIRROR_VAL) !== 0;
      if (flags & CFG_HAS_TUTORIAL) out.tutorial = (flags & CFG_TUTORIAL_VAL) !== 0;
      if (flags & CFG_HAS_BLOOD) out.bloodMode = (flags & CFG_BLOOD_VAL) !== 0;
      return out;
    }
    case OP_SET_WEAPONS: {
      const count = r.u8();
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const s = r.str8();
        if (s) ids.push(s);
      }
      return { t: "set_weapons", ids };
    }
    case OP_SET_LAYOUTS: {
      const flags = r.u8();
      const out: Record<string, unknown> = { t: "set_layouts" };
      if (flags & LAYOUT_FLAG_A) out.teamA = r.str8();
      if (flags & LAYOUT_FLAG_B) out.teamB = r.str8();
      if (flags & LAYOUT_FLAG_CENTRAL) out.central = r.str8();
      return out;
    }
    case OP_PREVIEW_LAYOUT: {
      const slot = WIRE_SLOTS[r.u8()] ?? "teamA";
      const dir = WIRE_DIRS[r.u8()] ?? "right";
      return { t: "preview_layout", slot, dir };
    }
    case OP_UI_PAGE:
      return { t: "ui_page", page: WIRE_UI_PAGES[r.u8()] ?? "lobby" };
    case OP_ATTACH:
      return { t: "__attach", clientKey: r.str8() };
    case OP_CTRL_ACK:
      return { t: "__ctrl_ack", msgId: r.str8() };
    case OP_CTRL_ENV: {
      const msgId = r.str8();
      const inner = r.rest();
      const decoded = decodeClientMsg(inner);
      if (!decoded) return null;
      decoded.msgId = msgId;
      return decoded;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Reliable ctrl envelope helpers
// ---------------------------------------------------------------------------

export function encodeCtrlEnvelope(msgId: string, inner: Uint8Array): Uint8Array {
  const idBytes = utf8Enc.encode(msgId);
  const idLen = idBytes.length > 255 ? 255 : idBytes.length;
  const out = new Uint8Array(2 + idLen + inner.byteLength);
  out[0] = OP_CTRL_ENV;
  out[1] = idLen;
  if (idLen > 0) out.set(idBytes.subarray(0, idLen), 2);
  if (inner.byteLength > 0) out.set(inner, 2 + idLen);
  return out;
}

export function decodeCtrlEnvelope(bytes: Uint8Array): { msgId: string; inner: Uint8Array } | null {
  if (bytes.byteLength < 2 || bytes[0] !== OP_CTRL_ENV) return null;
  const idLen = bytes[1]!;
  if (bytes.byteLength < 2 + idLen) return null;
  const msgId = utf8Dec.decode(bytes.subarray(2, 2 + idLen));
  return { msgId, inner: bytes.subarray(2 + idLen) };
}

export function encodeCtrlAck(msgId: string): Uint8Array {
  const w = new BinWriter(32);
  w.u8(OP_CTRL_ACK);
  w.str8(msgId);
  return w.finish();
}

export function encodeAttach(clientKey: string): Uint8Array {
  const w = new BinWriter(40);
  w.u8(OP_ATTACH);
  w.str8(clientKey);
  return w.finish();
}

// ---------------------------------------------------------------------------
// Server message encoders / decoders (host / WASM -> phone controller)
// ---------------------------------------------------------------------------

export function encodeLobbyBin(lobby: LobbyMsg): Uint8Array {
  const w = new BinWriter(256);
  w.u8(OP_LOBBY);
  w.u8(indexOfOr(WIRE_LOBBY_PHASES, lobby.phase, 0));
  w.u8(indexOfOr(WIRE_MODES, lobby.mode, 1));
  const flags =
    (lobby.mirror ? LOBBY_FLAG_MIRROR : 0) |
    (lobby.tutorial ? LOBBY_FLAG_TUTORIAL : 0) |
    (lobby.canStart ? LOBBY_FLAG_CAN_START : 0) |
    (lobby.paused ? LOBBY_FLAG_PAUSED : 0) |
    (lobby.passPlay ? LOBBY_FLAG_PASS_PLAY : 0) |
    (lobby.bloodMode ? LOBBY_FLAG_BLOOD_MODE : 0);
  w.u8(flags);
  const ps =
    lobby.previewSlot === "teamA"
      ? 1
      : lobby.previewSlot === "teamB"
        ? 2
        : lobby.previewSlot === "central"
          ? 3
          : 0;
  w.u8(ps);
  w.u16(Math.max(0, Math.min(65535, Math.trunc(lobby.scoreA || 0))));
  w.u16(Math.max(0, Math.min(65535, Math.trunc(lobby.scoreB || 0))));
  w.str8(lobby.room || "");
  w.str8(lobby.masterId || "");
  w.str8(lobby.layouts?.teamA || "");
  w.str8(lobby.layouts?.teamB || "");
  w.str8(lobby.layouts?.central || "");
  w.str8(lobby.publicOrigin || "");
  w.str8(lobby.lanOrigin || "");
  w.str8(lobby.joinPath || "");
  const weapons = Array.isArray(lobby.weapons) ? lobby.weapons : [];
  const wc = Math.min(255, weapons.length);
  w.u8(wc);
  for (let i = 0; i < wc; i++) w.str8(weapons[i] || "");
  const players = Array.isArray(lobby.players) ? lobby.players : [];
  const pc = Math.min(255, players.length);
  w.u8(pc);
  for (let i = 0; i < pc; i++) {
    const p = players[i]!;
    w.str8(p.id || "");
    w.str8(p.name || "");
    w.i8(p.team === 0 ? 0 : p.team === 1 ? 1 : -1);
    w.u8(p.ai ? 1 : 0);
    w.str8(p.color || "");
  }
  return w.finish();
}

export function decodeLobbyBin(bytes: Uint8Array): LobbyMsg | null {
  if (bytes.byteLength < 7 || bytes[0] !== OP_LOBBY) return null;
  const r = new BinReader(bytes);
  r.u8(); // op
  const phase = WIRE_LOBBY_PHASES[r.u8()] ?? "lobby";
  const mode = WIRE_MODES[r.u8()] ?? "bo5";
  const flags = r.u8();
  const ps = r.u8();
  const previewSlot: LayoutSlot | null =
    ps === 1 ? "teamA" : ps === 2 ? "teamB" : ps === 3 ? "central" : null;
  const scoreA = r.u16();
  const scoreB = r.u16();
  const room = r.str8();
  const masterId = r.str8();
  const teamA = r.str8();
  const teamB = r.str8();
  const central = r.str8();
  const publicOrigin = r.str8();
  const lanOrigin = r.str8();
  const joinPath = r.str8();
  const wc = r.u8();
  const weapons: string[] = [];
  for (let i = 0; i < wc; i++) weapons.push(r.str8());
  const pc = r.u8();
  const players: PlayerInfo[] = [];
  for (let i = 0; i < pc; i++) {
    const id = r.str8();
    const name = r.str8();
    const teamRaw = r.i8();
    const team: Team | -1 = teamRaw === 0 ? 0 : teamRaw === 1 ? 1 : -1;
    const pflags = r.u8();
    const color = r.str8();
    players.push({ id, name, team, color, ai: (pflags & 1) !== 0 });
  }
  return {
    t: "lobby",
    phase,
    room,
    mode,
    mirror: (flags & LOBBY_FLAG_MIRROR) !== 0,
    tutorial: (flags & LOBBY_FLAG_TUTORIAL) !== 0,
    masterId,
    players,
    weapons,
    layouts: { teamA, teamB, central },
    previewSlot,
    canStart: (flags & LOBBY_FLAG_CAN_START) !== 0,
    scoreA,
    scoreB,
    publicOrigin,
    lanOrigin,
    joinPath,
    paused: (flags & LOBBY_FLAG_PAUSED) !== 0,
    passPlay: (flags & LOBBY_FLAG_PASS_PLAY) !== 0,
    bloodMode: (flags & LOBBY_FLAG_BLOOD_MODE) !== 0,
  };
}

export function encodeViewBin(view: ViewMsg): Uint8Array {
  const w = new BinWriter(128);
  w.u8(OP_VIEW);
  w.u8(indexOfOr(WIRE_VIEWS, view.view, 1));
  const team = view.team === 0 ? 0 : view.team === 1 ? 1 : -1;
  w.i8(team);
  w.u8((view.canKamikaze ? 1 : 0) | (view.paused ? 2 : 0));
  w.i16(Math.max(-32768, Math.min(32767, Math.trunc(view.timer ?? 0))));
  w.u16(Math.max(0, Math.min(65535, Math.trunc(view.scoreA ?? 0))));
  w.u16(Math.max(0, Math.min(65535, Math.trunc(view.scoreB ?? 0))));
  w.u16(Math.max(0, Math.min(65535, Math.trunc(view.progression ?? 0))));
  w.str8(view.nickname || "");
  w.str8(view.weaponId || "");
  w.str8(view.weaponName || "");
  w.str16(view.weaponDesc || "");
  w.str8(view.winnerText || "");
  w.str8(view.tutorialTitle || "");
  w.str16(view.tutorialText || "");
  return w.finish();
}

export function decodeViewBin(bytes: Uint8Array): ViewMsg | null {
  if (bytes.byteLength < 12 || bytes[0] !== OP_VIEW) return null;
  const r = new BinReader(bytes);
  r.u8(); // op
  const view = WIRE_VIEWS[r.u8()] ?? "lobby";
  const teamRaw = r.i8();
  const team: Team | -1 = teamRaw === 0 ? 0 : teamRaw === 1 ? 1 : -1;
  const flags = r.u8();
  const timer = r.i16();
  const scoreA = r.u16();
  const scoreB = r.u16();
  const progression = r.u16();
  const nickname = r.str8();
  const weaponId = r.str8();
  const weaponName = r.str8();
  const weaponDesc = r.str16();
  const winnerText = r.str8();
  const tutorialTitle = r.str8();
  const tutorialText = r.str16();
  return {
    t: "view",
    view,
    nickname,
    team,
    weaponId,
    weaponName,
    weaponDesc,
    canKamikaze: (flags & 1) !== 0,
    timer,
    scoreA,
    scoreB,
    paused: (flags & 2) !== 0,
    winnerText,
    tutorialTitle,
    tutorialText,
    progression,
  };
}

export interface DecodedMeta {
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
  sounds: unknown[][];
}

export function decodeMetaBin(bytes: Uint8Array): DecodedMeta | null {
  if (bytes.byteLength < 19 || bytes[0] !== OP_META) return null;
  const r = new BinReader(bytes);
  r.u8(); // op
  const metaRev = r.u32();
  const lobbyRev = r.u32();
  const phaseCode = r.u8();
  const modeCode = r.u8();
  const flags = r.u8();
  const activeTeamRaw = r.i8();
  const round = r.u16();
  const scoreA = r.u16();
  const scoreB = r.u16();
  const seriesTarget = r.u8();
  const room = r.str8();
  const activePlayerName = r.str8();
  const activeCharId = r.str8();
  const weaponId = r.str8();
  const weaponName = r.str8();
  const tutorialTitle = r.str8();
  const tutorialText = r.str16();
  const bannerTitle = r.str8();
  const bannerSub = r.str8();
  const bannerKind = r.str8();
  const teamCount = r.u8();
  const teams: TeamCharsHud[] = [];
  for (let i = 0; i < teamCount; i++) {
    const tIdx = r.u8() === 1 ? 1 : 0;
    const playerName = r.str8();
    const layout = r.str8();
    const aliveCount = r.u8();
    const charCount = r.u8();
    const chars: Array<{ charId: string; alive: boolean; active: boolean }> = [];
    for (let j = 0; j < charCount; j++) {
      const charId = r.str8();
      const cflags = r.u8();
      chars.push({
        charId,
        alive: (cflags & 1) !== 0,
        active: (cflags & 2) !== 0,
      });
    }
    teams.push({
      team: tIdx as Team,
      playerName,
      layout,
      aliveCount,
      chars,
    });
  }
  const soundCount = r.u8();
  const sounds: unknown[][] = [];
  for (let i = 0; i < soundCount; i++) {
    const id = r.str8();
    const gain = r.f32();
    const rate = r.f32();
    sounds.push([id, gain, rate]);
  }
  return {
    metaRev,
    lobbyRev,
    phase: WIRE_FRAME_PHASES[phaseCode] ?? "lobby",
    room,
    round,
    mode: WIRE_MODES[modeCode] ?? "bo5",
    scoreA,
    scoreB,
    seriesTarget,
    activeTeam: activeTeamRaw >= 0 ? activeTeamRaw : 0,
    activePlayerName,
    activeCharId,
    weaponId,
    weaponName,
    sidesFlipped: (flags & 1) !== 0,
    paused: (flags & 2) !== 0,
    passPlay: (flags & 4) !== 0,
    canKamikaze: (flags & 8) !== 0,
    tutorialTitle,
    tutorialText,
    banner: bannerTitle ? { title: bannerTitle, sub: bannerSub, kind: bannerKind } : null,
    teams,
    sounds,
  };
}

export function encodeServerMsg(
  msg: ServerMsg | Record<string, unknown>,
  scratch = false,
): Uint8Array {
  const rec = msg as Record<string, unknown>;
  const t = typeof rec.t === "string" ? rec.t : "";
  switch (t) {
    case "welcome": {
      const w = new BinWriter(64);
      w.u8(OP_WELCOME);
      w.u8(rec.role === "screen" ? 0 : 1);
      w.u8(rec.master ? 1 : 0);
      w.str8(typeof rec.id === "string" ? rec.id : "");
      w.str8(typeof rec.room === "string" ? rec.room : "");
      return w.finish();
    }
    case "master":
      return scratch
        ? encodeOpU8(OP_MASTER, rec.master ? 1 : 0)
        : new Uint8Array([OP_MASTER, rec.master ? 1 : 0]);
    case "hud": {
      const timer = Number(rec.timer ?? 0);
      if (scratch) return encodeHudScratch(timer);
      const out = new Uint8Array(HUD_PACKET_BYTES);
      out[0] = OP_HUD;
      new DataView(out.buffer).setFloat32(1, Number.isFinite(timer) ? timer : 0, true);
      return out;
    }
    case "pong": {
      const ts = Number(rec.ts ?? 0);
      return scratch ? encodePingScratch(OP_PONG, ts) : encodePing(OP_PONG, ts);
    }
    case "lobby":
      return encodeLobbyBin(rec as unknown as LobbyMsg);
    case "view":
      return encodeViewBin(rec as unknown as ViewMsg);
    case "__ctrl_ack":
      return encodeCtrlAck(typeof rec.msgId === "string" ? rec.msgId : "");
    default:
      return new Uint8Array(0);
  }
}

export function decodeServerMsg(bytes: Uint8Array): Record<string, unknown> | null {
  if (bytes.byteLength < 1) return null;
  const op = bytes[0]!;
  switch (op) {
    case OP_WELCOME: {
      const r = new BinReader(bytes);
      r.u8();
      const role = r.u8() === 0 ? "screen" : "controller";
      const master = r.u8() !== 0;
      const id = r.str8();
      const room = r.str8();
      return { t: "welcome", id, role, room, master };
    }
    case OP_MASTER:
      return { t: "master", master: (bytes[1] ?? 0) !== 0 };
    case OP_HUD: {
      if (bytes.byteLength < HUD_PACKET_BYTES) return null;
      const timer = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(
        1,
        true,
      );
      return { t: "hud", timer };
    }
    case OP_PONG: {
      if (bytes.byteLength < PING_PACKET_BYTES) return null;
      const ts = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(1, true);
      return { t: "pong", ts } satisfies PongMsg;
    }
    case OP_LOBBY:
      return decodeLobbyBin(bytes) as unknown as Record<string, unknown> | null;
    case OP_VIEW:
      return decodeViewBin(bytes) as unknown as Record<string, unknown> | null;
    case OP_CTRL_ACK: {
      const r = new BinReader(bytes);
      r.u8();
      return { t: "__ctrl_ack", msgId: r.str8() };
    }
    case OP_REHELLO:
      return { t: "__rehello" };
    case OP_WAITING_HOST:
      return { t: "__waiting_host" };
    case OP_HOST_OFFLINE:
      return { t: "__host_offline" };
    default:
      return null;
  }
}

export function isMasterMsg(
  msg: Record<string, unknown>,
): msg is MasterMsg & Record<string, unknown> {
  return msg.t === "master";
}

// ---------------------------------------------------------------------------
// WebRTC signaling binary codec (zero JSON even for SDP & ICE candidates)
// ---------------------------------------------------------------------------

export function encodeRtcStart(): Uint8Array {
  return new Uint8Array([OP_RTC_SIGNAL, RTC_SIG_START]);
}

export function encodeRtcSignal(sig: Record<string, unknown>): Uint8Array {
  const t = typeof sig.t === "string" ? sig.t : "";
  if (t === "rtc-start") return encodeRtcStart();
  if (t === "rtc-offer" || t === "rtc-answer") {
    const sdp = typeof sig.sdp === "string" ? sig.sdp : "";
    const w = new BinWriter(4 + sdp.length);
    w.u8(OP_RTC_SIGNAL);
    w.u8(t === "rtc-offer" ? RTC_SIG_OFFER : RTC_SIG_ANSWER);
    w.str16(sdp);
    return w.finish();
  }
  if (t === "rtc-ice") {
    const cand = sig.candidate;
    if (!cand || typeof cand !== "object") {
      return new Uint8Array([OP_RTC_SIGNAL, RTC_SIG_ICE_NULL]);
    }
    const c = cand as RTCIceCandidateInit;
    const candidateStr = typeof c.candidate === "string" ? c.candidate : "";
    const sdpMid = typeof c.sdpMid === "string" ? c.sdpMid : "";
    const sdpMLineIndex =
      typeof c.sdpMLineIndex === "number" && Number.isFinite(c.sdpMLineIndex)
        ? Math.trunc(c.sdpMLineIndex)
        : -1;
    const usernameFragment = typeof c.usernameFragment === "string" ? c.usernameFragment : "";
    const w = new BinWriter(8 + candidateStr.length + sdpMid.length + usernameFragment.length);
    w.u8(OP_RTC_SIGNAL);
    w.u8(RTC_SIG_ICE);
    w.str16(candidateStr);
    w.str8(sdpMid);
    w.i16(sdpMLineIndex);
    w.str8(usernameFragment);
    return w.finish();
  }
  return new Uint8Array(0);
}

export function decodeRtcSignal(bytes: Uint8Array): Record<string, unknown> | null {
  if (bytes.byteLength < 2 || bytes[0] !== OP_RTC_SIGNAL) return null;
  const r = new BinReader(bytes);
  r.u8(); // op
  const kind = r.u8();
  if (kind === RTC_SIG_START) return { t: "rtc-start" };
  if (kind === RTC_SIG_OFFER) return { t: "rtc-offer", sdp: r.str16() };
  if (kind === RTC_SIG_ANSWER) return { t: "rtc-answer", sdp: r.str16() };
  if (kind === RTC_SIG_ICE_NULL) return { t: "rtc-ice", candidate: null };
  if (kind === RTC_SIG_ICE) {
    const candidate = r.str16();
    const sdpMid = r.str8();
    const mline = r.i16();
    const ufrag = r.str8();
    const init: RTCIceCandidateInit = {
      candidate,
      sdpMid: sdpMid || null,
      sdpMLineIndex: mline >= 0 ? mline : null,
    };
    if (ufrag) init.usernameFragment = ufrag;
    return { t: "rtc-ice", candidate: init };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Durable Object binary relay envelope helpers
// ---------------------------------------------------------------------------

export function encodeRelayWithId(op: number, id: string, inner: Uint8Array): Uint8Array {
  const idBytes = utf8Enc.encode(id);
  const idLen = idBytes.length > 255 ? 255 : idBytes.length;
  const out = new Uint8Array(2 + idLen + inner.byteLength);
  out[0] = op & 0xff;
  out[1] = idLen;
  if (idLen > 0) out.set(idBytes.subarray(0, idLen), 2);
  if (inner.byteLength > 0) out.set(inner, 2 + idLen);
  return out;
}

export function decodeRelayWithId(bytes: Uint8Array): { id: string; inner: Uint8Array } | null {
  if (bytes.byteLength < 2) return null;
  const idLen = bytes[1]!;
  if (bytes.byteLength < 2 + idLen) return null;
  const id = utf8Dec.decode(bytes.subarray(2, 2 + idLen));
  return { id, inner: bytes.subarray(2 + idLen) };
}

export function encodeRelayAll(inner: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + inner.byteLength);
  out[0] = OP_RELAY_ALL;
  if (inner.byteLength > 0) out.set(inner, 1);
  return out;
}

export function encodeRelayTo(toId: string, inner: Uint8Array): Uint8Array {
  return encodeRelayWithId(OP_RELAY_TO, toId, inner);
}

export function encodeRelayFrom(fromId: string, inner: Uint8Array): Uint8Array {
  return encodeRelayWithId(OP_RELAY_FROM, fromId, inner);
}

export function encodePeerEvent(op: number, id: string): Uint8Array {
  const w = new BinWriter(24);
  w.u8(op);
  w.str8(id);
  return w.finish();
}

export function decodePeerEvent(bytes: Uint8Array): string {
  if (bytes.byteLength < 2) return "";
  const idLen = bytes[1]!;
  if (bytes.byteLength < 2 + idLen) return "";
  return utf8Dec.decode(bytes.subarray(2, 2 + idLen));
}

export function encodeDoInit(room: string, controllers: readonly string[]): Uint8Array {
  const w = new BinWriter(16 + room.length + controllers.length * 16);
  w.u8(OP_INIT);
  w.str8(room);
  const count = Math.min(65535, controllers.length);
  w.u16(count);
  for (let i = 0; i < count; i++) w.str8(controllers[i]!);
  return w.finish();
}

export function decodeDoInit(bytes: Uint8Array): { room: string; controllers: string[] } | null {
  if (bytes.byteLength < 4 || bytes[0] !== OP_INIT) return null;
  const r = new BinReader(bytes);
  r.u8();
  const room = r.str8();
  const count = r.u16();
  const controllers: string[] = [];
  for (let i = 0; i < count; i++) controllers.push(r.str8());
  return { room, controllers };
}

// ---------------------------------------------------------------------------
// Binary layouts.bin decoder (shared by PreviewLoader)
// ---------------------------------------------------------------------------

export interface DecodedLayoutBlock {
  mat: string;
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
  fixedToGround: boolean;
  collideGroup: number;
}

export interface DecodedLayoutSpawn {
  x: number;
  y: number;
  chars: string[];
}

export interface DecodedLayout {
  id: string;
  name: string;
  kind: "team" | "neutral" | "special";
  blockCount: number;
  blocks: DecodedLayoutBlock[];
  spawnPoints: DecodedLayoutSpawn[];
}

export interface DecodedLayoutsBundle {
  index: { team: string[]; neutral: string[]; special: string[] };
  layouts: DecodedLayout[];
}

export function decodeLayoutsBin(bytes: Uint8Array): DecodedLayoutsBundle | null {
  if (bytes.byteLength < 12) return null;
  if (
    bytes[0] !== LAYOUTS_BIN_MAGIC_0 ||
    bytes[1] !== LAYOUTS_BIN_MAGIC_1 ||
    bytes[2] !== LAYOUTS_BIN_MAGIC_2 ||
    bytes[3] !== LAYOUTS_BIN_MAGIC_3
  ) {
    return null;
  }
  const r = new BinReader(bytes);
  r.pos = 4;
  const version = r.u16();
  if (version !== LAYOUTS_BIN_VERSION) return null;
  const count = r.u16();
  r.u32(); // reserved

  const index = { team: [] as string[], neutral: [] as string[], special: [] as string[] };
  const layouts: DecodedLayout[] = [];

  for (let i = 0; i < count; i++) {
    const id = r.str8();
    const name = r.str8();
    const kindCode = r.u8();
    const kind = WIRE_LAYOUT_KINDS[kindCode] ?? "team";
    const blockCount = r.u16();
    const flags = r.u8();
    const numBlocks = r.u16();
    const blocks: DecodedLayoutBlock[] = [];
    for (let bi = 0; bi < numBlocks; bi++) {
      const matIdx = r.u8();
      const bflags = r.u8();
      const collideGroup = r.u16();
      const x = r.f32();
      const y = r.f32();
      const w = r.f32();
      const h = r.f32();
      const angle = r.f32();
      blocks.push({
        mat: WIRE_MATERIALS[matIdx] ?? "thatch",
        x,
        y,
        w,
        h,
        angle,
        fixedToGround: (bflags & 1) !== 0,
        collideGroup,
      });
    }
    const numSpawns = r.u8();
    const spawnPoints: DecodedLayoutSpawn[] = [];
    for (let si = 0; si < numSpawns; si++) {
      const x = r.f32();
      const y = r.f32();
      const numChars = r.u8();
      const chars: string[] = [];
      for (let ci = 0; ci < numChars; ci++) chars.push(r.str8());
      spawnPoints.push({ x, y, chars });
    }
    const numShield = r.u8();
    r.pos += numShield * 12; // skip 3 * f32 per anchor
    if (flags & 1) r.pos += 16; // skip trampoline 4 * f32
    const numCrates = r.u8();
    for (let ci = 0; ci < numCrates; ci++) {
      r.pos += 8; // x, y
      const numLoot = r.u8();
      for (let li = 0; li < numLoot; li++) r.str8();
    }
    if (flags & 2) r.pos += 12; // skip rig 3 * f32

    index[kind].push(id);
    layouts.push({ id, name, kind, blockCount, blocks, spawnPoints });
  }

  return { index, layouts };
}

// Typed wrapper around game-core.wasm (THE HOA pure Blood core compiled to wasm32).
// All wasm exports use f64 for pointers/lengths/handles so JS sees plain Numbers.

import { DEFAULT_WASM_URL } from "./asset-urls";
import { encodeConfigureBin } from "./wire";

export const FRAME_VERSION = 1;
export const FRAME_HEADER_FLOATS = 32;
export const BODY_STRIDE = 11;
export const CHAR_STRIDE = 8;
export const BULLET_STRIDE = 7;
export const FX_STRIDE = 5;
export const TRAJ_STRIDE = 2;

export const FRAME_H_VERSION = 0;
export const FRAME_H_META_REV = 1;
export const FRAME_H_LOBBY_REV = 2;
export const FRAME_H_BODY_COUNT = 3;
export const FRAME_H_CHAR_COUNT = 4;
export const FRAME_H_BULLET_COUNT = 5;
export const FRAME_H_FX_COUNT = 6;
export const FRAME_H_TRAJ_COUNT = 7;
export const FRAME_H_TIMER = 8;
export const FRAME_H_COUNTDOWN = 9;
export const FRAME_H_PHASE_CODE = 10;
export const FRAME_H_ACTIVE_TEAM = 11;
export const FRAME_H_FLAGS = 12;
export const FRAME_H_CAM_MODE = 13;
export const FRAME_H_CAM_X = 14;
export const FRAME_H_CAM_Y = 15;
export const FRAME_H_CAM_ZOOM = 16;
export const FRAME_H_CAM_SHAKE = 17;
export const FRAME_H_AIM_X = 18;
export const FRAME_H_AIM_Y = 19;
export const FRAME_H_AIM_ANGLE = 20;
export const FRAME_H_AIM_POWER = 21;
export const FRAME_H_TAP_PROMPT_X = 22;
export const FRAME_H_TAP_PROMPT_Y = 23;
export const FRAME_H_TAP_PROMPT_COUNT = 24;
export const FRAME_H_BODY_MOVE_SEQ = 25;
export const FRAME_H_HAZARD_X = 26;
export const FRAME_H_HAZARD_Y = 27;
export const FRAME_H_HAZARD_TURNS = 28;
export const FRAME_H_SCORE_A = 29;
export const FRAME_H_SCORE_B = 30;
export const FRAME_H_ROUND = 31;

export const FRAME_PHASE_COUNTDOWN = 0;
export const FRAME_PHASE_AIM = 1;
export const FRAME_PHASE_FLIGHT = 2;
export const FRAME_PHASE_SETTLE = 3;
export const FRAME_PHASE_ROUND_END = 4;
export const FRAME_PHASE_MATCH_END = 5;
export const FRAME_PHASE_LOBBY = 6;

export const FRAME_PHASE_NAMES = [
  "countdown",
  "aim",
  "flight",
  "settle",
  "roundEnd",
  "matchEnd",
  "lobby",
] as const;

export const FRAME_CAM_GLOBAL = 0;
export const FRAME_CAM_TARGET = 1;
export const FRAME_CAM_FOLLOW = 2;
export const FRAME_CAM_BLAST = 3;

export const FRAME_CAM_NAMES = ["global", "target", "follow", "blast"] as const;

export const FRAME_FLAG_PAUSED = 1;
export const FRAME_FLAG_PASS_PLAY = 2;
export const FRAME_FLAG_SIDES_FLIPPED = 4;
export const FRAME_FLAG_TRIGGER_HINT = 8;
export const FRAME_FLAG_CAN_KAMIKAZE = 16;
export const FRAME_FLAG_CAM_PIP = 32;
export const FRAME_FLAG_AIM_VISIBLE = 64;
export const FRAME_FLAG_HAS_TAP_PROMPT = 128;
export const FRAME_FLAG_HAS_SOUND_EVENTS = 256;
export const FRAME_FLAG_HAS_HAZARD_TURNS = 512;

export interface GameCoreConfig {
  room: string;
  publicOrigin: string;
  lanOrigin: string;
}

export interface GameCoreEngine {
  configure(cfg: GameCoreConfig): void;
  configureBin?(bytes: Uint8Array): void;
  loadLayouts(bundle: Record<string, string>): number;
  loadLayoutsBin?(bytes: Uint8Array): number;
  tick(steps: number): void;
  onMessage(playerId: string, msgJson: string): string;
  onMsgBin?(playerId: string, msgBytes: Uint8Array): boolean;
  addPlayer(id: string, name: string): void;
  removePlayer(id: string): void;
  lobbyJson(): string;
  lobbyBin?(): Uint8Array;
  viewJson(playerId: string): string;
  viewBin?(playerId: string): Uint8Array;
  snapshotJson(): string; // drains fx & sounds in core — call ONCE per frame!
  frameBin?(): Float32Array; // zero-copy f32 view over WASM out buffer; drains fx
  metaJson?(): string; // compact metadata JSON; drains sounds
  metaBin?(): Uint8Array; // compact binary metadata + drained sounds
}

interface WasmExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (size: number, align: number) => number;
  blood_free: (ptr: number, size: number, align: number) => void;
  hoa_create: (seed: number) => number;
  hoa_destroy: (h: number) => number;
  hoa_configure: (h: number, ptr: number, len: number) => number;
  hoa_configure_bin?: (h: number, ptr: number, len: number) => number;
  hoa_load_layouts: (h: number, ptr: number, len: number) => number;
  hoa_load_layouts_bin?: (h: number, ptr: number, len: number) => number;
  hoa_tick: (h: number, steps: number) => void;
  hoa_on_message: (
    h: number,
    pidPtr: number,
    pidLen: number,
    msgPtr: number,
    msgLen: number,
  ) => number;
  hoa_on_msg_bin?: (
    h: number,
    pidPtr: number,
    pidLen: number,
    msgPtr: number,
    msgLen: number,
  ) => number;
  hoa_add_player: (
    h: number,
    idPtr: number,
    idLen: number,
    namePtr: number,
    nameLen: number,
  ) => number;
  hoa_remove_player: (h: number, idPtr: number, idLen: number) => number;
  hoa_lobby_json: (h: number) => number;
  hoa_lobby_bin?: (h: number) => number;
  hoa_view_json: (h: number, pidPtr: number, pidLen: number) => number;
  hoa_view_bin?: (h: number, pidPtr: number, pidLen: number) => number;
  hoa_snapshot_json: (h: number) => number;
  hoa_frame_bin?: (h: number) => number;
  hoa_meta_json?: (h: number) => number;
  hoa_meta_bin?: (h: number) => number;
  hoa_out_ptr: () => number;
  hoa_out_len: () => number;
}

const REQUIRED_EXPORTS = [
  "memory",
  "blood_alloc",
  "blood_free",
  "hoa_create",
  "hoa_destroy",
  "hoa_configure",
  "hoa_load_layouts",
  "hoa_tick",
  "hoa_on_message",
  "hoa_add_player",
  "hoa_remove_player",
  "hoa_lobby_json",
  "hoa_view_json",
  "hoa_snapshot_json",
  "hoa_out_ptr",
  "hoa_out_len",
] as const;

function validateExports(exports: Record<string, unknown>): WasmExports {
  for (const name of REQUIRED_EXPORTS) {
    if (name === "memory") {
      if (!(exports.memory instanceof WebAssembly.Memory)) {
        throw new Error("game-core.wasm missing export: memory");
      }
    } else if (typeof exports[name] !== "function") {
      throw new Error(`game-core.wasm missing export: ${name}`);
    }
  }
  return exports as unknown as WasmExports;
}

export interface WasmGameCoreOptions {
  seed?: number;
}

export class WasmGameCore implements GameCoreEngine {
  private readonly ex: WasmExports;
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();
  private handle: number;
  private closed = false;

  constructor(instance: WebAssembly.Instance, options: WasmGameCoreOptions = {}) {
    this.ex = validateExports(instance.exports as unknown as Record<string, unknown>);
    this.ex.__wasm_call_ctors?.();
    const rawSeed = options.seed ?? 1;
    const seed = Number.isFinite(rawSeed) ? Math.max(0, Math.trunc(rawSeed)) : 1;
    const handle = Number(this.ex.hoa_create(seed));
    if (!Number.isFinite(handle) || handle <= 0) {
      throw new Error("game-core.wasm hoa_create failed");
    }
    this.handle = Math.trunc(handle);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("WasmGameCore is closed");
  }

  // Allocate a UTF-8 string in wasm memory, run fn, and always free it.
  private withEncoded(text: string, fn: (ptr: number, len: number) => number): number {
    const bytes = this.encoder.encode(text);
    const allocSize = Math.max(1, bytes.length);
    const ptr = Math.trunc(Number(this.ex.blood_alloc(allocSize, 1)));
    if (!Number.isFinite(ptr) || ptr <= 0) throw new Error("blood_alloc failed");
    try {
      if (bytes.length > 0) {
        new Uint8Array(this.ex.memory.buffer, ptr, bytes.length).set(bytes);
      }
      return fn(ptr, bytes.length);
    } finally {
      this.ex.blood_free(ptr, allocSize, 1);
    }
  }

  private withEncodedPair(
    first: string,
    second: string,
    fn: (aPtr: number, aLen: number, bPtr: number, bLen: number) => number,
  ): number {
    const aBytes = this.encoder.encode(first);
    const bBytes = this.encoder.encode(second);
    const aSize = Math.max(1, aBytes.length);
    const bSize = Math.max(1, bBytes.length);
    const aPtr = Math.trunc(Number(this.ex.blood_alloc(aSize, 1)));
    if (!Number.isFinite(aPtr) || aPtr <= 0) throw new Error("blood_alloc failed");
    let bPtr = 0;
    try {
      bPtr = Math.trunc(Number(this.ex.blood_alloc(bSize, 1)));
      if (!Number.isFinite(bPtr) || bPtr <= 0) throw new Error("blood_alloc failed");
      // Views are created after both allocations because memory may have grown.
      if (aBytes.length > 0) {
        new Uint8Array(this.ex.memory.buffer, aPtr, aBytes.length).set(aBytes);
      }
      if (bBytes.length > 0) {
        new Uint8Array(this.ex.memory.buffer, bPtr, bBytes.length).set(bBytes);
      }
      return fn(aPtr, aBytes.length, bPtr, bBytes.length);
    } finally {
      if (bPtr > 0) this.ex.blood_free(bPtr, bSize, 1);
      this.ex.blood_free(aPtr, aSize, 1);
    }
  }

  // Allocate raw bytes in wasm memory, run fn, and always free.
  private withBytes(bytes: Uint8Array, fn: (ptr: number, len: number) => number): number {
    const allocSize = Math.max(1, bytes.byteLength);
    const ptr = Math.trunc(Number(this.ex.blood_alloc(allocSize, 1)));
    if (!Number.isFinite(ptr) || ptr <= 0) throw new Error("blood_alloc failed");
    try {
      if (bytes.byteLength > 0) {
        new Uint8Array(this.ex.memory.buffer, ptr, bytes.byteLength).set(bytes);
      }
      return fn(ptr, bytes.byteLength);
    } finally {
      this.ex.blood_free(ptr, allocSize, 1);
    }
  }

  private withStrAndBytes(
    first: string,
    second: Uint8Array,
    fn: (aPtr: number, aLen: number, bPtr: number, bLen: number) => number,
  ): number {
    const aBytes = this.encoder.encode(first);
    const aSize = Math.max(1, aBytes.length);
    const bSize = Math.max(1, second.byteLength);
    const aPtr = Math.trunc(Number(this.ex.blood_alloc(aSize, 1)));
    if (!Number.isFinite(aPtr) || aPtr <= 0) throw new Error("blood_alloc failed");
    let bPtr = 0;
    try {
      bPtr = Math.trunc(Number(this.ex.blood_alloc(bSize, 1)));
      if (!Number.isFinite(bPtr) || bPtr <= 0) throw new Error("blood_alloc failed");
      if (aBytes.length > 0) {
        new Uint8Array(this.ex.memory.buffer, aPtr, aBytes.length).set(aBytes);
      }
      if (second.byteLength > 0) {
        new Uint8Array(this.ex.memory.buffer, bPtr, second.byteLength).set(second);
      }
      return fn(aPtr, aBytes.length, bPtr, second.byteLength);
    } finally {
      if (bPtr > 0) this.ex.blood_free(bPtr, bSize, 1);
      this.ex.blood_free(aPtr, aSize, 1);
    }
  }

  // Must be called synchronously right after the wasm call, before any other wasm call.
  private readOutBytes(resultLen: number, copy = true): Uint8Array {
    const len = Math.trunc(Number(resultLen));
    if (!Number.isFinite(len) || len <= 0) return new Uint8Array(0);
    const ptr = Math.trunc(Number(this.ex.hoa_out_ptr()));
    const outLen = Math.trunc(Number(this.ex.hoa_out_len()));
    if (!Number.isFinite(ptr) || ptr < 0) return new Uint8Array(0);
    const usable = Number.isFinite(outLen) && outLen > 0 ? Math.min(len, outLen) : len;
    if (usable <= 0) return new Uint8Array(0);
    const view = new Uint8Array(this.ex.memory.buffer, ptr, usable);
    return copy ? view.slice() : view;
  }

  // Must be called synchronously right after the wasm call, before any other wasm call.
  private readOut(resultLen: number): string {
    const view = this.readOutBytes(resultLen, false);
    if (view.byteLength === 0) return "";
    return this.decoder.decode(view);
  }

  configure(cfg: GameCoreConfig): void {
    this.assertOpen();
    const bin = encodeConfigureBin(cfg.room, cfg.publicOrigin, cfg.lanOrigin);
    this.configureBin(bin);
  }

  configureBin(bytes: Uint8Array): void {
    this.assertOpen();
    if (typeof this.ex.hoa_configure_bin !== "function") {
      throw new Error("game-core.wasm missing export: hoa_configure_bin");
    }
    const ok = this.withBytes(bytes, (ptr, len) =>
      Number(this.ex.hoa_configure_bin!(this.handle, ptr, len)),
    );
    if (!Number.isFinite(ok) || ok < 0.5) throw new Error("hoa_configure_bin failed");
  }

  loadLayouts(_bundle: Record<string, string>): number {
    throw new Error("JSON loadLayouts removed at runtime; use loadLayoutsBin");
  }

  loadLayoutsBin(bytes: Uint8Array): number {
    this.assertOpen();
    if (typeof this.ex.hoa_load_layouts_bin !== "function") {
      throw new Error("game-core.wasm missing export: hoa_load_layouts_bin");
    }
    const count = this.withBytes(bytes, (ptr, len) =>
      Number(this.ex.hoa_load_layouts_bin!(this.handle, ptr, len)),
    );
    return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  }

  tick(steps: number): void {
    this.assertOpen();
    const n = Number.isFinite(steps) ? Math.max(0, Math.floor(steps)) : 0;
    if (n === 0) return;
    this.ex.hoa_tick(this.handle, n);
  }

  onMessage(playerId: string, msgJson: string): string {
    this.assertOpen();
    let out = "";
    this.withEncodedPair(playerId, msgJson, (pidPtr, pidLen, msgPtr, msgLen) => {
      const n = Number(this.ex.hoa_on_message(this.handle, pidPtr, pidLen, msgPtr, msgLen));
      out = this.readOut(n);
      return 0;
    });
    return out;
  }

  onMsgBin(playerId: string, msgBytes: Uint8Array): boolean {
    this.assertOpen();
    if (typeof this.ex.hoa_on_msg_bin !== "function") {
      throw new Error("game-core.wasm missing export: hoa_on_msg_bin");
    }
    const ok = this.withStrAndBytes(playerId, msgBytes, (pidPtr, pidLen, msgPtr, msgLen) =>
      Number(this.ex.hoa_on_msg_bin!(this.handle, pidPtr, pidLen, msgPtr, msgLen)),
    );
    return ok >= 0.5;
  }

  addPlayer(id: string, name: string): void {
    this.assertOpen();
    const ok = this.withEncodedPair(id, name, (idPtr, idLen, namePtr, nameLen) =>
      Number(this.ex.hoa_add_player(this.handle, idPtr, idLen, namePtr, nameLen)),
    );
    if (!Number.isFinite(ok) || ok < 0.5) throw new Error("hoa_add_player failed");
  }

  removePlayer(id: string): void {
    this.assertOpen();
    this.withEncoded(id, (ptr, len) => {
      this.ex.hoa_remove_player(this.handle, ptr, len);
      return 0;
    });
  }

  lobbyJson(): string {
    this.assertOpen();
    const n = Number(this.ex.hoa_lobby_json(this.handle));
    return this.readOut(n);
  }

  lobbyBin(): Uint8Array {
    this.assertOpen();
    if (typeof this.ex.hoa_lobby_bin !== "function") {
      throw new Error("game-core.wasm missing export: hoa_lobby_bin");
    }
    const n = Number(this.ex.hoa_lobby_bin(this.handle));
    return this.readOutBytes(n, true);
  }

  viewJson(playerId: string): string {
    this.assertOpen();
    let out = "";
    this.withEncoded(playerId, (ptr, len) => {
      const n = Number(this.ex.hoa_view_json(this.handle, ptr, len));
      out = this.readOut(n);
      return 0;
    });
    return out;
  }

  viewBin(playerId: string): Uint8Array {
    this.assertOpen();
    if (typeof this.ex.hoa_view_bin !== "function") {
      throw new Error("game-core.wasm missing export: hoa_view_bin");
    }
    let out: Uint8Array = new Uint8Array(0);
    this.withEncoded(playerId, (ptr, len) => {
      const n = Number(this.ex.hoa_view_bin!(this.handle, ptr, len));
      out = this.readOutBytes(n, true);
      return 0;
    });
    return out;
  }

  snapshotJson(): string {
    this.assertOpen();
    const n = Number(this.ex.hoa_snapshot_json(this.handle));
    return this.readOut(n);
  }

  /**
   * Zero-copy Float32Array view directly over WASM linear memory at outPtr.
   * Valid synchronously until the next WASM call; drains pending fx.
   */
  frameBin(): Float32Array {
    this.assertOpen();
    if (typeof this.ex.hoa_frame_bin !== "function") {
      throw new Error("game-core.wasm missing export: hoa_frame_bin");
    }
    const bytes = Math.trunc(Number(this.ex.hoa_frame_bin(this.handle)));
    if (!Number.isFinite(bytes) || bytes < 4) return new Float32Array(0);
    const ptr = Math.trunc(Number(this.ex.hoa_out_ptr()));
    if (!Number.isFinite(ptr) || ptr < 0) return new Float32Array(0);
    return new Float32Array(this.ex.memory.buffer, ptr, bytes >>> 2);
  }

  /** Compact metadata + drained sound events JSON. */
  metaJson(): string {
    this.assertOpen();
    if (typeof this.ex.hoa_meta_json !== "function") {
      throw new Error("game-core.wasm missing export: hoa_meta_json");
    }
    const n = Number(this.ex.hoa_meta_json(this.handle));
    return this.readOut(n);
  }

  /** Compact binary metadata + drained sound events (OP_META). Zero-copy view valid until next WASM call. */
  metaBin(): Uint8Array {
    this.assertOpen();
    if (typeof this.ex.hoa_meta_bin !== "function") {
      throw new Error("game-core.wasm missing export: hoa_meta_bin");
    }
    const n = Number(this.ex.hoa_meta_bin(this.handle));
    return this.readOutBytes(n, false);
  }

  /** Destroys the Blood game handle. Idempotent. */
  close(): void {
    if (this.closed) return;
    try {
      this.ex.hoa_destroy(this.handle);
    } finally {
      this.closed = true;
      this.handle = 0;
    }
  }
}

export interface LoadWasmGameCoreOptions extends WasmGameCoreOptions {
  /** Pre-instantiated wasm instance (used by tests to avoid fetch/wasm compile). */
  instance?: WebAssembly.Instance;
  fetchImpl?: typeof fetch;
}

export async function loadWasmGameCore(
  url = DEFAULT_WASM_URL,
  options: LoadWasmGameCoreOptions = {},
): Promise<WasmGameCore> {
  if (options.instance) return new WasmGameCore(options.instance, { seed: options.seed });

  const fetchImpl = options.fetchImpl ?? fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch is unavailable to load game-core.wasm");
  }
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`GET ${url} failed (${res.status})`);
  const bytes = await res.arrayBuffer();
  const instantiated = await WebAssembly.instantiate(bytes, {});
  return new WasmGameCore(instantiated.instance, { seed: options.seed });
}

export function seedForRoom(room: string): number {
  let acc = 7;
  for (let i = 0; i < room.length; i++) {
    acc = (acc * 31 + room.charCodeAt(i)) % 4294967296;
  }
  return acc;
}

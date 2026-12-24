// Typed wrapper around game-core.wasm (THE HOA pure Blood core compiled to wasm32).
// All wasm exports use f64 for pointers/lengths/handles so JS sees plain Numbers.

export interface GameCoreConfig {
  room: string;
  publicOrigin: string;
  lanOrigin: string;
}

export interface GameCoreEngine {
  configure(cfg: GameCoreConfig): void;
  loadLayouts(bundle: Record<string, string>): number;
  tick(steps: number): void;
  onMessage(playerId: string, msgJson: string): string;
  addPlayer(id: string, name: string): void;
  removePlayer(id: string): void;
  lobbyJson(): string;
  viewJson(playerId: string): string;
  snapshotJson(): string; // drains fx & sounds in core — call ONCE per frame!
}

interface WasmExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (size: number, align: number) => number;
  blood_free: (ptr: number, size: number, align: number) => void;
  hoa_create: (seed: number) => number;
  hoa_destroy: (h: number) => number;
  hoa_configure: (h: number, ptr: number, len: number) => number;
  hoa_load_layouts: (h: number, ptr: number, len: number) => number;
  hoa_tick: (h: number, steps: number) => void;
  hoa_on_message: (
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
  hoa_view_json: (h: number, pidPtr: number, pidLen: number) => number;
  hoa_snapshot_json: (h: number) => number;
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

  // Must be called synchronously right after the wasm call, before any other wasm call.
  private readOut(resultLen: number): string {
    const len = Math.trunc(Number(resultLen));
    if (!Number.isFinite(len) || len <= 0) return "";
    const ptr = Math.trunc(Number(this.ex.hoa_out_ptr()));
    const outLen = Math.trunc(Number(this.ex.hoa_out_len()));
    if (!Number.isFinite(ptr) || ptr < 0) return "";
    const usable = Number.isFinite(outLen) && outLen > 0 ? Math.min(len, outLen) : len;
    if (usable <= 0) return "";
    const bytes = new Uint8Array(this.ex.memory.buffer, ptr, usable);
    return this.decoder.decode(bytes);
  }

  configure(cfg: GameCoreConfig): void {
    this.assertOpen();
    const json = JSON.stringify({
      room: cfg.room,
      publicOrigin: cfg.publicOrigin,
      lanOrigin: cfg.lanOrigin,
    });
    const ok = this.withEncoded(json, (ptr, len) =>
      Number(this.ex.hoa_configure(this.handle, ptr, len)),
    );
    if (!Number.isFinite(ok) || ok < 0.5) throw new Error("hoa_configure failed");
  }

  loadLayouts(bundle: Record<string, string>): number {
    this.assertOpen();
    const json = JSON.stringify(bundle);
    const count = this.withEncoded(json, (ptr, len) =>
      Number(this.ex.hoa_load_layouts(this.handle, ptr, len)),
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

  snapshotJson(): string {
    this.assertOpen();
    const n = Number(this.ex.hoa_snapshot_json(this.handle));
    return this.readOut(n);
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
  url = "/game-core.wasm",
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

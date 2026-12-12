import "../uniden-boot.js";

export interface UnidenWasmExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  xor_checksum(ptr: number, len: number): number;
  old_model_decode(key: number, ptr: number, offset: number, len: number): void;
  mph_to_kmph(mph: number): number;
  kmph_to_mph(kmph: number): number;
  pack_k_block(
    mode: number,
    rawStrength: number,
    direction: number,
    minFreq: number,
    maxFreq: number,
  ): number;
  unpack_k_block_mode(word: number): number;
  unpack_k_block_strength(word: number): number;
  unpack_k_block_dir(word: number): number;
  unpack_k_block_min_freq(word: number): number;
  unpack_k_block_max_freq(word: number): number;
  pack_ka_block(rawStrength: number, minFreq: number, maxFreq: number): number;
  unpack_ka_block_strength(word: number): number;
  unpack_ka_block_min_freq(word: number, isBlock2: number): number;
  unpack_ka_block_max_freq(word: number, isBlock2: number): number;
  parse_uset(ptr: number, len: number, outMetaPtr: number): number;
  build_uset(
    modelId: number,
    versionUi: number,
    nvPtr: number,
    nvLen: number,
    outPtr: number,
  ): number;
  parse_firmware_bin(ptr: number, len: number, outEntriesPtr: number, maxEntries: number): number;
}

declare global {
  var UNIDEN_EXPORTS: UnidenWasmExports;
}

export const wasm: UnidenWasmExports = globalThis.UNIDEN_EXPORTS;

export const FW_KIND = {
  UI_LEGACY: 1,
  DSP_LEGACY: 2,
  GPS_LEGACY: 3,
  SOUND_LEGACY: 4,
  GPSDB_LEGACY: 5,
  GPSDB_AES: 6,
  BLE: 7,
  ST_UI: 8,
  ST_DSP: 9,
  ST_GPS: 10,
  ST_SOUND: 11,
  SU_SOUND: 12,
  N2_UI: 13,
  N2_DSP: 14,
  N2_GPS: 15,
  N3_DSP: 16,
  N3_GPS: 17,
  NMGF: 18,
} as const;

export const FW_KIND_LABEL: Record<number, string> = {
  [FW_KIND.UI_LEGACY]: "UI Firmware",
  [FW_KIND.DSP_LEGACY]: "DSP Firmware",
  [FW_KIND.GPS_LEGACY]: "GPS Firmware",
  [FW_KIND.SOUND_LEGACY]: "Sound DB",
  [FW_KIND.GPSDB_LEGACY]: "GPS DB (Legacy)",
  [FW_KIND.GPSDB_AES]: "GPS DB (AES)",
  [FW_KIND.BLE]: "BLE Firmware",
  [FW_KIND.ST_UI]: "UI Firmware (ST)",
  [FW_KIND.ST_DSP]: "DSP Firmware (ST)",
  [FW_KIND.ST_GPS]: "GPS Firmware (ST)",
  [FW_KIND.ST_SOUND]: "Sound DB (ST)",
  [FW_KIND.SU_SOUND]: "Sound DB (SU)",
  [FW_KIND.N2_UI]: "UI Firmware (N2)",
  [FW_KIND.N2_DSP]: "DSP Firmware (N2)",
  [FW_KIND.N2_GPS]: "GPS Firmware (N2)",
  [FW_KIND.N3_DSP]: "DSP Firmware (N3)",
  [FW_KIND.N3_GPS]: "GPS Firmware (N3)",
  [FW_KIND.NMGF]: "GPS Extended (NMGF)",
};

export interface FirmwareBlock {
  kind: number;
  label: string;
  offset: number;
  length: number;
  modelId: number;
  version: number;
  extra: number;
}

export function xorChecksum(bytes: Uint8Array): number {
  const ptr = wasm.alloc(bytes.length || 1);
  try {
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    return wasm.xor_checksum(ptr, bytes.length) & 0xff;
  } finally {
    wasm.dealloc(ptr, bytes.length || 1);
  }
}

export function oldModelDecode(key: number, bytes: Uint8Array): Uint8Array {
  if (bytes.length === 0) return new Uint8Array(0);
  const ptr = wasm.alloc(bytes.length);
  try {
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    wasm.old_model_decode(key & 0xff, ptr, 0, bytes.length);
    return new Uint8Array(wasm.memory.buffer, ptr, bytes.length).slice();
  } finally {
    wasm.dealloc(ptr, bytes.length);
  }
}

export function parseFirmwareBin(bytes: Uint8Array): FirmwareBlock[] {
  const maxEntries = 32;
  const inPtr = wasm.alloc(bytes.length || 1);
  const outPtr = wasm.alloc(maxEntries * 6 * 4);
  try {
    new Uint8Array(wasm.memory.buffer, inPtr, bytes.length).set(bytes);
    const count = wasm.parse_firmware_bin(inPtr, bytes.length, outPtr, maxEntries);
    if (count < 0) {
      throw new Error(`Invalid Uniden .bin container (code ${count})`);
    }
    const view = new Uint32Array(wasm.memory.buffer, outPtr, count * 6);
    const blocks: FirmwareBlock[] = [];
    for (let i = 0; i < count; i++) {
      const b = i * 6;
      const kind = view[b];
      blocks.push({
        kind,
        label: FW_KIND_LABEL[kind] ?? `Block ${kind}`,
        offset: view[b + 1],
        length: view[b + 2],
        modelId: view[b + 3],
        version: view[b + 4],
        extra: view[b + 5],
      });
    }
    return blocks;
  } finally {
    wasm.dealloc(inPtr, bytes.length || 1);
    wasm.dealloc(outPtr, maxEntries * 6 * 4);
  }
}

export interface ParsedUsetFile {
  modelId: number;
  versionUi: number;
  nvData: Uint8Array;
}

export function parseUsetFile(bytes: Uint8Array): ParsedUsetFile {
  const inPtr = wasm.alloc(bytes.length || 1);
  const metaPtr = wasm.alloc(16);
  try {
    new Uint8Array(wasm.memory.buffer, inPtr, bytes.length).set(bytes);
    const rc = wasm.parse_uset(inPtr, bytes.length, metaPtr);
    if (rc !== 0) {
      throw new Error(`Invalid Uniden settings .bin file (code ${rc})`);
    }
    const meta = new Uint32Array(wasm.memory.buffer, metaPtr, 4);
    const modelId = meta[0];
    const versionUi = meta[1];
    const nvOffset = meta[2];
    const nvLen = meta[3];
    return {
      modelId,
      versionUi,
      nvData: bytes.slice(nvOffset, nvOffset + nvLen),
    };
  } finally {
    wasm.dealloc(inPtr, bytes.length || 1);
    wasm.dealloc(metaPtr, 16);
  }
}

export function buildUsetFile(modelId: number, versionUi: number, nvData: Uint8Array): Uint8Array {
  const outLen = nvData.length + 21;
  const nvPtr = wasm.alloc(nvData.length || 1);
  const outPtr = wasm.alloc(outLen);
  try {
    new Uint8Array(wasm.memory.buffer, nvPtr, nvData.length).set(nvData);
    const written = wasm.build_uset(modelId, versionUi, nvPtr, nvData.length, outPtr);
    return new Uint8Array(wasm.memory.buffer, outPtr, written).slice();
  } finally {
    wasm.dealloc(nvPtr, nvData.length || 1);
    wasm.dealloc(outPtr, outLen);
  }
}

// Settings layouts for each detector model. A detector stores its user
// settings as one block of bytes (the "NV" block, 257 bytes on the R7). Each
// setting occupies one or more bit fields in that block.

export const TABS = [
  { id: "user", label: "User Preference" },
  { id: "band", label: "Band Setting" },
  { id: "gps", label: "GPS" },
  { id: "sound", label: "Sound" },
  { id: "display", label: "Display" },
] as const;

export type Tab = (typeof TABS)[number]["id"];

export interface Options {
  values: number[];
  labels: string[];
}

export interface Field {
  byte: number;
  shift: number;
  width: number;
  /** Option value to stored bits. Without a map the bits hold the value itself. */
  map?: Record<number, number>;
}

export interface Setting {
  name: string;
  tab: Tab;
  description: string;
  options: Options;
  /** Speed and distance options follow the detector's speed unit. */
  unit?: "speed" | "distance";
  /** Options shown instead when the speed unit is km/h. */
  metricOptions?: Options;
  fields: Field[];
  /** Value is offset plus the fields' bits concatenated, first field lowest. */
  offset?: number;
  /**
   * K block filter mode. Levels 8..23 (Level 0.5..8.0) store mode bits 0 and
   * a raw signal strength in the block's spare bits, via Schema.kLevelRaw.
   */
  kLevel?: true;
}

export interface Schema {
  name: string;
  /** Lowest UI firmware version (x100) this layout applies to. */
  version: number;
  nvLen: number;
  /**
   * K block level (8, 9, ...) to raw strength: [City, any other Detection
   * Mode]. The detector reads a raw value as the first level whose entry is
   * at least that value.
   */
  kLevelRaw?: [number[], number[]];
  settings: Setting[];
}

export function bits(byte: number, shift: number, width: number, map?: Field["map"]): Field {
  return map ? { byte, shift, width, map } : { byte, shift, width };
}

/** Options whose values are 0, 1, 2, ... in label order. */
export function labels(...list: string[]): Options {
  return { values: list.map((_, i) => i), labels: list };
}

/** Options with explicit values, in display order. */
export function pairs(...list: [number, string][]): Options {
  return { values: list.map(([v]) => v), labels: list.map(([, l]) => l) };
}

/** Every integer from..to inclusive, labelled with the number. */
export function range(from: number, to: number): Options {
  const values = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  return { values, labels: values.map(String) };
}

export function setting(
  name: string,
  tab: Tab,
  options: Options,
  fields: Field[],
  description = "",
): Setting {
  return { name, tab, description, options, fields };
}

/** Speed setting whose options and value follow the speed unit. */
export function speedSetting(
  name: string,
  tab: Tab,
  options: Options,
  metricOptions: Options,
  fields: Field[],
  description = "",
): Setting {
  return { name, tab, description, options, unit: "speed", metricOptions, fields };
}

/** Distance setting whose options follow the speed unit. */
export function distanceSetting(
  name: string,
  tab: Tab,
  options: Options,
  metricOptions: Options,
  fields: Field[],
  description = "",
): Setting {
  return { name, tab, description, options, unit: "distance", metricOptions, fields };
}

/** Frequency in MHz stored as an offset from `from`. */
export function frequency(
  name: string,
  tab: Tab,
  from: number,
  to: number,
  fields: Field[],
  description = "",
): Setting {
  return { name, tab, description, options: range(from, to), fields, offset: from };
}

/**
 * K block filter mode in bits 4..6 of `byte`. Levels store mode 0; other
 * modes store their own value.
 */
export function kFilterMode(
  name: string,
  tab: Tab,
  options: Options,
  byte: number,
  description = "",
): Setting {
  // Every level maps to mode 0, including levels the menu doesn't offer but
  // the detector can hold.
  const map: Record<number, number> = {};
  for (const v of options.values) if (v < 8) map[v] = v;
  for (let level = 8; level <= 23; level++) map[level] = 0;
  return { name, tab, description, options, fields: [bits(byte, 4, 3, map)], kLevel: true };
}

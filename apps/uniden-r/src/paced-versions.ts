import { type Accessor, createEffect, createSignal, onCleanup, untrack } from "solid-js";

export interface VersionSummary {
  ui: number | null;
  dsp: number | null;
  gps: number | null;
  db: number | null;
  sound: number | null;
  ble: number | null;
}

export const VERSION_KEYS: (keyof VersionSummary)[] = ["ui", "dsp", "gps", "db", "sound", "ble"];

export const EMPTY_VERSIONS: VersionSummary = {
  ui: null,
  dsp: null,
  gps: null,
  db: null,
  sound: null,
  ble: null,
};

/** Fade-in time per character, so wide parts like dates fade in longer. */
const FADE_MS_PER_CHAR = 175;
/** The next part starts once the current one is this far faded in. */
const HANDOFF = 0.32;

/** Fade-in time for a part's displayed text. */
export function fadeMs(text: string): number {
  return FADE_MS_PER_CHAR * text.length;
}

/**
 * Follows `source`, revealing each newly arrived version one at a time. Each
 * part starts once the previous one is `HANDOFF` faded in, however fast the
 * values arrive. Resets when the source empties.
 */
export function createPacedVersions(
  source: Accessor<VersionSummary>,
  text: (key: keyof VersionSummary, value: number) => string,
): Accessor<VersionSummary> {
  const [shown, setShown] = createSignal<VersionSummary>(EMPTY_VERSIONS);
  const reduceMotion =
    typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  let queue: (keyof VersionSummary)[] = [];
  let nextAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const pump = () => {
    if (timer !== undefined || queue.length === 0) return;
    const wait = Math.max(0, nextAt - performance.now());
    timer = setTimeout(() => {
      timer = undefined;
      const key = queue.shift();
      if (key === undefined) return;
      const value = source()[key];
      if (value === null) return pump();
      nextAt = performance.now() + (reduceMotion ? 0 : fadeMs(text(key, value)) * HANDOFF);
      setShown((prev) => ({ ...prev, [key]: value }));
      pump();
    }, wait);
  };

  createEffect(() => {
    const src = source();
    if (VERSION_KEYS.every((k) => src[k] === null)) {
      clearTimeout(timer);
      timer = undefined;
      queue = [];
      nextAt = -Infinity;
      setShown(EMPTY_VERSIONS);
      return;
    }
    const prev = untrack(shown);
    for (const k of VERSION_KEYS) {
      if (src[k] === null || queue.includes(k)) continue;
      if (prev[k] === null) queue.push(k);
      else if (prev[k] !== src[k]) setShown((p) => ({ ...p, [k]: src[k] }));
    }
    pump();
  });

  onCleanup(() => clearTimeout(timer));
  return shown;
}

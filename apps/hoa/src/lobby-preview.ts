// Lobby layout preview data: resolves the selected layout slot to a layout id
// (including deterministic random fallback), decodes layouts directly from the
// single binary /layouts.bin bundle (zero JSON), and converts layout blocks
// into drawBodies rows for the big-screen preview.

import { DEFAULT_LAYOUTS_URL } from "./asset-urls";
import type { LobbyMsg, LobbyLayouts, LayoutSlot } from "./protocol";
import { decodeLayoutsBin } from "./wire";

export interface PreviewLayoutBlock {
  mat: string;
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
  fixedToGround?: boolean;
}

export interface PreviewLayoutSpawn {
  x: number;
  y: number;
  chars?: string[];
}

export interface PreviewLayout {
  id: string;
  name: string;
  kind: string;
  blocks: PreviewLayoutBlock[];
  spawnPoints?: PreviewLayoutSpawn[];
}

export interface LayoutIndex {
  team?: string[];
  neutral?: string[];
  special?: string[];
}

export const PREVIEW_GROUND_Y = -41.8;

export const MATERIAL_INDEX: Readonly<Record<string, number>> = {
  thatch: 0,
  shrub: 1,
  furniture: 2,
  lumber: 3,
  brick: 4,
  concrete: 5,
  pumice: 6,
  granite: 7,
  foundation: 8,
};

export function previewSlotLabel(slot: LayoutSlot): string {
  if (slot === "teamA") return "White House";
  if (slot === "teamB") return "Red House";
  return "Middle";
}

/// Deterministic first id of the kind list for a slot. Team slots use the
/// index's `team` list; central uses neutral layouts then special layouts.
export function pickRandomPreviewId(slot: LayoutSlot, index: LayoutIndex): string | null {
  const list =
    slot === "central"
      ? [...(index.neutral ?? []), ...(index.special ?? [])]
      : [...(index.team ?? [])];
  const first = list.find((id) => typeof id === "string" && id.length > 0);
  return first ?? null;
}

export function requestedPreviewId(layouts: LobbyLayouts, slot: LayoutSlot): string {
  const raw = layouts[slot];
  return typeof raw === "string" && raw.length > 0 ? raw : "random";
}

export interface PreviewResolution {
  slot: LayoutSlot;
  requestedId: string;
  id: string;
  random: boolean;
  layout: PreviewLayout;
}

type FetchLike = (input: string) => Promise<Response>;

export class PreviewLoader {
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  readonly layouts = new Map<string, PreviewLayout>();
  private index: LayoutIndex | null = null;
  private pendingBundle: Promise<void> | null = null;
  private bundleLoaded = false;

  constructor(fetchImpl: FetchLike = (input) => fetch(input), baseUrl = "") {
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  /** Pre-seed layouts directly from the already-fetched /layouts.bin buffer (zero extra fetch). */
  loadFromBin(bytes: Uint8Array): boolean {
    const decoded = decodeLayoutsBin(bytes);
    if (!decoded) return false;
    this.index = decoded.index;
    for (const l of decoded.layouts) {
      this.layouts.set(l.id, {
        id: l.id,
        name: l.name,
        kind: l.kind,
        blocks: l.blocks,
        spawnPoints: l.spawnPoints,
      });
    }
    this.bundleLoaded = true;
    return true;
  }

  private ensureBundle(): Promise<void> {
    if (this.bundleLoaded) return Promise.resolve();
    if (!this.pendingBundle) {
      this.pendingBundle = (async () => {
        const res = await this.fetchImpl(this.url(DEFAULT_LAYOUTS_URL));
        if (!res.ok) throw new Error(`layouts.bin HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        if (!this.loadFromBin(new Uint8Array(buf))) {
          throw new Error("layouts.bin invalid binary format");
        }
      })().finally(() => {
        this.pendingBundle = null;
      });
    }
    return this.pendingBundle;
  }

  async loadIndex(): Promise<LayoutIndex> {
    if (this.index) return this.index;
    await this.ensureBundle();
    return this.index ?? {};
  }

  async loadLayout(id: string): Promise<PreviewLayout> {
    const cached = this.layouts.get(id);
    if (cached) return cached;
    await this.ensureBundle();
    const found = this.layouts.get(id);
    if (!found) throw new Error(`layout ${id} not found in layouts.bin`);
    return found;
  }

  async resolve(layouts: LobbyLayouts, slot: LayoutSlot): Promise<PreviewResolution> {
    const requestedId = requestedPreviewId(layouts, slot);
    const random = requestedId === "random";
    let id = requestedId;
    if (random) {
      const index = await this.loadIndex();
      const picked = pickRandomPreviewId(slot, index);
      if (!picked) throw new Error(`no layouts listed for ${slot}`);
      id = picked;
    }
    const layout = await this.loadLayout(id);
    return { slot, requestedId, id, random, layout };
  }
}

/// Convenience resolver for screen state: returns null unless the lobby is in
/// the lobby phase with an active previewSlot.
export function activePreviewSlot(lobby: LobbyMsg | null): LayoutSlot | null {
  if (!lobby || lobby.phase !== "lobby") return null;
  const slot = lobby.previewSlot;
  if (slot === "teamA" || slot === "teamB" || slot === "central") return slot;
  return null;
}

export interface PreviewBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export function previewLayoutBounds(layout: PreviewLayout): PreviewBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const b of layout.blocks ?? []) {
    const angle = ((Number(b.angle) || 0) * Math.PI) / 180;
    const w = Math.max(0.1, Math.abs(Number(b.w) || 0));
    const h = Math.max(0.1, Math.abs(Number(b.h) || 0));
    const c = Math.abs(Math.cos(angle));
    const s = Math.abs(Math.sin(angle));
    const ex = c * w * 0.5 + s * h * 0.5;
    const ey = s * w * 0.5 + c * h * 0.5;
    const x = Number(b.x) || 0;
    const y = PREVIEW_GROUND_Y + (Number(b.y) || 0);
    minX = Math.min(minX, x - ex);
    maxX = Math.max(maxX, x + ex);
    minY = Math.min(minY, y - ey);
    maxY = Math.max(maxY, y + ey);
  }
  for (const sp of layout.spawnPoints ?? []) {
    const x = Number(sp.x) || 0;
    const y = PREVIEW_GROUND_Y + (Number(sp.y) || 0);
    // Keep spawn markers inside the fitted frame with a small hand radius.
    minX = Math.min(minX, x - 0.8);
    maxX = Math.max(maxX, x + 0.8);
    minY = Math.min(minY, y - 0.8);
    maxY = Math.max(maxY, y + 0.8);
  }
  if (!Number.isFinite(minX)) {
    return { minX: -10, maxX: 10, minY: PREVIEW_GROUND_Y, maxY: PREVIEW_GROUND_Y + 10 };
  }
  return { minX, maxX, minY, maxY };
}

/// Converts layout blocks into snapshot-style body rows consumed by drawBodies.
export function layoutToBodyRows(
  layout: PreviewLayout,
  originX = 0,
  groundY = PREVIEW_GROUND_Y,
): number[][] {
  const rows: number[][] = [];
  let id = 1;
  for (const b of layout.blocks ?? []) {
    const mat = MATERIAL_INDEX[String(b.mat)] ?? 0;
    rows.push([
      id++,
      originX + (Number(b.x) || 0),
      groundY + (Number(b.y) || 0),
      Number(b.angle) || 0,
      Math.max(0.1, Number(b.w) || 1),
      Math.max(0.1, Number(b.h) || 1),
      0,
      mat,
      1,
      b.fixedToGround ? 1 : 0,
      -1,
    ]);
  }
  return rows;
}

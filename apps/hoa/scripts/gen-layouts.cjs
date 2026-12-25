#!/usr/bin/env node
/*
 * THE HOA layout generator (pure Node, zero npm dependencies, fixed seed).
 * Writes layouts/<id>.json for the 8 team layouts plus the neutral
 * "neighborhood" layout, and layouts/index.json.
 *
 * Unless it is a fitted diagonal brace, every block rests on the block below it
 * so the no-joint loose-block physics stays standing before a shot is fired.
 * All coordinates are original to THE HOA.
 */
"use strict";
const fs = require("fs");
const path = require("path");

const OUT_DIR = process.env.OUT_DIR
  ? path.resolve(process.env.OUT_DIR)
  : process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(__dirname, "..", "dist", "layouts");

const CHARS = {
  betty: { w: 1.1, h: 2.0 },
  ron: { w: 1.3, h: 2.3 },
  hank: { w: 1.8, h: 3.2 },
  pete: { w: 1.05, h: 1.65 },
  chad: { w: 1.2, h: 2.2 },
  mort: { w: 1.35, h: 2.5 },
  nora: { w: 1.25, h: 2.1 },
  gus: { w: 1.3, h: 2.2 },
  twins: { w: 1.4, h: 2.0 },
};
const LOOT_NORMAL = ["fence", "bouncecastle", "upgrade"];
const LOOT_HAZARD = ["hailstorm"];

// Character pools whose heights differ by <= 1.1 so one spawn y fits them all.
const TALL_GROUP = ["hank", "mort", "ron", "chad", "gus"];
const LOW_GROUP = ["betty", "pete", "twins", "nora"];
const SPAWN_GROUPS = [TALL_GROUP, LOW_GROUP];

function r3(v) {
  return Math.round(v * 1000) / 1000;
}

class Plan {
  constructor(id, name, kind) {
    this.id = id;
    this.name = name;
    this.kind = kind;
    this.blocks = [];
    this.spawnPoints = [];
    this.shieldAnchors = [];
    this.crateSpawns = [];
    this.trampolinePath = null;
    this.rig = null;
  }
  b(mat, x, y, w, h, angle = 0, fixed = false, collideGroup = 0) {
    const blk = {
      mat,
      x: r3(x),
      y: r3(y),
      w: r3(w),
      h: r3(h),
      angle: r3(angle),
      fixedToGround: !!fixed,
    };
    if (collideGroup) blk.collideGroup = collideGroup;
    this.blocks.push(blk);
  }
  box(mat, x0, y0, x1, y1, fixed = false) {
    this.b(mat, (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, 0, fixed);
  }
  segs(mat, x0, x1, y0, y1, n, fixed = false) {
    const w = (x1 - x0) / n;
    for (let i = 0; i < n; i++) this.box(mat, x0 + i * w, y0, x0 + (i + 1) * w, y1, fixed);
  }
  courses(mat, x0, x1, y0, y1, n, fixed = false) {
    const h = (y1 - y0) / n;
    for (let i = 0; i < n; i++) this.box(mat, x0, y0 + i * h, x1, y0 + (i + 1) * h, fixed);
  }
  json() {
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      blockCount: this.blocks.length,
      blocks: this.blocks,
      spawnPoints: this.spawnPoints,
      shieldAnchors: this.shieldAnchors,
      trampolinePath: this.trampolinePath,
      crateSpawns: this.crateSpawns,
      rig: this.rig,
    };
  }
}

function bbox(blocks) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const b of blocks) {
    const a = (b.angle * Math.PI) / 180,
      c = Math.cos(a),
      s = Math.sin(a);
    const hw = b.w / 2,
      hh = b.h / 2;
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      const x = b.x + c * hw * sx - s * hh * sy;
      const y = b.y + s * hw * sx + c * hh * sy;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, maxX, minY, maxY };
}

// --- spawn / character helpers -------------------------------------------
function spawn(plan, x, floorTop, chars) {
  const hs = chars.map((c) => CHARS[c].h);
  const maxH = Math.max(...hs);
  const minH = Math.min(...hs);
  if (maxH - minH > 1.1)
    throw new Error(`spawn char spread too large at x=${x}: ${chars.join(",")}`);
  plan.spawnPoints.push({ x: r3(x), y: r3(floorTop + maxH / 2 + 0.05), chars: chars.slice() });
}

function crate(plan, x, platformTop, hazard) {
  plan.crateSpawns.push({
    x: r3(x),
    y: r3(platformTop + 1.02),
    loot: hazard ? LOOT_HAZARD.slice() : LOOT_NORMAL.slice(),
  });
}

function autoShields(plan) {
  const bb = bbox(plan.blocks);
  const h = bb.maxY - bb.minY;
  const cy = r3(Math.max(6, bb.minY + h * 0.45));
  plan.shieldAnchors = [
    { x: r3(bb.minX - 1.5), y: cy, angle: 85 },
    { x: r3((bb.minX + bb.maxX) / 2), y: r3(bb.maxY + 0.95), angle: 0 },
    { x: r3(bb.maxX + 1.5), y: cy, angle: -85 },
  ];
}

function autoTramp(plan) {
  const bb = bbox(plan.blocks);
  const cx = (bb.minX + bb.maxX) / 2;
  const y = r3(bb.maxY + 2.6);
  plan.trampolinePath = { ax: r3(cx - 12), ay: y, bx: r3(cx + 12), by: y };
}

// --- stable loose-block grid helpers -------------------------------------
// Columns rise from each floor slab; slabs split at interior column
// centerlines so every slab rests on the columns below it. Spawn points sit
// in bay centers on the floor slabs with height-compatible character groups.
function gridEdges(x0, x1, nb, cw) {
  const W = x1 - x0;
  const stride = (W - cw) / nb;
  const cols = [];
  for (let i = 0; i <= nb; i++) {
    const cs = x0 + i * stride;
    cols.push([cs, cs + cw]);
  }
  const edges = [x0];
  for (let i = 1; i < nb; i++) edges.push(x0 + i * stride + cw / 2);
  edges.push(x1);
  return { cols, edges, stride };
}

function gridSlab(p, mat, edges, y0, y1) {
  for (let i = 0; i < edges.length - 1; i++) p.box(mat, edges[i], y0, edges[i + 1], y1);
}

function gridColumns(p, mat, cols, y0, y1, courses) {
  const h = (y1 - y0) / courses;
  for (const [ca, cb] of cols)
    for (let k = 0; k < courses; k++) p.box(mat, ca, y0 + k * h, cb, y0 + (k + 1) * h);
}

function defaultSpawns(storeys, nb) {
  const out = [];
  for (let s = 0; s < storeys; s++)
    for (let b = 0; b < nb; b++) {
      if (out.length >= 10) return out;
      out.push([s, b]);
    }
  return out;
}

function buildGrid(p, opts) {
  const {
    x0,
    x1,
    nb,
    storeys,
    courses,
    mats,
    fh = 0.8,
    floorT = 0.6,
    clear = 4.2,
    slabT = 0.6,
    cw = 0.9,
    foundationSegments = Math.min(10, Math.max(4, nb + 1)),
    spawns = null,
    groupOffset = 0,
  } = opts;
  const { cols, edges, stride } = gridEdges(x0, x1, nb, cw);
  let y = 0;
  const fw = (x1 - x0) / foundationSegments;
  for (let i = 0; i < foundationSegments; i++)
    p.box(mats.foundation || "foundation", x0 + i * fw, y, x0 + (i + 1) * fw, y + fh, true);
  y += fh;
  gridSlab(p, mats.floor, edges, y, y + floorT);
  y += floorT;
  const floorTops = [];
  for (let s = 0; s < storeys; s++) {
    const T = y;
    floorTops.push(T);
    gridColumns(p, mats.col, cols, T, T + clear, courses);
    y += clear;
    gridSlab(p, mats.slab, edges, y, y + slabT);
    y += slabT;
  }
  const list = spawns ?? defaultSpawns(storeys, nb);
  let gi = groupOffset;
  for (const [s, b] of list) {
    const xc = (cols[b][1] + cols[b + 1][0]) / 2;
    spawn(p, xc, floorTops[s], SPAWN_GROUPS[gi % SPAWN_GROUPS.length]);
    gi++;
  }
  return { x0, x1, nb, storeys, cols, edges, floorTops, topY: y, stride, width: x1 - x0 };
}

// A lifted pumice-deck lot: two fixed foundation pads under pumice piers, a
// pumice deck slab resting on the piers, then loose lumber/concrete storeys.
function buildLiftedLot(p, opts) {
  const {
    x0,
    x1,
    nb = 1,
    storeys = 3,
    courses = 8,
    mats,
    padH = 0.6,
    padW = 1.4,
    pierH = 0.8,
    deckT = 0.6,
    clear = 4.2,
    slabT = 0.6,
    cw = 0.9,
    spawns = null,
    groupOffset = 0,
  } = opts;
  const { cols, edges, stride } = gridEdges(x0, x1, nb, cw);
  p.box("foundation", x0, 0, x0 + padW, padH, true);
  p.box("foundation", x1 - padW, 0, x1, padH, true);
  p.box("pumice", x0, padH, x0 + cw, padH + pierH);
  p.box("pumice", x1 - cw, padH, x1, padH + pierH);
  let y = padH + pierH;
  gridSlab(p, "pumice", edges, y, y + deckT);
  y += deckT;
  const floorTops = [];
  for (let s = 0; s < storeys; s++) {
    const T = y;
    floorTops.push(T);
    gridColumns(p, mats.col, cols, T, T + clear, courses);
    y += clear;
    gridSlab(p, mats.slab, edges, y, y + slabT);
    y += slabT;
  }
  const list = spawns ?? defaultSpawns(storeys, nb);
  let gi = groupOffset;
  for (const [s, b] of list) {
    const xc = (cols[b][1] + cols[b + 1][0]) / 2;
    spawn(p, xc, floorTops[s], SPAWN_GROUPS[gi % SPAWN_GROUPS.length]);
    gi++;
  }
  return { x0, x1, nb, storeys, cols, edges, floorTops, topY: y, stride, width: x1 - x0 };
}

// --- 8 team layouts ------------------------------------------------------
// 1. Split-Level: three stepped brick/lumber sections, low to high.
function buildSplitLevel() {
  const p = new Plan("split-level", "Split-Level", "team");
  const mats = { floor: "lumber", col: "brick", slab: "lumber" };
  const left = buildGrid(p, {
    x0: -15,
    x1: -7,
    nb: 1,
    storeys: 1,
    courses: 8,
    mats,
    foundationSegments: 2,
    spawns: [[0, 0]],
    groupOffset: 0,
  });
  const center = buildGrid(p, {
    x0: -7,
    x1: 6,
    nb: 2,
    storeys: 2,
    courses: 8,
    mats,
    foundationSegments: 2,
    spawns: [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ],
    groupOffset: 1,
  });
  const right = buildGrid(p, {
    x0: 6,
    x1: 15,
    nb: 1,
    storeys: 3,
    courses: 8,
    mats,
    foundationSegments: 2,
    spawns: [
      [0, 0],
      [1, 0],
      [2, 0],
    ],
    groupOffset: 5,
  });
  // Flat roof caps, masonry chimneys and a planter on each step.
  p.box("thatch", -14.6, left.topY, -7.4, left.topY + 0.5);
  p.box("concrete", -12.0, left.topY + 0.5, -11.2, left.topY + 1.9);
  p.box("thatch", -6.6, center.topY, 5.6, center.topY + 0.5);
  p.box("concrete", -3.0, center.topY + 0.5, -2.2, center.topY + 2.2);
  p.box("shrub", 2.5, center.topY + 0.5, 4.8, center.topY + 1.3);
  p.box("thatch", 6.4, right.topY, 14.6, right.topY + 0.5);
  p.box("concrete", 9.5, right.topY + 0.5, 10.3, right.topY + 2.0);
  p.box("concrete", 12.0, right.topY + 0.5, 12.8, right.topY + 1.5);
  p.box("shrub", 7.0, right.topY + 0.5, 8.6, right.topY + 1.2);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 2. The McMansion: four-bay three-storey brick house with a roof cupola.
function buildMansion() {
  const p = new Plan("mansion", "The McMansion", "team");
  const g = buildGrid(p, {
    x0: -12,
    x1: 12,
    nb: 4,
    storeys: 3,
    courses: 7,
    mats: { floor: "lumber", col: "brick", slab: "lumber" },
    foundationSegments: 5,
  });
  const T = g.topY;
  p.box("lumber", -1.5, T, -0.9, T + 1.2);
  p.box("lumber", 0.9, T, 1.5, T + 1.2);
  p.box("lumber", -2.2, T + 1.2, 2.2, T + 1.6);
  p.box("thatch", -2.8, T + 1.6, 2.8, T + 2.1);
  p.box("concrete", -10.0, T, -9.2, T + 2.8);
  p.box("concrete", 8.2, T, 9.0, T + 2.4);
  p.box("brick", -7.0, T, -5.6, T + 0.4);
  p.box("shrub", -6.9, T + 0.4, -5.7, T + 1.0);
  p.box("brick", 5.6, T, 7.0, T + 0.4);
  p.box("shrub", 5.7, T + 0.4, 6.9, T + 1.0);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 3. Condo Tower: three-bay eight-storey concrete tower with rooftop plant.
function buildCondoTower() {
  const p = new Plan("condo-tower", "Condo Tower", "team");
  const g = buildGrid(p, {
    x0: -9,
    x1: 9,
    nb: 3,
    storeys: 10,
    courses: 4,
    clear: 4.5,
    cw: 2.6,
    fh: 0.8,
    floorT: 0.6,
    slabT: 0.6,
    mats: { floor: "concrete", col: "concrete", slab: "concrete" },
    foundationSegments: 4,
  });
  const T = g.topY;
  p.box("concrete", -5.0, T, -3.4, T + 0.9);
  p.box("concrete", 3.0, T, 4.6, T + 1.2);
  p.box("pumice", -0.9, T, 0.9, T + 1.4);
  p.box("lumber", 6.2, T, 6.8, T + 1.6);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 4. Townhomes Row: four narrow brick rowhouses of two and three storeys.
function buildTownhomes() {
  const p = new Plan("townhomes", "Townhomes Row", "team");
  const mats = { floor: "lumber", col: "brick", slab: "lumber" };
  const houses = [
    { x0: -9.25, x1: -4.85, storeys: 2 },
    { x0: -4.55, x1: -0.15, storeys: 3 },
    { x0: 0.15, x1: 4.55, storeys: 2 },
    { x0: 4.85, x1: 9.25, storeys: 3 },
  ];
  let gOffset = 0;
  for (const h of houses) {
    const g = buildGrid(p, {
      x0: h.x0,
      x1: h.x1,
      nb: 1,
      storeys: h.storeys,
      courses: 6,
      mats,
      foundationSegments: 2,
      groupOffset: gOffset,
    });
    gOffset += h.storeys;
    const cx = (h.x0 + h.x1) / 2;
    p.box("thatch", h.x0 + 0.4, g.topY, h.x1 - 0.4, g.topY + 0.5);
    p.box("concrete", cx + 0.7, g.topY + 0.5, cx + 1.5, g.topY + 2.1);
    p.box("shrub", cx - 1.4, g.topY + 0.5, cx - 0.3, g.topY + 1.1);
  }
  autoShields(p);
  autoTramp(p);
  return p;
}

// 5. Floating Lots: three pumice-deck lots lifted on piers over foundation pads.
function buildFloatingLots() {
  const p = new Plan("floating-lots", "Floating Lots", "team");
  const lots = [
    { x0: -8.7, x1: -3.3 },
    { x0: -2.7, x1: 2.7 },
    { x0: 3.3, x1: 8.7 },
  ];
  let gOffset = 0;
  for (const lot of lots) {
    const g = buildLiftedLot(p, {
      x0: lot.x0,
      x1: lot.x1,
      nb: 1,
      storeys: 3,
      courses: 8,
      mats: { col: "lumber", slab: "concrete" },
      groupOffset: gOffset,
    });
    gOffset += 3;
    const cx = (lot.x0 + lot.x1) / 2;
    p.box("shrub", cx - 1.7, g.topY, cx - 0.5, g.topY + 0.7);
    p.box("shrub", cx + 0.5, g.topY, cx + 1.7, g.topY + 0.7);
  }
  autoShields(p);
  autoTramp(p);
  return p;
}

// 6. Clubhouse Gazebo: four-bay two-storey pavilion with a rooftop pergola.
function buildClubGazebo() {
  const p = new Plan("club-gazebo", "Clubhouse Gazebo", "team");
  const g = buildGrid(p, {
    x0: -12,
    x1: 12,
    nb: 4,
    storeys: 2,
    courses: 10,
    mats: { floor: "concrete", col: "lumber", slab: "concrete" },
    foundationSegments: 5,
  });
  const T = g.topY;
  for (const [a, b] of [
    [-4.0, -3.4],
    [-1.2, -0.6],
    [0.6, 1.2],
    [3.4, 4.0],
  ])
    p.box("lumber", a, T, b, T + 2.2);
  p.box("lumber", -4.4, T + 2.2, 4.4, T + 2.8);
  p.box("brick", -11.0, T, -9.0, T + 0.6);
  p.box("shrub", -10.8, T + 0.6, -9.2, T + 1.4);
  p.box("brick", 9.0, T, 11.0, T + 0.6);
  p.box("shrub", 9.2, T + 0.6, 10.8, T + 1.4);
  p.box("brick", -0.4, T, 0.4, T + 0.6);
  p.box("shrub", -0.3, T + 0.6, 0.3, T + 1.0);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 7. Prepper Bunker: four-bay three-storey concrete blockhouse under thatch.
function buildPrepperBunker() {
  const p = new Plan("prepper-bunker", "Prepper Bunker", "team");
  const g = buildGrid(p, {
    x0: -12,
    x1: 12,
    nb: 4,
    storeys: 3,
    courses: 10,
    mats: { floor: "concrete", col: "concrete", slab: "concrete" },
    foundationSegments: 5,
  });
  const T = g.topY;
  p.box("thatch", -12, T, -4, T + 0.7);
  p.box("thatch", -4, T, 4, T + 0.7);
  p.box("thatch", 4, T, 12, T + 0.7);
  p.box("concrete", -9.5, T + 0.7, -7.5, T + 1.5);
  p.box("concrete", -2.0, T + 0.7, -0.5, T + 1.5);
  p.box("concrete", 2.0, T + 0.7, 3.5, T + 1.5);
  p.box("concrete", 8.0, T + 0.7, 10.0, T + 1.5);
  p.box("concrete", 0.5, T + 0.7, 1.3, T + 2.7);
  p.box("concrete", -7.5, T + 1.5, -6.2, T + 2.2);
  p.box("concrete", 8.8, T + 1.5, 10.0, T + 2.2);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 8. Garden Court: five-bay two-storey brick/lumber courtyard with trellises.
function buildGardenCourt() {
  const p = new Plan("garden-court", "Garden Court", "team");
  const g = buildGrid(p, {
    x0: -12.5,
    x1: 12.5,
    nb: 5,
    storeys: 2,
    courses: 10,
    mats: { floor: "concrete", col: "brick", slab: "lumber" },
    foundationSegments: 6,
  });
  const T = g.topY;
  for (const [a, b] of [
    [-7.0, -6.4],
    [-2.4, -1.8],
    [1.8, 2.4],
    [6.4, 7.0],
  ])
    p.box("lumber", a, T, b, T + 2.2);
  p.box("lumber", -7.4, T + 2.2, 7.4, T + 2.7);
  for (const [a, b] of [
    [-11.6, -10.2],
    [-9.0, -7.6],
    [7.6, 9.0],
    [10.2, 11.6],
  ]) {
    p.box("brick", a, T, b, T + 0.6);
    p.box("shrub", a + 0.2, T + 0.6, b - 0.2, T + 1.4);
  }
  autoShields(p);
  autoTramp(p);
  return p;
}

// --- neutral layout: The Neighborhood ------------------------------------
// Original loose-block take on The Neighborhood's neutral fort: dark granite
// twin towers (three columns, two tiers), beige side scaffold frames with
// concrete base columns, a lumber portal with a brown bridge beam, a central
// X cross-brace, an upper crate platform, and stacked power-up/hazard crates.
function buildNeighborhood() {
  const p = new Plan("neighborhood", "The Neighborhood", "neutral");

  // Five fixed foundation pads across the 27-unit footprint.
  const padEdges = [-13.5, -8, -2.5, 2.5, 8, 13.5];
  for (let i = 0; i < padEdges.length - 1; i++)
    p.box("foundation", padEdges[i], 0, padEdges[i + 1], 0.5, true);

  // Side scaffolds: concrete base columns, lumber slab, upper posts, lintel.
  for (const [fx0, fx1] of [
    [-13.5, -11.0],
    [11.0, 13.5],
  ]) {
    const posts = [
      [fx0, fx0 + 0.9],
      [fx1 - 0.9, fx1],
    ];
    for (const [a, b] of posts) p.box("concrete", a, 0.5, b, 3.5);
    p.box("lumber", fx0, 3.5, fx1, 4.1);
    for (const [a, b] of posts) p.box("lumber", a, 4.1, b, 8.5);
    p.box("lumber", fx0, 8.5, fx1, 9.1);
  }

  // Dark granite twin towers: three columns per tower, two tiers, top caps.
  for (const [tx0, tx1] of [
    [-10.8, -6.0],
    [6.0, 10.8],
  ]) {
    const { cols, edges } = gridEdges(tx0, tx1, 2, 0.9);
    gridColumns(p, "granite", cols, 0.5, 4.6, 2);
    gridSlab(p, "granite", edges, 4.6, 5.2);
    gridColumns(p, "granite", cols, 5.2, 9.2, 2);
    gridSlab(p, "granite", edges, 9.2, 9.8);
    for (const [ca, cb] of cols) p.box("granite", ca, 9.8, cb, 10.4);
  }

  // Central lumber portal: two lower columns, brown bridge beam, two upper
  // platform columns and a wide platform slab.
  p.courses("lumber", -3.4, -2.5, 0.5, 4.6, 2);
  p.courses("lumber", 2.5, 3.4, 0.5, 4.6, 2);
  p.box("brick", -6.0, 4.6, 6.0, 5.2);
  p.box("lumber", -3.6, 5.2, -2.8, 8.3);
  p.box("lumber", 2.8, 5.2, 3.6, 8.3);
  p.box("lumber", -4.4, 8.3, 4.4, 8.9);

  // Central X cross-brace: two crossing diagonals in the portal opening.
  // They share collideGroup 1 so the overlapping beams pass through each
  // other while still colliding with every other block. Size and angle fill
  // the opening corner-to-corner so each diagonal is wedged in compression.
  const openW = 5.6;
  const openH = 3.1;
  const beamT = 0.18;
  let th = Math.atan2(openH, openW);
  for (let i = 0; i < 24; i++)
    th = Math.atan2(openH - beamT * Math.cos(th), openW - beamT * Math.sin(th));
  const xLen = (openW - beamT * Math.sin(th)) / Math.cos(th);
  const xDeg = (th * 180) / Math.PI;
  p.b("lumber", 0, 6.75, xLen, beamT, xDeg, false, 1);
  p.b("lumber", 0, 6.75, xLen, beamT, -xDeg, false, 1);

  // 8 crates: 6 normal yellow, 2 red hazard. Two yellow-over-red stacks.
  crate(p, -4.7, 0.5, true);
  crate(p, -4.7, 0.5 + 2.02, false);
  crate(p, 0, 8.9, true);
  crate(p, 0, 8.9 + 2.02, false);
  crate(p, -1.15, 0.5, false);
  crate(p, 1.15, 0.5, false);
  crate(p, 4.7, 0.5, false);
  crate(p, 12.25, 9.1, false);

  p.trampolinePath = null;
  return p;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------
const TEAM_SPEC = {
  "split-level": 1,
  mansion: 1,
  "condo-tower": 1,
  townhomes: 1,
  "floating-lots": 1,
  "club-gazebo": 1,
  "prepper-bunker": 1,
  "garden-court": 1,
};
const NEUTRAL_SPEC = {
  neighborhood: 1,
};
const BUILDERS = {
  "split-level": buildSplitLevel,
  mansion: buildMansion,
  townhomes: buildTownhomes,
  "club-gazebo": buildClubGazebo,
  "garden-court": buildGardenCourt,
  "prepper-bunker": buildPrepperBunker,
  "floating-lots": buildFloatingLots,
  "condo-tower": buildCondoTower,
  neighborhood: buildNeighborhood,
};

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const index = {
    team: Object.keys(TEAM_SPEC),
    neutral: Object.keys(NEUTRAL_SPEC),
    special: [],
  };
  const detail = {};
  for (const [id, fn] of Object.entries(BUILDERS)) {
    const p = fn();
    const j = p.json();
    fs.writeFileSync(path.join(OUT_DIR, id + ".json"), JSON.stringify(j, null, 2) + "\n");
    detail[id] = j.blockCount;
  }
  fs.writeFileSync(path.join(OUT_DIR, "index.json"), JSON.stringify(index, null, 2) + "\n");
  console.log("generated:", JSON.stringify(detail));
}
main();

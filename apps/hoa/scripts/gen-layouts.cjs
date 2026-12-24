#!/usr/bin/env node
/*
 * THE HOA layout generator (pure Node, zero npm dependencies, fixed seed).
 * Writes layouts/<id>.json for the 15 canonical layouts plus layouts/index.json.
 * All coordinates are original to THE HOA. No external data is read.
 */
"use strict";
const fs = require("fs");
const path = require("path");

const OUT_DIR = process.env.OUT_DIR
  ? path.resolve(process.env.OUT_DIR)
  : process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(__dirname, "..", "dist", "layouts");
const RAD = Math.PI / 180;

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
  b(mat, x, y, w, h, angle = 0, fixed = false) {
    this.blocks.push({
      mat,
      x: r3(x),
      y: r3(y),
      w: r3(w),
      h: r3(h),
      angle: r3(angle),
      fixedToGround: !!fixed,
    });
  }
  // axis-aligned box from edges
  box(mat, x0, y0, x1, y1, fixed = false) {
    this.b(mat, (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, 0, fixed);
  }
  // horizontal slab split into n blocks between x0..x1 and y0..y1
  segs(mat, x0, x1, y0, y1, n, fixed = false) {
    const w = (x1 - x0) / n;
    for (let i = 0; i < n; i++) this.box(mat, x0 + i * w, y0, x0 + (i + 1) * w, y1, fixed);
  }
  // vertical wall split into n courses between y0..y1 over x0..x1
  courses(mat, x0, x1, y0, y1, n, fixed = false) {
    const h = (y1 - y0) / n;
    for (let i = 0; i < n; i++) this.box(mat, x0, y0 + i * h, x1, y0 + (i + 1) * h, fixed);
  }
  // rotated beam along centerline (x0,y0)-(x1,y1)
  beam(mat, x0, y0, x1, y1, thick, opts = {}) {
    const dx = x1 - x0,
      dy = y1 - y0;
    const L = Math.hypot(dx, dy);
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    this.b(mat, (x0 + x1) / 2, (y0 + y1) / 2, L, thick, angle, !!opts.fixed);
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
    const a = b.angle * RAD,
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
// Spawn point (x,y) is the character box center. Uses the tallest char in the
// list to pick the center so the shortest listed char stays within 0.6 above
// the floor (max height spread must stay <= 1.1).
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

function autoTramp(plan, opts = {}) {
  if (opts.side) {
    plan.trampolinePath = {
      ax: r3(opts.side[0]),
      ay: r3(opts.side[1]),
      bx: r3(opts.side[2]),
      by: r3(opts.side[1]),
    };
  } else {
    const bb = bbox(plan.blocks);
    const cx = (bb.minX + bb.maxX) / 2;
    const y = r3(bb.maxY + 2.6);
    plan.trampolinePath = { ax: r3(cx - 12), ay: y, bx: r3(cx + 12), by: y };
  }
}

// --- roof helpers ---------------------------------------------------------
function addSlope(plan, ex, ey, rx, ry, o) {
  const dx = rx - ex,
    dy = ry - ey,
    L = Math.hypot(dx, dy);
  const ux = dx / L,
    uy = dy / L;
  let nx = -uy,
    ny = ux;
  if (ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  const short = o.shorten ?? 0.28;
  const Lp = L - short;
  const t = o.t ?? 0.55;
  const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  // panel along slope: bottom line passes through eave corner, ends short of ridge
  const parts = o.parts ?? 1;
  for (let i = 0; i < parts; i++) {
    const f0 = i / parts,
      f1 = (i + 1) / parts;
    const l0 = Lp * f0,
      l1 = Lp * f1;
    const mx = ex + (ux * (l0 + l1)) / 2 + (nx * t) / 2;
    const my = ey + (uy * (l0 + l1)) / 2 + (ny * t) / 2;
    plan.b(o.mat, mx, my, l1 - l0, t, ang);
  }
  // rafters below panel
  const n = o.n ?? 3;
  const rt = o.rt ?? 0.36;
  for (let i = 0; i < n; i++) {
    const f = o.fs ? o.fs[i] : n === 1 ? 0.5 : 0.14 + (0.72 * i) / (n - 1);
    const px = ex + ux * Lp * f,
      py = ey + uy * Lp * f;
    let rl = o.rl ?? Math.min(1.35, Lp * 0.26);
    if (!o.fs && n > 1) rl = Math.min(rl, (0.72 * Lp) / (n - 1) - 0.14);
    plan.b(o.rafter, px - (nx * rt) / 2, py - (ny * rt) / 2, rl, rt, ang);
  }
}

function roof(plan, o) {
  const t = o.t ?? 0.55,
    rt = o.rt ?? 0.36;
  const so = {
    mat: o.panelMat ?? "thatch",
    rafter: o.rafterMat ?? "lumber",
    t,
    rt,
    n: o.n ?? 3,
    parts: o.parts ?? 1,
    shorten: o.shorten ?? 0.28,
    rl: o.rl,
  };
  addSlope(plan, o.xL, o.yEave, o.ridgeL, o.yRidge, so);
  addSlope(plan, o.xR, o.yEave, o.ridgeR, o.yRidge, so);
  const capMat = o.capMat ?? so.rafter;
  const capW = o.ridgeR - o.ridgeL + 2 * (o.capOver ?? 0.75);
  const capH = o.capH ?? 0.85;
  // sit the ridge cap on top of the panel ends so it only overlaps them slightly
  let maxTop = -Infinity;
  for (const [ex, ey, rx, ry] of [
    [o.xL, o.yEave, o.ridgeL, o.yRidge],
    [o.xR, o.yEave, o.ridgeR, o.yRidge],
  ]) {
    const dx = rx - ex,
      dy = ry - ey,
      L = Math.hypot(dx, dy);
    const ux = dx / L,
      uy = dy / L;
    let nx = -uy,
      ny = ux;
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    const short = o.shorten ?? 0.28;
    const topY = ry - uy * short + ny * t;
    if (topY > maxTop) maxTop = topY;
  }
  const capY = maxTop - 0.14 + capH / 2;
  plan.b(capMat, (o.ridgeL + o.ridgeR) / 2, capY, capW, capH, 0);
}

// vertical wall with a window gap: lower sill touches floor, upper pier touches ceiling/slab
function wallWin(plan, mat, x0, x1, yFloor, yCeil, o = {}) {
  const winAt = o.winAt ?? 1.0,
    winH = o.winH ?? 1.5;
  const upperH = yCeil - (yFloor + winAt + winH);
  if (upperH < 0.35) {
    // no room for a window: solid wall (optionally split in courses)
    if (o.courses) plan.courses(mat, x0, x1, yFloor, yCeil, o.courses);
    else plan.box(mat, x0, yFloor, x1, yCeil);
    return;
  }
  const sc = o.sillCourses ?? 1,
    hc = o.headCourses ?? 1;
  if (sc > 1) plan.courses(mat, x0, x1, yFloor, yFloor + winAt, sc);
  else plan.box(mat, x0, yFloor, x1, yFloor + winAt);
  if (hc > 1) plan.courses(mat, x0, x1, yFloor + winAt + winH, yCeil, hc);
  else plan.box(mat, x0, yFloor + winAt + winH, x1, yCeil);
  // slim window mullion keeps the wall load path connected and reads as a frame
  const mx = (x0 + x1) / 2;
  const mw = Math.min(0.28, (x1 - x0) * 0.35);
  plan.box(mat, mx - mw / 2, yFloor + winAt, mx + mw / 2, yFloor + winAt + winH);
}

// partition with doorway: base stub + header touching ceiling
function partition(plan, mat, x, yFloor, yCeil, t, o = {}) {
  const stub = o.stub ?? 0.8,
    doorH = o.doorH ?? 2.4;
  if (stub > 0.1) plan.box(mat, x - t / 2, yFloor, x + t / 2, yFloor + stub);
  const headTop = yFloor + stub + doorH;
  if (yCeil - headTop >= 0.2) plan.box(mat, x - t / 2, headTop, x + t / 2, yCeil);
  else plan.box(mat, x - t / 2, yFloor, x + t / 2, yCeil);
}

function chimney(plan, mat, x0, x1, y0, y1, o = {}) {
  const n = o.n ?? Math.max(2, Math.round((y1 - y0) / 2.6));
  plan.courses(mat, x0, x1, y0, y1, n);
  if (o.cap) {
    const capOver = o.capOver ?? 0.25;
    plan.box(o.capMat ?? mat, x0 - capOver, y1, x1 + capOver, y1 + 0.55);
  }
}

// ---------------------------------------------------------------------------
// Team layouts
// ---------------------------------------------------------------------------

// 1. Split-Level: garage wing (brick + thatch) beside a two-storey cedar house
function buildSplitLevel() {
  const p = new Plan("split-level", "Split-Level", "team");
  // foundation plinths 0..0.8 (6 anchors)
  p.segs("foundation", -16, 15, 0, 0.8, 6, true);
  const T0 = 1.4,
    T1 = 6.2,
    T2 = 11.0;
  // ground slab, one wide plank per room so every spawn footprint is fully supported
  p.box("lumber", -16, 0.8, -3.9, T0); // garage floor
  p.box("lumber", -3.9, 0.8, 5.4, T0); // living room
  p.box("lumber", 5.4, 0.8, 10.6, T0); // kitchen
  p.box("lumber", 10.6, 0.8, 15.0, T0); // dining nook
  // --- garage wing x -16..-3.9
  wallWin(p, "brick", -16, -15.1, T0, 5.6, {
    winAt: 1.2,
    winH: 1.4,
    sillCourses: 2,
    headCourses: 2,
  });
  p.segs("lumber", -16, -3.9, 5.6, 6.2, 2); // garage ceiling / roof base
  roof(p, {
    xL: -16,
    xR: -4.3,
    yEave: 6.2,
    ridgeL: -10.15,
    ridgeR: -10.15,
    yRidge: 9.8,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 5,
    parts: 3,
  });
  // workbench, shelves, mower, bike hooks
  p.box("furniture", -14.0, T0, -12.4, 2.5);
  p.box("lumber", -15.1, 4.5, -14.3, 4.8);
  p.box("furniture", -8.6, T0, -7.3, 2.3);
  p.box("lumber", -8.1, 2.3, -7.7, 3.6);
  p.box("furniture", -5.4, T0, -4.7, 1.9);
  spawn(p, -11.4, T0, ["mort", "chad", "nora", "gus"]);
  spawn(p, -6.4, T0, ["betty", "pete", "twins", "nora"]);

  // --- main house x -3.9..15, two storeys
  wallWin(p, "brick", -3.9, -3.0, T0, 5.6, {
    winAt: 1.2,
    winH: 1.5,
    sillCourses: 2,
    headCourses: 2,
  });
  wallWin(p, "brick", 14.1, 15.0, T0, 5.6, {
    winAt: 1.2,
    winH: 1.5,
    sillCourses: 2,
    headCourses: 2,
  });
  partition(p, "lumber", 5.4, T0, 5.6, 0.55, { stub: 0.9, doorH: 2.5 });
  partition(p, "lumber", 10.6, T0, 5.6, 0.55, { stub: 0.9, doorH: 2.5 });
  // storey1 ceiling slab, one block per room
  p.box("lumber", -3.9, 5.6, 5.4, 6.2);
  p.box("lumber", 5.4, 5.6, 10.6, 6.2);
  p.box("lumber", 10.6, 5.6, 15.0, 6.2);
  // storey2 walls
  wallWin(p, "lumber", -3.9, -3.2, T1, 10.4, {
    winAt: 1.1,
    winH: 1.5,
    sillCourses: 2,
    headCourses: 2,
  });
  wallWin(p, "lumber", 14.2, 15.0, T1, 10.4, {
    winAt: 1.1,
    winH: 1.5,
    sillCourses: 2,
    headCourses: 2,
  });
  p.courses("lumber", 15.0, 15.5, T1, 10.4, 3); // jettied upper wall
  // top slab, one block per room (extended over jettied bay)
  p.box("lumber", -3.9, 10.4, 5.6, T2);
  p.box("lumber", 5.6, 10.4, 10.6, T2);
  p.box("lumber", 10.6, 10.4, 15.5, T2);
  partition(p, "lumber", 5.6, T1, 10.4, 0.5, { stub: 0.8, doorH: 2.4 });
  partition(p, "lumber", 10.6, T1, 10.4, 0.5, { stub: 0.8, doorH: 2.4 });
  // main roof gable
  roof(p, {
    xL: -3.9,
    xR: 15.5,
    yEave: T2,
    ridgeL: 5.55,
    ridgeR: 5.55,
    yRidge: 17.7,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 7,
    parts: 3,
  });
  // exterior brick chimney on the far right, connected by brick lintel
  p.box("brick", 15.0, 1.4, 16.0, 2.6);
  chimney(p, "brick", 16.0, 17.2, 0.8, 18.6, { n: 7, cap: true, capMat: "concrete", capOver: 0.3 });
  // storey1 interior
  p.box("furniture", -2.9, T0, -1.9, 2.5); // sofa
  p.box("furniture", -2.7, 2.5, -2.1, 2.9);
  p.box("furniture", 3.6, T0, 4.7, 2.0); // side table
  p.box("lumber", 6.0, T0, 7.0, 2.9); // kitchen island/counter
  p.box("furniture", 6.1, 2.9, 6.9, 3.2);
  p.box("furniture", 9.3, T0, 10.2, 2.6); // fridge-ish cabinet
  p.box("furniture", 13.3, T0, 14.0, 2.2); // dining bench
  // storey2 interior
  p.box("furniture", -2.9, T1, -1.8, T1 + 1.0);
  p.box("furniture", 3.4, T1, 4.9, T1 + 1.1);
  p.box("furniture", 6.1, T1, 7.1, T1 + 0.9);
  p.box("furniture", 13.55, T1, 14.1, T1 + 1.0);
  p.box("lumber", 9.15, T1, 9.95, T1 + 2.1);
  // main spawns: 3 down, 3 up
  spawn(p, 1.5, T0, ["ron", "chad", "gus", "nora", "pete"]);
  spawn(p, 8.0, T0, ["mort", "ron", "chad", "gus"]);
  spawn(p, 12.3, T0, ["betty", "twins", "pete"]);
  spawn(p, 1.3, T1, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, 8.2, T1, ["betty", "pete", "nora", "twins"]);
  spawn(p, 12.7, T1, ["ron", "nora", "gus", "twins"]);
  // --- left porch deck x -22.5..-16 top 1.4
  p.segs("lumber", -22.5, -16, 0.8, 1.4, 3);
  p.box("foundation", -22.5, 0, -21.7, 0.8, true);
  p.box("foundation", -18.9, 0, -18.1, 0.8, true);
  p.box("lumber", -22.5, 1.4, -22.15, 3.2);
  p.box("lumber", -22.15, 2.8, -21.2, 3.08);
  p.box("furniture", -22.15, 1.4, -21.5, 2.3);
  p.box("furniture", -16.4, 1.4, -16.0, 2.3);
  spawn(p, -19.2, T0, ["pete", "betty", "twins", "nora", "gus"]);
  spawn(p, -17.25, T0, ["betty", "pete", "twins"]);
  // shrubs, planter, mailbox, stepping stones
  p.box("shrub", -24.6, 0, -22.5, 1.0);
  p.box("shrub", 17.2, 0, 18.8, 1.5);
  p.box("shrub", 18.8, 0, 19.7, 0.9);
  p.box("furniture", -25.5, 0, -24.6, 1.1);
  p.box("lumber", -25.3, 1.1, -24.8, 2.4);
  p.box("concrete", -21.7, 0, -18.9, 0.22);
  p.box("concrete", -18.1, 0, -16.0, 0.22);
  p.box("lumber", 15.0, 0, 15.8, 0.8);
  // extra detail pass: pendant lamps, window boxes, shelves, more topiary
  for (const [lx, ly] of [
    [-1.2, 5.08],
    [8.9, 5.08],
    [12.9, 5.08],
  ]) {
    p.box("lumber", lx - 0.05, ly + 0.22, lx + 0.05, 5.6);
    p.box("furniture", lx - 0.22, ly, lx + 0.22, ly + 0.22);
  }
  p.box("furniture", -16.55, 2.6, -15.6, 3.0);
  p.box("shrub", -16.5, 3.0, -15.9, 3.55);
  p.box("furniture", 15.0, 2.6, 15.55, 3.0);
  p.box("shrub", 15.05, 3.0, 15.5, 3.5);
  p.box("lumber", -4.8, 4.4, -3.9, 4.7);
  p.box("furniture", -4.65, 4.7, -4.1, 5.15);
  p.box("lumber", 13.3, 9.3, 14.2, 9.6);
  p.box("furniture", 13.55, 9.6, 14.05, 10.0);
  p.box("shrub", -27.4, 0, -25.5, 1.0);
  p.box("shrub", -28.3, 0, -27.4, 0.7);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 2. The McMansion: wide symmetrical brick two-storey with hip roof, ridge chimneys and paired verandas
function buildMansion() {
  const p = new Plan("mansion", "The McMansion", "team");
  p.segs("foundation", -16, 16, 0, 0.8, 8, true);
  const T0 = 1.4,
    T1 = 6.2,
    T2 = 11.0;
  const rooms = [
    [-16, -9.5],
    [-9.5, -2.5],
    [-2.5, 2.5],
    [2.5, 9.5],
    [9.5, 16],
  ];
  for (const [a, b] of rooms) p.box("lumber", a, 0.8, b, T0);
  // brick exterior walls, two storeys, with tall windows and stone sills
  for (const [x0, x1] of [
    [-16, -15.1],
    [15.1, 16],
  ]) {
    wallWin(p, "brick", x0, x1, T0, 5.6, { winAt: 1.2, winH: 1.6, sillCourses: 2, headCourses: 2 });
    p.box("concrete", x0 - 0.12, 2.6, x1 + 0.12, 2.8); // sill ledge
    wallWin(p, "brick", x0, x1, T1, 10.4, {
      winAt: 1.1,
      winH: 1.6,
      sillCourses: 2,
      headCourses: 2,
    });
    p.box("concrete", x0 - 0.12, 7.3, x1 + 0.12, 7.5);
  }
  // ground partitions at room seams
  for (const x of [-9.5, -2.5, 2.5, 9.5])
    partition(p, "lumber", x, T0, 5.6, 0.6, { stub: 1.0, doorH: 2.4 });
  for (const [a, b] of rooms) p.box("lumber", a, 5.6, b, T1);
  // upper floor: open grand hall centre, bedrooms on the wings
  partition(p, "lumber", -9.5, T1, 10.4, 0.6, { stub: 0.9, doorH: 2.4 });
  partition(p, "lumber", 9.5, T1, 10.4, 0.6, { stub: 0.9, doorH: 2.4 });
  p.box("lumber", -16, 10.4, -9.5, T2);
  p.box("lumber", -9.5, 10.4, 9.5, T2);
  p.box("lumber", 9.5, 10.4, 16, T2);
  // hip roof with a short flat ridge
  roof(p, {
    xL: -16,
    xR: 16,
    yEave: T2,
    ridgeL: -4,
    ridgeR: 4,
    yRidge: 16.6,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 9,
    parts: 3,
    capH: 1.0,
  });
  // paired brick chimneys standing on the ridge cap
  const capTop = bbox(p.blocks).maxY;
  for (const cx of [-4.2, 4.2]) {
    p.box("concrete", cx - 0.35, capTop, cx + 0.35, capTop + 0.9);
    p.box("concrete", cx - 0.45, capTop + 0.9, cx + 0.45, capTop + 1.15);
  }
  for (const cx of [-2.6, 2.6]) {
    chimney(p, "brick", cx - 0.65, cx + 0.65, capTop, capTop + 3.3, {
      n: 4,
      cap: true,
      capMat: "concrete",
      capOver: 0.28,
    });
  }
  // --- paired verandas with columns, capitals and lean-to thatch roofs
  for (const side of [-1, 1]) {
    const X = (u, v) => (side < 0 ? [-v, -u] : [u, v]);
    const [sx0, sx1] = X(16, 21.5);
    p.box("lumber", sx0, 0.8, sx1, 1.4);
    for (const ax of [20.9, 16.5]) {
      const x = side * ax;
      const frac = (21.5 - ax) / 5.5;
      const yb = 5.9 + frac * (7.0 - 5.9);
      p.box("lumber", x - 0.3, 1.4, x + 0.3, yb - 0.28);
      p.box("furniture", x - 0.46, yb - 0.28, x + 0.46, yb);
    }
    addSlope(p, side * 21.5, 5.9, side * 16, 7.0, {
      mat: "thatch",
      rafter: "lumber",
      t: 0.5,
      rt: 0.32,
      n: 2,
      parts: 2,
      shorten: 0.02,
      rl: 0.9,
      fs: [0.34, 0.66],
    });
    const [f0, f1] = X(16.86, 17.5);
    p.box("furniture", f0, 1.4, f1, 2.1);
    p.box("shrub", f0 + 0.05, 2.1, f1 - 0.05, 2.68);
  }
  // ground interior furniture (clear of spawns)
  p.box("furniture", -15.1, T0, -14.4, 3.3); // cabinet
  p.box("furniture", -11.1, T0, -10.4, 2.2); // side table
  p.box("furniture", -2.2, T0, -1.55, 2.6); // console
  p.box("furniture", 1.55, T0, 2.2, 2.9); // palm pot
  p.box("shrub", 1.65, 2.9, 2.1, 3.7);
  p.box("furniture", 10.1, T0, 11.0, 2.3); // dining table
  p.box("furniture", 14.0, T0, 15.1, 3.4); // hutch
  p.box("lumber", 6.4, T0, 7.6, 2.7); // sideboard
  // upper interior furniture
  p.box("furniture", -15.1, T1, -14.2, T1 + 2.6); // bed
  p.box("furniture", -11.0, T1, -10.2, T1 + 1.2); // dresser
  p.box("furniture", -8.8, T1, -6.8, T1 + 1.2); // settee
  p.box("lumber", 6.4, T1, 7.6, T1 + 2.5); // bookcase
  p.box("furniture", 8.0, T1, 8.8, T1 + 1.0);
  p.box("furniture", 14.1, T1, 15.1, T1 + 2.6); // bed
  p.box("furniture", 9.8, T1, 10.9, T1 + 1.0); // desk
  // garden hedges and topiary along the ground outside the verandas
  p.box("shrub", -24.6, 0, -21.5, 1.1);
  p.box("shrub", -25.8, 0, -24.6, 0.8);
  p.box("shrub", 21.5, 0, 24.4, 1.1);
  p.box("shrub", 24.4, 0, 25.4, 0.8);
  p.box("lumber", -26.8, 0, -25.8, 0.9);
  p.box("lumber", 25.4, 0, 26.4, 0.9);
  p.box("furniture", -26.4, 0.9, -26.2, 2.2);
  p.box("furniture", 26.2, 0.9, 26.4, 2.2);
  // spawn points: 3 ground rooms, 3 upper rooms, 4 veranda spots
  spawn(p, -12.5, T0, ["ron", "chad", "gus", "nora", "pete"]);
  spawn(p, 0.0, T0, ["mort", "ron", "chad", "gus"]);
  spawn(p, 12.5, T0, ["betty", "twins", "pete", "nora"]);
  spawn(p, -12.7, T1, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, 0.0, T1, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, 12.7, T1, ["betty", "pete", "nora", "twins", "gus"]);
  spawn(p, -18.7, T0, ["hank", "mort", "ron", "chad", "gus"]);
  spawn(p, 18.7, T0, ["hank", "mort", "ron", "chad", "gus"]);
  // extra detail pass: window boxes on brick sills, ceiling moldings, decor, topiary
  p.box("shrub", -29.4, 0, -28.6, 0.9);
  p.box("shrub", -30.1, 0, -29.4, 0.6);
  p.box("shrub", 28.3, 0, 29.1, 0.9);
  p.box("shrub", 29.1, 0, 29.8, 0.6);
  for (const [a, b, y0, y1] of [
    [-8, -5.5, 5.3, 5.6],
    [-1.2, 1.2, 5.3, 5.6],
    [11, 14, 5.3, 5.6],
    [-8, -5.8, 10.1, 10.4],
    [2, 4.4, 10.1, 10.4],
    [11, 14, 10.1, 10.4],
  ]) {
    p.box("lumber", a, y0, b, y1);
  }
  p.box("furniture", -15.0, 3.3, -14.5, 3.9);
  p.box("furniture", -11.0, 2.2, -10.5, 2.6);
  p.box("shrub", -10.95, 2.6, -10.55, 3.2);
  p.box("furniture", 6.7, 2.7, 7.3, 3.4);
  p.box("furniture", -10.9, T1 + 1.2, -10.35, T1 + 1.8);
  p.box("furniture", 10.05, T1 + 1.0, 10.55, T1 + 1.5);
  p.box("shrub", 10.1, T1 + 1.5, 10.5, T1 + 2.1);
  p.box("shrub", -27.9, 0, -26.8, 1.3);
  p.box("shrub", -28.6, 0, -27.9, 0.75);
  p.box("shrub", 26.4, 0, 27.6, 1.3);
  p.box("shrub", 27.6, 0, 28.3, 0.75);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 3. Townhomes Row: three attached narrow townhouses with different heights and roofs
function buildTownhomes() {
  const p = new Plan("townhomes", "Townhomes Row", "team");
  p.segs("foundation", -18, 18, 0, 0.8, 9, true);
  const T0 = 1.4,
    T1 = 6.2,
    T2 = 11.0,
    T3 = 15.8;
  // ground slabs per unit
  p.box("lumber", -18, 0.8, -6, T0);
  p.box("lumber", -6, 0.8, 6, T0);
  p.box("lumber", 6, 0.8, 18, T0);
  // upper slabs: unit A [-18,-6], unit B interior [-5,5], unit C [6,18], B top [-6,6]
  p.box("lumber", -18, 5.6, -6, T1);
  p.box("lumber", -18, 10.4, -6, T2);
  p.box("lumber", -5, 5.6, 5, T1);
  p.box("lumber", -5, 10.4, 5, T2);
  p.box("lumber", -6, 15.2, 6, T3);
  p.box("lumber", 6, 5.6, 18, T1);
  p.box("lumber", 6, 10.4, 18, T2);
  // party walls (thick shared walls) between units, split per storey so slabs never overlap them
  for (const [y0, y1] of [
    [T0, 5.6],
    [T1, 10.4],
    [T2, 15.2],
  ]) {
    p.courses("brick", -6.0, -5.0, y0, y1, 2);
    p.courses("brick", 5.0, 6.0, y0, y1, 2);
  }
  // outer walls: left unit brick 2 storeys, right unit brick 2 storeys
  for (const [yF, yC] of [
    [T0, 5.6],
    [T1, 10.4],
  ]) {
    wallWin(p, "brick", -18, -17.1, yF, yC, {
      winAt: 1.1,
      winH: 1.5,
      sillCourses: 2,
      headCourses: 2,
    });
    wallWin(p, "brick", 17.1, 18, yF, yC, {
      winAt: 1.1,
      winH: 1.5,
      sillCourses: 2,
      headCourses: 2,
    });
  }
  // unit interior partitions (doorway headers + stubs)
  for (const x of [-12.4, -9.3]) {
    partition(p, "lumber", x, T0, 5.6, 0.5, { stub: 0.8, doorH: 2.4 });
    partition(p, "lumber", x, T1, 10.4, 0.5, { stub: 0.8, doorH: 2.4 });
  }
  for (const x of [-2.9, 2.9]) {
    partition(p, "lumber", x, T0, 5.6, 0.5, { stub: 0.8, doorH: 2.4 });
    partition(p, "lumber", x, T1, 10.4, 0.5, { stub: 0.8, doorH: 2.4 });
    partition(p, "lumber", x, T2, 15.2, 0.5, { stub: 0.8, doorH: 2.4 });
  }
  for (const x of [9.3, 12.4]) {
    partition(p, "lumber", x, T0, 5.6, 0.5, { stub: 0.8, doorH: 2.4 });
    partition(p, "lumber", x, T1, 10.4, 0.5, { stub: 0.8, doorH: 2.4 });
  }
  // unit roofs
  roof(p, {
    xL: -18,
    xR: -6.35,
    yEave: T2,
    ridgeL: -12.175,
    ridgeR: -12.175,
    yRidge: 15.2,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 4,
    parts: 2,
  });
  roof(p, {
    xL: -6,
    xR: 6,
    yEave: T3,
    ridgeL: 0,
    ridgeR: 0,
    yRidge: 21.4,
    panelMat: "lumber",
    rafterMat: "brick",
    n: 5,
    parts: 2,
  });
  roof(p, {
    xL: 6.35,
    xR: 18,
    yEave: T2,
    ridgeL: 9.9,
    ridgeR: 14.5,
    yRidge: 15.0,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 4,
    parts: 2,
  });
  // brick chimney standing on unit A roof ridge cap
  const aTop = bbox(p.blocks.filter((b) => b.x < -5.5)).maxY;
  chimney(p, "brick", -12.775, -11.575, aTop, aTop + 2.2, {
    n: 2,
    cap: true,
    capMat: "concrete",
    capOver: 0.25,
  });
  // unit A (left) furniture + spawns
  p.box("furniture", -17.1, T0, -16.3, 2.9);
  p.box("furniture", -10.6, T0, -9.7, 2.4);
  p.box("furniture", -17.1, T1, -16.2, T1 + 1.1);
  p.box("furniture", -10.25, T1, -9.55, T1 + 1.3);
  p.box("lumber", -7.0, T0, -6.4, 2.6);
  // unit B (centre, 3 storeys) furniture
  p.box("furniture", -4.6, T0, -3.4, 2.4);
  p.box("furniture", 3.4, T0, 4.6, 2.9);
  p.box("furniture", -4.6, T1, -3.5, T1 + 1.1);
  p.box("furniture", 3.5, T1, 4.6, T1 + 1.2);
  p.box("lumber", 1.5, T2, 2.4, T2 + 1.6);
  p.box("furniture", -4.6, T2, -3.5, T2 + 1.0);
  // unit C (right) furniture
  p.box("furniture", 6.05, T0, 6.65, 2.5);
  p.box("furniture", 15.4, T0, 16.9, 3.0);
  p.box("furniture", 6.05, T1, 6.8, T1 + 1.2);
  p.box("furniture", 15.3, T1, 16.6, T1 + 2.3);
  // window flower boxes resting on the brick sills
  p.box("furniture", -18.55, 2.5, -17.8, 2.92);
  p.box("shrub", -18.5, 2.92, -17.9, 3.5);
  p.box("furniture", 17.8, 2.5, 18.55, 2.92);
  p.box("shrub", 17.9, 2.92, 18.5, 3.5);
  p.box("furniture", -18.55, 7.3, -17.8, 7.72);
  p.box("shrub", -18.5, 7.72, -17.9, 8.3);
  p.box("furniture", 17.8, 7.3, 18.55, 7.72);
  p.box("shrub", 17.9, 7.72, 18.5, 8.3);
  // stoops + shrubs at both ends
  p.box("lumber", -20.4, 0.4, -18.0, 0.8);
  p.box("lumber", 18.0, 0.4, 20.4, 0.8);
  p.box("shrub", -22.6, 0, -20.4, 1.3);
  p.box("shrub", -23.8, 0, -22.6, 0.8);
  p.box("shrub", 20.4, 0, 22.4, 1.3);
  p.box("shrub", 22.4, 0, 23.5, 0.8);
  // shared walkway pavers under the stoops (touch foundation)
  p.box("concrete", -20.4, 0, -19.2, 0.4);
  p.box("concrete", 19.2, 0, 20.4, 0.4);
  // spawns: A 4, B 4, C 3 = 11
  spawn(p, -14.9, T0, ["ron", "chad", "nora", "gus", "pete"]);
  spawn(p, -8.0, T0, ["betty", "pete", "twins", "nora"]);
  spawn(p, -14.9, T1, ["mort", "ron", "chad", "gus"]);
  spawn(p, -8.2, T1, ["betty", "pete", "twins"]);
  spawn(p, -0.2, T0, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, -0.2, T1, ["mort", "ron", "nora", "gus"]);
  spawn(p, -0.2, T2, ["betty", "pete", "twins", "nora"]);
  spawn(p, 7.7, T0, ["betty", "twins", "pete", "nora"]);
  spawn(p, 14.2, T0, ["mort", "ron", "chad", "gus"]);
  spawn(p, 7.8, T1, ["betty", "pete", "nora", "twins"]);
  spawn(p, 14.0, T1, ["mort", "ron", "chad", "gus", "pete"]);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 4. Clubhouse Gazebo: open pavilion with columns, crossbeams, bar, picnic table and stage
function buildClubGazebo() {
  const p = new Plan("club-gazebo", "Clubhouse Gazebo", "team");
  const F = 1.0,
    D = 1.6;
  p.segs("concrete", -20, 20, 0, F, 8, true);
  for (const [a, b] of [
    [-20.5, -18.6],
    [-18.6, -13.2],
    [-13.2, -8.0],
    [-8.0, -2.8],
    [-2.8, 2.8],
    [2.8, 8.0],
    [8.0, 13.2],
    [13.2, 18.6],
    [18.6, 20.5],
  ])
    p.box("lumber", a, F, b, D);
  const cols = [-18.6, -13.2, -8.0, -2.8, 2.8, 8.0, 13.2, 18.6];
  // column bases, shafts, capitals (3 blocks each)
  for (const x of cols) {
    p.box("brick", x - 0.5, D, x + 0.5, D + 0.55);
    p.box("lumber", x - 0.36, D + 0.55, x + 0.36, 8.3);
    p.box("furniture", x - 0.5, 8.3, x + 0.5, 8.75);
  }
  // eave beam segments resting on the capitals
  p.segs("lumber", -20.5, 20.5, 8.75, 9.5, 7);
  // lower decorative cross-ties between columns
  for (let i = 0; i < cols.length - 1; i++) {
    p.box("lumber", cols[i] + 0.36, 7.0, cols[i + 1] - 0.36, 7.42);
  }
  // roof (hip with short ridge)
  roof(p, {
    xL: -20.5,
    xR: 20.5,
    yEave: 9.5,
    ridgeL: -3.2,
    ridgeR: 3.2,
    yRidge: 15.2,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 10,
    parts: 3,
    capH: 0.9,
  });
  // hanging lanterns along the beam
  for (const x of [-15.9, -5.4, 0.0, 5.4, 15.9]) {
    p.box("lumber", x - 0.08, 8.15, x + 0.08, 8.75);
    p.box("furniture", x - 0.3, 7.65, x + 0.3, 8.15);
  }
  // bay 2: bar counter, wall shelf spanning the columns, bottles
  p.box("lumber", -12.7, D, -8.5, 2.6);
  p.box("furniture", -12.5, 2.6, -8.7, 2.85);
  p.box("lumber", -12.84, 4.2, -8.5, 4.55);
  p.box("furniture", -12.3, 4.55, -11.8, 5.05);
  p.box("furniture", -11.1, 4.55, -10.5, 4.92);
  p.box("furniture", -9.6, 4.55, -9.0, 5.0);
  // bay 5: picnic table + separate benches resting on the deck
  p.box("lumber", 4.2, D, 6.6, 2.55);
  p.box("furniture", 3.2, D, 4.0, 2.15);
  p.box("furniture", 6.8, D, 7.6, 2.15);
  // bay 6: low stage platform + speakers + spawn on top
  p.box("lumber", 8.8, D, 12.4, 2.2);
  p.box("furniture", 8.9, 2.2, 9.6, 3.6);
  p.box("furniture", 11.6, 2.2, 12.3, 3.6);
  // bay 7: two deck planters + bunting rails
  p.box("furniture", 13.7, D, 14.3, 2.15);
  p.box("shrub", 13.75, 2.15, 14.25, 2.75);
  p.box("furniture", 17.7, D, 18.25, 2.15);
  p.box("shrub", 17.75, 2.15, 18.2, 2.7);
  // deck railing ends + steps
  p.box("lumber", -20.5, D, -20.15, 3.5);
  p.box("lumber", -20.15, 3.2, -19.0, 3.48);
  p.box("lumber", 20.15, D, 20.5, 3.5);
  p.box("lumber", 19.0, 3.2, 20.15, 3.48);
  p.box("lumber", -22.4, 0.85, -20.5, 1.3);
  p.box("lumber", -23.4, 0.35, -22.4, 0.85);
  p.box("lumber", 20.5, 0.85, 22.4, 1.3);
  p.box("lumber", 22.4, 0.35, 23.4, 0.85);
  // shrubs around the steps
  p.box("shrub", -26.0, 0, -23.4, 1.4);
  p.box("shrub", -27.4, 0, -26.0, 0.85);
  p.box("shrub", 23.4, 0, 25.8, 1.4);
  p.box("shrub", 25.8, 0, 27.0, 0.85);
  // menu sign board resting on a post at left of steps
  p.box("lumber", -24.2, 1.4, -23.7, 4.0);
  p.box("lumber", -24.85, 4.0, -23.05, 4.85);
  // spawn points: bay1 x2, bay3 x2, bay4 x1, stage x1, bay7 x2 = 8
  spawn(p, -16.8, D, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, -14.7, D, ["betty", "pete", "twins", "nora"]);
  spawn(p, -6.4, D, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, -4.0, D, ["betty", "pete", "twins", "nora"]);
  spawn(p, 0.0, D, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, 10.6, 2.2, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, 15.0, D, ["mort", "ron", "chad", "nora", "gus"]);
  spawn(p, 17.0, D, ["betty", "pete", "twins", "nora"]);
  // extra detail pass: bottles, glasses, banners, bay4 planters, ridge vent, lanterns
  p.box("furniture", -11.75, 4.55, -11.25, 4.95);
  p.box("furniture", -10.45, 4.55, -9.95, 4.9);
  p.box("furniture", -8.95, 4.55, -8.55, 4.92);
  p.box("furniture", -11.9, 2.85, -11.4, 3.15);
  p.box("furniture", -10.3, 2.85, -9.8, 3.1);
  p.box("furniture", -9.2, 2.85, -8.8, 3.1);
  p.box("furniture", 8.36, 4.0, 8.92, 5.4);
  p.box("furniture", 12.28, 4.0, 12.84, 5.4);
  for (const [x0, x1] of [
    [-2.3, -1.85],
    [1.85, 2.3],
  ]) {
    p.box("furniture", x0, D, x1, 2.3);
    p.box("shrub", x0 + 0.04, 2.3, x1 - 0.04, 2.85);
  }
  for (const x of [-10.4, 10.4]) {
    p.box("lumber", x - 0.08, 8.15, x + 0.08, 8.75);
    p.box("furniture", x - 0.3, 7.65, x + 0.3, 8.15);
  }
  const gazTop = bbox(p.blocks).maxY;
  p.box("concrete", -0.55, gazTop, 0.55, gazTop + 1.1);
  p.box("concrete", -0.7, gazTop + 1.1, 0.7, gazTop + 1.4);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 5. Garden Court: greenhouse, brick beds, giant tree and a vine-covered pergola
function buildGardenCourt() {
  const p = new Plan("garden-court", "Garden Court", "team");
  p.segs("foundation", -18, 18, 0, 0.8, 6, true);
  const T0 = 1.4;
  // ground slab: greenhouse, court+pergola, right garden
  p.box("lumber", -18, 0.8, -9.5, T0);
  p.box("lumber", -9.5, 0.8, 9.5, T0);
  p.box("lumber", 9.5, 0.8, 18, T0);
  // --- greenhouse x -18..-9.5 (lumber frame, thatch panel roof)
  for (const [x0, x1] of [
    [-18, -17.3],
    [-10.2, -9.5],
  ]) {
    wallWin(p, "lumber", x0, x1, T0, 5.8, {
      winAt: 1.1,
      winH: 2.3,
      sillCourses: 2,
      headCourses: 1,
    });
  }
  roof(p, {
    xL: -18,
    xR: -9.5,
    yEave: 5.8,
    ridgeL: -13.75,
    ridgeR: -13.75,
    yRidge: 8.5,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 6,
    parts: 3,
    t: 0.42,
    rt: 0.28,
    rl: 0.95,
  });
  // greenhouse shelves, pots and plants (all touch walls/slabs)
  p.box("lumber", -17.3, 2.1, -16.6, 2.4);
  p.box("furniture", -17.0, 2.4, -16.4, 2.9);
  p.box("shrub", -16.9, 2.9, -16.5, 3.5);
  p.box("lumber", -10.9, 2.1, -10.2, 2.4);
  p.box("furniture", -10.8, 2.4, -10.3, 2.85);
  p.box("shrub", -10.75, 2.85, -10.35, 3.4);
  p.box("furniture", -15.6, T0, -14.8, 2.3);
  p.box("shrub", -15.55, 2.3, -14.85, 3.3);
  p.box("furniture", -11.8, T0, -10.9, 2.2);
  p.box("shrub", -11.75, 2.2, -10.95, 3.1);
  // --- courtyard: tree trunk and canopy
  p.courses("lumber", -8.4, -7.4, T0, 6.0, 3);
  p.box("shrub", -8.8, 6.0, -7.0, 8.0);
  p.box("shrub", -9.9, 6.4, -8.8, 7.6);
  p.box("shrub", -7.0, 6.4, -6.1, 7.8);
  p.box("shrub", -8.3, 8.0, -7.3, 9.2);
  p.box("shrub", -9.9, 7.6, -8.8, 8.5);
  p.box("shrub", -7.0, 7.8, -6.3, 8.7);
  // --- pergola x -5.8..5.8 with four posts, beams, slats, vines and lanterns
  for (const x of [-5.5, -1.9, 1.9, 5.5]) {
    p.courses("lumber", x - 0.3, x + 0.3, T0, 6.4, 2);
    p.box("lumber", x - 0.45, 6.4, x + 0.45, 6.65);
  }
  // corbel braces from outer posts to the beam
  p.beam("lumber", -5.2, 5.2, -4.3, 6.3, 0.28);
  p.beam("lumber", 5.2, 5.2, 4.3, 6.3, 0.28);
  // top beam segments
  p.segs("lumber", -6.1, 6.1, 6.65, 7.25, 5);
  // slats resting on top of the beam
  for (const x of [-4.4, -2.2, 0.0, 2.2, 4.4]) {
    p.b("lumber", x, 7.48, 2.2, 0.24, 12);
  }
  // hanging lanterns
  for (const x of [-3.7, 0.0, 3.7]) {
    p.box("lumber", x - 0.07, 6.25, x + 0.07, 6.65);
    p.box("furniture", x - 0.26, 5.85, x + 0.26, 6.25);
  }
  // vines clinging to the posts (side faces only, never overlapping the posts)
  p.box("shrub", -6.45, 3.9, -5.8, 4.9);
  p.box("shrub", -5.2, 3.9, -4.55, 4.8);
  p.box("shrub", 5.8, 3.9, 6.45, 4.9);
  p.box("shrub", 4.55, 3.95, 5.2, 4.85);
  p.box("shrub", -2.9, 3.9, -2.2, 4.9);
  p.box("shrub", 2.2, 3.9, 2.9, 4.9);
  // --- right garden: raised brick beds, shrubs, walkway, wall
  p.box("brick", 8.5, T0, 11.5, 2.4);
  p.box("shrub", 8.5, 2.4, 9.6, 4.1);
  p.box("shrub", 8.9, 4.1, 9.6, 4.9);
  p.box("brick", 13.4, T0, 16.5, 2.4);
  p.box("shrub", 15.4, 2.4, 16.5, 4.2);
  p.box("shrub", 15.4, 4.2, 16.2, 4.95);
  // right boundary brick garden wall with cap
  p.courses("brick", 17.1, 18, T0, 3.9, 3);
  p.box("concrete", 16.95, 3.9, 18.15, 4.3);
  p.box("brick", 16.4, T0, 17.1, 4.1);
  p.box("concrete", 16.25, 4.1, 17.25, 4.45);
  // terracotta garden pots along the pergola court
  // wing wall left of greenhouse for silhouette (brick), topiary, shrub and planter
  p.box("brick", -19.3, 0, -18, 2.4);
  p.box("concrete", -19.45, 2.4, -17.85, 2.75);
  p.box("shrub", -19.2, 2.75, -18.1, 3.5);
  p.box("shrub", -21.0, 0, -19.3, 1.1);
  p.box("furniture", -22.2, 0, -21.0, 0.95);
  p.box("lumber", -21.9, 0.95, -21.3, 2.2);
  // extra detail: upper greenhouse shelves with pots, picket extension, wing topiary
  p.box("lumber", -17.3, 4.95, -16.6, 5.2);
  p.box("furniture", -17.1, 5.2, -16.6, 5.6);
  p.box("lumber", -10.9, 4.95, -10.2, 5.2);
  p.box("furniture", -10.75, 5.2, -10.3, 5.6);
  p.box("lumber", 21.7, 0, 22.1, 1.3);
  p.box("lumber", 22.1, 0, 22.5, 1.3);
  p.box("shrub", -18.9, 4.1, -18.4, 4.6);
  // spawns: pergola 3, court 1, greenhouse 1, right path 1, bed tops 2 = 8
  spawn(p, -3.7, T0, ["ron", "chad", "nora", "gus", "pete"]);
  spawn(p, 0.0, T0, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, 3.7, T0, ["betty", "pete", "twins", "nora", "gus"]);
  spawn(p, -6.7, T0, ["pete", "betty", "twins"]);
  spawn(p, -14.0, T0, ["mort", "ron", "chad", "nora", "gus"]);
  spawn(p, 12.45, T0, ["pete", "betty", "twins"]);
  spawn(p, 10.55, 2.4, ["pete", "betty", "twins", "nora"]);
  spawn(p, 14.4, 2.4, ["hank", "ron", "mort", "chad"]);
  // extra detail pass: canopy clusters, lanterns, wall planters, picket fence, greenhouse trellis, fountain
  p.box("shrub", -8.3, 9.2, -7.3, 9.9);
  p.box("shrub", -8.8, 8.0, -8.3, 8.7);
  p.box("shrub", -7.0, 8.7, -6.4, 9.4);
  p.box("shrub", -6.1, 7.4, -5.3, 8.0);
  for (const x of [-5.0, 5.0]) {
    p.box("lumber", x - 0.07, 6.25, x + 0.07, 6.65);
    p.box("furniture", x - 0.26, 5.85, x + 0.26, 6.25);
  }
  p.box("furniture", 16.98, 4.3, 17.58, 4.75);
  p.box("shrub", 17.03, 4.75, 17.53, 5.35);
  p.box("furniture", 17.58, 4.3, 18.12, 4.7);
  p.box("shrub", 17.63, 4.7, 18.07, 5.3);
  p.box("furniture", 16.5, 4.45, 17.0, 4.9);
  p.box("shrub", 16.55, 4.9, 16.95, 5.45);
  p.box("shrub", -18.9, 3.5, -18.4, 4.1);
  p.box("shrub", 18.0, 0, 19.3, 1.2);
  p.box("shrub", 19.3, 0, 20.0, 0.75);
  p.box("furniture", 20.0, 0, 20.8, 1.0);
  p.box("lumber", 20.3, 1.0, 20.6, 2.3);
  p.box("furniture", 20.1, 2.3, 20.78, 2.85);
  p.box("lumber", 20.8, 0, 21.25, 1.3);
  p.box("lumber", 21.25, 0, 21.7, 1.3);
  p.box("shrub", -23.3, 0, -22.2, 0.9);
  p.box("shrub", -24.0, 0, -23.3, 0.6);
  p.box("lumber", -17.3, 4.85, -17.0, 5.1);
  p.box("lumber", -17.3, 5.2, -17.0, 5.45);
  p.box("lumber", -17.3, 5.5, -17.0, 5.72);
  p.box("furniture", -17.25, T0, -16.65, 2.0);
  p.box("furniture", -13.1, T0, -12.4, 2.2);
  p.box("shrub", -13.05, 2.2, -12.45, 3.0);
  p.box("furniture", -9.5, T0, -8.45, 2.25);
  p.box("concrete", -9.3, 2.25, -8.65, 2.55);
  p.box("lumber", -9.05, 2.55, -8.9, 3.2);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 6. Prepper Bunker: heavy concrete stronghold under a thatch mound with lookout tower
function buildPrepperBunker() {
  const p = new Plan("prepper-bunker", "Prepper Bunker", "team");
  const F = 1.0,
    T0 = 1.8,
    T1 = 6.8,
    T2 = 11.8;
  p.segs("concrete", -14, 14, 0, F, 8, true);
  // buttress footings (anchors 9,10)
  p.box("concrete", -17.6, 0, -16.6, 0.85, true);
  p.box("concrete", 16.6, 0, 17.6, 0.85, true);
  // buttress steps + blast screens
  p.courses("concrete", -16.6, -15.3, 0, 1.7, 2);
  p.courses("concrete", -15.3, -14.35, 0, 3.3, 3);
  p.courses("concrete", 15.3, 16.6, 0, 1.7, 2);
  p.courses("concrete", 14.35, 15.3, 0, 3.3, 3);
  // ground slab (two stacked layers, three room blocks)
  for (const [a, b] of [
    [-14, -4.0],
    [-4.0, 4.0],
    [4.0, 14],
  ]) {
    p.box("concrete", a, 1.0, b, 1.27);
    p.box("concrete", a, 1.27, b, 1.54);
    p.box("concrete", a, 1.54, b, T0);
  }
  // thick ground-floor exterior walls with firing slits
  for (const [x0, x1] of [
    [-14, -12.8],
    [12.8, 14],
  ]) {
    wallWin(p, "concrete", x0, x1, T0, 6.2, {
      winAt: 1.4,
      winH: 0.75,
      sillCourses: 3,
      headCourses: 3,
    });
    // outer armor skin
    p.courses("concrete", x0 === -14 ? -14.35 : 14.0, x0 === -14 ? -14.0 : 14.35, T0, 6.2, 4);
  }
  // interior blast partitions at x=-3.6 and 3.6
  partition(p, "concrete", -3.6, T0, 6.2, 0.8, { stub: 1.0, doorH: 2.3 });
  partition(p, "concrete", 3.6, T0, 6.2, 0.8, { stub: 1.0, doorH: 2.3 });
  // ground-floor ceiling slab (two stacked layers over each room)
  for (const [a, b] of [
    [-14, -4.0],
    [-4.0, 4.0],
    [4.0, 14],
  ]) {
    p.box("concrete", a, 6.2, b, 6.4);
    p.box("concrete", a, 6.4, b, 6.6);
    p.box("concrete", a, 6.6, b, T1);
  }
  // upper storey x -9.6..9.6
  for (const [x0, x1] of [
    [-9.6, -8.4],
    [8.4, 9.6],
  ]) {
    wallWin(p, "concrete", x0, x1, T1, 11.2, {
      winAt: 1.3,
      winH: 0.7,
      sillCourses: 3,
      headCourses: 3,
    });
  }
  partition(p, "concrete", -3.0, T1, 11.2, 0.8, { stub: 1.0, doorH: 2.3 });
  partition(p, "concrete", 3.0, T1, 11.2, 0.8, { stub: 1.0, doorH: 2.3 });
  p.box("concrete", -9.8, 11.2, 0, 11.5);
  p.box("concrete", 0, 11.2, 9.8, 11.5);
  p.box("concrete", -9.8, 11.5, 0, T2);
  p.box("concrete", 0, 11.5, 9.8, T2);
  // thatch mound roof over the upper storey
  roof(p, {
    xL: -9.8,
    xR: 9.8,
    yEave: T2,
    ridgeL: -2.4,
    ridgeR: 2.4,
    yRidge: 16.4,
    panelMat: "thatch",
    rafterMat: "lumber",
    t: 0.8,
    rt: 0.45,
    n: 10,
    parts: 5,
    capH: 1.0,
  });
  // ridge vents (concrete pipes) standing on the ridge cap
  const roofTop = bbox(p.blocks).maxY;
  for (const cx of [-1.2, 1.2]) {
    p.courses("concrete", cx - 0.35, cx + 0.35, roofTop, roofTop + 1.3, 2);
    p.box("concrete", cx - 0.5, roofTop + 1.3, cx + 0.5, roofTop + 1.6);
  }
  // deck parapets & sandbag stacks on the roof decks (x -14..-9.6 and 9.6..14 at T1)
  p.courses("concrete", -14, -13.3, T1, 7.9, 2);
  p.box("concrete", -13.3, T1, -12.3, 7.6);
  p.box("concrete", -12.3, T1, -11.55, 7.35);
  // watchtower on the right deck x 10.6..14.4
  for (const [px0, px1] of [
    [10.9, 11.5],
    [13.5, 14.1],
  ]) {
    p.courses("lumber", px0, px1, T1, 11.4, 3);
  }
  p.box("concrete", 10.6, 11.4, 14.4, 11.75);
  p.box("concrete", 10.6, 11.75, 14.4, 12.0);
  p.box("concrete", 14.0, 12.0, 14.4, 12.75);
  p.box("concrete", 13.0, 12.0, 13.65, 12.75);
  p.box("concrete", 13.65, 12.0, 14.0, 12.55);
  // ladder rungs on the inner tower post
  for (let i = 0; i < 5; i++) {
    p.box("lumber", 11.5, 7.5 + i * 0.85, 11.95, 7.68 + i * 0.85);
  }
  // ground-floor interior supplies (left: bunks & lockers, centre: command desk, right: pantry)
  p.box("furniture", -12.8, T0, -11.8, 3.5);
  p.box("furniture", -12.8, 3.5, -12.2, 3.9);
  p.box("furniture", -11.8, T0, -10.6, 2.5);
  p.box("lumber", -12.8, 4.2, -11.9, 5.0);
  p.box("lumber", -11.9, 4.2, -11.0, 5.0);
  p.box("furniture", -6.0, T0, -5.1, 2.4);
  p.box("lumber", -5.7, 2.4, -5.2, 3.1);
  p.box("furniture", 1.6, T0, 2.8, 2.5);
  p.box("lumber", 1.8, 2.5, 2.6, 3.1);
  p.box("furniture", 11.8, T0, 12.8, 3.6);
  p.box("lumber", 4.7, T0, 5.9, 2.6);
  p.box("furniture", 4.8, 2.6, 5.8, 3.3);
  p.box("furniture", 6.3, T0, 7.5, 2.4);
  p.box("lumber", 8.9, 4.12, 12.8, 4.47);
  p.box("furniture", 9.2, 4.47, 10.1, 5.07);
  p.box("furniture", 10.6, 4.47, 11.4, 5.02);
  p.box("furniture", 11.8, 4.47, 12.6, 5.07);
  // upper storey bunks and supply crates
  p.box("furniture", -8.4, T1, -7.5, T1 + 1.6);
  p.box("furniture", -8.4, T1 + 1.6, -7.8, T1 + 2.0);
  p.box("lumber", -8.4, T1 + 2.3, -7.4, T1 + 3.0);
  p.box("furniture", -6.4, T1, -5.4, T1 + 1.5);
  p.box("lumber", 5.05, T1, 5.85, T1 + 2.2);
  p.box("furniture", 7.6, T1, 8.4, T1 + 1.6);
  p.box("furniture", 7.7, T1 + 1.6, 8.35, T1 + 2.0);
  // shrubs / camo thatch tufts along the buttress steps
  p.box("shrub", -19.4, 0, -17.6, 0.9);
  p.box("shrub", 17.6, 0, 19.2, 0.9);
  p.box("shrub", -20.3, 0, -19.4, 0.7);
  p.box("shrub", 19.2, 0, 20.1, 0.7);
  // spawns: ground 4, upper 3, left deck 1, tower base 1, tower platform 1 = 10
  spawn(p, -8.6, T0, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, -6.7, T0, ["betty", "pete", "twins", "nora"]);
  spawn(p, 0.0, T0, ["mort", "ron", "chad", "gus", "pete"]);
  spawn(p, 9.2, T0, ["betty", "twins", "nora", "gus", "pete"]);
  spawn(p, -4.7, T1, ["ron", "chad", "nora", "gus", "pete"]);
  spawn(p, 0.0, T1, ["mort", "ron", "chad", "gus"]);
  spawn(p, 6.7, T1, ["betty", "pete", "twins", "nora"]);
  spawn(p, -10.55, T1, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, 12.7, T1, ["mort", "ron", "chad", "gus"]);
  spawn(p, 11.9, 12.0, ["hank", "ron", "mort", "chad", "gus"]);
  // extra detail pass: wall shelves, deck sandbags, flag, crates, drain pipes
  p.box("lumber", -8.4, 9.7, -7.5, 10.02);
  p.box("furniture", -8.2, 10.02, -7.65, 10.5);
  p.box("furniture", -7.6, 10.02, -7.3, 10.35);
  p.box("lumber", 7.5, 9.7, 8.4, 10.02);
  p.box("furniture", 7.65, 10.02, 8.2, 10.5);
  p.box("furniture", 7.35, 10.02, 7.6, 10.35);
  p.box("concrete", -13.3, 7.6, -12.75, 8.2);
  p.box("concrete", -12.75, 7.6, -12.3, 8.05);
  p.box("lumber", 14.1, 12.75, 14.35, 15.3);
  p.box("furniture", 13.45, 14.35, 14.1, 14.95);
  p.box("furniture", -3.1, T0, -2.3, 2.6);
  p.box("furniture", -3.05, 2.6, -2.4, 3.3);
  p.box("concrete", -14.62, 4.3, -14.35, 5.2);
  p.box("concrete", -14.62, 5.2, -14.35, 6.1);
  p.box("concrete", 14.35, 4.3, 14.62, 5.2);
  p.box("concrete", 14.35, 5.2, 14.62, 6.1);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 7. Floating Lots: pumice sky decks on foundation stilts with huts and a roof gazebo
function buildFloatingLots() {
  const p = new Plan("floating-lots", "Floating Lots", "team");
  const BASE = 8.5,
    T0 = 10.0;
  // six foundation stilts, each split into four courses; only bottom course fixed
  for (const x of [-18, -10.8, -3.6, 3.6, 10.8, 18]) {
    p.box("foundation", x - 0.8, 0, x + 0.8, 2.25, true);
    p.courses("foundation", x - 0.8, x + 0.8, 2.25, BASE, 4);
  }
  // main pumice platform, two stacked layers, five bays
  const bays = [
    [-19, -11],
    [-11, -4],
    [-4, 4],
    [4, 11],
    [11, 19],
  ];
  for (const [a, b] of bays) {
    p.box("pumice", a, 8.5, b, 9.25);
    p.box("pumice", a, 9.25, b, T0);
  }
  // cantilevered side decks
  p.box("pumice", -24, 9.4, -21.5, 10.4);
  p.box("pumice", -21.5, 9.4, -19, 10.4);
  p.box("pumice", 19, 9.3, 21.2, 10.3);
  p.box("pumice", 21.2, 9.3, 23.5, 10.3);
  // side deck pumice rail posts
  p.box("pumice", -24, 10.4, -23.45, 11.35);
  p.box("pumice", 22.95, 10.3, 23.5, 11.2);
  // floating rock clusters stuck to the underside
  p.box("pumice", -16.0, 8.0, -13.0, 8.5);
  p.box("pumice", -6.4, 8.1, -4.4, 8.5);
  p.box("pumice", 4.4, 8.15, 6.8, 8.5);
  p.box("pumice", 13.0, 7.9, 16.6, 8.5);
  p.box("pumice", -22.8, 8.5, -20.0, 9.4);
  p.box("pumice", 20.0, 8.6, 22.6, 9.3);
  // --- left hut x -18..-8 on the main platform
  for (const [x0, x1] of [
    [-18, -17.25],
    [-8.75, -8],
  ]) {
    wallWin(p, "lumber", x0, x1, T0, 14.0, {
      winAt: 1.1,
      winH: 1.5,
      sillCourses: 2,
      headCourses: 2,
    });
  }
  p.box("lumber", -18, 14.0, -8, 14.6);
  roof(p, {
    xL: -18,
    xR: -8,
    yEave: 14.6,
    ridgeL: -13,
    ridgeR: -13,
    yRidge: 18.2,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 5,
    parts: 2,
  });
  p.box("furniture", -17.25, T0, -16.4, 11.6);
  p.box("furniture", -17.25, 11.6, -16.7, 11.95);
  p.box("lumber", -9.9, T0, -8.9, 12.9);
  p.box("furniture", -9.95, 12.9, -9.1, 13.5);
  // --- right hut x 8..18
  for (const [x0, x1] of [
    [8, 8.75],
    [17.25, 18],
  ]) {
    wallWin(p, "lumber", x0, x1, T0, 14.0, {
      winAt: 1.1,
      winH: 1.5,
      sillCourses: 2,
      headCourses: 2,
    });
  }
  p.box("lumber", 8, 14.0, 18, 14.6);
  roof(p, {
    xL: 8,
    xR: 18,
    yEave: 14.6,
    ridgeL: 13,
    ridgeR: 13,
    yRidge: 18.2,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 5,
    parts: 2,
  });
  p.box("furniture", 16.4, T0, 17.25, 11.6);
  p.box("furniture", 16.7, 11.6, 17.25, 11.95);
  p.box("lumber", 8.9, T0, 9.9, 12.9);
  p.box("furniture", 9.1, 12.9, 9.95, 13.5);
  // --- central upper sky deck on a pumice stilt
  p.courses("foundation", -0.7, 0.7, T0, 14.2, 2);
  p.box("pumice", -5, 14.2, 5, 15.0);
  p.box("pumice", -5, 15.0, -4.45, 15.9);
  p.box("pumice", 4.45, 15.0, 5, 15.9);
  // ladder steps up the stilt
  for (let i = 0; i < 5; i++) {
    p.box("lumber", 0.7, 10.6 + i * 0.78, 1.55, 10.78 + i * 0.78);
  }
  // roof gazebo over the sky deck (posts on the deck, hip thatch canopy)
  for (const x of [-4.4, 4.4]) {
    p.box("lumber", x - 0.28, 15.0, x + 0.28, 19.6);
  }
  roof(p, {
    xL: -5.2,
    xR: 5.2,
    yEave: 19.6,
    ridgeL: -1.4,
    ridgeR: 1.4,
    yRidge: 22.6,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 4,
    parts: 2,
    rl: 1.0,
    capH: 0.75,
    capOver: 0.6,
  });
  p.box("furniture", -3.9, 15.0, -3.3, 15.9);
  p.box("shrub", -3.85, 15.9, -3.35, 16.5);
  p.box("furniture", 3.3, 15.0, 3.9, 15.9);
  p.box("shrub", 3.35, 15.9, 3.85, 16.5);
  // main deck planters, mailbox, shrubs between the centre and the side decks
  p.box("furniture", -7.2, T0, -6.4, 11.0);
  p.box("shrub", -7.15, 11.0, -6.45, 11.8);
  p.box("furniture", 6.4, T0, 7.2, 11.0);
  p.box("shrub", 6.45, 11.0, 7.15, 11.8);
  p.box("lumber", -3.3, T0, -3.0, 11.8);
  p.box("furniture", -3.75, 11.8, -2.55, 12.45);
  // pumice floating accents around the carcass
  p.box("pumice", -25.2, 9.9, -24, 10.7);
  p.box("pumice", 23.5, 9.8, 24.6, 10.5);
  // spawns: left hut 1, right hut 1, sky deck 1, left deck 2, right deck 1, main deck 3 = 9
  spawn(p, -13.0, T0, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, 13.0, T0, ["mort", "ron", "chad", "nora", "gus"]);
  spawn(p, 0.0, 15.0, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, -22.55, 10.4, ["betty", "pete", "twins", "nora", "gus"]);
  spawn(p, -20.25, 10.4, ["betty", "pete", "twins"]);
  spawn(p, 20.3, 10.3, ["mort", "ron", "chad", "nora", "gus"]);
  spawn(p, -5.7, T0, ["betty", "pete", "twins", "nora"]);
  spawn(p, 5.6, T0, ["betty", "pete", "twins", "nora"]);
  spawn(p, -1.7, T0, ["betty", "pete", "twins", "nora"]);
  // extra detail pass: hut shelves, pumice chunks, gazebo vines, ridge finials
  p.box("lumber", -17.25, 13.0, -16.5, 13.3);
  p.box("furniture", -17.2, 13.3, -16.95, 13.75);
  p.box("furniture", -16.9, 13.3, -16.55, 13.7);
  p.box("lumber", 16.5, 13.0, 17.25, 13.3);
  p.box("furniture", 16.95, 13.3, 17.2, 13.75);
  p.box("furniture", 16.55, 13.3, 16.9, 13.7);
  const chunks = [
    [-17.2, 3.0, -16.5, 3.8],
    [-12.3, 4.0, -11.6, 4.8],
    [-10.0, 2.2, -9.3, 3.0],
    [-5.1, 5.0, -4.4, 5.7],
    [-2.8, 3.4, -2.1, 4.2],
    [4.4, 2.6, 5.1, 3.3],
    [2.1, 4.4, 2.8, 5.1],
    [9.3, 3.6, 10.0, 4.4],
    [11.6, 5.2, 12.3, 5.9],
    [16.5, 4.0, 17.2, 4.8],
    [18.8, 2.8, 19.5, 3.5],
    [-32.0, 0.0, -31.0, 0.0],
  ];
  for (const [a, b, c, d] of chunks.slice(0, 11)) p.box("pumice", a, b, c, d);
  p.box("shrub", -5.25, 16.8, -4.68, 17.7);
  p.box("shrub", 4.68, 16.8, 5.25, 17.7);
  const lTop = bbox(p.blocks.filter((b) => b.x < -7)).maxY;
  p.box("concrete", -13.45, lTop, -12.55, lTop + 0.9);
  p.box("concrete", -13.6, lTop + 0.9, -12.4, lTop + 1.15);
  const rTop = bbox(p.blocks.filter((b) => b.x > 7 && b.x < 25 && b.y > 16)).maxY;
  p.box("concrete", 12.55, rTop, 13.45, rTop + 0.9);
  p.box("concrete", 12.4, rTop + 0.9, 13.6, rTop + 1.15);
  autoShields(p);
  autoTramp(p);
  return p;
}

// 8. Condo Tower: eight-storey concrete tower with alternating balconies and rooftop utilities
function buildCondoTower() {
  const p = new Plan("condo-tower", "Condo Tower", "team");
  const T0 = 1.5,
    FH = 6.9,
    CLEAR = 6.3,
    N = 8;
  p.segs("foundation", -9.5, 9.5, 0, 0.9, 4, true);
  p.box("concrete", -9.5, 0.9, -2.8, T0);
  p.box("lumber", -2.8, 0.9, 2.8, T0);
  p.box("concrete", 2.8, 0.9, 9.5, T0);
  const sides = [];
  for (let k = 0; k < N; k++) {
    const Tk = T0 + k * FH;
    const ceilB = Tk + CLEAR;
    const ceilT = Tk + FH;
    // side walls (concrete, tall windows)
    wallWin(p, "concrete", -9.5, -8.5, Tk, ceilB, {
      winAt: 1.5,
      winH: 2.0,
      sillCourses: 2,
      headCourses: 2,
    });
    wallWin(p, "concrete", 8.5, 9.5, Tk, ceilB, {
      winAt: 1.5,
      winH: 2.0,
      sillCourses: 2,
      headCourses: 2,
    });
    // interior partitions
    partition(p, "lumber", -2.8, Tk, ceilB, 0.6, { stub: 0.9, doorH: 2.5 });
    partition(p, "lumber", 2.8, Tk, ceilB, 0.6, { stub: 0.9, doorH: 2.5 });
    // ceiling slab above this storey, one block per room
    p.box("lumber", -9.5, ceilB, -2.8, ceilT);
    p.box("lumber", -2.8, ceilB, 2.8, ceilT);
    p.box("lumber", 2.8, ceilB, 9.5, ceilT);
    // balcony alternating left/right
    const s = k % 2 === 0 ? -1 : 1;
    const xr = (a, b) => (s < 0 ? [-b, -a] : [a, b]);
    const [b0, b1] = xr(9.5, 13.8);
    p.box("lumber", b0, Tk - 0.45, b1, Tk + 0.15);
    const [c0, c1] = xr(9.5, 10.4);
    p.box("concrete", c0, Tk - 0.95, c1, Tk - 0.45);
    const [q0, q1] = xr(12.75, 13.35);
    p.box("furniture", q0, Tk + 0.15, q1, Tk + 0.65);
    const [h0, h1] = xr(12.8, 13.3);
    p.box("shrub", h0, Tk + 0.65, h1, Tk + 1.12);
    sides.push(s);
  }
  const Ttop = T0 + N * FH;
  // parapets + rooftop equipment
  p.courses("concrete", -9.5, -8.6, Ttop, Ttop + 1.6, 2);
  p.courses("concrete", 8.6, 9.5, Ttop, Ttop + 1.6, 2);
  p.box("concrete", -4.3, Ttop, -3.6, Ttop + 0.8);
  p.box("concrete", -1.9, Ttop, -1.2, Ttop + 0.8);
  p.box("lumber", -4.6, Ttop + 0.8, -0.9, Ttop + 3.4);
  p.box("concrete", -4.9, Ttop + 3.4, -0.6, Ttop + 3.75);
  p.box("concrete", 2.0, Ttop, 5.2, Ttop + 1.5);
  p.box("concrete", 2.4, Ttop + 1.5, 4.8, Ttop + 1.9);
  p.box("lumber", -0.15, Ttop, 0.15, Ttop + 5.0);
  p.box("lumber", -1.1, Ttop + 3.9, -0.15, Ttop + 4.15);
  p.box("lumber", 0.15, Ttop + 3.9, 1.1, Ttop + 4.15);
  // lobby furniture (clear of ground spawns)
  p.box("furniture", -2.6, T0, -1.9, 2.55);
  p.box("lumber", -2.6, 2.55, -2.0, 2.85);
  p.box("furniture", 1.9, T0, 2.55, 2.3);
  p.box("shrub", 1.95, 2.3, 2.5, 3.2);
  p.box("furniture", -8.5, T0, -7.8, 3.3);
  p.box("lumber", -7.3, T0, -6.5, 2.7);
  p.box("furniture", 7.0, T0, 8.5, 2.3);
  // spawns: 8 balconies + 2 lobby = 10
  const balconyChars = [
    ["betty", "pete", "twins", "nora", "gus"],
    ["hank", "ron", "mort", "chad", "gus"],
    ["mort", "ron", "chad", "nora", "gus"],
    ["betty", "pete", "twins", "nora"],
    ["hank", "ron", "mort", "chad", "gus"],
    ["ron", "chad", "gus", "pete", "nora"],
    ["betty", "pete", "twins", "nora"],
    ["hank", "ron", "mort", "chad", "gus"],
  ];
  for (let k = 0; k < N; k++) {
    const Tk = T0 + k * FH;
    spawn(p, sides[k] * 10.9, Tk + 0.15, balconyChars[k]);
  }
  spawn(p, 0.0, T0, ["hank", "ron", "mort", "chad", "gus"]);
  spawn(p, -5.8, T0, ["betty", "pete", "twins", "nora", "gus"]);
  // extra detail pass: AC units on the non-balcony flank, balcony balusters, antenna bars
  for (let k = 0; k < N; k++) {
    const Tk = T0 + k * FH;
    const s = sides[k];
    if (s > 0) p.box("concrete", -10.12, Tk + 0.95, -9.5, Tk + 1.6);
    else p.box("concrete", 9.5, Tk + 0.95, 10.12, Tk + 1.6);
    const [b0, b1] = s < 0 ? [-13.78, -13.42] : [13.42, 13.78];
    p.box("concrete", b0, Tk + 0.15, b1, Tk + 1.25);
  }
  p.box("lumber", -0.9, Ttop + 2.6, -0.15, Ttop + 2.82);
  p.box("lumber", 0.15, Ttop + 2.6, 0.9, Ttop + 2.82);
  autoShields(p);
  autoTramp(p, { side: [17.0, 2.2, 35.0] });
  return p;
}

// --- ramp / rail helpers ---------------------------------------------------
function rampSeg(p, mat, x0, y0, x1, y1, t, extend = 0.12) {
  const dx = x1 - x0,
    dy = y1 - y0,
    L = Math.hypot(dx, dy);
  const ux = dx / L,
    uy = dy / L;
  let nx = -uy,
    ny = ux;
  if (ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  const cx = (x0 + x1) / 2 + (nx * t) / 2;
  const cy = (y0 + y1) / 2 + (ny * t) / 2;
  const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  p.b(mat, cx, cy, L + 2 * extend, t, ang);
}

function handrail(p, mat, x0, y0, x1, y1, surfT, railH, posts) {
  const dx = x1 - x0,
    dy = y1 - y0,
    L = Math.hypot(dx, dy);
  const ux = dx / L,
    uy = dy / L;
  let nx = -uy,
    ny = ux;
  if (ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  for (const f of posts) {
    const px = x0 + dx * f + nx * surfT;
    const by = y0 + dy * f + ny * (surfT + railH) + railH * ((nx * nx) / ny) + 0.12;
    const py = y0 + dy * f + ny * surfT - 0.17;
    p.box(mat, px - 0.16, py, px + 0.16, by);
  }
  const O = surfT + railH + 0.14;
  const cx = (x0 + x1) / 2 + nx * O;
  const cy = (y0 + y1) / 2 + ny * O;
  p.b(mat, cx, cy, L * 0.97, 0.28, (Math.atan2(dy, dx) * 180) / Math.PI);
}

// ---------------------------------------------------------------------------
// Neutral layouts
// ---------------------------------------------------------------------------

// Driveway Ramp: three concrete landings, two angled ramps, brick piers, handrails and 9 crates
function buildDrivewayRamp() {
  const p = new Plan("driveway-ramp", "Driveway Ramp", "neutral");
  // foundation anchors (8)
  p.segs("foundation", -18, 18, 0, 1.0, 8, true);
  // landings: T0 top 1.6, T1 top 4.0, T2 top 6.4
  p.segs("concrete", -18, -8, 1.0, 1.6, 3);
  p.segs("concrete", -3, 7, 3.4, 4.0, 3);
  p.box("concrete", 11.5, 5.8, 18.6, 6.4);
  // brick piers supporting the upper landings (3 each, 3 courses)
  for (const [x0, x1, top] of [
    [-2.4, -0.7, 3.4],
    [1.6, 3.3, 3.4],
    [5.2, 6.8, 3.4],
    [11.9, 13.3, 5.8],
    [14.1, 15.5, 5.8],
    [16.4, 17.8, 5.8],
  ]) {
    p.courses("brick", x0, x1, 1.0, top, 3);
  }
  // two angled concrete ramp slabs
  rampSeg(p, "concrete", -8, 1.6, -3, 4.0, 0.6, 0.14);
  rampSeg(p, "concrete", 7, 4.0, 11.5, 6.4, 0.6, 0.14);
  // handrails along both ramps
  handrail(p, "lumber", -6.5, 2.32, -3.75, 3.64, 0.6, 1.2, [0.2, 0.5, 0.8]);
  handrail(p, "lumber", 8.35, 4.72, 10.24, 5.728, 0.6, 1.2, [0.2, 0.5, 0.8]);
  // bollards on the lowest landing edges
  p.box("concrete", -17.95, 1.6, -17.35, 3.0);
  p.box("concrete", -11.6, 1.6, -11.0, 3.0);
  // drain grates along the base edge
  p.box("lumber", -6.6, 0.95, -4.6, 1.04);
  p.box("lumber", 8.0, 0.95, 10.0, 1.04);
  // shrubs / mailboxes at the outer edges
  p.box("shrub", -19.5, 0, -18.0, 1.3);
  p.box("shrub", 18.0, 0, 19.4, 1.3);
  p.box("furniture", -20.4, 0, -19.5, 1.0);
  p.box("lumber", -20.2, 1.0, -19.7, 2.3);
  p.box("furniture", 19.4, 0, 20.3, 1.0);
  p.box("lumber", 19.7, 1.0, 20.2, 2.3);
  // planters between crates and small bollards on the middle landing
  p.box("furniture", -14.9, 1.6, -14.2, 2.3);
  p.box("shrub", -14.8, 2.3, -14.3, 2.85);
  p.box("shrub", -15.15, 1.6, -14.9, 2.1);
  p.box("shrub", -14.2, 1.6, -13.85, 2.05);
  p.box("concrete", 0.1, 4.0, 0.6, 5.1);
  p.box("concrete", 3.5, 4.0, 4.0, 5.1);
  p.box("concrete", 3.0, 4.0, 3.45, 4.9);
  p.box("concrete", 15.98, 6.4, 16.32, 7.2);
  p.box("furniture", -20.25, 2.3, -19.65, 2.7);
  p.box("furniture", 19.65, 2.3, 20.25, 2.7);
  // 9 crates: 6 normal, 3 hazard; resting on landing tops
  const crates = [
    [-16.2, 1.6, false],
    [-12.8, 1.6, true],
    [-9.6, 1.6, false],
    [-1.6, 4.0, false],
    [1.9, 4.0, true],
    [5.4, 4.0, false],
    [12.8, 6.4, false],
    [14.9, 6.4, true],
    [17.4, 6.4, false],
  ];
  for (const [x, top, hz] of crates) crate(p, x, top, hz);
  p.trampolinePath = { ax: -8, ay: 10.5, bx: 8, by: 10.5 };
  return p;
}

// Garden Maze: foundation pad, hedge rows, topiary, trellis arches and 5 crates
function buildGardenMaze() {
  const p = new Plan("garden-maze", "Garden Maze", "neutral");
  p.segs("foundation", -15, 15, 0, 0.6, 6, true);
  const PAD = 0.6;
  // maze hedge walls (each split into lower / upper stacked blocks)
  const hedges = [
    [-10.5, -9.0, 2.6],
    [-5.8, -4.2, 2.2],
    [-0.9, 0.9, 2.8],
    [4.2, 6.0, 2.4],
    [7.2, 9.0, 2.0],
    [9.6, 10.8, 1.8],
  ];
  for (const [x0, x1, h] of hedges) {
    p.box("shrub", x0, PAD, x1, PAD + h * 0.55);
    p.box("shrub", x0 + 0.06, PAD + h * 0.55, x1 - 0.06, PAD + h);
  }
  // topiary balls on the taller hedges
  p.box("shrub", -10.2, PAD + 2.6, -9.3, PAD + 3.25);
  p.box("shrub", -0.55, PAD + 2.8, 0.55, PAD + 3.5);
  p.box("shrub", 4.7, PAD + 2.4, 5.5, PAD + 3.0);
  p.box("shrub", 7.65, PAD + 2.0, 8.55, PAD + 2.6);
  // trellis beams arching between hedge tops
  p.beam("lumber", -4.3, PAD + 2.2, -0.95, PAD + 2.85, 0.32);
  p.beam("lumber", 0.95, PAD + 2.85, 4.3, PAD + 2.45, 0.32);
  // rose arch gate at the right end
  p.box("lumber", 13.8, PAD, 14.4, 4.2);
  p.box("lumber", 12.5, 4.2, 14.4, 4.65);
  p.box("furniture", 12.75, 3.75, 13.45, 4.3);
  // planter boxes on the pad
  p.box("furniture", -14.9, PAD, -14.0, 1.45);
  p.box("shrub", -14.85, 1.45, -14.05, 2.15);
  p.box("furniture", 6.15, PAD, 7.05, 1.45);
  p.box("shrub", 6.2, 1.45, 7.0, 2.05);
  // extra topiary and a rose planter on the gate
  p.box("shrub", 7.85, PAD + 2.6, 8.35, PAD + 3.1);
  p.box("shrub", 9.8, PAD + 1.8, 10.5, PAD + 2.35);
  p.box("furniture", 12.7, 4.65, 13.4, 5.1);
  p.box("shrub", 12.8, 5.1, 13.3, 5.6);
  // 5 crates: 4 normal, 1 hazard
  const crates = [
    [-12.5, false],
    [-7.5, false],
    [-2.5, true],
    [2.5, false],
    [12.5, false],
  ];
  for (const [x, hz] of crates) crate(p, x, PAD, hz);
  p.trampolinePath = { ax: -8, ay: 6.5, bx: 8, by: 6.5 };
  return p;
}

// Bounce Yard: six raised trampoline pads on spring pedestals, 12 crates
function buildTrampolinePark() {
  const p = new Plan("trampoline-park", "Bounce Yard", "neutral");
  const pads = [
    [-14.0, 2.0],
    [-8.4, 2.8],
    [-2.8, 1.6],
    [2.8, 3.4],
    [8.4, 2.2],
    [14.0, 3.0],
  ];
  for (let i = 0; i < pads.length; i++) {
    const [cx, top] = pads[i];
    // concrete footing (anchor)
    p.box("concrete", cx - 1.8, 0, cx + 1.8, 1.0, true);
    // pumice spring riser
    p.box("pumice", cx - 1.45, 1.0, cx + 1.45, top - 0.5);
    // trampoline mat (lumber, single wide block so both crates are supported)
    p.box("lumber", cx - 2.4, top - 0.5, cx + 2.4, top);
    // corner flag posts on the outer edges
    p.box("furniture", cx - 2.38, top, cx - 2.12, top + 0.55);
    p.box("furniture", cx + 2.12, top, cx + 2.38, top + 0.55);
  }
  // 12 crates: 8 normal, 4 hazard (2 per pad)
  const haz = new Set([1, 3, 5, 10]);
  let idx = 0;
  for (const [cx, top] of pads) {
    for (const off of [-1.05, 1.05]) {
      crate(p, cx + off, top, haz.has(idx));
      idx++;
    }
  }
  p.trampolinePath = { ax: -11, ay: 6.2, bx: 11, by: 6.2 };
  return p;
}

// Pump House Well: brick pump house, thatch roof, windmill tower, 10 crates
function buildPumpWell() {
  const p = new Plan("pump-well", "Pump House Well", "neutral");
  const T0 = 1.0;
  p.segs("foundation", -22.5, 22.5, 0, T0, 9, true);
  // pump house x -21.5..-10.5
  for (const [x0, x1] of [
    [-21.5, -20.4],
    [-11.6, -10.5],
  ]) {
    wallWin(p, "brick", x0, x1, T0, 6.2, { winAt: 1.6, winH: 1.2, sillCourses: 2, headCourses: 2 });
  }
  p.segs("concrete", -21.5, -10.5, 6.2, 6.8, 2);
  roof(p, {
    xL: -21.5,
    xR: -10.5,
    yEave: 6.8,
    ridgeL: -16,
    ridgeR: -16,
    yRidge: 10.4,
    panelMat: "thatch",
    rafterMat: "lumber",
    n: 5,
    parts: 2,
  });
  // pump machinery inside
  p.box("brick", -19.6, T0, -17.6, 2.0);
  p.box("brick", -19.4, 2.0, -17.8, 2.6);
  p.box("furniture", -16.9, T0, -15.2, 2.4);
  p.box("furniture", -16.7, 2.4, -15.4, 3.3);
  p.box("lumber", -15.4, 2.7, -13.5, 3.0);
  p.box("lumber", -13.5, T0, -13.0, 4.6);
  p.box("lumber", -13.0, 4.3, -11.6, 4.6);
  p.box("furniture", -19.2, 2.6, -18.4, 3.3);
  // windmill tower x 3.4..10.2
  for (const [px0, px1] of [
    [3.4, 4.1],
    [9.5, 10.2],
  ]) {
    p.courses("lumber", px0, px1, T0, 8.0, 3);
  }
  p.box("lumber", 4.1, 4.6, 9.5, 4.9);
  p.box("lumber", 4.1, 6.4, 9.5, 6.68);
  p.box("lumber", 3.2, 8.0, 6.8, 8.6);
  p.box("lumber", 6.8, 8.0, 10.4, 8.6);
  // windmill mast, hub and three blades
  p.box("lumber", 6.55, 8.6, 6.95, 10.2);
  p.box("concrete", 6.45, 10.2, 7.05, 10.8);
  p.box("lumber", 7.05, 10.28, 9.2, 10.72);
  p.box("lumber", 4.3, 10.28, 6.45, 10.72);
  p.box("lumber", 6.52, 10.8, 6.98, 12.8);
  // ladder rungs on the tower post
  for (let i = 0; i < 4; i++) p.box("lumber", 4.1, 1.7 + i * 1.15, 4.6, 1.86 + i * 1.15);
  // crate pedestals (concrete pads on the base slab); the left pad holds two crates
  p.box("concrete", -7.4, T0, -2.6, 1.5);
  for (const cx of [8.0, 12.3, 17.5]) {
    p.box("concrete", cx - 1.2, T0, cx + 1.2, 1.5);
  }
  // 10 crates: 7 normal, 3 hazard
  const crates = [
    [-9.4, T0, false],
    [0.0, T0, true],
    [5.8, T0, false],
    [15.0, T0, true],
    [20.0, T0, false],
    [-6.1, 1.5, false],
    [-3.7, 1.5, false],
    [8.0, 1.5, true],
    [12.3, 1.5, false],
    [17.5, 1.5, false],
  ];
  for (const [x, top, hz] of crates) crate(p, x, top, hz);
  p.trampolinePath = { ax: -8, ay: 13.5, bx: 8, by: 13.5 };
  return p;
}

// Sky Rocks: three foundation pillars lifting split pumice platforms, 4 crates
function buildSkyRocks() {
  const p = new Plan("sky-rocks", "Sky Rocks", "neutral");
  // pillars
  p.courses("foundation", -8.8, -7.2, 0, 6.0, 3);
  p.courses("foundation", -0.8, 0.8, 0, 9.0, 4);
  p.courses("foundation", 7.2, 8.8, 0, 7.0, 3);
  // pumice platforms (two blocks each for two crates per platform)
  p.box("pumice", -12.5, 6.0, -8.5, 7.0);
  p.box("pumice", -8.5, 6.0, -4.5, 7.0);
  p.box("pumice", -4.0, 9.0, 0, 10.0);
  p.box("pumice", 0, 9.0, 4.0, 10.0);
  p.box("pumice", 4.5, 7.0, 8.0, 8.0);
  p.box("pumice", 8.0, 7.0, 11.5, 8.0);
  // floating rock chunks touching platforms and pillars
  const rocks = [
    [-14.2, 6.15, -12.5, 7.0],
    [-12.2, 5.15, -11.2, 6.0],
    [-13.0, 5.1, -12.0, 5.85],
    [0.8, 5.0, 1.9, 5.8],
    [0.8, 7.2, 1.9, 8.0],
    [-2.6, 7.4, -0.8, 8.2],
    [11.5, 7.15, 13.2, 8.0],
    [10.7, 6.05, 11.7, 7.0],
    [8.8, 5.2, 10.0, 6.0],
    [-9.9, 4.7, -8.8, 5.4],
    [-7.2, 3.6, -5.9, 4.3],
    [5.9, 4.2, 7.2, 5.0],
    [0.8, 3.6, 1.9, 4.3],
  ];
  for (const [a, b, c, d] of rocks) p.box("pumice", a, b, c, d);
  // platform topiary tufts
  p.box("shrub", -12.35, 7.0, -11.65, 7.7);
  p.box("shrub", -5.35, 7.0, -4.65, 7.6);
  p.box("shrub", 0.1, 10.0, 0.8, 10.8);
  p.box("shrub", 7.25, 8.0, 7.9, 8.65);
  // 4 crates: 3 normal, 1 hazard
  crate(p, -10.6, 7.0, false);
  crate(p, -6.6, 7.0, false);
  crate(p, 2.1, 10.0, true);
  crate(p, 6.0, 8.0, false);
  p.trampolinePath = { ax: -8, ay: 13.5, bx: 8, by: 13.5 };
  return p;
}

// Junk Pile: staggered pumice slabs on stubby columns, 8 crates
function buildTeeterPile() {
  const p = new Plan("teeter-pile", "Junk Pile", "neutral");
  // ground foundation pads + central fulcrum stack (3 anchors)
  p.box("foundation", -14, 0, -8, 1.0, true);
  p.box("foundation", -3, 0, 3, 1.0, true);
  p.box("foundation", 8, 0, 14, 1.0, true);
  p.box("foundation", -3, 1.0, 3, 2.2);
  // stub columns
  p.box("pumice", -8.2, 1.0, -7.0, 2.2);
  p.box("pumice", -1.4, 2.2, 1.4, 3.4);
  p.box("pumice", 8.0, 1.0, 9.2, 2.0);
  p.box("pumice", 11.0, 1.0, 12.2, 2.1);
  p.box("pumice", 11.0, 2.1, 12.2, 3.2);
  // pumice slabs (each split so every crate sits on one block)
  p.box("pumice", -14, 1.0, -11, 1.9);
  p.box("pumice", -11, 1.0, -8.2, 1.9);
  p.box("pumice", -7.3, 2.2, -4.4, 3.1);
  p.box("pumice", -4.4, 2.2, -1.6, 3.1);
  p.box("pumice", -1.4, 3.4, 1.7, 4.3);
  p.box("pumice", 1.7, 3.4, 4.8, 4.3);
  p.box("pumice", 5.0, 2.0, 7.5, 2.9);
  p.box("pumice", 7.5, 2.0, 9.2, 2.9);
  p.box("pumice", 9.4, 3.2, 14.0, 4.1);
  // junk chunks stuck to columns and slab ends
  p.box("pumice", -8.9, 1.9, -8.1, 2.6);
  p.box("pumice", 8.6, 2.9, 9.4, 3.5);
  p.box("pumice", -8.0, 0.0, -7.2, 0.7);
  p.box("pumice", 7.2, 0.0, 8.0, 0.7);
  p.box("pumice", -14.8, 1.2, -14.0, 1.8);
  p.box("pumice", 9.2, 2.1, 10.0, 2.8);
  p.box("pumice", 14.0, 3.4, 14.8, 4.0);
  p.box("pumice", -8.0, 2.3, -7.3, 2.9);
  p.box("pumice", 2.2, 2.7, 3.0, 3.4);
  p.box("pumice", -5.4, 1.5, -4.5, 2.2);
  p.box("pumice", -3.8, 0.0, -3.0, 0.6);
  p.box("pumice", 5.6, 1.4, 6.8, 2.0);
  p.box("pumice", 10.2, 2.75, 11.0, 3.2);
  // 8 crates: 6 normal, 2 hazard
  const crates = [
    [-12.3, 1.9, false],
    [-9.9, 1.9, true],
    [-6.0, 3.1, false],
    [-3.0, 3.1, false],
    [0.2, 4.3, true],
    [3.0, 4.3, false],
    [6.3, 2.9, false],
    [11.7, 4.1, false],
  ];
  for (const [x, top, hz] of crates) crate(p, x, top, hz);
  p.trampolinePath = { ax: -8, ay: 8.5, bx: 8, by: 8.5 };
  return p;
}

// Demolition Rig: two foundation columns with a rail between them for the hazard cart
function buildDemolitionRig() {
  const p = new Plan("demolition-rig", "Demolition Rig", "special");
  // foundations: footings, columns, base slab, pedestal, rail, braces
  p.box("foundation", -29, 0, -23, 1.2, true);
  p.box("foundation", 23, 0, 29, 1.2, true);
  p.box("foundation", -28, 1.2, -24, 8.0);
  p.box("foundation", 24, 1.2, 28, 8.0);
  p.box("foundation", -23, 0, 23, 0.8, true);
  p.box("foundation", -2, 0.8, 2, 7.2);
  p.box("foundation", -24, 7.2, -8, 8.0);
  p.box("foundation", -8, 7.2, 8, 8.0);
  p.box("foundation", 8, 7.2, 24, 8.0);
  rampSeg(p, "foundation", -23, 0.8, -10, 6.4, 0.9, 0.0);
  rampSeg(p, "foundation", 23, 0.8, 10, 6.4, 0.9, 0.0);
  p.rig = { minX: -12.27, maxX: 12.27, railY: 8.0 };
  p.trampolinePath = { ax: -8, ay: 12.0, bx: 8, by: 12.0 };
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
  "driveway-ramp": 1,
  "garden-maze": 1,
  "trampoline-park": 1,
  "pump-well": 1,
  "sky-rocks": 1,
  "teeter-pile": 1,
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
  "driveway-ramp": buildDrivewayRamp,
  "garden-maze": buildGardenMaze,
  "trampoline-park": buildTrampolinePark,
  "pump-well": buildPumpWell,
  "sky-rocks": buildSkyRocks,
  "teeter-pile": buildTeeterPile,
  "demolition-rig": buildDemolitionRig,
};

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const index = {
    team: Object.keys(TEAM_SPEC),
    neutral: Object.keys(NEUTRAL_SPEC),
    special: ["demolition-rig"],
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

#!/usr/bin/env node
/*
 * THE HOA layout validator (pure Node, zero npm dependencies).
 *
 * Independently checks every generated layout against CANONICAL-SPEC:
 *  - schema keys/types, canonical materials, blockCount, index integrity
 *  - block-block SAT penetration <= 0.25 (deep overlap check)
 *  - touch graph (OBB distance <= 0.08) fully reachable from ground anchors
 *  - team layouts: 8-11 spawn points; for every (spawn, char) pair the exact
 *    character box rests within 0.6 above a horizontal support and does not
 *    overlap any block (SAT penetration <= 0.03); hank/mort need >= 3.8
 *    headroom over the support; all 9 characters available somewhere;
 *    3 shield anchors (left flank ~80-90, roof ~0, right flank ~-80--90) whose
 *    9.48x1.46 panel OBBs do not overlap blocks; horizontal trampolinePath
 *    length >= 8 clear of blocks; 4-10 ground anchors; no fixedToGround above
 *    ground; crateSpawns == []
 *  - neutral layout (neighborhood): empty spawn/shield/rig lists, 8 crates,
 *    each crate 2x2 rests cleanly on a horizontal platform block or another
 *    crate without overlapping unrelated blocks or crates, loot arrays
 *    canonical and hazard share roughly 30%; block count 25-75; fully
 *    connected; blocks sharing a nonzero collideGroup may overlap each other
 */
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const LAYOUT_DIR = process.env.OUT_DIR
  ? path.resolve(process.env.OUT_DIR)
  : process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(ROOT, "..", "dist", "layouts");

const MATERIALS = [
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
const CHAR_IDS = Object.keys(CHARS);
const POWERUPS = ["fence", "bouncecastle", "hailstorm", "upgrade"];

const TEAM_SPEC = {
  "split-level": { name: "Split-Level", blocks: [120, 215], target: 150 },
  mansion: { name: "The McMansion", blocks: [120, 215], target: 160 },
  "condo-tower": { name: "Condo Tower", blocks: [185, 215], target: 210, height: [52, 64] },
  townhomes: { name: "Townhomes Row", blocks: [120, 215], target: 155 },
  "floating-lots": { name: "Floating Lots", blocks: [120, 215], target: 160, needMat: "pumice" },
  "club-gazebo": { name: "Clubhouse Gazebo", blocks: [110, 170], target: 135 },
  "prepper-bunker": {
    name: "Prepper Bunker",
    blocks: [160, 215],
    target: 185,
    needMats: ["concrete", "thatch"],
  },
  "garden-court": {
    name: "Garden Court",
    blocks: [120, 215],
    target: 150,
    needMats: ["brick", "lumber", "shrub"],
  },
};
const NEUTRAL_SPEC = {
  neighborhood: { name: "The Neighborhood", blocks: [25, 75], crates: [8, 8], target: 65 },
};
const SPECIAL_SPEC = {};
const TEAM_ORDER = [
  "split-level",
  "mansion",
  "condo-tower",
  "townhomes",
  "floating-lots",
  "club-gazebo",
  "prepper-bunker",
  "garden-court",
];
const NEUTRAL_ORDER = ["neighborhood"];
const SPECIAL_ORDER = [];

const RAD = Math.PI / 180;

function blockGeom(b) {
  const a = (b.angle || 0) * RAD;
  const c = Math.cos(a),
    s = Math.sin(a);
  const hw = b.w / 2,
    hh = b.h / 2;
  const ux = c,
    uy = s; // local x axis
  const vx = -s,
    vy = c; // local y axis
  const corners = [];
  for (const [sx, sy] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ]) {
    corners.push([b.x + ux * hw * sx + vx * hh * sy, b.y + uy * hw * sx + vy * hh * sy]);
  }
  const aabb = {
    minX: Math.min(...corners.map((p) => p[0])),
    maxX: Math.max(...corners.map((p) => p[0])),
    minY: Math.min(...corners.map((p) => p[1])),
    maxY: Math.max(...corners.map((p) => p[1])),
  };
  return {
    corners,
    axes: [
      [ux, uy],
      [vx, vy],
    ],
    cx: b.x,
    cy: b.y,
    hw,
    hh,
    aabb,
  };
}

function rectGeom(x, y, w, h, angleDeg) {
  return blockGeom({ x, y, w, h, angle: angleDeg || 0 });
}

function projectPoly(g, ax, ay) {
  let lo = Infinity,
    hi = -Infinity;
  for (const p of g.corners) {
    const d = p[0] * ax + p[1] * ay;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return [lo, hi];
}

/** SAT penetration depth: > 0 when interiors overlap, 0 when separated or touching. */
function satPen(g1, g2) {
  let minOverlap = Infinity;
  for (const ax of [g1.axes[0], g1.axes[1], g2.axes[0], g2.axes[1]]) {
    const [a0, a1] = projectPoly(g1, ax[0], ax[1]);
    const [b0, b1] = projectPoly(g2, ax[0], ax[1]);
    const overlap = Math.min(a1, b1) - Math.max(a0, b0);
    if (overlap <= 1e-9) return 0;
    if (overlap < minOverlap) minOverlap = overlap;
  }
  return minOverlap;
}

function segDist(p, q, r, s) {
  // min distance between segments pq and rs
  const d1 = ptSegDist(p, r, s),
    d2 = ptSegDist(q, r, s),
    d3 = ptSegDist(r, p, q),
    d4 = ptSegDist(s, p, q);
  return Math.min(d1, d2, d3, d4);
}
function ptSegDist(p, a, b) {
  const vx = b[0] - a[0],
    vy = b[1] - a[1];
  const l2 = vx * vx + vy * vy;
  let t = l2 === 0 ? 0 : ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + t * vx,
    y = a[1] + t * vy;
  return Math.hypot(p[0] - x, p[1] - y);
}

/** OBB distance: 0 when overlapping or touching. */
function obbDist(g1, g2) {
  if (satPen(g1, g2) > 0) return 0;
  // quick AABB reject
  if (
    g1.aabb.maxX + 1 < g2.aabb.minX ||
    g2.aabb.maxX + 1 < g1.aabb.minX ||
    g1.aabb.maxY + 1 < g2.aabb.minY ||
    g2.aabb.maxY + 1 < g1.aabb.minY
  )
    return 99;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const a0 = g1.corners[i],
      a1 = g1.corners[(i + 1) % 4];
    for (let j = 0; j < 4; j++) {
      const b0 = g2.corners[j],
        b1 = g2.corners[(j + 1) % 4];
      const d = segDist(a0, a1, b0, b1);
      if (d < best) best = d;
    }
  }
  return best;
}

function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}
function near(a, b, eps) {
  return Math.abs(a - b) <= eps;
}
function bboxOf(blocks) {
  const gs = blocks.map(blockGeom);
  return {
    minX: Math.min(...gs.map((g) => g.aabb.minX)),
    maxX: Math.max(...gs.map((g) => g.aabb.maxX)),
    minY: Math.min(...gs.map((g) => g.aabb.minY)),
    maxY: Math.max(...gs.map((g) => g.aabb.maxY)),
  };
}

function validateLayout(id, kind, L, errors, report) {
  const err = (m) => errors.push(`[${id}] ${m}`);
  const spec =
    kind === "team" ? TEAM_SPEC[id] : kind === "neutral" ? NEUTRAL_SPEC[id] : SPECIAL_SPEC[id];
  if (!spec) {
    err(`unknown layout id/kind ${id}/${kind}`);
    return;
  }

  // --- schema ---
  const requiredKeys = [
    "id",
    "name",
    "kind",
    "blockCount",
    "blocks",
    "spawnPoints",
    "shieldAnchors",
    "trampolinePath",
    "crateSpawns",
    "rig",
  ];
  for (const k of requiredKeys) if (!(k in L)) err(`missing key ${k}`);
  if (L.id !== id) err(`id mismatch ${L.id}`);
  if (L.kind !== kind) err(`kind mismatch ${L.kind}`);
  if (L.name !== spec.name) err(`name mismatch "${L.name}" != "${spec.name}"`);
  const allowedKeys = new Set(requiredKeys);
  for (const k of Object.keys(L)) if (!allowedKeys.has(k)) err(`unexpected key ${k}`);

  const blocks = Array.isArray(L.blocks) ? L.blocks : [];
  if (!Array.isArray(L.blocks)) err("blocks not array");
  report.blocks = blocks.length;
  if (L.blockCount !== blocks.length)
    err(`blockCount ${L.blockCount} != blocks.length ${blocks.length}`);
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || typeof b !== "object") {
      err(`block ${i} not object`);
      continue;
    }
    const bk = Object.keys(b).sort().join(",");
    if (
      bk !== "angle,fixedToGround,h,mat,w,x,y" &&
      bk !== "angle,collideGroup,fixedToGround,h,mat,w,x,y"
    )
      err(`block ${i} keys ${bk}`);
    if ("collideGroup" in b && (!Number.isInteger(b.collideGroup) || b.collideGroup < 1))
      err(`block ${i} bad collideGroup`);
    if (!MATERIALS.includes(b.mat)) err(`block ${i} bad mat ${b.mat}`);
    for (const k of ["x", "y", "w", "h", "angle"]) if (!isNum(b[k])) err(`block ${i} bad ${k}`);
    if (!(b.w > 0) || !(b.h > 0)) err(`block ${i} nonpositive size`);
    if (typeof b.fixedToGround !== "boolean") err(`block ${i} fixedToGround not bool`);
  }
  if (blocks.length < spec.blocks[0] || blocks.length > spec.blocks[1]) {
    err(`block count ${blocks.length} outside ${spec.blocks[0]}..${spec.blocks[1]}`);
  }

  const geoms = blocks.map(blockGeom);
  // --- block-block overlap and connectivity ---
  let maxPen = 0;
  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length; j++) {
      if (
        geoms[i].aabb.maxX < geoms[j].aabb.minX - 0.01 ||
        geoms[j].aabb.maxX < geoms[i].aabb.minX - 0.01 ||
        geoms[i].aabb.maxY < geoms[j].aabb.minY - 0.01 ||
        geoms[j].aabb.maxY < geoms[i].aabb.minY - 0.01
      )
        continue;
      const sameGroup = blocks[i].collideGroup && blocks[i].collideGroup === blocks[j].collideGroup;
      const pen = satPen(geoms[i], geoms[j]);
      if (!sameGroup && pen > maxPen) maxPen = pen;
      if (!sameGroup && pen > 0.25 + 1e-6)
        err(
          `deep overlap ${pen.toFixed(3)} between blocks ${i} (${blocks[i].mat}) and ${j} (${blocks[j].mat})`,
        );
    }
  }
  // anchors
  const anchors = [];
  for (let i = 0; i < blocks.length; i++) {
    const g = geoms[i];
    if (g.aabb.minY < -0.02) err(`block ${i} below ground minY=${g.aabb.minY.toFixed(3)}`);
    if (blocks[i].fixedToGround) {
      if (g.aabb.minY > 0.05 || g.aabb.maxY < 0.05)
        err(
          `fixedToGround block ${i} not on ground (y ${g.aabb.minY.toFixed(2)}..${g.aabb.maxY.toFixed(2)})`,
        );
    }
    if (g.aabb.minY <= 0.05 && (blocks[i].mat === "foundation" || blocks[i].fixedToGround))
      anchors.push(i);
  }
  if (kind === "team" && (anchors.length < 4 || anchors.length > 10))
    err(`team ground anchors ${anchors.length} not in 4..10`);
  if (kind !== "team" && anchors.length < 2) err(`ground anchors ${anchors.length} < 2`);

  // connectivity via touch graph
  const adj = Array.from({ length: blocks.length }, () => []);
  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length; j++) {
      if (
        geoms[i].aabb.maxX + 0.09 < geoms[j].aabb.minX ||
        geoms[j].aabb.maxX + 0.09 < geoms[i].aabb.minX ||
        geoms[i].aabb.maxY + 0.09 < geoms[j].aabb.minY ||
        geoms[j].aabb.maxY + 0.09 < geoms[i].aabb.minY
      )
        continue;
      if (obbDist(geoms[i], geoms[j]) <= 0.08 + 1e-9) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }
  const seen = new Set(anchors);
  const queue = [...anchors];
  while (queue.length) {
    const u = queue.pop();
    for (const v of adj[u])
      if (!seen.has(v)) {
        seen.add(v);
        queue.push(v);
      }
  }
  const floating = [];
  for (let i = 0; i < blocks.length; i++) if (!seen.has(i)) floating.push(i);
  if (floating.length)
    err(
      `${floating.length} block(s) not connected to ground anchors: [${floating.slice(0, 12).join(",")}]`,
    );

  // material presence
  const matSet = new Set(blocks.map((b) => b.mat));
  if (kind === "team" && matSet.size < 3) err(`only ${matSet.size} materials (need >=3)`);
  if (spec.needMat && !matSet.has(spec.needMat)) err(`missing required material ${spec.needMat}`);
  if (spec.needMats)
    for (const m of spec.needMats) if (!matSet.has(m)) err(`missing required material ${m}`);

  // --- trampolinePath schema ---
  const tp = L.trampolinePath;
  if (tp === null) {
    if (kind !== "neutral") err("trampolinePath missing");
  } else if (!tp || typeof tp !== "object") err("trampolinePath missing");
  else
    for (const k of ["ax", "ay", "bx", "by"])
      if (!isNum(tp[k])) err(`trampolinePath.${k} not number`);

  // --- helper: block overlap with a test OBB ---
  const maxOverlapWithBlocks = (g, _limit) => {
    let worst = 0,
      which = -1;
    for (let i = 0; i < geoms.length; i++) {
      const gb = geoms[i];
      if (
        gb.aabb.maxX + 0.05 < g.aabb.minX ||
        g.aabb.maxX + 0.05 < gb.aabb.minX ||
        gb.aabb.maxY + 0.05 < g.aabb.minY ||
        g.aabb.maxY + 0.05 < gb.aabb.minY
      )
        continue;
      const pen = satPen(g, gb);
      if (pen > worst) {
        worst = pen;
        which = i;
      }
    }
    return { worst, which };
  };

  // --- team specifics ---
  if (kind === "team") {
    if (!Array.isArray(L.spawnPoints)) err("spawnPoints not array");
    if (!Array.isArray(L.shieldAnchors)) err("shieldAnchors not array");
    if (!Array.isArray(L.crateSpawns) || L.crateSpawns.length !== 0)
      err("team crateSpawns must be []");
    if (L.rig !== null) err("team rig must be null");
    const spawns = Array.isArray(L.spawnPoints) ? L.spawnPoints : [];
    if (spawns.length < 8 || spawns.length > 11) err(`spawnPoints ${spawns.length} not in 8..11`);
    const covered = new Set();
    let maxSpawnPen = 0;
    spawns.forEach((sp, si) => {
      if (!sp || !isNum(sp.x) || !isNum(sp.y) || !Array.isArray(sp.chars)) {
        err(`spawn ${si} schema`);
        return;
      }
      if (Object.keys(sp).sort().join(",") !== "chars,x,y") err(`spawn ${si} extra keys`);
      if (sp.chars.length < 1 || sp.chars.length > 5)
        err(`spawn ${si} chars count ${sp.chars.length}`);
      if (new Set(sp.chars).size !== sp.chars.length) err(`spawn ${si} duplicate chars`);
      // find support floor under spawn: horizontal block top within 0.6 below each char and covering x with >= 80% of char width
      for (const cid of sp.chars) {
        if (!CHARS[cid]) {
          err(`spawn ${si} unknown char ${cid}`);
          continue;
        }
        covered.add(cid);
        const c = CHARS[cid];
        const cg = rectGeom(sp.x, sp.y, c.w, c.h, 0);
        const bottom = sp.y - c.h / 2;
        // overlap with blocks
        const { worst, which } = maxOverlapWithBlocks(cg, 0.03);
        if (worst > maxSpawnPen) maxSpawnPen = worst;
        if (worst > 0.03 + 1e-6)
          err(
            `spawn ${si} (${cid}) overlaps block ${which} (${blocks[which].mat}) by ${worst.toFixed(3)}`,
          );
        // support block: horizontal top, horiz coverage >= 0.8*W, top within [-0.03, 0.6] below char bottom
        let support = null,
          bestGap = Infinity,
          bestTop = null;
        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i];
          if (
            Math.abs(((b.angle % 360) + 360) % 360) > 0.01 &&
            Math.abs(Math.abs(b.angle) - 360) > 0.01
          ) {
            // angle must be ~0 (or 360); allow 180 (same horizontal top)
            const an = Math.abs(b.angle) % 360;
            if (!(Math.abs(an) < 0.01 || Math.abs(an - 180) < 0.01 || Math.abs(an - 360) < 0.01))
              continue;
          }
          const top = b.y + b.h / 2;
          const gap = bottom - top;
          if (gap < -0.03 - 1e-6 || gap > 0.6 + 1e-6) continue;
          const b0 = b.x - b.w / 2,
            b1 = b.x + b.w / 2;
          const c0 = sp.x - c.w / 2,
            c1 = sp.x + c.w / 2;
          const cov = Math.min(b1, c1) - Math.max(b0, c0);
          if (cov < c.w * 0.8 - 1e-6) continue;
          if (gap < bestGap) {
            bestGap = gap;
            bestTop = top;
            support = i;
          }
        }
        if (support === null)
          err(
            `spawn ${si} (${cid}) has no support block within 0.6 below (bottom=${bottom.toFixed(2)})`,
          );
        // headroom rule for tall chars: free vertical clearance above support floor to nearest block overhead >= 3.8
        if (cid === "hank" || cid === "mort") {
          const floorTop = bestTop;
          if (floorTop === null) continue;
          let minCeil = Infinity,
            ceilBlock = -1;
          for (let i = 0; i < blocks.length; i++) {
            if (i === support) continue;
            const g = geoms[i];
            if (g.aabb.maxX <= sp.x - c.w / 2 + 1e-6 || g.aabb.minX >= sp.x + c.w / 2 - 1e-6)
              continue;
            // ignore blocks below/at the floor
            if (g.aabb.maxY <= floorTop + 0.05) continue;
            if (g.aabb.minY > floorTop + 0.05 && g.aabb.minY < minCeil) {
              minCeil = g.aabb.minY;
              ceilBlock = i;
            }
          }
          const clear = minCeil - floorTop;
          if (clear < 3.8 - 1e-6)
            err(
              `spawn ${si} (${cid}) headroom ${clear.toFixed(2)} < 3.8 (ceiling block ${ceilBlock})`,
            );
        }
      }
    });
    for (const cid of CHAR_IDS)
      if (!covered.has(cid)) err(`character ${cid} not available at any spawn point`);
    report.maxSpawnPen = maxSpawnPen;

    // shield anchors
    const sa = Array.isArray(L.shieldAnchors) ? L.shieldAnchors : [];
    if (sa.length !== 3) err(`shieldAnchors count ${sa.length} != 3`);
    const bb = bboxOf(blocks);
    const midX = (bb.minX + bb.maxX) / 2;
    const height = bb.maxY - bb.minY;
    let hasLeft = false,
      hasTop = false,
      hasRight = false;
    sa.forEach((a, i) => {
      if (!a || !isNum(a.x) || !isNum(a.y) || !isNum(a.angle)) {
        err(`shieldAnchor ${i} schema`);
        return;
      }
      if (Object.keys(a).sort().join(",") !== "angle,x,y") err(`shieldAnchor ${i} extra keys`);
      const ang = ((a.angle % 360) + 360) % 360;
      if (a.angle >= 70 && a.angle <= 100 && a.x < midX) hasLeft = true;
      else if (
        (Math.abs(a.angle) <= 15 || Math.abs(ang) <= 15) &&
        a.angle > -15 &&
        a.y > bb.minY + 0.55 * height
      )
        hasTop = true;
      else if (a.angle <= -70 && a.angle >= -100 && a.x > midX) hasRight = true;
      else
        err(
          `shieldAnchor ${i} not a left-flank(~80-90)/roof(~0)/right-flank(~-80--90) slot: (${a.x},${a.y}) ang ${a.angle}`,
        );
      const pg = rectGeom(a.x, a.y, 9.48, 1.46, a.angle);
      const { worst, which } = maxOverlapWithBlocks(pg, 0.05);
      if (worst > 0.05 + 1e-6)
        err(`shieldAnchor ${i} panel overlaps block ${which} by ${worst.toFixed(3)}`);
    });
    if (!hasLeft) err("shieldAnchors missing left flank (angle ~85)");
    if (!hasTop) err("shieldAnchors missing roof/upper anchor (angle ~0)");
    if (!hasRight) err("shieldAnchors missing right flank (angle ~-85)");

    // trampoline path
    if (tp && isNum(tp.ax) && isNum(tp.ay) && isNum(tp.bx) && isNum(tp.by)) {
      const len = Math.hypot(tp.bx - tp.ax, tp.by - tp.ay);
      if (len < 8) err(`trampolinePath length ${len.toFixed(2)} < 8`);
      if (Math.abs(tp.ay - tp.by) > 0.05) err("trampolinePath not horizontal");
      for (let s = 0; s <= 10; s++) {
        const t = s / 10;
        const x = tp.ax + (tp.bx - tp.ax) * t,
          y = tp.ay + (tp.by - tp.ay) * t;
        const bg = rectGeom(x, y, 9.98, 0.82, 0);
        const { worst, which } = maxOverlapWithBlocks(bg, 0.05);
        if (worst > 0.05 + 1e-6) {
          err(`trampoline bar at t=${t.toFixed(1)} overlaps block ${which} by ${worst.toFixed(3)}`);
          break;
        }
      }
    }
    // height constraints
    if (spec.height) {
      const hgt = bb.maxY - bb.minY;
      if (hgt < spec.height[0] || hgt > spec.height[1])
        err(`height ${hgt.toFixed(2)} outside ${spec.height[0]}..${spec.height[1]}`);
      report.height = hgt;
    }
    report.spawns = spawns.length;
    report.anchors = anchors.length;
    report.maxPen = maxPen;
    report.materials = [...matSet];
    report.matCount = matSet.size;
  }

  // --- neutral specifics ---
  if (kind === "neutral") {
    if (!Array.isArray(L.spawnPoints) || L.spawnPoints.length !== 0)
      err("neutral spawnPoints must be []");
    if (!Array.isArray(L.shieldAnchors) || L.shieldAnchors.length !== 0)
      err("neutral shieldAnchors must be []");
    if (L.rig !== null) err("neutral rig must be null");
    const cs = Array.isArray(L.crateSpawns) ? L.crateSpawns : [];
    if (cs.length < spec.crates[0] || cs.length > spec.crates[1])
      err(`crateSpawns ${cs.length} outside ${spec.crates[0]}..${spec.crates[1]}`);
    let hazardCount = 0;
    const crateGeoms = [];
    cs.forEach((c, ci) => {
      if (!c || !isNum(c.x) || !isNum(c.y) || !Array.isArray(c.loot)) {
        err(`crate ${ci} schema`);
        return;
      }
      if (Object.keys(c).sort().join(",") !== "loot,x,y") err(`crate ${ci} extra keys`);
      const lootKey = JSON.stringify(c.loot);
      const normal = JSON.stringify(["fence", "bouncecastle", "upgrade"]);
      const hazard = JSON.stringify(["hailstorm"]);
      if (c.loot.length === 0 || c.loot.some((p) => !POWERUPS.includes(p)))
        err(`crate ${ci} bad loot ${lootKey}`);
      if (lootKey !== normal && lootKey !== hazard)
        err(`crate ${ci} loot not canonical normal/hazard array: ${lootKey}`);
      if (lootKey === hazard) hazardCount++;
      const cg = rectGeom(c.x, c.y, 2, 2, 0);
      crateGeoms.push(cg);
      const { worst, which } = maxOverlapWithBlocks(cg, 0.03);
      if (worst > 0.03 + 1e-6) err(`crate ${ci} overlaps block ${which} by ${worst.toFixed(3)}`);
      // support: horizontal platform block top within [-0.03,0.6] below crate bottom covering >= 1.9 width
      const bottom = c.y - 1;
      let ok = false;
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        const an = Math.abs(((b.angle % 360) + 360) % 360);
        if (!(an < 0.01 || Math.abs(an - 180) < 0.01 || Math.abs(an - 360) < 0.01)) continue;
        const top = b.y + b.h / 2;
        const gap = bottom - top;
        if (gap < -0.03 - 1e-6 || gap > 0.6 + 1e-6) continue;
        const cov = Math.min(b.x + b.w / 2, c.x + 1) - Math.max(b.x - b.w / 2, c.x - 1);
        if (cov >= 1.9 - 1e-6) {
          ok = true;
          break;
        }
      }
      // stacked crates may also rest on another crate's top
      if (!ok) {
        for (let j = 0; j < cs.length; j++) {
          if (j === ci) continue;
          const oc = cs[j];
          if (!oc || !isNum(oc.x) || !isNum(oc.y)) continue;
          const gap = bottom - (oc.y + 1);
          if (gap < -0.03 - 1e-6 || gap > 0.6 + 1e-6) continue;
          const cov = Math.min(oc.x + 1, c.x + 1) - Math.max(oc.x - 1, c.x - 1);
          if (cov >= 1.9 - 1e-6) {
            ok = true;
            break;
          }
        }
      }
      if (!ok) err(`crate ${ci} at (${c.x},${c.y}) not resting on a horizontal platform block`);
    });
    for (let i = 0; i < crateGeoms.length; i++)
      for (let j = i + 1; j < crateGeoms.length; j++) {
        const pen = satPen(crateGeoms[i], crateGeoms[j]);
        if (pen > 0.03) err(`crates ${i} and ${j} overlap by ${pen.toFixed(3)}`);
      }
    if (cs.length > 0) {
      const frac = hazardCount / cs.length;
      if (frac < 0.18 || frac > 0.42)
        err(`hazard crate fraction ${frac.toFixed(2)} not roughly 30%`);
    }
    report.crates = cs.length;
    report.hazardCrates = hazardCount;
    report.anchors = anchors.length;
    report.maxPen = maxPen;
    report.materials = [...matSet];
    report.matCount = matSet.size;
  }

  // --- special demolition-rig ---
  if (kind === "special") {
    if (!Array.isArray(L.spawnPoints) || L.spawnPoints.length !== 0)
      err("special spawnPoints must be []");
    if (!Array.isArray(L.shieldAnchors) || L.shieldAnchors.length !== 0)
      err("special shieldAnchors must be []");
    if (!Array.isArray(L.crateSpawns) || L.crateSpawns.length !== 0)
      err("special crateSpawns must be []");
    const rig = L.rig;
    if (!rig || rig.minX !== -12.27 || rig.maxX !== 12.27 || rig.railY !== 8.0)
      err(`rig mismatch ${JSON.stringify(rig)}`);
    if (rig && Object.keys(rig).sort().join(",") !== "maxX,minX,railY") err("rig extra keys");
    // 2 foundation columns at x=-26 and x=+26
    for (const sx of [-26, 26]) {
      const cols = blocks.filter((b) => b.mat === "foundation" && near(b.x, sx, 0.05) && b.h >= 6);
      if (cols.length === 0) err(`missing foundation column at x=${sx}`);
      const top = Math.max(0, ...cols.map((b) => b.y + b.h / 2));
      if (Math.abs(top - 8.0) > 0.1) err(`column at x=${sx} top ${top.toFixed(2)} != railY 8.0`);
    }
    // anchored rail blocks around railY spanning the cart track (rail top at y=8)
    const rails = blocks.filter(
      (b) => b.mat === "foundation" && Math.abs(b.y + b.h / 2 - 8.0) < 0.15 && b.w >= 4,
    );
    if (rails.length === 0) err("no anchored foundation rail blocks with top at railY");
    // rail continuous between columns
    let railCover = 0;
    for (const r of rails) railCover += r.w;
    if (railCover < 40) err(`rail coverage ${railCover} too small`);
    // cart clearance above rail top within travel range
    for (const b of blocks) {
      const g = blockGeom(b);
      if (g.aabb.maxX > -13 && g.aabb.minX < 13 && g.aabb.minY > 8.05 && g.aabb.minY < 11.5)
        err(`block blocks cart travel above rail: (${b.x},${b.y})`);
    }
    report.blocks = blocks.length;
    report.anchors = anchors.length;
    report.maxPen = maxPen;
  }
  return report;
}

function main() {
  const errors = [];
  const reports = {};
  let index = null;
  const indexPath = path.join(LAYOUT_DIR, "index.json");
  if (!fs.existsSync(indexPath)) {
    errors.push("missing layouts/index.json");
  } else {
    try {
      index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    } catch (e) {
      errors.push("index.json parse: " + e.message);
    }
  }
  if (index) {
    const keys = Object.keys(index).sort().join(",");
    if (keys !== "neutral,special,team") errors.push("index.json keys " + keys);
    if (JSON.stringify(index.team) !== JSON.stringify(TEAM_ORDER))
      errors.push("index.team order/content mismatch");
    if (JSON.stringify(index.neutral) !== JSON.stringify(NEUTRAL_ORDER))
      errors.push("index.neutral order/content mismatch");
    if (JSON.stringify(index.special) !== JSON.stringify(SPECIAL_ORDER))
      errors.push("index.special mismatch");
  }
  const all = [
    ...TEAM_ORDER.map((id) => [id, "team"]),
    ...NEUTRAL_ORDER.map((id) => [id, "neutral"]),
    ...SPECIAL_ORDER.map((id) => [id, "special"]),
  ];
  for (const [id, kind] of all) {
    const p = path.join(LAYOUT_DIR, id + ".json");
    if (!fs.existsSync(p)) {
      errors.push(`missing layout file ${id}.json`);
      continue;
    }
    let L;
    try {
      L = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (e) {
      errors.push(`[${id}] JSON parse: ${e.message}`);
      continue;
    }
    const rep = {};
    validateLayout(id, kind, L, errors, rep);
    reports[id] = rep;
  }
  // unexpected layout files
  if (fs.existsSync(LAYOUT_DIR)) {
    const expected = new Set([...all.map(([id]) => id + ".json"), "index.json"]);
    for (const f of fs.readdirSync(LAYOUT_DIR))
      if (!expected.has(f)) errors.push(`unexpected file layouts/${f}`);
  }

  console.log("=== THE HOA layout validation ===");
  for (const [id, kind] of all) {
    const r = reports[id];
    if (!r) continue;
    if (kind === "team") {
      console.log(
        `${id.padEnd(15)} team     blocks=${String(r.blocks ?? 0).padStart(3)} spawns=${r.spawns} anchors=${r.anchors} mats=${r.matCount} maxPen=${(r.maxPen ?? 0).toFixed(2)} maxSpawnPen=${(r.maxSpawnPen ?? 0).toFixed(2)} height=${r.height ? r.height.toFixed(1) : "-"}`,
      );
    } else if (kind === "neutral") {
      console.log(
        `${id.padEnd(15)} neutral  blocks=${String(r.blocks ?? 0).padStart(3)} crates=${r.crates} hazard=${r.hazardCrates} anchors=${r.anchors} mats=${r.matCount} maxPen=${(r.maxPen ?? 0).toFixed(2)}`,
      );
    } else {
      console.log(
        `${id.padEnd(15)} special  blocks=${String(r.blocks ?? 0).padStart(3)} anchors=${r.anchors} maxPen=${(r.maxPen ?? 0).toFixed(2)}`,
      );
    }
  }
  if (errors.length) {
    console.log(`\nFAIL: ${errors.length} finding(s)`);
    for (const e of errors) console.log("  - " + e);
    process.exit(1);
  }
  console.log(
    `\nPASS: ${all.length} layouts valid (blocks, connectivity/anchors, spawns for every listed character, shields, trampoline path, crates, rig)`,
  );
}

main();

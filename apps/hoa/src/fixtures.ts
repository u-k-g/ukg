// Built-in offline fixtures for the screen and controller. All content is
// original to THE HOA; layout coordinates are generated procedurally here.

import {
  CHAR_IDS,
  BULLET_KIND_INDEX,
  type LobbyMsg,
  type ServerMsg,
  type SnapshotMsg,
  type ViewMsg,
} from "./protocol";

type Row = number[];

const ORIGIN_Y = -41.8;
const TEAM_A_X = -48.5;
const TEAM_B_X = 48.5;

class StructureBuilder {
  blocks: Row[] = [];
  private nextId = 1;
  private originX: number;
  private originY: number;
  private mirror: number;
  private team: number;

  constructor(originX: number, originY: number, mirror: boolean, team = -1) {
    this.originX = originX;
    this.originY = originY;
    this.mirror = mirror ? -1 : 1;
    this.team = team;
  }

  add(
    lx: number,
    ly: number,
    angleDeg: number,
    w: number,
    h: number,
    mat: number,
    opts: { shape?: number; hpFrac?: number; flags?: number; id?: number } = {},
  ): void {
    const x = this.originX + lx * this.mirror;
    const y = this.originY + ly;
    const angle = angleDeg * this.mirror;
    const id = opts.id ?? this.nextId++;
    if (opts.id === undefined) this.nextId = id + 1;
    this.blocks.push([
      id,
      round2(x),
      round2(y),
      round2(angle),
      w,
      h,
      opts.shape ?? 0,
      mat,
      opts.hpFrac ?? 1,
      opts.flags ?? 0,
      this.team,
    ]);
  }

  rect(
    lx: number,
    ly: number,
    angleDeg: number,
    w: number,
    h: number,
    mat: number,
    opts: { hpFrac?: number; flags?: number; id?: number } = {},
  ): void {
    this.add(lx, ly, angleDeg, w, h, mat, { ...opts, shape: 0 });
  }

  circle(
    lx: number,
    ly: number,
    radius: number,
    mat: number,
    opts: { hpFrac?: number; flags?: number } = {},
  ): void {
    this.add(lx, ly, 0, radius, radius, mat, { ...opts, shape: 1 });
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function damageFor(index: number): number {
  // Deterministic light damage across a handful of blocks so cracks show.
  const pattern = [1, 1, 0.92, 1, 0.62, 1, 1, 0.31, 1, 0.78, 1, 1, 0.52, 1, 0.95, 1];
  return pattern[index % pattern.length] ?? 1;
}

function buildCraftsman(sb: StructureBuilder): void {
  // Foundation rows.
  for (let c = 0; c < 8; c++) {
    sb.rect(-14 + c * 4, 0.5, 0, 3.8, 0.9, c % 2 === 0 ? 8 : 5, { hpFrac: 1 });
    sb.rect(-14 + c * 4, 1.35, 0, 3.8, 0.8, 5, { hpFrac: 1 });
  }
  // Ground-floor brick walls (10 x 4 grid) with pumice window panes.
  let n = 0;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 10; c++) {
      const lx = -15.1 + c * 3.25;
      const ly = 2.45 + r * 1.58;
      const isWindow = (r === 1 || r === 2) && (c === 1 || c === 4 || c === 7);
      if (isWindow) {
        sb.rect(lx, ly, 0, 2.1, 1.25, 6, { hpFrac: 1 });
      } else {
        sb.rect(lx, ly, 0, 3.05, 1.45, 4, { hpFrac: damageFor(n++) });
      }
    }
  }
  // Floor band.
  for (let c = 0; c < 10; c++) {
    sb.rect(-15.1 + c * 3.25, 8.75, 0, 3.2, 0.7, 3, { hpFrac: 1 });
  }
  // Second storey lumber walls with windows.
  n = 0;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 7; c++) {
      const lx = -9.4 + c * 3.15;
      const ly = 9.95 + r * 1.55;
      const isWindow = (r === 1 || r === 2) && (c === 1 || c === 5);
      if (isWindow) {
        sb.rect(lx, ly, 0, 2.05, 1.2, 6, { hpFrac: 1 });
      } else {
        sb.rect(lx, ly, 0, 2.95, 1.4, 3, { hpFrac: damageFor(n++) });
      }
    }
  }
  for (let c = 0; c < 7; c++) {
    sb.rect(-9.4 + c * 3.15, 15.45, 0, 3.1, 0.65, 3, { hpFrac: 1 });
  }
  // Gable roof: chunky thatch shingles on both slopes with ridge cap.
  const rad = (30 * Math.PI) / 180;
  for (const s of [-1, 1]) {
    const ang = s === 1 ? 30 : -30;
    const dx = -s * Math.cos(rad);
    const dy = Math.sin(rad);
    const nx = Math.sin(rad) * -s;
    const ny = Math.cos(rad);
    for (let layer = 0; layer < 3; layer++) {
      for (let j = 0; j < 6; j++) {
        const along = j * 1.95 + 1.05 + layer * 0.55;
        const lx = s * 11.9 + dx * along + nx * (layer * 0.92);
        const ly = 16.0 + dy * along + ny * (layer * 0.92);
        sb.rect(lx, ly, ang, 3.3, 1.05, 0, { hpFrac: damageFor(n++ + 3) });
      }
    }
  }
  for (let j = 0; j < 4; j++) {
    sb.rect(-4.4 + j * 2.95, 21.35, 0, 3.0, 0.95, 0, { hpFrac: 0.88 });
  }
  // Chimney.
  for (let i = 0; i < 4; i++) {
    sb.rect(6.8, 18.3 + i * 1.45, 0, 2.0, 1.55, 4, { hpFrac: i === 2 ? 0.45 : 0.95 });
  }
  sb.rect(6.8, 23.95, 0, 2.6, 0.6, 5, { hpFrac: 1 });
  // Porch posts, roof and steps.
  for (const px of [-18.4, -11.2]) {
    for (let i = 0; i < 3; i++) sb.rect(px, 2.2 + i * 1.5, 0, 0.75, 1.55, 3, { hpFrac: 1 });
  }
  for (let i = 0; i < 3; i++) {
    sb.rect(-14.8 + (i - 1) * 2.6, 6.95 + i * 0.18, 11, 3.5, 0.75, 0, { hpFrac: 1 });
  }
  sb.rect(-14.8, 0.9, 0, 7.2, 0.8, 5, { hpFrac: 1 });
  // Garden furniture & planters.
  sb.rect(-20.4, 1.1, 0, 2.2, 1.4, 2, { hpFrac: 1 });
  sb.rect(19.8, 1.0, 0, 2.0, 1.2, 2, { hpFrac: 1 });
  sb.rect(20.0, 2.0, 0, 0.9, 1.1, 2, { hpFrac: 1 });
  sb.rect(-20.6, 2.0, 0, 0.9, 1.0, 2, { hpFrac: 1 });
  sb.rect(13.4, 1.2, 0, 1.6, 1.5, 2, { hpFrac: 0.7 });
  // Hedge clumps along the base.
  for (let i = 0; i < 11; i++) {
    const lx = -15.5 + i * 3.1;
    const ly = 1.15 + (i % 2) * 0.15;
    if (i % 3 === 1) {
      sb.circle(lx, ly + 0.1, 1.25, 1, { hpFrac: damageFor(i) });
    } else {
      sb.rect(lx, ly, 0, 2.5, 1.45, 1, { hpFrac: damageFor(i + 2) });
    }
  }
  // Two privacy fence panels active in front.
  sb.rect(-14.5, 0.8, 0, 7.2, 1.75, 2, { hpFrac: 1, flags: 8 });
  sb.rect(14.5, 0.8, 0, 7.2, 1.75, 2, { hpFrac: 1, flags: 8 });
  // Some cracked brick accents around the porch.
  sb.rect(-17.0, 4.2, 0, 1.2, 2.2, 4, { hpFrac: 0.3 });
}

function buildTower(sb: StructureBuilder): void {
  // Foundation + podium.
  for (let c = 0; c < 6; c++) {
    sb.rect(-10 + c * 4, 0.5, 0, 3.85, 0.9, 8, { hpFrac: 1 });
    sb.rect(-10 + c * 4, 1.4, 0, 3.85, 0.85, 5, { hpFrac: 1 });
    sb.rect(-10 + c * 4, 2.25, 0, 3.85, 0.75, 5, { hpFrac: 0.9 });
  }
  // Ten-storey grid of brick / concrete / pumice facade.
  let n = 0;
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 6; c++) {
      const lx = -10 + c * 4;
      const ly = 3.15 + r * 1.55;
      const isWindow =
        (c === 1 || c === 4) && (r === 2 || r === 3 || r === 5 || r === 6 || r === 8);
      if (isWindow) {
        sb.rect(lx, ly, 0, 2.15, 1.15, 6, { hpFrac: 1 });
      } else {
        const mat = r < 4 ? 4 : r < 7 ? 5 : 3;
        sb.rect(lx, ly, 0, 3.85, 1.45, mat, { hpFrac: damageFor(n++) });
      }
    }
  }
  // Slab bands.
  for (const by of [3.0, 9.15, 15.3, 18.9]) {
    for (let c = 0; c < 6; c++) {
      sb.rect(-10 + c * 4, by, 0, 4.1, 0.5, 5, { hpFrac: 1 });
    }
  }
  // Balconies with pumice rails.
  for (const [bx, by] of [
    [-11.6, 5.2],
    [11.6, 5.2],
    [-11.6, 11.3],
    [11.6, 11.3],
    [-11.6, 17.4],
    [11.6, 17.4],
  ] as const) {
    sb.rect(bx, by, 0, 4.6, 0.6, 6, { hpFrac: 1 });
    sb.rect(bx, by + 0.65, 0, 4.0, 0.5, 6, { hpFrac: 0.85 });
  }
  // Penthouse + roof.
  for (let c = 0; c < 3; c++) {
    sb.rect(-4 + c * 4, 19.6 + 0.0, 0, 3.8, 1.4, 5, { hpFrac: 1 });
  }
  const rad = (32 * Math.PI) / 180;
  for (const s of [-1, 1]) {
    const ang = s === 1 ? 32 : -32;
    const dx = -s * Math.cos(rad);
    const dy = Math.sin(rad);
    const nx = Math.sin(rad) * -s;
    const ny = Math.cos(rad);
    for (let layer = 0; layer < 2; layer++) {
      for (let j = 0; j < 5; j++) {
        const along = j * 1.95 + 1.05 + layer * 0.45;
        const lx = s * 7.2 + dx * along + nx * (layer * 0.9);
        const ly = 20.55 + dy * along + ny * (layer * 0.9);
        sb.rect(lx, ly, ang, 3.2, 1.05, 0, { hpFrac: damageFor(n++ + 1) });
      }
    }
  }
  for (let j = 0; j < 3; j++) {
    sb.rect(-2.8 + j * 2.8, 24.5, 0, 2.9, 0.9, 0, { hpFrac: 1 });
  }
  // Roof vents, boulders, furniture.
  sb.rect(5.2, 21.9, 0, 1.3, 2.0, 2, { hpFrac: 1 });
  sb.rect(-5.6, 21.7, 0, 1.4, 1.6, 2, { hpFrac: 0.8 });
  sb.circle(-14.2, 1.6, 1.35, 7, { hpFrac: 1 });
  sb.circle(14.4, 1.5, 1.15, 7, { hpFrac: 1 });
  sb.rect(15.2, 1.1, 0, 2.2, 1.4, 2, { hpFrac: 1 });
  sb.rect(-15.0, 1.1, 0, 2.0, 1.3, 2, { hpFrac: 0.75 });
  sb.rect(13.2, 2.3, 0, 0.9, 1.0, 2, { hpFrac: 1 });
  sb.rect(-13.4, 2.2, 0, 0.9, 1.0, 2, { hpFrac: 1 });
  // Hedges along the base.
  for (let i = 0; i < 10; i++) {
    const lx = -13.5 + i * 3.0;
    const ly = 1.1 + (i % 2) * 0.12;
    if (i % 2 === 0) {
      sb.rect(lx, ly, 0, 2.4, 1.35, 1, { hpFrac: damageFor(i + 4) });
    } else {
      sb.circle(lx, ly + 0.05, 1.15, 1, { hpFrac: damageFor(i) });
    }
  }
  sb.rect(0, 0.75, 0, 7.0, 1.65, 2, { hpFrac: 1, flags: 8 });
}

function buildNeutral(sb: StructureBuilder): void {
  // Driveway ramp foundation.
  for (let c = 0; c < 8; c++) {
    sb.rect(-11.9 + c * 3.4, 0.5, 0, 3.2, 0.85, c % 2 ? 5 : 8, { hpFrac: 1 });
  }
  // Ramp slabs rising to the right.
  for (let c = 0; c < 5; c++) {
    sb.rect(-9.2 + c * 3.55, 1.65 + c * 0.82, 13, 4.0, 0.95, 5, {
      hpFrac: c === 2 ? 0.55 : 1,
    });
  }
  // Lumber rail ties.
  for (let c = 0; c < 4; c++) {
    sb.rect(-8.2 + c * 3.7, 2.25 + c * 0.85, 13, 0.8, 0.8, 3, { hpFrac: 1 });
  }
  // Brick gate pillars.
  for (const px of [-11.8, 11.8]) {
    for (let i = 0; i < 3; i++) sb.rect(px, 2.0 + i * 1.5, 0, 1.9, 1.45, 4, { hpFrac: 1 });
    sb.rect(px, 6.55, 0, 2.6, 0.65, 5, { hpFrac: 1 });
  }
  // Shrubs & lawn decor.
  for (let i = 0; i < 6; i++) {
    sb.circle(-11 + i * 4.4, 1.0, 1.05, 1, { hpFrac: damageFor(i) });
  }
  sb.rect(-14.4, 1.05, 0, 1.6, 1.3, 2, { hpFrac: 1 });
  sb.rect(14.6, 1.1, 0, 1.5, 1.4, 2, { hpFrac: 0.7 });
  sb.circle(15.0, 2.4, 0.9, 7, { hpFrac: 1 });
  // Bounce bar powerup active.
  sb.rect(2.5, 9.0, 0, 7.4, 1.0, 1, { hpFrac: 1, flags: 16 });
  // Crates: yellow notice (flag 2) and red hazard (flag 4).
  const crates: Array<[number, number, number, number]> = [
    [-6.8, 2.6, 3, 2],
    [-6.8, 4.8, -8, 2],
    [-2.4, 2.2, 4, 2],
    [2.0, 2.6, -5, 4],
    [2.2, 4.8, 7, 2],
    [8.2, 5.8, -6, 4],
    [-0.4, 6.9, 5, 2],
  ];
  for (const [cx, cy, ang, flag] of crates) {
    sb.rect(cx, cy, ang, 2.2, 2.2, 2, { hpFrac: 1, flags: flag });
  }
}

function buildBodies(): Row[] {
  const a = new StructureBuilder(TEAM_A_X, ORIGIN_Y, false, 0);
  buildCraftsman(a);
  const b = new StructureBuilder(TEAM_B_X, ORIGIN_Y, true, 1);
  buildTower(b);
  const n = new StructureBuilder(0, ORIGIN_Y, false, -1);
  buildNeutral(n);
  return [...a.blocks, ...b.blocks, ...n.blocks];
}

export function computeTraj(
  x: number,
  y: number,
  angleDeg: number,
  power: number,
): Array<[number, number]> {
  const rad = (angleDeg * Math.PI) / 180;
  const speed = 16 + Math.max(0, Math.min(1, power)) * 31;
  const vx = Math.cos(rad) * speed;
  const vy = Math.sin(rad) * speed;
  const pts: Array<[number, number]> = [];
  for (let i = 1; i <= 20; i++) {
    const t = i * 0.098;
    const px = x + vx * t;
    const py = y + vy * t - 0.5 * 24 * t * t;
    if (py < ORIGIN_Y - 2) break;
    pts.push([round2(px), round2(py)]);
  }
  return pts;
}

function charRow(
  charId: string,
  x: number,
  y: number,
  angle: number,
  facing: number,
  state: number,
  team: 0 | 1,
  active: number,
): Row {
  const idx = Math.max(0, CHAR_IDS.indexOf(charId));
  return [idx, x, y, angle, facing, state, team, active];
}

function baseSnapshot(overrides: Partial<SnapshotMsg> = {}): SnapshotMsg {
  const bodies = buildBodies();
  const chars = [
    // Team 0 (White) living neighbors, active Betty aiming.
    charRow("ron", -30.5, -40.3, 0, 1, 0, 0, 0),
    charRow("betty", -27.2, -40.65, 0, 1, 1, 0, 1),
    charRow("hank", -23.6, -40.0, 0, 1, 8, 0, 0),
    charRow("pete", -20.6, -40.75, 0, 1, 0, 0, 0),
    charRow("nora", -34.6, -40.55, 0, 1, 5, 0, 0),
    // Team 1 (Red) living neighbors.
    charRow("twins", 20.6, -40.55, 0, -1, 0, 1, 0),
    charRow("mort", 23.8, -40.3, 0, -1, 3, 1, 0),
    charRow("gus", 27.2, -40.45, 0, -1, 7, 1, 0),
    charRow("betty", 33.6, -40.55, 0, -1, 6, 1, 0),
  ];
  const aim = { visible: true, x: -27.0, y: -39.85, angle: 38, power: 0.72 };
  const traj = computeTraj(aim.x, aim.y, aim.angle, aim.power);
  return {
    t: "snapshot",
    phase: "aim",
    room: "HOME",
    round: 1,
    mode: "bo5",
    scoreA: 0,
    scoreB: 0,
    seriesTarget: 3,
    activeTeam: 0,
    activePlayerName: "Alex",
    activeCharId: "betty",
    weaponId: "flamingo",
    weaponName: "Flamingo Fling",
    timer: 18.4,
    countdown: 0,
    sidesFlipped: false,
    paused: false,
    tutorialTitle: "",
    tutorialText: "",
    triggerHint: false,
    canKamikaze: true,
    tapPrompt: null,
    banner: { title: "", sub: "", kind: "none" },
    teams: [
      {
        team: 0,
        playerName: "Alex",
        layout: "split-level",
        aliveCount: 5,
        chars: [
          { charId: "betty", alive: true, active: true },
          { charId: "ron", alive: true, active: false },
          { charId: "hank", alive: true, active: false },
          { charId: "pete", alive: true, active: false },
          { charId: "chad", alive: false, active: false },
          { charId: "nora", alive: true, active: false },
        ],
      },
      {
        team: 1,
        playerName: "Sam",
        layout: "condo-tower",
        aliveCount: 4,
        chars: [
          { charId: "mort", alive: true, active: false },
          { charId: "gus", alive: true, active: false },
          { charId: "twins", alive: true, active: false },
          { charId: "betty", alive: true, active: false },
          { charId: "ron", alive: false, active: false },
          { charId: "hank", alive: false, active: false },
        ],
      },
    ],
    cam: { mode: "aim", x: 0, y: -14, zoom: 1.0, shake: 0, pip: true },
    activeAim: aim,
    traj,
    bodies,
    chars,
    bullets: [
      [BULLET_KIND_INDEX.flamingo ?? 0, -6.2, -24.5, 38, 1.0, 0],
      [BULLET_KIND_INDEX.skyrocket ?? 4, 14.5, -8.0, 140, 1.0, 1],
      [BULLET_KIND_INDEX.tri_main ?? 5, 1.5, -5.5, 290, 1.0, 0],
      [BULLET_KIND_INDEX.squirrel_mini ?? 10, 8.2, -27.0, 200, 1.0, 0],
      [BULLET_KIND_INDEX.hail ?? 13, 18.0, 7.0, 250, 1.0, 1],
      [BULLET_KIND_INDEX.drone_bomb ?? 12, -14.5, -3.5, 180, 1.0, 0],
    ],
    fx: [
      [1, -16.0, -13.0, 7.0, 0, 0, 0],
      [2, -30.5, -34.0, 2.2, 0, 0, 0],
      [3, 12.5, -33.5, 2.4, 4, 0, 0],
      [4, 3.5, -30.5, 3.0, 0, 0, 0],
      [5, -27.0, -39.85, 1.5, 0, 0, 0],
      [6, -18.0, -24.0, 1.0, 0, 0, 0],
      [7, 0.8, -32.8, 3.0, 0, 0, 0],
      [8, -31.5, -37.0, 2.6, 0, 0, 0],
      [1, 22.5, -18.0, 4.6, 0, 0, 0],
    ],
    sounds: [
      ["flamingo_fire", 0.8, 1.0],
      ["flamingo_boom", 0.9, 1.0],
      ["break_brick", 0.65, 1.0],
      ["powerup_get", 0.75, 1.0],
    ],
    hazardTurns: null,
    ...overrides,
  };
}

export function fixtureSnapshot(kind: string): SnapshotMsg {
  if (kind === "trigger") {
    const s = baseSnapshot({
      phase: "aim",
      triggerHint: true,
      canKamikaze: false,
      weaponId: "skyrocket",
      weaponName: "Skyrocket Loop",
      activeCharId: "chad",
      timer: 9.2,
      tapPrompt: { x: 14.5, y: -5.4 },
    });
    s.bullets = [
      [BULLET_KIND_INDEX.skyrocket ?? 4, 14.5, -8.0, 140, 1.0, 1],
      [BULLET_KIND_INDEX.tri_main ?? 5, 1.5, -5.5, 290, 1.0, 0],
      [BULLET_KIND_INDEX.gran_main ?? 7, -11.0, -2.0, 300, 1.0, 0],
    ];
    s.chars = s.chars?.map((c) => {
      const team = Number(c[6]);
      if (team === 0 && Number(c[7]) === 1) {
        return charRow("chad", Number(c[1]), Number(c[2]), 0, 1, 1, 0, 1);
      }
      return c;
    });
    s.teams![0]!.chars = [
      { charId: "chad", alive: true, active: true },
      { charId: "betty", alive: true, active: false },
      { charId: "ron", alive: true, active: false },
      { charId: "hank", alive: true, active: false },
      { charId: "pete", alive: true, active: false },
      { charId: "nora", alive: true, active: false },
    ];
    s.fx = [
      [5, 14.5, -6.0, 1.3, 0, 0, 0],
      [1, 24.0, -22.0, 5.0, 0, 0, 0],
      [6, -2.0, -14.0, 1.0, 0, 0, 0],
      [3, 10.0, -30.0, 2.0, 3, 0, 0],
    ];
    s.sounds = [
      ["skyrocket_fire", 0.8, 1.0],
      ["skyrocket_loop", 0.5, 1.0],
    ];
    return s;
  }
  if (kind === "round2") {
    const aim2 = { visible: true, x: 27.2, y: -39.85, angle: 135, power: 0.72 };
    const s = baseSnapshot({
      phase: "aim",
      round: 2,
      sidesFlipped: true,
      activeTeam: 1,
      activePlayerName: "Sam",
      activeCharId: "mort",
      weaponId: "boulder",
      weaponName: "Mulch Boulder",
      timer: 19.5,
      banner: { title: "SAM'S TURN", sub: "", kind: "turn" },
      activeAim: aim2,
      traj: computeTraj(aim2.x, aim2.y, aim2.angle, aim2.power),
    });
    s.teams![0]!.chars = s.teams![0]!.chars.map((c) => ({ ...c, active: false }));
    s.teams![1]!.chars = s.teams![1]!.chars.map((c, i) => ({ ...c, active: i === 0 && c.alive }));
    s.chars = s.chars?.map((c) => {
      const team = Number(c[6]);
      const active = team === 1 && c[0] === 7 ? 1 : 0;
      const row = [...c];
      row[7] = active;
      return row;
    });
    return s;
  }
  if (kind === "roundEnd") {
    const s = baseSnapshot({
      phase: "roundEnd",
      scoreA: 2,
      scoreB: 1,
      activeTeam: 0,
      timer: 0,
      countdown: 0,
      banner: {
        title: "White wins!",
        sub: "",
        kind: "winner",
      },
    });
    s.activeAim = { visible: false, x: -27.0, y: -39.85, angle: 38, power: 0.72 };
    s.traj = [];
    s.bullets = [];
    s.teams![0]!.aliveCount = 4;
    s.teams![1]!.aliveCount = 0;
    s.teams![1]!.chars = s.teams![1]!.chars.map((c) => ({ ...c, alive: false }));
    s.chars = s.chars?.filter((c) => Number(c[6]) === 0);
    s.fx = [
      [1, 28.0, -24.0, 9.0, 0, 0, 0],
      [4, 20.0, -32.0, 4.0, 0, 0, 0],
      [4, -10.0, -20.0, 4.5, 0, 0, 0],
    ];
    s.sounds = [
      ["crowd_cheer", 0.8, 1.0],
      ["round_win", 0.8, 1.0],
    ];
    return s;
  }
  if (kind === "countdown") {
    return baseSnapshot({
      phase: "countdown",
      round: 2,
      countdown: 2.4,
      timer: 25,
      activeAim: { visible: false, x: -27.0, y: -39.85, angle: 38, power: 0.72 },
      traj: [],
      bullets: [],
    });
  }
  if (kind === "hazard") {
    const s = baseSnapshot({
      triggerHint: false,
      hazardTurns: { x: 0, y: -35.5, turns: 7 },
      tapPrompt: { x: 2.0, y: -3.0 },
      canKamikaze: false,
    });
    return s;
  }
  if (kind === "banner") {
    return baseSnapshot({
      banner: {
        title: "HAIL!",
        sub: "",
        kind: "powerup",
      },
      tutorialTitle: "ROUND 3",
      tutorialText: "TAP",
    });
  }
  if (kind === "gameEnd") {
    const s = baseSnapshot({
      phase: "matchEnd",
      scoreA: 3,
      scoreB: 1,
      banner: {
        title: "White wins!",
        sub: "",
        kind: "winner",
      },
    });
    s.activeAim = { visible: false, x: -27.0, y: -39.85, angle: 38, power: 0.72 };
    s.traj = [];
    s.bullets = [];
    return s;
  }
  return baseSnapshot();
}

// Evolve the ingame fixture so the big screen stays lively during a headless
// screenshot/run. Returns a fresh snapshot with drifting bullets and periodic fx.
export function fixtureTick(base: SnapshotMsg, tick: number): SnapshotMsg {
  const t = tick * 0.25;
  const bullets = (base.bullets ?? []).map((b, i) => {
    const row = [...b];
    const speed = i % 2 === 0 ? 2.1 : 1.4;
    row[1] = round2(Number(row[1]) + Math.sin(t * 0.8 + i * 1.7) * speed);
    row[2] = round2(Number(row[2]) + Math.cos(t * 0.6 + i * 2.1) * speed * 0.55);
    row[3] = Number(row[3]) + Math.sin(t * 0.5 + i) * 6;
    return row;
  });
  const tickN = tick % 40;
  let fx: unknown[][] = [];
  const sounds: unknown[][] = [];
  if (tickN > 0 && tickN % 6 === 0) {
    const spots: Array<[number, number]> = [
      [-12.0, -18.0],
      [18.0, -20.0],
      [6.0, -12.0],
      [-20.0, -26.0],
      [24.0, -28.0],
    ];
    const spot = spots[(tick / 6) % spots.length] ?? spots[0]!;
    fx = [
      [
        tick % 12 === 0 ? 1 : 3,
        spot[0],
        spot[1],
        tick % 12 === 0 ? 4.5 : 2.0,
        tick % 12 === 0 ? 0 : 3,
        0,
        0,
      ],
    ];
    sounds.push([tick % 12 === 0 ? "flamingo_boom" : "break_wood", 0.45, 1.0]);
  }
  if (tickN === 9) {
    fx = [...fx, [4, 3.5, -30.5, 3.0, 0, 0, 0]];
    sounds.push(["powerup_get", 0.6, 1.0]);
  }
  const aimAngle = 38 + Math.sin(t * 0.75) * 4.5;
  const aim = {
    ...(base.activeAim ?? { visible: true, x: -27.0, y: -39.85, angle: 38, power: 0.72 }),
    angle: round2(aimAngle),
  };
  const timer = Math.max(0, Number(base.timer ?? 18) - t * 0.35);
  let tapPrompt = base.tapPrompt;
  if (base.triggerHint && bullets[0]) {
    tapPrompt = { x: Number(bullets[0][1]), y: Number(bullets[0][2]) + 2.6 };
  }
  return {
    ...base,
    bullets,
    fx,
    sounds,
    activeAim: aim,
    traj: computeTraj(aim.x, aim.y, aim.angle, aim.power),
    timer: round2(timer),
    tapPrompt,
  };
}

export function fixtureLobby(): LobbyMsg {
  return {
    t: "lobby",
    phase: "lobby",
    room: "HOME",
    mode: "bo5",
    mirror: false,
    tutorial: false,
    masterId: "p1",
    players: [
      { id: "p1", name: "Alex", team: 0, color: "#f67c2b", ai: false },
      { id: "p2", name: "Sam", team: 0, color: "#e5b800", ai: false },
      { id: "p3", name: "Riley", team: 1, color: "#4be359", ai: false },
      { id: "p4", name: "Jordan", team: 1, color: "#31b8c4", ai: false },
    ],
    weapons: ["flamingo", "leafblower", "boulder", "citation", "triples", "granola"],
    layouts: { teamA: "split-level", teamB: "condo-tower", central: "driveway-ramp" },
    previewSlot: null,
    canStart: true,
    scoreA: 0,
    scoreB: 0,
    publicOrigin: "https://hoa.ukg.one",
    lanOrigin: "http://192.168.68.100:8080",
    joinPath: "/play?room=HOME",
    paused: false,
    passPlay: false,
    bloodMode: false,
  };
}

function view(partial: Partial<ViewMsg> & { view: ViewMsg["view"] }): ViewMsg {
  return {
    t: "view",
    nickname: "Alex",
    team: 0,
    weaponId: "flamingo",
    weaponName: "Flamingo Fling",
    weaponDesc: "Bounces, pops on 4th hit",
    canKamikaze: false,
    timer: 18,
    scoreA: 0,
    scoreB: 0,
    paused: false,
    winnerText: "",
    tutorialTitle: "",
    tutorialText: "",
    progression: 3,
    ...partial,
  };
}

export function fixtureControllerMessages(kind: string): ServerMsg[] {
  const lobby = fixtureLobby();
  const welcome = {
    t: "welcome",
    id: "p1",
    role: "controller",
    room: "HOME",
    master: true,
  } as const;
  const base: ServerMsg[] = [welcome, lobby];
  switch (kind) {
    case "settings":
      return [...base, view({ view: "settings" })];
    case "weapons":
      return [...base, view({ view: "weapons" })];
    case "structures":
    case "structures-preview":
      return [...base, view({ view: "structures" })];
    case "your turn":
    case "yourturn":
      return [
        ...base,
        view({
          view: "yourturn",
          weaponId: "flamingo",
          weaponName: "Flamingo Fling",
          weaponDesc: "Bounces, pops on 4th hit",
          canKamikaze: true,
          timer: 18,
          scoreA: 1,
          scoreB: 1,
        }),
      ];
    case "trigger":
      return [
        ...base,
        view({
          view: "trigger",
          weaponId: "skyrocket",
          weaponName: "Skyrocket Loop",
          weaponDesc: "Loops, tap to straighten",
          timer: 9,
          scoreA: 1,
          scoreB: 1,
        }),
      ];
    case "waiting":
      return [
        ...base,
        view({
          view: "waiting",
          timer: 14,
          scoreA: 1,
          scoreB: 0,
          weaponDesc: "Loops, tap to straighten",
        }),
      ];
    case "mateturn":
      return [...base, view({ view: "mateturn", timer: 14, scoreA: 1, scoreB: 0 })];
    case "spectator":
      return [...base, view({ view: "spectator", team: -1, timer: 12, scoreA: 0, scoreB: 1 })];
    case "enemyturn":
      return [...base, view({ view: "enemyturn", team: 1, timer: 12, scoreA: 0, scoreB: 1 })];
    case "roundEnd":
    case "roundended":
      return [
        ...base,
        { ...lobby, phase: "roundEnd", scoreA: 2, scoreB: 1 },
        view({
          view: "roundended",
          scoreA: 2,
          scoreB: 1,
          winnerText: "White wins!",
          timer: 0,
        }),
      ];
    case "gameEnd":
    case "gameended":
      return [
        ...base,
        { ...lobby, phase: "matchEnd", scoreA: 3, scoreB: 1 },
        view({
          view: "gameended",
          scoreA: 3,
          scoreB: 1,
          winnerText: "White wins!",
          timer: 0,
        }),
      ];
    default:
      return [...base, view({ view: "lobby" })];
  }
}

export function fixtureScreenMessages(kind: string): ServerMsg[] {
  const lobby = fixtureLobby();
  switch (kind) {
    case "lobby":
      return [lobby];
    case "structures-preview":
      return [
        { ...lobby, previewSlot: "central" },
        baseSnapshot({
          weaponId: "boulder",
          weaponName: "Mulch Boulder",
          banner: {
            title: "PREVIEW",
            sub: "",
            kind: "info",
          },
        }),
      ];
    case "roundEnd": {
      const snap = fixtureSnapshot("roundEnd");
      return [{ ...lobby, phase: "roundEnd", scoreA: 2, scoreB: 1 }, snap];
    }
    case "trigger":
      return [{ ...lobby, phase: "playing", canStart: false }, fixtureSnapshot("trigger")];
    case "countdown":
      return [{ ...lobby, phase: "playing", canStart: false }, fixtureSnapshot("countdown")];
    case "hazard":
      return [{ ...lobby, phase: "playing", canStart: false }, fixtureSnapshot("hazard")];
    case "banner":
      return [{ ...lobby, phase: "playing", canStart: false }, fixtureSnapshot("banner")];
    case "round2":
      return [
        { ...lobby, phase: "playing", canStart: false, scoreA: 1, scoreB: 0 },
        fixtureSnapshot("round2"),
      ];
    case "gameEnd":
      return [{ ...lobby, phase: "matchEnd", scoreA: 3, scoreB: 1 }, fixtureSnapshot("gameEnd")];
    case "ingame":
    default:
      return [{ ...lobby, phase: "playing", canStart: false }, fixtureSnapshot("ingame")];
  }
}

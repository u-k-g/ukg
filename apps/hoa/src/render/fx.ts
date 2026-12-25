// Snapshot fx events expanded into smooth 60fps Canvas2D particles.

import { BLOOD_COLORS, bloodRemapColor } from "../blood-core";
import { drawHalftoneOrb, drawGlow } from "./blood";
import { clamp, rgba, type ViewTransform } from "./common";

type Ctx = CanvasRenderingContext2D;

interface Particle {
  shape: "circle" | "square" | "streak" | "confetti" | "star" | "drop";
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  bloodColor?: string;
  rot: number;
  vrot: number;
  gravity: number;
  drag: number;
  grow: number;
}

interface BloodCore {
  x: number;
  y: number;
  radius: number;
  life: number;
  maxLife: number;
  variant: number;
}

interface BloodPuddle {
  x: number;
  y: number;
  rx: number;
  ry: number;
  life: number;
  maxLife: number;
  seed: number;
}

interface Ring {
  x: number;
  y: number;
  r0: number;
  r1: number;
  life: number;
  maxLife: number;
  color: string;
  bloodColor?: string;
  width: number;
}

const DUST_COLORS: readonly string[] = [
  "#e6c982",
  "#86c463",
  "#d7a06b",
  "#cf9a68",
  "#cf7560",
  "#a7b0ba",
  "#c9dbe3",
  "#7c8592",
  "#5c6672",
];

function rand(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

const BLOOD_DUST_COLORS: readonly string[] = [
  "#9c252e",
  "#5e1022",
  "#b32735",
  "#8f1c2b",
  "#5a1624",
  "#3a3236",
  "#8a7a86",
  "#2a1a20",
  "#1d181b",
];

const MAX_PARTICLES = 240;
const MAX_RINGS = 48;
const MAX_CORES = 24;

function trimArray<T>(arr: T[], max: number): void {
  if (arr.length > max) arr.splice(0, arr.length - max);
}

export class FxSystem {
  particles: Particle[] = [];
  rings: Ring[] = [];
  cores: BloodCore[] = [];
  puddles: BloodPuddle[] = [];
  blood = false;
  private seq = 1;

  clear(): void {
    this.particles = [];
    this.rings = [];
    this.cores = [];
    this.puddles = [];
  }

  // Cartoon crimson ink droplets that arc and leave a flat puddle decal.
  spawnBloodSplat(wx: number, wy: number, radius = 2.2): void {
    const seedBase = this.seq++ * 23.17;
    const count = 5 + Math.round(rand(seedBase) * 3);
    for (let i = 0; i < count; i++) {
      const a = rand(seedBase + i) * Math.PI * 2;
      const sp = Math.max(2.5, radius) * (0.55 + rand(seedBase + i + 40) * 1.15);
      this.particles.push({
        shape: "drop",
        x: wx,
        y: wy,
        vx: Math.cos(a) * sp,
        vy: Math.abs(Math.sin(a)) * sp + 3.2,
        life: 0.55 + rand(seedBase + i + 80) * 0.35,
        maxLife: 0.9,
        size: Math.max(0.16, radius * (0.1 + rand(seedBase + i + 12) * 0.1)),
        color: i % 3 === 0 ? "#ff4057" : i % 3 === 1 ? "#c0182f" : "#8f1c2b",
        rot: a,
        vrot: 0,
        gravity: 17,
        drag: 1.1,
        grow: 0,
      });
    }
    this.addPuddle(wx, wy, Math.max(0.75, radius * 0.5), seedBase);
    trimArray(this.particles, MAX_PARTICLES);
  }

  addPuddle(wx: number, _wy: number, size: number, seed: number): void {
    if (this.puddles.length >= 36) this.puddles.shift();
    // Puddles always settle on the yard ground plane, not mid-air.
    this.puddles.push({
      x: wx + (rand(seed + 3) - 0.5) * size * 0.6,
      y: -41.55,
      rx: size * (0.7 + rand(seed + 9) * 0.55),
      ry: size * (0.2 + rand(seed + 15) * 0.12),
      life: 5,
      maxLife: 5,
      seed,
    });
  }

  spawn(kind: number, wx: number, wy: number, radius: number, extra0 = 0): void {
    const seedBase = this.seq++ * 17.31;
    if (this.blood) {
      this.spawnBlood(kind, wx, wy, radius, extra0, seedBase);
      trimArray(this.particles, MAX_PARTICLES);
      trimArray(this.rings, MAX_RINGS);
      trimArray(this.cores, MAX_CORES);
      return;
    }
    switch (kind) {
      case 1: {
        // Explosion: fire core, shock ring, smoke, debris.
        this.rings.push({
          x: wx,
          y: wy,
          r0: radius * 0.2,
          r1: radius * 1.25,
          life: 0.42,
          maxLife: 0.42,
          color: "#fff3a8",
          bloodColor: BLOOD_COLORS.redBright,
          width: Math.max(2, radius * 0.18),
        });
        this.rings.push({
          x: wx,
          y: wy,
          r0: radius * 0.1,
          r1: radius * 1.6,
          life: 0.55,
          maxLife: 0.55,
          color: "rgba(255,170,60,0.55)",
          bloodColor: BLOOD_COLORS.red,
          width: Math.max(2, radius * 0.11),
        });
        for (let i = 0; i < 14; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          const sp = radius * (0.6 + rand(seedBase + i + 50) * 1.3);
          this.particles.push({
            shape: "circle",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp,
            life: 0.5 + rand(seedBase + i + 90) * 0.25,
            maxLife: 0.75,
            size: radius * (0.13 + rand(seedBase + i + 20) * 0.16),
            color: i % 3 === 0 ? "#ffe066" : i % 3 === 1 ? "#ff9a2e" : "#f24d2a",
            bloodColor: i % 3 === 0 ? "#ff4057" : i % 3 === 1 ? "#dc1f3a" : "#ff4258",
            rot: 0,
            vrot: 0,
            gravity: -2,
            drag: 3.4,
            grow: radius * 0.38,
          });
        }
        for (let i = 0; i < 10; i++) {
          const a = rand(seedBase + i + 30) * Math.PI * 2;
          const sp = radius * (0.25 + rand(seedBase + i + 70) * 0.6);
          this.particles.push({
            shape: "circle",
            x: wx + Math.cos(a) * radius * 0.2,
            y: wy + Math.sin(a) * radius * 0.2,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 1.5,
            life: 0.9 + rand(seedBase + i + 110) * 0.5,
            maxLife: 1.4,
            size: radius * (0.18 + rand(seedBase + i + 40) * 0.16),
            color: i % 2 === 0 ? "rgba(140,130,124,0.55)" : "rgba(190,180,170,0.5)",
            bloodColor: i % 2 === 0 ? "rgba(26,16,20,0.6)" : "rgba(5,5,5,0.5)",
            rot: 0,
            vrot: 0,
            gravity: 1.2,
            drag: 1.6,
            grow: radius * 0.28,
          });
        }
        for (let i = 0; i < 9; i++) {
          const a = rand(seedBase + i + 60) * Math.PI * 2;
          const sp = radius * (1.1 + rand(seedBase + i + 80) * 1.6);
          this.particles.push({
            shape: "square",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 2,
            life: 0.7 + rand(seedBase + i + 100) * 0.5,
            maxLife: 1.2,
            size: Math.max(0.18, radius * (0.055 + rand(seedBase + i) * 0.065)),
            color: i % 2 === 0 ? "#4a3b32" : "#7a675a",
            bloodColor: i % 2 === 0 ? "#1a1014" : "#050505",
            rot: rand(seedBase + i) * 6,
            vrot: (rand(seedBase + i + 5) - 0.5) * 12,
            gravity: 16,
            drag: 0.8,
            grow: 0,
          });
        }
        break;
      }
      case 2: {
        // Small pop / bounce blast.
        const r = Math.max(1.2, radius);
        this.rings.push({
          x: wx,
          y: wy,
          r0: r * 0.15,
          r1: r * 1.4,
          life: 0.28,
          maxLife: 0.28,
          color: "#ffffff",
          bloodColor: BLOOD_COLORS.redBright,
          width: Math.max(2, r * 0.2),
        });
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + rand(seedBase + i);
          this.particles.push({
            shape: "circle",
            x: wx,
            y: wy,
            vx: Math.cos(a) * r * 1.6,
            vy: Math.sin(a) * r * 1.6,
            life: 0.35,
            maxLife: 0.35,
            size: r * 0.32,
            color: i % 2 === 0 ? "#fff3a8" : "#ffffff",
            bloodColor: i % 2 === 0 ? "#ff4258" : BLOOD_COLORS.redBright,
            rot: 0,
            vrot: 0,
            gravity: 0,
            drag: 3,
            grow: r * 0.5,
          });
        }
        break;
      }
      case 3: {
        // Dust puff colored by material.
        const dustIdx = Math.max(0, Math.min(DUST_COLORS.length - 1, Math.round(extra0)));
        const col = DUST_COLORS[dustIdx] ?? "#d9c38a";
        const bloodCol = BLOOD_DUST_COLORS[dustIdx] ?? "#8a7a86";
        const r = Math.max(1.2, radius);
        for (let i = 0; i < 6; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          const sp = r * (0.4 + rand(seedBase + i + 20) * 0.9);
          this.particles.push({
            shape: "circle",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 1.2,
            life: 0.55 + rand(seedBase + i) * 0.35,
            maxLife: 0.9,
            size: r * (0.2 + rand(seedBase + i + 10) * 0.18),
            color: rgba(col, 0.85),
            bloodColor: rgba(bloodCol, 0.82),
            rot: 0,
            vrot: 0,
            gravity: 0.6,
            drag: 2.2,
            grow: r * 0.42,
          });
        }
        break;
      }
      case 4: {
        // Crate reward confetti burst.
        const colors = [
          "#ffcc01",
          "#ff8a2e",
          "#4be359",
          "#31b8c4",
          "#b24be3",
          "#e84bb4",
          "#ffffff",
        ];
        this.rings.push({
          x: wx,
          y: wy,
          r0: 0.6,
          r1: 5.2,
          life: 0.45,
          maxLife: 0.45,
          color: "#ffcc01",
          bloodColor: BLOOD_COLORS.red,
          width: 3,
        });
        for (let i = 0; i < 18; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          const sp = 6 + rand(seedBase + i + 30) * 12;
          this.particles.push({
            shape: i % 3 === 0 ? "star" : "confetti",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 5,
            life: 0.9 + rand(seedBase + i + 60) * 0.6,
            maxLife: 1.5,
            size: 0.32 + rand(seedBase + i) * 0.34,
            color: colors[i % colors.length]!,
            bloodColor: [
              BLOOD_COLORS.redBright,
              BLOOD_COLORS.red,
              BLOOD_COLORS.offwhite,
              BLOOD_COLORS.deep,
              "#8a7a86",
              "#ff4258",
              BLOOD_COLORS.black,
            ][i % 7]!,
            rot: rand(seedBase + i) * 6,
            vrot: (rand(seedBase + i + 9) - 0.5) * 14,
            gravity: 14,
            drag: 0.9,
            grow: 0,
          });
        }
        break;
      }
      case 5: {
        // Muzzle / launch puff.
        const r = Math.max(1.0, radius);
        for (let i = 0; i < 5; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          this.particles.push({
            shape: "circle",
            x: wx,
            y: wy,
            vx: Math.cos(a) * r * 1.3,
            vy: Math.sin(a) * r * 1.3,
            life: 0.32,
            maxLife: 0.32,
            size: r * 0.22,
            color: i % 2 ? "rgba(255,255,255,0.9)" : "rgba(255,236,170,0.85)",
            bloodColor: i % 2 ? "rgba(227,225,221,0.9)" : BLOOD_COLORS.redBright,
            rot: 0,
            vrot: 0,
            gravity: 0,
            drag: 3,
            grow: r * 0.5,
          });
        }
        break;
      }
      case 6: {
        // Citation pierce spark.
        for (let i = 0; i < 9; i++) {
          const a = (i / 9) * Math.PI * 2 + rand(seedBase + i) * 0.4;
          const sp = 11 + rand(seedBase + i + 20) * 9;
          this.particles.push({
            shape: "streak",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp,
            life: 0.24 + rand(seedBase + i) * 0.1,
            maxLife: 0.34,
            size: 0.1,
            color: i % 2 === 0 ? "#fff7c2" : "#ffd23f",
            bloodColor: i % 2 === 0 ? BLOOD_COLORS.offwhite : BLOOD_COLORS.redBright,
            rot: a,
            vrot: 0,
            gravity: 0,
            drag: 2,
            grow: 0,
          });
        }
        this.rings.push({
          x: wx,
          y: wy,
          r0: 0.2,
          r1: 1.8,
          life: 0.2,
          maxLife: 0.2,
          color: "#fff7c2",
          bloodColor: BLOOD_COLORS.redBright,
          width: 2,
        });
        break;
      }
      case 7: {
        // Trampoline bounce flash.
        for (let i = 0; i < 2; i++) {
          this.rings.push({
            x: wx,
            y: wy,
            r0: 0.4 + i * 0.5,
            r1: 3.4 + i * 0.8,
            life: 0.36 + i * 0.1,
            maxLife: 0.46,
            color: i === 0 ? "#9ff5ff" : "#4be359",
            bloodColor: i === 0 ? BLOOD_COLORS.redBright : BLOOD_COLORS.red,
            width: 3 - i,
          });
        }
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + 0.6;
          this.particles.push({
            shape: "star",
            x: wx + Math.cos(a) * 1.1,
            y: wy + Math.sin(a) * 1.1,
            vx: Math.cos(a) * 3,
            vy: Math.sin(a) * 3,
            life: 0.4,
            maxLife: 0.4,
            size: 0.38,
            color: "#e8fbff",
            bloodColor: i % 2 === 0 ? BLOOD_COLORS.redBright : BLOOD_COLORS.offwhite,
            rot: i,
            vrot: 6,
            gravity: 0,
            drag: 2,
            grow: 0,
          });
        }
        break;
      }
      default: {
        // Fence splinters.
        const r = Math.max(1.4, radius);
        for (let i = 0; i < 11; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          const sp = r * (0.8 + rand(seedBase + i + 40));
          this.particles.push({
            shape: "square",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 3,
            life: 0.6 + rand(seedBase + i + 10) * 0.4,
            maxLife: 1,
            size: 0.18 + rand(seedBase + i) * 0.22,
            color: i % 3 === 0 ? "#f7f5ec" : i % 3 === 1 ? "#dcd8c8" : "#c9c4b0",
            bloodColor: i % 2 === 0 ? BLOOD_COLORS.offwhite : i % 3 === 1 ? "#5e0b17" : "#1a1014",
            rot: rand(seedBase + i) * 6,
            vrot: (rand(seedBase + i + 8) - 0.5) * 18,
            gravity: 15,
            drag: 1.1,
            grow: 0,
          });
        }
        break;
      }
    }
    trimArray(this.particles, MAX_PARTICLES);
    trimArray(this.rings, MAX_RINGS);
  }

  private spawnBlood(
    kind: number,
    wx: number,
    wy: number,
    radius: number,
    extra0: number,
    seedBase: number,
  ): void {
    const R = BLOOD_COLORS.red;
    const RB = BLOOD_COLORS.redBright;
    const OW = BLOOD_COLORS.offwhite;
    switch (kind) {
      case 1: {
        // Halftone crimson sphere core + crimson rings + black smoke/debris.
        this.cores.push({
          x: wx,
          y: wy,
          radius: Math.max(1.7, radius * 0.82),
          life: 0.62,
          maxLife: 0.62,
          variant: this.seq % 2,
        });
        this.rings.push({
          x: wx,
          y: wy,
          r0: radius * 0.24,
          r1: radius * 1.24,
          life: 0.42,
          maxLife: 0.42,
          color: RB,
          width: Math.max(2, radius * 0.17),
        });
        this.rings.push({
          x: wx,
          y: wy,
          r0: radius * 0.14,
          r1: radius * 1.68,
          life: 0.6,
          maxLife: 0.6,
          color: R,
          width: Math.max(2, radius * 0.1),
        });
        this.rings.push({
          x: wx,
          y: wy,
          r0: radius * 0.3,
          r1: radius * 2.1,
          life: 0.95,
          maxLife: 0.95,
          color: "rgba(122,22,38,0.85)",
          bloodColor: BLOOD_COLORS.deep,
          width: Math.max(1.6, radius * 0.07),
        });
        for (let i = 0; i < 13; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          const sp = radius * (0.62 + rand(seedBase + i + 50) * 1.3);
          this.particles.push({
            shape: "drop",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp,
            life: 0.5 + rand(seedBase + i + 90) * 0.3,
            maxLife: 0.8,
            size: radius * (0.11 + rand(seedBase + i + 20) * 0.13),
            color: i % 3 === 0 ? RB : i % 3 === 1 ? R : "#c0182f",
            bloodColor: i % 3 === 0 ? RB : i % 3 === 1 ? R : "#5e0b17",
            rot: a,
            vrot: 0,
            gravity: 8.5,
            drag: 2.9,
            grow: radius * 0.1,
          });
        }
        for (let i = 0; i < 8; i++) {
          const a = rand(seedBase + i + 30) * Math.PI * 2;
          const sp = radius * (0.5 + rand(seedBase + i + 70) * 0.75);
          this.particles.push({
            shape: "circle",
            x: wx + Math.cos(a) * radius * 0.5,
            y: wy + Math.sin(a) * radius * 0.5,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 1.6,
            life: 0.7 + rand(seedBase + i + 110) * 0.4,
            maxLife: 1.1,
            size: radius * (0.12 + rand(seedBase + i + 40) * 0.14),
            color: i % 2 === 0 ? "rgba(30,23,26,0.56)" : "rgba(54,40,44,0.46)",
            bloodColor: i % 2 === 0 ? "rgba(26,16,20,0.6)" : "rgba(5,5,5,0.5)",
            rot: 0,
            vrot: 0,
            gravity: 1.1,
            drag: 1.5,
            grow: radius * 0.24,
          });
        }
        for (let i = 0; i < 9; i++) {
          const a = rand(seedBase + i + 60) * Math.PI * 2;
          const sp = radius * (1.1 + rand(seedBase + i + 80) * 1.6);
          this.particles.push({
            shape: "square",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 2,
            life: 0.7 + rand(seedBase + i + 100) * 0.5,
            maxLife: 1.2,
            size: Math.max(0.18, radius * (0.05 + rand(seedBase + i) * 0.065)),
            color: i % 2 === 0 ? "#171113" : "#32201f",
            bloodColor: i % 2 === 0 ? "#1a1014" : "#050505",
            rot: rand(seedBase + i) * 6,
            vrot: (rand(seedBase + i + 5) - 0.5) * 12,
            gravity: 16,
            drag: 0.8,
            grow: 0,
          });
        }
        for (let i = 0; i < 5; i++) {
          const a = rand(seedBase + i + 21) * Math.PI * 2;
          const sp = radius * (1.5 + rand(seedBase + i + 61) * 1.8);
          this.particles.push({
            shape: "streak",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp,
            life: 0.2 + rand(seedBase + i + 91) * 0.12,
            maxLife: 0.32,
            size: Math.max(0.06, radius * 0.035),
            color: i % 2 === 0 ? OW : "#ff9aa5",
            bloodColor: i % 2 === 0 ? "#ff4258" : "#ff4057",
            rot: a,
            vrot: 0,
            gravity: 0,
            drag: 2,
            grow: 0,
          });
        }
        this.addPuddle(wx, wy, Math.max(0.8, radius * 0.48), seedBase + 7);
        break;
      }
      case 2: {
        const r = Math.max(1.2, radius);
        this.rings.push({
          x: wx,
          y: wy,
          r0: r * 0.15,
          r1: r * 1.45,
          life: 0.28,
          maxLife: 0.28,
          color: RB,
          width: Math.max(2, r * 0.18),
        });
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + rand(seedBase + i);
          this.particles.push({
            shape: "drop",
            x: wx,
            y: wy,
            vx: Math.cos(a) * r * 1.6,
            vy: Math.sin(a) * r * 1.6,
            life: 0.35,
            maxLife: 0.35,
            size: r * 0.28,
            color: i % 2 === 0 ? RB : OW,
            rot: a,
            vrot: 0,
            gravity: 4,
            drag: 3,
            grow: r * 0.12,
          });
        }
        break;
      }
      case 3: {
        const col =
          BLOOD_DUST_COLORS[
            Math.max(0, Math.min(BLOOD_DUST_COLORS.length - 1, Math.round(extra0)))
          ] ?? "#8a7a86";
        const r = Math.max(1.2, radius);
        for (let i = 0; i < 6; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          const sp = r * (0.4 + rand(seedBase + i + 20) * 0.9);
          this.particles.push({
            shape: "circle",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 1.2,
            life: 0.55 + rand(seedBase + i) * 0.35,
            maxLife: 0.9,
            size: r * (0.2 + rand(seedBase + i + 10) * 0.18),
            color: rgba(col, 0.82),
            rot: 0,
            vrot: 0,
            gravity: 0.6,
            drag: 2.2,
            grow: r * 0.42,
          });
        }
        break;
      }
      case 4: {
        const colors = [RB, R, OW, "#5e0b17", "#8a7a86", "#ff4258", "#0e0e0e"];
        this.rings.push({
          x: wx,
          y: wy,
          r0: 0.6,
          r1: 5.2,
          life: 0.45,
          maxLife: 0.45,
          color: R,
          width: 3,
        });
        for (let i = 0; i < 18; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          const sp = 6 + rand(seedBase + i + 30) * 12;
          this.particles.push({
            shape: i % 3 === 0 ? "star" : "confetti",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 5,
            life: 0.9 + rand(seedBase + i + 60) * 0.6,
            maxLife: 1.5,
            size: 0.32 + rand(seedBase + i) * 0.34,
            color: colors[i % colors.length]!,
            rot: rand(seedBase + i) * 6,
            vrot: (rand(seedBase + i + 9) - 0.5) * 14,
            gravity: 14,
            drag: 0.9,
            grow: 0,
          });
        }
        break;
      }
      case 5: {
        const r = Math.max(1.0, radius);
        for (let i = 0; i < 5; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          this.particles.push({
            shape: i % 2 === 0 ? "circle" : "drop",
            x: wx,
            y: wy,
            vx: Math.cos(a) * r * 1.3,
            vy: Math.sin(a) * r * 1.3,
            life: 0.32,
            maxLife: 0.32,
            size: r * 0.22,
            color: i % 2 ? "rgba(227,225,221,0.9)" : RB,
            rot: a,
            vrot: 0,
            gravity: 0,
            drag: 3,
            grow: r * 0.4,
          });
        }
        break;
      }
      case 6: {
        for (let i = 0; i < 9; i++) {
          const a = (i / 9) * Math.PI * 2 + rand(seedBase + i) * 0.4;
          const sp = 11 + rand(seedBase + i + 20) * 9;
          this.particles.push({
            shape: "streak",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp,
            life: 0.24 + rand(seedBase + i) * 0.1,
            maxLife: 0.34,
            size: 0.1,
            color: i % 2 === 0 ? OW : RB,
            rot: a,
            vrot: 0,
            gravity: 0,
            drag: 2,
            grow: 0,
          });
        }
        this.rings.push({
          x: wx,
          y: wy,
          r0: 0.2,
          r1: 1.8,
          life: 0.2,
          maxLife: 0.2,
          color: RB,
          width: 2,
        });
        break;
      }
      case 7: {
        for (let i = 0; i < 2; i++) {
          this.rings.push({
            x: wx,
            y: wy,
            r0: 0.4 + i * 0.5,
            r1: 3.4 + i * 0.8,
            life: 0.36 + i * 0.1,
            maxLife: 0.46,
            color: i === 0 ? RB : R,
            width: 3 - i,
          });
        }
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + 0.6;
          this.particles.push({
            shape: "star",
            x: wx + Math.cos(a) * 1.1,
            y: wy + Math.sin(a) * 1.1,
            vx: Math.cos(a) * 3,
            vy: Math.sin(a) * 3,
            life: 0.4,
            maxLife: 0.4,
            size: 0.38,
            color: i % 2 === 0 ? RB : OW,
            rot: i,
            vrot: 6,
            gravity: 0,
            drag: 2,
            grow: 0,
          });
        }
        break;
      }
      default: {
        const r = Math.max(1.4, radius);
        for (let i = 0; i < 11; i++) {
          const a = rand(seedBase + i) * Math.PI * 2;
          const sp = r * (0.8 + rand(seedBase + i + 40));
          this.particles.push({
            shape: "square",
            x: wx,
            y: wy,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp + 3,
            life: 0.6 + rand(seedBase + i + 10) * 0.4,
            maxLife: 1,
            size: 0.18 + rand(seedBase + i) * 0.22,
            color: i % 3 === 0 ? OW : i % 3 === 1 ? "#8f1c2b" : "#121012",
            rot: rand(seedBase + i) * 6,
            vrot: (rand(seedBase + i + 8) - 0.5) * 18,
            gravity: 15,
            drag: 1.1,
            grow: 0,
          });
        }
        break;
      }
    }
    trimArray(this.particles, MAX_PARTICLES);
    trimArray(this.rings, MAX_RINGS);
  }

  update(dt: number): void {
    const particles = this.particles;
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i]!;
      p.life -= dt;
      if (p.life <= 0) {
        const last = particles.length - 1;
        if (i !== last) particles[i] = particles[last]!;
        particles.pop();
        continue;
      }
      const drag = Math.max(0, 1 - p.drag * dt);
      p.vx *= drag;
      p.vy *= drag;
      p.vy -= p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vrot * dt;
      p.size += p.grow * dt;
    }
    const rings = this.rings;
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i]!;
      r.life -= dt;
      if (r.life <= 0) {
        const last = rings.length - 1;
        if (i !== last) rings[i] = rings[last]!;
        rings.pop();
      }
    }
    const cores = this.cores;
    for (let i = cores.length - 1; i >= 0; i--) {
      const c = cores[i]!;
      c.life -= dt;
      if (c.life <= 0) {
        const last = cores.length - 1;
        if (i !== last) cores[i] = cores[last]!;
        cores.pop();
      }
    }
    const puddles = this.puddles;
    for (let i = puddles.length - 1; i >= 0; i--) {
      const p = puddles[i]!;
      p.life -= dt;
      if (p.life <= 0) {
        const last = puddles.length - 1;
        if (i !== last) puddles[i] = puddles[last]!;
        puddles.pop();
      }
    }
  }

  draw(ctx: Ctx, t: ViewTransform): void {
    // Flat crimson puddle decals under everything else.
    if (this.puddles.length > 0) {
      ctx.save();
      for (const p of this.puddles) {
        const alpha = clamp(p.life / 0.9, 0, 1) * 0.72;
        if (alpha <= 0.01) continue;
        const px = t.sx(p.x);
        const py = t.sy(p.y);
        const rx = Math.max(1.5, p.rx * t.scale);
        const ry = Math.max(1, p.ry * t.scale);
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = "#8f1c2b";
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(px - rx * 0.16, py - ry * 0.08, rx * 0.52, ry * 0.56, 0, 0, Math.PI * 2);
        ctx.fillStyle = "#5e0b17";
        ctx.fill();
        // Small satellite droplets batched in one path.
        ctx.fillStyle = "#a01d2f";
        ctx.beginPath();
        for (let i = 0; i < 3; i++) {
          const a = rand(p.seed + i * 7);
          const ox = (a * 2 - 1) * rx * 1.15;
          const oy = (rand(p.seed + i * 11) * 2 - 1) * ry * 0.9;
          const sr = Math.max(1, ry * (0.24 + a * 0.2));
          ctx.moveTo(px + ox + sr, py + oy);
          ctx.arc(px + ox, py + oy, sr, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      ctx.restore();
    }
    if (this.rings.length > 0) {
      for (const r of this.rings) {
        const k = 1 - Math.max(0, r.life) / r.maxLife;
        const rad = r.r0 + (r.r1 - r.r0) * (1 - (1 - k) * (1 - k));
        ctx.beginPath();
        ctx.arc(t.sx(r.x), t.sy(r.y), Math.max(1, rad * t.scale), 0, Math.PI * 2);
        ctx.globalAlpha = Math.max(0, 1 - k) * 0.9;
        ctx.strokeStyle = this.blood ? (r.bloodColor ?? bloodRemapColor(r.color)) : r.color;
        ctx.lineWidth = Math.max(1, r.width * t.scale * (1 - k * 0.5));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    if (this.particles.length > 0) {
      for (const p of this.particles) {
        const alpha = Math.max(0, Math.min(1, p.life / (p.maxLife * 0.55)));
        const pColor = this.blood ? (p.bloodColor ?? bloodRemapColor(p.color)) : p.color;
        const px = t.sx(p.x);
        const py = t.sy(p.y);
        const size = Math.max(0.6, p.size * t.scale);
        if (p.shape === "circle") {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = pColor;
          ctx.beginPath();
          ctx.arc(px, py, size, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(px, py);
        if (p.shape === "square") {
          ctx.rotate(p.rot);
          ctx.fillStyle = pColor;
          ctx.fillRect(-size, -size * 0.7, size * 2, size * 1.4);
        } else if (p.shape === "confetti") {
          ctx.rotate(p.rot);
          ctx.fillStyle = pColor;
          const sq = Math.abs(Math.cos(p.rot * 1.7));
          ctx.fillRect(-size, -size * sq, size * 2, size * 2 * Math.max(0.25, sq));
        } else if (p.shape === "drop") {
          // Teardrop ink droplet oriented along its trajectory.
          ctx.rotate(p.rot + Math.PI / 2);
          ctx.fillStyle = pColor;
          ctx.beginPath();
          ctx.moveTo(0, -size * 1.7);
          ctx.bezierCurveTo(size * 0.7, -size * 0.4, size * 0.95, size * 0.2, 0, size);
          ctx.bezierCurveTo(-size * 0.95, size * 0.2, -size * 0.7, -size * 0.4, 0, -size * 1.7);
          ctx.closePath();
          ctx.fill();
        } else if (p.shape === "streak") {
          ctx.rotate(-p.rot);
          ctx.strokeStyle = pColor;
          ctx.lineWidth = Math.max(1.5, size * 4);
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(size * 9, 0);
          ctx.stroke();
        } else {
          ctx.rotate(p.rot);
          ctx.fillStyle = pColor;
          ctx.beginPath();
          for (let i = 0; i < 10; i++) {
            const rr = i % 2 === 0 ? size : size * 0.45;
            const a = (Math.PI * i) / 5 - Math.PI / 2;
            const x = Math.cos(a) * rr;
            const y = Math.sin(a) * rr;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }
    // Halftone crimson sphere explosion cores on top so the dithered orb stays
    // crisp while smoke and debris fly around it.
    for (const c of this.cores) {
      const k = 1 - Math.max(0, c.life) / c.maxLife;
      const grow = 1 - Math.pow(1 - k, 2);
      const diameter = c.radius * 2 * t.scale * (0.72 + grow * 0.5);
      if (diameter < 2) continue;
      const px = t.sx(c.x);
      const py = t.sy(c.y);
      const alpha = clamp(1 - k * k, 0, 1);
      drawGlow(ctx, px, py, diameter * 2.1, BLOOD_COLORS.redBright, alpha * 0.85);
      drawHalftoneOrb(ctx, px, py, diameter, c.variant, alpha);
    }
  }

  get activeCount(): number {
    return this.particles.length + this.rings.length;
  }
}

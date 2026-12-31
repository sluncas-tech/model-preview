import * as THREE from 'three';
import { Builder, shade, type P2 } from './builder';
import { pot, foliage, GREENS } from './facade';
import type { Rng } from './rng';

export interface RoofSpec { width: number; depth: number; eave: number; pitch: number; tone: number; overWest: number; overEast: number; }

const TILES = [0xa9705a, 0x9c6550, 0xb58168, 0x8f5f4e, 0xad7f69, 0xb99078] as const;
/** Profil jedné tašky (prejz): žlábek a krycí oblouk. */
const PROFILE: readonly P2[] = [[0, 0], [0.07, 0], [0.1, 0.05], [0.155, 0.075], [0.21, 0.05], [0.24, 0]];

/** Sedlová střecha s hřebenem podél ulice. Tašky jsou skutečná geometrie. */
export function gableRoof(b: Builder, r: RoofSpec, rng: Rng): void {
  const ov = 0.55;
  const half = r.depth / 2;
  const x: P2 = [-r.overWest, r.width + r.overEast];
  const yAt = (z: number) => r.eave + (z > -half ? -z : z + r.depth) * r.pitch;
  const T = 0.09;

  b.prismZY('wood', [
    [ov, yAt(ov)], [ov, yAt(ov) + T], [-half, yAt(-half) + T], [-r.depth - ov, yAt(-r.depth - ov) + T],
    [-r.depth - ov, yAt(-r.depth - ov)], [-half, yAt(-half)],
  ], x[0], x[1], 0x6b4a34);

  // Krokve viditelné pod okapem
  const n = Math.round(r.width / 0.62);
  for (let i = 0; i <= n; i++) {
    const cx = 0.07 + ((r.width - 0.14) * i) / n;
    b.prismZY('wood', [[0, yAt(0)], [ov - 0.06, yAt(ov - 0.06)], [ov - 0.06, yAt(ov - 0.06) - 0.09], [0, yAt(0) - 0.13]], cx - 0.04, cx + 0.04, 0x5a3d2b);
  }

  const cols = Math.max(1, Math.round((x[1] - x[0]) / 0.24));
  const cw = (x[1] - x[0]) / cols;
  const cos = 1 / Math.hypot(1, r.pitch);
  for (const side of [1, -1] as const) {
    const zE = side > 0 ? ov + 0.05 : -r.depth - ov - 0.05;
    const run = Math.abs(zE + half);
    const rows = Math.round(run / (0.38 * cos));
    for (let j = 0; j < rows; j++) {
      const zA = zE - (side * run * j) / rows;
      const zB = zE - (side * run * (j + 1.12)) / rows;
      const zTop = side > 0 ? Math.max(zB, -half) : Math.min(zB, -half);
      const yA = yAt(zA) + T + 0.045;
      const yB = yAt(zTop) + T + 0.006;
      for (let i = 0; i < cols; i++) {
        const x0 = x[0] + i * cw;
        const t = shade(rng.pick(TILES), r.tone * rng.range(0.82, 1.12));
        for (let k = 0; k + 1 < PROFILE.length; k++) {
          const [u0, h0] = PROFILE[k]!;
          const [u1, h1] = PROFILE[k + 1]!;
          const a = new THREE.Vector3(x0 + (u0 / 0.24) * cw, yA + h0, zA);
          const c = new THREE.Vector3(x0 + (u1 / 0.24) * cw, yA + h1, zA);
          const d = new THREE.Vector3(c.x, yB + h1, zTop);
          const e = new THREE.Vector3(a.x, yB + h0, zTop);
          if (side > 0) b.quad('tile', a, c, d, e, t);
          else b.quad('tile', c, a, e, d, t);
        }
      }
    }
  }
  // Hřebenáče
  const rn = Math.round((x[1] - x[0]) / 0.42);
  for (let i = 0; i < rn; i++) {
    const a = x[0] + ((x[1] - x[0]) * i) / rn;
    const c = x[0] + ((x[1] - x[0]) * (i + 1)) / rn;
    b.rod('tile', [a, yAt(-half) + T + 0.03, -half], [c, yAt(-half) + T + 0.03, -half], 0.15, 0.125, shade(rng.pick(TILES), r.tone * rng.range(0.85, 1.1)), 10);
  }
  // Okapový žlab
  const gz = ov + 0.1;
  b.rod('iron', [x[0], yAt(ov) + 0.02, gz], [x[1], yAt(ov) + 0.02, gz], 0.07, 0.07, 0x6f7f70, 8);

  const chimneys = rng.int(1, 2);
  for (let i = 0; i < chimneys; i++) {
    const cx = rng.range(0.9, r.width - 0.9);
    const cz = -half + rng.pick([-1, 1]) * rng.range(0.7, half * 0.5);
    chimney(b, cx, cz, yAt(cz), yAt(-half) + rng.range(0.5, 0.9));
  }
}

function chimney(b: Builder, x: number, z: number, from: number, to: number): void {
  b.box('trim', [x - 0.3, x + 0.3], [from - 0.4, to], [z - 0.24, z + 0.24], 0xb9a286);
  b.box('trim', [x - 0.37, x + 0.37], [to, to + 0.08], [z - 0.31, z + 0.31], 0xa08a70);
  for (const s of [-1, 1]) b.box('trim', [x + s * 0.24 - 0.06, x + s * 0.24 + 0.06], [to + 0.08, to + 0.3], [z - 0.24, z + 0.24], 0xa08a70);
  b.prismZY('tile', [[z + 0.36, to + 0.28], [z, to + 0.46], [z - 0.36, to + 0.28], [z - 0.36, to + 0.34], [z, to + 0.53], [z + 0.36, to + 0.34]], x - 0.38, x + 0.38, 0xa85f42);
}

/** Plochá pobytová terasa s atikou, pergolou a prádlem. */
export function terraceRoof(b: Builder, r: RoofSpec, wallTint: number, trim: number, rng: Rng): void {
  const W = r.width;
  const D = r.depth;
  const y = r.eave;
  const t = 0.24;
  const h = 0.95;
  b.box('slab', [0, W], [y - 0.05, y + 0.04], [-D, 0], 0xb07a5c);
  const seg: [P2, P2][] = [[[0, W], [-t, 0]], [[0, W], [-D, -D + t]], [[0, t], [-D + t, -t]], [[W - t, W], [-D + t, -t]]];
  for (const [x, z] of seg) {
    b.box('plaster', x, [y, y + h], z, wallTint);
    b.box('trim', [x[0] - (x[0] === 0 ? 0 : 0.05), x[1] + (x[1] === W ? 0 : 0.05)], [y + h, y + h + 0.09], [z[0] - 0.05, z[1] + 0.05], trim);
  }
  // Výstup na střechu
  const hx: P2 = rng.chance(0.5) ? [t, 2.3] : [W - 2.3, W - t];
  const hz: P2 = [-D + t, -D + 2.6];
  b.box('plaster', hx, [y, y + 2.35], hz, wallTint);
  b.prismZY('tile', [[hz[1] + 0.25, y + 2.3], [hz[1] + 0.25, y + 2.4], [hz[0], y + 2.85], [hz[0], y + 2.35]], hx[0] - 0.1, hx[1] + 0.1, 0xab6547);
  const dc = (hx[0] + hx[1]) / 2;
  b.box('wood', [dc - 0.42, dc + 0.42], [y + 0.04, y + 2], [hz[1], hz[1] + 0.04], 0x5b6b52);
  // Pergola s révou
  const px: P2 = hx[0] < W / 2 ? [W - 3.7, W - 0.6] : [0.6, 3.7];
  const pz: P2 = [-4.2, -1.1];
  for (const ax of px) for (const az of pz) b.box('timber', [ax - 0.06, ax + 0.06], [y, y + 2.3], [az - 0.06, az + 0.06], 0x6b4d36);
  for (const az of pz) b.box('timber', [px[0] - 0.25, px[1] + 0.25], [y + 2.3, y + 2.42], [az - 0.05, az + 0.05], 0x6b4d36);
  for (let i = 0; i <= 7; i++) {
    const ax = px[0] + ((px[1] - px[0]) * i) / 7;
    b.box('timber', [ax - 0.035, ax + 0.035], [y + 2.42, y + 2.5], [pz[0] - 0.3, pz[1] + 0.3], 0x7a5a40);
  }
  foliage(b, [(px[0] + px[1]) / 2, y + 2.55, (pz[0] + pz[1]) / 2], [1.75, 0.16, 1.6], 420, 0.13, GREENS, rng);
  for (let i = 0; i < 4; i++) pot(b, rng.range(0.7, W - 0.7), y + 0.04, -t - 0.35, rng.range(0.9, 1.2), rng);
  laundry(b, [hx[0] < W / 2 ? hx[1] + 0.2 : hx[0] - 0.2, y + 1.9, hz[1] - 0.6], [(px[0] + px[1]) / 2, y + 1.9, hz[1] - 0.6], rng);
}

export function laundry(b: Builder, a: [number, number, number], c: [number, number, number], rng: Rng): void {
  const A = new THREE.Vector3(...a);
  const C = new THREE.Vector3(...c);
  const sag = 0.1 * A.distanceTo(C) * 0.4;
  const at = (t: number) => A.clone().lerp(C, t).add(new THREE.Vector3(0, -4 * sag * t * (1 - t), 0));
  let prev = at(0);
  for (let i = 1; i <= 10; i++) {
    const q = at(i / 10);
    b.rod('iron', prev.toArray(), q.toArray(), 0.008, 0.008, 0x8a8170, 4);
    prev = q;
  }
  const len = A.distanceTo(C);
  let t = 0.1;
  while (t < 0.86) {
    const w = rng.range(0.4, 0.85) / len;
    const p = at(t);
    const q = at(t + w);
    const h = rng.range(0.5, 1.0);
    const sway = rng.range(-0.05, 0.08);
    b.quad('cloth', new THREE.Vector3(p.x, p.y - h, p.z + sway), new THREE.Vector3(q.x, q.y - h, q.z + sway), q, p,
      rng.pick([0xe9e3d3, 0xe9e3d3, 0xd8d3c4, 0xb9c4c8, 0xc99a86]));
    t += w + 0.1 / len;
  }
}

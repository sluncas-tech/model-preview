import * as THREE from 'three';
import { Builder, shade, type P2 } from './builder';
import { pot, foliage, GREENS } from './facade';
import type { Rng } from './rng';

/** taper: posun levého a pravého zadního rohu oproti obdélníku (lichoběžníkový půdorys). */
export interface RoofSpec { taper?: { left: number; right: number }; width: number; depth: number; eave: number; pitch: number; tone: number; overWest: number; overEast: number; }

const TILES = [0xa9705a, 0x9c6550, 0xb58168, 0x8f5f4e, 0xad7f69, 0xb99078] as const;
/** Profil jedné tašky (prejz): žlábek a krycí oblouk. */
const PROFILE: readonly P2[] = [[0, 0], [0.07, 0], [0.1, 0.05], [0.155, 0.075], [0.21, 0.05], [0.24, 0]];

/** Střední výška krytiny nad bedněním; hladká střecha pomocné geometrie. */
const CREST = 0.075;

/** Sedlová střecha s hřebenem podél ulice. Tašky jsou skutečná geometrie. */
export function gableRoof(b: Builder, r: RoofSpec, rng: Rng, chimneyCount?: number): void {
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
        if (b.proxy) continue;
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
  if (b.proxy) for (const side of [1, -1] as const) {
    const zE = side > 0 ? ov + 0.05 : -r.depth - ov - 0.05, p = (u: number, z: number) => new THREE.Vector3(u, yAt(z) + T + CREST, z);
    if (side > 0) b.quad('tile', p(x[0], zE), p(x[1], zE), p(x[1], -half), p(x[0], -half), 0xffffff);
    else b.quad('tile', p(x[1], zE), p(x[0], zE), p(x[0], -half), p(x[1], -half), 0xffffff);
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

  const chimneys = chimneyCount ?? rng.int(1, 2);
  for (let i = 0; i < chimneys; i++) {
    const cx = rng.range(0.9, r.width - 0.9);
    const cz = -half + rng.pick([-1, 1]) * rng.range(0.7, half * 0.5);
    chimney(b, cx, cz, yAt(cz), yAt(-half) + rng.range(0.5, 0.9));
  }
}

type P3 = readonly [number, number, number];

/** Střecha s valbou na jednom nebo obou koncích; druhý konec zůstává štítový. */
export function hipRoof(b: Builder, r: RoofSpec, hip: { west: boolean; east: boolean }, rng: Rng): void {
  const T = 0.09;
  const ov = 0.55;
  const { width: W, depth: D, eave, pitch: p } = r;
  const half = D / 2;
  const top = eave + half * p;
  const low = eave - ov * p;
  // Valba smí být strmější než hlavní sklon, přesah se zkrátí, aby okapy lícovaly.
  const tl = r.taper?.left ?? 0, tr = r.taper?.right ?? 0;
  const X0 = (z: number) => (tl ? (tl * -z) / D : 0), X1 = (z: number) => (tr ? W + (tr * -z) / D : W);
  const wm = r.taper ? X1(-half) - X0(-half) : W;
  const run = Math.min(half, wm * (hip.west && hip.east ? 0.42 : 0.7));
  const oh = (ov * run) / half;
  const xw = (z: number) => X0(z) + (hip.west ? -oh : -r.overWest);
  const xe = (z: number) => X1(z) + (hip.east ? oh : r.overEast);
  const rw = hip.west ? X0(-half) + run : xw(-half);
  const re = hip.east ? X1(-half) - run : xe(-half);
  const A: P3 = [xw(ov), low, ov], B: P3 = [xe(ov), low, ov], C: P3 = [xe(-D - ov), low, -D - ov], E: P3 = [xw(-D - ov), low, -D - ov];
  const F: P3 = [rw, top, -half], G: P3 = [re, top, -half];
  const slopes: [P3, P3, P3, P3][] = [[A, B, G, F], [C, E, F, G]];
  if (hip.east) slopes.push([B, C, G, G]);
  if (hip.west) slopes.push([E, A, F, F]);
  const v = (q: P3, dy = 0) => new THREE.Vector3(q[0], q[1] + dy, q[2]);
  for (const [a, c, d, e] of slopes) {
    b.quad('wood', v(a, T), v(c, T), v(d, T), v(e, T), 0x6b4a34);
    b.quad('wood', v(e), v(d), v(c), v(a), 0x6b4a34);
    b.quad('wood', v(a), v(c), v(c, T), v(a, T), 0x6b4a34);
    tileSlope(b, v(a, T), v(c, T), v(d, T), v(e, T), r.tone, rng);
  }
  for (const [on, a, c, d] of [[!hip.west, E, F, A], [!hip.east, B, G, C]] as const) {
    if (!on) continue;
    b.quad('wood', v(a), v(c), v(c, T), v(a, T), 0x6b4a34);
    b.quad('wood', v(c), v(d), v(d, T), v(c, T), 0x6b4a34);
  }
  const caps = (a: P3, c: P3) => {
    const L = v(a).distanceTo(v(c));
    const n = Math.max(1, Math.round(L / 0.42));
    for (let i = 0; i < n; i++) {
      const s = v(a, T + 0.03).lerp(v(c, T + 0.03), i / n);
      const t = v(a, T + 0.03).lerp(v(c, T + 0.03), (i + 1) / n);
      b.rod('tile', s.toArray(), t.toArray(), 0.15, 0.125, shade(rng.pick(TILES), r.tone * rng.range(0.85, 1.1)), 10);
    }
  };
  if (re - rw > 0.05) caps(F, G);
  if (hip.east) { caps(B, G); caps(C, G); }
  if (hip.west) { caps(A, F); caps(E, F); }
  const gutter = (a: P3, c: P3, dx: number, dz: number) =>
    b.rod('iron', [a[0] + dx, a[1] + 0.02, a[2] + dz], [c[0] + dx, c[1] + 0.02, c[2] + dz], 0.07, 0.07, 0x6f7f70, 8);
  gutter(A, B, 0, 0.1);
  if (hip.east) gutter(B, C, 0.1, 0);
  if (hip.west) gutter(E, A, -0.1, 0);
  const rafters = (len: number, at: (u: number) => [number, number], rot: number, over: number, slope: number) => {
    const n = Math.round(len / 0.62);
    for (let i = 0; i <= n; i++) {
      const [x, z] = at(0.07 + ((len - 0.14) * i) / n);
      b.at(x, 0, z, rot, () => b.prismZY('wood', [[0, eave], [over - 0.06, eave - (over - 0.06) * slope], [over - 0.06, eave - (over - 0.06) * slope - 0.09], [0, eave - 0.13]], -0.04, 0.04, 0x5a3d2b));
    }
  };
  rafters(W, (u) => [u, 0], 0, ov, p);
  if (r.taper) {
    const le = Math.hypot(D, tr), lw = Math.hypot(D, tl);
    if (hip.east) rafters(le, (u) => [W + (tr * u) / le, (-D * u) / le], Math.atan2(D, tr), oh, (half * p) / run);
    if (hip.west) rafters(lw, (u) => [tl - (tl * u) / lw, -D + (D * u) / lw], Math.atan2(-D, -tl), oh, (half * p) / run);
  } else {
    if (hip.east) rafters(D, (u) => [W, -u], Math.PI / 2, oh, (half * p) / run);
    if (hip.west) rafters(D, (u) => [0, -D + u], -Math.PI / 2, oh, (half * p) / run);
  }
  const cx = (Math.max(rw, X0(-half) + 0.8) + Math.min(re, X1(-half) - 0.8)) / 2 + rng.range(-0.6, 0.6);
  chimney(b, cx, -half + rng.pick([-1, 1]) * 0.8, top - 1.1 * p, top + rng.range(0.5, 0.9));
}

/** Tašky na lichoběžníku nebo trojúhelníku; a→c je okap zleva doprava při pohledu zvenku. */
function tileSlope(b: Builder, a: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, e: THREE.Vector3, tone: number, rng: Rng): void {
  const dir = c.clone().sub(a);
  const len = dir.length();
  dir.divideScalar(len);
  const uAt = (q: THREE.Vector3) => q.clone().sub(a).dot(dir);
  const [ul, ur] = [uAt(e), uAt(d)];
  const up = e.clone().sub(a).addScaledVector(dir, -ul);
  const rows = Math.max(1, Math.round(up.length() / 0.38));
  const cols = Math.max(1, Math.round(len / 0.24));
  const cw = len / cols;
  const P = (u: number, t: number, h: number) => a.clone().addScaledVector(dir, u).addScaledVector(up, t).setY(a.y + up.y * t + h);
  for (let j = 0; j < rows; j++) {
    const t0 = j / rows;
    const t1 = Math.min(1, (j + 1.12) / rows);
    const [l0, l1] = [ul * t0, ul * t1];
    const [r0, r1] = [len + (ur - len) * t0, len + (ur - len) * t1];
    // Střecha rozšiřující se k hřebeni potřebuje sloupce i mimo délku okapu.
    for (let i = Math.min(0, Math.floor(Math.min(ul, l1) / cw + 1e-6)); i < Math.max(cols, Math.ceil(Math.max(ur, r1) / cw - 1e-6)); i++) {
      if ((i + 1) * cw <= Math.min(l0, l1) || i * cw >= Math.max(r0, r1)) continue;
      const tint = shade(rng.pick(TILES), tone * rng.range(0.82, 1.12));
      if (b.proxy) continue;
      for (let k = 0; k + 1 < PROFILE.length; k++) {
        const ua = (i + PROFILE[k]![0] / 0.24) * cw;
        const uc = (i + PROFILE[k + 1]![0] / 0.24) * cw;
        if (uc <= Math.min(l0, l1) || ua >= Math.max(r0, r1)) continue;
        const ha = PROFILE[k]![1];
        const hc = PROFILE[k + 1]![1];
        const cl = (u: number, lo: number, hi: number) => Math.min(Math.max(u, lo), hi);
        b.quad('tile', P(cl(ua, l0, r0), t0, 0.045 + ha), P(cl(uc, l0, r0), t0, 0.045 + hc), P(cl(uc, l1, r1), t1, 0.006 + hc), P(cl(ua, l1, r1), t1, 0.006 + ha), tint);
      }
    }
  }
  if (b.proxy) b.quad('tile', a.clone().setY(a.y + CREST), c.clone().setY(c.y + CREST), d.clone().setY(d.y + CREST), e.clone().setY(e.y + CREST), 0xffffff);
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

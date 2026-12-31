import Constrainautor from '@kninnug/constrainautor';
import Delaunator from 'delaunator';
import * as THREE from 'three';
import type { Builder } from './builder';
import type { Rect } from './ground';
import type { Surface } from './materials';
import { boolean, inside, type Ring, type V2 } from './network';

/** Plocha s vlastní výškou; g je společná výška terénu v bodě. Později přidaná překrývá dřívější. */
export interface Patch {
  name: string; rings: Ring[]; kind: Surface; tint: number;
  h: (x: number, z: number, g: number) => number;
  side: Surface; sideTint: number; walk: boolean;
  smooth?: (x: number, z: number, g: number) => number;
  box?: Rect;
}

/**
 * Povrch libovolných tvarů na jedné triangulaci. Hranice všech ploch jsou její
 * povinné hrany; kde se výšky sousedů liší, doplní se svislá stěna. Je to obdoba
 * mřížky z iterace 02 pro křivé a šikmé hranice, mezera opět nemůže vzniknout.
 */
export class PlanGround {
  readonly patches: Patch[] = [];
  private frame: Ring;
  constructor(readonly bounds: Rect, private g: (x: number, z: number) => number) {
    const { x0, x1, z0, z1 } = bounds;
    this.frame = [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];
  }
  add(p: Patch): void {
    const rings = boolean('intersection', p.rings, [this.frame]);
    if (!rings.length) return;
    const xs = rings.flat().map((q) => q.x), zs = rings.flat().map((q) => q.z);
    this.patches.push({ ...p, rings, box: { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) } });
  }
  at(x: number, z: number): Patch {
    for (let i = this.patches.length - 1; i >= 0; i--) {
      const p = this.patches[i]!, b = p.box!;
      if (x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1 && inside(p.rings, x, z)) return p;
    }
    return this.patches[0]!;
  }
  height(x: number, z: number): number {
    return this.at(x, z).h(x, z, this.g(x, z));
  }
  level(x: number, z: number): number {
    const e = 0.02;
    const cx = Math.min(Math.max(x, this.bounds.x0 + e), this.bounds.x1 - e), cz = Math.min(Math.max(z, this.bounds.z0 + e), this.bounds.z1 - e);
    const p = this.at(cx, cz);
    return (p.smooth ?? p.h)(cx, cz, this.g(cx, cz));
  }

  /** holes: půdorysy domů zmenšené pod zdi; uvnitř se povrch nekreslí. */
  build(b: Builder, holes: readonly Ring[], base: number, step = 1.15): { vertices: number; triangles: number } {
    const pts: V2[] = [];
    const key = new Map<string, number>();
    const id = (x: number, z: number): number => {
      const kx = Math.round(x * 500), kz = Math.round(z * 500);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const f = key.get(`${kx + i},${kz + j}`);
        if (f !== undefined && Math.hypot(pts[f]!.x - x, pts[f]!.z - z) < 0.003) return f;
      }
      key.set(`${kx},${kz}`, pts.length);
      pts.push({ x, z });
      return pts.length - 1;
    };
    let edges = new Map<string, [number, number]>();
    const link = (m: Map<string, [number, number]>, a: number, c: number) => { if (a !== c) m.set(a < c ? `${a},${c}` : `${c},${a}`, a < c ? [a, c] : [c, a]); };
    const ring = (r: Ring, max: number) => {
      for (let i = 0; i < r.length; i++) {
        const a = r[i]!, c = r[(i + 1) % r.length]!;
        const n = Math.max(1, Math.ceil(Math.hypot(c.x - a.x, c.z - a.z) / max));
        let prev = id(a.x, a.z);
        for (let k = 1; k <= n; k++) { const q = id(a.x + ((c.x - a.x) * k) / n, a.z + ((c.z - a.z) * k) / n); link(edges, prev, q); prev = q; }
      }
    };
    ring(this.frame, step);
    for (const p of this.patches.slice(1)) for (const r of p.rings) ring(r, step);
    for (const h of holes) ring(h, step);
    for (let round = 0; round < 6; round++) {
      const next = this.split(pts, [...edges.values()], id, link);
      const done = next.size === edges.size && [...next.keys()].every((k) => edges.has(k));
      edges = next;
      if (done) break;
    }
    // Vnitřní body jen dál od hran, aby nevznikaly jehlové trojúhelníky
    const near = new Set<string>();
    const cell = 0.5;
    for (const p of pts) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) near.add(`${Math.floor(p.x / cell) + i},${Math.floor(p.z / cell) + j}`);
    const { x0, x1, z0, z1 } = this.bounds;
    for (let x = x0 + step / 2; x < x1; x += step) for (let z = z0 + step / 2; z < z1; z += step)
      if (!near.has(`${Math.floor(x / cell)},${Math.floor(z / cell)}`)) pts.push({ x, z });

    const del = new Delaunator(Float64Array.from(pts.flatMap((p) => [p.x, p.z])));
    new Constrainautor(del).constrainAll([...edges.values()]);
    const G = pts.map((p) => this.g(p.x, p.z));
    const T = del.triangles, H = del.halfedges;
    const owner: (Patch | null)[] = [];
    for (let t = 0; t < T.length; t += 3) {
      const [a, c, d] = [pts[T[t]!]!, pts[T[t + 1]!]!, pts[T[t + 2]!]!];
      const x = (a.x + c.x + d.x) / 3, z = (a.z + c.z + d.z) / 3;
      owner.push(holes.some((h) => inside([h], x, z)) ? null : this.at(x, z));
    }
    const V = (i: number, y: number) => new THREE.Vector3(pts[i]!.x, y, pts[i]!.z);
    const y = (p: Patch, i: number) => p.h(pts[i]!.x, pts[i]!.z, G[i]!);
    // Svislá stěna nad hranou a–c s lícem k bodu (tx, tz)
    const riser = (p: Patch, a: number, c: number, la: number, lc: number, ha: number, hc: number, away: V2) => {
      if (ha - la < 1e-4 && hc - lc < 1e-4) return;
      const A = pts[a]!, C = pts[c]!;
      // normála čtyřúhelníku (a dole, c dole, …) míří vpravo od směru a→c při pohledu shora
      const nx = -(C.z - A.z), nz = C.x - A.x;
      const flip = nx * (away.x - A.x) + nz * (away.z - A.z) < 0;
      const [i, j, li, lj, hi, hj] = flip ? [c, a, lc, la, hc, ha] : [a, c, la, lc, ha, hc];
      b.quad(p.side, V(i, li), V(j, lj), V(j, Math.max(lj, hj)), V(i, Math.max(li, hi)), p.sideTint);
    };
    let n = 0;
    for (let t = 0; t < T.length; t += 3) {
      const p = owner[t / 3]!;
      if (!p) continue;
      const [i, j, k] = [T[t]!, T[t + 1]!, T[t + 2]!];
      const A = V(i, y(p, i)), B = V(j, y(p, j)), C = V(k, y(p, k));
      const up = (B.z - A.z) * (C.x - A.x) - (B.x - A.x) * (C.z - A.z) > 0;
      b.tri(p.kind, A, up ? B : C, up ? C : B, p.tint);
      n++;
      for (let e = t; e < t + 3; e++) {
        const o = H[e]!;
        const a = T[e]!, c = T[e % 3 === 2 ? e - 2 : e + 1]!;
        const third = pts[T[t + ((e - t + 2) % 3)]!]!;
        const out = { x: pts[a]!.x + pts[c]!.x - third.x, z: pts[a]!.z + pts[c]!.z - third.z };
        if (o < 0) { riser({ ...p, side: 'earth', sideTint: 0x9a7a58 }, a, c, base, base, y(p, a), y(p, c), out); continue; }
        const q = owner[Math.floor(o / 3)];
        if (!q || q === p) continue;
        const pa = y(p, a), pc = y(p, c), qa = y(q, a), qc = y(q, c);
        if (pa > qa + 1e-4 || pc > qc + 1e-4) riser(p, a, c, qa, qc, pa, pc, out);
      }
    }
    return { vertices: pts.length, triangles: n };
  }

  /** Rozdělí hrany v průsečících a v bodech, které na nich leží. */
  private split(pts: V2[], edges: [number, number][], id: (x: number, z: number) => number, link: (m: Map<string, [number, number]>, a: number, c: number) => void): Map<string, [number, number]> {
    const cell = 2;
    const grid = new Map<string, number[]>();
    const cuts: Map<number, number>[] = edges.map(() => new Map());
    const cells = (a: V2, c: V2, f: (k: string) => void) => {
      for (let i = Math.floor((Math.min(a.x, c.x) - 0.01) / cell); i <= Math.floor((Math.max(a.x, c.x) + 0.01) / cell); i++)
        for (let j = Math.floor((Math.min(a.z, c.z) - 0.01) / cell); j <= Math.floor((Math.max(a.z, c.z) + 0.01) / cell); j++) f(`${i},${j}`);
    };
    edges.forEach(([a, c], e) => cells(pts[a]!, pts[c]!, (k) => { const l = grid.get(k); if (l) l.push(e); else grid.set(k, [e]); }));
    const seen = new Set<number>();
    for (const list of grid.values())
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const e = list[i]!, f = list[j]!;
        const pair = e < f ? e * edges.length + f : f * edges.length + e;
        if (seen.has(pair)) continue;
        seen.add(pair);
        const [a, c] = edges[e]!, [u, v] = edges[f]!;
        const A = pts[a]!, C = pts[c]!, U = pts[u]!, W = pts[v]!;
        const on = (P: V2, q: number, X: V2, Y: V2, m: Map<number, number>) => {
          const dx = Y.x - X.x, dz = Y.z - X.z, l2 = dx * dx + dz * dz;
          const t = ((P.x - X.x) * dx + (P.z - X.z) * dz) / l2;
          if (t <= 0 || t >= 1 || Math.abs((P.x - X.x) * dz - (P.z - X.z) * dx) / Math.sqrt(l2) > 0.0025) return false;
          m.set(q, t);
          return true;
        };
        let touch = a === u || a === v || c === u || c === v;
        if (u !== a && u !== c) touch = on(U, u, A, C, cuts[e]!) || touch;
        if (v !== a && v !== c) touch = on(W, v, A, C, cuts[e]!) || touch;
        if (a !== u && a !== v) touch = on(A, a, U, W, cuts[f]!) || touch;
        if (c !== u && c !== v) touch = on(C, c, U, W, cuts[f]!) || touch;
        if (touch) continue;
        const d = (C.x - A.x) * (W.z - U.z) - (C.z - A.z) * (W.x - U.x);
        if (Math.abs(d) < 1e-12) continue;
        const t = ((U.x - A.x) * (W.z - U.z) - (U.z - A.z) * (W.x - U.x)) / d;
        const s = ((U.x - A.x) * (C.z - A.z) - (U.z - A.z) * (C.x - A.x)) / d;
        if (t <= 0 || t >= 1 || s <= 0 || s >= 1) continue;
        const q = id(A.x + (C.x - A.x) * t, A.z + (C.z - A.z) * t);
        cuts[e]!.set(q, t);
        cuts[f]!.set(q, s);
      }
    const out = new Map<string, [number, number]>();
    edges.forEach(([a, c], e) => {
      let prev = a;
      for (const [q] of [...cuts[e]!].sort((x, y) => x[1] - y[1])) { link(out, prev, q); prev = q; }
      link(out, prev, c);
    });
    return out;
  }
}

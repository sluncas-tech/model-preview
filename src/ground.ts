import * as THREE from 'three';
import type { Builder } from './builder';
import type { Surface } from './materials';

/** Obdélníkový kus povrchu s vlastní výškou. Později zapsaný překrývá dřívější. */
export interface Region {
  x: readonly [number, number];
  z: readonly [number, number];
  kind: Surface;
  tint: number;
  h: (x: number, z: number) => number;
  /** Líc svislé hrany, když je tento kus výš než soused. */
  side: Surface;
  sideTint: number;
  /** Vyhlazená výška pro osazování staveb (stupňovité ulice). */
  smooth?: (x: number, z: number) => number;
  /** Dá se po něm chodit? Používá kontrola vstupů. */
  walk: boolean;
  name: string;
}

export interface Rect { x0: number; x1: number; z0: number; z1: number; }

/**
 * Celý povrch na jedné mřížce, jejíž čáry procházejí všemi hranicemi.
 * Kde se sousední buňky liší výškou, doplní se svislá stěna. Mezera proto
 * nemůže vzniknout, ať je skok obrubník, schod nebo opěrná zeď.
 */
export class Ground {
  private regions: Region[] = [];
  constructor(readonly bounds: Rect) {}

  add(r: Region): void {
    if (r.x[1] - r.x[0] > 1e-6 && r.z[1] - r.z[0] > 1e-6) this.regions.push(r);
  }
  at(x: number, z: number): Region {
    for (let i = this.regions.length - 1; i >= 0; i--) {
      const r = this.regions[i]!;
      if (x >= r.x[0] && x <= r.x[1] && z >= r.z[0] && z <= r.z[1]) return r;
    }
    throw new Error(`Bod ${x.toFixed(2)}, ${z.toFixed(2)} je mimo model`);
  }
  height(x: number, z: number): number {
    return this.at(x, z).h(x, z);
  }
  /** Výška pro osazení staveb. */
  level(x: number, z: number): number {
    const { x0, x1, z0, z1 } = this.bounds;
    const cx = Math.min(Math.max(x, x0), x1);
    const cz = Math.min(Math.max(z, z0), z1);
    const r = this.at(cx, cz);
    return (r.smooth ?? r.h)(cx, cz);
  }

  /**
   * Povrch pod okrajem stavby převezme výšku z vnější strany nejbližší zdi.
   * Jinak by hrana mezi dvěma úrovněmi (dvůr a ulice) vyšla v líci průčelí.
   */
  private outside(x: number, z: number, covers: readonly Rect[], m: number): Region | null {
    const c = covers.find((q) => x > q.x0 && x < q.x1 && z > q.z0 && z < q.z1);
    if (!c) return this.at(x, z);
    const e = 0.02;
    const edge = ([[x - c.x0, c.x0 - e, z], [c.x1 - x, c.x1 + e, z], [z - c.z0, x, c.z0 - e], [c.z1 - z, x, c.z1 + e]] as const)
      .reduce((a, q) => (q[0] < a[0] ? q : a));
    if (edge[0] > m) return null;
    const [, ex, ez] = edge;
    if (covers.some((q) => ex > q.x0 && ex < q.x1 && ez > q.z0 && ez < q.z1)) return null;
    const { x0, x1, z0, z1 } = this.bounds;
    return ex < x0 || ex > x1 || ez < z0 || ez > z1 ? null : this.at(ex, ez);
  }

  private lines(axis: 'x' | 'z', from: number, to: number, extra: readonly number[]): number[] {
    const raw = [from, to, ...extra];
    for (const r of this.regions) raw.push(r[axis][0], r[axis][1]);
    const s = raw.filter((v) => v >= from && v <= to).sort((a, b) => a - b);
    const out: number[] = [];
    for (const v of s) {
      const p = out[out.length - 1];
      if (p === undefined) { out.push(v); continue; }
      if (v - p < 1e-5) continue;
      const n = Math.ceil((v - p) / 0.85);
      for (let i = 1; i < n; i++) out.push(p + ((v - p) * i) / n);
      out.push(v);
    }
    return out;
  }

  /** covers: půdorysy staveb; povrch pod ně kousek zabíhá a dál se nekreslí. */
  build(b: Builder, covers: readonly Rect[], base: number): void {
    const { x0, x1, z0, z1 } = this.bounds;
    const M = 0.15;
    const inner = covers.map((c) => ({ x0: c.x0 + M, x1: c.x1 - M, z0: c.z0 + M, z1: c.z1 - M }));
    const xs = this.lines('x', x0, x1, [...inner, ...covers].flatMap((c) => [c.x0, c.x1]));
    const zs = this.lines('z', z0, z1, [...inner, ...covers].flatMap((c) => [c.z0, c.z1]));
    const nx = xs.length - 1;
    const nz = zs.length - 1;
    const cells: (Region | null)[] = [];
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const cx = (xs[i]! + xs[i + 1]!) / 2;
        const cz = (zs[j]! + zs[j + 1]!) / 2;
        cells.push(this.outside(cx, cz, covers, M));
      }
    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    // Svislá stěna mezi (p, výšky a) a (q, výšky b); sign určuje, kam míří líc vyššího a.
    const riser = (px: number, pz: number, qx: number, qz: number, a: Region, a0: number, a1: number, b0: number, b1: number) => {
      const h0 = Math.max(a0, b0);
      const h1 = Math.max(a1, b1);
      if (h0 - b0 < 1e-4 && h1 - b1 < 1e-4) return;
      b.quad(a.side, V(px, b0, pz), V(qx, b1, qz), V(qx, h1, qz), V(px, h0, pz), a.sideTint);
    };
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const r = cells[j * nx + i];
        if (!r) continue;
        const [xa, xb, za, zb] = [xs[i]!, xs[i + 1]!, zs[j]!, zs[j + 1]!];
        const nw = r.h(xa, za), ne = r.h(xb, za), sw = r.h(xa, zb), se = r.h(xb, zb);
        b.quad(r.kind, V(xa, nw, za), V(xa, sw, zb), V(xb, se, zb), V(xb, ne, za), r.tint);
        // Východní hrana
        if (i === nx - 1) b.quad('earth', V(xb, base, zb), V(xb, base, za), V(xb, ne, za), V(xb, se, zb), 0x9a7a58);
        else {
          const e = cells[j * nx + i + 1];
          if (e && e !== r) {
            const e0 = e.h(xb, za), e1 = e.h(xb, zb);
            riser(xb, zb, xb, za, r, se, ne, e1, e0);
            riser(xb, za, xb, zb, e, e0, e1, ne, se);
          }
        }
        if (i === 0) b.quad('earth', V(xa, base, za), V(xa, base, zb), V(xa, sw, zb), V(xa, nw, za), 0x9a7a58);
        // Jižní hrana
        if (j === nz - 1) b.quad('earth', V(xa, base, zb), V(xb, base, zb), V(xb, se, zb), V(xa, sw, zb), 0x9a7a58);
        else {
          const s = cells[(j + 1) * nx + i];
          if (s && s !== r) {
            const s0 = s.h(xa, zb), s1 = s.h(xb, zb);
            riser(xa, zb, xb, zb, r, sw, se, s0, s1);
            riser(xb, zb, xa, zb, s, s1, s0, se, sw);
          }
        }
        if (j === 0) b.quad('earth', V(xb, base, za), V(xa, base, za), V(xa, nw, za), V(xb, ne, za), 0x9a7a58);
      }
  }
}

/** Niveleta zadaná sklony v uzlech; výška je jejich integrál, takže nemá zlomy. */
export class Profile {
  private y: number[] = [0];
  constructor(private k: readonly (readonly [number, number])[], x0: number, y0: number) {
    for (let i = 1; i < k.length; i++)
      this.y.push(this.y[i - 1]! + ((k[i]![0] - k[i - 1]![0]) * (k[i]![1] + k[i - 1]![1])) / 2);
    const d = y0 - this.at(x0);
    this.y = this.y.map((v) => v + d);
  }
  at(x: number): number {
    const k = this.k;
    if (x <= k[0]![0]) return this.y[0]! + (x - k[0]![0]) * k[0]![1];
    for (let i = 1; i < k.length; i++) {
      const [a, sa] = k[i - 1]!;
      const [c, sc] = k[i]!;
      if (x <= c) {
        const t = x - a;
        return this.y[i - 1]! + t * sa + (t * t * (sc - sa)) / (2 * (c - a));
      }
    }
    const l = k.length - 1;
    return this.y[l]! + (x - k[l]![0]) * k[l]![1];
  }
}

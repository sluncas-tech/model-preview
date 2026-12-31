import ClipperLib from 'clipper-lib';

export interface V2 { x: number; z: number; }
export type Ring = V2[];

const SCALE = 1e4;
type CPath = { X: number; Y: number }[];
const toC = (r: Ring): CPath => r.map((p) => ({ X: Math.round(p.x * SCALE), Y: Math.round(p.z * SCALE) }));
const fromC = (r: CPath): Ring => r.map((p) => ({ x: p.X / SCALE, z: p.Y / SCALE }));

/** Množinové operace nad mnohoúhelníky (Clipper, celočíselné souřadnice po 0,1 mm). */
export function boolean(op: 'union' | 'difference' | 'intersection', a: Ring[], b: Ring[] = []): Ring[] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(a.map(toC), ClipperLib.PolyType.ptSubject, true);
  if (b.length) c.AddPaths(b.map(toC), ClipperLib.PolyType.ptClip, true);
  const out: CPath[] = [];
  const t = { union: ClipperLib.ClipType.ctUnion, difference: ClipperLib.ClipType.ctDifference, intersection: ClipperLib.ClipType.ctIntersection }[op];
  const nz = ClipperLib.PolyFillType.pftNonZero;
  c.Execute(t, out, nz, nz);
  return ClipperLib.Clipper.CleanPolygons(out, 20).filter((p: CPath) => p.length > 2).map(fromC);
}
export function offset(a: Ring[], d: number): Ring[] {
  const co = new ClipperLib.ClipperOffset(2, 0.004 * SCALE);
  co.AddPaths(a.map(toC), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const out: CPath[] = [];
  co.Execute(out, d * SCALE);
  return ClipperLib.Clipper.CleanPolygons(out, 20).filter((p: CPath) => p.length > 2).map(fromC);
}
export function area(rings: Ring[]): number {
  let s = 0;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j]!.x * r[i]!.z - r[i]!.x * r[j]!.z;
  return Math.abs(s) / 2;
}
export function inside(rings: readonly Ring[], x: number, z: number): boolean {
  let c = false;
  for (const r of rings)
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i]!, b = r[j]!;
      if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) c = !c;
    }
  return c;
}

export interface Projection { s: number; t: number; d: number; }

/** Hladká osa ulice. t > 0 leží vlevo od směru staničení (při pohledu shora, sever nahoře). */
export class Axis {
  readonly p: V2[] = [];
  readonly s: number[] = [];
  readonly n: V2[] = [];
  readonly length: number;
  private anchors: readonly (readonly [s: number, h: number, flatAfter?: number])[] = [[0, 0]];
  private ease = 7;
  constructor(readonly name: string, control: readonly V2[], readonly hw: number, readonly sw: number) {
    // Centripetální Catmull–Rom, vzorkovaný a převedený na délku oblouku
    const c = [...control];
    const ext = (a: V2, b: V2): V2 => ({ x: 2 * a.x - b.x, z: 2 * a.z - b.z });
    const q = [ext(c[0]!, c[1]!), ...c, ext(c[c.length - 1]!, c[c.length - 2]!)];
    const raw: V2[] = [];
    for (let i = 1; i + 2 < q.length; i++) {
      const [a, b, d, e] = [q[i - 1]!, q[i]!, q[i + 1]!, q[i + 2]!];
      const k = (u: V2, v: V2) => Math.sqrt(Math.hypot(u.x - v.x, u.z - v.z));
      const t1 = k(a, b), t2 = t1 + k(b, d), t3 = t2 + k(d, e);
      const n = Math.ceil(Math.hypot(b.x - d.x, b.z - d.z) / 0.1);
      const mix = (u: V2, v: V2, x0: number, x1: number, t: number): V2 => ({ x: (u.x * (x1 - t) + v.x * (t - x0)) / (x1 - x0), z: (u.z * (x1 - t) + v.z * (t - x0)) / (x1 - x0) });
      for (let j = 0; j < n; j++) {
        const t = t1 + ((t2 - t1) * j) / n;
        const A = mix(a, b, 0, t1, t), B = mix(b, d, t1, t2, t), C = mix(d, e, t2, t3, t);
        raw.push(mix(mix(A, B, 0, t2, t), mix(B, C, t1, t3, t), t1, t2, t));
      }
    }
    raw.push(c[c.length - 1]!);
    const cum = [0];
    for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1]! + Math.hypot(raw[i]!.x - raw[i - 1]!.x, raw[i]!.z - raw[i - 1]!.z));
    this.length = cum[cum.length - 1]!;
    const m = Math.round(this.length / 0.5);
    let k = 0;
    for (let i = 0; i <= m; i++) {
      const s = (this.length * i) / m;
      while (k + 2 < cum.length && cum[k + 1]! < s) k++;
      const f = (s - cum[k]!) / (cum[k + 1]! - cum[k]! || 1);
      this.p.push({ x: raw[k]!.x + (raw[k + 1]!.x - raw[k]!.x) * f, z: raw[k]!.z + (raw[k + 1]!.z - raw[k]!.z) * f });
      this.s.push(s);
    }
    for (let i = 0; i <= m; i++) {
      const a = this.p[Math.max(0, i - 1)]!, b = this.p[Math.min(m, i + 1)]!;
      const l = Math.hypot(b.x - a.x, b.z - a.z);
      this.n.push({ x: (b.z - a.z) / l, z: -(b.x - a.x) / l });
    }
  }
  /** Bod ve staničení s a příčné vzdálenosti t, s jednotkovou normálou. */
  at(s: number, t = 0): V2 & { nx: number; nz: number } {
    const m = this.p.length - 1;
    const f = Math.min(Math.max(s / this.length, 0), 1) * m;
    const i = Math.min(m - 1, Math.floor(f));
    const u = f - i;
    const a = this.p[i]!, b = this.p[i + 1]!, na = this.n[i]!, nb = this.n[i + 1]!;
    let nx = na.x + (nb.x - na.x) * u, nz = na.z + (nb.z - na.z) * u;
    const l = Math.hypot(nx, nz);
    nx /= l; nz /= l;
    return { x: a.x + (b.x - a.x) * u + nx * t, z: a.z + (b.z - a.z) * u + nz * t, nx, nz };
  }
  project(x: number, z: number): Projection {
    let best = Infinity, bi = 0;
    const m = this.p.length - 1;
    const d2 = (i: number) => (this.p[i]!.x - x) ** 2 + (this.p[i]!.z - z) ** 2;
    for (let i = 0; i <= m; i += 6) { const d = d2(i); if (d < best) { best = d; bi = i; } }
    const from = Math.max(0, bi - 6), to = Math.min(m, bi + 6);
    for (let i = from; i <= to; i++) { const d = d2(i); if (d < best) { best = d; bi = i; } }
    let r: Projection = { s: 0, t: 0, d: Infinity };
    for (const i of [bi - 1, bi]) {
      if (i < 0 || i >= m) continue;
      const a = this.p[i]!, b = this.p[i + 1]!;
      const dx = b.x - a.x, dz = b.z - a.z;
      const u = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
      const ex = x - a.x - dx * u, ez = z - a.z - dz * u;
      const d = Math.hypot(ex, ez);
      if (d < r.d) {
        const na = this.n[i]!, nb = this.n[i + 1]!;
        const side = ex * (na.x + (nb.x - na.x) * u) + ez * (na.z + (nb.z - na.z) * u);
        r = { s: this.s[i]! + (this.s[i + 1]! - this.s[i]!) * u, t: side < 0 ? -d : d, d };
      }
    }
    return r;
  }
  ribbon(from = 0, to = this.length, half = this.hw): Ring {
    const n = Math.max(1, Math.ceil((to - from) / 0.8));
    const l: V2[] = [], r: V2[] = [];
    for (let i = 0; i <= n; i++) { const s = from + ((to - from) * i) / n; l.push(this.at(s, half)); r.push(this.at(s, -half)); }
    return [...l, ...r.reverse()].map(({ x, z }) => ({ x, z }));
  }
  setHeights(anchors: readonly (readonly [s: number, h: number, flatAfter?: number])[], ease = 7): void {
    this.anchors = anchors;
    this.ease = ease;
  }
  /** Podélný profil: v uzlech vodorovný, mezi nimi stálý sklon s plynulým náběhem. */
  height(s: number): number {
    const a = this.anchors;
    if (s <= a[0]![0]) return a[0]![1];
    for (let i = 1; i < a.length; i++) {
      const [s0, h0, after] = a[i - 1]!, [s1, h1] = a[i]!;
      if (s > s1) continue;
      const L = s1 - s0, e = Math.min(this.ease, L / 3), flat = Math.min(3, L / 8), flat0 = after ?? flat;
      const ramp = (t: number) => { // integrál lichoběžníkového sklonu
        const u = Math.min(Math.max(t - flat0, 0), L - flat - flat0), M = L - flat - flat0;
        if (u < e) return (u * u) / (2 * e);
        if (u > M - e) return M - e - ((M - u) * (M - u)) / (2 * e);
        return u - e / 2;
      };
      return h0 + ((h1 - h0) * ramp(s - s0)) / ramp(L);
    }
    return a[a.length - 1]![1];
  }
}

/** Nároží: kruhový oblouk obrubníku tečný k oběma ulicím a hrot, kde by se jejich okraje protly. */
export interface Corner { i: number; j: number; si: number; sj: number; c: V2; r: number; apex: V2; }

/**
 * Ulice seřazené podle přednosti: dřívější prochází křižovatkou, pozdější k ní končí.
 * Síť je jediný zdroj hranic pro povrch, parcely i pokládku.
 */
export class Network {
  readonly road: Ring[];
  readonly corners: Corner[] = [];
  constructor(readonly axes: readonly Axis[], joints: readonly { i: number; j: number; at: V2; sides: readonly (readonly [number, number])[] }[], readonly radius: number) {
    const u = boolean('union', axes.map((a) => a.ribbon()));
    this.road = radius > 0 ? offset(offset(u, radius), -radius) : u;
    if (radius <= 0) return;
    for (const q of joints)
      for (const [si, sj] of q.sides) {
        const a = axes[q.i]!, b = axes[q.j]!;
        const c = this.solve(a, si * (a.hw + radius), b, sj * (b.hw + radius), q.at);
        const apex = this.solve(a, si * a.hw, b, sj * b.hw, q.at);
        if (c && apex) this.corners.push({ i: q.i, j: q.j, si, sj, c, r: radius, apex });
      }
  }
  /** Bod se zadanými příčnými vzdálenostmi od dvou os (Newton). */
  solve(a: Axis, ta: number, b: Axis, tb: number, from: V2): V2 | null {
    let { x, z } = from;
    for (let k = 0; k < 40; k++) {
      const pa = a.project(x, z), pb = b.project(x, z);
      const ea = ta - pa.t, eb = tb - pb.t;
      const na = a.at(pa.s), nb = b.at(pb.s);
      const det = na.nx * nb.nz - na.nz * nb.nx;
      if (Math.abs(det) < 0.05) return null;
      const dx = (ea * nb.nz - eb * na.nz) / det, dz = (na.nx * eb - nb.nx * ea) / det;
      const l = Math.min(1, 4 / Math.hypot(dx, dz));
      x += dx * l; z += dz * l;
      if (Math.hypot(dx, dz) < 1e-5) return Math.hypot(x - from.x, z - from.z) < 60 ? { x, z } : null;
    }
    return null;
  }
}

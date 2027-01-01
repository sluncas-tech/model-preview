import { JOINT } from './models.ts';

/**
 * Pohyb po předem daných trasách. Poloha je funkcí času a pořadí objektu, bez
 * stavu, takže 3D reference i obě metody ve 2D ukážou v témže čase totéž.
 */
export interface RouteData { kind: 'chodec' | 'vuz'; name: string; /** Uzavřená smyčka; otevřená trasa začíná i končí na okraji scény. */ loop: boolean; /** Rozteč bodů v metrech. */ step: number; /** x, y, z v centimetrech. */ pts: number[] }
export interface Actor { route: Path; start: number; speed: number; lateral: number; phase: number; scale: number; colours: [number, number, number] }
export const PER_ACTOR = 11; // poloha 3, fáze, směr 3, měřítko, tři barvy
/** Zkušební sady: chodci, vozidla. */
export const LOADS: readonly (readonly [number, number])[] = [[0, 0], [25, 10], [100, 30], [200, 60]];

export class Path {
  readonly length: number;
  private n: number;
  readonly data: RouteData;
  constructor(data: RouteData) { this.data = data; this.n = data.pts.length / 3; this.length = (this.loop ? this.n : this.n - 1) * data.step; }
  get loop(): boolean { return this.data.loop; }
  /** Bod na trase; smyčka se opakuje, otevřená trasa na koncích pokračuje rovně. */
  at(s: number, out: number[]): number[] {
    const { pts, step } = this.data, n = this.n;
    let f = s / step;
    if (this.loop) f = ((f % n) + n) % n;
    const i = this.loop ? Math.floor(f) : Math.min(n - 2, Math.max(0, Math.floor(f))), j = (i + 1) % n, u = f - i;
    for (let k = 0; k < 3; k++) { const a = pts[i * 3 + k]!; out[k] = (a + (pts[j * 3 + k]! - a) * u) / 100; }
    return out;
  }
}

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const COATS = [0x5a4a3c, 0x7a2f2a, 0x2f4a5c, 0x8c7a4e, 0x44543a, 0xb9a27c, 0x6b3d52, 0xd8cdb4, 0x39424f] as const;
const TROUSERS = [0x3a342e, 0x4c4a48, 0x5e5240, 0x2c3340, 0x6e6250] as const;
const HATS = [0x3b2f28, 0x6a5a44, 0xc9b68c, 0x2b2b2e, 0x5a3a2c] as const;
const PAINTS = [0x8c2f2b, 0x2f5f6b, 0xd6c9a2, 0x3f5a3a, 0x6f8fa3, 0xb5843a, 0x3a3f55, 0xa9a18e] as const;
const FENDERS = [0x25211e, 0x3b2f2b, 0x2a3138] as const;

/** Rozdělí objekty po trasách podle délky. Vozy na jedné trase jedou stejně rychle a v rovných rozestupech. */
export function populate(routes: readonly RouteData[], people: number, cars: number, seed = 1): { people: Actor[]; cars: Actor[] } {
  const r = random(seed * 7919 + 17), pick = <T>(l: readonly T[]) => l[Math.floor(r() * l.length)]!;
  const spread = (kind: RouteData['kind'], count: number): { path: Path; n: number }[] => {
    const paths = routes.filter((q) => q.kind === kind).map((q) => new Path(q)), sum = paths.reduce((s, p) => s + p.length, 0);
    const share = paths.map((path) => ({ path, n: Math.floor((count * path.length) / sum), rest: ((count * path.length) / sum) % 1 }));
    let left = count - share.reduce((s, q) => s + q.n, 0);
    for (const q of [...share].sort((a, b) => b.rest - a.rest)) if (left-- > 0) q.n++;
    return share;
  };
  const walkers = spread('chodec', people).flatMap(({ path, n }) => Array.from({ length: n }, (_, k): Actor => ({
    route: path, start: ((k + r() * 0.8) / n) * path.length, speed: 1.1 + r() * 0.45, lateral: (r() - 0.5) * 0.24, phase: r() * Math.PI * 2, scale: 0.92 + r() * 0.1, colours: [pick(COATS), pick(TROUSERS), pick(HATS)] })));
  const drivers = spread('vuz', cars).flatMap(({ path, n }) => { const first = r(); return Array.from({ length: n }, (_, k): Actor => ({
    route: path, start: ((k + first) / n) * path.length, speed: 4.2, lateral: 0, phase: 0, scale: 1, colours: [pick(PAINTS), pick(FENDERS), 0xffffff] })); });
  return { people: walkers, cars: drivers };
}

const A = [0, 0, 0], B = [0, 0, 0], C = [0, 0, 0];
const rgb = (c: number): number => ((c >> 16) & 255) | (c & 0xff00) | ((c & 255) << 16);
/** Zapíše polohu objektu v čase t (s). Vůz stojí na obou nápravách, chodec je svislý. */
export function pose(a: Actor, car: boolean, t: number, f: Float32Array, u: Uint32Array, o: number): void {
  const L = a.route.length, s = (((a.start + a.speed * t) % L) + L) % L, reach = car ? JOINT.axle : 0.3;
  a.route.at(s + reach, A); a.route.at(s - reach, B);
  let dx = A[0]! - B[0]!, dy = car ? A[1]! - B[1]! : 0, dz = A[2]! - B[2]!;
  const l = Math.hypot(dx, dy, dz) || 1;
  dx /= l; dy /= l; dz /= l;
  if (car) for (let k = 0; k < 3; k++) C[k] = (A[k]! + B[k]!) / 2; else a.route.at(s, C);
  f[o] = C[0]! - dz * a.lateral; f[o + 1] = C[1]!; f[o + 2] = C[2]! + dx * a.lateral;
  f[o + 3] = car ? s / JOINT.wheel : a.phase + (s * Math.PI * 2) / (1.53 * a.scale);
  f[o + 4] = dx; f[o + 5] = dy; f[o + 6] = dz; f[o + 7] = a.scale;
  for (let k = 0; k < 3; k++) u[o + 8 + k] = rgb(a.colours[k]!) | 0xff000000;
}

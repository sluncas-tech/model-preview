/**
 * Dva jednoduché testovací modely napsané pro tento projekt, bez cizích podkladů.
 * Místní osy: +x dopředu, +y nahoru, +z vpravo; počátek na zemi uprostřed. Metry.
 * Vrchol: poloha 3, normála 3, díl (kloub) 1, barevná pozice 1.
 */
export const STRIDE = 8;
export interface Model { name: string; data: Float32Array<ArrayBuffer>; vertices: number; triangles: number }
type P3 = [number, number, number];

/** Barevné pozice 0–2 určuje každý objekt zvlášť, ostatní jsou společné. */
export const SLOT = { a: 0, b: 1, c: 2, skin: 3, dark: 4, glass: 5, metal: 6, cream: 7 } as const;
export const PALETTE: readonly number[] = [0, 0, 0, 0xd9a47c, 0x25211e, 0x2c3a3e, 0xa9a599, 0xcfc4a4];
export const PART = { body: 0, thighL: 1, shinL: 2, thighR: 3, shinR: 4, armL: 5, foreL: 6, armR: 7, foreR: 8, wheelF: 9, wheelB: 10 } as const;
/** Výšky kloubů chodce a poloha náprav vozu; stejné hodnoty používá shader. */
export const JOINT = { hip: 0.88, knee: 0.48, shoulder: 1.4, elbow: 1.12, axle: 1.15, wheel: 0.33 } as const;

class Mesh {
  v: number[] = [];
  private part = 0;
  private slot = 0;
  use(part: number, slot: number): this { this.part = part; this.slot = slot; return this; }
  tri(a: P3, b: P3, c: P3): void {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as P3, w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as P3;
    const n: P3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
    if (l < 1e-9) return;
    for (const p of [a, b, c]) this.v.push(...p, n[0] / l, n[1] / l, n[2] / l, this.part, this.slot);
  }
  quad(a: P3, b: P3, c: P3, d: P3): void { this.tri(a, b, c); this.tri(a, c, d); }
  /** Rotační těleso s eliptickým řezem kolem svislice v (x, z); prstence zdola nahoru [y, rx, rz]. */
  lathe(x: number, z: number, rings: readonly P3[], seg: number): void {
    const p = (r: P3, k: number): P3 => { const a = (k / seg) * Math.PI * 2; return [x + Math.cos(a) * r[1], r[0], z + Math.sin(a) * r[2]]; };
    for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < seg; k++) this.quad(p(rings[i]!, k), p(rings[i + 1]!, k), p(rings[i + 1]!, k + 1), p(rings[i]!, k + 1));
    const cap = (r: P3, up: boolean) => { const c: P3 = [x, r[0], z]; for (let k = 0; k < seg; k++) { const a = p(r, k), b = p(r, k + 1); if (up) this.tri(c, b, a); else this.tri(c, a, b); } };
    cap(rings[0]!, false); cap(rings[rings.length - 1]!, true);
  }
  box(x: readonly [number, number], y: readonly [number, number], z: readonly [number, number]): void {
    this.prism([[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]]], z[0], z[1]);
  }
  /** Obrys v rovině XY (proti směru hodin) vytažený od z0 do z1; obrys musí být viditelný ze svého středu. */
  prism(o: readonly (readonly [number, number])[], z0: number, z1: number): void {
    const cx = o.reduce((s, p) => s + p[0], 0) / o.length, cy = o.reduce((s, p) => s + p[1], 0) / o.length;
    for (let i = 0; i < o.length; i++) {
      const a = o[i]!, b = o[(i + 1) % o.length]!;
      this.tri([cx, cy, z1], [...a, z1], [...b, z1]);
      this.tri([cx, cy, z0], [...b, z0], [...a, z0]);
      this.quad([...a, z0], [...b, z0], [...b, z1], [...a, z1]);
    }
  }
  /** Kotouč kola s osou podél z. */
  wheel(x: number, y: number, r: number, z0: number, z1: number, seg: number): void {
    this.prism(Array.from({ length: seg }, (_, k) => { const a = (k / seg) * Math.PI * 2; return [x + Math.cos(a) * r, y + Math.sin(a) * r] as const; }), z0, z1);
  }
  done(name: string): Model { const data = Float32Array.from(this.v); return { name, data, vertices: data.length / STRIDE, triangles: data.length / STRIDE / 3 }; }
}

/** Chodec v klobouku, 1,76 m. Končetiny jsou pevné díly otáčené v kloubech. */
export function pedestrian(): Model {
  const m = new Mesh(), S = SLOT, P = PART;
  m.use(P.body, S.a).lathe(0, 0, [[0.78, 0.13, 0.18], [0.95, 0.125, 0.175], [1.12, 0.115, 0.16], [1.3, 0.13, 0.195], [1.42, 0.11, 0.18], [1.48, 0.055, 0.07]], 10);
  m.use(P.body, S.skin).lathe(0.01, 0, [[1.46, 0.05, 0.05], [1.53, 0.06, 0.055], [1.58, 0.095, 0.078], [1.66, 0.105, 0.085], [1.72, 0.09, 0.075]], 9);
  m.use(P.body, S.c).lathe(0, 0, [[1.665, 0.17, 0.155], [1.685, 0.17, 0.155]], 12);
  m.lathe(0, 0, [[1.685, 0.112, 0.098], [1.76, 0.1, 0.085], [1.79, 0.07, 0.06]], 10);
  for (const [z, thigh, shin, arm, fore] of [[-0.09, P.thighL, P.shinL, P.armL, P.foreL], [0.09, P.thighR, P.shinR, P.armR, P.foreR]] as const) {
    const s = Math.sign(z);
    m.use(thigh, S.b).lathe(0, z, [[0.45, 0.06, 0.06], [0.68, 0.075, 0.075], [0.9, 0.09, 0.085]], 8);
    m.use(shin, S.b).lathe(0, z, [[0.07, 0.05, 0.05], [0.3, 0.056, 0.056], [0.5, 0.06, 0.06]], 8);
    m.use(shin, S.dark).box([-0.07, 0.19], [0, 0.085], [z - 0.045, z + 0.045]);
    m.use(arm, S.a).lathe(0, s * 0.235, [[1.1, 0.04, 0.04], [1.28, 0.048, 0.046], [1.43, 0.05, 0.048]], 7);
    m.use(fore, S.a).lathe(0, s * 0.235, [[0.9, 0.032, 0.032], [1.13, 0.042, 0.042]], 7);
    m.use(fore, S.skin).lathe(0, s * 0.235, [[0.82, 0.02, 0.03], [0.86, 0.034, 0.034], [0.91, 0.028, 0.028]], 6);
  }
  return m.done('chodec');
}

/** Malý dvoudveřový vůz; rozměry odpovídají zaparkovaným autům scény (3,6 × 1,52 m). */
export function car(): Model {
  const m = new Mesh(), S = SLOT, P = PART, r = JOINT.wheel, w = JOINT.axle;
  m.use(P.body, S.a).prism([[-1.62, 0.4], [1.7, 0.4], [1.74, 0.72], [1.66, 0.93], [0.55, 1.03], [-1.05, 1.03], [-1.5, 0.9], [-1.7, 0.62]], -0.54, 0.54);
  m.prism([[-1.27, 0.98], [0.52, 1], [0.34, 1.5], [0.18, 1.59], [-0.95, 1.59], [-1.18, 1.46]], -0.58, 0.58);
  for (const s of [-1, 1]) {
    const z = (a: number, b: number): [number, number] => (s > 0 ? [a, b] : [-b, -a]);
    m.use(P.body, S.glass).prism([[-0.99, 1.1], [-0.38, 1.1], [-0.38, 1.46], [-0.93, 1.46]], ...z(0.575, 0.592));
    m.prism([[-0.28, 1.1], [0.4, 1.1], [0.27, 1.46], [-0.28, 1.46]], ...z(0.575, 0.592));
    for (const x of [-w, w]) {
      const arc = (k: number, rr: number): [number, number] => { const a = (k / 8) * Math.PI; return [x + Math.cos(a) * rr * 1.08, r + Math.sin(a) * rr]; };
      m.use(P.body, S.b);
      for (let k = 0; k < 8; k++) { const [a, b, c, d] = [arc(k, 0.44), arc(k + 1, 0.44), arc(k + 1, 0.37), arc(k, 0.37)]; m.prism([a, b, c, d], ...z(0.5, 0.76)); }
      m.use(x > 0 ? P.wheelF : P.wheelB, S.dark).wheel(x, r, r, ...z(0.56, 0.7), 14);
      m.use(x > 0 ? P.wheelF : P.wheelB, S.cream).wheel(x, r, 0.2, ...z(0.7, 0.715), 6);
    }
    m.use(P.body, S.b).box([-0.75, 0.75], [0.36, 0.42], z(0.5, 0.76));
    m.use(P.body, S.metal).box([1.6, 1.78], [0.74, 0.94], z(0.33, 0.52));
  }
  m.use(P.body, S.glass).quad([0.535, 1.04, 0.5], [0.535, 1.04, -0.5], [0.365, 1.47, -0.5], [0.365, 1.47, 0.5]);
  m.quad([-1.285, 1.04, -0.42], [-1.285, 1.04, 0.42], [-1.2, 1.42, 0.42], [-1.2, 1.42, -0.42]);
  m.use(P.body, S.metal).box([1.7, 1.76], [0.5, 0.9], [-0.24, 0.24]);
  m.box([1.82, 1.87], [0.42, 0.5], [-0.7, 0.7]);
  m.box([-1.84, -1.79], [0.42, 0.5], [-0.7, 0.7]);
  return m.done('vůz');
}

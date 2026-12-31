import { Axis, type Corner, type Network, type V2 } from './network';
import { Rng } from './rng';
import atlas from './stoneAtlas.json';

/**
 * Geometrie lože: rozdělí vozovku na lože jednotlivých kamenů. Nezná obrázky,
 * jen tvar lože; kategorii a variantu z atlasu vybere až nakonec podle tvaru.
 *
 *  - Ulice: řady rovnoběžné s osou. Každá řada má vlastní staničení ve skutečné
 *    délce, takže kameny v oblouku nejsou protažené ani stlačené.
 *  - Křižovatka: ulice s předností prochází, řady ostatních u ní končí šikmo
 *    seříznutým kamenem.
 *  - Nároží: vějíř soustředných řad kolem oblouku obrubníku až k hrotu.
 */
export interface PavingParams { size: number; joint: number; }
export type StoneKind = 'square' | 'rectangular' | 'trapezoidal' | 'triangular';
export const STONE_KINDS: readonly StoneKind[] = ['square', 'rectangular', 'trapezoidal', 'triangular'];

/** Lože: 3 nebo 4 rohy v pořadí atlasu (TL, TR, BR, BL; trojúhelník vrchol, BR, BL). */
export interface Stone { q: V2[]; kind: StoneKind; cell: number; mirror: boolean; zone: 'ulice' | 'vějíř'; }
export interface Paving { stones: Stone[]; rowWidth: number[]; skipped: number; ms: number; params: PavingParams; }

const TONE: Record<StoneKind, number[]> = Object.fromEntries(
  STONE_KINDS.map((k) => [k, atlas.kinds[k].map((c) => 0.3 * c.tone[0]! + 0.5 * c.tone[1]! + 0.2 * c.tone[2]!)]),
) as Record<StoneKind, number[]>;
const MEAN = STONE_KINDS.reduce((a, k) => a + TONE[k].reduce((x, y) => x + y, 0) / 36, 0) / 4;

interface Laid { s: number; e: number; kind: StoneKind; cell: number; }

export function layPaving(net: Network, params: PavingParams, seed: string): Paving {
  const t0 = performance.now();
  const rng = new Rng(`${seed}/dlazba`);
  const out: Stone[] = [];
  const w0 = params.size;
  let skipped = 0;
  const rowWidth: number[] = [];

  /** Zmenší lože o polovinu spáry na každé straně; nestejně, aby spáry nebyly jako podle pravítka. */
  const inset = (p: V2[]): V2[] | null => {
    let a2 = 0;
    for (let i = 0; i < p.length; i++) { const a = p[i]!, b = p[(i + 1) % p.length]!; a2 += a.x * b.z - b.x * a.z; }
    const sg = Math.sign(a2);
    const lines = p.map((a, i) => {
      const b = p[(i + 1) % p.length]!;
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1e-9;
      const nx = (-(b.z - a.z) / l) * sg, nz = ((b.x - a.x) / l) * sg;
      const g = (params.joint / 2) * rng.range(0.7, 1.35);
      return { nx, nz, c: nx * a.x + nz * a.z + g };
    });
    const q = p.map((_, i) => {
      const m = lines[(i + p.length - 1) % p.length]!, n = lines[i]!;
      const d = m.nx * n.nz - m.nz * n.nx;
      return Math.abs(d) < 1e-4 ? null : { x: (m.c * n.nz - n.c * m.nz) / d, z: (m.nx * n.c - n.nx * m.c) / d };
    });
    if (q.some((v) => !v)) return null;
    const r = q as V2[];
    // Každá strana musí zachovat směr, jinak je lože užší než spára.
    for (let i = 0; i < p.length; i++) {
      const j = (i + 1) % p.length;
      if ((r[j]!.x - r[i]!.x) * (p[j]!.x - p[i]!.x) + (r[j]!.z - r[i]!.z) * (p[j]!.z - p[i]!.z) <= 0) return null;
    }
    return r;
  };
  const len = (a: V2, b: V2) => Math.hypot(a.x - b.x, a.z - b.z);

  /** Vybere variantu, která se neopakuje v okolí a drží místní tón u průměru. */
  const choose = (kind: StoneKind, near: Laid[]): number => {
    let best = 0, bc = Infinity;
    const local = near.length ? near.reduce((a, n) => a + TONE[n.kind][n.cell]!, 0) / near.length : MEAN;
    for (let k = 0; k < 5; k++) {
      const c = rng.int(0, 35);
      const same = near.some((n) => n.kind === kind && n.cell === c) ? 1 : 0;
      const cost = same + Math.abs((local * near.length + TONE[kind][c]!) / (near.length + 1) - MEAN) / MEAN + rng.range(0, 0.12);
      if (cost < bc) { bc = cost; best = c; }
    }
    return best;
  };

  /**
   * Osadí jedno lože. a0–b0 je strana u τ = 0, a1–b1 u τ = 1; a → b je směr řady.
   * Kategorii určuje poměr obou stran: hranol, klín nebo trojúhelník.
   */
  const place = (a0: V2, b0: V2, b1: V2, a1: V2, w: number, zone: Stone['zone'], near: Laid[]): Laid | null => {
    const l0 = len(a0, b0), l1 = len(a1, b1);
    const long = Math.max(l0, l1), ratio = Math.min(l0, l1) / long;
    // „Vršek“ kamene v atlasu má světlou hranu; drží se strany odvrácené od pevné kamery.
    let up = true;
    let bed: V2[];
    let kind: StoneKind;
    if (Math.min(l0, l1) < 0.3 * w && ratio < 0.4) {
      kind = 'triangular';
      const m = (p: V2, q: V2) => ({ x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 });
      bed = l0 >= l1 ? [m(a1, b1), b0, a0] : [m(a0, b0), a1, b1];
    } else if (ratio < 0.8) {
      kind = 'trapezoidal';
      bed = l0 >= l1 ? [a1, b1, b0, a0] : [b0, a0, a1, b1];
    } else {
      kind = (l0 + l1) / 2 > 1.24 * w ? 'rectangular' : 'square';
      const ux = a1.x + b1.x - a0.x - b0.x, uz = a1.z + b1.z - a0.z - b0.z;
      up = ux + uz < 0;
      bed = up ? [a1, b1, b0, a0] : [b0, a0, a1, b1];
    }
    const q = inset(bed);
    if (!q) { skipped++; return null; }
    const cell = choose(kind, near);
    out.push({ q, kind, cell, mirror: rng.chance(0.5), zone });
    return { s: 0, e: 0, kind, cell };
  };

  /** Rozměří řadu skutečné délky L; hledá spáry co nejdál od spár předchozí řady. */
  const measure = (L: number, w: number, first: number, last: number, prev: number[], squares: boolean): number[] => {
    let best: number[] = [], score = -1;
    for (let attempt = 0; attempt < 7; attempt++) {
      const cut = [0];
      let s = 0;
      while (s < L) {
        const square = squares || rng.chance(0.24);
        let l = w * (square ? rng.range(0.94, 1.1) : rng.range(1.34, 1.68));
        if (s === 0) l = Math.max(l * rng.range(0.6, 1), first);
        s += l;
        cut.push(s);
      }
      if (cut.length > 2 && s - L > 0.5 * (s - cut[cut.length - 2]!)) cut.pop();
      const k = L / cut[cut.length - 1]!;
      const c = cut.map((v) => v * k);
      if (c.length > 2 && c[c.length - 1]! - c[c.length - 2]! < last) c.splice(c.length - 2, 1);
      // Nejslabší převázání: vzdálenost ke spáře sousední řady v násobcích šířky
      let worst = 0, j = 0;
      for (const v of c.slice(1, -1)) {
        while (j + 1 < prev.length && Math.abs(prev[j + 1]! - v) <= Math.abs(prev[j]! - v)) j++;
        const d = prev.length ? Math.abs(prev[j]! - v) / w : 1;
        worst += Math.min(d, 0.3);
      }
      const sc = worst / Math.max(1, c.length - 2) - Math.abs(1 - k) * 0.6;
      if (sc > score) { score = sc; best = c; }
    }
    return best;
  };

  // ── Ulice ────────────────────────────────────────────────────
  net.axes.forEach((ax: Axis, ai) => {
    const n = Math.max(2, Math.round((2 * ax.hw) / w0));
    const w = (2 * ax.hw) / n;
    rowWidth.push(w);
    const rivals = net.axes.slice(0, ai);
    const free = (s: number, t: number): boolean => {
      if (!rivals.length) return true;
      const p = ax.at(s, t);
      return rivals.every((r) => r.project(p.x, p.z).d >= r.hw);
    };
    let prevCuts: number[] = [];
    let prevRow: Laid[] = [];
    for (let k = 0; k < n; k++) {
      const lo = -ax.hw + k * w, hi = lo + w, mid = (lo + hi) / 2;
      const cutsHere: number[] = [];
      const rowHere: Laid[] = [];
      // Souvislé úseky řady mimo přednostní ulice
      const runs: [number, number][] = [];
      if (!rivals.length) runs.push([0, ax.length]);
      else {
        let start = -1;
        const m = Math.ceil(ax.length / 0.25);
        for (let i = 0; i <= m + 1; i++) {
          const f = i <= m && free((ax.length * i) / m, mid);
          if (f && start < 0) start = (ax.length * i) / m;
          if (!f && start >= 0) { runs.push([start, (ax.length * (i - 1)) / m]); start = -1; }
        }
      }
      for (const [ra, rb] of runs) {
        if (rb - ra < 0.4 * w) continue;
        const reach = Math.min(5 * w + 1, (rb - ra) / 2);
        const edge = (from: number, dir: number, t: number): number => {
          // Od vnitřku řady ven až k hranici přednostní ulice
          let a = from - dir * reach, c = a;
          const limit = from + dir * (reach + 0.5);
          while ((limit - c) * dir > 0 && free(c, t)) { a = c; c += dir * 0.06; }
          if (free(c, t)) return Math.min(ax.length, Math.max(0, c));
          for (let i = 0; i < 14; i++) { const q = (a + c) / 2; if (free(q, t)) a = q; else c = q; }
          return a;
        };
        const openA = ra <= 1e-6, openB = rb >= ax.length - 1e-6;
        const A = openA ? [0, 0] : [edge(ra, -1, lo), edge(ra, -1, hi)];
        const B = openB ? [ax.length, ax.length] : [edge(rb, 1, lo), edge(rb, 1, hi)];
        const sa = (A[0]! + A[1]!) / 2, sb = (B[0]! + B[1]!) / 2;
        // Převod skutečné délky uprostřed řady na staničení osy
        const m = Math.max(1, Math.ceil((sb - sa) / 0.4));
        const real = [0];
        let q = ax.at(sa, mid);
        for (let i = 1; i <= m; i++) { const r = ax.at(sa + ((sb - sa) * i) / m, mid); real.push(real[i - 1]! + len(q, r)); q = r; }
        const L = real[m]!;
        const toS = (() => { let i = 0; return (v: number) => { while (i + 1 < m && real[i + 1]! < v) i++; return sa + ((sb - sa) * (i + (v - real[i]!) / (real[i + 1]! - real[i]!))) / m; }; })();
        const rel = prevCuts.filter((v) => v > sa - w && v < sb + w).map((v) => ((v - sa) / (sb - sa)) * L);
        const cut = measure(L, w, Math.abs(A[0]! - A[1]!) / 2 + 0.45 * w, Math.abs(B[0]! - B[1]!) / 2 + 0.45 * w, rel, k === 0 || k === n - 1).map(toS);
        let pi = 0;
        for (let i = 0; i + 1 < cut.length; i++) {
          const f = i === 0, l = i + 2 === cut.length;
          const s0 = f ? A[0]! : cut[i]!, s1 = f ? A[1]! : cut[i]!, e0 = l ? B[0]! : cut[i + 1]!, e1 = l ? B[1]! : cut[i + 1]!;
          while (pi < prevRow.length && prevRow[pi]!.e < cut[i]!) pi++;
          const near = rowHere.slice(-3);
          for (let j = pi; j < prevRow.length && prevRow[j]!.s < cut[i + 1]!; j++) near.push(prevRow[j]!);
          const laid = place(ax.at(s0, lo), ax.at(e0, lo), ax.at(e1, hi), ax.at(s1, hi), w, 'ulice', near);
          if (laid) rowHere.push({ ...laid, s: cut[i]!, e: cut[i + 1]! });
          cutsHere.push(cut[i]!);
        }
      }
      prevCuts = cutsHere;
      prevRow = rowHere;
    }
  });

  // ── Vějíře v nárožích ────────────────────────────────────────
  for (const c of net.corners) fan(c);

  function fan(c: Corner): void {
    const a = net.axes[c.i]!, b = net.axes[c.j]!;
    const depth = len(c.c, c.apex) - c.r;
    const n = Math.max(1, Math.round(depth / w0));
    const w = Math.min(depth / n, w0 * 1.15);
    const mid = Math.atan2(c.apex.z - c.c.z, c.apex.x - c.c.x);
    const P = (ang: number, r: number): V2 => ({ x: c.c.x + Math.cos(ang) * r, z: c.c.z + Math.sin(ang) * r });
    const free = (p: V2) => a.project(p.x, p.z).d >= a.hw && b.project(p.x, p.z).d >= b.hw;
    // Úhlový dosah řady na daném poloměru, zvlášť na každou stranu od hrotu
    const reach = (r: number, dir: number): number => {
      if (!free(P(mid, r))) return 0;
      let lo = 0, hi = 0;
      while (hi < 1.6 && free(P(mid + dir * hi, r))) { lo = hi; hi += 0.02; }
      for (let i = 0; i < 14; i++) { const q = (lo + hi) / 2; if (free(P(mid + dir * q, r))) lo = q; else hi = q; }
      return lo;
    };
    const rim = (ang: number, r0: number, r1: number): number => {
      if (free(P(ang, r1))) return r1;
      let lo = r0, hi = r1;
      for (let i = 0; i < 14; i++) { const q = (lo + hi) / 2; if (free(P(ang, q))) lo = q; else hi = q; }
      return lo;
    };
    let prev: number[] = [];
    let above: Laid[] = [];
    for (let k = 0; k < n; k++) {
      const r0 = c.r + k * w + (k ? 0 : 0.002), r1 = c.r + (k + 1) * w;
      const thin = r0 + 0.32 * w;
      const from = -reach(thin, -1), to = reach(thin, 1);
      if ((to - from) * r0 < 0.45 * w) continue;
      const topA = -reach(r1, -1), topB = reach(r1, 1);
      const rm = (r0 + r1) / 2;
      const lowA = -reach(r0 + 0.002, -1), lowB = reach(r0 + 0.002, 1);
      const span = ((lowB - lowA) * r0 + (topB - topA) * r1) / 2;
      if (span < 7 * w) {
        // K hrotu se řada zužuje: spáry dělí horní i dolní hranu ve stejném poměru,
        // takže vzniknou celé klíny a na samém konci jeden trojúhelník.
        const m = Math.max(1, Math.round(span / (1.1 * w)));
        const row: Laid[] = [];
        for (let i = 0; i < m; i++) {
          const lo = (q: number) => mid + lowA + ((lowB - lowA) * q) / m, hi = (q: number) => mid + topA + ((topB - topA) * q) / m;
          const laid = place(P(lo(i), r0), P(lo(i + 1), r0), P(hi(i + 1), r1), P(hi(i), r1), w, 'vějíř', [...row, ...above]);
          if (laid) row.push({ ...laid, s: lo(i) - mid, e: lo(i + 1) - mid });
        }
        prev = Array.from({ length: m + 1 }, (_, i) => lowA + ((lowB - lowA) * i) / m);
        above = row;
        continue;
      }
      const apexRow = topB - topA < 1e-3;
      // Zlomy horní hrany leží vždy na spáře, jinak by kámen přesáhl do ulice.
      const marks = apexRow ? [from, to] : [from, topA, topB, to].filter((v, i, l) => i === 0 || v - l[i - 1]! > 0.35 * w / rm);
      marks[marks.length - 1] = to;
      const cut: number[] = [from];
      for (let i = 0; i + 1 < marks.length; i++) {
        const [u, v] = [marks[i]!, marks[i + 1]!];
        const L = (v - u) * rm;
        const seg = L < 1.7 * w ? [0, L] : measure(L, w, 0.5 * w, 0.5 * w, prev.filter((q) => q > u && q < v).map((q) => (q - u) * rm), false);
        for (const s of seg.slice(1)) cut.push(u + s / rm);
      }
      const row: Laid[] = [];
      for (let i = 0; i + 1 < cut.length; i++) {
        const [u, v] = [mid + cut[i]!, mid + cut[i + 1]!];
        const near = [...row.slice(-3), ...above.filter((q) => q.e > cut[i]! && q.s < cut[i + 1]!)];
        const ru = rim(u, r0, r1), rv = rim(v, r0, r1);
        const laid = place(P(u, r0), P(v, r0), P(v, rv), P(u, ru), w, 'vějíř', near);
        if (laid) row.push({ ...laid, s: cut[i]!, e: cut[i + 1]! });
      }
      prev = cut;
      above = row;
    }
  }
  return { stones: out, rowWidth, skipped, ms: performance.now() - t0, params };
}

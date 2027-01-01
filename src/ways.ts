import type { District } from './district';
import type { RouteData } from './mapa/traffic';
import { inside, offset, type Axis, type Ring, type V2 } from './network';

/**
 * Trasy pro zkušební provoz. Vznikají z téže sítě ulic jako povrch, takže leží
 * na chodnících a ve vozovce. Není to navigace: objekty se sobě nevyhýbají.
 */
const STEP = 0.25;
type P3 = [number, number, number];

/** Rovnoměrné převzorkování lomené čáry. */
function resample(p: P3[], loop: boolean): P3[] {
  const q = loop ? [...p, p[0]!] : p, cum = [0];
  for (let i = 1; i < q.length; i++) cum.push(cum[i - 1]! + Math.hypot(q[i]![0] - q[i - 1]![0], q[i]![2] - q[i - 1]![2]));
  const L = cum[cum.length - 1]!, n = Math.max(2, Math.round(L / STEP)), out: P3[] = [];
  for (let k = 0, i = 0; k < (loop ? n : n + 1); k++) {
    const s = (L * k) / n;
    while (i + 2 < cum.length && cum[i + 1]! < s) i++;
    const u = (s - cum[i]!) / (cum[i + 1]! - cum[i]! || 1), a = q[i]!, b = q[i + 1]!;
    out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]);
  }
  return out;
}
/** Klouzavý průměr výšky, aby chodec po schodech stoupal plynule. */
const smoothY = (p: P3[], loop: boolean, r: number): P3[] => p.map((q, i) => { let s = 0, n = 0; for (let k = -r; k <= r; k++) { const j = loop ? (i + k + p.length) % p.length : i + k; if (p[j]) { s += p[j]![1]; n++; } } return [q[0], s / n, q[2]]; });

export function planWays(d: District): RouteData[] {
  const w = d.ways;
  if (!w) return [];
  const B = d.ground.bounds, routes: RouteData[] = [];
  const ground = (p: V2): P3 => [p.x, d.ground.height(p.x, p.z), p.z];
  const within = (p: V2, m: number) => p.x > B.x0 + m && p.x < B.x1 - m && p.z > B.z0 + m && p.z < B.z1 - m;
  const add = (kind: RouteData['kind'], name: string, p: P3[], loop: boolean, smooth = 0) => {
    const q = smoothY(resample(p, loop), loop, smooth);
    const len = q.length * STEP;
    if (len < 8) return;
    // Skutečná rozteč se od 0,25 m nepatrně liší, aby délka vyšla přesně.
    let L = 0;
    for (let i = loop ? 0 : 1; i < q.length; i++) { const a = q[(i - 1 + q.length) % q.length]!, b = q[i]!; L += Math.hypot(a[0] - b[0], a[2] - b[2]); }
    routes.push({ kind, name, loop, step: +(L / (loop ? q.length : q.length - 1)).toFixed(5), pts: q.flatMap((v) => v.map((c) => Math.round(c * 100))) });
  };
  /** Úseky čáry uvnitř scény. */
  const split = (p: V2[], m: number, closed: boolean): V2[][] => {
    const ok = p.map((q) => within(q, m));
    if (closed && ok.every(Boolean)) return [p];
    const from = closed ? ok.findIndex((v, i) => v && !ok[(i - 1 + p.length) % p.length]) : 0;
    if (from < 0) return [];
    const out: V2[][] = []; let run: V2[] = [];
    for (let k = 0; k < p.length; k++) { const i = (from + k) % p.length; if (ok[i]) run.push(p[i]!); else if (run.length) { out.push(run); run = []; } }
    if (run.length) out.push(run);
    return out.filter((r) => r.length > 1);
  };
  const fine = (r: Ring): V2[] => resample(r.map((q): P3 => [q.x, 0, q.z]), true).map((q) => ({ x: q[0], z: q[2] }));

  // Chodníky: dva protisměrné pruhy rovnoběžně s obrubníkem, i kolem nároží
  for (const [dist, back] of [[0.8, false], [1.15, true]] as const)
    offset(d.net.road, dist).forEach((r, k) => {
      for (const run of split(back ? fine(r).reverse() : fine(r), 1.2, true)) {
        const closed = run.length === fine(r).length;
        add('chodec', `chodník ${k + 1}${back ? ' zpět' : ''}`, run.map(ground), closed);
      }
    });
  // Schodiště Gradonata: nahoru po jedné straně, dolů po druhé. U některých seedů
  // přes ně stojí kostel; trasa se pak rozdělí na úseky, které jsou skutečně volné.
  {
    const a = w.stair, blocked = offset([w.church], 0.45);
    let run: number[] = [];
    const flush = () => {
      if (run.length > 20) add('chodec', 'schodiště Gradonata', [...run.map((s) => a.at(s, -0.5)), ...[...run].reverse().map((s) => a.at(s, 0.5))].map(ground), true, 2);
      run = [];
    };
    for (let s = 0.3; s <= a.length - 0.3; s += STEP) {
      if ([-0.5, 0.5].every((t) => { const p = a.at(s, t); return !inside(blocked, p.x, p.z); })) run.push(s); else flush();
    }
    flush();
  }
  // Náměstí: okruh kolem kašny
  {
    const c = w.fountain, ring: V2[] = [];
    for (let k = 0; k < 60; k++) { const t = (k / 60) * Math.PI * 2; ring.push({ x: c.x + Math.cos(t) * 3.1, z: c.z + Math.sin(t) * 3.1 }); }
    if (ring.every((p) => inside([w.plaza], p.x, p.z))) add('chodec', 'náměstí', ring.map(ground), true);
  }
  // Průjezd: z chodníku po schodech pod dům a zpět. Zadní zeď domu je v modelu plná
  // (otvor se do zkosené zdi nevejde), proto se chodec na konci otočí uvnitř.
  if (w.gate) {
    const g = w.gate, front = Math.max(0.9, g.out + 0.3), lane = 0.42, p: P3[] = [];
    const outside = (u: number): P3 => { const q = g.at(u, front); return ground(q); };
    const inY = g.floor + 0.015;
    for (let u = g.u - 5; u < g.u + lane; u += STEP) if (within(g.at(u, front), 1)) p.push(outside(u));
    const pass = (u: number, from: number, to: number) => {
      const low = outside(u)[1], n = Math.ceil(Math.abs(to - from) / STEP);
      for (let i = 0; i <= n; i++) {
        const v = from + ((to - from) * i) / n, q = g.at(u, v), k = Math.min(1, Math.max(0, (g.out - v) / Math.max(0.1, g.out - 0.1)));
        p.push([q.x, v > 0.1 ? low + (inY - low) * k : inY, q.z]);
      }
    };
    const back = -g.depth + 1.3;
    pass(g.u + lane, front, back);
    for (const k of [0.25, 0.5, 0.75]) { const q = g.at(g.u + lane * Math.cos(k * Math.PI), back - lane * Math.sin(k * Math.PI)); p.push([q.x, inY, q.z]); }
    pass(g.u - lane, back, front);
    for (let u = g.u - lane; u > g.u - 5; u -= STEP) { const q = g.at(u, front + 0.45); if (within(q, 1)) p.push(ground(q)); }
    add('chodec', 'průjezd', p, true, 1);
  }

  // Vozovka: jízda vpravo, zaparkované auto se objede
  const lane = (a: Axis, s: number, side: number): V2 => {
    let t = side * a.hw * 0.5;
    for (const q of w.parked) if (q.axis === a && q.side === side) {
      const k = Math.min(1, Math.max(0, (7.5 - Math.abs(s - q.s)) / 4)), e = k * k * (3 - 2 * k);
      t += (side * (a.hw - 2.66) - t) * e;
    }
    return a.at(s, t);
  };
  const along = (a: Axis, from: number, to: number): V2[] => {
    const side = to > from ? -1 : 1, n = Math.ceil(Math.abs(to - from) / STEP);
    return Array.from({ length: n + 1 }, (_, i) => lane(a, from + ((to - from) * i) / n, side));
  };
  for (const a of [w.loop.via, w.loop.obl])
    for (const r of [along(a, 0, a.length), along(a, a.length, 0)]) for (const run of split(r, 2.1, false)) add('vuz', a.name, run.map(ground), false);
  {
    const { via, obl, clivo, a, b, t1, t2 } = w.loop, cut = 5.2;
    const join = (...parts: V2[][]): V2[] => parts.flatMap((p, i) => {
      const q = parts[(i + 1) % parts.length]!, A = p[p.length - 1]!, A0 = p[p.length - 3]!, C = q[0]!, C1 = q[2]!;
      // Oblouk mezi dvěma jízdními pruhy; řídicí bod je průsečík jejich směrů.
      const d1 = { x: A.x - A0.x, z: A.z - A0.z }, d2 = { x: C1.x - C.x, z: C1.z - C.z }, det = d1.x * d2.z - d1.z * d2.x;
      const k = ((C.x - A.x) * d2.z - (C.z - A.z) * d2.x) / det, M = { x: A.x + d1.x * k, z: A.z + d1.z * k };
      const arc = Array.from({ length: 15 }, (_, j) => { const u = (j + 1) / 16, v = 1 - u; return { x: v * v * A.x + 2 * u * v * M.x + u * u * C.x, z: v * v * A.z + 2 * u * v * M.z + u * u * C.z }; });
      return [...p, ...arc];
    });
    const E = clivo.length;
    add('vuz', 'okruh klínového bloku', join(along(via, a + cut + 2, t2 - cut), along(clivo, E - cut, cut), along(obl, t1 - cut, b + cut + 2)).map(ground), true);
    add('vuz', 'okruh klínového bloku zpět', join(along(obl, b + cut + 2, t1 - cut), along(clivo, cut, E - cut), along(via, t2 - cut, a + cut + 2)).map(ground), true);
  }
  return routes;
}

import * as THREE from 'three';
import { Builder } from './builder';
import { buildChurch, type ChurchSpec } from './church';
import type { Building, District, Ways } from './district';
import { GREENS, foliage, pot } from './facade';
import type { Rect } from './ground';
import { WALLS, buildHouse, rollSpec, type Entry, type HouseSpec, type Kind, type Lights, type Placed, type Side, type Site } from './house';
import { Axis, Network, area, boolean, inside, offset, type Ring, type V2 } from './network';
import { PlanGround, type Patch } from './planGround';
import type { Rng } from './rng';
import { laundry } from './roof';
import { fountain, stall } from './square';
import { bench, carBody, cypress, lamp, olive } from './street';
import { range } from './terrain';

/**
 * Nepravidelná čtvrť (iterace 04). Vše vychází ze tří os:
 *   Via Curva   ── hlavní, esovitě prohnutá od západu k východu
 *   Via Obliqua ── stoupá od jihu k severu a Via Curva protíná šikmo
 *   Via del Clivo ── oblouk, který odbočuje z Via Obliqua a klesá zpět k Via Curva
 * Mezi nimi zbude klínový blok. Parcely mají boky kolmé k ulici, takže v oblouku
 * vznikají lichoběžníky, a v ostrém nároží stojí klínový dům.
 */
interface Lot {
  spec: HouseSpec; o: V2; ux: V2; out: V2; rot: number; left: number; right: number; quad: Ring; zone: string;
  apron: number; passage: boolean; placed?: Placed;
}

const SIDEWALK = 0.14;
const SW = 2.0;
const SLAB = 0xbdb39f, STONE = 0xb0a48c, COPING = 0xcdc2ab, GRASS = 0x767f4c;
const mid = (a: V2, b: V2): V2 => ({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 });

const TITLES: Partial<Record<Kind, readonly string[]>> = {
  negozio: ['ALIMENTARI', 'PANIFICIO', 'FRUTTA E VERDURA', 'SALUMERIA', 'DROGHERIA', 'FERRAMENTA', 'MERCERIA', 'LIBRERIA'],
  bottega: ['BARBIERE', 'SARTORIA', 'CALZOLAIO', 'OROLOGERIA', 'TABACCHI', 'FARMACIA', 'TIPOGRAFIA'],
  trattoria: ['TRATTORIA DA ROSA', 'OSTERIA DEL COLLE'], palazzo: ['PENSIONE AURORA', 'ALBERGO ITALIA', 'PENSIONE MIRAMONTI'],
};

/** Osy a jejich spoje; samostatně, aby je mohla použít i kontrola pokládky bez domů. */
export function planStreets(rng: Rng) {
  const r = rng.fork('osy');
  const j = (v: number, d: number) => v + r.range(-d, d);
  const via = new Axis('Via Curva', [{ x: -72, z: j(3, 3) }, { x: -52, z: j(9, 3) }, { x: -30, z: j(12, 2.5) }, { x: 0, z: 0 }, { x: 30, z: j(-6, 2) }, { x: 52, z: j(-1, 3) }, { x: 72, z: j(8, 3) }], 2.6, SW);
  const dir = r.range(1.02, 1.16); // směr Via Obliqua: úhel od východu k severu
  const c = Math.cos(dir), s = Math.sin(dir);
  const obl = new Axis('Via Obliqua', [{ x: -c * 66 + j(-4, 2), z: s * 66 }, { x: -c * 34 + j(0, 1.5), z: s * 34 }, { x: 0, z: 0 }, { x: c * 20, z: -s * 20 }, { x: c * 40, z: -s * 40 }, { x: c * 56 + j(4, 3), z: -s * 58 }, { x: c * 66 + j(9, 4), z: -s * 74 }], 2.4, SW);
  const cross = nearestCrossing(via, obl);
  const t1 = cross.b + r.range(33, 36);
  const t2 = cross.a + r.range(37, 41);
  const p1 = obl.at(t1), p2 = via.at(t2);
  const m = mid(p1, p2);
  const bulge = r.range(7.5, 10.5);
  const l = Math.hypot(p2.x - p1.x, p2.z - p1.z);
  const n = { x: -(p2.z - p1.z) / l, z: (p2.x - p1.x) / l };
  const sg = n.z < 0 ? 1 : -1;
  const clivo = new Axis('Via del Clivo', [{ x: p1.x, z: p1.z }, { x: m.x + (p1.x - m.x) * 0.45 + n.x * sg * bulge * 0.9, z: m.z + (p1.z - m.z) * 0.45 + n.z * sg * bulge * 0.9 }, { x: m.x + (p2.x - m.x) * 0.45 + n.x * sg * bulge, z: m.z + (p2.z - m.z) * 0.45 + n.z * sg * bulge }, { x: p2.x, z: p2.z }], 2.1, SW);
  const side1 = Math.sign(obl.project(clivo.at(12).x, clivo.at(12).z).t);
  const side2 = Math.sign(via.project(clivo.at(clivo.length - 12).x, clivo.at(clivo.length - 12).z).t);
  const net = new Network([via, obl, clivo], [
    { i: 0, j: 1, at: { x: 0, z: 0 }, sides: [[1, 1], [1, -1], [-1, 1], [-1, -1]] },
    { i: 1, j: 2, at: p1, sides: [[side1, 1], [side1, -1]] },
    { i: 0, j: 2, at: p2, sides: [[side2, 1], [side2, -1]] },
  ], 4);
  const top = r.range(3, 3.6);
  via.setHeights([[0, -1.7], [cross.a, 0], [t2, -1.5], [via.length, -2.8]]);
  obl.setHeights([[0, -4.6], [cross.b, 0, 9], [t1, top], [obl.length, top + 3.4]]);
  clivo.setHeights([[0, top], [clivo.length, -1.5]], 9);
  return { net, via, obl, clivo, cross, t1, t2, top };
}
function nearestCrossing(a: Axis, b: Axis): { a: number; b: number } {
  let best = Infinity, r = { a: 0, b: 0 };
  for (let s = 0; s <= b.length; s += 0.05) { const p = b.at(s), q = a.project(p.x, p.z); if (q.d < best) { best = q.d; r = { a: q.s, b: s }; } }
  return r;
}

export function buildQuarter(b: Builder, rng: Rng, lights: Lights): District {
  const { net, via, obl, clivo, cross, t1, t2, top } = planStreets(rng);
  const B: Rect = { x0: -50, x1: 52, z0: -50, z1: 34 };
  const r = rng.fork('plan');

  // Gradonata: stupňovitá cesta z Via Curva za kostelem na Via Obliqua
  const ga = cross.a - r.range(35, 38), gb = Math.min(t1 + r.range(9, 12), obl.length - 20);
  const g0 = via.at(ga, via.hw + SW - 0.4), g3 = obl.at(gb, obl.hw + SW - 0.4);
  const gn = via.at(ga), hn = obl.at(gb);
  const stair = new Axis('Gradonata', [g0, { x: g0.x + gn.nx * 13, z: g0.z + gn.nz * 13 }, { x: (g0.x + gn.nx * 24 + g3.x + hn.nx * 13) / 2 - 3, z: (g0.z + gn.nz * 24 + g3.z + hn.nz * 13) / 2 - 3 }, { x: g3.x + hn.nx * 11, z: g3.z + hn.nz * 11 }, g3], 1.25, 0);
  stair.setHeights([[0, via.height(ga)], [stair.length, obl.height(gb)]], 3);

  // ── Terén ────────────────────────────────────────────────────
  // Napříč ulicí je výška stálá, dál od ulic se profily prolínají podle vzdálenosti.
  const all = [...net.axes, stair];
  const cache = new Map<number, number>();
  const G = (x: number, z: number): number => {
    const key = Math.round(x * 2000) * 1e7 + Math.round(z * 2000);
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let w = 0.0011, h = w * (-0.13 * z - 0.02 * x + 0.8);
    for (const a of all) {
      const p = a.project(x, z);
      const e = Math.max(0, p.d - a.hw - a.sw);
      const k = 1 / (e * e + 0.02);
      w += k; h += k * a.height(p.s);
    }
    cache.set(key, h / w);
    return h / w;
  };
  const ground = new PlanGround(B, G);
  const put = (name: string, rings: Ring[], kind: Patch['kind'], tint: number, h: Patch['h'], o: Partial<Patch> = {}) =>
    ground.add({ name, rings, kind, tint, h, side: 'stone', sideTint: STONE, walk: kind === 'slab' || kind === 'road' || kind === 'trim', ...o });
  const up = (d: number): Patch['h'] => (_x, _z, g) => g + d;
  const frame: Ring = [{ x: B.x0, z: B.z0 }, { x: B.x1, z: B.z0 }, { x: B.x1, z: B.z1 }, { x: B.x0, z: B.z1 }];
  const walkRing = offset(net.road, SW);
  const inBounds = (p: V2, m: number) => p.x > B.x0 + m && p.x < B.x1 - m && p.z > B.z0 + m && p.z < B.z1 - m;

  put('zahrady', [frame], 'grass', GRASS, (x, z, g) => g + 0.19 + 0.1 * Math.sin(x * 0.31) * Math.sin(z * 0.27));
  const blocks = boolean('difference', [frame], walkRing).filter((q) => area([q]) > 30);
  const blockAt = (p: V2) => blocks.find((q) => inside([q], p.x, p.z));

  // Náměstí v tupém nároží, kostel stojí šikmo proti křižovatce
  const tip = net.solve(via, via.hw + SW, obl, obl.hw + SW, { x: -4, z: -5 })!;
  const a0 = via.at(via.project(tip.x, tip.z).s), b0 = obl.at(obl.project(tip.x, tip.z).s);
  const dW = { x: a0.nz, z: -a0.nx }, dN = { x: b0.nz, z: -b0.nx };
  const west = dW.x < 0 ? dW : { x: -dW.x, z: -dW.z }, north = dN.z < 0 ? dN : { x: -dN.x, z: -dN.z };
  const bl = Math.hypot(west.x + north.x, west.z + north.z);
  const bis = { x: (west.x + north.x) / bl, z: (west.z + north.z) / bl };
  const plazaD = r.range(12, 13.5), arm = r.range(12.5, 14);
  const cw = r.range(9.6, 10.6);
  const cu = { x: -bis.z, z: bis.x }; // podél průčelí zleva doprava při pohledu na kostel
  const cc = { x: tip.x + bis.x * plazaD, z: tip.z + bis.z * plazaD };
  const co = { x: cc.x - (cu.x * cw) / 2, z: cc.z - (cu.z * cw) / 2 };
  const pt = (u: number, v: number): V2 => ({ x: co.x + cu.x * u + bis.x * v, z: co.z + cu.z * u + bis.z * v });
  const churchDepth = 15.5;
  const churchQuad: Ring = [pt(0, 0), pt(cw, 0), pt(cw, churchDepth), pt(0, churchDepth)];
  const armA = via.at(cross.a - arm - 4, via.hw + SW - 0.2), armB = obl.at(cross.b + arm + 4, obl.hw + SW - 0.2);
  const plaza: Ring = boolean('difference', [[tip, armA, pt(cu.x * (armA.x - cc.x) + cu.z * (armA.z - cc.z) < 0 ? -1.2 : cw + 1.2, 0.4), pt(cu.x * (armA.x - cc.x) + cu.z * (armA.z - cc.z) < 0 ? cw + 1.2 : -1.2, 0.4), armB].map(({ x, z }) => ({ x, z }))], net.road)[0]!;
  put('náměstí', [plaza], 'slab', 0xc4b89f, up(SIDEWALK));

  // ── Parcely ──────────────────────────────────────────────────
  const lots: Lot[] = [];
  const used: Partial<Record<Kind, string[]>> = {};
  for (const [k, list] of Object.entries(TITLES)) used[k as Kind] = rng.fork(`nazvy-${k}`).shuffle(list);
  const onWalk = (p: V2) => inside(walkRing, p.x, p.z);
  const overlap = (p: Ring, q: Ring) => area(boolean('intersection', [p], [q])) > 0.05;
  const stairZone = stair.ribbon(0, stair.length, stair.hw + 0.4);
  const legal = (q: Ring): boolean => {
    if (!q.every((p) => inBounds(p, 0.8))) return false;
    for (let i = 0; i < 4; i++) {
      const u = q[i]!, v = q[(i + 1) % 4]!;
      const n = Math.ceil(Math.hypot(u.x - v.x, u.z - v.z) / 0.6);
      for (let k = 0; k < n; k++) if (onWalk({ x: u.x + ((v.x - u.x) * k) / n, z: u.z + ((v.z - u.z) * k) / n })) return false;
    }
    return !lots.some((l) => overlap(l.quad, q)) && !overlap(churchQuad, q) && !overlap(plaza, q) && !overlap(stairZone, q);
  };
  /** Průčelí A→B (zleva doprava zvenku), boky po přímkách z A, B směrem da, db; zadní stěna rovnoběžná v hloubce D. */
  const trapezoid = (A: V2, C: V2, da: V2, dc: V2, D: number) => {
    const W = Math.hypot(C.x - A.x, C.z - A.z);
    const ux = { x: (C.x - A.x) / W, z: (C.z - A.z) / W };
    const out = { x: -ux.z, z: ux.x };
    const back = (p: V2, d: V2) => { const k = -D / (d.x * out.x + d.z * out.z); return { x: p.x + d.x * k, z: p.z + d.z * k }; };
    const L = back(A, da), R = back(C, dc);
    const loc = (p: V2) => (p.x - A.x) * ux.x + (p.z - A.z) * ux.z;
    return { W, ux, out, left: loc(L), right: loc(R), quad: [A, C, R, L] as Ring };
  };
  const addLot = (zone: string, A: V2, C: V2, da: V2, dc: V2, depths: readonly number[], kind: Kind, maxUpper: number): Lot | null => {
    for (const D of depths) {
      const t = trapezoid(A, C, da, dc, D);
      if (t.right - t.left < 3.2 || !legal(t.quad)) continue;
      const index = lots.length;
      const h = rng.fork(`dum-${index}`);
      const near = lots.slice(-3).map((q) => q.spec.wall);
      const spec = rollSpec(h, { index, kind, x0: 0, wall: h.fork('barva').pick(WALLS.filter((c) => !near.includes(c))), terrace: false, width: t.W });
      spec.depth = D;
      spec.floors = spec.floors.slice(0, maxUpper);
      spec.title = used[kind]?.pop() ?? '';
      if (t.W < 5.6) { spec.bays = 1; spec.balcony = 'single'; spec.kind = 'casa'; spec.title = ''; spec.ivy = false; }
      const l: Lot = { spec, o: A, ux: t.ux, out: t.out, rot: Math.atan2(t.out.x, t.out.z), left: t.left, right: t.right, quad: t.quad, zone, apron: 2, passage: false };
      lots.push(l);
      return l;
    }
    return null;
  };
  const kr = rng.fork('funkce');

  // Klínový dům v ostrém nároží Via Curva × Via Obliqua
  const wt = net.solve(via, via.hw + SW, obl, -(obl.hw + SW), { x: 4, z: -4 })!;
  {
    const e = via.at(via.project(wt.x, wt.z).s), n = obl.at(obl.project(wt.x, wt.z).s);
    const de = { x: -e.nz, z: e.nx }, dn = { x: n.nz, z: -n.nx };
    const E = de.x > 0 ? de : { x: -de.x, z: -de.z }, N = dn.z < 0 ? dn : { x: -dn.x, z: -dn.z };
    const half = Math.acos(E.x * N.x + E.z * N.z) / 2;
    for (let front = 4.3; front < 6 && !lots.length; front += 0.25) {
      const rho = front / (2 * Math.sin(half));
      const q = { x: (E.x + N.x) * 0.07, z: (E.z + N.z) * 0.07 };
      const P = (d: V2) => ({ x: wt.x + d.x * rho + q.x, z: wt.z + d.z * rho + q.z });
      // zvenku (od křižovatky) leží větev k severu vlevo, k východu vpravo
      addLot('klín', P(N), P(E), N, E, [8, 7.5, 7], 'casa', 2);
    }
  }
  /** Projde uliční frontu a osadí domy tam, kde je místo. */
  const front = (zone: string, ax: Axis, sg: number, from: number, to: number, kinds: Kind[], maxUpper: number, depth: number, target = 8.9) => {
    const path = ax === stair;
    const reach = path ? ax.hw + 0.45 : ax.hw + SW;
    const ok = (s: number) => {
      const p = ax.at(s, sg * (reach + 0.12));
      return inBounds(p, 1) && !onWalk(p) && !inside([plaza], p.x, p.z) && (path || !inside([stairZone], p.x, p.z));
    };
    const runs: [number, number][] = [];
    let a = -1;
    for (let s = from; s <= to + 0.2; s += 0.2) {
      const f = s <= to && ok(s);
      if (f && a < 0) a = s;
      if (!f && a >= 0) { if (s - 0.2 - a > 6.4) runs.push([a + 0.15, s - 0.35]); a = -1; }
    }
    for (const [s0, s1] of runs) {
      const n = Math.max(1, Math.round((s1 - s0) / target), Math.ceil((s1 - s0) / 11.5));
      const w = Array.from({ length: n }, () => r.range(0.84, 1.16));
      const sum = w.reduce((x, y) => x + y, 0);
      let s = s0;
      for (const k of w) {
        const e = s + ((s1 - s0) * k) / sum;
        const P = ax.at(s, sg * reach), Q = ax.at(e, sg * reach);
        const dp = { x: P.nx * sg, z: P.nz * sg }, dq = { x: Q.nx * sg, z: Q.nz * sg };
        // V oblouku tětiva zasahuje do chodníku; průčelí ustoupí o vzepětí.
        const cx = (Q.x - P.x), cz = (Q.z - P.z), cl = Math.hypot(cx, cz);
        const nrm = { x: (-cz / cl), z: cx / cl };
        const io = nrm.x * dp.x + nrm.z * dp.z > 0 ? 1 : -1;
        let sag = 0;
        for (let i = 1; i < 8; i++) { const m = ax.at(s + ((e - s) * i) / 8, sg * reach); sag = Math.max(sag, ((m.x - P.x) * nrm.x + (m.z - P.z) * nrm.z) * io); }
        const slide = (p: V2, d: V2) => { const q = (sag + 0.03) / ((d.x * nrm.x + d.z * nrm.z) * io); return { x: p.x + d.x * q, z: p.z + d.z * q }; };
        const A = slide(P, dp), C = slide(Q, dq);
        const jitter = r.range(-0.6, 0.6);
        const depths = [0, 0.7, 1.4, 2.1, 2.8, 3.4].map((v) => depth + jitter - v).filter((v) => v >= 5.6);
        const kind = kinds.length ? kinds.pop()! : 'casa';
        // zvenku zleva doprava: normála ven je −d
        const ltr = (C.x - A.x) * -dp.z + (C.z - A.z) * dp.x > 0;
        if (ltr) addLot(zone, A, C, dp, dq, depths, kind, maxUpper); else addLot(zone, C, A, dq, dp, depths, kind, maxUpper);
        s = e;
      }
    }
  };
  const mix = (k: Kind[]) => kr.shuffle(k);
  front('Via Curva sever, západ', via, 1, 0, cross.a, mix(['negozio', 'casa', 'bottega', 'casa', 'palazzo']), 2, 9);
  front('Via Curva sever, východ', via, 1, cross.a, via.length, mix(['negozio', 'bottega', 'casa', 'trattoria', 'negozio', 'casa']), 2, 8.6);
  front('Via Obliqua západ', obl, 1, cross.b, obl.length, mix(['casa', 'negozio', 'bottega', 'casa', 'casa']), 2, 9);
  front('Via Obliqua východ', obl, -1, cross.b, obl.length, mix(['casa', 'bottega', 'casa', 'palazzo']), 2, 8.4);
  front('Via del Clivo vnější', clivo, 1, 0, clivo.length, mix(['casa', 'negozio', 'casa', 'bottega', 'casa', 'palazzo']), 2, 9);
  front('Via del Clivo vnitřní', clivo, -1, 0, clivo.length, mix(['casa', 'casa', 'bottega', 'casa']), 1, 7);
  front('Gradonata vnější', stair, 1, 3, stair.length - 3, mix(['casa', 'casa', 'bottega', 'casa', 'casa', 'casa']), 1, 8.2, 8.4);
  front('Gradonata vnitřní', stair, -1, 3, stair.length - 3, mix(['casa', 'casa', 'casa', 'casa']), 1, 7.4, 8.2);
  front('jih, východ', obl, -1, 12, cross.b, mix(['casa', 'bottega', 'casa']), 1, 8.4);
  front('jih, západ', obl, 1, 12, cross.b - 25, mix(['casa', 'casa']), 1, 8.2);
  front('jihovýchod', via, -1, t2 + 5, via.length, mix(['casa', 'casa']), 1, 8.2);

  // ── Dolní zahrady, dvůr, zdi ─────────────────────────────────
  const low = blockAt({ x: -30, z: 32 });
  if (low) put('dolní zahrada', [low], 'grass', GRASS, (x, z, g) => g - 2.5 + 0.18 * Math.sin(x * 0.3) * Math.sin(z * 0.35));
  const houses = lots.map((l) => l.quad);
  const klin = lots.filter((l) => l.zone === 'klín').map((l) => l.quad);
  const wide = boolean('union', offset(houses, 0.5), klin.length ? offset(klin, 2.6) : []);
  const band = (d: number) => boolean('difference', offset(net.road, SW + d), walkRing);
  put('předdomí', boolean('intersection', band(1.6), wide), 'slab', SLAB, up(SIDEWALK));
  if (klin.length) put('předdomí', boolean('intersection', band(4), offset(klin, 1.4)), 'slab', SLAB, up(SIDEWALK));
  put('předdomí', boolean('intersection', boolean('difference', [stair.ribbon(0, stair.length, stair.hw + 1.4)], walkRing), offset(houses, 0.4)), 'slab', SLAB, up(SIDEWALK));

  const groundOf = (l: Lot, side: Side) => (v: number): number => {
    const e = 0.35, D = l.spec.depth, W = l.spec.width;
    const at = (u: number, w: number): V2 => ({ x: l.o.x + l.ux.x * u + l.out.x * w, z: l.o.z + l.ux.z * u + l.out.z * w });
    const p = sideLocal(l, side, v, e);
    void D; void W;
    const q = at(p[0], p[1]);
    return ground.level(q.x, q.z);
  };
  const floorOf = (l: Lot) => range(groundOf(l, 'front'), 0, l.spec.width).max + 0.17;
  // Dům s průjezdem do dvora: vybere se tam, kde je za domem volno a dvůr vyjde nejblíž terénu.
  let yard: { y: number; ring: Ring } | null = null;
  {
    let best = Infinity, gate: Lot | null = null;
    for (const l of lots) {
      const { width: W, depth: D } = l.spec;
      if (W < 7 || !/^Via (Curva sever|Obliqua západ|Obliqua východ)/.test(l.zone)) continue;
      const p = (u: number, w: number): V2 => ({ x: l.o.x + l.ux.x * u + l.out.x * w, z: l.o.z + l.ux.z * u + l.out.z * w });
      const free = boolean('intersection', boolean('difference', [[l.quad[3]!, l.quad[2]!, p(W + 1, -D - 7), p(-1, -D - 7)]], [...houses, ...offset([churchQuad], 0.6), ...offset([stairZone], 0.5), ...offset(net.road, SW + 0.6)]), offset([frame], -1));
      const ring = free.sort((x, y) => area([y]) - area([x]))[0];
      const c = p(W / 2, -D - 2.4);
      if (!ring || area([ring]) < 26 || !inside([ring], c.x, c.z)) continue;
      const d = Math.abs(ground.level(c.x, c.z) - floorOf(l));
      if (d < best) { best = d; gate = l; yard = { y: floorOf(l), ring }; }
    }
    if (gate) {
      gate.passage = true;
      gate.spec.kind = 'casa'; gate.spec.title = ''; gate.spec.ivy = false;
      const { y, ring } = yard!;
      put('zeď dvora', boolean('difference', offset([ring], 0.3), [...houses, ...walkRing, stairZone, churchQuad]), 'trim', COPING, (_x, _z, g) => Math.max(g, y) + 0.5, { walk: false });
      put('dvůr', [ring], 'slab', 0xb3a68c, () => y);
    }
  }

  // Gradonata: hrany stupňů leží na podélném profilu cesty
  const steps: [number, number, number][] = [];
  {
    const h0 = stair.height(0) + SIDEWALK, h1 = stair.height(stair.length) + SIDEWALK;
    const n = Math.round((h1 - h0) / 0.165);
    const sOf = (h: number) => { let lo = 0, hi = stair.length; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (stair.height(m) + SIDEWALK < h) lo = m; else hi = m; } return (lo + hi) / 2; };
    let prev = 0;
    for (let i = 1; i <= n; i++) { const e = i === n ? stair.length : sOf(h0 + ((h1 - h0) * i) / n); steps.push([prev, e, h0 + ((h1 - h0) * (i - 0.5)) / n]); prev = e; }
    const rim = boolean('difference', [stair.ribbon(0.6, stair.length - 0.6, stair.hw + 0.3)], [stair.ribbon(0, stair.length, stair.hw), ...walkRing]);
    put('zídka gradonaty', boolean('difference', rim, wide), 'trim', COPING, up(0.95), { walk: false, smooth: up(SIDEWALK) });
    steps.forEach(([u, v, h], i) => put('gradonata', [stair.ribbon(u, v)], 'slab', i % 2 ? 0xb9ae98 : 0xc3b8a2, () => h, { side: 'trim', sideTint: 0xd0c6b0, smooth: up(SIDEWALK + 0.09) }));
  }
  // Zahradní a opěrné zdi všude, kde v uliční čáře nestojí dům
  const open = [...wide, plaza, stair.ribbon(0, stair.length, stair.hw + 0.3), ...offset([churchQuad], 0.3)];
  put('zahradní zeď', boolean('difference', band(0.36), open), 'trim', COPING, up(1.05), { walk: false, smooth: up(SIDEWALK) });

  // Ulice; obrubník je pás mezi dvěma odsazeními téže hranice
  put('chodník', walkRing, 'slab', SLAB, up(SIDEWALK));
  put('obrubník', offset(net.road, 0.2), 'trim', 0xcfc6b3, up(SIDEWALK + 0.012), { side: 'trim', sideTint: 0xcfc6b3 });
  const crown = (x: number, z: number) => Math.max(...net.axes.map((a) => { const t = Math.min(1, a.project(x, z).d / a.hw); return 0.07 * (1 - t * t); }));
  put('vozovka', net.road, 'road', 0x8d867a, (x, z, g) => g + crown(x, z));

  // ── Osazení ──────────────────────────────────────────────────
  const at = (l: Lot, p: readonly [number, number]): V2 => ({ x: l.o.x + l.ux.x * p[0] + l.out.x * p[1], z: l.o.z + l.ux.z * p[0] + l.out.z * p[1] });
  const touching = lots.map((l) => lots.filter((q) => q !== l && area(boolean('intersection', offset([l.quad], 0.06), [q.quad])) > 0.1));
  const sideLen = (l: Lot, side: 'west' | 'east') => Math.hypot(l.spec.depth, side === 'west' ? l.left : l.right - l.spec.width);
  const isStreet = (l: Lot, side: 'west' | 'east') => {
    const p = at(l, sideLocal(l, side, sideLen(l, side) / 2, 1.5));
    return onWalk(p) || inside([plaza], p.x, p.z);
  };
  lots.forEach((l, i) => {
    const s = l.spec;
    let floorY = floorOf(l);
    for (const side of ['west', 'east'] as const) if (isStreet(l, side)) {
      // Přízemí se smí na boku částečně zanořit do svahu, vstup ale nesmí vyjet nad pár schodů.
      floorY = Math.min(floorOf(l) + 0.4, Math.max(floorY, range(groundOf(l, side), 0, sideLen(l, side)).max - 2.4));
      s.quoins = true;
    }
    const body = s.ground + s.floors.reduce((x, y) => x + y, 0);
    const near = touching[i]!.filter((q) => q.placed).map((q) => q.placed!.eave);
    for (let k = 0; k < 12 && near.some((e) => Math.abs(floorY + body + s.attic - e) < 0.75); k++) s.attic += 0.2;
    const eave = floorY + body + s.attic;
    l.placed = { spec: s, floorY, eave, ridge: eave + (s.depth / 2) * s.pitch };
  });
  const cg = (u: number) => { const p = pt(u, -0.35); return ground.level(p.x, p.z); };
  const cf = range(cg, 0, cw).max + 0.5;
  const cEave = cf + r.range(8, 8.8);
  const rear = Math.min(...churchQuad.map((p) => ground.level(p.x + (p.x - cc.x) * 0.02, p.z + (p.z - cc.z) * 0.02)));
  const church: ChurchSpec = { x0: 0, width: cw, depth: churchDepth, front: 0, floorY: cf, eave: cEave, ridge: cEave + cw * 0.21, tower: cEave + r.range(8.5, 10.5), deep: Math.min(rear, range(cg, 0, cw).min) - 0.8, wall: r.pick([0xdccfb2, 0xd9b98e, 0xd3bfa6]) };

  const tops = [...lots.map((l) => ({ quad: l.quad, eave: l.placed!.eave, ridge: l.placed!.ridge })), { quad: churchQuad, eave: church.eave, ridge: church.ridge }];
  const entries: District['entries'] = [];
  const parked: Ways['parked'] = [];
  const buildings: Building[] = [];
  let fountainAt: V2 = { x: 0, z: 0 };
  let gateway: Ways['gate'] = null;
  for (const l of lots) {
    const neighbour = (side: 'west' | 'east') => { const p = at(l, sideLocal(l, side, sideLen(l, side) / 2, 0.3)); return tops.find((q) => q.quad !== l.quad && inside([q.quad], p.x, p.z)); };
    const [w, e] = [neighbour('west'), neighbour('east')];
    const local: Entry[] = [];
    const site: Site = {
      place: (fn) => b.at(l.o.x, 0, l.o.z, l.rot, fn),
      ground: { front: groundOf(l, 'front'), back: groundOf(l, 'back'), west: groundOf(l, 'west'), east: groundOf(l, 'east') },
      west: w, east: e, mural: false, apron: l.apron,
      urban: {
        hip: { west: !w, east: !e }, street: { west: isStreet(l, 'west'), east: isStreet(l, 'east') }, passage: l.passage, entries: local,
        taper: { left: l.left, right: l.right },
        open: (side, v, y) => { const p = at(l, sideLocal(l, side, v, 0.45)); return !tops.some((q) => q.quad !== l.quad && inside([q.quad], p.x, p.z) && y < q.ridge + 0.3); },
      },
    };
    b.tag = buildings.length + 1;
    buildings.push({ id: b.tag, type: 'dům', name: l.spec.title || (l.spec.kind === 'casa' ? 'Obytný dům' : 'Palazzo'), zone: l.zone });
    buildHouse(b, l.placed!, site, rng, lights);
    b.tag = 0;
    if (l.passage && local[0]) gateway = { at: (u, v) => at(l, [u, v]), u: local[0].u, out: local[0].out, depth: l.spec.depth, floor: l.placed!.floorY };
    for (const q of local) entries.push({ probes: [-0.5, -0.25, 0, 0.25, 0.5].map((k) => { const p = at(l, [q.u + k * q.width, q.out + 0.2]); return [p.x, p.z] as const; }), y: q.y, floor: l.placed!.floorY, label: `${l.zone} ${l.spec.index}` });
  }
  const ce: Entry[] = [];
  b.tag = buildings.length + 1;
  buildings.push({ id: b.tag, type: 'kostel', name: 'Kostel', zone: 'náměstí' });
  b.venue = 'kostel';
  b.at(co.x, 0, co.z, Math.atan2(-bis.x, -bis.z), () => buildChurch(b, church, cg, lights, ce, rng.fork('kostel')));
  b.tag = 0;
  b.venue = '';
  for (const q of ce) { const p = pt(q.u, -(q.out + 0.2)); entries.push({ probes: [[p.x, p.z]], y: q.y, floor: cf, label: 'kostel' }); }

  let base = Infinity;
  for (let k = 0; k <= 40; k++) for (const p of [[B.x0 + ((B.x1 - B.x0) * k) / 40, B.z1], [B.x0 + ((B.x1 - B.x0) * k) / 40, B.z0], [B.x0, B.z0 + ((B.z1 - B.z0) * k) / 40], [B.x1, B.z0 + ((B.z1 - B.z0) * k) / 40]] as const) base = Math.min(base, G(p[0], p[1]));
  ground.build(b, [...houses, churchQuad].map((q) => offset([q], -0.15)[0]!).filter(Boolean), base - 5);
  furnish();

  const spread = (p: V2) => { const h: number[] = []; for (let k = 0; k < 8; k++) h.push(G(p.x + Math.cos(k * 0.785) * 1.8, p.z + Math.sin(k * 0.785) * 1.8)); h.push(G(p.x, p.z)); return h; };
  const slope = (a: Axis) => { let m = 0; for (let s = 0; s < a.length; s += 0.25) { const p = a.at(s); if (inBounds(p, 0)) m = Math.max(m, Math.abs(a.height(s + 0.25) - a.height(s)) / 0.25); } return m; };
  return {
    net, row: lots.map((l) => l.placed!), lots: lots.map((l) => ({ ...l, rect: { x0: 0, x1: 0, z0: 0, z1: 0 } })) as unknown as District['lots'],
    ground: ground as unknown as District['ground'], entries,
    crossings: [{ name: 'Via Curva × Via Obliqua', heights: spread({ x: 0, z: 0 }) }, { name: 'Via Obliqua × Via del Clivo', heights: spread(obl.at(t1)) }, { name: 'Via Curva × Via del Clivo', heights: spread(via.at(t2)) }],
    slopes: { 'Via Curva': slope(via), 'Via Obliqua': slope(obl), 'Via del Clivo': slope(clivo), 'převýšení (m)': top + 1.5 },
    centre: new THREE.Vector3(3, 1.6, -4), shadowRadius: 74,
    ways: { stair, fountain: fountainAt, plaza, loop: { via, obl, clivo, a: cross.a, b: cross.b, t1, t2 }, parked, gate: gateway, church: churchQuad },
    buildings,
  };

  // ── Vybavení ─────────────────────────────────────────────────
  function furnish(): void {
    const f = rng.fork('vybaveni');
    const solid = [...offset(houses, 0.01), churchQuad];
    const Y = (p: V2) => ground.height(p.x, p.z);
    const clear = (p: V2, m: number) => inBounds(p, 0.8 + m) && !boolean('intersection', solid, [[{ x: p.x - m, z: p.z - m }, { x: p.x + m, z: p.z - m }, { x: p.x + m, z: p.z + m }, { x: p.x - m, z: p.z + m }]]).length;
    // Lampy na chodníku u obrubníku, střídavě po stranách a mimo křižovatky
    for (const [a, from, to, step] of [[via, 22, via.length - 22, 17], [obl, 22, obl.length - 20, 17], [clivo, 12, clivo.length - 10, 15]] as const) {
      let k = 0;
      for (let s = from; s < to; s += step) {
        const sg = k++ % 2 ? 1 : -1;
        const p = a.at(s, sg * (a.hw + 0.45));
        if (inBounds(p, 1) && ground.at(p.x, p.z).name === 'chodník') lamp(b, p.x, Y(p), p.z, lights);
      }
    }
    const colours = f.shuffle([0x3b2f2b, 0x4a2a2a, 0x2f3f3a, 0x33394a, 0x5a5546]);
    const car = (a: Axis, s: number, sg: number) => {
      const p = a.at(s, sg * (a.hw - 1));
      const rot = Math.atan2(-p.nx, -p.nz);
      const ux = Math.cos(rot), uz = -Math.sin(rot);
      const h1 = Y({ x: p.x + ux * 1.15, z: p.z + uz * 1.15 }), h0 = Y({ x: p.x - ux * 1.15, z: p.z - uz * 1.15 });
      const c = colours.pop()!;
      parked.push({ axis: a, s, side: sg });
      b.at(p.x, (h0 + h1) / 2, p.z, rot, () => b.at(0, 0, 0, 0, () => carBody(b, c), Math.atan2(h1 - h0, 2.3)));
    };
    car(via, cross.a - f.range(22, 27), -1);
    car(obl, cross.b + f.range(19, 24), -1);
    car(clivo, clivo.length * f.range(0.45, 0.6), 1);

    const fc = { x: tip.x + bis.x * plazaD * 0.5, z: tip.z + bis.z * plazaD * 0.5 };
    fountainAt = fc;
    fountain(b, fc.x, Y(fc), fc.z);
    for (const k of [-1, 1]) {
      const p = { x: cc.x + cu.x * k * 7.4 - bis.x * 3.4, z: cc.z + cu.z * k * 7.4 - bis.z * 3.4 };
      if (inside([plaza], p.x, p.z) && clear(p, 1.6)) stall(b, p.x, Y(p), p.z, 0, f);
      const q = { x: fc.x + cu.x * k * 4.4, z: fc.z + cu.z * k * 4.4 };
      if (inside([plaza], q.x, q.z) && clear(q, 1)) bench(b, q.x, { walk: (x: number) => Y({ x, z: q.z }) }, q.z);
    }
    if (yard) {
      const { y, ring: c } = yard;
      const m = { x: c.reduce((x, p) => x + p.x, 0) / c.length, z: c.reduce((x, p) => x + p.z, 0) / c.length };
      const edge = offset([c], -1.1);
      for (let i = 0, n = 0; i < 80 && n < 9; i++) {
        const p = { x: m.x + f.range(-7, 7), z: m.z + f.range(-6, 6) };
        if (inside([c], p.x, p.z) && !inside(edge, p.x, p.z) && clear(p, 0.4) && ground.at(p.x, p.z).name === 'dvůr') { pot(b, p.x, y, p.z, f.range(0.8, 1.4), f); n++; }
      }
      if (clear(m, 2)) laundry(b, [m.x - 2, y + 2.6, m.z], [m.x + 2, y + 2.6, m.z], f);
    }
    const done: V2[] = [];
    const scatter = (n: number, ok: (p: V2) => boolean, gap: number, m: number, fn: (p: V2) => void) => {
      for (let i = 0, c = 0; i < n * 14 && c < n; i++) {
        const p = { x: f.range(B.x0 + 1.5, B.x1 - 1.5), z: f.range(B.z0 + 1.5, B.z1 - 1.5) };
        if (ok(p) && ground.at(p.x, p.z).kind === 'grass' && clear(p, m) && done.every((q) => Math.hypot(q.x - p.x, q.z - p.z) > gap) && !onWalk({ x: p.x + 1.2, z: p.z }) && !onWalk({ x: p.x - 1.2, z: p.z })) { done.push(p); c++; fn(p); }
      }
    };
    const north = (p: V2) => p.z < -18;
    scatter(16, (p) => p.z > 8, 4.4, 1.6, (p) => olive(b, p.x, Y(p) - 0.1, p.z, f.range(2.1, 2.9), f));
    scatter(11, (p) => north(p) && G(p.x, p.z) > 3.5, 4.2, 1.2, (p) => cypress(b, p.x, Y(p) - 0.15, p.z, f.range(6, 9), f));
    scatter(9, north, 4.4, 1.8, (p) => olive(b, p.x, Y(p) - 0.1, p.z, f.range(2.4, 3.2), f));
    scatter(20, () => true, 2.4, 0.9, (p) => { const s = f.range(0.4, 0.8); foliage(b, [p.x, Y(p) + s * 0.45, p.z], [s, s * 0.75, s], 130, 0.1, GREENS, f); });
  }
}

/** Bod u stěny domu v jeho soustavě: v je poloha podél stěny, gap vzdálenost ven. */
function sideLocal(l: Lot, side: Side, v: number, gap: number): readonly [number, number] {
  const W = l.spec.width, D = l.spec.depth;
  if (side === 'front') return [v, gap];
  if (side === 'back') return [v, -D - gap];
  if (side === 'west') { const L = Math.hypot(D, l.left); return [(l.left * v) / L - (D / L) * gap, (-D * v) / L - (l.left / L) * gap]; }
  const dx = l.right - W, L = Math.hypot(D, dx);
  return [W + (dx * v) / L + (D / L) * gap, (-D * v) / L + (dx / L) * gap];
}

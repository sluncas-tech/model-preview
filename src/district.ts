import * as THREE from 'three';
import { Builder, type P2 } from './builder';
import { GREENS, awning, flowerBox, foliage, pot, sign } from './facade';
import { Ground, Profile, type Rect, type Region } from './ground';
import { WALLS, buildHouse, rollSpec, type Entry, type HouseSpec, type Kind, type Lights, type Placed, type Side, type Site } from './house';
import { buildChurch, type ChurchSpec } from './church';
import type { Rng } from './rng';
import { laundry } from './roof';
import { barrel, bench, carBody, cypress, lamp, olive } from './street';
import { range } from './terrain';

/**
 * Malá čtvrť ve svahu. Plán je ortogonální, výškově ale členitý:
 *
 *   Via Alta   ── východ–západ, horní, vlastní podélný profil
 *   Salita     ── sever–jih, stoupá podél vlastní osy, s Via Bassa tvoří křižovatku
 *   Gradonata  ── sever–jih, stupňovitá ulička na východě
 *   Via Bassa  ── východ–západ, dolní
 *
 * Mezi ulicemi leží náměstí se schodištěm (západ) a blok s dvorem (východ).
 */
type Dir = 'S' | 'E' | 'N' | 'W';
const ROT: Record<Dir, number> = { S: 0, E: Math.PI / 2, N: Math.PI, W: -Math.PI / 2 };

interface Lot {
  spec: HouseSpec; dir: Dir; ox: number; oz: number; rect: Rect; zone: string;
  hip: { west: boolean; east: boolean }; street: { west: boolean; east: boolean };
  apron: number; passage: boolean;
  placed?: Placed;
}

export interface District {
  row: Placed[]; lots: Lot[]; ground: Ground; entries: { probes: P2[]; y: number; floor: number; label: string }[];
  crossings: { name: string; heights: number[] }[]; slopes: Record<string, number>; centre: THREE.Vector3; shadowRadius: number;
}

const SIDEWALK = 0.14;
const SLAB = 0xbdb39f;
const STONE = 0xb0a48c;
const COPING = 0xcdc2ab;
const GRASS = 0x767f4c;
const smooth = (a: number, b: number, t: number) => { const k = Math.min(1, Math.max(0, (t - a) / (b - a))); return k * k * (3 - 2 * k); };

/** Bod v soustavě domu (u podél průčelí, out ven z průčelí) na světové X, Z. */
function toWorld(l: Pick<Lot, 'dir' | 'ox' | 'oz'>, u: number, out: number): P2 {
  switch (l.dir) {
    case 'S': return [l.ox + u, l.oz + out];
    case 'N': return [l.ox - u, l.oz - out];
    case 'E': return [l.ox + out, l.oz - u];
    case 'W': return [l.ox - out, l.oz + u];
  }
}
function sidePoint(l: Lot, side: Side, v: number, gap: number): P2 {
  const { width: W, depth: D } = l.spec;
  if (side === 'front') return toWorld(l, v, gap);
  if (side === 'back') return toWorld(l, v, -D - gap);
  return toWorld(l, side === 'west' ? -gap : W + gap, -v);
}

/** Rozdělí délku na n nestejných parcel se součtem přesně len. */
function split(len: number, n: number, r: Rng): number[] {
  const w = Array.from({ length: n }, () => r.range(0.84, 1.16));
  const s = w.reduce((a, c) => a + c, 0);
  const out = w.map((v) => Math.round(((v * len) / s) * 10) / 10);
  out[n - 1] = len - out.slice(0, -1).reduce((a, c) => a + c, 0);
  return out;
}

const TITLES: Partial<Record<Kind, readonly string[]>> = {
  negozio: ['ALIMENTARI', 'PANIFICIO', 'FRUTTA E VERDURA', 'SALUMERIA', 'DROGHERIA', 'FERRAMENTA', 'MERCERIA', 'LIBRERIA'],
  bottega: ['BARBIERE', 'SARTORIA', 'CALZOLAIO', 'OROLOGERIA', 'TABACCHI', 'FARMACIA', 'TIPOGRAFIA'],
  trattoria: ['TRATTORIA DA ROSA', 'OSTERIA DEL COLLE', 'TRATTORIA BELVEDERE', 'VINI E CUCINA'],
  palazzo: ['PENSIONE AURORA', 'PENSIONE MIRAMONTI', 'ALBERGO ITALIA'],
};

export function buildDistrict(b: Builder, rng: Rng, lights: Lights): District {
  // ── Prostorové parametry ─────────────────────────────────────
  const r = rng.fork('plan');
  const plazaW = r.range(18.5, 23);
  const eastRow = r.range(8.6, 9.6);
  const alleyW = r.range(2.6, 3.4);
  const plazaD = r.range(11.6, 13.4);
  const upperFlight = r.range(5.4, 6.2);
  const pairD = Math.round(r.range(8.8, 10) * 10) / 10;
  const blockD = plazaD + upperFlight + alleyW + pairD;
  const blockW = r.range(28.5, 34);
  const drop = r.range(4.3, 5.3);
  const sal = { road: 4.6, w: 1.8 };
  const bassa = { road: 5.2, n: 2.6, s: 2.0 };
  const alta = { road: 4.8, n: 2.5, s: 2.0 };
  const laneW = r.range(3.8, 4.8);
  const pairW = r.range(16.5, 19.5);
  const mirrorPassage = r.chance(0.5);
  const stairShift = r.range(-0.18, 0.18);

  const sx0 = 0, sx1 = sal.road + 2 * sal.w;
  const px0 = sx0 - plazaW;
  const ex0 = sx1, ex1 = ex0 + blockW;
  const lx1 = ex1 + laneW;
  const wx0 = px0 - pairW;
  const aS = 0, aN = -(alta.road + alta.n + alta.s);
  const bN = blockD, bS = blockD + bassa.road + bassa.n + bassa.s;
  const B: Rect = { x0: wx0 - 3.5, x1: lx1 + 6, z0: aN - 18, z1: bS + 19 };

  // Podélné profily: v pásech příčných ulic a náměstí je sklon nulový.
  const sl = [r.range(0.05, 0.075), r.range(0.045, 0.07), r.range(0.04, 0.065), r.range(0.025, 0.05)];
  const L = new Profile([[wx0, -sl[0]!], [px0 + 1, -sl[0]!], [sx0 - 3, -sl[0]! * 0.5], [sx0, 0], [sx1, 0], [sx1 + 4, -sl[1]!], [ex1 - 4, -sl[1]!], [ex1, 0], [lx1, 0], [lx1 + 3, -0.04]], sx0, 0);
  const U = new Profile([[wx0, -sl[2]!], [px0 - 4, -sl[2]!], [px0, 0], [sx1, 0], [sx1 + 4, -sl[3]!], [ex1 - 4, -sl[3]!], [ex1, 0], [lx1, 0], [lx1 + 3, -0.03]], sx0, drop);
  const ease = 4;
  const k = 1 / (blockD - ease);
  const blend = new Profile([[aS, 0], [aS + ease, -k], [bN - ease, -k], [bN, 0]], aS, 1);
  const S = new Profile([[bS, 0], [bS + 4, -0.11], [B.z1, -0.09]], bS, 0);
  const wave = r.range(0, 6.28);
  const G = (x: number, z: number): number => {
    const t = blend.at(Math.min(Math.max(z, aS), bN));
    return L.at(x) * (1 - t) + U.at(x) * t + S.at(Math.max(z, bS));
  };
  const hill = (x: number, z: number) => U.at(x) + 0.5 + 0.17 * (aN - z) + 0.25 * Math.sin(x * 0.2 + wave) * smooth(0, 6, aN - z) * Math.sin((aN - z) * 0.3);
  const lowGarden = (x: number, z: number) => L.at(x) - 2.7 - 0.08 * (z - bS) + 0.2 * Math.sin(x * 0.3 + wave) * Math.sin((z - bS) * 0.4);

  // ── Povrchy ──────────────────────────────────────────────────
  const g = new Ground(B);
  const put = (name: string, x: P2, z: P2, kind: Region['kind'], tint: number, h: Region['h'], o: Partial<Region> = {}) =>
    g.add({ name, x, z, kind, tint, h, side: 'stone', sideTint: STONE, walk: kind === 'slab' || kind === 'road' || kind === 'trim', ...o });
  const above = (d: number) => (x: number, z: number) => G(x, z) + d;
  const ALL: P2 = [B.x0, B.x1];

  put('svah', ALL, [B.z0, aN], 'grass', GRASS, hill);
  put('zahrady', ALL, [aS, bN], 'grass', GRASS, above(SIDEWALK + 0.05));
  put('jih', ALL, [bS, B.z1], 'grass', GRASS, above(SIDEWALK + 0.02));
  put('dolní zahrada', [B.x0, sx0], [bS, B.z1], 'grass', GRASS, lowGarden);
  let yard = 0;
  put('dvůr', [ex0, ex1], [aS, bN], 'slab', 0xb3a68c, () => yard);

  // Schodiště a náměstí
  const P = U.at(sx0) + SIDEWALK;
  const pz1 = aS + plazaD;
  const az0 = pz1 + upperFlight, az1 = az0 + alleyW;
  const zm = (az0 + az1) / 2;
  const alleyH = (x: number) => G(x, zm) + SIDEWALK;
  const stairHalf = r.range(2.6, 3.4);
  const stairC = px0 + plazaW * (0.5 + stairShift);
  const st: P2 = [stairC - stairHalf, stairC + stairHalf];
  const landing = alleyH(stairC);
  // Příčná cesta se k podestě plynule vyrovná.
  const pathH = (x: number) =>
    x < px0 ? alleyH(x)
      : x < st[0] ? alleyH(px0) + ((landing - alleyH(px0)) * (x - px0)) / (st[0] - px0)
        : x <= st[1] ? landing
          : landing + ((alleyH(sx0) - landing) * (x - st[1])) / (sx0 - st[1]);
  put('náměstí', [px0, sx0], [aS, pz1], 'slab', 0xc4b89f, () => P);
  // Horní stupně zahrady mezi náměstím a příčnou cestou
  const bands = 2;
  for (let i = 0; i < bands; i++) {
    const z: P2 = [pz1 + (upperFlight * i) / bands, pz1 + (upperFlight * (i + 1)) / bands];
    const y = P + ((landing - P) * (i + 0.55)) / bands;
    for (const x of [[px0, st[0]], [st[1], sx0]] as const) {
      put('terasa', x, z, 'grass', GRASS, () => y);
      put('koruna terasy', x, [z[1] - 0.32, z[1]], 'trim', COPING, () => y + 0.16, { walk: false });
    }
  }
  put('příčná cesta', [px0 - eastRow, sx0], [az0, az1], 'slab', SLAB, pathH);
  const flight = (z0: number, z1: number, top: number, bottom: number, x: P2) => {
    const n = Math.max(1, Math.round((top - bottom) / 0.165));
    for (let i = 0; i < n - 1; i++) {
      const y = top - ((top - bottom) * (i + 1)) / n;
      put('schodiště', x, [z0 + ((z1 - z0) * i) / (n - 1), z0 + ((z1 - z0) * (i + 1)) / (n - 1)], 'slab', i % 2 ? 0xc0b59f : 0xcac0aa, () => y, { side: 'slab', sideTint: 0xb5aa94 });
    }
    // Zídky po stranách sledují spád
    for (const c of [x[0] - 0.3, x[1]])
      put('zídka schodiště', [c, c + 0.3], [z0, z1], 'trim', COPING, (_, z) => top + 0.55 + ((bottom - top) * (z - z0)) / (z1 - z0), { walk: false });
  };
  // Dolní předprostor
  const lowH = (x: number) => L.at(x) + SIDEWALK;
  const lowTop = range((x) => lowH(x), st[0], st[1]).max;
  const lowN = Math.max(2, Math.round((landing - lowTop) / 0.165));
  const fz = az1 + (lowN - 1) * 0.36;
  put('předprostor', [px0, sx0], [fz, bN], 'slab', SLAB, lowH);
  for (const x of [[px0, st[0]], [st[1], sx0]] as const) {
    put('svah u schodů', x, [az1, fz], 'grass', GRASS, (q, z) => Math.max(lowH(q), pathH(q) + ((lowH(q) + 0.45 - pathH(q)) * (z - az1)) / (fz - az1)));
    put('koruna svahu', x, [fz - 0.32, fz], 'trim', COPING, (q) => lowH(q) + 0.55, { walk: false });
  }
  flight(pz1, az0, P, landing, st);
  flight(az1, fz, landing, lowTop, st);

  // Ulice: nejdřív všechny chodníky, pak obrubníky, nakonec vozovky. Křižovatka tím vznikne sama.
  const roads = [
    { x: ALL, z: [aN, aS] as P2, along: 'x', n: alta.n, s: alta.s },
    { x: ALL, z: [bN, bS] as P2, along: 'x', n: bassa.n, s: bassa.s },
    { x: [sx0, sx1] as P2, z: [aS - alta.s, B.z1] as P2, along: 'z', n: sal.w, s: sal.w },
  ] as const;
  for (const q of roads) put('chodník', q.x, q.z, 'slab', SLAB, above(SIDEWALK));
  for (const q of roads) {
    const c = 0.2;
    if (q.along === 'x') put('obrubník', q.x, [q.z[0] + q.n - c, q.z[1] - q.s + c], 'trim', 0xcfc6b3, above(SIDEWALK + 0.012), { side: 'trim', sideTint: 0xcfc6b3 });
    else put('obrubník', [q.x[0] + q.n - c, q.x[1] - q.s + c], q.z, 'trim', 0xcfc6b3, above(SIDEWALK + 0.012), { side: 'trim', sideTint: 0xcfc6b3 });
  }
  const apart = (v: number, a: number, c: number) => Math.max(a - v, v - c, 0);
  for (const q of roads) {
    const e: P2 = q.along === 'x' ? [q.z[0] + q.n, q.z[1] - q.s] : [q.x[0] + q.n, q.x[1] - q.s];
    // Klenutí vozovky mizí ke křižovatce, kde se potkají dvě roviny.
    const h = (x: number, z: number) => {
      const t = ((q.along === 'x' ? z : x) - (e[0] + e[1]) / 2) / ((e[1] - e[0]) / 2);
      const d = q.along === 'x' ? apart(x, sx0, sx1) : Math.min(apart(z, bN, bS), apart(z, aN, aS));
      return G(x, z) + 0.07 * (1 - t * t) * smooth(0, 4, d);
    };
    put('vozovka', q.along === 'x' ? q.x : e, q.along === 'x' ? e : [q.z[0], q.z[1]], 'road', 0x8d867a, h);
  }

  // Stupňovitá ulička: hrany stupňů leží na niveletě
  const laneLow = G(ex1, bN) + SIDEWALK, laneTop = G(ex1, aS) + SIDEWALK;
  const steps = Math.round((laneTop - laneLow) / 0.165);
  const zOf = (y: number) => { let [a, c] = [aS, bN]; for (let i = 0; i < 40; i++) { const m = (a + c) / 2; if (G(ex1, m) + SIDEWALK > y) a = m; else c = m; } return (a + c) / 2; };
  let prev = bN;
  for (let i = 1; i <= steps; i++) {
    const y = laneLow + ((laneTop - laneLow) * i) / steps;
    const z = i === steps ? aS : zOf(y);
    put('gradonata', [ex1, lx1], [z, prev], 'slab', i % 2 ? 0xb9ae98 : 0xc3b8a2, () => y, { side: 'trim', sideTint: 0xd0c6b0, smooth: above(SIDEWALK + (laneTop - laneLow) / steps) });
    prev = z;
  }

  // Zábradelní a zahradní zdi jako úzké pásy povrchu
  // Domy se osazují podle dlažby pod zídkou, ne podle její koruny.
  const wallStrip = (name: string, x: P2, z: P2, h: Region['h'], under: Region['h'] = above(SIDEWALK)) =>
    put(name, x, z, 'trim', COPING, h, { walk: false, smooth: under });
  wallStrip('parapet', [B.x0, sx0], [bS, bS + 0.4], (x, z) => G(x, z) + 1.0);
  wallStrip('parapet', [sx0 - 0.4, sx0], [bS, B.z1], (x, z) => G(x, z) + 1.0);
  // Hrana náměstí nad Salitou: jen kde je skok nebezpečný
  let safe = aS;
  while (safe < pz1 && P - (G(sx0, safe) + SIDEWALK) < 0.34) safe += 0.1;
  wallStrip('parapet náměstí', [sx0 - 0.35, sx0], [safe, pz1], () => P + 0.85, () => P);
  for (const x of [[px0, st[0]], [st[1], sx0]] as const) wallStrip('parapet náměstí', x, [pz1 - 0.35, pz1], () => P + 0.85, () => P);
  wallStrip('zahradní zeď', [lx1, lx1 + 0.35], [aS, bN], (x, z) => G(x, z) + 1.1);
  wallStrip('zahradní zeď', [lx1, B.x1], [bN - 0.35, bN], (x, z) => G(x, z) + 1.1);
  wallStrip('zahradní zeď', [lx1, B.x1], [aS, aS + 0.35], (x, z) => G(x, z) + 1.1);
  wallStrip('zahradní zeď', [B.x0, wx0], [bN - 0.35, bN], (x, z) => G(x, z) + 1.3);
  wallStrip('zahradní zeď', [B.x0, px0 - eastRow], [aS, aS + 0.35], (x, z) => G(x, z) + 1.3);
  wallStrip('zahradní zeď', ALL, [aN - 0.35, aN], (x) => U.at(x) + 1.35, hill);
  wallStrip('zahradní zeď', [sx1, B.x1], [bS, bS + 0.35], (x, z) => G(x, z) + 1.0);
  wallStrip('zahradní zeď', [sx1, sx1 + 0.35], [bS, B.z1], (x, z) => G(x, z) + 1.0);
  wallStrip('zakončení cesty', [px0 - eastRow - 0.35, px0 - eastRow], [az0, az1], () => alleyH(px0 - eastRow) + 1.0);

  // ── Parcely ──────────────────────────────────────────────────
  const lots: Lot[] = [];
  const used: Partial<Record<Kind, string[]>> = {};
  for (const [kind, list] of Object.entries(TITLES)) used[kind as Kind] = rng.fork(`nazvy-${kind}`).shuffle(list);
  const terraces = new Set(rng.fork('terasy').shuffle(['pár', 'náměstí', 'sever', 'salita', 'jih']).slice(0, 2));
  const terraceDone = new Set<string>();
  const lot = (zone: string, dir: Dir, ox: number, oz: number, width: number, depth: number | null, kind: Kind, maxUpper: number, o: Partial<Lot> = {}) => {
    const index = lots.length;
    const h = rng.fork(`dum-${index}`);
    const near = lots.slice(-3).map((q) => q.spec.wall);
    const wall = h.fork('barva').pick(WALLS.filter((c) => !near.includes(c)));
    const hip = o.hip ?? { west: false, east: false };
    const terrace = terraces.has(zone) && !terraceDone.has(zone) && !hip.west && !hip.east && !o.passage;
    if (terrace) terraceDone.add(zone);
    const spec = rollSpec(h, { index, kind, x0: 0, wall, terrace, width });
    if (depth !== null) spec.depth = depth;
    spec.floors = spec.floors.slice(0, maxUpper);
    spec.title = used[kind]?.pop() ?? '';
    if (o.passage) { spec.title = ''; spec.ivy = false; }
    if (o.street?.west || o.street?.east) spec.quoins = true;
    const l: Lot = { spec, dir, ox, oz, zone, hip, street: { west: false, east: false }, apron: 2, passage: false, rect: { x0: 0, x1: 0, z0: 0, z1: 0 }, ...o };
    const a = toWorld(l, 0, 0);
    const c = toWorld(l, width, -spec.depth);
    l.rect = { x0: Math.min(a[0], c[0]), x1: Math.max(a[0], c[0]), z0: Math.min(a[1], c[1]), z1: Math.max(a[1], c[1]) };
    lots.push(l);
    return l;
  };
  const kr = rng.fork('funkce');

  // Západ: dvojice na Via Bassa a řada otevřená k náměstí
  const pw = split(pairW, 2, r);
  const pk = kr.shuffle<Kind>(['bottega', 'negozio']);
  lot('pár', 'S', wx0, bN, pw[0]!, pairD, pk[0]!, 2, { hip: { west: true, east: false }, apron: bassa.n });
  lot('pár', 'S', wx0 + pw[0]!, bN, pw[1]!, pairD, pk[1]!, 2, { hip: { west: false, east: true }, street: { west: false, east: true }, apron: bassa.n });
  // Vstup do hostince musí celý ležet na náměstí, ne až nad terasami pod ním.
  const inn = upperFlight + r.range(3.7, 4.3);
  const er = [inn, az0 - aS - inn];
  lot('náměstí', 'E', px0, az0, er[0]!, eastRow, 'trattoria', 2, { hip: { west: true, east: false }, street: { west: true, east: false }, apron: 6 });
  lot('náměstí', 'E', px0, az0 - er[0]!, er[1]!, eastRow, kr.pick<Kind>(['palazzo', 'casa']), 3, { hip: { west: false, east: true }, street: { west: false, east: true }, apron: 6 });

  // Blok s dvorem: tři domy na sever, tři na jih, po dvou do stoupajících ulic
  const nw = split(blockW, 3, r);
  const nk = kr.shuffle<Kind>(['casa', 'negozio', 'casa']);
  const dN = r.range(8.4, 9.2), dS = r.range(8.6, 9.4);
  lot('blok sever', 'N', ex1, aS, nw[0]!, dN, nk[0]!, 2, { hip: { west: true, east: false }, street: { west: true, east: false } });
  lot('blok sever', 'N', ex1 - nw[0]!, aS, nw[1]!, null, nk[1]!, 2);
  lot('blok sever', 'N', ex1 - nw[0]! - nw[1]!, aS, nw[2]!, dN, nk[2]!, 2, { hip: { west: false, east: true }, street: { west: false, east: true } });
  const sw = split(blockW, 3, r);
  const sk = kr.shuffle<Kind>(['negozio', 'bottega', 'palazzo']);
  lot('blok jih', 'S', ex0, bN, sw[0]!, dS, sk[0]!, 2, { hip: { west: true, east: false }, street: { west: true, east: false }, apron: bassa.n });
  lot('blok jih', 'S', ex0 + sw[0]!, bN, sw[1]!, null, sk[1]!, 2, { apron: bassa.n });
  lot('blok jih', 'S', ex0 + sw[0]! + sw[1]!, bN, sw[2]!, dS, sk[2]!, 2, { hip: { west: false, east: true }, street: { west: false, east: true }, apron: bassa.n });
  const midLen = blockD - dN - dS;
  const mw = split(midLen, 2, r), me = split(midLen, 2, r);
  const wk = kr.shuffle<Kind>(['casa', 'bottega']);
  const wingD = Math.min(8.4, blockW * 0.28);
  lot('salita', 'W', ex0, aS + dN, mw[0]!, wingD, wk[0]!, 2);
  lot('salita', 'W', ex0, aS + dN + mw[0]!, mw[1]!, wingD, wk[1]!, 2);
  lot('gradonata', 'E', ex1, bN - dS, me[0]!, wingD, 'casa', 1, { passage: !mirrorPassage });
  lot('gradonata', 'E', ex1, bN - dS - me[0]!, me[1]!, wingD, 'casa', 1, { passage: mirrorPassage });

  // Horní řada s kostelem proti náměstí
  const cw = r.range(9.6, 11);
  const cx0 = px0 + (plazaW - cw) * r.range(0.35, 0.65);
  const leftLen = cx0 - (wx0 - 1);
  const lw = split(leftLen, Math.max(2, Math.round(leftLen / 11)), r);
  const nKinds = kr.shuffle<Kind>(['casa', 'palazzo', 'negozio', 'bottega', 'casa', 'casa', 'bottega']);
  let x = wx0 - 1;
  lw.forEach((w, i) => { lot('sever', 'S', x, aN, w, null, nKinds.pop()!, 2, { hip: { west: i === 0, east: false }, apron: alta.n }); x += w; });
  const rightLen = lx1 - (cx0 + cw);
  const rw = split(rightLen, Math.round(rightLen / 11.4), r);
  x = cx0 + cw;
  rw.forEach((w, i) => { lot('sever', 'S', x, aN, w, null, nKinds.pop() ?? 'casa', 2, { hip: { west: false, east: i === rw.length - 1 }, apron: alta.n }); x += w; });

  // Jižní strana Via Bassa: nízká, aby neskryla ulici
  const sLen = blockW * r.range(0.72, 0.92);
  const jw = split(sLen, 3, r);
  x = sx1 + sLen;
  jw.reverse().forEach((w, i) => {
    lot('jih', 'N', x, bS, w, i === 1 ? null : 8.4, i === 1 ? 'bottega' : 'casa', 1, { hip: { west: i === 0, east: i === 2 }, street: { west: false, east: i === 2 } });
    x -= w;
  });

  // ── Osazení ──────────────────────────────────────────────────
  const groundOf = (l: Lot, side: Side) => (v: number) => { const [wx, wz] = sidePoint(l, side, v, 0.35); return g.level(wx, wz); };
  const touch = (a: Rect, c: Rect) => {
    const ox = Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0);
    const oz = Math.min(a.z1, c.z1) - Math.max(a.z0, c.z0);
    return (ox > -0.02 && oz > 0.3) || (oz > -0.02 && ox > 0.3);
  };
  for (const l of lots) {
    const s = l.spec;
    const front = range(groundOf(l, 'front'), 0, s.width);
    let floorY = front.max + 0.17;
    // Boční uliční chodník stoupající podél domu nesmí zasypat přízemí víc než po parapet.
    if (l.street.west || l.street.east) floorY = Math.max(floorY, range(groundOf(l, l.street.west ? 'west' : 'east'), 0, s.depth).max - 2.4);
    const body = s.ground + s.floors.reduce((a, c) => a + c, 0);
    const near = lots.filter((q) => q.placed && touch(q.rect, l.rect)).map((q) => q.placed!.eave);
    for (let i = 0; i < 12 && near.some((e) => Math.abs(floorY + body + s.attic - e) < 0.75); i++) s.attic += 0.2;
    const eave = floorY + body + s.attic;
    l.placed = { spec: s, floorY, eave, ridge: eave + (s.roof === 'sedlová' ? (s.depth / 2) * s.pitch : 1.04) };
    if (l.passage) yard = floorY;
  }
  const cf = range((q) => g.level(q, aN + 0.35), cx0, cx0 + cw).max + 0.5;
  const cEave = cf + r.range(8.2, 9.2);
  const church: ChurchSpec = {
    x0: cx0, width: cw, depth: 15.5, front: aN, floorY: cf, eave: cEave, ridge: cEave + cw * 0.21, tower: cEave + r.range(9, 11.5),
    deep: range((q) => g.level(q, aN + 0.35), cx0, cx0 + cw).min - 0.8, wall: r.pick([0xdccfb2, 0xd9b98e, 0xd3bfa6]),
  };
  const churchRect: Rect = { x0: cx0, x1: cx0 + cw, z0: aN - church.depth, z1: aN };

  // ── Stavba ───────────────────────────────────────────────────
  const tops = [...lots.map((l) => ({ rect: l.rect, eave: l.placed!.eave, ridge: l.placed!.ridge })), { rect: churchRect, eave: church.eave, ridge: church.ridge }];
  const inside = (c: Rect, px: number, pz: number, m = 0.05) => px > c.x0 - m && px < c.x1 + m && pz > c.z0 - m && pz < c.z1 + m;
  const neighbour = (l: Lot, side: Side) => {
    const [px, pz] = sidePoint(l, side, l.spec.depth / 2, 0.4);
    return tops.find((q) => q.rect !== l.rect && inside(q.rect, px, pz));
  };
  // Reklamní malba na největším odkrytém štítu obráceném k východu
  let mural: Lot | null = null;
  let bestGap = 1.5;
  for (const l of lots) {
    const e = l.dir === 'S' ? neighbour(l, 'east') : undefined;
    const gap = e ? l.placed!.eave - e.ridge : 0;
    if (gap > bestGap) { bestGap = gap; mural = l; }
  }
  const entries: District['entries'] = [];
  for (const l of lots) {
    const p = l.placed!;
    const local: Entry[] = [];
    const site: Site = {
      place: (fn) => b.at(l.ox, 0, l.oz, ROT[l.dir], fn),
      ground: { front: groundOf(l, 'front'), back: groundOf(l, 'back'), west: groundOf(l, 'west'), east: groundOf(l, 'east') },
      west: neighbour(l, 'west'), east: neighbour(l, 'east'), mural: mural === l, apron: l.apron,
      urban: {
        hip: l.hip, street: l.street, passage: l.passage, entries: local,
        open: (side, v, y) => {
          const [px, pz] = sidePoint(l, side, v, 0.45);
          return !tops.some((q) => q.rect !== l.rect && inside(q.rect, px, pz) && y < q.ridge + 0.3);
        },
      },
    };
    buildHouse(b, p, site, rng, lights);
    for (const e of local) entries.push({ probes: [-0.5, -0.25, 0, 0.25, 0.5].map((q) => toWorld(l, e.u + q * e.width, e.out + 0.2)), y: e.y, floor: p.floorY, label: `${l.zone} ${l.spec.index}` });
  }
  const ce: Entry[] = [];
  buildChurch(b, church, (u) => g.level(cx0 + u, aN + 0.35), lights, ce, rng.fork('kostel'));
  for (const e of ce) entries.push({ probes: [[cx0 + e.u, aN + e.out + 0.2]], y: e.y, floor: cf, label: 'kostel' });
  const base = Math.min(lowGarden(B.x0, B.z1), lowGarden(sx0, B.z1), G(B.x1, B.z1)) - 2.6;
  g.build(b, tops.map((q) => q.rect), base);

  furnish();

  const crossing = (name: string, z: P2) => ({ name, heights: [[sx0, z[0]], [sx1, z[0]], [sx0, z[1]], [sx1, z[1]], [(sx0 + sx1) / 2, (z[0] + z[1]) / 2]].map(([a, c]) => G(a!, c!)) });
  const maxSlope = (f: (t: number) => number, a: number, c: number) => { let m = 0; for (let t = a; t < c; t += 0.25) m = Math.max(m, Math.abs(f(t + 0.25) - f(t)) / 0.25); return m; };
  return {
    row: lots.map((l) => l.placed!), lots, ground: g, entries,
    crossings: [crossing('Via Bassa × Salita', [bN, bS]), crossing('Via Alta × Salita', [aN, aS])],
    slopes: {
      'Salita': maxSlope((z) => G(sx0, z), aS, bN), 'Via Bassa': maxSlope((q) => L.at(q), B.x0, B.x1), 'Via Alta': maxSlope((q) => U.at(q), B.x0, B.x1),
      'převýšení Sality (m)': drop,
    },
    centre: new THREE.Vector3((sx0 + sx1) / 2 - 1, L.at(sx0) + 3.2, bN - 7), shadowRadius: 66,
  };

  // ── Vybavení ─────────────────────────────────────────────────
  function furnish(): void {
    const f = rng.fork('vybaveni');
    const taken = tops.map((q) => q.rect);
    const clear = (px: number, pz: number, m: number) => taken.every((c) => !inside(c, px, pz, m));
    const Y = (px: number, pz: number) => g.height(px, pz);
    const street = (px: number, pz: number) => lamp(b, px, Y(px, pz), pz, lights);

    // Lampy mimo křižovatky
    for (const q of [wx0 + 5, px0 + plazaW * 0.35, ex0 + blockW * 0.3, ex0 + blockW * 0.78]) street(q, bS - bassa.s + 0.45);
    for (const q of [wx0 + 7, ex0 + blockW * 0.45]) street(q, aS - alta.s + 0.45);
    for (const q of [aS + blockD * 0.36, aS + blockD * 0.74]) street(sx0 + sal.w - 0.45, q);
    street(Math.min(px0 + 3.3, st[0] - 0.5), pz1 - 1.2);
    street(sx0 - 1.3, pz1 - 1.2);

    // Vozy ve skutečném sklonu, na Salitě podél stoupání
    const colours = f.shuffle([0x3b2f2b, 0x4a2a2a, 0x2f3f3a, 0x33394a, 0x5a5546]);
    const car = (cx: number, cz: number, rot: number) => {
      const d = 1.15;
      const [ux, uz] = [Math.cos(rot), -Math.sin(rot)];
      const front = Y(cx + ux * d, cz + uz * d), back = Y(cx - ux * d, cz - uz * d);
      const c = colours.pop()!;
      b.at(cx, (front + back) / 2, cz, rot, () => b.at(0, 0, 0, 0, () => carBody(b, c), Math.atan2(front - back, 2 * d)));
    };
    car(ex0 + blockW * f.range(0.4, 0.62), bS - bassa.s - 1.0, 0);
    car(sx1 - sal.w - 1.0, aS + blockD * f.range(0.42, 0.58), Math.PI / 2);
    car(wx0 + pairW * f.range(0.3, 0.6), aN + alta.n + 1.0, Math.PI);

    // Kašna na náměstí nebo na dolním předprostoru
    const fx = f.chance(0.5) ? stairC : px0 + plazaW * 0.55;
    fountain(fx, aS + plazaD * 0.42);
    const stalls: P2[] = [[sx0 - 4.3, aS + 3.0], [sx0 - 4.3, aS + 7.0]];
    for (const [qx, qz] of stalls) if (Math.abs(qx - fx) > 3.6) stall(qx, qz);
    for (const q of [st[0] - 1.6, st[1] + 1.6]) if (q > px0 + 3.6 && q < sx0 - 1.5) seat(q, pz1 - 1.1);
    seat(px0 + plazaW * 0.3, fz + 1.2);
    for (const q of [st[0] - 0.15, st[1] + 0.15]) {
      pot(b, q, P + 0.85, pz1 - 0.18, 0.95, f, true);
    }
    for (const q of [px0 + 0.9]) if (clear(q, bN - 1.0, 0.6)) pot(b, q, Y(q, bN - 1.0), bN - 1.0, 1.4, f);

    // Zeleň na terasách kolem schodiště
    // (u hostince začíná až za jeho předzahrádkou)
    for (const [a, c] of [[px0 + 2.4, st[0] - 0.3], [st[1] + 0.3, sx0]] as const) {
      const w = c - a;
      const m = (a + c) / 2;
      if (w > 2.2) {
        const z1 = pz1 + upperFlight * 0.24;
        cypress(b, m, Y(m, z1) - 0.1, z1, f.range(4.2, 5.4), f);
        const z2 = pz1 + upperFlight * 0.72;
        for (const dx of [-0.28, 0.28]) shrub(m + w * dx, z2, f.range(0.45, 0.65));
        for (const dx of [-0.3, 0, 0.3]) shrub(m + w * dx, (az1 + fz) / 2, f.range(0.3, 0.45));
      }
      for (const z of [pz1 + upperFlight / 2 - 0.16, pz1 + upperFlight - 0.16]) {
        for (let q = a + 0.8; q < c - 0.6; q += 1.5) if (f.chance(0.6)) b.at(q, Y(q, z), z - 0.1, 0, () => flowerBox(b, 0, 0, 0.9, f));
      }
    }

    // Podpěrný oblouk přes příčnou uličku
    const ax = px0 - eastRow * f.range(0.35, 0.6);
    const ay = alleyH(ax) + 3.0;
    const half = alleyW / 2;
    const under: P2[] = Array.from({ length: 13 }, (_, i): P2 => [zm - Math.cos((i / 12) * Math.PI) * half, ay + Math.sin((i / 12) * Math.PI) * half * 0.7]);
    b.prismZY('stone', [[az0, ay + half * 0.7 + 0.5], ...under, [az1, ay + half * 0.7 + 0.5]], ax - 0.35, ax + 0.35, STONE);
    b.box('trim', [ax - 0.42, ax + 0.42], [ay + half * 0.7 + 0.5, ay + half * 0.7 + 0.6], [az0, az1], COPING);

    // Dvůr: studna, prádlo, citrusy
    const yx0 = ex0 + wingD, yx1 = ex1 - wingD;
    const yz0 = aS + Math.max(dN, lots.find((l) => l.zone === 'blok sever' && l.spec.index % 3 === 2)?.spec.depth ?? dN) + 0.2;
    const yz1 = bN - 9.9;
    const well: P2 = [yx0 + (yx1 - yx0) * 0.36, (yz0 + yz1) / 2 + 1];
    b.rod('stone', [well[0], yard - 0.1, well[1]], [well[0], yard + 0.8, well[1]], 0.85, 0.82, 0xb7ab94, 14);
    b.rod('glass', [well[0], yard + 0.8, well[1]], [well[0], yard + 0.81, well[1]], 0.6, 0.6, 0x10161a, 14);
    for (const s of [-1, 1]) b.rod('iron', [well[0] + s * 0.72, yard + 0.7, well[1]], [well[0], yard + 2.3, well[1]], 0.025, 0.025, 0x2b2925, 6);
    for (let i = 0; i < 2; i++) {
      const lz = yz0 + (yz1 - yz0) * (0.3 + 0.4 * i);
      laundry(b, [yx0 + 0.1, yard + 4.4 + i * 0.5, lz], [yx1 - 0.1, yard + 4.4 + i * 0.5, lz], f);
    }
    for (let i = 0; i < 7; i++) {
      const [qx, qz] = [f.range(yx0 + 0.7, yx1 - 0.7), f.chance(0.5) ? yz1 - 0.4 : yz0 + 0.6];
      if (clear(qx, qz, 0.35) && Math.hypot(qx - well[0], qz - well[1]) > 1.6) pot(b, qx, yard, qz, f.range(0.9, 1.5), f);
    }
    const lemon: P2 = [yx1 - 2.2, (yz0 + yz1) / 2];
    if (clear(lemon[0], lemon[1], 1)) tree(lemon[0], lemon[1], 3.0, [0x5f7a35, 0x6f8a3f, 0xd9b52c, 0x54702f]);

    // Zahrady
    const scatter = (n: number, xr: P2, zr: P2, gap: number, fn: (px: number, pz: number) => void) => {
      const done: P2[] = [];
      for (let i = 0; i < n * 9 && done.length < n; i++) {
        const q: P2 = [f.range(xr[0], xr[1]), f.range(zr[0], zr[1])];
        if (clear(q[0], q[1], 1.9) && g.at(q[0], q[1]).kind === 'grass' && done.every((d) => Math.hypot(d[0] - q[0], d[1] - q[1]) > gap)) { done.push(q); fn(q[0], q[1]); }
      }
    };
    const plant = (px: number, pz: number) => olive(b, px, Y(px, pz) - 0.1, pz, f.range(2.2, 3), f);
    scatter(8, [B.x0 + 2, sx0 - 2.5], [bS + 4, B.z1 - 2], 4.3, plant);
    scatter(4, [B.x0 + 2, px0 - eastRow - 1.5], [aS + 2, bN - pairD - 1.5], 3.8, plant);
    scatter(4, [sx1 + 2, B.x1 - 2], [bS + 11, B.z1 - 2], 4.2, plant);
    scatter(7, [B.x0 + 2, B.x1 - 2], [B.z0 + 2, aN - 11], 5, plant);
    scatter(9, [B.x0 + 1.5, B.x1 - 1.5], [B.z0 + 1.5, aN - 10.5], 4.5, (px, pz) => cypress(b, px, Y(px, pz) - 0.15, pz, f.range(6.5, 9.5), f));
    scatter(7, [lx1 + 1, B.x1 - 0.8], [aS + 1, bN - 1], 2.2, (px, pz) => shrub(px, pz, f.range(0.4, 0.75)));
    // Vinice na dolní zahradě
    for (const vz of [bS + 2.4, bS + 3.9]) {
      for (let q = B.x0 + 1; q < sx0 - 1.6; q += 1.15) {
        const y = Y(q, vz);
        b.box('timber', [q - 0.025, q + 0.025], [y - 0.2, y + 1.25], [vz - 0.025, vz + 0.025], 0x6b5540);
        foliage(b, [q + 0.5, Y(q + 0.5, vz) + 0.85, vz], [0.58, 0.33, 0.2], 55, 0.1, [0x71813c, 0x7f8f45, 0x5f7034], f);
      }
    }
    // Sudy u hostince
    const by = pz1 - 0.9;
    if (st[0] - px0 > 4.6) barrel(b, px0 + 4.2, P - 0.02, by);
    // Plakáty na zdi Via Bassa
    const wx = lx1 + 1.4;
    sign(b, ['GRAN', 'CIRCO'], wx, Y(wx, bN + 0.2) + 0.5, 0.56, 0.72, bN + 0.012, { bg: '#d8c08a', fg: '#8e2f25', border: '#8e2f25' });

    function shrub(px: number, pz: number, s: number): void {
      foliage(b, [px, Y(px, pz) + s * 0.45, pz], [s, s * 0.75, s], 130, 0.1, GREENS, f);
    }
    function seat(px: number, pz: number): void {
      bench(b, px, { walk: (q: number) => Y(q, pz) }, pz);
    }
    function tree(px: number, pz: number, h: number, tints: readonly number[]): void {
      b.rod('timber', [px, Y(px, pz) - 0.1, pz], [px, Y(px, pz) + h * 0.5, pz], 0.12, 0.08, 0x6f5a42, 7);
      foliage(b, [px, Y(px, pz) + h * 0.7, pz], [h * 0.34, h * 0.3, h * 0.34], 420, 0.11, tints, f);
    }
    function fountain(px: number, pz: number): void {
      const y = Y(px, pz);
      b.rod('slab', [px, y - 0.1, pz], [px, y + 0.14, pz], 2.35, 2.35, 0xbfb49d, 8);
      const ring = (ro: number, ri: number): [P2[], P2[]] => {
        const c = (q: number) => Array.from({ length: 8 }, (_, i): P2 => [Math.cos(((i + 0.5) / 8) * Math.PI * 2) * q, Math.sin(((i + 0.5) / 8) * Math.PI * 2) * q]);
        return [c(ro), c(ri)];
      };
      const [o, i] = ring(1.8, 1.5);
      const basin = (pts: P2[], hole: P2[], h: number, y0: number, tint: number) => {
        const s = new THREE.Shape(pts.map((q) => new THREE.Vector2(...q)));
        s.holes.push(new THREE.Path(hole.map((q) => new THREE.Vector2(...q))));
        const e = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false });
        e.rotateX(-Math.PI / 2);
        e.translate(px, y0, pz);
        b.geo('trim', e, tint);
      };
      basin(o, i, 0.62, y + 0.1, 0xcabfa8);
      const [o2] = ring(1.92, 1.5);
      basin(o2, i, 0.1, y + 0.7, 0xd6ccb6);
      b.rod('glass', [px, y + 0.14, pz], [px, y + 0.6, pz], 1.55, 1.55, 0x5d8a8c, 8);
      b.rod('trim', [px, y + 0.1, pz], [px, y + 1.7, pz], 0.26, 0.17, 0xcabfa8, 10);
      b.rod('trim', [px, y + 1.5, pz], [px, y + 1.75, pz], 0.2, 0.72, 0xd6ccb6, 16);
      b.rod('glass', [px, y + 1.75, pz], [px, y + 1.76, pz], 0.62, 0.62, 0x6f9a9a, 16);
      b.rod('trim', [px, y + 1.7, pz], [px, y + 2.35, pz], 0.13, 0.07, 0xcabfa8, 8);
    }
    function stall(px: number, pz: number): void {
      const y = Y(px, pz);
      const c = f.pick([0x8a3d33, 0x40604f, 0x415767]);
      b.at(px, y, pz, 0, () => {
        for (const sx of [0, 2.4]) for (const [sz, h] of [[0, 2.35], [1.35, 1.8]] as const) b.box('timber', [sx - 0.03, sx + 0.03], [0, h], [sz - 0.03, sz + 0.03], 0x6b4d36);
        awning(b, [-0.12, 2.52], 2.4, c, 1.45);
        b.box('wood', [0.05, 2.35], [0.78, 0.84], [0.25, 1.25], 0x9a7650);
        b.quad('cloth', new THREE.Vector3(0.05, 0.12, 1.25), new THREE.Vector3(2.35, 0.12, 1.25), new THREE.Vector3(2.35, 0.8, 1.25), new THREE.Vector3(0.05, 0.8, 1.25), 0xd9cdb2);
        for (let i = 0; i < 4; i++) foliage(b, [0.36 + i * 0.56, 0.92, 0.75], [0.24, 0.1, 0.36], 80, 0.06, [f.pick([0xc8452e, 0xd98a2b, 0x7f9a3f, 0xd9b23c, 0x7a3550])], f);
      });
    }
  }
}

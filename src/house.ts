import type * as THREE from 'three';
import { Builder, type P2 } from './builder';
import {
  WALL, awning, balcony, door, lantern, pot, railing, sign, surround, joinery, wall, windowUnit, foliage, GREENS,
  type Opening, type Style, type WindowOpts,
} from './facade';
import { gableRoof, terraceRoof } from './roof';
import type { Rng } from './rng';
import type { Terrain } from './terrain';

export type Kind = 'negozio' | 'trattoria' | 'casa' | 'palazzo' | 'bottega';
export const KIND_CZ: Record<Kind, string> = {
  negozio: 'obchod', trattoria: 'restaurace', casa: 'bydlení', palazzo: 'činžovní palác', bottega: 'dílna / služby',
};

/** Úplné parametry domu. Geometrie se z nich odvozuje bez další volby typu. */
export interface HouseSpec {
  index: number;
  kind: Kind;
  title: string;
  x0: number;
  width: number;
  depth: number;
  bays: number;
  ground: number;
  floors: number[];
  attic: number;
  roof: 'sedlová' | 'terasa';
  pitch: number;
  wall: number;
  trim: number;
  shutter: number;
  joinery: number;
  accent: number;
  arched: boolean;
  hood: 'none' | 'flat' | 'pediment';
  balcony: 'none' | 'single' | 'wide' | 'all';
  quoins: boolean;
  ivy: boolean;
}

const WALLS = [0xcfa96c, 0xbf8a70, 0xddcfb0, 0xb27d5e, 0xcfa793, 0xafab90, 0xd4bb84, 0xd2c8b6] as const;
const SHUTTERS = [0x4c6350, 0x5d7466, 0x6a5038, 0x55686f, 0x3f5745, 0x7a6248] as const;
const ACCENTS = [0x8a3d33, 0x40604f, 0x415767, 0x7a5232] as const;
const TITLES: Record<Kind, readonly string[]> = {
  negozio: ['ALIMENTARI', 'PANIFICIO', 'FRUTTA E VERDURA', 'SALUMERIA', 'DROGHERIA'],
  trattoria: ['TRATTORIA DA ROSA', 'OSTERIA DEL COLLE', 'TRATTORIA BELVEDERE', 'VINI E CUCINA'],
  casa: [''],
  palazzo: ['PENSIONE AURORA', 'PENSIONE MIRAMONTI', ''],
  bottega: ['BARBIERE', 'SARTORIA', 'CALZOLAIO', 'OROLOGERIA', 'TABACCHI'],
};

export function planRow(rng: Rng): { specs: HouseSpec[]; x0: number; x1: number } {
  const kinds = rng.shuffle<Kind>(['negozio', 'trattoria', 'casa', 'palazzo', 'bottega']);
  const walls = rng.shuffle(WALLS);
  const terraceAt = rng.int(0, 4);
  const specs: HouseSpec[] = [];
  let x = 0;
  kinds.forEach((kind, index) => {
    const r = rng.fork(`dum-${index}`);
    const wide = kind === 'palazzo' ? 1.6 : kind === 'trattoria' ? 1.2 : kind === 'bottega' ? -1.1 : 0;
    const width = Math.round((r.range(7.0, 9.8) + wide) * 10) / 10;
    const upper = kind === 'palazzo' ? 3 : r.int(1, 2) + (kind === 'casa' && r.chance(0.4) ? 1 : 0);
    const floors = Array.from({ length: upper }, (_, i) => (i === 0 ? r.range(3.3, 3.7) : r.range(2.9, 3.2)));
    specs.push({
      index, kind, title: r.pick(TITLES[kind]), x0: x, width,
      depth: Math.round(r.range(8.6, 11) * 10) / 10,
      bays: Math.max(2, Math.min(4, Math.round((width - 0.4) / 2.65))),
      ground: r.range(3.65, 4.05), floors, attic: r.range(0.35, 0.7),
      roof: index === terraceAt ? 'terasa' : 'sedlová', pitch: r.range(0.32, 0.42),
      wall: walls[index]!, trim: r.pick([0xe3d8c0, 0xd6c7a8, 0xcfc4b0]), shutter: r.pick(SHUTTERS),
      joinery: r.pick([0xd9cfb8, 0x6a5038, 0xc9bfa8]), accent: r.pick(ACCENTS),
      arched: kind !== 'palazzo' && r.chance(0.25), hood: kind === 'palazzo' ? 'pediment' : r.pick(['none', 'flat', 'flat'] as const),
      balcony: kind === 'palazzo' ? 'wide' : r.pick(['single', 'single', 'wide', 'all', 'none'] as const),
      quoins: kind === 'palazzo' || r.chance(0.3), ivy: kind === 'casa' || r.chance(0.2),
    });
    x += width;
  });
  for (const s of specs) s.x0 -= x / 2;
  return { specs, x0: -x / 2, x1: x / 2 };
}

export interface Placed { spec: HouseSpec; floorY: number; eave: number; ridge: number; }

/** Osadí domy na terén: podlaha nad nejvyšším místem chodníku před domem. */
export function placeRow(specs: readonly HouseSpec[], t: Terrain): Placed[] {
  const out: Placed[] = [];
  for (const spec of specs) {
    const floorY = t.range((x) => t.walk(x), spec.x0, spec.x0 + spec.width).max + 0.17;
    const body = spec.ground + spec.floors.reduce((a, c) => a + c, 0);
    const prev = out[out.length - 1];
    // Sousední okapy nesmí splynout: dům se dorovná výškou podkroví.
    while (prev && Math.abs(floorY + body + spec.attic - prev.eave) < 0.75) spec.attic += 0.2;
    const eave = floorY + body + spec.attic;
    out.push({ spec, floorY, eave, ridge: eave + (spec.roof === 'sedlová' ? (spec.depth / 2) * spec.pitch : 1.04) });
  }
  return out;
}

export interface Lights { warm: THREE.Vector3[]; }

export function buildHouse(b: Builder, p: Placed, row: readonly Placed[], t: Terrain, root: Rng, lights: Lights): void {
  const { spec: s, floorY, eave } = p;
  const rng = root.fork(`detail-${s.index}`);
  const W = s.width;
  const D = s.depth;
  const st: Style = { wall: s.wall, trim: s.trim, shutter: s.shutter, joinery: s.joinery };
  const west = row[s.index - 1];
  const east = row[s.index + 1];
  // Malovaná reklama jen jednou, na největším odkrytém štítu.
  const exposed = row.map((h, i) => (row[i + 1] ? h.eave - row[i + 1]!.ridge : 0));
  const best = Math.max(...exposed);
  const muralIndex = best > 1.3 ? exposed.indexOf(best) : -1;
  const ground = (u: number) => t.walk(s.x0 + u);
  const gMin = t.range(ground, 0, W).min;
  const deep = gMin - 0.8;
  b.setPlaster(floorY, eave);

  b.at(s.x0, 0, 0, 0, () => {
    // ── Průčelí ────────────────────────────────────────────────
    const bay = W / s.bays;
    const cu = (i: number) => bay * (i + 0.5);
    const levels: number[] = [];
    let y = floorY + s.ground;
    for (const f of s.floors) {
      levels.push(y);
      y += f;
    }
    const ops: Opening[] = [];
    const draw: (() => void)[] = [];

    // Vstup k vyššímu konci pozemku = méně schodů; u bydlení smí být uprostřed.
    const uphill = ground(0) > ground(W) ? 0 : s.bays - 1;
    const doorBay = s.kind === 'palazzo' ? Math.floor((s.bays - 1) / 2) : uphill;
    groundFloor(b, { s, st, floorY, bay, cu, doorBay, ground, rng, ops, draw, lights });

    // Balkon v 1. patře by v pevném pohledu zakryl vývěsní štít pod sebou.
    const balconyFloor = s.title ? 1 : 0;
    levels.forEach((ly, f) => {
      const fh = s.floors[f]!;
      const main = f === 0;
      const h = main ? Math.min(2.0, fh - 1.05) : Math.min(1.65, fh - 1.15);
      const w = Math.min(main ? 1.1 : 1.0, bay * 0.42);
      const mid = Math.floor(s.bays / 2);
      const onBalcony = (i: number) =>
        (f === balconyFloor || (s.balcony === 'all' && f > balconyFloor)) &&
        (s.balcony === 'all' ? s.bays < 4 || i % 2 === 0 : s.balcony === 'wide' ? i >= 1 || s.bays === 2 : s.balcony === 'single' && i === mid);
      const cont = f === balconyFloor && s.balcony === 'wide';
      for (let i = 0; i < s.bays; i++) {
        const bal = onBalcony(i);
        const o: Opening = bal
          ? { u: cu(i), y: ly + 0.03, w, h: h + 0.62, arch: s.arched }
          : { u: cu(i), y: ly + (main ? 0.85 : 0.9), w, h: main ? h - 0.17 : h, arch: s.arched };
        ops.push(o);
        const opt: WindowOpts = {
          lit: rng.chance(0.42),
          shutters: s.arched ? 'none' : rng.pick(['open', 'open', 'open', 'ajar', bal ? 'open' : 'closed'] as const),
          hood: main ? s.hood : s.hood === 'pediment' ? 'flat' : 'none',
          sill: !bal, flowers: !bal && rng.chance(0.38),
        };
        draw.push(() => windowUnit(b, o, st, rng, opt));
        if (bal && !cont) draw.push(() => balcony(b, cu(i), ly, w + 1.0, st, rng));
      }
      if (cont) {
        const first = s.bays === 2 ? 0 : 1;
        const a = cu(first) - w / 2 - 0.55;
        const c = cu(s.bays - 1) + w / 2 + 0.55;
        draw.push(() => balcony(b, (a + c) / 2, ly, c - a, st, rng));
      }
      if (!main || s.kind !== 'casa')
        draw.push(() => b.box('trim', [0, W], [ly - 0.12, ly + (main ? 0.06 : 0)], [0, main ? 0.1 : 0.06], s.trim));
    });
    if (s.attic > 0.95) {
      // Větrací okénka vysokého podkroví
      for (let i = 0; i < s.bays; i++) {
        const o: Opening = { u: cu(i), y: eave - s.attic + 0.12, w: 0.5, h: 0.42 };
        ops.push(o);
        draw.push(() => { b.box('glass', [o.u - 0.25, o.u + 0.25], [o.y, o.y + o.h], [-0.2, -0.18], 0x2c3336); surround(b, o, 0.08, s.trim); });
      }
    }
    wall(b, [[0, floorY], [W, floorY], [W, eave], [0, eave]], ops, s.wall);
    for (const d of draw) d();
    mouldings(b, s, floorY, eave);
    plinth(b, W, floorY, deep, ground);

    // ── Boční a zadní stěny ───────────────────────────────────
    const gable: P2[] = s.roof === 'sedlová'
      ? [[WALL, deep], [D - WALL, deep], [D - WALL, eave + WALL * s.pitch], [D / 2, eave + (D / 2) * s.pitch], [WALL, eave + WALL * s.pitch]]
      : [[WALL, deep], [D - WALL, deep], [D - WALL, eave], [WALL, eave]];
    const back = (u: number) => t.hill(s.x0 + W - u, -D);
    const side = (u: number) => (east ? 0 : t.hill(s.x0 + W, -u));

    b.at(W, 0, 0, Math.PI / 2, () => {
      const free = !east;
      const so = free ? secondary(levels, [WALL + 0.9, D - 1.1], side, 2.9, s) : [];
      wall(b, gable, so.map((q) => q.o), s.wall);
      for (const q of so) windowUnit(b, q.o, st, rng, { lit: rng.chance(0.4), shutters: rng.pick(['open', 'open', 'closed']), hood: 'none' });
      if (free) {
        steppedPlinth(b, [0, D], side, deep);
        if (s.roof === 'sedlová') {
          const o: Opening = { u: D / 2, y: eave + 0.25, w: 0.7, h: 0.7, arch: true };
          surround(b, o, 0.12, s.trim);
          b.box('glass', [D / 2 - 0.3, D / 2 + 0.3], [eave + 0.27, eave + 0.8], [0, 0.02], 0x2c3336);
        }
      } else if (s.index === muralIndex) {
        sign(b, root.fork('reklama').pick([['VERMUT', 'STELLA ALPINA'], ['OLIO', 'DEL COLLE'], ['AMARO', 'SAN ROCCO'], ['SAPONE', 'LA RONDINE']]), D / 2, (p.eave + east.ridge) / 2 + 0.1, 4.6, Math.min(1.7, p.eave - east.ridge - 0.3), 0.004,
          { fg: '#6d3a2a', faded: true });
      }
    });
    b.at(0, 0, -D, -Math.PI / 2, () => {
      const wso = west ? [] : secondary(levels, [1.1, D - WALL - 0.9], (u) => t.hill(s.x0, -(D - u)), 3.2, s);
      wall(b, gable, wso.map((q) => q.o), s.wall);
      for (const q of wso) windowUnit(b, q.o, st, rng, { lit: rng.chance(0.3), shutters: 'open' });
      if (!west) steppedPlinth(b, [0, D], (u) => t.hill(s.x0, -(D - u)), deep);
    });
    b.at(W, 0, -D, Math.PI, () => {
      const so = secondary(levels, [0.9, W - 0.9], back, 2.7, s);
      wall(b, [[0, deep], [W, deep], [W, eave], [0, eave]], so.map((q) => q.o), s.wall);
      for (const q of so) windowUnit(b, q.o, st, rng, { lit: rng.chance(0.35), shutters: rng.pick(['open', 'closed', 'ajar']) });
      const top = t.range(back, 0, W).max + 0.3;
      b.box('stone', [0, W], [t.range(back, 0, W).min - 0.6, top], [0, 0.07], 0xa39a86);
    });

    // ── Střecha ───────────────────────────────────────────────
    const lower = (n?: Placed) => !n || n.eave < eave;
    const roof = { width: W, depth: D, eave, pitch: s.pitch, tone: rng.range(0.88, 1.08), overWest: !west ? 0.16 : lower(west) ? 0.08 : 0, overEast: !east ? 0.16 : lower(east) ? 0.08 : 0 };
    if (s.roof === 'sedlová') gableRoof(b, roof, rng.fork('strecha'));
    else terraceRoof(b, roof, s.wall, s.trim, rng.fork('strecha'));

    // Dešťový svod od okapu k chodníku
    const du = W - 0.16;
    b.rod('iron', [du, ground(du) + 0.08, 0.17], [du, eave - 0.5, 0.17], 0.045, 0.045, 0x74806f, 8);
    if (s.roof === 'sedlová') b.rod('iron', [du, eave - 0.5, 0.17], [du, eave - 0.55 * s.pitch, 0.6], 0.045, 0.045, 0x74806f, 8);

    if (s.ivy) {
      const iw = rng.range(0.55, 0.8);
      const gx = doorBay === 0 ? W - 0.5 : 0.5;
      const reach = Math.min(eave - floorY - 1.2, rng.range(4.5, 7));
      for (let i = 0; i < 9; i++)
        foliage(b, [gx + rng.range(-0.1, 0.1), ground(gx) + 0.3 + (reach * i) / 8, 0.1], [iw * (1 - i * 0.05), reach / 11, 0.13], 85, 0.085, GREENS, rng);
    }
  });
}

/** Rastr oken vedlejší stěny; vynechá okna, která by zasáhl svah. */
function secondary(levels: readonly number[], span: P2, ground: (u: number) => number, step: number, s: HouseSpec): { o: Opening }[] {
  const n = Math.max(1, Math.floor((span[1] - span[0]) / step) + 1);
  const out: { o: Opening }[] = [];
  levels.forEach((ly, f) => {
    for (let i = 0; i < n; i++) {
      const u = n === 1 ? (span[0] + span[1]) / 2 : span[0] + 0.35 + ((span[1] - span[0] - 0.7) * i) / (n - 1);
      if (ly + 0.95 > ground(u) + 0.7) out.push({ o: { u, y: ly + 0.95, w: 0.92, h: Math.min(1.45, s.floors[f]! - 1.3) } });
    }
  });
  return out;
}

function mouldings(b: Builder, s: HouseSpec, floorY: number, eave: number): void {
  const W = s.width;
  const t = s.roof === 'sedlová' ? eave - 0.14 : eave;
  b.box('trim', [0, W], [t - 0.1, t], [0, 0.27], s.trim);
  b.box('trim', [0, W], [t - 0.2, t - 0.1], [0, 0.18], s.trim);
  b.box('trim', [0, W], [t - 0.42, t - 0.2], [0, 0.05], s.trim);
  if (s.hood !== 'none') {
    const n = Math.round(W / 0.36);
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.5) * W) / n;
      b.box('trim', [x - 0.065, x + 0.065], [t - 0.31, t - 0.2], [0.05, 0.16], s.trim);
    }
  }
  if (s.quoins) {
    const n = Math.floor((t - 0.45 - floorY) / 0.42);
    const h = (t - 0.45 - floorY) / n;
    for (let i = 0; i < n; i++) {
      const w = i % 2 ? 0.34 : 0.52;
      const y: P2 = [floorY + i * h + 0.015, floorY + (i + 1) * h - 0.015];
      b.box('trim', [0, w], y, [0, 0.045], s.trim);
      b.box('trim', [W - w, W], y, [0, 0.045], s.trim);
    }
  }
}

/** Sokl: vodorovná hlava, pata pod terénem. Vysoký konec dostane sklepní okno. */
function plinth(b: Builder, W: number, floorY: number, deep: number, ground: (u: number) => number): void {
  b.box('stone', [0, W], [deep, floorY - 0.07], [-WALL, 0.08], 0xada28c);
  b.box('trim', [0, W], [floorY - 0.07, floorY + 0.012], [-WALL, 0.12], 0xc2b79f);
  for (const u of [0.95, W - 0.95]) {
    if (floorY - ground(u) < 0.72) continue;
    const y = floorY - 0.5;
    b.box('trim', [u - 0.36, u + 0.36], [y - 0.05, y + 0.35], [0.08, 0.1], 0xc2b79f);
    b.box('glass', [u - 0.28, u + 0.28], [y, y + 0.3], [0.1, 0.104], 0x15150f);
    for (let i = 0; i < 5; i++) b.box('iron', [u - 0.22 + i * 0.11 - 0.01, u - 0.22 + i * 0.11 + 0.01], [y, y + 0.3], [0.104, 0.125], 0x25231f);
  }
}

function steppedPlinth(b: Builder, span: P2, ground: (u: number) => number, deep: number): void {
  const n = Math.round((span[1] - span[0]) / 1.35);
  const w = (span[1] - span[0]) / n;
  for (let i = 0; i < n; i++) {
    const u0 = span[0] + i * w;
    const top = Math.max(ground(u0), ground(u0 + w)) + 0.3;
    b.box('stone', [u0, u0 + w], [deep, top], [0, 0.08], 0xada28c);
    b.box('trim', [u0, u0 + w], [top, top + 0.06], [0, 0.11], 0xc2b79f);
  }
}

interface GroundCtx {
  s: HouseSpec; st: Style; floorY: number; bay: number; cu: (i: number) => number; doorBay: number;
  ground: (u: number) => number; rng: Rng; ops: Opening[]; draw: (() => void)[]; lights: Lights;
}

function groundFloor(b: Builder, c: GroundCtx): void {
  const { s, st, floorY, bay, cu, doorBay, ground, rng, ops, draw, lights } = c;
  const W = s.width;
  const du = cu(doorBay);
  const maxH = s.ground - 1.0;
  const public_ = s.kind === 'negozio' || s.kind === 'bottega';
  const eating = s.kind === 'trattoria';
  const wood = s.kind === 'casa' || s.kind === 'palazzo' ? 0x5f3f2a : s.accent;

  const d: Opening = eating
    ? { u: du, y: floorY + 0.02, w: Math.min(1.7, bay - 0.7), h: maxH + 0.05, arch: true }
    : public_
      ? { u: du, y: floorY + 0.02, w: 1.25, h: maxH }
      : { u: du, y: floorY + 0.02, w: s.kind === 'palazzo' ? 1.6 : 1.3, h: maxH + (s.title ? -0.3 : 0.1), arch: true };
  ops.push(d);
  draw.push(() => {
    door(b, d, wood, public_ || eating ? 'lit' : 'none');
    surround(b, d, eating ? 0.16 : 0.2, s.trim, 0.09);
    if (d.arch) b.box('trim', [du - 0.12, du + 0.12], [d.y + d.h - 0.02, d.y + d.h + 0.34], [0, 0.15], s.trim);
    entrySteps(b, du, d.w + 0.7, floorY, ground);
  });

  for (let i = 0; i < s.bays; i++) {
    if (i === doorBay) continue;
    const u = cu(i);
    if (public_) {
      const o: Opening = { u, y: floorY + 0.55, w: Math.min(2.1, bay - 0.6), h: maxH - 0.53 };
      ops.push(o);
      draw.push(() => shopWindow(b, o, s, rng));
    } else if (eating) {
      const o: Opening = { u, y: floorY + 0.45, w: d.w, h: d.y + d.h - floorY - 0.45, arch: true };
      ops.push(o);
      draw.push(() => {
        windowUnit(b, o, { ...st, joinery: s.accent }, rng, { lit: true });
      });
    } else {
      const o: Opening = { u, y: floorY + 1.05, w: 1.0, h: 1.5 };
      ops.push(o);
      draw.push(() => windowUnit(b, o, st, rng, { lit: rng.chance(0.4), hood: s.kind === 'palazzo' ? 'flat' : 'none', grille: true, flowers: false }));
    }
  }

  draw.push(() => {
    const top = floorY + s.ground;
    if (s.title) {
      const w = Math.min(W - 1.3, 0.42 * s.title.length + 0.9);
      const y = top - 0.52;
      if (eating) sign(b, s.title, W / 2, y, w, 0.5, 0.012, { fg: '#6b2f22' });
      else {
        b.box('paint', [W / 2 - w / 2 - 0.05, W / 2 + w / 2 + 0.05], [y - 0.28, y + 0.28], [0, 0.07], s.accent);
        const bg = `#${s.accent.toString(16).padStart(6, '0')}`;
        sign(b, s.title, W / 2, y, w, 0.5, 0.075, { bg, fg: '#efdfb4', border: '#d9b96c' });
      }
    }
    const others = Array.from({ length: s.bays }, (_, i) => i).filter((i) => i !== doorBay);
    const span: P2 = [cu(others[0]!) - bay / 2 + 0.12, cu(others[others.length - 1]!) + bay / 2 - 0.12];
    if (s.kind === 'negozio') {
      awning(b, span, floorY + maxH + 0.12, s.accent);
      crates(b, span, ground, rng);
    }
    if (s.title === 'BARBIERE') {
      const pole = doorBay === 0 ? du + 0.95 : du - 0.95;
      for (let i = 0; i < 6; i++)
        b.rod('paint', [pole, floorY + 1.3 + i * 0.13, 0.18], [pole, floorY + 1.43 + i * 0.13, 0.18], 0.06, 0.06, [0xb3382e, 0xeee6d2, 0x35577a][i % 3]!, 10);
      b.box('iron', [pole - 0.05, pole + 0.05], [floorY + 1.24, floorY + 1.3], [0, 0.24], 0x2b2925);
      b.box('iron', [pole - 0.05, pole + 0.05], [floorY + 2.08, floorY + 2.14], [0, 0.24], 0x2b2925);
    }
    if (eating) diningDeck(b, doorBay === 0 ? [du + d.w / 2 + 0.5, W - 0.35] : [0.35, du - d.w / 2 - 0.5], floorY, ground, rng);
    if (s.kind === 'casa' || s.kind === 'palazzo') {
      for (const k of [-1, 1]) {
        const x = du + k * (d.w / 2 + 0.75);
        if (x > 0.5 && x < W - 0.5) pot(b, x, ground(x) - 0.03, 0.45, 1.25, rng);
      }
    }
    const lu = doorBay === s.bays - 1 ? du - d.w / 2 - 0.45 : du + d.w / 2 + 0.45;
    lights.warm.push(lantern(b, lu, floorY + 2.45));
  });
}

/** Schody dorovnají rozdíl vodorovné podlahy a šikmého chodníku. */
function entrySteps(b: Builder, u: number, w: number, floorY: number, ground: (u: number) => number): void {
  const lo = Math.min(ground(u - w / 2), ground(u + w / 2));
  const n = Math.max(1, Math.ceil((floorY - lo) / 0.175));
  const rise = (floorY - lo) / n;
  const x: P2 = [u - w / 2, u + w / 2];
  let z = 0.08;
  for (let k = 0; k < n; k++) {
    const run = k === 0 ? 0.42 : 0.29;
    b.box('slab', x, [lo - 0.4, floorY - k * rise], [z, z + run], k % 2 ? 0xc4b9a3 : 0xcdc2ac);
    z += run;
  }
}

function shopWindow(b: Builder, o: Opening, s: HouseSpec, rng: Rng): void {
  const [l, r] = [o.u - o.w / 2, o.u + o.w / 2];
  const back = -1.15;
  // Interiér výlohy
  b.box('shop', [l - 0.2, r + 0.2], [o.y - 0.05, o.y], [back, -WALL], 0x9a7650);
  b.box('shop', [l - 0.2, r + 0.2], [o.y, o.y + o.h + 0.1], [back - 0.03, back], 0x8c7a5e);
  for (const x of [l - 0.22, r + 0.2]) b.box('shop', [x, x + 0.02], [o.y, o.y + o.h + 0.1], [back, -WALL], 0x7d6b52);
  b.box('shop', [l - 0.2, r + 0.2], [o.y + o.h + 0.1, o.y + o.h + 0.12], [back, -WALL], 0x7d6b52);
  const goods = [0xb5482f, 0xd0a13e, 0x6f8a45, 0xd9cba4, 0x8a5a38, 0x476a78, 0xc77b3a];
  for (let shelf = 0; shelf < 3; shelf++) {
    const y = o.y + shelf * 0.55;
    const z: P2 = [back, back + 0.62 - shelf * 0.17];
    if (shelf) b.box('shop', [l, r], [y - 0.03, y], z, 0x6f4d33);
    for (let x = l + 0.12; x < r - 0.12; ) {
      const w = rng.range(0.1, 0.24);
      const h = rng.range(0.14, 0.38);
      if (rng.chance(0.5)) b.box('shop', [x, x + w], [y, y + h], [z[1] - 0.24, z[1] - 0.05], rng.pick(goods));
      else b.rod('shop', [x + w / 2, y, z[1] - 0.15], [x + w / 2, y + h, z[1] - 0.15], w / 2, w * 0.3, rng.pick(goods), 8);
      x += w + rng.range(0.03, 0.1);
    }
  }
  b.box('pane', [l, r], [o.y, o.y + o.h], [-0.18, -0.17], 0xcfe0e0);
  joinery(b, o, s.accent, 0);
  b.box('paint', [l, r], [o.y + o.h * 0.78, o.y + o.h * 0.78 + 0.05], [-0.2, -0.11], s.accent);
  surround(b, o, 0.13, s.accent, 0.07);
  b.box('paint', [l - 0.13, r + 0.13], [o.y - 0.43, o.y], [0, 0.07], s.accent);
  b.box('paint', [l - 0.18, r + 0.18], [o.y - 0.06, o.y], [-0.17, 0.13], s.accent);
}

function crates(b: Builder, span: P2, ground: (u: number) => number, rng: Rng): void {
  const fruit = [0xc8452e, 0xd98a2b, 0x7f9a3f, 0xd9b23c, 0x7a3550];
  for (let x = span[0] + 0.25; x + 0.62 < span[1]; x += 0.72) {
    if (rng.chance(0.18)) continue;
    const g = Math.max(ground(x), ground(x + 0.62));
    const lo = Math.min(ground(x), ground(x + 0.62)) - 0.05;
    for (const [i, z] of [0.22, 0.68].entries()) {
      const y = g + 0.62 - i * 0.27;
      for (const lx of [x + 0.02, x + 0.56]) b.box('wood', [lx, lx + 0.04], [lo, y], [z + 0.02, z + 0.06], 0x6b4d36);
      b.box('wood', [x, x + 0.6], [y, y + 0.03], [z, z + 0.42], 0x9a7650);
      b.box('wood', [x, x + 0.6], [y, y + 0.17], [z + 0.4, z + 0.42], 0xa98459);
      b.box('wood', [x, x + 0.6], [y, y + 0.17], [z, z + 0.02], 0xa98459);
      for (const ex of [x, x + 0.58]) b.box('wood', [ex, ex + 0.02], [y, y + 0.17], [z, z + 0.42], 0xa98459);
      foliage(b, [x + 0.3, y + 0.13, z + 0.21], [0.27, 0.08, 0.18], 70, 0.05, [rng.pick(fruit)], rng);
    }
  }
}

/** Vodorovná dřevěná terasa restaurace, podepřená podle spádu chodníku. */
function diningDeck(b: Builder, x: P2, floorY: number, ground: (u: number) => number, rng: Rng): void {
  const z: P2 = [0.1, 2.35];
  const y = floorY - 0.02;
  b.box('wood', x, [y - 0.1, y], z, 0x8a6a4a);
  const n = Math.round((x[1] - x[0]) / 1.1);
  for (let i = 0; i <= n; i++) {
    const px = x[0] + 0.06 + ((x[1] - x[0] - 0.12) * i) / n;
    b.box('wood', [px - 0.05, px + 0.05], [ground(px) - 0.2, y - 0.1], [z[1] - 0.12, z[1] - 0.02], 0x5d432f);
  }
  const boards = Math.round((x[1] - x[0]) / 0.2);
  for (let i = 0; i < boards; i++) {
    const a = x[0] + ((x[1] - x[0]) * i) / boards;
    const lo = Math.min(ground(a), ground(a + 0.2)) - 0.1;
    if (y - 0.1 > lo) b.box('wood', [a + 0.008, a + (x[1] - x[0]) / boards - 0.008], [lo, y - 0.02], [z[1] - 0.03, z[1]], 0x7a5a3e);
  }
  railing(b, [x[0] + 0.04, x[1] - 0.04], y, [z[0], z[1] - 0.06], 0.85);
  const tables = Math.max(1, Math.floor((x[1] - x[0]) / 1.75));
  for (let i = 0; i < tables; i++) {
    const cx = x[0] + ((i + 0.5) * (x[1] - x[0])) / tables;
    const cz = 1.2 + rng.range(-0.12, 0.12);
    b.rod('iron', [cx, y, cz], [cx, y + 0.72, cz], 0.03, 0.03, 0x2b2925, 6);
    b.rod('cloth', [cx, y + 0.5, cz], [cx, y + 0.76, cz], 0.46, 0.4, 0xe8dfca, 14);
    b.rod('cloth', [cx, y + 0.76, cz], [cx, y + 0.775, cz], 0.4, 0.4, 0xb3473a, 14);
    b.rod('glass', [cx + 0.1, y + 0.775, cz], [cx + 0.1, y + 1.02, cz], 0.045, 0.025, 0x3d5a35, 8);
    b.rod('bulb', [cx - 0.12, y + 0.775, cz + 0.08], [cx - 0.12, y + 0.87, cz + 0.08], 0.03, 0.03, 0xefe2c0, 6);
    for (const k of [-1, 1]) chair(b, cx + k * 0.66, y, cz, k);
  }
}

function chair(b: Builder, x: number, y: number, z: number, side: number): void {
  const w = 0x6d472c;
  b.box('wood', [x - 0.19, x + 0.19], [y + 0.42, y + 0.46], [z - 0.19, z + 0.19], 0xb3905c);
  for (const a of [-0.17, 0.17]) for (const c of [-0.17, 0.17]) b.box('wood', [x + a - 0.018, x + a + 0.018], [y, y + 0.43], [z + c - 0.018, z + c + 0.018], w);
  const bx = x + side * 0.18;
  for (const c of [-0.17, 0.17]) b.box('wood', [bx - 0.018, bx + 0.018], [y + 0.43, y + 0.9], [z + c - 0.018, z + c + 0.018], w);
  for (const h of [0.62, 0.82]) b.box('wood', [bx - 0.012, bx + 0.012], [y + h, y + h + 0.08], [z - 0.17, z + 0.17], w);
}


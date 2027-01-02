/**
 * Obrazová mřížka předpečené scény. Soubor nesmí nic dovážet z 3D části:
 * používá ho baker, 2D prohlížeč i testy.
 *
 * Souřadnice (u, v) jsou pixely nejvyšší úrovně (36 px/m), u vpravo, v dolů.
 * „Průmět“ má nulu ve světovém počátku, „obraz“ v levém horním rohu sady.
 */
import type { Code, ObjectLight } from './local.ts';

export const PX_PER_M = 36;
export const TILE = 512;
export const GUTTER = 2;
/** Měřítka úrovní, od nejjemnější. Každá další je přesně poloviční. */
export const LEVELS = [36, 18, 9] as const;
const COS30 = Math.sqrt(3) / 2;

/** Izometrický průmět světového bodu v metrech do pixelů nejvyšší úrovně. */
export const project = (x: number, y: number, z: number): [number, number] => [(x - z) * PX_PER_M * COS30, (x + z) * PX_PER_M / 2 - y * PX_PER_M];

export interface Level { px: number; w: number; h: number; cols: number; rows: number; /** Řádky „01“: kde dlaždice existuje; prázdné se neukládají. */ present: string[]; count: number; bytes: number }
/** Logický objekt, na který ukazuje ID; `pixels` je viditelná plocha při 36 px/m. */
export interface Logical { id: number; type: string; name: string; zone: string; pixels: number }
export interface Manifest {
  version: number; id: string; build: string; scene: string; seed: string; fingerprint: string;
  material: { mode: string; stone: number; joint: number }; light: string;
  projection: { kind: 'isometric'; pxPerMetre: number; u: string; v: string };
  /** Poloha světového počátku v obraze. */
  origin: [number, number]; size: [number, number];
  tile: number; gutter: number; format: 'webp' | 'png'; path: string; levels: Level[];
  /** A: hloubka po dlaždicích, 16 bitů v rozsahu <lo, hi> metrů proti směru pohledu (viz depth.ts). */
  depth?: { lo: number; hi: number; path: string; bytes: number[] };
  /** B: pomocná geometrie po buňkách obrazu; `box` je v pixelech nejvyšší úrovně. */
  geometry?: { path: string; cell: number; step: number; triangles: number; vertices: number; bytes: number; raw: number; cells: { id: string; vertices: number; triangles: number; box: number[]; bytes: number; raw: number }[] };
  traffic?: string;
  /** Identifikační mapa domů (viz ids.ts): kde soubor není, je v dlaždici jen pozadí. */
  ids?: { path: string; bytes: number[]; present: string[][]; most: number[] };
  objects?: Logical[];
  /** Denní cyklus (05D1a): barevný základ bez světla, normály povrchu a geometrie, která vrhá stíny. */
  sunlight?: { base: { path: string; bytes: number[] }; normals: { path: string; bytes: number[] }; casters: { path: string; step: number; vertices: number; triangles: number; box: [number, number][]; bytes: number; raw: number } };
  /** Umělé osvětlení (05D1b): osvit pěti skupin a svítící plochy po dlaždicích (viz lamps.ts), neon a seznam zdrojů. */
  lamps?: { path: string; bytes: number[]; present: string[][]; groups: { id: string; name: string; on: readonly number[]; off: readonly number[]; sources: number; tiles: number[]; bytes: number[] }[]; glow: { tiles: number[]; bytes: number[] }; halos: [number, number, number, number, number][]; neon: { path: string; corner: number[]; right: number[]; down: number[]; size: [number, number]; text: string; building: number } | null; sources: string };
  /** Světlo na pohyblivých objektech (05D2): mapy umělého světla v souřadnicích světa (viz local.ts). */
  actors?: ObjectLight;
  /** Kód bakeru, který sadu upekl; sady do 05D1b ho nemají. */
  code?: Code;
  environment: Record<string, string>; timing: Record<string, number>; raw: Record<string, number>;
}

/** Celistvý obraz kolem obálky průmětu; zarovnání na 4 px drží poloviční úrovně na celých pixelech. */
export function extent(b: { u0: number; v0: number; u1: number; v1: number }, pad = 4): { origin: [number, number]; size: [number, number] } {
  const lo = (v: number) => Math.floor((v - pad) / 4) * 4, hi = (v: number) => Math.ceil((v + pad) / 4) * 4;
  const u = lo(b.u0), v = lo(b.v0);
  return { origin: [0 - u, 0 - v], size: [hi(b.u1) - u, hi(b.v1) - v] };
}
export function levelSize(size: readonly [number, number], level: number): { w: number; h: number; cols: number; rows: number } {
  const w = size[0] >> level, h = size[1] >> level;
  return { w, h, cols: Math.ceil(w / TILE), rows: Math.ceil(h / TILE) };
}

export type Key = string;
export interface TileId { level: number; i: number; j: number }
export const keyOf = (t: TileId): Key => `${t.level}/${t.i}/${t.j}`;
export const exists = (m: Pick<Manifest, 'levels'>, t: TileId): boolean => m.levels[t.level]?.present[t.j]?.[t.i] === '1';

/** Pohled: střed v obraze (pixely nejvyšší úrovně), měřítko v pixelech zařízení na pixel obrazu, velikost plátna. */
export interface Camera { u: number; v: number; scale: number; w: number; h: number }

/** Nejhrubší úroveň, kterou není nutné zvětšit o víc než 10 %. */
export function pickLevel(scale: number, count: number = LEVELS.length): number {
  let l = 0;
  while (l + 1 < count && scale * 2 ** (l + 1) <= 1.1) l++;
  return l;
}
export function visible(m: Pick<Manifest, 'levels'>, c: Camera, level: number, ring = 0): TileId[] {
  const s = TILE * 2 ** level, L = m.levels[level]!;
  const hw = c.w / 2 / c.scale, hh = c.h / 2 / c.scale;
  const i0 = Math.max(0, Math.floor((c.u - hw) / s) - ring), i1 = Math.min(L.cols - 1, Math.ceil((c.u + hw) / s) - 1 + ring);
  const j0 = Math.max(0, Math.floor((c.v - hh) / s) - ring), j1 = Math.min(L.rows - 1, Math.ceil((c.v + hh) / s) - 1 + ring);
  const out: TileId[] = [];
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (exists(m, { level, i, j })) out.push({ level, i, j });
  const d = (t: TileId) => Math.hypot((t.i + 0.5) * s - c.u, (t.j + 0.5) * s - c.v);
  return out.sort((a, b) => d(a) - d(b));
}

/** Co má být v paměti, podle důležitosti: hrubý podklad, viditelný detail, okolí. */
export function plan(m: Pick<Manifest, 'levels'>, c: Camera): { level: number; need: TileId[]; wanted: TileId[] } {
  const level = pickLevel(c.scale, m.levels.length), last = m.levels.length - 1;
  const need = visible(m, c, level);
  const seen = new Set<Key>(), wanted: TileId[] = [];
  for (const t of [...visible(m, c, last), ...need, ...visible(m, c, level, 1), ...visible(m, c, last, 1)]) {
    const k = keyOf(t);
    if (!seen.has(k)) { seen.add(k); wanted.push(t); }
  }
  return { level, need, wanted };
}

/** Část obrazu a dlaždice, ze které se nakreslí. Obdélník je v pixelech nejvyšší úrovně, výřez v pixelech dlaždice bez přesahu. */
export interface Piece { from: TileId; u0: number; v0: number; u1: number; v1: number; sx: number; sy: number; size: number }
/**
 * Rozdělí plochu dlaždice bez mezer a překryvů mezi to, co je zrovna k mání:
 * ji samu, výřez hrubší úrovně, nebo jemnější potomky. `missing` je nepokrytý podíl.
 */
export function compose(m: Pick<Manifest, 'levels'>, t: TileId, has: (t: TileId) => boolean): { pieces: Piece[]; missing: number; exact: boolean } {
  const s = TILE * 2 ** t.level;
  const box = { u0: t.i * s, v0: t.j * s, u1: (t.i + 1) * s, v1: (t.j + 1) * s };
  if (has(t)) return { pieces: [{ from: t, ...box, sx: 0, sy: 0, size: TILE }], missing: 0, exact: true };
  for (let level = t.level + 1; level < m.levels.length; level++) {
    const d = level - t.level, from = { level, i: t.i >> d, j: t.j >> d };
    if (has(from)) return { pieces: [{ from, ...box, sx: ((t.i - (from.i << d)) * TILE) >> d, sy: ((t.j - (from.j << d)) * TILE) >> d, size: TILE >> d }], missing: 0, exact: false };
  }
  const pieces: Piece[] = [];
  let missing = 0;
  if (t.level > 0) {
    for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const c = { level: t.level - 1, i: t.i * 2 + a, j: t.j * 2 + b }, h = s / 2;
      if (!exists(m, c)) continue;
      if (has(c)) pieces.push({ from: c, u0: c.i * h, v0: c.j * h, u1: (c.i + 1) * h, v1: (c.j + 1) * h, sx: 0, sy: 0, size: TILE });
      else missing += 0.25;
    }
    return { pieces, missing, exact: false };
  }
  return { pieces, missing: 1, exact: false };
}

/**
 * Strop paměti podle plochy displeje, ne podle velikosti města: viditelný detail
 * v nejnepříznivějším měřítku s okolím a k tomu hrubý podklad.
 */
export function budgetTiles(w: number, h: number): number {
  const worst = 1.1 / 2; // těsně před přepnutím na hrubší úroveň
  const n = (px: number, extra: number) => Math.ceil(px / (TILE * worst)) + 1 + extra;
  const coarse = Math.ceil(w / TILE / worst / 2 + 3) * Math.ceil(h / TILE / worst / 2 + 3);
  return Math.ceil((n(w, 2) * n(h, 2) + coarse) * 1.15);
}

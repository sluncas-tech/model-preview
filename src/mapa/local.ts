import { GROUPS } from './lamps.ts';

/**
 * Světlo na pohyblivých objektech (iterace 05D2): formát map umělého světla v
 * souřadnicích světa a vážené vzorkování v okolí objektu. Bez závislostí na GPU;
 * používá ho baker, klient i testy.
 *
 * Mapa je mřížka v půdorysu (x východ, z jih). Hodnota patří středu buňky a výšce
 * `anchor` metrů nad zemí. Vrstvy 0–4 jsou skupiny z lamps.ts, vrstva 5 říká, kde je
 * volný prostor (255) a kde dům nebo zeď (0).
 */
export interface WorldGrid { /** Západní a severní okraj v metrech. */ x0: number; z0: number; /** Strana buňky v metrech. */ step: number; nx: number; nz: number }
/** Identita kódu: commit a zda se od něj soubory lišily; bez gitu prázdné a null. */
export interface Code { sha: string; dirty: boolean | null }
export interface ObjectLight extends WorldGrid {
  version: number; path: string; /** Otisk obsahu; zároveň klíč pro cache prohlížeče. */ build: string;
  /** Výška kotvy nad zemí v metrech. */ anchor: number;
  /** Osvit odpovídající hodnotě 255; ukládá se odmocnina z podílu. */ max: number;
  /** Nejvyšší skutečný osvit každé skupiny. */ peak: number[];
  /** Strana řídké dlaždice v buňkách a počet uložených dlaždic každé vrstvy. */ tile: number; tiles: number[]; of: number;
  bytes: number; raw: number; /** Zdrojů světla, ze kterých mapa vznikla. */ sources: number; /** Výškových úrovní nad jedním místem. */ storeys: number; /** Největší rozdíl výšky trasy a mapy v metrech. */ drift: number;
  /** Kód, který mapu upekl. */ code: Code;
}
export const LOCAL_VERSION = 1, LAYERS = GROUPS.length + 1, FREE = GROUPS.length, CHUNK = 32, ANCHOR = 1, STEP = 0.5;
/** Osvit na 255; stejná jednotka jako u slunce v sun.ts a u dlaždic města. */
export const LOCAL_MAX = 12;
export const encodeLight = (e: number, max = LOCAL_MAX): number => Math.round(255 * Math.sqrt(Math.min(1, Math.max(0, e / max))));

const chunks = (g: { nx: number; nz: number }): [number, number] => [Math.ceil(g.nx / CHUNK), Math.ceil(g.nz / CHUNK)];
/** Řídké uložení: pro každou vrstvu bitová maska neprázdných dlaždic a jen ty dlaždice, po řádcích jako rozdíly od levého souseda. */
export function packLocal(layers: readonly Uint8Array[], g: { nx: number; nz: number }): { body: Uint8Array<ArrayBuffer>; tiles: number[] } {
  const [cx, cz] = chunks(g), head = Math.ceil((cx * cz) / 8), out: number[] = [], tiles: number[] = [];
  for (const v of layers) {
    const mask = new Uint8Array(head), body: number[] = [];
    let n = 0;
    for (let j = 0; j < cz; j++) for (let i = 0; i < cx; i++) {
      const t = new Uint8Array(CHUNK * CHUNK);
      for (let b = 0; b < CHUNK; b++) for (let a = 0; a < CHUNK; a++) { const x = i * CHUNK + a, z = j * CHUNK + b; if (x < g.nx && z < g.nz) t[b * CHUNK + a] = v[z * g.nx + x]!; }
      if (!t.some((q) => q)) continue;
      const k = j * cx + i;
      mask[k >> 3]! |= 1 << (k & 7); n++;
      for (let q = 0; q < t.length; q++) body.push((t[q]! - (q % CHUNK ? t[q - 1]! : q ? t[q - CHUNK]! : 0)) & 255);
    }
    for (const q of mask) out.push(q);
    for (const q of body) out.push(q);
    tiles.push(n);
  }
  return { body: Uint8Array.from(out), tiles };
}
export function unpackLocal(raw: Uint8Array, g: { nx: number; nz: number }): Uint8Array<ArrayBuffer>[] {
  const [cx, cz] = chunks(g), head = Math.ceil((cx * cz) / 8), out: Uint8Array<ArrayBuffer>[] = [], t = new Uint8Array(CHUNK * CHUNK);
  let o = 0;
  for (let l = 0; l < LAYERS; l++) {
    const v = new Uint8Array(g.nx * g.nz), mask = raw.subarray(o, o + head);
    o += head;
    for (let k = 0; k < cx * cz; k++) {
      if (!((mask[k >> 3] ?? 0) & (1 << (k & 7)))) continue;
      if (o + t.length > raw.length) throw new Error('Poškozená mapa světla objektů.');
      for (let q = 0; q < t.length; q++) t[q] = raw[o + q]! + (q % CHUNK ? t[q - 1]! : q ? t[q - CHUNK]! : 0);
      o += t.length;
      const X = (k % cx) * CHUNK, Z = Math.floor(k / cx) * CHUNK;
      for (let b = 0; b < CHUNK && Z + b < g.nz; b++) for (let a = 0; a < CHUNK && X + a < g.nx; a++) v[(Z + b) * g.nx + X + a] = t[b * CHUNK + a]!;
    }
    out.push(v);
  }
  if (o !== raw.length) throw new Error('Poškozená mapa světla objektů.');
  return out;
}

/** Poloměr vyhlazení v metrech; u vozu se podél jízdy protáhne. */
export const RADIUS = 0.75, RADIUS_MAX = 1.5, STRETCH = 1.5;
/** Body v jednotkovém kruhu a jejich váhy: střed a spirála bez opakujícího se směru, k okraji slábne. */
export const TAPS: readonly (readonly [number, number, number])[] = Array.from({ length: 48 }, (_, i) => { const r = i ? Math.sqrt((i - 0.5) / 47) : 0, a = i * 2.399963; return [r * Math.cos(a), r * Math.sin(a), Math.exp(-1.5 * r * r)] as const; });
/** Dvojlineární čtení vrstvy v metrech; za okrajem se opakuje kraj, stejně jako na grafické kartě. */
export function readLayer(v: Uint8Array, g: WorldGrid, x: number, z: number): number {
  const a = Math.min(g.nx - 1, Math.max(0, (x - g.x0) / g.step - 0.5)), b = Math.min(g.nz - 1, Math.max(0, (z - g.z0) / g.step - 0.5)), i = Math.floor(a), j = Math.floor(b), I = Math.min(g.nx - 1, i + 1), J = Math.min(g.nz - 1, j + 1), f = a - i, h = b - j;
  return ((v[j * g.nx + i]! * (1 - f) + v[j * g.nx + I]! * f) * (1 - h) + (v[J * g.nx + i]! * (1 - f) + v[J * g.nx + I]! * f) * h) / 255;
}
/** Osvit pěti skupin v místě objektu; tentýž výpočet jako shader, pro diagnostiku a testy. fx, fz je směr vozu. */
export function sampleLocal(layers: readonly Uint8Array[], g: ObjectLight, x: number, z: number, radius = RADIUS, fx = 1, fz = 0, stretch = 1): number[] {
  const sum = GROUPS.map(() => 0);
  let all = 0;
  TAPS.forEach(([a, b, k], i) => {
    const X = x + radius * (a * stretch * fx - b * fz), Z = z + radius * (a * stretch * fz + b * fx), w = k * (i ? readLayer(layers[FREE]!, g, X, Z) : 1);
    all += w;
    for (let c = 0; c < sum.length; c++) sum[c]! += w * readLayer(layers[c]!, g, X, Z) ** 2 * g.max;
  });
  return sum.map((v) => v / all);
}
/** Světlost barvy skupiny: objekt dostane jen sílu světla, ne jeho barvu. */
export const LUMA: readonly number[] = GROUPS.map(({ colour: [r, g, b] }) => 0.2126 * r + 0.7152 * g + 0.0722 * b);

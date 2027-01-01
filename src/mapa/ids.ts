import { TILE } from './grid.ts';

/**
 * Identifikační mapa dlaždice. Soubor: počet objektů n, n × ID (16 bitů, malý
 * konec napřed) a 512 × 512 bajtů s pořadím v tomto seznamu; 0 = pozadí. ID
 * celé sady se tak do dlaždice vejde v jednom bajtu. Nic se nefiltruje.
 */
export interface IdTile { ids: Uint16Array; index: Uint8Array }
/** Kolik různých objektů smí být v jedné dlaždici; tolik barev unese shader. */
export const MAX_IDS = 63;
export const ID_BYTES = TILE * TILE;

export function packIds(v: Uint16Array): Uint8Array<ArrayBuffer> | null {
  const ids = [...new Set(v)].filter((q) => q).sort((a, b) => a - b);
  if (!ids.length) return null;
  if (ids.length > MAX_IDS) throw new Error(`V jedné dlaždici je ${ids.length} objektů, nejvýš smí být ${MAX_IDS}.`);
  const at = new Map(ids.map((q, i) => [q, i + 1])), out = new Uint8Array(1 + 2 * ids.length + v.length);
  out[0] = ids.length;
  ids.forEach((q, i) => { out[1 + 2 * i] = q & 255; out[2 + 2 * i] = q >> 8; });
  for (let i = 0, o = 1 + 2 * ids.length; i < v.length; i++) out[o + i] = v[i] ? at.get(v[i]!)! : 0;
  return out;
}
export function unpackIds(raw: ArrayBuffer): IdTile {
  const b = new Uint8Array(raw), n = b[0] ?? 0, o = 1 + 2 * n;
  if (b.length !== o + ID_BYTES) throw new Error('Poškozená identifikační mapa.');
  const index = b.subarray(o);
  return { ids: Uint16Array.from({ length: n }, (_, i) => b[1 + 2 * i]! | (b[2 + 2 * i]! << 8)), index };
}
/** ID v pixelu dlaždice; 0 = pozadí. */
export const idAt = (t: IdTile, x: number, y: number): number => { const k = t.index[y * TILE + x]!; return k ? t.ids[k - 1]! : 0; };

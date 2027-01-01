import { TILE } from './grid.ts';

/**
 * Normála povrchu na 2 × 8 bitů: oktaedrický zápis s osou Y nahoru, 127 = střed.
 * Nízký bajt je první souřadnice. Bez filtrace; kde hloubka hlásí prázdno, nemá smysl.
 */
type V3 = readonly [number, number, number];
export function encodeNormal([x, y, z]: V3): number {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z), a = x / s, b = z / s;
  const [p, q] = y >= 0 ? [a, b] : [(1 - Math.abs(b)) * (a >= 0 ? 1 : -1), (1 - Math.abs(a)) * (b >= 0 ? 1 : -1)];
  return Math.round((p * 0.5 + 0.5) * 254) | (Math.round((q * 0.5 + 0.5) * 254) << 8);
}
export function decodeNormal(v: number): V3 {
  const p = ((v & 255) / 254) * 2 - 1, q = ((v >> 8) / 254) * 2 - 1, y = 1 - Math.abs(p) - Math.abs(q), t = Math.max(0, -y);
  const x = p + (p >= 0 ? -t : t), z = q + (q >= 0 ? -t : t), l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}
/** Totéž v shaderu z textury RG8 (hodnoty 0–1). */
export const DECODE_GLSL = `vec3 facing(vec2 t){ vec2 p=t*(255./254.)*2.-1.; vec3 n=vec3(p.x,1.-abs(p.x)-abs(p.y),p.y); float k=max(-n.y,0.); n.xz+=vec2(n.x>=0.?-k:k,n.z>=0.?-k:k); return normalize(n); }`;
/** Příprava ke kompresi: rovné plochy dají dlouhé shodné běhy, každá složka zvlášť. */
export function packNormals(v: Uint16Array): Uint8Array<ArrayBuffer> {
  const n = v.length, out = new Uint8Array(2 * n);
  for (let i = 0; i < n; i++) { const a = v[i]!, b = i >= TILE ? v[i - TILE]! : 0; out[i] = (a & 255) - (b & 255); out[n + i] = (a >> 8) - (b >> 8); }
  return out;
}
/** Vrátí střídavě obě složky, jak je čeká textura RG8. */
export function unpackNormals(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const n = TILE * TILE, out = new Uint8Array(2 * n);
  if (raw.length !== 2 * n) throw new Error('Poškozené normály.');
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) out[2 * i + c] = raw[c * n + i]! + (i >= TILE ? out[2 * (i - TILE) + c]! : 0);
  return out;
}

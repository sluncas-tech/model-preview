/**
 * Hloubka upečeného obrazu. Veličina je D = (x + y + z) / √3, tedy vzdálenost
 * v metrech proti směru pohledu: větší číslo je blíž ke kameře. Ukládá se na
 * 16 bitů v rozsahu <lo, hi> celé scény; 0 znamená „nic tu není“.
 */
export const DEPTH_MAX = 65534;
/**
 * O kolik metrů D se změní vodorovná zem na jeden pixel svisle při 36 px/m:
 * pixel měří √(2/3)/36 m v rovině pohledu a zem je vůči ní skloněná (cotg 35,26° = √2).
 */
export const GROUND_STEP = (Math.sqrt(2 / 3) / 36) * Math.SQRT2;
export const towards = (x: number, y: number, z: number): number => (x + y + z) / Math.sqrt(3);
export const quantize = (d: number, lo: number, hi: number): number => 1 + Math.round(Math.min(1, Math.max(0, (d - lo) / (hi - lo))) * DEPTH_MAX);

/** Předpověď podle sousedů (MED z JPEG-LS): na rovných plochách přesná, na hranách nepřestřelí. */
const predict = (a: number, b: number, c: number): number => { const hi = a > b ? a : b, lo = a > b ? b : a; return c >= hi ? lo : c <= lo ? hi : a + b - c; };

/** Bezztrátová příprava ke kompresi: odchylky od předpovědi, zvlášť horní a dolní bajty. */
export function packDepth(v: Uint16Array, side: number): Uint8Array<ArrayBuffer> {
  const n = v.length, out = new Uint8Array(2 * n);
  for (let y = 0, i = 0; y < side; y++) for (let x = 0; x < side; x++, i++) {
    const a = x ? v[i - 1]! : 0, b = y ? v[i - side]! : 0, c = x && y ? v[i - side - 1]! : 0;
    const e = ((v[i]! - (y ? (x ? predict(a, b, c) : b) : a)) << 16) >> 16; // −32768 … 32767
    const z = ((e << 1) ^ (e >> 15)) & 0xffff;
    out[i] = z >> 8; out[n + i] = z & 255;
  }
  return out;
}
export function unpackDepth(p: Uint8Array, side: number): Uint16Array<ArrayBuffer> {
  const n = side * side;
  if (p.length !== 2 * n) throw new Error('Poškozená hloubka.');
  const v = new Uint16Array(n);
  for (let y = 0, i = 0; y < side; y++) for (let x = 0; x < side; x++, i++) {
    const z = (p[i]! << 8) | p[n + i]!, e = (z >> 1) ^ -(z & 1);
    const a = x ? v[i - 1]! : 0, b = y ? v[i - side]! : 0;
    v[i] = (y ? (x ? predict(a, b, v[i - side - 1]!) : b) : a) + e;
  }
  return v;
}

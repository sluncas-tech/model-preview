import { GUTTER, TILE } from '../src/mapa/grid.ts';
import { FIELD, GLOW_STEPS, HALF } from '../src/mapa/lamps.ts';
import { decodeNormal, encodeNormal } from '../src/mapa/normals.ts';

/**
 * Jedna úroveň obrazu jako řídká mřížka surových dlaždic (RGBA, barva násobená
 * krytím). Čtení mimo obraz nebo z prázdné dlaždice vrací průhledno.
 */
export class RawLevel {
  tiles = new Map();
  constructor(w, h) { this.w = w; this.h = h; this.cols = Math.ceil(w / TILE); this.rows = Math.ceil(h / TILE); }
  tile(i, j, create = false) {
    const k = j * this.cols + i;
    let t = this.tiles.get(k);
    if (!t && create) this.tiles.set(k, (t = new Uint8Array(TILE * TILE * 4)));
    return t;
  }
  /** Zapíše výřez; části mimo obraz zahodí a prázdné dlaždice nezakládá. */
  write(x, y, w, h, px) {
    for (let j = Math.floor(y / TILE); j * TILE < Math.min(y + h, this.h); j++) for (let i = Math.floor(x / TILE); i * TILE < Math.min(x + w, this.w); i++) {
      const x0 = Math.max(x, i * TILE), x1 = Math.min(x + w, (i + 1) * TILE, this.w), y0 = Math.max(y, j * TILE), y1 = Math.min(y + h, (j + 1) * TILE, this.h);
      let t = this.tile(i, j);
      for (let r = y0; r < y1; r++) {
        const line = px.subarray(((r - y) * w + x0 - x) * 4, ((r - y) * w + x1 - x) * 4);
        if (!t) { if (!line.some((v) => v)) continue; t = this.tile(i, j, true); }
        t.set(line, ((r - j * TILE) * TILE + x0 - i * TILE) * 4);
      }
    }
  }
  read(x, y, w, h) {
    const out = new Uint8Array(w * h * 4);
    for (let j = Math.max(0, Math.floor(y / TILE)); j < this.rows && j * TILE < y + h; j++) for (let i = Math.max(0, Math.floor(x / TILE)); i < this.cols && i * TILE < x + w; i++) {
      const t = this.tile(i, j);
      if (!t) continue;
      const x0 = Math.max(x, i * TILE), x1 = Math.min(x + w, (i + 1) * TILE), y0 = Math.max(y, j * TILE), y1 = Math.min(y + h, (j + 1) * TILE);
      for (let r = y0; r < y1; r++) out.set(t.subarray(((r - j * TILE) * TILE + x0 - i * TILE) * 4, ((r - j * TILE) * TILE + x1 - i * TILE) * 4), ((r - y) * w + x0 - x) * 4);
    }
    return out;
  }
  empty(i, j) { const t = this.tile(i, j); return !t || !t.some((v, k) => (k & 3) === 3 && v); }
}

const LIN = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const SRGB = Uint8Array.from({ length: 16385 }, (_, i) => { const c = i / 16384; return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)); });
/** Lanczosovo jádro šířky 2 pro přesné zmenšení na polovinu: osm vzorků na osu. */
const TAPS = (() => {
  const sinc = (x) => Math.sin(Math.PI * x) / (Math.PI * x);
  const w = [-3.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5].map((d) => sinc(d / 2) * sinc(d / 4)), s = w.reduce((a, b) => a + b);
  return w.map((v) => v / s);
})();
/** Zdrojové pixely, které filtr potřebuje za hranou výřezu. */
export const REACH = 3;

/** Zmenší výřez (2w + 2·REACH) × (2h + 2·REACH) na w × h. Průměruje ve světelné, ne v gama škále. */
export function halve(src, w, h) {
  const sw = 2 * w + 2 * REACH, sh = 2 * h + 2 * REACH;
  const f = new Float32Array(sw * sh * 4), mid = new Float32Array(w * sh * 4), out = new Uint8Array(w * h * 4);
  for (let i = 0; i < f.length; i += 4) {
    const a = src[i + 3];
    if (!a) continue;
    for (let c = 0; c < 3; c++) f[i + c] = a === 255 ? LIN[src[i + c]] : (LIN[Math.min(255, Math.round((src[i + c] * 255) / a))] * a) / 255;
    f[i + 3] = a / 255;
  }
  for (let y = 0; y < sh; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, p = (y * sw + 2 * x) * 4;
    for (let c = 0; c < 4; c++) { let s = 0; for (let k = 0; k < 8; k++) s += f[p + k * 4 + c] * TAPS[k]; mid[o + c] = s; }
  }
  const row = w * 4;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, p = 2 * y * row + x * 4, v = [0, 0, 0, 0];
    for (let c = 0; c < 4; c++) for (let k = 0; k < 8; k++) v[c] += mid[p + k * row + c] * TAPS[k];
    const a = Math.min(1, Math.max(0, v[3])), A = Math.round(a * 255);
    if (!A) continue;
    for (let c = 0; c < 3; c++) out[o + c] = Math.round((SRGB[Math.round(Math.min(1, Math.max(0, v[c] / a)) * 16384)] * A) / 255);
    out[o + 3] = A;
  }
  return out;
}
/** Nižší úroveň po dlaždicích; sousední pixely se čtou přes hranice, takže na nich nevzniká šev. */
export function reduce(level) {
  const out = new RawLevel(level.w >> 1, level.h >> 1);
  for (let j = 0; j < out.rows; j++) for (let i = 0; i < out.cols; i++) {
    if ([[0, 0], [1, 0], [0, 1], [1, 1]].every(([a, b]) => level.empty(2 * i + a, 2 * j + b))) continue;
    const s = 2 * TILE + 2 * REACH;
    out.write(i * TILE, j * TILE, TILE, TILE, halve(level.read(2 * i * TILE - REACH, 2 * j * TILE - REACH, s, s), TILE, TILE));
  }
  return out;
}
/** Dlaždice k uložení: obsah a přesah ze sousedů, barva bez násobení krytím. */
export function tileImage(level, i, j) {
  const s = TILE + 2 * GUTTER, px = level.read(i * TILE - GUTTER, j * TILE - GUTTER, s, s);
  for (let k = 0; k < px.length; k += 4) {
    const a = px[k + 3];
    if (a && a < 255) for (let c = 0; c < 3; c++) px[k + c] = Math.min(255, Math.round((px[k + c] * 255) / a));
  }
  return { px, side: s };
}

/** Hloubka jedné úrovně po dlaždicích bez přesahu: čte se přesně po pixelech, nefiltruje se. */
export class DepthLevel {
  tiles = new Map();
  constructor(w, h) { this.w = w; this.h = h; this.cols = Math.ceil(w / TILE); this.rows = Math.ceil(h / TILE); }
  tile(i, j, create = false) {
    const k = j * this.cols + i;
    let t = this.tiles.get(k);
    if (!t && create) this.tiles.set(k, (t = new Uint16Array(TILE * TILE)));
    return t;
  }
  /** Výřez musí začínat na hranici dlaždice. */
  write(x, y, w, h, v) {
    for (let j = y / TILE; j * TILE < Math.min(y + h, this.h); j++) for (let i = x / TILE; i * TILE < Math.min(x + w, this.w); i++) {
      const t = this.tile(i, j, true);
      for (let r = 0; r < TILE; r++) { const o = ((j * TILE - y + r) * w) + i * TILE - x; t.set(v.subarray(o, o + TILE), r * TILE); }
    }
  }
}
/**
 * Poloviční úroveň identifikační mapy: ID, které mají ze čtyř pixelů nejčastěji.
 * Při shodě vyhraje vyšší, tedy objekt před pozadím. ID se nikdy nemíchají.
 */
export function reduceIds(level) {
  const out = new DepthLevel(level.w >> 1, level.h >> 1), H = TILE / 2;
  const pick = (a, b, c, d) => {
    const n = (v) => (a === v) + (b === v) + (c === v) + (d === v);
    let best = a;
    for (const v of [b, c, d]) { const k = n(v) - n(best); if (k > 0 || (k === 0 && v > best)) best = v; }
    return best;
  };
  for (const [k, t] of level.tiles) {
    const i = k % level.cols, j = Math.floor(k / level.cols);
    if (i >> 1 >= out.cols || j >> 1 >= out.rows) continue;
    const o = out.tile(i >> 1, j >> 1, true), ox = (i & 1) * H, oy = (j & 1) * H;
    for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) { const q = 2 * y * TILE + 2 * x; o[(oy + y) * TILE + ox + x] = pick(t[q], t[q + 1], t[q + TILE], t[q + TILE + 1]); }
  }
  return out;
}
/** Poloviční úroveň: ze čtyř pixelů druhý nejbližší. Hrany se tím nenafukují a prvek přes polovinu pixelu nezmizí. */
export function reduceDepth(level) {
  const out = new DepthLevel(level.w >> 1, level.h >> 1), H = TILE / 2;
  for (const [k, t] of level.tiles) {
    const i = k % level.cols, j = Math.floor(k / level.cols), oi = i >> 1, oj = j >> 1;
    if (oi >= out.cols || oj >= out.rows) continue;
    const o = out.tile(oi, oj, true), ox = (i & 1) * H, oy = (j & 1) * H;
    for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
      const q = 2 * y * TILE + 2 * x, a = t[q], b = t[q + 1], c = t[q + TILE], d = t[q + TILE + 1];
      o[(oy + y) * TILE + ox + x] = Math.max(Math.min(Math.max(a, b), Math.max(c, d)), Math.min(a, b), Math.min(c, d));
    }
  }
  return out;
}
/**
 * Poloviční úroveň normál: průměr těch pixelů ze čtyř, které leží ve stejné hloubce
 * jako pixel vybraný pro poloviční hloubku. Normála tak patří témuž povrchu.
 */
export function reduceNormals(level, depth) {
  const out = new DepthLevel(level.w >> 1, level.h >> 1), H = TILE / 2, NEAR = 250; // asi 45 cm
  for (const [k, t] of level.tiles) {
    const i = k % level.cols, j = Math.floor(k / level.cols), d = depth.tile(i, j);
    if (i >> 1 >= out.cols || j >> 1 >= out.rows || !d) continue;
    const o = out.tile(i >> 1, j >> 1, true), ox = (i & 1) * H, oy = (j & 1) * H;
    for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
      const q = 2 * y * TILE + 2 * x, at = [q, q + 1, q + TILE, q + TILE + 1], [a, b, c, e] = at.map((p) => d[p]);
      const mid = Math.max(Math.min(Math.max(a, b), Math.max(c, e)), Math.min(a, b), Math.min(c, e)), same = at.filter((p) => d[p] && Math.abs(d[p] - mid) < NEAR);
      let v = t[same[0] ?? q];
      if (same.some((p) => t[p] !== v)) { const s = [0, 0, 0]; for (const p of same) decodeNormal(t[p]).forEach((w, n) => { s[n] += w; }); if (Math.hypot(...s) > 0.1) v = encodeNormal(s); }
      o[(oy + y) * TILE + ox + x] = v;
    }
  }
  return out;
}
/** Osvit jedné skupiny pro celé město. Bajty jsou odmocniny, průměruje se proto druhá mocnina. */
export class Field {
  constructor(w, h, v = new Uint8Array(w * h)) { this.w = w; this.h = h; this.v = v; }
  halve() {
    const w = this.w >> 1, h = this.h >> 1, o = new Uint8Array(w * h), v = this.v;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = 2 * y * this.w + 2 * x; o[y * w + x] = Math.round(Math.sqrt((v[i] ** 2 + v[i + 1] ** 2 + v[i + this.w] ** 2 + v[i + this.w + 1] ** 2) / 4)); }
    return new Field(w, h, o);
  }
  /** Výřez dlaždice s pixelem přesahu ze sousedů; na okraji obrazu se opakuje krajní pixel. */
  tile(i, j) {
    const o = new Uint8Array(FIELD * FIELD), c = (q, n) => Math.min(n - 1, Math.max(0, q));
    for (let y = 0; y < FIELD; y++) { const Y = j * HALF + y - 1; if (Y > this.h) break; for (let x = 0; x < FIELD; x++) { const X = i * HALF + x - 1; if (X <= this.w) o[y * FIELD + x] = this.v[c(Y, this.h) * this.w + c(X, this.w)]; } }
    return o;
  }
}
/** Poloviční úroveň svítících ploch: průměrná síla ze čtyř pixelů, skupina té nejsilnější. Skupiny se nemíchají. */
export function reduceGlow(level) {
  const out = new DepthLevel(level.w >> 1, level.h >> 1), H = TILE / 2, S = GLOW_STEPS;
  for (const [k, t] of level.tiles) {
    const i = k % level.cols, j = Math.floor(k / level.cols);
    if (i >> 1 >= out.cols || j >> 1 >= out.rows || !t.some((v) => v)) continue;
    const o = out.tile(i >> 1, j >> 1, true), ox = (i & 1) * H, oy = (j & 1) * H;
    for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
      const q = 2 * y * TILE + 2 * x, four = [t[q], t[q + 1], t[q + TILE], t[q + TILE + 1]].filter((v) => v);
      if (!four.length) continue;
      // Síla je odmocnina jasu, průměr se proto počítá z druhých mocnin přes všechny čtyři pixely.
      const best = four.reduce((a, b) => ((b - 1) % S > (a - 1) % S ? b : a)), s = Math.round(Math.sqrt(four.reduce((a, v) => a + ((v - 1) % S) ** 2, 0) / 4));
      o[(oy + y) * TILE + ox + x] = s ? 1 + Math.floor((best - 1) / S) * S + s : 0;
    }
  }
  return out;
}

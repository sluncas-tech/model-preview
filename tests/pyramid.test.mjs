import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUTTER, TILE } from '../src/mapa/grid.ts';
import { REACH, RawLevel, halve, reduce, tileImage } from '../tools/pyramid.mjs';

/** Obraz se zrnem, hranami a průhledným okrajem; barva násobená krytím. */
function picture(w, h) {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = Math.hypot(x - w / 2, y - h / 2) < w * 0.45 ? 255 : Math.hypot(x - w / 2, y - h / 2) < w * 0.455 ? 128 : 0, o = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) px[o + c] = Math.round(((((x * 7 + y * 13 * (c + 1)) ^ (x * y)) & 255) * a) / 255);
    px[o + 3] = a;
  }
  return px;
}
const W = 1400, H = 1160, px = picture(W, H);
const filled = (step) => { const l = new RawLevel(W, H); for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) { const c = new RawLevel(W, H); c.write(0, 0, W, H, px); l.write(x, y, step, step, c.read(x, y, step, step)); } return l; };
const level = filled(TILE);

test('výřezy se složí zpět beze změny, ať jsou jakkoli velké', () => {
  assert.deepEqual(level.read(0, 0, W, H), px);
  assert.deepEqual(filled(2 * TILE).read(0, 0, W, H), px);
});
test('zmenšení po dlaždicích je totožné se zmenšením celého obrazu', () => {
  const whole = halve(level.read(-REACH, -REACH, W + 2 * REACH, H + 2 * REACH), W / 2, H / 2);
  assert.deepEqual(reduce(level).read(0, 0, W / 2, H / 2), whole);
});
test('zmenšení zachová stálou barvu a průměruje světlo', () => {
  const s = 2 * 8 + 2 * REACH, flat = new Uint8Array(s * s * 4).fill(0).map((_, i) => [120, 60, 200, 255][i & 3]);
  const o = halve(flat, 8, 8);
  for (let i = 0; i < o.length; i++) assert.ok(Math.abs(o[i] - [120, 60, 200, 255][i & 3]) <= 1);
  const stripes = new Uint8Array(s * s * 4).map((_, i) => ((i & 3) === 3 || ((i >> 2) % s) & 1 ? 255 : 0));
  assert.ok(Math.abs(halve(stripes, 8, 8)[(8 * 4 + 4) * 4] - 188) <= 2); // polovina světla je 188, ne 128
});
test('přesah dlaždice je obsah souseda a mimo obraz průhledno', () => {
  const s = TILE + 2 * GUTTER, a = tileImage(level, 0, 0), b = tileImage(level, 1, 0), p = (t, x, y) => [...t.px.subarray((y * s + x) * 4, (y * s + x) * 4 + 4)];
  for (let y = 0; y < s; y++) for (let g = 0; g < 2 * GUTTER; g++) assert.deepEqual(p(a, TILE + g, y), p(b, g, y));
  for (let y = 0; y < s; y++) assert.deepEqual(p(a, 0, y), [0, 0, 0, 0]);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEVELS, TILE, budgetTiles, compose, extent, keyOf, levelSize, pickLevel, plan, project, visible } from '../src/mapa/grid.ts';

/** Plné město dané velikosti v dlaždicích nejvyšší úrovně. */
const city = (n) => ({ levels: LEVELS.map((px, l) => { const s = levelSize([n * TILE, n * TILE], l); return { px, ...s, present: Array(s.rows).fill('1'.repeat(s.cols)), count: 0, bytes: 0 }; }) });
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);

test('průmět: každá osa měří 36 px na metr a má správný směr', () => {
  const o = project(0, 0, 0);
  for (const [p, sx, sy] of [[[1, 0, 0], 1, 1], [[0, 0, 1], -1, 1], [[0, 1, 0], 0, -1]]) {
    const q = project(...p);
    near(Math.hypot(q[0] - o[0], q[1] - o[1]), 36);
    assert.equal(Math.sign(Math.round(q[0])), sx); assert.equal(Math.sign(q[1]), sy);
  }
});
test('obálka: celé pixely, beze zbytku na všech úrovních a nic se neořízne', () => {
  const b = { u0: -2897.3, v0: -2041.9, u1: 2903.8, v1: 1731.2 }, e = extent(b);
  for (const v of [...e.origin, ...e.size]) assert.equal(v % 4, 0);
  assert.ok(b.u0 + e.origin[0] >= 4 && b.v0 + e.origin[1] >= 4 && b.u1 + e.origin[0] <= e.size[0] - 4 && b.v1 + e.origin[1] <= e.size[1] - 4);
  for (let l = 1; l < LEVELS.length; l++) assert.equal(levelSize(e.size, l).w * 2, levelSize(e.size, l - 1).w);
});
test('výběr úrovně: nikdy se nezvětšuje o víc než 10 %', () => {
  assert.equal(pickLevel(1), 0); assert.equal(pickLevel(0.5), 1); assert.equal(pickLevel(0.25), 2);
  assert.equal(LEVELS[pickLevel(10.3 / 36)], 18);
  assert.equal(LEVELS[pickLevel((10.3 * 2.75) / 36)], 36);
  for (let s = 0.1; s < 1; s += 0.003) assert.ok(s * 2 ** pickLevel(s) <= 1.1 + 1e-9);
});
test('viditelné dlaždice pokryjí celý výřez, žádná není navíc', () => {
  const m = city(60);
  for (let n = 0; n < 400; n++) {
    const c = { u: 9000 + n * 37.7, v: 10000 + n * 21.3, scale: 0.2 + (n % 90) / 100, w: 1220, h: 2712 }, l = pickLevel(c.scale), s = TILE * 2 ** l;
    const set = new Set(visible(m, c, l).map(keyOf));
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) {
      const u = c.u + ((x - 0.5) * (c.w - 1e-6)) / c.scale, v = c.v + ((y - 0.5) * (c.h - 1e-6)) / c.scale;
      assert.ok(set.has(keyOf({ level: l, i: Math.floor(u / s), j: Math.floor(v / s) })));
    }
    assert.ok(set.size <= (Math.ceil(c.w / c.scale / s) + 1) * (Math.ceil(c.h / c.scale / s) + 1));
  }
});
test('náhrada za chybějící dlaždici: správný výřez a plocha beze zbytku', () => {
  const m = city(16), t = { level: 0, i: 7, j: 10 };
  const only = (...k) => (q) => k.includes(keyOf(q));
  let r = compose(m, t, only('2/1/2'));
  assert.deepEqual([r.pieces[0].sx, r.pieces[0].sy, r.pieces[0].size], [384, 256, 128]);
  // Výřez ukazuje na stejné místo obrazu jako kreslený obdélník.
  const p = r.pieces[0]; assert.equal((p.from.i * TILE + p.sx) * 4, p.u0); assert.equal((p.from.j * TILE + p.sy) * 4, p.v0);
  assert.equal(compose(m, t, only('1/3/5', '2/1/2')).pieces[0].from.level, 1);
  assert.equal(compose(m, t, () => false).missing, 1);
  r = compose(m, { level: 1, i: 3, j: 5 }, only('0/6/10', '0/7/11'));
  assert.equal(r.pieces.length, 2); assert.equal(r.missing, 0.5);
});
test('strop paměti stačí na nejhorší výřez s okolím a nezávisí na velikosti města', () => {
  for (const [w, h] of [[1220, 2712], [2712, 1220], [1920, 1080], [2560, 1440], [390, 844]]) {
    const limit = budgetTiles(w, h);
    for (const n of [12, 400]) for (let s = 0.14; s <= 2; s += 0.013) {
      const u = (n * TILE) / 2 + 255, size = plan(city(n), { u, v: u, scale: s, w, h }).wanted.length;
      if (s >= 0.25) assert.ok(size <= limit, `${w}×${h}, město ${n}, měřítko ${s.toFixed(2)}: ${size} > ${limit}`);
    }
  }
});
test('prázdné dlaždice se nepožadují', () => {
  const m = city(4); m.levels[0].present[1] = '0110';
  assert.ok(!visible(m, { u: 1024, v: 1024, scale: 1, w: 4000, h: 4000 }, 0).some((t) => t.j === 1 && (t.i === 0 || t.i === 3)));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Lru } from '../src/mapa/cache.ts';
import { LEVELS, TILE, budgetTiles, keyOf, levelSize, plan } from '../src/mapa/grid.ts';

test('strop se nepřekročí, vyřadí se nejstarší a nic viditelného', () => {
  const freed = [], c = new Lru(3, (v) => freed.push(v)), no = () => false;
  for (const k of ['a', 'b', 'c']) c.put(k, () => k, no);
  c.get('a');
  c.put('d', () => 'd', no);
  assert.deepEqual(freed, ['b']);
  assert.ok(c.put('e', () => 'e', (k) => k === 'c')); assert.deepEqual(freed, ['b', 'a']);
  assert.equal(c.put('f', () => assert.fail('nemá se vytvořit'), () => true), false);
  assert.equal(c.size, 3); assert.equal(c.peak, 3);
  c.clear(); assert.equal(c.size, 0); assert.equal(freed.length, 5);
});
test('průjezd velkým městem: paměť zůstane pod stropem a viditelné dlaždice v ní', () => {
  const n = 300, m = { levels: LEVELS.map((px, l) => { const s = levelSize([n * TILE, n * TILE], l); return { px, ...s, present: Array(s.rows).fill('1'.repeat(s.cols)) }; }) };
  const w = 1220, h = 2712, limit = budgetTiles(w, h);
  let live = 0;
  const c = new Lru(limit, () => live--);
  for (let k = 0; k < 1500; k++) {
    const cam = { u: 4000 + k * 90, v: 5000 + k * 88, scale: 0.28 + 0.7 * (0.5 + 0.5 * Math.sin(k / 40)), w, h }, p = plan(m, cam), want = new Set(p.wanted.map(keyOf));
    for (const t of p.wanted) assert.ok(c.put(keyOf(t), () => { live++; return 1; }, (q) => want.has(q)));
    for (const t of p.need) assert.ok(c.has(keyOf(t)));
    assert.ok(live <= limit && live === c.size);
  }
  assert.ok(c.evicted > 1000);
});

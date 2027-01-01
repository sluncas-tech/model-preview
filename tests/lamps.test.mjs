import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { TILE } from '../src/mapa/grid.ts';
import { FIELD, GROUPS, HALF, glowCode, glowOf, intensityAt, packLamps, soon, unpackLamps } from '../src/mapa/lamps.ts';
import { flicker } from '../src/mapa/lamplight.ts';
import { DepthLevel, Field, reduceGlow } from '../tools/pyramid.mjs';
import { SETS } from '../tools/server.mjs';

const N = FIELD * FIELD;
test('skupiny se rozsvěcují postupně, v poledne nesvítí nic a ve 22 hodin všechno', () => {
  assert.equal(GROUPS.length, 5);
  for (const g of GROUPS) {
    for (const h of [6, 9, 12, 15, 17.5]) assert.equal(intensityAt(g, h), 0, `${g.id} v ${h} h`);
    assert.equal(intensityAt(g, 22), 1); assert.equal(intensityAt(g, 46), 1);
    let a = intensityAt(g, 12), up = 0, down = 0;
    for (let h = 12; h <= 36; h += 1 / 60) { const b = intensityAt(g, h); assert.ok(b >= 0 && b <= 1 && Math.abs(b - a) < 0.06, 'žádný skok'); if (b > a && !up) up = h; if (b < a && !down) down = h; a = b; }
    assert.ok(up > 17 && down > up, 'jeden náběh a jeden útlum');
  }
  const start = GROUPS.map((g) => g.on[0]);
  assert.deepEqual([...start].sort((a, b) => a - b), start);
  assert.ok(soon(17.5, 0.5)); assert.ok(!soon(15, 0.5)); assert.ok(soon(22, 0)); assert.ok(!soon(8, 4));
});
test('dlaždice umělého světla se zabalí beze změny a prázdné části se neukládají', () => {
  const f = (k) => Uint8Array.from({ length: N }, (_, i) => (i * k + (i >> 7)) & 255), glow = Uint8Array.from({ length: TILE * TILE }, (_, i) => (i % 97 ? 0 : 1 + (i % 250)));
  const a = f(3), c = f(7), e = f(1), t = unpackLamps(packLamps([a, new Uint8Array(N), c, null, e], glow));
  assert.equal(t.mask, 0b110101);
  for (let i = 0; i < N; i++) assert.deepEqual([t.four[4 * i], t.four[4 * i + 1], t.four[4 * i + 2], t.four[4 * i + 3], t.fifth[i]], [a[i], 0, c[i], 0, e[i]]);
  assert.deepEqual(t.glow, glow);
  assert.equal(packLamps([null, new Uint8Array(N), null, null, null], new Uint8Array(TILE * TILE)), null);
  const only = unpackLamps(packLamps([null, null, null, null, e], null));
  assert.ok(!only.four && only.fifth && !only.glow);
  assert.throws(() => unpackLamps(new Uint8Array(50).fill(1)), /Poškozené/);
});
test('kód svítící plochy drží skupinu i sílu a zmenšení skupiny nemíchá', () => {
  assert.equal(glowCode(3, 0), 0);
  for (let g = 0; g < 5; g++) for (const s of [0.05, 0.5, 1]) { const q = glowOf(glowCode(g, s)); assert.equal(q.group, g); assert.ok(Math.abs(q.strength - s) < 0.02); assert.ok(glowCode(g, s) < 256); }
  const a = new DepthLevel(TILE, TILE), t = a.tile(0, 0, true), one = glowCode(4, 1), weak = glowCode(1, 0.4);
  t.set([one, one, one, 0, 0, 0], 0); t.set([one, one, weak, 0, 0, 0], TILE);
  const o = reduceGlow(a).tile(0, 0);
  assert.equal(o[0], one);
  assert.equal(glowOf(o[1]).group, 4); assert.ok(glowOf(o[1]).strength < 0.6);
  assert.equal(o[2], 0);
});
test('osvit: poloviční úroveň průměruje jas a přesah dlaždic je shodný se sousedem', () => {
  const w = 600, h = 300, v = Uint8Array.from({ length: w * h }, (_, i) => ((i % w) * 3 + Math.floor(i / w) * 5) & 255), f = new Field(w, h, v), a = f.tile(0, 0), b = f.tile(1, 0);
  for (let y = 0; y < FIELD; y++) { assert.equal(a[y * FIELD + HALF + 1], b[y * FIELD + 1]); assert.equal(a[y * FIELD + HALF], b[y * FIELD]); }
  assert.equal(a[FIELD + 1], v[0]); assert.equal(a[0], v[0], 'kraj obrazu se opakuje');
  const q = new Field(4, 2, Uint8Array.from([200, 200, 0, 0, 200, 200, 0, 100])).halve();
  assert.deepEqual([...q.v], [200, 50]);
});
test('neon bliká jen krátce a závisí jen na čase', () => {
  let dim = 0, n = 0;
  for (let t = 0; t < 300; t += 0.02) { const k = flicker(t); assert.ok(k > 0 && k <= 1); assert.equal(k, flicker(t)); n++; if (k < 1) dim++; }
  assert.ok(dim > 0 && dim / n < 0.12);
});
const ids = existsSync(SETS) ? readdirSync(SETS).filter((d) => existsSync(join(SETS, d, 'manifest.json'))) : [];
for (const id of ids) test(`upečená sada ${id}: pět skupin, svítící plochy a seznam zdrojů`, () => {
  const m = JSON.parse(readFileSync(join(SETS, id, 'manifest.json'), 'utf8')), L = m.lamps, list = JSON.parse(readFileSync(join(SETS, id, L.sources), 'utf8'));
  assert.deepEqual(L.groups.map((g) => g.id), GROUPS.map((g) => g.id));
  assert.equal(new Set(list.zdroje.map((q) => q.id)).size, list.zdroje.length, 'žádný zdroj se nezapočítá dvakrát');
  L.groups.forEach((g, k) => { assert.ok(g.sources > 0 && g.tiles[0] > 0, g.id); assert.equal(g.sources, list.zdroje.filter((q) => q.group === k).length); });
  for (const q of list.zdroje) assert.ok(q.reach > 0 && q.power > 0 && q.position.every(Number.isFinite) && (q.normal === null || Math.abs(Math.hypot(...q.normal) - 1) < 0.01));
  assert.ok(L.neon && existsSync(join(SETS, id, L.neon.path)));
  assert.equal(inflateRawSync(readFileSync(join(SETS, id, L.neon.path))).length, 2 * L.neon.size[0] * L.neon.size[1]);
  for (const [l, V] of m.levels.entries()) {
    const tiles = new Map(), seen = [0, 0, 0, 0, 0, 0];
    for (let j = 0; j < V.rows; j++) for (let i = 0; i < V.cols; i++) {
      const f = join(SETS, id, L.path.replace('{px}', V.px).replace('{i}', i).replace('{j}', j)), has = L.present[l][j][i] === '1';
      assert.equal(existsSync(f), has, f);
      if (!has) continue;
      const t = unpackLamps(new Uint8Array(inflateRawSync(readFileSync(f))));
      for (let g = 0; g < 6; g++) if (t.mask & (1 << g)) seen[g]++;
      tiles.set(`${i}_${j}`, t);
    }
    assert.deepEqual(seen.slice(0, 5), L.groups.map((g) => g.tiles[l])); assert.equal(seen[5], L.glow.tiles[l]);
    // Přesah každé dlaždice je přesně krajní sloupec souseda, na hraně proto nevznikne šev.
    for (const [k, t] of tiles) { const [i, j] = k.split('_').map(Number), r = tiles.get(`${i + 1}_${j}`); if (!t.four || !r?.four) continue; for (let y = 1; y <= HALF; y++) for (let g = 0; g < 4; g++) assert.equal(t.four[4 * (y * FIELD + HALF + 1) + g], r.four[4 * (y * FIELD + 1) + g]); }
  }
});

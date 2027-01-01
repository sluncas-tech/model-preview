import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import { GUTTER, TILE, levelSize } from '../src/mapa/grid.ts';
import { MAX_IDS, idAt, packIds, unpackIds } from '../src/mapa/ids.ts';
import { Marks } from '../src/mapa/marks.ts';
import { nearestId } from '../src/mapa/picker.ts';
import { codeOf, targetOf } from '../src/mapa/selection.ts';
import { Tap } from '../src/mapa/tap.ts';
import { TileMap } from '../src/mapa/tiles.ts';
import { DepthLevel, reduceIds } from '../tools/pyramid.mjs';
import { SETS } from '../tools/server.mjs';

const N = TILE * TILE, plain = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
test('identifikační mapa se zabalí a rozbalí beze změny', () => {
  const v = new Uint16Array(N);
  for (let i = 0; i < N; i++) v[i] = [0, 7, 300, 65535, 1][(i * 31 + (i >> 9)) % 5];
  const t = unpackIds(plain(packIds(v)));
  assert.deepEqual([...t.ids], [1, 7, 300, 65535]);
  for (let i = 0; i < N; i++) assert.equal(idAt(t, i % TILE, Math.floor(i / TILE)), v[i]);
  assert.equal(packIds(new Uint16Array(N)), null, 'prázdná dlaždice se neukládá');
  assert.throws(() => packIds(Uint16Array.from({ length: N }, (_, i) => (i % (MAX_IDS + 1)) + 1)), /nejvýš/);
  assert.throws(() => unpackIds(new ArrayBuffer(100)), /Poškozená/);
});
test('zmenšení ID vybírá většinu a nikdy nevytvoří nové číslo', () => {
  const a = new DepthLevel(2 * TILE, TILE), t = a.tile(0, 0, true), u = a.tile(1, 0, true), known = [0, 3, 200, 4000];
  for (let k = 0; k < N; k++) { t[k] = known[(k * 7 + (k >> 5)) % 4]; u[k] = known[(k * 3 + (k >> 11)) % 4]; }
  t.set([5, 5, 0, 9], 0); t.set([5, 9, 9, 0], TILE); // vlevo většina 5, vpravo shoda 0 a 9: dům má přednost před pozadím
  const r = reduceIds(a).tile(0, 0, false);
  assert.deepEqual([...r.slice(0, 2)], [5, 9]);
  for (let y = 0; y < TILE / 2; y++) for (let x = 0; x < TILE; x++) {
    const src = x < TILE / 2 ? t : u, q = 2 * y * TILE + 2 * (x % (TILE / 2)), four = [src[q], src[q + 1], src[q + TILE], src[q + TILE + 1]], v = r[y * TILE + x], n = (w) => four.filter((e) => e === w).length;
    assert.ok(four.includes(v) && four.every((w) => n(w) <= n(v)));
  }
});
test('bod obrazu najde správnou dlaždici a pixel ve všech úrovních, chybějící data nic nevyberou', () => {
  const size = [2048, 1536], levels = [0, 1, 2].map((l) => { const q = levelSize(size, l); return { px: 36 >> l, ...q, present: Array.from({ length: q.rows }, () => '1'.repeat(q.cols)) }; });
  const map = new TileMap({ levels, size, ids: {} }, '', { release() {} }, 99, () => {});
  const sample = (level, x, y) => 1 + level * 7 + (Math.floor(x / 3) * 5 + Math.floor(y / 5) * 11) % 50;
  for (const level of [0, 1, 2]) {
    map.last.level = level;
    const L = levels[level];
    assert.equal(map.idAt(100, 100), null, 'dlaždice ještě není');
    for (let j = 0; j < L.rows; j++) for (let i = 0; i < L.cols; i++) map.cache.put(`${level}/${i}/${j}`, () => ({ ids: unpackIds(plain(packIds(Uint16Array.from({ length: N }, (_, k) => sample(level, i * TILE + (k % TILE), j * TILE + Math.floor(k / TILE)))))) }), () => true);
    const k = 2 ** level;
    for (const x of [0, 511, 512, 513, 1023, 1024, L.w - 1]) for (const y of [0, 511, 512, L.h - 1]) if (x < L.w && y < L.h) for (const e of [0, k - 0.01]) assert.equal(map.idAt(x * k + e, y * k + e), sample(level, x, y), `${level} ${x} ${y}`);
    assert.equal(map.idAt(-1, 5), 0); assert.equal(map.idAt(size[0] + 5, 5), 0);
  }
});
test('barvy dostane jen dlaždice, které se označení týká', () => {
  const t = { ids: Uint16Array.from([4, 9]), index: new Uint8Array(N) }, k = new Marks();
  assert.equal(k.style(t), null);
  k.chosen = 9; k.family.set(4, 1); k.family.set(77, 0);
  const s = k.style(t);
  assert.deepEqual([s.length, s.chosen], [3, 2]);
  assert.equal(s.families[3], 0); assert.ok(s.families[7] > 0); assert.equal(s.families[11], 0);
  assert.equal(k.style({ ids: Uint16Array.from([5]), index: t.index }), null);
  assert.equal(k.style(null), null);
  k.enabled = false; assert.equal(k.style(t), null);
});
test('klepnutí se liší od posunu, dlouhého stisku, dvou prstů a zastavení doběhu', () => {
  const t = new Tap(), p = (x, y = 0) => ({ x, y });
  t.press(1, p(0), 0, true); t.move(p(5)); assert.equal(t.release(1, p(6), 200), true);
  t.press(1, p(0), 0, true); t.move(p(30)); t.move(p(1)); assert.equal(t.release(1, p(0), 200), false, 'posun tam a zpět');
  t.press(1, p(0), 0, false); assert.equal(t.release(1, p(6), 100), false, 'myš má menší rezervu');
  t.press(1, p(0), 0, true); assert.equal(t.release(1, p(0), 900), false, 'dlouhý stisk');
  t.press(1, p(0), 0, true); t.press(2, p(50), 10, true); assert.equal(t.release(2, p(50), 60), false); assert.equal(t.release(1, p(0), 90), false, 'dva prsty');
  t.press(1, p(0), 0, true, true); assert.equal(t.release(1, p(0), 90), false, 'zastavený doběh');
  t.press(1, p(0), 0, true); t.cancel(1); t.press(1, p(0), 0, true); assert.equal(t.release(1, p(0), 90), true);
});
test('z okolí dotyku se vybere nejbližší viditelný objekt v dosahu', () => {
  const n = 9, px = new Uint8Array(n * n * 4), put = (x, y, id) => { px[(y * n + x) * 4] = id & 255; px[(y * n + x) * 4 + 1] = id >> 8; };
  assert.equal(nearestId(px, n, 4), 0);
  put(8, 8, 3); assert.equal(nearestId(px, n, 4), 0, 'roh je dál než poloměr');
  put(1, 4, 300); assert.equal(nearestId(px, n, 4), 300);
  put(5, 4, 2); assert.equal(nearestId(px, n, 4), 2);
});
test('výběr se zapíše do adresy a přečte zpět, nesmysl nevybere nic', () => {
  for (const s of ['dum-3', 'chodec-12', 'vuz-4']) assert.equal(codeOf(targetOf(s)), s);
  for (const s of [null, '', 'dum-0', 'dum-3x', 'kun-1', 'vuz--1']) assert.equal(targetOf(s), null);
});
const ids = existsSync(SETS) ? readdirSync(SETS).filter((d) => existsSync(join(SETS, d, 'manifest.json'))) : [];
for (const id of ids) test(`upečená sada ${id}: identifikační mapa odpovídá manifestu i obrazu`, async () => {
  const m = JSON.parse(readFileSync(join(SETS, id, 'manifest.json'), 'utf8')), known = new Set(m.objects.map((o) => o.id)), area = new Map();
  assert.equal(known.size, m.objects.length, 'ID jsou jedinečná');
  assert.ok(m.objects.some((o) => o.type === 'kostel') && m.objects.every((o) => o.name && o.zone && o.pixels > 0));
  let clear = 0;
  for (const [l, L] of m.levels.entries()) for (let j = 0; j < L.rows; j++) for (let i = 0; i < L.cols; i++) {
    const name = (p) => join(SETS, id, p.replace('{px}', L.px).replace('{i}', i).replace('{j}', j)), f = name(m.ids.path), has = m.ids.present[l][j][i] === '1';
    assert.equal(existsSync(f), has, f);
    if (!has) continue;
    const t = unpackIds(plain(inflateRawSync(readFileSync(f))));
    for (const q of t.ids) assert.ok(known.has(q), `${f}: ID ${q}`);
    const picture = l === 1 ? await sharp(name(m.path)).ensureAlpha().raw().toBuffer() : null, s = TILE + 2 * GUTTER;
    for (let k = 0; k < N; k++) {
      const q = t.index[k];
      assert.ok(q <= t.ids.length);
      if (!q) continue;
      if (l === 0) area.set(t.ids[q - 1], (area.get(t.ids[q - 1]) ?? 0) + 1);
      if (picture && !picture[((Math.floor(k / TILE) + GUTTER) * s + (k % TILE) + GUTTER) * 4 + 3]) clear++;
    }
  }
  assert.equal(clear, 0, 'dům nesmí ležet na průhledném místě obrazu');
  for (const o of m.objects) assert.equal(area.get(o.id), o.pixels, `viditelná plocha ${o.id}`);
});

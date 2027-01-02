import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { MODES, label, planRuns } from '../src/mapa/energy.ts';
import { GROUPS } from '../src/mapa/lamps.ts';
import { CHUNK, FREE, LAYERS, LOCAL_VERSION, LUMA, RADIUS, TAPS, encodeLight, packLocal, readLayer, sampleLocal, unpackLocal } from '../src/mapa/local.ts';
import { ROOT, SETS } from '../tools/server.mjs';
import { identity } from '../tools/version.mjs';

const grid = (nx, nz) => ({ x0: -10, z0: 5, step: 0.5, nx, nz, max: 12, anchor: 1 });
test('mapa světla objektů: řídké uložení beze ztráty, prázdná dlaždice nic nestojí', () => {
  const g = grid(70, 41), layers = Array.from({ length: LAYERS }, (_, l) => Uint8Array.from({ length: g.nx * g.nz }, (_, i) => (l === 1 ? 0 : l === 2 ? (i % g.nx > 66 ? 9 : 0) : (i * (l + 3) + (i >> 5)) & 255)));
  const { body, tiles } = packLocal(layers, g);
  assert.deepEqual(unpackLocal(body, g), layers);
  assert.equal(tiles[0], 6); assert.equal(tiles[1], 0); assert.equal(tiles[2], 2);
  assert.equal(body.length, LAYERS * 1 + tiles.reduce((a, b) => a + b) * CHUNK * CHUNK);
  assert.throws(() => unpackLocal(body.subarray(0, body.length - 5), g), /Poškozená/);
});
test('mapa světla objektů: odmocninové uložení drží 8 bitů přesně dost', () => {
  for (const e of [0, 0.02, 0.3, 1, 4, 11.9]) { const v = encodeLight(e) / 255; assert.ok(Math.abs(v * v * 12 - e) <= 0.03 * Math.sqrt(e) + 0.0001, String(e)); }
  assert.equal(encodeLight(50), 255); assert.equal(encodeLight(-1), 0);
});
test('vzorkování: rovnoměrné světlo nezmění, zeď do objektu neprosvítá ani ho neztmaví', () => {
  const g = grid(40, 40), n = g.nx * g.nz, wall = (i) => i % g.nx >= 20, flat = Array.from({ length: LAYERS }, () => new Uint8Array(n).fill(128));
  const near = sampleLocal(flat, g, 0, 15); for (const v of near) assert.ok(Math.abs(v - 12 * (128 / 255) ** 2) < 1e-9);
  // Vpravo od x = 0 je dům s jasnou místností uvnitř; objekt stojí půl metru od zdi.
  const lit = flat.map((_, l) => Uint8Array.from({ length: n }, (_, i) => (l === FREE ? (wall(i) ? 0 : 255) : wall(i) && i % g.nx > 21 ? 255 : 60)));
  for (const r of [0, RADIUS, 1.5]) { const v = sampleLocal(lit, g, -0.5, 15, r)[0]; assert.ok(Math.abs(v - 12 * (60 / 255) ** 2) < 0.02, `${r}: ${v}`); }
  assert.ok(Number.isFinite(sampleLocal(lit, g, 5, 15)[0]));
  // Za okrajem mapy platí kraj.
  assert.equal(readLayer(flat[0], g, 1e3, -1e3), 128 / 255);
});
test('vzorkování: přechod přes ostrou hranici je plynulý a široký podle poloměru', () => {
  const g = grid(60, 20), edge = Array.from({ length: LAYERS }, (_, l) => Uint8Array.from({ length: 1200 }, (_, i) => (l === FREE || i % 60 < 30 ? 255 : 0)));
  const width = (r) => { let a = 0, b = 0, most = 0, last = null; for (let x = 0; x < 10; x += 0.0258) { const v = sampleLocal(edge, g, x, 10, r)[0] / 12; if (v > 0.9) a = x; if (v > 0.1) b = x; if (last !== null) most = Math.max(most, Math.abs(v - last)); last = v; } return [b - a, most]; };
  const [w0] = width(0), [w1, step] = width(RADIUS), [w2] = width(1.5);
  assert.ok(w0 < w1 && w1 < w2 && w1 > 0.5 && w1 < 1.5, `${w0} ${w1} ${w2}`);
  assert.ok(step < 0.08, `chodec za snímek nejvýš 8 %: ${step}`);
  assert.ok(TAPS[0][0] === 0 && TAPS.every(([a, b]) => a * a + b * b <= 1)); assert.equal(LUMA.length, GROUPS.length);
});
test('energie: srovnání D2 střídá pořadí a starší běhy si nechají jméno', () => {
  const modes = MODES.filter((m) => ['E4', 'E5'].includes(m.id)), plan = planRuns(modes, 3, 'srovnat');
  assert.deepEqual(plan.map((q) => `${label(q.mode.id, q.d2)}/${q.r}`), ['E4/1', 'E4+D2/1', 'E5+D2/1', 'E5/1', 'E4+D2/2', 'E4/2', 'E5/2', 'E5+D2/2', 'E4/3', 'E4+D2/3', 'E5+D2/3', 'E5/3']);
  assert.deepEqual(planRuns(modes, 1, 'vyp').map((q) => q.d2), [false, false]); assert.deepEqual(planRuns(modes, 1, 'zap').map((q) => q.d2), [true, true]);
  assert.equal(label('E4', undefined), 'E4');
});
test('identita kódu: commit a neuložené změny, bez gitu nic nehádá', () => {
  assert.deepEqual(identity(tmpdir()), { sha: '', dirty: null });
  if (!existsSync(join(ROOT, '.git'))) return;
  const own = identity();
  assert.equal(own.sha, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()); assert.equal(typeof own.dirty, 'boolean');
});
for (const id of existsSync(SETS) ? readdirSync(SETS).filter((d) => existsSync(join(SETS, d, 'manifest.json'))) : []) {
  const m = JSON.parse(readFileSync(join(SETS, id, 'manifest.json'), 'utf8')), a = m.actors;
  test(`upečená sada ${id}: mapa světla objektů`, { skip: !a && 'starší sada' }, () => {
    const file = readFileSync(join(SETS, id, a.path)), layers = unpackLocal(inflateRawSync(file), a), routes = JSON.parse(readFileSync(join(SETS, id, m.traffic), 'utf8')).routes;
    assert.equal(a.version, LOCAL_VERSION); assert.equal(file.length, a.bytes); assert.match(a.code.sha, /^[0-9a-f]{40}$/); assert.equal(a.sources, JSON.parse(readFileSync(join(SETS, id, m.lamps.sources), 'utf8')).zdroje.length);
    assert.ok(a.drift < 0.3, 'jedna výšková úroveň odpovídá všem trasám');
    let bright = 0;
    for (const r of routes) for (let q = 0; q < r.pts.length; q += 3) {
      const x = r.pts[q] / 100, z = r.pts[q + 2] / 100, i = Math.floor((x - a.x0) / a.step), j = Math.floor((z - a.z0) / a.step);
      if (i < 0 || j < 0 || i >= a.nx || j >= a.nz) continue;
      assert.equal(layers[FREE][j * a.nx + i], 255, `${r.name} vede volným prostorem`);
      for (let g = 0; g < GROUPS.length; g++) assert.ok(layers[g][j * a.nx + i] < 255, `${r.name}: rozsah stačí`);
      bright = Math.max(bright, ...sampleLocal(layers, a, x, z));
    }
    assert.ok(bright > 1, 'na trasách někde opravdu svítí');
  });
}

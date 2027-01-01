import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { GROUND_STEP, packDepth, quantize, towards, unpackDepth } from '../src/mapa/depth.ts';
import { TILE, project } from '../src/mapa/grid.ts';
import { WORLD_GLSL } from '../src/mapa/gl.ts';
import { STRIDE, car, pedestrian } from '../src/mapa/models.ts';
import { LOADS, PER_ACTOR, Path, populate, pose } from '../src/mapa/traffic.ts';
import { DepthLevel, reduceDepth } from '../tools/pyramid.mjs';
import { SETS } from '../tools/server.mjs';

test('hloubka: balení je bezztrátové i na hranách a krajních hodnotách', () => {
  const s = 64, v = new Uint16Array(s * s);
  for (let y = 0, i = 0; y < s; y++) for (let x = 0; x < s; x++, i++) v[i] = x < 9 ? 0 : x > 50 ? (y & 1 ? 65535 : 0) : y > 40 ? (x * 7919 * (y + 3)) & 0xffff : 20000 + 31 * x - 57 * y;
  assert.deepEqual(unpackDepth(packDepth(v, s), s), v);
  assert.throws(() => unpackDepth(new Uint8Array(3), s));
});
test('hloubka: 16 bitů znamená chybu do 1 mm a krok na zemi odpovídá projekci', () => {
  const lo = -64, hi = 53;
  for (const d of [-63.9, 0, 12.3456, 52.9]) assert.ok(Math.abs(lo + ((quantize(d, lo, hi) - 1) / 65534) * (hi - lo) - d) < 0.001);
  // Posun po zemi přímo ke kameře: x i z rostou stejně, v obraze o dva pixely dolů.
  const e = 1 / 36;
  assert.ok(Math.abs(project(e, 0, e)[1] - 1) < 1e-9);
  assert.ok(Math.abs(towards(e, 0, e) - GROUND_STEP) < 1e-9);
});
test('zmenšení hloubky vybere druhý nejbližší vzorek a nemíchá popředí s pozadím', () => {
  const l = new DepthLevel(2 * TILE, 2 * TILE), v = new Uint16Array(4 * TILE * TILE).fill(100);
  v[0] = 900; // jediný bližší pixel zmizí
  v[2] = 900; v[3] = 800; // dva zůstanou
  v[2 * TILE * 2 + TILE * 2 - 2] = 700; v[2 * TILE * 2 + TILE * 2 - 1] = 700;
  l.write(0, 0, 2 * TILE, 2 * TILE, v);
  const o = reduceDepth(l).tile(0, 0);
  assert.equal(o[0], 100); assert.equal(o[1], 800); assert.equal(o[TILE + TILE - 1], 700);
  assert.ok(o.every((q) => [100, 700, 800, 900].includes(q)));
});
test('shader promítá stejně jako mřížka obrazu', () => {
  const [, k] = /p\.x-p\.z\)\*([\d.]+)/.exec(WORLD_GLSL);
  assert.ok(Math.abs(project(1, 0, 0)[0] - Number(k)) < 1e-9);
  assert.match(WORLD_GLSL, /\(p\.x\+p\.z\)\*18\.-p\.y\*36\./);
});
test('modely: velikost, počet trojúhelníků a jednotkové normály', () => {
  for (const [m, h, w] of [[pedestrian(), 1.79, 0.6], [car(), 1.6, 1.53]]) {
    assert.ok(m.triangles >= 500 && m.triangles <= 2000, `${m.name}: ${m.triangles}`);
    let y = 0, z = 0;
    for (let i = 0; i < m.data.length; i += STRIDE) {
      y = Math.max(y, m.data[i + 1]); z = Math.max(z, Math.abs(m.data[i + 2]));
      assert.ok(Math.abs(Math.hypot(m.data[i + 3], m.data[i + 4], m.data[i + 5]) - 1) < 1e-5);
    }
    assert.ok(Math.abs(y - h) < 0.02 && 2 * z <= w, `${m.name}: ${y} × ${2 * z}`);
  }
});
const square = (kind) => ({ kind, name: 'čtverec', loop: true, step: 1, pts: Array.from({ length: 40 }, (_, i) => { const s = Math.floor(i / 10), k = i % 10; return [[k, 0], [10, k], [10 - k, 10], [0, 10 - k]][s]; }).flatMap(([x, z]) => [x * 100, 0, z * 100]) });
test('provoz: přesné počty, opakovatelnost a spojitý pohyb přes konec smyčky', () => {
  const routes = [square('chodec'), { ...square('chodec'), loop: false }, square('vuz')];
  for (const [p, c] of LOADS) { const l = populate(routes, p, c); assert.deepEqual([l.people.length, l.cars.length], [p, c]); }
  const at = (a, isCar, t) => { const f = new Float32Array(PER_ACTOR); pose(a, isCar, t, f, new Uint32Array(f.buffer), 0); return f; };
  const A = populate(routes, 20, 8), B = populate(routes, 20, 8);
  assert.deepEqual(A.people.map((a) => [...at(a, false, 7)]), B.people.map((a) => [...at(a, false, 7)]));
  for (const [list, isCar] of [[A.people.filter((a) => a.route.loop), false], [A.cars, true]]) for (const a of list) for (let t = 0; t < 40; t += 0.1) {
    const u = at(a, isCar, t), v = at(a, isCar, t + 0.1);
    assert.ok(Math.hypot(u[0] - v[0], u[2] - v[2]) < 0.1 * a.speed * 1.3 + 0.12);
    assert.ok(Math.abs(Math.hypot(u[4], u[5], u[6]) - 1) < 1e-5);
  }
});
const ids = existsSync(SETS) ? readdirSync(SETS).filter((d) => existsSync(join(SETS, d, 'provoz.json'))) : [];
for (const id of ids) test(`sada ${id}: hloubka, pomocná geometrie a trasy sedí na sebe`, () => {
  const dir = join(SETS, id), m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')), { lo, hi } = m.depth, tiles = new Map();
  m.levels.forEach((L, l) => { for (let j = 0; j < L.rows; j++) for (let i = 0; i < L.cols; i++) {
    const f = join(dir, 'hloubka', String(L.px), `${i}_${j}.bin`);
    assert.equal(existsSync(f), L.present[j][i] === '1', f);
    if (existsSync(f)) { const v = unpackDepth(inflateRawSync(readFileSync(f)), TILE); if (!l) tiles.set(`${i}_${j}`, v); }
  } });
  const depthAt = (x, y, z) => { const [a, b] = project(x, y, z), u = Math.floor(a + m.origin[0]), v = Math.floor(b + m.origin[1]), q = tiles.get(`${Math.floor(u / TILE)}_${Math.floor(v / TILE)}`)?.[(v % TILE) * TILE + (u % TILE)]; return q ? lo + ((q - 1) / 65534) * (hi - lo) : null; };
  let triangles = 0, tested = 0, behind = 0;
  for (const c of m.geometry.cells) {
    const raw = inflateRawSync(readFileSync(join(dir, 'geometrie', `${c.id}.bin`))), buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
    const [n, k] = new Uint32Array(buf, 0, 2), pos = new Int16Array(buf, 8, n * 4), ix = n > 65535 ? new Uint32Array(buf, 8 + n * 8, k) : new Uint16Array(buf, 8 + n * 8, k);
    assert.equal(n, c.vertices); assert.equal(k, c.triangles * 3); assert.ok(ix.every((q) => q < n));
    triangles += k / 3;
    // Těžiště viditelných trojúhelníků nesmí ležet daleko před skutečným povrchem.
    for (let i = 0; i < k; i += 99) { const p = [0, 1, 2].map((a) => (pos[ix[i] * 4 + a] + pos[ix[i + 1] * 4 + a] + pos[ix[i + 2] * 4 + a]) * m.geometry.step / 3), d = depthAt(...p); if (d === null) continue; tested++; if (towards(...p) - d > 0.5) behind++; }
  }
  assert.equal(triangles, m.geometry.triangles);
  assert.ok(tested > 300 && behind / tested < 0.06, `${behind} z ${tested}`);
  const { routes } = JSON.parse(readFileSync(join(dir, 'provoz.json'), 'utf8'));
  for (const kind of ['chodec', 'vuz']) {
    let on = 0, above = 0, all = 0;
    for (const r of routes.filter((q) => q.kind === kind)) { const p = new Path(r); for (let s = 1; s < p.length - 1; s += 0.5) { const q = p.at(s, []), d = depthAt(...q); if (d === null) continue; all++; const e = towards(...q) - d; if (Math.abs(e) < 0.12) on++; if (e > 0.2) above++; } }
    // Kde trasu nic nezakrývá, leží přesně na povrchu; nikde se nevznáší.
    assert.ok(on / all > 0.4, `${kind}: na povrchu ${on} z ${all}`); assert.ok(above / all < 0.01, `${kind}: nad povrchem ${above} z ${all}`);
  }
});

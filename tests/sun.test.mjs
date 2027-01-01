import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { TILE, project } from '../src/mapa/grid.ts';
import { towards, unpackDepth } from '../src/mapa/depth.ts';
import { decodeNormal, encodeNormal, packNormals, unpackNormals } from '../src/mapa/normals.ts';
import { FADE, LEAST, States } from '../src/mapa/states.ts';
import { HEIGHT, LOWEST, SUNRISE, SUNSET, allowed, drift, schedule, shadowDir, sunAt, toneAt, wrap } from '../src/mapa/sun.ts';
import { sunMatrix } from '../src/mapa/sunlight.ts';
import { DepthLevel, reduceNormals } from '../tools/pyramid.mjs';
import { SETS } from '../tools/server.mjs';

const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m ?? ''} ${a} ≠ ${b}`);
test('slunce vychází na východě, v poledne stojí na jihu a zapadá na západě', () => {
  near(sunAt(SUNRISE).altitude, 0, 1e-6); near(sunAt(SUNSET).altitude, 0, 1e-6);
  const [morning, noon, evening] = [7, 12, 17].map(sunAt);
  assert.ok(morning.dir[0] > 0.8 && evening.dir[0] < -0.8);
  near(noon.azimuth, 180, 1e-6); assert.ok(noon.dir[2] > 0 && noon.altitude > 55);
  assert.ok(sunAt(0).altitude < -20);
  for (let h = 0; h < 24; h += 0.1) { near(Math.hypot(...sunAt(h).dir), 1, 1e-9); near(Math.hypot(...shadowDir(h)), 1, 1e-9); assert.ok(shadowDir(h)[1] >= Math.sin((LOWEST * Math.PI) / 180) - 1e-9); }
  assert.deepEqual(sunAt(25.5), sunAt(1.5)); assert.equal(wrap(-1), 23);
});
test('přímé světlo na obzoru plynule zaniká a tónování nikde neskočí', () => {
  for (const h of [0, 3, SUNRISE, SUNSET, 23]) assert.ok(Math.max(...toneAt(sunAt(h).altitude).sun) < 1e-9, `v ${h} h slunce nesvítí`);
  let a = toneAt(-90);
  for (let d = -90; d <= 90; d += 0.1) { const b = toneAt(d); for (const k of ['sun', 'sky', 'ground']) b[k].forEach((v, i) => { assert.ok(v >= 0); near(v, a[k][i], 0.09, `${k} ${d}`); }); a = b; }
});
test('stavy jsou při nízkém slunci hustší, pokrývají celý den a posun stínu je omezený', () => {
  const s = schedule();
  assert.equal(s[0], SUNRISE); assert.equal(s.at(-1), SUNSET);
  const step = (h) => { const k = s.findIndex((v) => v > h); return s[k] - s[k - 1]; };
  assert.ok(step(7) < step(9) && step(9) < step(12) && step(12) > step(16) && step(16) > step(17.5));
  for (let i = 1; i < s.length - 1; i++) { assert.ok(s[i] > s[i - 1]); if (sunAt(s[i - 1]).altitude > 2 * LOWEST && sunAt(s[i]).altitude > 2 * LOWEST) assert.ok(drift(s[i - 1], s[i]) < allowed(s[i - 1]) * 1.25 + HEIGHT * 0.05); }
  const fast = schedule(0.18);
  assert.ok(fast.length < s.length && fast.slice(1).every((v, i) => v - fast[i] > 0.089));
  assert.deepEqual(schedule(0.18), fast, 'rozvrh je pevný');
});
/** Simulace klienta: nový stav se počítá `work` snímků. */
function run(states, { hour, rate = 0, frames, work = 8, dt = 1000 / 60, each, hold = false }) {
  let left = -1;
  for (let n = 0; n < frames; n++) {
    hour = wrap(hour + (rate * dt) / 1000);
    const before = states.weights, k = states.tick(hour, rate, dt, hold);
    if (k >= 0) { assert.equal(states.weights[k], 0, 'nesmí se přepsat viditelný stav'); left = work; }
    else if (left > 0 && --left === 0) states.done();
    each?.(states, hour, before, n);
  }
  return hour;
}
test('prolínání je plynulé, starý stav zůstává do dokončení nového a čas nepředběhne stíny', () => {
  for (const [rate, work] of [[24 / 60, 8], [24 / 60, 40], [24 / 240, 12], [24 / 1440, 12]]) {
    const s = new States();
    let most = 0, late = 0, begun = false;
    run(s, { hour: 4.6, rate, frames: Math.min(60 * 70, Math.ceil((15 / rate) * 60)), work, each: (q, h, before) => {
      const sum = q.weights.reduce((a, b) => a + b, 0), dark = h <= SUNRISE || h >= SUNSET;
      if (q.any) { begun = true; near(sum, 1, 1e-9); }
      assert.ok(q.weights.every((w) => w >= 0) && q.weights.filter((w) => w > 0).length <= 2 + (q.any ? 0 : 1));
      if (begun && !dark && h > SUNRISE + 0.02) { most = Math.max(most, ...q.weights.map((w, i) => Math.abs(w - before[i]))); late = Math.max(late, Math.abs(q.slots.reduce((a, p, i) => a + (q.weights[i] ? p.hour * q.weights[i] : 0), 0) - h)); }
    } });
    assert.ok(most <= 1000 / 60 / FADE + 1e-9, `skok vah ${most}`);
    assert.ok(late < Math.max(0.3, rate * (3 * LEAST + (4 * work) / 60)), `stíny se zpozdily o ${late} h`);
  }
});
test('ruční skok skončí přesně v zadaném čase, stejně jako po běžícím dni', () => {
  const s = new States();
  run(s, { hour: 9, frames: 60 });
  assert.ok(s.exact(9));
  let drag = 9;
  for (let n = 0; n < 60; n++) { drag += 0.1; run(s, { hour: drag, frames: 1 }); s.done(); }
  run(s, { hour: 17.2, frames: 120 }); assert.ok(s.exact(17.2));
  const h = run(s, { hour: 17.2, rate: 0.4, frames: 100 }); assert.ok(h > 17.8);
  run(s, { hour: 6.5, frames: 120 }); assert.ok(s.exact(6.5)); assert.ok(!s.exact(6.6));
  assert.equal(s.slots[s.weights.indexOf(1)].hour, 6.5);
  run(s, { hour: 23, frames: 60 }); assert.ok(s.exact(23), 'v noci na stavu nezáleží');
  const v = s.slots.map((q) => q.version);
  run(s, { hour: 12, frames: 60, hold: true }); assert.deepEqual(s.slots.map((q) => q.version), v, 'zastavený přepočet nic nepočítá');
  s.reset(); run(s, { hour: 12, frames: 60 }); assert.ok(s.exact(12)); assert.ok(s.slots.some((q, i) => q.version > v[i]), 'vydání po zahození dál rostou');
});
test('normály přežijí zápis, kompresi i zmenšení', () => {
  for (let i = 0; i < 500; i++) { const a = i * 2.4, y = 1 - (2 * i) / 499, r = Math.sqrt(1 - y * y), n = [Math.cos(a) * r, y, Math.sin(a) * r], q = decodeNormal(encodeNormal(n)); assert.ok(n[0] * q[0] + n[1] * q[1] + n[2] * q[2] > 0.9995); }
  for (const n of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) decodeNormal(encodeNormal(n)).forEach((v, i) => near(v, n[i], 1e-9));
  const v = Uint16Array.from({ length: TILE * TILE }, (_, i) => (i * 2654435761) >>> 16), raw = unpackNormals(packNormals(v));
  for (let i = 0; i < v.length; i++) assert.equal(raw[2 * i] | (raw[2 * i + 1] << 8), v[i]);
  const a = new DepthLevel(TILE, TILE), d = new DepthLevel(TILE, TILE), t = a.tile(0, 0, true), e = d.tile(0, 0, true), up = encodeNormal([0, 1, 0]), east = encodeNormal([1, 0, 0]);
  t.fill(up); e.fill(30000);
  t[1] = t[TILE + 1] = east; e[1] = e[TILE + 1] = 40000; // blízká svislá hrana jiného předmětu
  t[3] = t[TILE + 3] = east; // hrana téhož povrchu
  const o = reduceNormals(a, d).tile(0, 0);
  assert.equal(o[0], east); // v hloubce vyhrává druhý nejbližší, normála patří k němu
  decodeNormal(o[1]).forEach((w, i) => near(w, [Math.SQRT1_2, Math.SQRT1_2, 0][i], 0.01));
});
test('poloha z hloubky dlaždice a matice slunce sedí, mapa pokrývá celou scénu', () => {
  for (const [x, y, z] of [[0, 0, 0], [31, 12, -40], [-44, -8, 20]]) { // tentýž výpočet jako v shaderu
    const [u, v] = project(x, y, z), D = towards(x, y, z), a = u / 31.17691453623979, s = (D * Math.sqrt(3) + v / 36) / 1.5;
    near((s + a) / 2, x, 1e-9); near(s / 2 - v / 36, y, 1e-9); near((s - a) / 2, z, 1e-9);
  }
  const box = [[-50, 52], [-12, 22], [-48, 47]];
  for (const h of [SUNRISE, 6, 9, 12, 15, 18, SUNSET]) {
    const dir = shadowDir(h), { matrix: m, texel } = sunMatrix(dir, box, 2048), at = (p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
    for (let k = 0; k < 8; k++) at([box[0][k & 1], box[1][(k >> 1) & 1], box[2][k >> 2]]).forEach((v) => assert.ok(v > 0 && v < 1));
    const a = at([3, 1, -4]), b = at([3 + 5 * dir[0], 1 + 5 * dir[1], -4 + 5 * dir[2]]);
    near(a[0], b[0], 1e-6); near(a[1], b[1], 1e-6); assert.ok(b[2] < a[2], 'blíž ke slunci je menší hloubka');
    assert.ok(texel[0] < 0.09, `texel ${texel[0]} m`);
  }
});
const ids = existsSync(SETS) ? readdirSync(SETS).filter((d) => existsSync(join(SETS, d, 'manifest.json'))) : [];
for (const id of ids) test(`upečená sada ${id}: základ, normály a vrhače denního cyklu`, () => {
  const m = JSON.parse(readFileSync(join(SETS, id, 'manifest.json'), 'utf8')), s = m.sunlight, raw = (p) => { const b = inflateRawSync(readFileSync(join(SETS, id, p))); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  const name = (p, px, i, j) => p.replace('{px}', px).replace('{i}', i).replace('{j}', j);
  for (const L of m.levels) for (let j = 0; j < L.rows; j++) for (let i = 0; i < L.cols; i++) for (const p of [s.base.path, s.normals.path]) assert.equal(existsSync(join(SETS, id, name(p, L.px, i, j))), L.present[j][i] === '1');
  const body = raw(s.casters.path), [vertices, count] = new Uint32Array(body, 0, 2), pos = new Int16Array(body, 8, vertices * 4), idx = vertices > 65535 ? new Uint32Array(body, 8 + vertices * 8, count) : new Uint16Array(body, 8 + vertices * 8, count);
  assert.equal(vertices, s.casters.vertices); assert.equal(count, 3 * s.casters.triangles);
  for (const q of idx) if (q >= vertices) assert.fail('index mimo vrcholy');
  for (let c = 0; c < 3; c++) { let lo = Infinity, hi = -Infinity; for (let i = c; i < pos.length; i += 4) { lo = Math.min(lo, pos[i]); hi = Math.max(hi, pos[i]); } near(lo * s.casters.step, s.casters.box[c][0], 1e-6); near(hi * s.casters.step, s.casters.box[c][1], 1e-6); }
  // Viditelné plochy se dívají ke kameře; nahoru otočených je většina.
  const L = m.levels[1], j = L.rows >> 1, i = L.cols >> 1, d = unpackDepth(new Uint8Array(raw(name(m.depth.path, L.px, i, j))), TILE), n = unpackNormals(new Uint8Array(raw(name(s.normals.path, L.px, i, j))));
  let seen = 0, away = 0;
  for (let k = 0; k < d.length; k++) if (d[k]) { seen++; const v = decodeNormal(n[2 * k] | (n[2 * k + 1] << 8)); if (v[0] + v[1] + v[2] < -0.1) away++; }
  assert.ok(seen > 100000); assert.ok(away / seen < 0.02, `odvrácených ${away} z ${seen}`);
});

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { GUTTER, TILE, levelSize } from '../src/mapa/grid.ts';
import { ROOT, SETS, listen, locate } from '../tools/server.mjs';

const dist = join(ROOT, 'dist');
test('2D stránka nenačítá nic z 3D části', { skip: !existsSync(dist) && 'chybí npm run build' }, () => {
  const queue = [...readFileSync(join(dist, 'mapa.html'), 'utf8').matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)].map((q) => q[1]), seen = new Set();
  let bytes = 0;
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const s = readFileSync(join(dist, f), 'utf8');
    bytes += s.length;
    assert.ok(!/BufferGeometry|WebGLRenderer|MeshStandard|shadowMap|textures\/|OrbitControls/.test(s), `${f} obsahuje 3D kód`);
    if (f.endsWith('.js')) for (const q of s.matchAll(/["']\.\/([\w.-]+\.js)["']/g)) queue.push(`assets/${q[1]}`);
  }
  assert.ok(seen.size >= 2 && bytes < 130_000, `${seen.size} souborů, ${bytes} B`);
});
test('zdrojové soubory 2D prohlížeče nedovážejí nic mimo svou složku', () => {
  const dir = join(ROOT, 'src', 'mapa');
  for (const f of readdirSync(dir).filter((q) => q.endsWith('.ts'))) for (const q of readFileSync(join(dir, f), 'utf8').matchAll(/from '([^']+)'/g)) assert.match(q[1], /^\.\/[\w]+\.ts$/, f);
});
test('server nevydá soubor mimo kořen', async () => {
  assert.equal(locate(dist, '../package.json'), null); assert.equal(locate(dist, '..%2fpackage.json'), null); assert.equal(locate(dist, '%'), null);
  const { server, port } = await listen();
  try { assert.equal((await fetch(`http://127.0.0.1:${port}/sady/..%2f..%2fpackage.json`)).status, 404); } finally { server.close(); }
});
const ids = existsSync(SETS) ? readdirSync(SETS).filter((d) => existsSync(join(SETS, d, 'manifest.json'))) : [];
for (const id of ids) test(`upečená sada ${id}: soubory, rozměry a návaznost přesahů`, async () => {
  const m = JSON.parse(readFileSync(join(SETS, id, 'manifest.json'), 'utf8')), s = TILE + 2 * GUTTER;
  for (const [l, L] of m.levels.entries()) {
    const { cols, rows } = levelSize(m.size, l);
    assert.deepEqual([L.cols, L.rows, L.present.length], [cols, rows, rows]);
    const has = (i, j) => L.present[j]?.[i] === '1', images = new Map();
    let n = 0;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const f = join(SETS, id, m.path.replace('{px}', L.px).replace('{i}', i).replace('{j}', j));
      assert.equal(existsSync(f), has(i, j), f);
      if (!has(i, j)) continue;
      n++;
      const { data, info } = await sharp(f).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([info.width, info.height], [s, s]);
      images.set(`${i},${j}`, data);
    }
    assert.equal(n, L.count);
    const same = (a, b, at) => { for (let k = 0; k < s; k++) for (let g = 0; g < 2 * GUTTER; g++) { const [x, y] = at(k, g); for (let c = 0; c < 4; c++) if (a[x + c] !== b[y + c] && (a[x + 3] || b[y + 3])) return false; } return true; };
    for (const [k, a] of images) {
      const [i, j] = k.split(',').map(Number), right = images.get(`${i + 1},${j}`), down = images.get(`${i},${j + 1}`);
      if (right) assert.ok(same(a, right, (q, g) => [(q * s + TILE + g) * 4, (q * s + g) * 4]), `${L.px}: ${k} vpravo`);
      if (down) assert.ok(same(a, down, (q, g) => [((TILE + g) * s + q) * 4, (g * s + q) * 4]), `${L.px}: ${k} dolů`);
    }
  }
});

// Upeče čtvrť do dlaždic: npm run bake -- --seed roma
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { GUTTER, LEVELS, PX_PER_M, TILE, levelSize } from '../src/mapa/grid.ts';
import { RawLevel, reduce, tileImage } from './pyramid.mjs';
import { ROOT, SETS, listen, option } from './server.mjs';

if (process.argv.includes('--help')) {
  console.log(`npm run bake -- [volby]
  --seed collina-1934   seed scény
  --kamen 4             velikost kamenů (násobek řady 16 cm)
  --spara 0.12          podíl spáry na šířce řady
  --id <název>          název sady, výchozí je seed
  --sady <složka>       kam ukládat, výchozí ${SETS}
  --vyrez 1024          strana vykreslovaného výřezu v px (násobek ${TILE})
  --format webp|png     formát dlaždic
  --porovnat            změří PNG a WebP na vzorku dlaždic
  --prohlizec <cesta>   spustitelný soubor prohlížeče, jinak Chrome nebo Edge
  --okno                prohlížeč viditelně, ne na pozadí`);
  process.exit(0);
}
const seed = option('seed', 'collina-1934'), stone = Number(option('kamen', '4')), joint = Number(option('spara', '0.12'));
const id = option('id', seed), sets = resolve(option('sady', SETS)), step = Number(option('vyrez', '1024')), format = option('format', 'webp');
const fail = (m) => { console.error(m); process.exit(1); };
if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(id)) fail('Název sady smí obsahovat jen písmena, číslice, mezery, tečky, podtržítka a pomlčky.');
if (!(stone >= 0.75 && stone <= 5) || !(joint >= 0.04 && joint <= 0.3)) fail('--kamen musí být 0,75 až 5 a --spara 0,04 až 0,3.');
if (!Number.isInteger(step / TILE) || step < TILE) fail(`--vyrez musí být násobek ${TILE}.`);
if (!['webp', 'png'].includes(format)) fail('--format je webp nebo png.');
if (!existsSync(join(ROOT, 'dist', 'bake.html'))) fail('Chybí sestavení. Spusťte nejdřív: npm run build');

const webp = (s) => s.webp({ lossless: true, effort: 4, exact: true });
const png = (s) => s.png({ compressionLevel: 9, adaptiveFiltering: true });
const image = ({ px, side }) => sharp(px, { raw: { width: side, height: side, channels: 4 } });
const encode = { webp, png };
const ms = {}, began = performance.now();
const timed = async (k, f) => { const t = performance.now(); try { return await f(); } finally { ms[k] = (ms[k] ?? 0) + performance.now() - t; } };
async function pool(items, n, f) { const q = [...items.entries()]; await Promise.all(Array.from({ length: n }, async () => { for (let e; (e = q.shift()); ) await f(e[1], e[0]); })); }

// Dočasná složka: nedokončené pečení nikdy nepřepíše hotovou sadu.
const target = join(sets, id), temp = join(sets, `.${id}.tmp`);
await rm(temp, { recursive: true, force: true });
await mkdir(temp, { recursive: true });

let top, probe = null;
const { server, port } = await listen({ sets, extra: (req, res, next) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/vzorek/')) { const b = samples.get(url.pathname.slice(8)); res.statusCode = b ? 200 : 404; res.end(b); return; }
  if (req.method !== 'POST' || url.pathname !== '/peceni/vyrez') return next();
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((k) => Number(url.searchParams.get(k))), parts = [];
  req.on('data', (d) => parts.push(d)).on('end', () => {
    const px = Buffer.concat(parts);
    if (px.length !== w * h * 4) { res.statusCode = 400; res.end(); return; }
    if (probe) probe = px; else top.write(x, y, w, h, px);
    res.end();
  });
} });
const samples = new Map();

async function launch() {
  const args = ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--disable-background-timer-throttling'], headless = !process.argv.includes('--okno');
  const path = option('prohlizec', process.env.PROHLIZEC);
  const errors = [];
  for (const o of path ? [{ executablePath: path }] : [{ channel: 'chrome' }, { channel: 'msedge' }, {}]) {
    try { return await chromium.launch({ ...o, headless, args }); } catch (e) { errors.push(String(e.message).split('\n')[0]); }
  }
  return fail(`Nenašel jsem Chrome ani Edge. Zadejte cestu: --prohlizec "C:\\…\\chrome.exe"\n${errors.join('\n')}`);
}
const browser = await launch();
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('Chyba stránky:', e.message));
  await page.goto(`http://127.0.0.1:${port}/bake.html`);
  await page.waitForFunction('window.baker');
  page.setDefaultTimeout(0);
  console.log(`Sestavuji scénu, seed ${seed}…`);
  const info = await timed('priprava', () => page.evaluate((o) => window.baker.prepare(o), { scene: 'nepravidelna', seed, stone, joint }));
  const off = await page.evaluate('baker.projectionError()');
  if (off > 0.01) fail(`Projekce bakeru a mřížky se liší o ${off} px.`);
  const soft = /swiftshader|llvmpipe|software|basic render/i.test(info.environment.gpu);
  console.log(`Vykresluje: ${info.environment.gpu}${soft ? ' (softwarově, bez grafické karty)' : ''}`);

  top = new RawLevel(...info.size);
  const chunks = [];
  for (let y = 0; y < top.h; y += step) for (let x = 0; x < top.w; x += step) chunks.push([x, y]);
  for (const [n, [x, y]] of chunks.entries()) {
    const t = await page.evaluate(([x, y, s]) => window.baker.chunk(x, y, s, s), [x, y, step]);
    ms.vykresleni = (ms.vykresleni ?? 0) + t.render; ms.prenosDoNodu = (ms.prenosDoNodu ?? 0) + t.send;
    process.stdout.write(`\rVýřez ${n + 1} / ${chunks.length}`);
  }
  console.log();
  // Kontrola návaznosti: výřez přes hranice ostatních musí vyjít stejně.
  const check = await timed('kontrolaNavaznosti', async () => {
    const x = Math.max(0, Math.round(top.w / 2 / step) * step - step / 2), y = Math.max(0, Math.round(top.h / 2 / step) * step - step / 2);
    probe = true;
    await page.evaluate(([x, y, s]) => window.baker.chunk(x, y, s, s), [x, y, step]);
    const a = probe, b = top.read(x, y, step, step);
    probe = null;
    let changed = 0, worst = 0;
    for (let i = 0; i < a.length; i += 4) { const d = Math.max(...[0, 1, 2, 3].map((c) => Math.abs(a[i + c] - b[i + c]))); if (d > 2) changed++; worst = Math.max(worst, d); }
    return { podil: changed / (step * step), nejvic: worst };
  });
  console.log(`Návaznost výřezů: odlišných pixelů ${(check.podil * 100).toFixed(4)} %, největší rozdíl ${check.nejvic}/255`);
  if (check.podil > 0.001) fail('Sousední výřezy na sebe nenavazují.');

  const raw = [top];
  await timed('zmenseni', async () => { while (raw.length < LEVELS.length) raw.push(reduce(raw[raw.length - 1])); });

  const levels = [];
  for (const [l, level] of raw.entries()) {
    const size = levelSize(info.size, l), list = [], present = Array.from({ length: size.rows }, () => Array(size.cols).fill('0'));
    for (let j = 0; j < size.rows; j++) for (let i = 0; i < size.cols; i++) if (!level.empty(i, j)) { list.push([i, j]); present[j][i] = '1'; }
    const dir = join(temp, String(LEVELS[l]));
    await mkdir(dir);
    let bytes = 0;
    const files = new Map();
    await timed('komprese', () => pool(list, 4, async ([i, j]) => { files.set(`${i}_${j}`, await encode[format](image(tileImage(level, i, j))).toBuffer()); }));
    await timed('zapis', () => pool([...files], 8, async ([n, b]) => { bytes += b.length; await writeFile(join(dir, `${n}.${format}`), b); }));
    levels.push({ px: LEVELS[l], ...size, present: present.map((r) => r.join('')), count: list.length, bytes });
    console.log(`${LEVELS[l]} px/m: ${size.w} × ${size.h} px, ${list.length} dlaždic, ${(bytes / 2 ** 20).toFixed(2)} MB`);
  }

  let comparison;
  if (process.argv.includes('--porovnat')) {
    const list = [];
    raw.forEach((level, l) => { const s = levels[l], all = []; for (let j = 0; j < s.rows; j++) for (let i = 0; i < s.cols; i++) if (s.present[j][i] === '1') all.push([l, i, j]); const n = [24, 12, 6][l]; for (let k = 0; k < Math.min(n, all.length); k++) list.push(all[Math.floor(((k + 0.5) * all.length) / Math.min(n, all.length))]); });
    comparison = { dlazdic: list.length, surove: 0 };
    for (const [name, f] of [['png', png], ['webp', webp], ['webpNejvyssiUsili', (s) => s.webp({ lossless: true, effort: 6, exact: true })]]) {
      let bytes = 0, same = true;
      const t = performance.now(), urls = [];
      for (const [l, i, j] of list) { const b = await f(image(tileImage(raw[l], i, j))).toBuffer(); bytes += b.length; samples.set(`${name}-${l}-${i}-${j}`, b); urls.push(`/vzorek/${name}-${l}-${i}-${j}`); }
      const spent = performance.now() - t;
      for (const [l, i, j] of list) {
        const a = tileImage(raw[l], i, j).px, b = await sharp(samples.get(`${name}-${l}-${i}-${j}`)).ensureAlpha().raw().toBuffer();
        for (let k = 0; k < a.length && same; k += 4) if (a[k + 3] !== b[k + 3] || (a[k + 3] && (a[k] !== b[k] || a[k + 1] !== b[k + 1] || a[k + 2] !== b[k + 2]))) same = false;
      }
      comparison[name] = { bajtu: bytes, kompreseMsNaDlazdici: spent / list.length, dekodovaniMsNaDlazdici: await page.evaluate((u) => window.baker.decode(u), urls), bezztratove: same };
    }
    comparison.surove = list.length * (TILE + 2 * GUTTER) ** 2 * 4;
    console.log(comparison);
  }
  ms.celkem = performance.now() - began;
  const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
  const build = createHash('sha1').update(JSON.stringify([info.fingerprint, stone, joint, info.environment.gpu, levels.map((l) => l.bytes)])).digest('hex').slice(0, 10);
  const manifest = {
    version: 1, id, build, scene: 'nepravidelna', seed, fingerprint: info.fingerprint,
    material: { mode: 'D', stone, joint }, light: 'den',
    projection: { kind: 'isometric', pxPerMetre: PX_PER_M, u: '(x - z) * 36 * cos(30°)', v: '(x + z) * 18 - y * 36' },
    origin: info.origin, size: info.size, tile: TILE, gutter: GUTTER, format, path: `{px}/{i}_{j}.${format}`, levels,
    environment: info.environment, timing: { ...round(ms), ...Object.fromEntries(Object.entries(info.timing).map(([k, v]) => [`priprava.${k}`, Math.round(v)])) },
    raw: { trojuhelniku: info.triangles, mapaStinu: info.shadowMap, surovychBajtu: levels.reduce((s, l) => s + l.w * l.h * 4, 0), navaznostNejvetsiRozdil: check.nejvic, navaznostOdlisnychPixelu: Math.round(check.podil * step * step), vyrez: step },
  };
  await writeFile(join(temp, 'manifest.json'), JSON.stringify(manifest, null, 1));
  if (comparison) await writeFile(join(temp, 'porovnani-formatu.json'), JSON.stringify(comparison, null, 1));
  await rm(target, { recursive: true, force: true });
  await rename(temp, target);
  console.log(`Hotovo za ${(ms.celkem / 1000).toFixed(1)} s: ${target}`);
  console.log(manifest.timing);
} finally {
  await browser.close();
  server.close();
  await rm(temp, { recursive: true, force: true });
}

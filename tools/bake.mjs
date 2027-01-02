// Upeče čtvrť do dlaždic: npm run bake -- --seed roma
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { deflateRawSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { GUTTER, LEVELS, PX_PER_M, TILE, levelSize } from '../src/mapa/grid.ts';
import { packDepth } from '../src/mapa/depth.ts';
import { packIds } from '../src/mapa/ids.ts';
import { GROUPS, packLamps } from '../src/mapa/lamps.ts';
import { LOCAL_VERSION } from '../src/mapa/local.ts';
import { packNormals } from '../src/mapa/normals.ts';
import { DepthLevel, RawLevel, reduce, Field, reduceDepth, reduceGlow, reduceIds, reduceNormals, tileImage } from './pyramid.mjs';
import { ROOT, SETS, listen, option } from './server.mjs';
import { codeName, identity } from './version.mjs';

if (process.argv.includes('--help')) {
  console.log(`npm run bake -- [volby]
  --seed collina-1934   seed scény
  --kamen 4             velikost kamenů (násobek řady 16 cm)
  --spara 0.12          podíl spáry na šířce řady
  --id <název>          název sady, výchozí je seed
  --sady <složka>       kam ukládat, výchozí ${SETS}
  --vyrez 1024          strana vykreslovaného výřezu v px (násobek ${TILE})
  --format webp|png     formát dlaždic
  --porovnat            změří formáty obrazu i hloubky a odchylku pomocné geometrie
  --doplnit <složka>    vezme hotovou sadu z této složky beze změny a přidá jen mapy
                        světla pro objekty (iterace 05D2); --kamen a --spara se převezmou
  --bez-zakryti         jen obraz, bez hloubky, pomocné geometrie, tras a denního cyklu
  --prohlizec <cesta>   spustitelný soubor prohlížeče, jinak Chrome nebo Edge
  --okno                prohlížeč viditelně, ne na pozadí`);
  process.exit(0);
}
const source = option('doplnit', ''), seedOrId = option('seed', 'collina-1934'), id = option('id', seedOrId);
const old = source ? JSON.parse(await readFile(join(resolve(source), id, 'manifest.json'), 'utf8').catch(() => { console.error(`Sada „${id}“ ve složce ${resolve(source)} není.`); process.exit(1); })) : null;
const seed = old?.seed ?? seedOrId, stone = old?.material.stone ?? Number(option('kamen', '4')), joint = old?.material.joint ?? Number(option('spara', '0.12')), code = identity();
const sets = resolve(option('sady', SETS)), step = Number(option('vyrez', '1024')), format = option('format', 'webp');
const fail = (m) => { console.error(m); process.exit(1); };
if (old && (!old.lamps || !old.traffic)) fail('Doplnit jde jen sadu s umělým osvětlením (05D1b).');
if (source && resolve(source) === sets) fail('--doplnit čte z jiné složky, než do které se ukládá; zdrojová sada se nemění.');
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

let baseTop = null, normalTop, glowTop;
const field = {};
let top, probe = null, depthTop, depthProbe = null, tagTop;
const cellFiles = new Map();
const { server, port } = await listen({ sets, extra: (req, res, next) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/vzorek/')) { const b = samples.get(url.pathname.slice(8)); res.statusCode = b ? 200 : 404; res.end(b); return; }
  if (req.method !== 'POST' || !['/peceni/vyrez', '/peceni/hloubka', '/peceni/bunka', '/peceni/znacky', '/peceni/normaly', '/peceni/osvit', '/peceni/svit'].includes(url.pathname)) return next();
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((k) => Number(url.searchParams.get(k))), parts = [];
  req.on('data', (d) => parts.push(d)).on('end', () => {
    const px = Buffer.concat(parts);
    if (url.pathname === '/peceni/bunka') { cellFiles.set(url.searchParams.get('id'), px); res.end(); return; }
    if (url.pathname === '/peceni/znacky') { tagTop.write(x, y, w, h, new Uint16Array(px.buffer.slice(px.byteOffset, px.byteOffset + px.length))); res.end(); return; }
    if (url.pathname === '/peceni/osvit') { field[url.searchParams.get('cast')] = px; res.end(); return; }
    if (url.pathname === '/peceni/svit') { glowTop.write(x, y, w, h, new Uint16Array(px.buffer.slice(px.byteOffset, px.byteOffset + px.length))); res.end(); return; }
    if (url.pathname === '/peceni/normaly') { normalTop.write(x, y, w, h, new Uint16Array(px.buffer.slice(px.byteOffset, px.byteOffset + px.length))); res.end(); return; }
    if (url.pathname === '/peceni/hloubka') {
      const v = new Uint16Array(px.buffer.slice(px.byteOffset, px.byteOffset + px.length));
      if (v.length !== w * h) { res.statusCode = 400; res.end(); return; }
      if (depthProbe) depthProbe = v; else depthTop.write(x, y, w, h, v);
      res.end(); return;
    }
    if (px.length !== w * h * 4) { res.statusCode = 400; res.end(); return; }
    if (probe) probe = px; else (baseTop ?? top).write(x, y, w, h, px);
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
  // ── Světlo na pohyblivých objektech (iterace 05D2) ──
  const objectLight = async () => {
    const r = await timed('objektyVypocet', () => page.evaluate('baker.world()')), raw = cellFiles.get('objekty'), z = deflateRawSync(raw, { level: 9 }), { ms: spent, free, onRoutes, blocked, ...grid } = r;
    await writeFile(join(temp, 'objekty.bin'), z);
    console.log(`Světlo objektů: ${grid.nx} × ${grid.nz} vzorků po ${grid.step} m, dlaždice ${grid.tiles.join(' + ')} z ${grid.of}, ${(raw.length / 1024).toFixed(0)} → ${(z.length / 1024).toFixed(1)} kB za ${(spent / 1000).toFixed(1)} s; největší osvit ${grid.peak.join(' / ')} z ${grid.max}; volných ${(100 * free / grid.nx / grid.nz).toFixed(0)} % vzorků, na trasách mimo volný prostor ${blocked} z ${onRoutes}, výška tras se od mapy liší nejvýš o ${grid.drift} m`);
    return { version: LOCAL_VERSION, path: 'objekty.bin', build: createHash('sha1').update(raw).digest('hex').slice(0, 10), ...grid, bytes: z.length, code };
  };
  if (old) {
    if (info.fingerprint !== old.fingerprint) fail(`Scéna se od sady liší (otisk ${info.fingerprint}, sada ${old.fingerprint}). Sadu je třeba upéct celou.`);
    await cp(join(resolve(source), id), temp, { recursive: true });
    const actors = await objectLight(), listed = await page.evaluate('baker.listed()');
    // Stejné zdroje jako v uloženém osvitu města, jinak by objekt a zem pod ním svítily jinak.
    if (JSON.stringify(listed) !== JSON.stringify(JSON.parse(await readFile(join(temp, 'zdroje.json'), 'utf8')).zdroje)) fail('Zdroje světla se od sady liší. Sadu je třeba upéct celou.');
    await writeFile(join(temp, 'manifest.json'), JSON.stringify({ ...old, actors }, null, 1));
    await rm(target, { recursive: true, force: true });
    await rename(temp, target);
    console.log(`Hotovo za ${((performance.now() - began) / 1000).toFixed(1)} s, kód ${codeName(code)}: ${target}`);
  } else {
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

  // ── Zakrývání (iterace 05B): A hloubka po dlaždicích, B pomocná geometrie ──
  let hiding;
  if (!process.argv.includes('--bez-zakryti')) {
    depthTop = new DepthLevel(...info.size);
    await timed('hloubkaVykresleni', async () => { for (const [x, y] of chunks) await page.evaluate(([x, y, s]) => window.baker.depth(x, y, s), [x, y, step]); });
    const deep = [depthTop];
    await timed('hloubkaZmenseni', async () => { while (deep.length < LEVELS.length) deep.push(reduceDepth(deep[deep.length - 1])); });
    const depthBytes = [];
    for (const [l, level] of deep.entries()) {
      const L = levels[l], dir = join(temp, 'hloubka', String(L.px)), files = [];
      await mkdir(dir, { recursive: true });
      await timed('hloubkaKomprese', async () => { for (let j = 0; j < L.rows; j++) for (let i = 0; i < L.cols; i++) if (L.present[j][i] === '1') files.push([`${i}_${j}`, deflateRawSync(packDepth(level.tile(i, j, true), TILE), { level: 9 })]); });
      await timed('hloubkaZapis', () => pool(files, 8, ([n, b]) => writeFile(join(dir, `${n}.bin`), b)));
      depthBytes.push(files.reduce((s, [, b]) => s + b.length, 0));
    }
    console.log(`Hloubka: ${depthBytes.map((b) => (b / 2 ** 20).toFixed(2)).join(' + ')} MB, rozsah ${info.depth.lo} až ${info.depth.hi} m`);

    const CELL = 1024, STEP = 0.002, fine = 2;
    const proxy = await timed('geometrieStavba', () => page.evaluate((o) => window.baker.prepareProxy(o), { scene: 'nepravidelna', seed }));
    // Viditelnost se zjišťuje při dvojnásobném rozlišení, aby nevypadly úzké plochy.
    await timed('geometrieViditelnost', async () => { for (const k of [1, fine]) for (let y = 0; y < top.h * k; y += 2048) for (let x = 0; x < top.w * k; x += 2048) await page.evaluate(([x, y, k]) => window.baker.mark(x, y, 2048, k), [x, y, k]); });
    const made = await timed('geometrieExport', () => page.evaluate(([a, b]) => window.baker.cells(a, b), [CELL, STEP]));
    const dir = join(temp, 'geometrie');
    await mkdir(dir);
    let bytes = 0, raw = 0;
    for (const c of made.cells) { const body = cellFiles.get(c.id), z = deflateRawSync(body, { level: 9 }); raw += body.length; c.bytes = z.length; c.raw = body.length; bytes += z.length; await writeFile(join(dir, `${c.id}.bin`), z); }
    const triangles = made.cells.reduce((s, c) => s + c.triangles, 0), vertices = made.cells.reduce((s, c) => s + c.vertices, 0);
    console.log(`Pomocná geometrie: ${info.triangles} → ${proxy.triangles} zjednodušeno → ${triangles} viditelných trojúhelníků, ${(bytes / 2 ** 20).toFixed(2)} MB (rozbaleno ${(raw / 2 ** 20).toFixed(2)} MB), ${made.cells.length} buněk`);

    const routes = await page.evaluate('baker.ways()');
    await writeFile(join(temp, 'provoz.json'), JSON.stringify({ routes }));
    hiding = { depth: { ...info.depth, path: 'hloubka/{px}/{i}_{j}.bin', bytes: depthBytes }, geometry: { path: 'geometrie/{id}.bin', cell: CELL, step: STEP, cells: made.cells, triangles, vertices, bytes, raw, source: info.triangles, simplified: proxy.triangles }, traffic: 'provoz.json' };
    if (process.argv.includes('--porovnat')) {
      // Kde se pomocná geometrie liší od skutečné hloubky. Jen vodítko, kam se podívat.
      const r = { pixelu: 0, dal: 0, bliz: 0 }, map = Buffer.alloc((top.w >> 2) * (top.h >> 2) * 3), scale = (info.depth.hi - info.depth.lo) / 65534;
      for (const [x, y] of chunks) {
        depthProbe = true;
        await page.evaluate(([x, y, s]) => window.baker.depth(x, y, s, 'pomocna'), [x, y, step]);
        const v = depthProbe;
        for (let b = 0; b < step; b++) for (let a = 0; a < step; a++) {
          const X = x + a, Y = y + b;
          if (X >= top.w || Y >= top.h) continue;
          const q = depthTop.tile(Math.floor(X / TILE), Math.floor(Y / TILE))[(Y % TILE) * TILE + (X % TILE)];
          if (!q) continue;
          r.pixelu++;
          const d = (v[b * step + a] - q) * scale, o = ((Y >> 2) * (top.w >> 2) + (X >> 2)) * 3;
          if (d < -0.3) { r.dal++; map[o] = 255; } else if (d > 0.3) { r.bliz++; map[o + 2] = 255; } else if (!map[o] && !map[o + 2]) map[o + 1] = 60;
        }
      }
      depthProbe = null;
      await sharp(map, { raw: { width: top.w >> 2, height: top.h >> 2, channels: 3 } }).png().toFile(join(temp, 'rozdil-geometrie.png'));
      hiding.check = r;
      // Alternativa: tatáž hloubka jako bezztrátový WebP, horní a dolní bajt v barvách.
      let webpBytes = 0, own = 0, n = 0;
      for (const [k, t] of [...depthTop.tiles].filter((_, i) => i % 3 === 0)) { void k; const px = Buffer.alloc(TILE * TILE * 3); t.forEach((q, i) => { px[i * 3] = q >> 8; px[i * 3 + 1] = q & 255; }); webpBytes += (await sharp(px, { raw: { width: TILE, height: TILE, channels: 3 } }).webp({ lossless: true, effort: 4 }).toBuffer()).length; own += deflateRawSync(packDepth(t, TILE), { level: 9 }).length; n++; }
      hiding.formats = { dlazdic: n, vlastniDeflate: own, webpDvaKanaly: webpBytes, surove: n * TILE * TILE * 2 };
      console.log('Odchylka pomocné geometrie nad 30 cm:', r, hiding.formats);
    }
  }

  // ── Identifikační mapa (iterace 05C): který dům je v kterém pixelu ──
  let identity;
  if (!process.argv.includes('--bez-zakryti')) {
    tagTop = new DepthLevel(...info.size);
    await timed('idVykresleni', async () => { for (const [x, y] of chunks) await page.evaluate(([x, y, s]) => window.baker.tags(x, y, s), [x, y, step]); });
    const maps = [tagTop];
    await timed('idZmenseni', async () => { while (maps.length < LEVELS.length) maps.push(reduceIds(maps[maps.length - 1])); });
    const byLevel = [], present = [], most = [], pixels = new Map();
    for (const t of tagTop.tiles.values()) for (const v of t) if (v) pixels.set(v, (pixels.get(v) ?? 0) + 1);
    for (const [l, level] of maps.entries()) {
      const L = levels[l], dir = join(temp, 'id', String(L.px)), files = [], rows = Array.from({ length: L.rows }, () => Array(L.cols).fill('0'));
      await mkdir(dir, { recursive: true });
      let n = 0;
      await timed('idKomprese', async () => { for (let j = 0; j < L.rows; j++) for (let i = 0; i < L.cols; i++) if (L.present[j][i] === '1') { const body = packIds(level.tile(i, j, true)); if (!body) continue; n = Math.max(n, body[0]); rows[j][i] = '1'; files.push([`${i}_${j}`, deflateRawSync(body, { level: 9 })]); } });
      await timed('idZapis', () => pool(files, 8, ([n, b]) => writeFile(join(dir, `${n}.bin`), b)));
      byLevel.push(files.reduce((s, [, b]) => s + b.length, 0)); present.push(rows.map((r) => r.join(''))); most.push(n);
    }
    const objects = (await page.evaluate('baker.buildings()')).map((o) => ({ ...o, pixels: pixels.get(o.id) ?? 0 }));
    identity = { ids: { path: 'id/{px}/{i}_{j}.bin', bytes: byLevel, present, most }, objects };
    console.log(`Identifikační mapa: ${objects.length} objektů, ${byLevel.map((b) => (b / 1024).toFixed(0)).join(' + ')} kB, nejvíc ${Math.max(...most)} v jedné dlaždici`);
  }

  // ── Denní cyklus (iterace 05D1a): základ bez světla, normály a vrhače stínů ──
  let sunlight, lamps;
  if (!process.argv.includes('--bez-zakryti')) {
    normalTop = new DepthLevel(...info.size);
    await timed('normalyVykresleni', async () => { for (const [x, y] of chunks) await page.evaluate(([x, y, s]) => window.baker.normals(x, y, s), [x, y, step]); });
    const maps = [{ normals: normalTop, depth: depthTop }], normalBytes = [];
    await timed('normalyZmenseni', async () => { while (maps.length < LEVELS.length) { const a = maps[maps.length - 1]; maps.push({ normals: reduceNormals(a.normals, a.depth), depth: reduceDepth(a.depth) }); } });
    for (const [l, { normals }] of maps.entries()) {
      const L = levels[l], dir = join(temp, 'normaly', String(L.px)), files = [];
      await mkdir(dir, { recursive: true });
      await timed('normalyKomprese', async () => { for (let j = 0; j < L.rows; j++) for (let i = 0; i < L.cols; i++) if (L.present[j][i] === '1') files.push([`${i}_${j}`, deflateRawSync(packNormals(normals.tile(i, j, true)), { level: 9 })]); });
      await timed('normalyZapis', () => pool(files, 8, ([n, b]) => writeFile(join(dir, `${n}.bin`), b)));
      normalBytes.push(files.reduce((s, [, b]) => s + b.length, 0));
    }
    const STEP = 0.002, casters = await timed('vrhaceExport', () => page.evaluate(([a, b, c]) => window.baker.casters(a, b, c), [28, 4096, STEP])), rawCasters = cellFiles.get('vrhace'), packed = deflateRawSync(rawCasters, { level: 9 });
    await writeFile(join(temp, 'vrhace.bin'), packed);

    // ── Umělé osvětlení (iterace 05D1b): osvit pěti skupin a svítící plochy ──
    const lit = await timed('svetlaVypocet', () => page.evaluate('baker.lamps()'));
    glowTop = new DepthLevel(...info.size);
    await timed('svitVykresleni', async () => { for (const [x, y] of chunks) await page.evaluate(([x, y, s]) => window.baker.glow(x, y, s), [x, y, step]); });
    let fields = GROUPS.map((_, g) => { const v = new Uint8Array(lit.w * lit.h); if (g < 4) for (let i = 0; i < v.length; i++) v[i] = field[4][4 * i + g]; else v.set(field[1]); return new Field(lit.w, lit.h, v); }), glow = glowTop;
    const stat = () => ({ tiles: [], bytes: [] }), groups = GROUPS.map((g, k) => ({ id: g.id, name: g.name, on: g.on, off: g.off, sources: lit.sources.filter((q) => q.group === k).length, ...stat() })), shine = stat(), totals = [], filled = [];
    for (const [l, L] of levels.entries()) {
      if (l) await timed('svetlaZmenseni', async () => { fields = fields.map((f) => f.halve()); glow = reduceGlow(glow); });
      const dir = join(temp, 'svetla', String(L.px)), rows = Array.from({ length: L.rows }, () => Array(L.cols).fill('0')), files = [];
      await mkdir(dir, { recursive: true });
      for (const q of [...groups, shine]) { q.tiles.push(0); q.bytes.push(0); }
      await timed('svetlaKomprese', async () => { for (let j = 0; j < L.rows; j++) for (let i = 0; i < L.cols; i++) if (L.present[j][i] === '1') {
        const parts = fields.map((f) => f.tile(i, j)), t = glow.tile(i, j), mask = t ? Uint8Array.from(t) : null, body = packLamps(parts, mask);
        if (!body) continue;
        rows[j][i] = '1'; files.push([`${i}_${j}`, deflateRawSync(body, { level: 9 })]);
        // Velikost jednotlivých skupin: každá zabalená sama, aby šly porovnat.
        for (let g = 0; g <= GROUPS.length; g++) if (body[0] & (1 << g)) { const q = groups[g] ?? shine; q.tiles[l]++; q.bytes[l] += deflateRawSync(packLamps(parts.map((f, k) => (k === g ? f : null)), g === GROUPS.length ? mask : null), { level: 9 }).length; }
      } });
      await timed('svetlaZapis', () => pool(files, 8, ([n, b]) => writeFile(join(dir, `${n}.bin`), b)));
      totals.push(files.reduce((s, [, b]) => s + b.length, 0)); filled.push(rows.map((r) => r.join('')));
    }
    if (lit.neon) await writeFile(join(temp, 'neon.bin'), deflateRawSync(cellFiles.get('neon'), { level: 9 }));
    // Podklad pro pozdější místní světlo pohyblivých objektů: kdo, odkud a jak silně svítí.
    await writeFile(join(temp, 'zdroje.json'), JSON.stringify({ jednotky: 'metry; power je osvit ve vzdálenosti 1 m ve stejných jednotkách jako slunce; útlum d^-1.8 · (1 - (d/reach)^4)^2', skupiny: GROUPS, zdroje: lit.sources }, null, 1));
    const actors = await objectLight();
    lamps = { actors, lamps: { path: 'svetla/{px}/{i}_{j}.bin', bytes: totals, present: filled, groups, glow: shine, halos: lit.halos, neon: lit.neon && { path: 'neon.bin', ...lit.neon }, sources: 'zdroje.json' } };
    console.log(`Umělé světlo: ${lit.sources.length} zdrojů (${groups.map((g) => g.sources).join(' + ')}), ${lit.maps} map zákrytu za ${(lit.ms / 1000).toFixed(1)} s, ${totals.map((b) => (b / 1024).toFixed(0)).join(' + ')} kB, neon: ${lit.neon?.text ?? 'žádný'}`);

    baseTop = new RawLevel(...info.size);
    await page.evaluate('baker.prepareBase()');
    await timed('zakladVykresleni', async () => { for (const [x, y] of chunks) await page.evaluate(([x, y, s]) => window.baker.chunk(x, y, s, s), [x, y, step]); });
    const base = [baseTop], baseBytes = [];
    await timed('zakladZmenseni', async () => { while (base.length < LEVELS.length) base.push(reduce(base[base.length - 1])); });
    for (const [l, level] of base.entries()) {
      const L = levels[l], dir = join(temp, 'zaklad', String(L.px)), files = [];
      await mkdir(dir, { recursive: true });
      await timed('zakladKomprese', () => pool(L.present.flatMap((r, j) => [...r].flatMap((c, i) => (c === '1' ? [[i, j]] : []))), 4, async ([i, j]) => { files.push([`${i}_${j}`, await encode[format](image(tileImage(level, i, j))).toBuffer()]); }));
      await timed('zakladZapis', () => pool(files, 8, ([n, b]) => writeFile(join(dir, `${n}.${format}`), b)));
      baseBytes.push(files.reduce((s, [, b]) => s + b.length, 0));
    }
    sunlight = { sunlight: { base: { path: `zaklad/{px}/{i}_{j}.${format}`, bytes: baseBytes }, normals: { path: 'normaly/{px}/{i}_{j}.bin', bytes: normalBytes }, casters: { path: 'vrhace.bin', step: STEP, ...casters, bytes: packed.length, raw: rawCasters.length } } };
    const mb = (v) => v.map((b) => (b / 2 ** 20).toFixed(2)).join(' + ');
    console.log(`Denní cyklus: základ ${mb(baseBytes)} MB, normály ${mb(normalBytes)} MB, vrhače ${casters.triangles} trojúhelníků ${mb([packed.length])} MB`);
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
  const build = createHash('sha1').update(JSON.stringify([info.fingerprint, stone, joint, info.environment.gpu, levels.map((l) => l.bytes), hiding?.depth.bytes, hiding?.geometry.bytes, identity?.ids.bytes, sunlight?.sunlight.base.bytes, sunlight?.sunlight.normals.bytes, sunlight?.sunlight.casters.bytes, lamps?.lamps.bytes])).digest('hex').slice(0, 10);
  const manifest = {
    version: 1, id, build, code, scene: 'nepravidelna', seed, fingerprint: info.fingerprint,
    material: { mode: 'D', stone, joint }, light: 'den',
    projection: { kind: 'isometric', pxPerMetre: PX_PER_M, u: '(x - z) * 36 * cos(30°)', v: '(x + z) * 18 - y * 36' },
    origin: info.origin, size: info.size, tile: TILE, gutter: GUTTER, format, path: `{px}/{i}_{j}.${format}`, levels, ...hiding, ...identity, ...sunlight, ...lamps,
    environment: info.environment, timing: { ...round(ms), ...Object.fromEntries(Object.entries(info.timing).map(([k, v]) => [`priprava.${k}`, Math.round(v)])) },
    raw: { trojuhelniku: info.triangles, mapaStinu: info.shadowMap, surovychBajtu: levels.reduce((s, l) => s + l.w * l.h * 4, 0), navaznostNejvetsiRozdil: check.nejvic, navaznostOdlisnychPixelu: Math.round(check.podil * step * step), vyrez: step },
  };
  await writeFile(join(temp, 'manifest.json'), JSON.stringify(manifest, null, 1));
  if (comparison) await writeFile(join(temp, 'porovnani-formatu.json'), JSON.stringify(comparison, null, 1));
  await rm(target, { recursive: true, force: true });
  await rename(temp, target);
  console.log(`Hotovo za ${(ms.celkem / 1000).toFixed(1)} s: ${target}`);
  console.log(manifest.timing);
  }
} finally {
  await browser.close();
  server.close();
  await rm(temp, { recursive: true, force: true });
}

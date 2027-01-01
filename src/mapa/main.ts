import './mapa.css';
import { GROUND_STEP } from './depth.ts';
import { Painter } from './draw.ts';
import { PX_PER_M, budgetTiles, project, type Camera, type Manifest } from './grid.ts';
import { Objects } from './objects.ts';
import { Occluder } from './occluder.ts';
import { environment, quantile, runRoute, type FrameReport } from './route.ts';
import { TileMap } from './tiles.ts';
import { GpuTimer } from './timer.ts';
import { LOADS, populate, type RouteData } from './traffic.ts';

/**
 * 2D prohlížeč předpečené scény. Zná jen manifest a obrázky; z 3D části
 * nedováží nic. Rozsah přístupu hlídá test `tests/dist.test.mjs`.
 * Pohyblivé objekty jsou skutečné 3D modely; město je zakrývá podle hloubky,
 * kterou dodá buď předpečená hloubka dlaždic (A), nebo pomocná geometrie (B).
 */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const canvas = $<HTMLCanvasElement>('map');
const num = (k: string, d: number) => { const v = Number(params.get(k)); return params.has(k) && Number.isFinite(v) ? v : d; };
const fmt = (v: number, d = 1) => v.toFixed(d).replace('.', ',');
const mb = (b: number) => b / 2 ** 20;
if (params.get('holy') === '1') document.body.classList.add('bare');

const painter = new Painter(canvas, params.get('aa') !== '0');
const objects = new Objects(painter.gl);
const timer = new GpuTimer(painter.gl);
type Method = '0' | 'A' | 'B';
type Load = readonly [number, number];
const METHOD_NAME: Record<Method, string> = { 0: 'bez zakrývání', A: 'A hloubka dlaždic', B: 'B pomocná geometrie' };
const parseLoad = (v: string | null): Load => { const q = /^(\d{1,3})-(\d{1,3})$/.exec(v ?? ''); return q ? [Number(q[1]), Number(q[2])] : LOADS[2]!; };
let method: Method = (['0', 'A', 'B'] as const).find((q) => q === params.get('zakryti')) ?? 'A';
let load: Load = parseLoad(params.get('zatez'));
/** `cas` v adrese zastaví provoz v daném okamžiku, aby šly srovnat snímky. */
const frozen = params.has('cas') ? num('cas', 0) : null;
let clock = frozen ?? 0;
let occluder: Occluder | null = null;
let routes: RouteData[] = [];
let map: TileMap | null = null;
let m: Manifest;
/** Střed v pixelech průmětu (nula ve světovém počátku) a měřítko v CSS px na metr. */
const home = project(3, 1.5, -4);
const view = { u: num('u', home[0]), v: num('v', home[1]), pxm: num('m', 10.3) };
let w = 1, h = 1, dpr = 1, queued = false, testing = false;
const start = { first: 0, full: 0 };

function camera(): Camera {
  const scale = (view.pxm * dpr) / PX_PER_M;
  let u = view.u + m.origin[0], v = view.v + m.origin[1];
  const exact = [1, 0.5, 0.25].find((s) => Math.abs(scale / s - 1) < 1e-6);
  if (exact) {
    // V měřítku úrovně padne texel přesně na pixel, posun se proto zaokrouhlí.
    const snap = (q: number, size: number) => (Math.round(q * exact - size / 2) + size / 2) / exact;
    u = snap(u, w); v = snap(v, h);
  }
  return { u, v, scale: exact ?? scale, w, h };
}
function paint(): void {
  if (!map) return;
  const c = camera();
  map.frame(c);
  const cam = [c.u - m.origin[0], c.v - m.origin[1], (c.scale * 2) / c.w, (c.scale * 2) / c.h] as const;
  if (method === 'B') occluder?.draw(c, cam);
  if (objects.count && m.depth) {
    // Hloubka dlaždice platí pro střed pixelu své úrovně; země se na půl pixelu liší o pár centimetrů.
    const bias = method === 'A' ? 0.02 + 0.75 * GROUND_STEP * 2 ** map.last.level : 0.02;
    objects.draw(c, cam, m.depth, bias, clock);
  }
  const l = map.last;
  if (!start.first && l.need && l.missing === 0) start.first = performance.now();
  if (!start.full && l.need && map.complete) start.full = performance.now();
}
function draw(): void {
  if (queued || testing) return;
  queued = true;
  requestAnimationFrame((now) => {
    queued = false;
    if (testing) return;
    if (frozen === null) clock = now / 1000;
    paint(); status();
    if (objects.count && frozen === null && !document.hidden) draw();
  });
}
function status(): void {
  if (!map) return;
  const l = map.last;
  $('status').textContent = `${fmt(view.pxm)} px/m · úroveň ${m.levels[l.level]!.px} · ${map.cache.size} dlaždic, ${fmt(mb(map.textureBytes), 0)} MB${objects.count ? ` · ve výřezu ${objects.last.people} chodců, ${objects.last.cars} vozidel` : ''}${map.errors ? ` · nedostupné: ${map.errors}, zkouší se znovu` : l.missing ? ' · načítá se' : ''}`;
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) b.setAttribute('aria-pressed', String(Math.abs(Number(b.dataset.zoom) - view.pxm) < 0.01));
}
const limits = () => ({ min: Math.min(4, 9), max: Math.max(36, 72 / dpr) });
function clampView(): void {
  const { min, max } = limits();
  view.pxm = Math.min(max, Math.max(min, view.pxm));
  view.u = Math.min(m.size[0] - m.origin[0], Math.max(-m.origin[0], view.u));
  view.v = Math.min(m.size[1] - m.origin[1], Math.max(-m.origin[1], view.v));
}
/** Přiblížení, při kterém bod obrazu pod (x, y) zůstane na místě. Souřadnice v CSS px od středu. */
function zoomAt(x: number, y: number, factor: number): void {
  const { min, max } = limits(), before = view.pxm;
  view.pxm = Math.min(max, Math.max(min, before * factor));
  const d = PX_PER_M / before - PX_PER_M / view.pxm;
  view.u += x * d; view.v += y * d;
  clampView(); draw();
}
function resize(pw?: number, ph?: number): void {
  dpr = devicePixelRatio;
  const r = canvas.getBoundingClientRect();
  w = Math.max(1, pw ?? Math.round(r.width * dpr)); h = Math.max(1, ph ?? Math.round(r.height * dpr));
  canvas.width = w; canvas.height = h;
  if (map) map.cache.limit = tileLimit();
  if (testing) return;
  if (map) { paint(); status(); }
}
/** Strop podle displeje; parametr `cache` (MB) ho změní pro zkoušky. */
const tileLimit = () => (params.has('cache') ? Math.max(4, Math.floor((num('cache', 64) * 2 ** 20) / (map?.tileBytes ?? 2 ** 20))) : budgetTiles(w, h));
try {
  new ResizeObserver(([e]) => { const b = e!.devicePixelContentBoxSize?.[0]; resize(b?.inlineSize, b?.blockSize); }).observe(canvas, { box: 'device-pixel-content-box' });
} catch {
  new ResizeObserver(() => resize()).observe(canvas);
}

// ── Ovládání ─────────────────────────────────────────────────
const touch = new Map<number, { x: number; y: number }>();
let speed = { x: 0, y: 0, t: 0 };
const local = (e: { clientX: number; clientY: number }) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 }; };
const pan = (dx: number, dy: number) => { view.u -= (dx * PX_PER_M) / view.pxm; view.v -= (dy * PX_PER_M) / view.pxm; clampView(); draw(); };
canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); touch.set(e.pointerId, local(e)); speed = { x: 0, y: 0, t: e.timeStamp }; });
canvas.addEventListener('pointermove', (e) => {
  const p = touch.get(e.pointerId);
  if (!p || testing) return;
  const q = local(e);
  if (touch.size === 1) {
    pan(q.x - p.x, q.y - p.y);
    const dt = Math.max(1, e.timeStamp - speed.t), k = Math.min(1, dt / 50);
    speed = { x: speed.x * (1 - k) + ((q.x - p.x) / dt) * k, y: speed.y * (1 - k) + ((q.y - p.y) / dt) * k, t: e.timeStamp };
  } else {
    const o = [...touch.entries()].find(([id]) => id !== e.pointerId)![1];
    pan((q.x - p.x) / 2, (q.y - p.y) / 2);
    zoomAt((q.x + o.x) / 2, (q.y + o.y) / 2, Math.hypot(q.x - o.x, q.y - o.y) / Math.max(1, Math.hypot(p.x - o.x, p.y - o.y)));
    speed = { x: 0, y: 0, t: e.timeStamp };
  }
  touch.set(e.pointerId, q);
});
const drop = (e: PointerEvent) => {
  if (!touch.delete(e.pointerId) || touch.size || e.timeStamp - speed.t > 60) return;
  // Krátký doběh po puštění prstu.
  let last = performance.now();
  const s = speed;
  const glide = (now: number) => {
    const dt = Math.min(50, now - last); last = now;
    if (s !== speed || touch.size || testing || Math.hypot(s.x, s.y) < 0.03) return;
    pan(s.x * dt, s.y * dt);
    const f = Math.exp(-dt / 220); s.x *= f; s.y *= f;
    requestAnimationFrame(glide);
  };
  if (Math.hypot(s.x, s.y) > 0.15) requestAnimationFrame(glide);
};
canvas.addEventListener('pointerup', drop);
canvas.addEventListener('pointercancel', drop);
canvas.addEventListener('wheel', (e) => { e.preventDefault(); if (testing) return; const p = local(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.deltaMode ? 0.03 : 0.0012))); }, { passive: false });
canvas.addEventListener('keydown', (e) => {
  const f = { ArrowLeft: () => pan(80, 0), ArrowRight: () => pan(-80, 0), ArrowUp: () => pan(0, 80), ArrowDown: () => pan(0, -80), '+': () => zoomAt(0, 0, 1.25), '-': () => zoomAt(0, 0, 0.8) }[e.key];
  if (f && !testing) { e.preventDefault(); f(); }
});
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) b.onclick = () => zoomAt(0, 0, Number(b.dataset.zoom) / view.pxm);
canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
canvas.addEventListener('webglcontextrestored', () => { map?.clear(); occluder?.clear(); painter.init(); occluder?.init(); objects.init(); draw(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) draw(); });

// ── Metoda a zátěž ───────────────────────────────────────────
function configure(next: Method, count: Load): void {
  method = next; load = count;
  map!.depth = method === 'A';
  map!.cache.limit = tileLimit();
  if (method !== 'B') occluder?.clear();
  objects.set(count[0] + count[1] ? populate(routes, ...count) : { people: [], cars: [] });
  $<HTMLSelectElement>('method').value = method;
  $<HTMLSelectElement>('load').value = load.join('-');
  params.set('zakryti', method); params.set('zatez', load.join('-'));
  const q = new URLSearchParams([...params].filter(([k]) => k !== 'test'));
  history.replaceState(null, '', `?${q}`);
  draw();
}
$('method').onchange = () => configure($<HTMLSelectElement>('method').value as Method, load);
$('load').onchange = () => configure(method, parseLoad($<HTMLSelectElement>('load').value));

// ── Měření ───────────────────────────────────────────────────
interface Coverage { snimkuBezDat: number; snimkuHrubsich: number; snimkuBezGeometrie: number; nejvicNepokryto: number }
interface Visible { chodcuPrumer: number; chodcuNejvic: number; vozidelPrumer: number; vozidelNejvic: number; kresleniPrumer: number; kresleniNejvic: number; trojuhelnikuPrumer: number; trojuhelnikuNejvic: number }
type Pass = FrameReport & Coverage & { pozadavku: number; MB: number; veVyrezu: Visible; gpu: { median: number; p95: number; vzorku: number } | null };
interface Run { metoda: Method; chodcu: number; vozidel: number; studena: Pass; zahrata: Pass; pamet: Record<string, number> }
type StartInfo = { prvniObraz: number; uplny: number; pozadavku: number; MB: number };
interface Report { verze: 2; id: string; kdy: string; vyhlazovani: boolean; prostredi: Record<string, string>; start: Record<string, StartInfo>; behy: Run[] }
const STORE = 'mapa-test';
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const ready = () => map!.complete && !map!.last.missing && (method !== 'B' || (occluder?.complete ?? true));
async function settled(): Promise<void> {
  do { paint(); await new Promise(requestAnimationFrame); } while (!ready());
}
const traffic = () => ({ n: map!.requests + (occluder?.requests ?? 0), b: map!.bytes + (occluder?.bytes ?? 0) });
async function pass(): Promise<Pass> {
  const before = traffic(), c: Coverage = { snimkuBezDat: 0, snimkuHrubsich: 0, snimkuBezGeometrie: 0, nejvicNepokryto: 0 };
  const people: number[] = [], cars: number[] = [], calls: number[] = [], tris: number[] = [];
  timer.samples = [];
  const r = await runRoute((p, t) => {
    Object.assign(view, p); clock = t;
    timer.begin(); paint(); timer.end();
    const l = map!.last, o = objects.last, g = method === 'B' ? occluder?.last : undefined;
    if (l.missing) c.snimkuBezDat++;
    if (l.coarse) c.snimkuHrubsich++;
    if (g?.missing) c.snimkuBezGeometrie++;
    c.nejvicNepokryto = Math.max(c.nejvicNepokryto, round(l.missing / Math.max(1, l.need)));
    const on = objects.count > 0;
    people.push(on ? o.people : 0); cars.push(on ? o.cars : 0);
    calls.push(painter.calls + (on ? o.calls : 0) + (g?.calls ?? 0));
    tris.push(painter.calls * 2 + (on ? o.triangles : 0) + (g?.triangles ?? 0));
  });
  const avg = (v: number[]) => round(v.reduce((a, b) => a + b, 0) / Math.max(1, v.length), 1), top = (v: number[]) => Math.max(0, ...v), after = traffic();
  const gpu = timer.samples.length > 20 ? { median: round(quantile(timer.samples, 0.5)), p95: round(quantile(timer.samples, 0.95)), vzorku: timer.samples.length } : null;
  return { ...r, ...c, pozadavku: after.n - before.n, MB: round(mb(after.b - before.b)), gpu,
    veVyrezu: { chodcuPrumer: avg(people), chodcuNejvic: top(people), vozidelPrumer: avg(cars), vozidelNejvic: top(cars), kresleniPrumer: avg(calls), kresleniNejvic: top(calls), trojuhelnikuPrumer: Math.round(avg(tris)), trojuhelnikuNejvic: top(tris) } };
}
async function measure(next: Method, count: Load): Promise<Run> {
  configure(next, count);
  const mode = (q: RequestCache) => { map!.fetchMode = q; if (occluder) occluder.fetchMode = q; };
  mode('reload');
  map!.clear(); occluder?.clear();
  map!.cache.peak = 0; map!.cache.evicted = 0; map!.peakBitmaps = 0; if (occluder) occluder.peak = 0;
  const studena = await pass();
  mode('default');
  const zahrata = await pass();
  const textures = mb(map!.cache.peak * map!.tileBytes), geometry = mb(occluder && method === 'B' ? occluder.peak : 0), models = mb(objects.count ? objects.memory : 0);
  return { metoda: method, chodcu: count[0], vozidel: count[1], studena, zahrata, pamet: { dlazdicNejvic: map!.cache.peak, strop: map!.cache.limit, vyrazeno: map!.cache.evicted, rozbalenychObrazuNejvic: map!.peakBitmaps, texturyMB: round(textures, 1), pomocnaGeometrieMB: round(geometry, 2), objektyMB: round(models, 2), celkemMB: round(textures + geometry + models, 1) } };
}
const startInfo = (): StartInfo => ({ prvniObraz: Math.round(start.first), uplny: Math.round(start.full), pozadavku: traffic().n, MB: round(mb(traffic().b)) });
const PLANS: Record<string, readonly (readonly [Method, Load])[]> = {
  srovnani: [['0', LOADS[0]!], ['A', LOADS[2]!], ['B', LOADS[2]!]],
  uplne: [['0', LOADS[0]!], ['A', LOADS[0]!], ['B', LOADS[0]!], ['A', LOADS[1]!], ['B', LOADS[1]!], ['A', LOADS[2]!], ['B', LOADS[2]!], ['A', LOADS[3]!], ['B', LOADS[3]!]],
};
function describe(r: Report): string {
  const s = (n: string, t: StartInfo) => `${n}: první obraz ${t.prvniObraz} ms, úplný ${t.uplny} ms (${t.pozadavku} požadavků, načteno ${fmt(t.MB, 2)} MB včetně cache prohlížeče)`;
  const line = (n: string, t: Pass) => `  ${n}: ${fmt(t.fps)} FPS, medián ${fmt(t.median)}, p95 ${fmt(t.p95)}, nejdelší ${fmt(t.max)} ms; nad 20 ms ${t.over20} z ${t.frames}\n    skript medián ${fmt(t.workMedian, 2)}, p95 ${fmt(t.workP95, 2)} ms; GPU ${t.gpu ? `medián ${fmt(t.gpu.median, 2)}, p95 ${fmt(t.gpu.p95, 2)} ms` : 'prohlížeč neměří'}\n    bez obrazu ${t.snimkuBezDat}, hrubší podklad ${t.snimkuHrubsich}, bez pomocné geometrie ${t.snimkuBezGeometrie} snímků; ${t.pozadavku} požadavků, ${fmt(t.MB, 2)} MB`;
  return [`2D, sada ${r.id}, vyhlazování ${r.vyhlazovani ? 'zapnuté' : 'vypnuté'}`, ...Object.entries(r.start).map(([k, v]) => s(k === 'studeny' ? 'Studený start' : 'Opakovaný start', v)),
    ...r.behy.flatMap((b) => [`\n${METHOD_NAME[b.metoda]}, ${b.chodcu} chodců, ${b.vozidel} vozidel`, line('studená', b.studena), line('zahřátá', b.zahrata),
      `  ve výřezu průměr ${fmt(b.zahrata.veVyrezu.chodcuPrumer)} + ${fmt(b.zahrata.veVyrezu.vozidelPrumer)}, nejvíc ${b.zahrata.veVyrezu.chodcuNejvic} + ${b.zahrata.veVyrezu.vozidelNejvic}; ${fmt(b.zahrata.veVyrezu.kresleniPrumer, 0)} vykreslení, ${b.zahrata.veVyrezu.trojuhelnikuPrumer.toLocaleString('cs')} trojúhelníků`,
      `  paměť (odhad): dlaždice ${fmt(b.pamet.texturyMB!)} + geometrie ${fmt(b.pamet.pomocnaGeometrieMB!)} + objekty ${fmt(b.pamet.objektyMB!, 2)} = ${fmt(b.pamet.celkemMB!)} MB`]), '', ...Object.entries(r.prostredi).map(([k, v]) => `${k}: ${v}`)].join('\n');
}
let latest: Report | null = null;
function show(r: Report): void {
  latest = r;
  Object.assign(window, { vysledekTrasy: r });
  $('report').textContent = describe(r);
  $('result').hidden = false;
  $('copied').textContent = '';
}
/** 1: studený start a trasa dvakrát, 2: po opětovném načtení start s HTTP cache, jméno plánu: více nastavení po sobě. */
async function test(stage: string): Promise<void> {
  testing = true;
  const say = (v: string) => { $('status').textContent = `${v} Nechte stránku na popředí.`; };
  const keep = [method, load] as const;
  say('Měří se…');
  await settled();
  const head = (): Report => ({ verze: 2, id: m.id, kdy: new Date().toISOString(), vyhlazovani: painter.gl.getContextAttributes()?.antialias ?? false, prostredi: environment(painter.gl), start: {}, behy: [] });
  let r: Report;
  if (stage === '2') {
    r = JSON.parse(sessionStorage.getItem(STORE) ?? 'null') as Report ?? head();
    r.start.opakovany = startInfo();
  } else {
    r = head();
    if (stage === '1') r.start.studeny = startInfo();
    const plan = PLANS[stage] ?? [keep];
    await new Promise((q) => setTimeout(q, 500));
    for (const [i, [a, b]] of plan.entries()) { say(`Měření ${i + 1} z ${plan.length}: ${METHOD_NAME[a]}, ${b[0]} chodců, ${b[1]} vozidel.`); r.behy.push(await measure(a, b)); }
    if (stage === '1') {
      sessionStorage.setItem(STORE, JSON.stringify(r));
      params.set('test', '2');
      location.search = params.toString();
      return;
    }
  }
  testing = false;
  params.delete('test');
  configure(...keep);
  show(r);
  Object.assign(view, { u: home[0], v: home[1], pxm: 10.3 });
  draw();
}
const launch = (stage: string) => { params.set('test', stage); location.search = params.toString(); };
$('test').onclick = () => launch('1');
$('compare').onclick = () => launch('srovnani');
$('compareAll').onclick = () => launch('uplne');
$('close').onclick = () => { $('result').hidden = true; };
/** Přes http v místní síti není Clipboard API; starší příkaz pro kopírování tam funguje. */
async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* zkusí se starší způsob */ }
  const t = document.createElement('textarea');
  t.value = text; t.readOnly = true; t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(t);
  t.focus(); t.select(); t.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  t.remove();
  return ok;
}
$('copy').onclick = async () => { const ok = latest && await copy(`${describe(latest)}\n\n${JSON.stringify(latest)}`); $('copied').textContent = ok ? 'Zkopírováno' : 'Kopírování nejde, použijte stažení'; };
$('save').onclick = () => {
  if (!latest) return;
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([JSON.stringify(latest, null, 1)], { type: 'application/json' }));
  a.href = url; a.download = `mereni-${latest.id}-${latest.kdy.slice(0, 16).replace(/[:T]/g, '-')}.json`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  $('copied').textContent = 'Uloženo do stažených souborů';
};

// ── Start ────────────────────────────────────────────────────
async function begin(): Promise<void> {
  const list = await fetch('sady/index.json', { cache: 'no-cache' });
  if (!list.ok || !list.headers.get('Content-Type')?.includes('json')) throw new Error('Tento server nezná upečené sady. Spusťte npm run mapa, nebo znovu npm run dev.');
  const sets = (await list.json()) as { id: string; seed: string }[];
  const id = params.get('sada') ?? sets[0]?.id;
  if (!id || !sets.some((s) => s.id === id)) throw new Error(id ? `Sada „${id}“ není upečená.` : 'Žádná sada není upečená. Spusťte npm run bake.');
  const select = $<HTMLSelectElement>('set');
  select.replaceChildren(...sets.map((s) => new Option(s.id, s.id, false, s.id === id)));
  select.onchange = () => { params.set('sada', select.value); location.search = params.toString(); };
  const base = `sady/${encodeURIComponent(id)}/`;
  const r = await fetch(`${base}manifest.json`, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`Manifest sady „${id}“ se nepodařilo načíst.`);
  m = (await r.json()) as Manifest;
  map = new TileMap(m, base, painter, tileLimit(), draw);
  const stage = params.get('test');
  if (stage === '1') map.fetchMode = 'reload';
  if (m.geometry && m.depth && m.traffic) {
    occluder = new Occluder(painter.gl, m, base, draw);
    occluder.fetchMode = map.fetchMode;
    routes = ((await (await fetch(`${base}${m.traffic}?v=${m.build}`)).json()) as { routes: RouteData[] }).routes;
  } else for (const q of ['method', 'load', 'compare', 'compareAll']) $<HTMLButtonElement>(q).disabled = true; // starší sada bez hloubky
  clampView();
  if (occluder) configure(method, load); else { method = '0'; load = LOADS[0]!; }
  resize();
  if (stage) await test(stage);
}
Object.assign(window, { mapa: {
  set(u: number, v: number, pxm: number) { Object.assign(view, { u, v, pxm }); paint(); },
  configure, objects, occluder: () => occluder, paint, measure,
  time(t: number) { clock = t; paint(); },
  mask(on: boolean) { objects.mask = on; paint(); },
  async settled() { await settled(); paint(); },
  get state() { return { ...map!.last, cache: map!.cache.size, limit: map!.cache.limit, peak: map!.cache.peak, requests: map!.requests, bytes: map!.bytes, view: { ...view }, start: { ...start }, idle: map!.idle }; },
  get manifest() { return m; }, tiles: () => map, painter,
} });
begin().catch((e: unknown) => { $('status').textContent = e instanceof Error ? e.message : String(e); });

import './mapa.css';
import { GROUND_STEP } from './depth.ts';
import { Painter } from './draw.ts';
import { Picker } from './picker.ts';
import { Selection, codeOf, type Target } from './selection.ts';
import { Tap } from './tap.ts';
import { PX_PER_M, budgetTiles, project, type Camera, type Manifest } from './grid.ts';
import { Objects } from './objects.ts';
import { Occluder } from './occluder.ts';
import { ROUTE_SECONDS, environment, quantile, routeAt, runRoute, type FrameReport } from './route.ts';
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
const picker = new Picker(painter.gl);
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
/** Pohled posledního nakresleného snímku; výběr se vždy týká toho, co je vidět. */
let shown: Camera | null = null;
const syncAddress = () => { const q = new URLSearchParams([...params].filter(([k]) => k !== 'test')); history.replaceState(null, '', `?${q}`); };
const selection = new Selection(objects, params, () => { if (!map || testing) return; syncAddress(); draw(); });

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
const camOf = (c: Camera) => [c.u - m.origin[0], c.v - m.origin[1], (c.scale * 2) / c.w, (c.scale * 2) / c.h] as const;
/** Hloubka dlaždice platí pro střed pixelu své úrovně; země se na půl pixelu liší o pár centimetrů. */
const bias = () => (method === 'A' ? 0.02 + 0.75 * GROUND_STEP * 2 ** map!.last.level : 0.02);
function paint(): void {
  if (!map) return;
  const c = camera();
  map.frame(c);
  shown = c;
  const cam = camOf(c);
  if (method === 'B') occluder?.draw(c, cam);
  if (objects.count && m.depth) {
    objects.draw(c, cam, m.depth, bias(), clock);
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
let speed = { x: 0, y: 0, t: 0 }, gliding = false;
const tap = new Tap();
const local = (e: { clientX: number; clientY: number }) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 }; };
const pan = (dx: number, dy: number) => { view.u -= (dx * PX_PER_M) / view.pxm; view.v -= (dy * PX_PER_M) / view.pxm; clampView(); draw(); };
canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); tap.press(e.pointerId, local(e), e.timeStamp, e.pointerType !== 'mouse', gliding || e.button !== 0); gliding = false; touch.set(e.pointerId, local(e)); speed = { x: 0, y: 0, t: e.timeStamp }; });
canvas.addEventListener('pointermove', (e) => {
  const p = touch.get(e.pointerId);
  if (!p || testing) return;
  const q = local(e);
  tap.move(q);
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
  const known = touch.delete(e.pointerId), p = local(e);
  if (e.type === 'pointercancel') tap.cancel(e.pointerId);
  else if (tap.release(e.pointerId, p, e.timeStamp) && known && !testing) { void pick(p.x, p.y, e.pointerType !== 'mouse'); return; }
  if (!known || touch.size || e.timeStamp - speed.t > 60) return;
  // Krátký doběh po puštění prstu.
  let last = performance.now();
  const s = speed;
  const glide = (now: number) => {
    const dt = Math.min(50, now - last); last = now;
    if (s !== speed || touch.size || testing) return;
    if (Math.hypot(s.x, s.y) < 0.03) { gliding = false; return; }
    pan(s.x * dt, s.y * dt);
    const f = Math.exp(-dt / 220); s.x *= f; s.y *= f;
    requestAnimationFrame(glide);
  };
  if (Math.hypot(s.x, s.y) > 0.15) { gliding = true; requestAnimationFrame(glide); }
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
canvas.addEventListener('webglcontextrestored', () => { map?.clear(); occluder?.clear(); painter.init(); occluder?.init(); objects.init(); picker.init(); draw(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) draw(); });

// ── Výběr ────────────────────────────────────────────────────
/** Doby jednoho výběru v ms: čekání na data, samotné zpracování a čas do snímku se zvýrazněním. */
interface Timing { data: number; zpracovani: number; obraz: number }
let latestPick = 0;
const RADIUS = { touch: 8, mouse: 3 } as const, PATIENCE = 4000;
const same = (a: Camera, b: Camera | null) => !!b && a.u === b.u && a.v === b.v && a.scale === b.scale && a.w === b.w && a.h === b.h;
/** x, y v CSS pixelech od středu plátna. Vrátí doby, nebo null, když výběr neproběhl. */
async function pick(x: number, y: number, touch: boolean): Promise<Timing | null> {
  const c = shown, mine = ++latestPick, begun = performance.now();
  if (!map || !c || !selection.ready) return null;
  const px = Math.floor(x * dpr + c.w / 2), py = Math.floor(y * dpr + c.h / 2), radius = Math.round((touch ? RADIUS.touch : RADIUS.mouse) * dpr), n = 2 * radius + 1;
  // Okolí dotyku jako malý pohled: jeho prostřední pixel je přesně ten, na který se klepnulo.
  const near: Camera = { u: c.u + (px + 0.5 - c.w / 2) / c.scale, v: c.v + (py + 0.5 - c.h / 2) / c.scale, scale: c.scale, w: n, h: n };
  const t = clock, way = method, have = () => map!.covers(near) && (way !== 'B' || !occluder || occluder.covers(near));
  // Dokud data chybí, nic se neuhodne. Čeká se na ně jen do změny pohledu.
  let waited = false;
  while (!have()) {
    if (!waited) { waited = true; selection.say('Načítají se data pro výběr…'); }
    await new Promise((r) => setTimeout(r, 16));
    if (mine !== latestPick) return null;
    if (!same(c, shown) || way !== method || performance.now() - begun > PATIENCE) { selection.choose(selection.target); return null; }
  }
  const from = performance.now();
  let target: Target = null;
  try {
    // Zastavený čas: objekt se hledá tam, kde byl na snímku, na který se klepnulo.
    if (objects.count && m.depth) target = await picker.nearest(n, radius, () => backdrop(near), () => objects.identify(near, camOf(near), m.depth!, bias(), t));
  } catch (e) { console.warn(e); if (mine === latestPick) selection.choose(selection.target); return null; }
  if (mine !== latestPick) return null;
  const id = target ? 0 : map.idAt(near.u, near.v);
  // Dlaždice mohla mezitím vypadnout; radši nic než soused.
  if (id === null) { selection.choose(selection.target); return null; }
  selection.choose(target ?? (id ? { id } : null));
  const done = performance.now();
  return new Promise((r) => requestAnimationFrame(() => setTimeout(() => r({ data: from - begun, zpracovani: done - from, obraz: performance.now() - begun }))));
}
function backdrop(c: Camera): void { if (method === 'A') map!.backdrop(c); else if (method === 'B') occluder?.draw(c, camOf(c), true); }

// ── Metoda a zátěž ───────────────────────────────────────────
function configure(next: Method, count: Load): void {
  // Čísla chodců a vozů platí jen pro jednu zátěž.
  if (count.join() !== load.join() && selection.target && !('id' in selection.target)) selection.choose(null);
  method = next; load = count;
  map!.depth = method === 'A';
  map!.cache.limit = tileLimit();
  if (method !== 'B') occluder?.clear();
  objects.set(count[0] + count[1] ? populate(routes, ...count) : { people: [], cars: [] });
  $<HTMLSelectElement>('method').value = method;
  $<HTMLSelectElement>('load').value = load.join('-');
  params.set('zakryti', method); params.set('zatez', load.join('-'));
  syncAddress();
  draw();
}
$('method').onchange = () => configure($<HTMLSelectElement>('method').value as Method, load);
$('load').onchange = () => configure(method, parseLoad($<HTMLSelectElement>('load').value));

// ── Měření ───────────────────────────────────────────────────
interface Coverage { snimkuBezDat: number; snimkuHrubsich: number; snimkuBezGeometrie: number; nejvicNepokryto: number }
interface Visible { chodcuPrumer: number; chodcuNejvic: number; vozidelPrumer: number; vozidelNejvic: number; kresleniPrumer: number; kresleniNejvic: number; trojuhelnikuPrumer: number; trojuhelnikuNejvic: number }
type Pass = FrameReport & Coverage & { pozadavku: number; MB: number; MBmapID: number; veVyrezu: Visible; gpu: { median: number; p95: number; vzorku: number } | null };
interface Spread { median: number; p95: number; max: number }
/** data = čekání na dlaždici nebo geometrii, zpracovani = vyhodnocení po načtení, obraz = od klepnutí po snímek se zvýrazněním. */
interface PickReport { vzorku: number; nedokonceno: number; domy: number; objekty: number; pozadi: number; zpracovani: Spread; obraz: Spread; studene: { vzorku: number; data: Spread; obraz: Spread } }
/** Objekty, po kterých na obrazovce opravdu něco zbylo; veVyrezu proti tomu počítá i ty schované za domy. */
interface Seen { mist: number; nejmenePx: number; chodcuPrumer: number; chodcuNejvic: number; vozidelPrumer: number; vozidelNejvic: number }
interface Run { metoda: Method; chodcu: number; vozidel: number; oznaceni: { vybrano: string; domuVRodinach: number; zvyrazneni: boolean }; studena: Pass; zahrata: Pass; vyber?: PickReport; viditelne?: Seen; pamet: Record<string, number> }
type StartInfo = { prvniObraz: number; uplny: number; pozadavku: number; MB: number };
interface Report { verze: 3; id: string; kdy: string; vyhlazovani: boolean; prostredi: Record<string, string>; start: Record<string, StartInfo>; behy: Run[] }
const STORE = 'mapa-test';
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const ready = () => map!.complete && !map!.last.missing && (method !== 'B' || (occluder?.complete ?? true));
async function settled(): Promise<void> {
  do { paint(); await new Promise(requestAnimationFrame); } while (!ready());
}
const traffic = () => ({ n: map!.requests + (occluder?.requests ?? 0), b: map!.bytes + (occluder?.bytes ?? 0) });
async function pass(): Promise<Pass> {
  const before = traffic(), idBefore = map!.idBytes, c: Coverage = { snimkuBezDat: 0, snimkuHrubsich: 0, snimkuBezGeometrie: 0, nejvicNepokryto: 0 };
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
  return { ...r, ...c, pozadavku: after.n - before.n, MB: round(mb(after.b - before.b)), MBmapID: round(mb(map!.idBytes - idBefore), 3), gpu,
    veVyrezu: { chodcuPrumer: avg(people), chodcuNejvic: top(people), vozidelPrumer: avg(cars), vozidelNejvic: top(cars), kresleniPrumer: avg(calls), kresleniNejvic: top(calls), trojuhelnikuPrumer: Math.round(avg(tris)), trojuhelnikuNejvic: top(tris) } };
}
const spread = (v: number[]): Spread => ({ median: round(quantile(v, 0.5), 1), p95: round(quantile(v, 0.95), 1), max: round(Math.max(0, ...v), 1) });
/** Klepnutí na pevných místech trasy; obraz při nich běží dál jako při hře. Spouští se až po měření plynulosti. */
async function measurePicks(): Promise<PickReport> {
  let t = 0, run = true;
  const loop = (now: number) => { if (!run) return; clock = t + now / 1000; paint(); requestAnimationFrame(loop); };
  const at = (k: number) => { const p = routeAt(k); Object.assign(view, p); }, keep = selection.save();
  const warm: Timing[] = [], cold: Timing[] = [], r = { domy: 0, objekty: 0, pozadi: 0 };
  let failed = 0;
  const q = (i: number, size: number) => ((i * 0.618034) % 1 - 0.5) * 0.8 * size;
  const width = w / dpr, height = h / dpr;
  requestAnimationFrame(loop);
  const calm = async () => { do await new Promise(requestAnimationFrame); while (!ready()); };
  for (const [s, k] of [1, 5, 9, 11, 14, 17, 21, 25].entries()) {
    at(k); t = -performance.now() / 1000 + k;
    await new Promise(requestAnimationFrame); await calm();
    for (let i = 0; i < 6; i++) {
      const v = await pick(q(7 * s + i + 1, width), q(3 * (7 * s + i + 1) + 0.5, height), true);
      if (!v) { failed++; continue; }
      warm.push(v);
      if (!selection.target) r.pozadi++; else if ('id' in selection.target) r.domy++; else r.objekty++;
    }
  }
  // Nejhorší případ: klepnutí hned po skoku na místo, které není v paměti ani v cache prohlížeče.
  map!.fetchMode = 'reload'; if (occluder) occluder.fetchMode = 'reload';
  for (const k of [3, 9, 14, 23, 25]) {
    map!.clear(); occluder?.clear(); at(k);
    await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
    const v = await pick(20, 10, true);
    if (v) cold.push(v); else failed++;
  }
  map!.fetchMode = 'default'; if (occluder) occluder.fetchMode = 'default';
  run = false;
  keep();
  return { vzorku: warm.length, nedokonceno: failed, ...r, zpracovani: spread(warm.map((v) => v.zpracovani)), obraz: spread(warm.map((v) => v.obraz)), studene: { vzorku: cold.length, data: spread(cold.map((v) => v.data)), obraz: spread(cold.map((v) => v.obraz)) } };
}
async function measureSeen(): Promise<Seen> {
  const people: number[] = [], cars: number[] = [], least = Math.ceil(3 * dpr * dpr);
  for (let k = 1; k < ROUTE_SECONDS; k += 2) {
    Object.assign(view, routeAt(k)); clock = k;
    await settled();
    const c = shown!, v = picker.census(c.w, c.h, least, () => backdrop(c), () => objects.identify(c, camOf(c), m.depth!, bias(), clock));
    people.push(v.people); cars.push(v.cars);
  }
  picker.free();
  const avg = (v: number[]) => round(v.reduce((a, b) => a + b, 0) / v.length, 1);
  return { mist: people.length, nejmenePx: least, chodcuPrumer: avg(people), chodcuNejvic: Math.max(...people), vozidelPrumer: avg(cars), vozidelNejvic: Math.max(...cars) };
}
async function measure(next: Method, count: Load, picks = false): Promise<Run> {
  configure(next, count);
  const mode = (q: RequestCache) => { map!.fetchMode = q; if (occluder) occluder.fetchMode = q; };
  mode('reload');
  map!.clear(); occluder?.clear();
  map!.cache.peak = 0; map!.cache.evicted = 0; map!.peakBitmaps = 0; painter.markPeak = 0; if (occluder) occluder.peak = 0;
  const studena = await pass();
  mode('default');
  const zahrata = await pass();
  const marked = { vybrano: codeOf(selection.target), domuVRodinach: selection.marks.family.size, zvyrazneni: selection.marks.enabled }, masks = mb(painter.markPeak), index = mb(map!.idMemory);
  const textures = mb(map!.cache.peak * map!.tileBytes), geometry = mb(occluder && method === 'B' ? occluder.peak : 0), models = mb(objects.count ? objects.memory : 0);
  const stats = { peak: map!.cache.peak, evicted: map!.cache.evicted, bitmaps: map!.peakBitmaps }, extra = picks && selection.ready && objects.count ? { vyber: await measurePicks(), viditelne: await measureSeen() } : {};
  return { metoda: method, chodcu: count[0], vozidel: count[1], oznaceni: marked, studena, zahrata, ...extra, pamet: { dlazdicNejvic: stats.peak, strop: map!.cache.limit, vyrazeno: stats.evicted, rozbalenychObrazuNejvic: stats.bitmaps, texturyMB: round(textures, 1), pomocnaGeometrieMB: round(geometry, 2), objektyMB: round(models, 2), texturyZvyrazneniMB: round(masks, 1), mapyIdMB: round(index, 1), celkemMB: round(textures + geometry + models + masks + index, 1) } };
}
const startInfo = (): StartInfo => ({ prvniObraz: Math.round(start.first), uplny: Math.round(start.full), pozadavku: traffic().n, MB: round(mb(traffic().b)) });
/** Trasa s vybraným domem a několika rodinami; po ní se změří rychlost výběru a skutečně viditelné objekty. */
const PICK_PLAN = 'vyber';
const PLANS: Record<string, readonly (readonly [Method, Load])[]> = {
  srovnani: [['0', LOADS[0]!], ['A', LOADS[2]!], ['B', LOADS[2]!]],
  [PICK_PLAN]: [['A', LOADS[2]!], ['B', LOADS[2]!], ['A', LOADS[3]!], ['B', LOADS[3]!]],
  uplne: [['0', LOADS[0]!], ['A', LOADS[0]!], ['B', LOADS[0]!], ['A', LOADS[1]!], ['B', LOADS[1]!], ['A', LOADS[2]!], ['B', LOADS[2]!], ['A', LOADS[3]!], ['B', LOADS[3]!]],
};
function describe(r: Report): string {
  const s = (n: string, t: StartInfo) => `${n}: první obraz ${t.prvniObraz} ms, úplný ${t.uplny} ms (${t.pozadavku} požadavků, načteno ${fmt(t.MB, 2)} MB včetně cache prohlížeče)`;
  const line = (n: string, t: Pass) => `  ${n}: ${fmt(t.fps)} FPS, medián ${fmt(t.median)}, p95 ${fmt(t.p95)}, nejdelší ${fmt(t.max)} ms; nad 20 ms ${t.over20} z ${t.frames}\n    skript medián ${fmt(t.workMedian, 2)}, p95 ${fmt(t.workP95, 2)} ms; GPU ${t.gpu ? `medián ${fmt(t.gpu.median, 2)}, p95 ${fmt(t.gpu.p95, 2)} ms` : 'prohlížeč neměří'}\n    bez obrazu ${t.snimkuBezDat}, hrubší podklad ${t.snimkuHrubsich}, bez pomocné geometrie ${t.snimkuBezGeometrie} snímků; ${t.pozadavku} požadavků, ${fmt(t.MB, 2)} MB`;
  return [`2D, sada ${r.id}, vyhlazování ${r.vyhlazovani ? 'zapnuté' : 'vypnuté'}`, ...Object.entries(r.start).map(([k, v]) => s(k === 'studeny' ? 'Studený start' : 'Opakovaný start', v)),
    ...r.behy.flatMap((b) => [`\n${METHOD_NAME[b.metoda]}, ${b.chodcu} chodců, ${b.vozidel} vozidel${b.oznaceni.vybrano || b.oznaceni.domuVRodinach ? `, vybráno ${b.oznaceni.vybrano || 'nic'}, v rodinách ${b.oznaceni.domuVRodinach} domů${b.oznaceni.zvyrazneni ? '' : ', zvýraznění vypnuté'}` : ''}`, line('studená', b.studena), line('zahřátá', b.zahrata),
      `  ve výřezu průměr ${fmt(b.zahrata.veVyrezu.chodcuPrumer)} + ${fmt(b.zahrata.veVyrezu.vozidelPrumer)}, nejvíc ${b.zahrata.veVyrezu.chodcuNejvic} + ${b.zahrata.veVyrezu.vozidelNejvic}; ${fmt(b.zahrata.veVyrezu.kresleniPrumer, 0)} vykreslení, ${b.zahrata.veVyrezu.trojuhelnikuPrumer.toLocaleString('cs')} trojúhelníků`,
      ...(b.viditelne ? [`  opravdu vidět průměr ${fmt(b.viditelne.chodcuPrumer)} + ${fmt(b.viditelne.vozidelPrumer)}, nejvíc ${b.viditelne.chodcuNejvic} + ${b.viditelne.vozidelNejvic} (${b.viditelne.mist} míst trasy)`] : []),
      ...(b.vyber ? [`  výběr (${b.vyber.vzorku}×: ${b.vyber.domy} domů, ${b.vyber.objekty} objektů, ${b.vyber.pozadi} pozadí; nedokončeno ${b.vyber.nedokonceno}): zpracování medián ${fmt(b.vyber.zpracovani.median)}, p95 ${fmt(b.vyber.zpracovani.p95)}, max ${fmt(b.vyber.zpracovani.max)} ms; do obrazu medián ${fmt(b.vyber.obraz.median)}, p95 ${fmt(b.vyber.obraz.p95)} ms`,
        `  výběr bez dat v paměti (${b.vyber.studene.vzorku}×): čekání na data medián ${fmt(b.vyber.studene.data.median)}, max ${fmt(b.vyber.studene.data.max)} ms`] : []),
      `  paměť (odhad): dlaždice ${fmt(b.pamet.texturyMB!)} + geometrie ${fmt(b.pamet.pomocnaGeometrieMB!)} + objekty ${fmt(b.pamet.objektyMB!, 2)} + zvýraznění ${fmt(b.pamet.texturyZvyrazneniMB!)} + mapy ID ${fmt(b.pamet.mapyIdMB!)} = ${fmt(b.pamet.celkemMB!)} MB`]), '', ...Object.entries(r.prostredi).map(([k, v]) => `${k}: ${v}`)].join('\n');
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
  const keep = [method, load] as const, restore = selection.save();
  // Dosavadní srovnání běží bez označení, aby šlo porovnat s iterací 05B.
  if (PLANS[stage]) selection.preset(stage === PICK_PLAN);
  say('Měří se…');
  await settled();
  const head = (): Report => ({ verze: 3, id: m.id, kdy: new Date().toISOString(), vyhlazovani: painter.gl.getContextAttributes()?.antialias ?? false, prostredi: environment(painter.gl), start: {}, behy: [] });
  let r: Report;
  if (stage === '2') {
    r = JSON.parse(sessionStorage.getItem(STORE) ?? 'null') as Report ?? head();
    r.start.opakovany = startInfo();
  } else {
    r = head();
    if (stage === '1') r.start.studeny = startInfo();
    const plan = PLANS[stage] ?? [keep];
    await new Promise((q) => setTimeout(q, 500));
    for (const [i, [a, b]] of plan.entries()) { say(`Měření ${i + 1} z ${plan.length}: ${METHOD_NAME[a]}, ${b[0]} chodců, ${b[1]} vozidel.`); r.behy.push(await measure(a, b, stage === PICK_PLAN)); }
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
  restore();
  show(r);
  Object.assign(view, { u: home[0], v: home[1], pxm: 10.3 });
  draw();
}
const launch = (stage: string) => { params.set('test', stage); location.search = params.toString(); };
$('test').onclick = () => launch('1');
$('compare').onclick = () => launch('srovnani');
$('comparePick').onclick = () => launch(PICK_PLAN);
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
  map.marks = selection.marks;
  const stage = params.get('test');
  if (stage === '1') map.fetchMode = 'reload';
  if (m.geometry && m.depth && m.traffic) {
    occluder = new Occluder(painter.gl, m, base, draw);
    occluder.fetchMode = map.fetchMode;
    routes = ((await (await fetch(`${base}${m.traffic}?v=${m.build}`)).json()) as { routes: RouteData[] }).routes;
  } else for (const q of ['method', 'load', 'comparePick', 'compare', 'compareAll']) $<HTMLButtonElement>(q).disabled = true; // starší sada bez hloubky
  clampView();
  if (occluder) configure(method, load); else { method = '0'; load = LOADS[0]!; }
  selection.open(m);
  resize();
  if (stage) await test(stage);
}
Object.assign(window, { mapa: {
  set(u: number, v: number, pxm: number) { Object.assign(view, { u, v, pxm }); paint(); },
  configure, objects, occluder: () => occluder, paint, measure, pick, selection, picker,
  get picked() { return codeOf(selection.target); },
  time(t: number) { clock = t; paint(); },
  mask(on: boolean) { objects.mask = on; paint(); },
  async settled() { await settled(); paint(); },
  get state() { return { ...map!.last, cache: map!.cache.size, limit: map!.cache.limit, peak: map!.cache.peak, requests: map!.requests, bytes: map!.bytes, view: { ...view }, start: { ...start }, idle: map!.idle }; },
  get manifest() { return m; }, tiles: () => map, painter,
} });
begin().catch((e: unknown) => { $('status').textContent = e instanceof Error ? e.message : String(e); });

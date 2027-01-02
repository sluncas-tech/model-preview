import './mapa.css';
import { GROUND_STEP } from './depth.ts';
import { LIGHT_BYTES, NORMAL_BYTES, Painter } from './draw.ts';
import { Picker } from './picker.ts';
import { Selection, codeOf, type Target } from './selection.ts';
import { Tap } from './tap.ts';
import { ACTOR_DAY } from './actorShader.ts';
import { clockText, sunAt, wrap } from './sun.ts';
import { Lamplight } from './lamplight.ts';
import { GROUPS } from './lamps.ts';
import { LocalLight } from './localLight.ts';
import { LocalPanel } from './localPanel.ts';
import { RADIUS as SMOOTH, RADIUS_MAX, type Code } from './local.ts';
import { Sunlight } from './sunlight.ts';
import { PX_PER_M, budgetTiles, project, type Camera, type Manifest } from './grid.ts';
import { Objects } from './objects.ts';
import { Occluder } from './occluder.ts';
import { MODES, drive, hourAt, stand, talk, type Job, type Mode } from './energy.ts';
import { ROUTE_SECONDS, environment, quantile, routeAt, runRoute, summarize, type FrameReport } from './route.ts';
import { TileMap } from './tiles.ts';
import { GpuTimer } from './timer.ts';
import { LOADS, populate, type RouteData } from './traffic.ts';

/**
 * 2D prohlížeč předpečené scény. Zná jen manifest a obrázky; z 3D části
 * nedováží nic. Rozsah přístupu hlídá test `tests/dist.test.mjs`.
 * Pohyblivé objekty jsou skutečné 3D modely; město je zakrývá podle hloubky,
 * kterou dodá buď předpečená hloubka dlaždic (A), nebo pomocná geometrie (B).
 */
/** Commit, ze kterého je stránka sestavená; doplní ho vite.config.js. */
declare const __CODE__: Code;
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
let ticked = 0, lampCalls = 0;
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
/** Denní cyklus; null, dokud není sada načtená, nebo když na něj nemá data. `cyklus` říká, zda je zapnutý. */
let sun: Sunlight | null = null, cycling = params.get('svetlo') !== 'puvodni';
/** Umělé osvětlení; null u starších sad. */
let lamps: Lamplight | null = null;
/** Světlo na objektech podle polohy (D2); null u sad bez jeho map. */
let local: LocalLight | null = null, panel: LocalPanel | null = null;
/** Délka dne v sekundách při běžícím čase. */
let day = [60, 240, 1440].find((v) => v === num('den', 60)) ?? 60;
const camOf = (c: Camera) => [c.u - m.origin[0], c.v - m.origin[1], (c.scale * 2) / c.w, (c.scale * 2) / c.h] as const;
/** Hloubka dlaždice platí pro střed pixelu své úrovně; země se na půl pixelu liší o pár centimetrů. */
const bias = () => (method === 'A' ? 0.02 + 0.75 * GROUND_STEP * 2 ** map!.last.level : 0.02);
function paint(): void {
  if (!map) return;
  const c = camera(), lit = cycling && sun;
  const cam = camOf(c);
  if (lit) lit.frame(performance.now());
  objects.local = lit ? local : null;
  // Až když jsou známé stíny i lampy tohoto snímku, ale dřív, než se začne kreslit obraz.
  map.before = lit && local?.on && !objects.mask && m.depth ? () => objects.prepare(c, cam, clock, (rows, width) => local!.frame(performance.now(), rows, width, lit, lamps)) : null;
  map.frame(c);
  objects.lighting = lit ? { dir: lit.dir, tone: lit.tone } : ACTOR_DAY;
  shown = c;
  if (method === 'B') occluder?.draw(c, cam);
  if (objects.count && m.depth) {
    objects.draw(c, cam, m.depth, bias(), clock);
  }
  // Záře až po objektech: hloubka ji před chodcem zakryje a za ním prosvítá kolem něj.
  if (lit && lamps && !objects.mask) lampCalls = lamps.draw(cam, bias(), clock, method !== '0'); else lampCalls = 0;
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
    if (cycling && sun) { if (sun.rate && ticked) sun.hour = wrap(sun.hour + (sun.rate * Math.min(250, now - ticked)) / 1000); ticked = now; daylight(); }
    paint(); status(); panel?.update(now, lamps, codeOf(selection.target));
    if (((objects.count && frozen === null) || (cycling && objects.count && (local?.busy || local?.asking)) || (cycling && (sun?.busy || lamps?.busy))) && !document.hidden) draw(); else ticked = 0;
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
const point = (e: { clientX: number; clientY: number }) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 }; };
const pan = (dx: number, dy: number) => { view.u -= (dx * PX_PER_M) / view.pxm; view.v -= (dy * PX_PER_M) / view.pxm; clampView(); draw(); };
canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); tap.press(e.pointerId, point(e), e.timeStamp, e.pointerType !== 'mouse', gliding || e.button !== 0); gliding = false; touch.set(e.pointerId, point(e)); speed = { x: 0, y: 0, t: e.timeStamp }; });
canvas.addEventListener('pointermove', (e) => {
  const p = touch.get(e.pointerId);
  if (!p || testing) return;
  const q = point(e);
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
  const known = touch.delete(e.pointerId), p = point(e);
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
canvas.addEventListener('wheel', (e) => { e.preventDefault(); if (testing) return; const p = point(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.deltaMode ? 0.03 : 0.0012))); }, { passive: false });
canvas.addEventListener('keydown', (e) => {
  const f = { ArrowLeft: () => pan(80, 0), ArrowRight: () => pan(-80, 0), ArrowUp: () => pan(0, 80), ArrowDown: () => pan(0, -80), '+': () => zoomAt(0, 0, 1.25), '-': () => zoomAt(0, 0, 0.8) }[e.key];
  if (f && !testing) { e.preventDefault(); f(); }
});
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) b.onclick = () => zoomAt(0, 0, Number(b.dataset.zoom) / view.pxm);
canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
canvas.addEventListener('webglcontextrestored', () => { map?.clear(); occluder?.clear(); painter.init(); if (cycling && sun) { lamps?.reset(); painter.prepareLit(); sun.init(); } local?.init(); occluder?.init(); objects.init(); picker.init(); draw(); });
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

// ── Denní cyklus ─────────────────────────────────────────────
/** Přepne mezi původním upečeným obrazem a denním cyklem. Data i paměť druhého režimu se uvolní. */
function illuminate(on: boolean): void {
  cycling = on && !!sun;
  if (sun) {
    if (cycling && !sun.on) { const t = painter.prepareLit(); if (!sun.compiled) sun.stats.prekladMs += t; sun.init(); }
    if (!cycling && sun.on) { sun.free(); local?.free(); }
  }
  map!.daylight = cycling ? sun : null;
  if (!cycling) lamps?.reset();
  map!.lamps = cycling ? lamps : null;
  $('lamps').hidden = !cycling || !lamps;
  $('d2').hidden = !cycling || !local;
  map!.cache.limit = tileLimit();
  $('sun').hidden = !cycling;
  $<HTMLSelectElement>('light').value = cycling ? 'cyklus' : 'puvodni';
  if (!cycling) document.body.style.background = '';
  put('svetlo', cycling ? '' : 'puvodni');
  daylight(); syncAddress(); draw();
}
const put = (k: string, v: string) => { if (v) params.set(k, v); else params.delete(k); };
/** Den, soumrak a noc za okrajem modelu; mění se po schodech, aby se stránka nepřekreslovala každý snímek. */
const SKIES: readonly (readonly [number, readonly (readonly [number, number, number])[]])[] = [
  [-12, [[44, 52, 78], [50, 54, 76], [42, 42, 60]]], [-3, [[112, 116, 156], [176, 142, 146], [142, 110, 112]]], [4, [[178, 180, 198], [238, 196, 150], [214, 168, 128]]], [16, [[223, 230, 228], [236, 226, 205], [226, 211, 182]]],
];
let painted = NaN;
function daylight(): void {
  if (!cycling || !sun) return;
  const s = sunAt(sun.hour), q = Math.round(s.altitude * 2) / 2;
  $('clock').textContent = clockText(sun.hour);
  showLamps();
  $('angles').textContent = s.altitude > 0 ? `azimut ${Math.round(s.azimuth)}°, výška ${Math.round(s.altitude)}°` : `slunce ${Math.round(-s.altitude)}° pod obzorem`;
  const range = $<HTMLInputElement>('hour');
  if (document.activeElement !== range || sun.rate) range.value = String(Math.round(sun.hour * 60));
  if (q === painted && document.body.style.background) return;
  painted = q;
  let k = 1;
  while (k < SKIES.length - 1 && q > SKIES[k]![0]) k++;
  const a = SKIES[k - 1]!, b = SKIES[k]!, f = Math.min(1, Math.max(0, (q - a[0]) / (b[0] - a[0])));
  const [x, y, z] = a[1].map((c, i) => `rgb(${c.map((v, j) => Math.round(v + (b[1][i]![j]! - v) * f)).join(' ')})`);
  document.body.style.background = `linear-gradient(${x}, ${y} 70%, ${z})`;
}
// Posuvníky skupin a neonu; dokud se na ně nesáhne, řídí je čas.
const sliders = [...GROUPS.map((g) => g.name), 'Neon'].map((name) => {
  const row = document.createElement('label'), range = document.createElement('input'), text = document.createElement('span');
  text.textContent = name; range.type = 'range'; range.min = '0'; range.max = '100';
  row.append(text, range); $('sliders').append(row);
  range.oninput = () => lampsBy(sliders.map((s) => Number(s.value) / 100));
  return range;
});
let shownLamps = '';
function showLamps(): void {
  if (!lamps || !sun) return;
  const v = lamps.wished(sun.hour).map((q) => String(Math.round(q * 100)));
  if (v.join() === shownLamps) return;
  shownLamps = v.join();
  sliders.forEach((s, i) => { if (document.activeElement !== s || !lamps!.manual) s.value = v[i]!; });
}
/** null = podle času, jinak ruční intenzity pěti skupin a neonu. */
function lampsBy(v: number[] | null): void {
  if (!lamps) return;
  lamps.manual = v && v.length >= 5 ? Array.from({ length: 6 }, (_, i) => Math.min(1, Math.max(0, v[i] ?? v[3] ?? 0))) : null;
  $<HTMLInputElement>('auto').checked = !lamps.manual;
  put('skupiny', lamps.manual ? lamps.manual.map((q) => Math.round(q * 100) / 100).join() : '');
  shownLamps = ''; showLamps(); syncAddress(); draw();
}
function lampsOn(on: boolean): void { if (!lamps) return; lamps.on = on; $<HTMLInputElement>('lampsOn').checked = on; put('svetla', on ? '' : '0'); shownLamps = ''; showLamps(); syncAddress(); draw(); }
$('auto').onchange = () => lampsBy($<HTMLInputElement>('auto').checked ? null : lamps!.wished(sun!.hour));
$('lampsOn').onchange = () => lampsOn($<HTMLInputElement>('lampsOn').checked);
/** D2 zap/vyp a poloměr vyhlazení v metrech. */
function localBy(on: boolean, radius = local?.radius ?? SMOOTH): void {
  if (!local) return;
  local.on = on; local.radius = Math.min(RADIUS_MAX, Math.max(0, radius));
  $<HTMLInputElement>('localOn').checked = on; $<HTMLInputElement>('radius').value = String(local.radius); $('radiusText').textContent = `${fmt(local.radius, 2)} m`;
  put('d2', on ? '' : '0'); put('vyhlazeni', local.radius === SMOOTH ? '' : String(local.radius)); syncAddress(); draw();
}
$('localOn').onchange = () => localBy($<HTMLInputElement>('localOn').checked);
$('radius').oninput = () => localBy(!!local?.on, Number($<HTMLInputElement>('radius').value));
/** Ruční změna času; běžící den se nezastavuje. */
function setHour(v: number): void { if (!sun) return; sun.hour = wrap(v); daylight(); put('hodina', String(Math.round(sun.hour * 1000) / 1000)); draw(); }
function play(on: boolean): void {
  if (!sun) return;
  sun.rate = on ? 24 / day : 0;
  $('play').textContent = on ? 'Zastavit' : 'Spustit';
  put('bezi', on ? '1' : ''); put('hodina', String(Math.round(sun.hour * 1000) / 1000)); syncAddress();
  daylight(); draw();
}
function shading(on: boolean, update: boolean): void {
  if (!sun) return;
  sun.shadows = on; sun.hold = !update;
  $<HTMLInputElement>('shadows').checked = on; $<HTMLInputElement>('update').checked = update;
  put('stiny', on ? '' : '0'); put('prepocet', update ? '' : '0'); syncAddress(); draw();
}
$('panels').onclick = () => { const off = ($('dock').hidden = !$('dock').hidden); $('panels').textContent = off ? 'Ukázat panely' : 'Skrýt panely'; $('panels').ariaExpanded = String(!off); };
$('light').onchange = () => illuminate($<HTMLSelectElement>('light').value === 'cyklus');
$('hour').oninput = () => setHour(Number($<HTMLInputElement>('hour').value) / 60);
$('hour').onchange = () => syncAddress();
$('play').onclick = () => play(!sun?.rate);
$('day').onchange = () => { day = Number($<HTMLSelectElement>('day').value); put('den', String(day)); if (sun?.rate) play(true); else syncAddress(); };
$('shadows').onchange = $('update').onchange = () => shading($<HTMLInputElement>('shadows').checked, $<HTMLInputElement>('update').checked);

// ── Měření ───────────────────────────────────────────────────
interface Coverage { snimkuBezDat: number; snimkuHrubsich: number; snimkuBezGeometrie: number; nejvicNepokryto: number }
interface Visible { chodcuPrumer: number; chodcuNejvic: number; vozidelPrumer: number; vozidelNejvic: number; kresleniPrumer: number; kresleniNejvic: number; trojuhelnikuPrumer: number; trojuhelnikuNejvic: number }
type Pass = FrameReport & Coverage & { pozadavku: number; MB: number; MBmapID: number; veVyrezu: Visible; gpu: { median: number; p95: number; vzorku: number } | null; prepocet?: Recount; svetla?: Lamps; objekty?: Local };
/** D2 během průjezdu: přenos map, paměť a cena průchodu, který spočítá světlo všech objektů ve výřezu. */
interface Local { pozadavku: number; kB: number; grafickaKB: number; snimkuBezMapy: number; pruchodSkript: Spread; pruchodGpu: Spread | null }
interface Spread { median: number; p95: number; max: number }
interface Frames extends Spread { snimku: number; nad20: number }
/** Přepočet stínů během průjezdu, oddělený od skládání snímku. Časy v ms; GPU jen tam, kde ho prohlížeč měří. */
interface Recount { stavu: number; dlazdic: number; snimkySMapou: Frames; snimkySDlazdicemi: Frames; snimkyBez: Frames; mapaSkript: Spread; mapaGpu: Spread | null; dlazdiceGpu: Spread | null; dokonceniStavu: Spread }
/** stoji = pevný čas 15.30, cyklus = den za minutu od 5.00, bezStinu = totéž bez vržených stínů. */
type Light = 'puvodni' | 'stoji' | 'cyklus' | 'bezStinu' | 'noc' | 'nocBez' | 'vecer' | 'vecerBez';
const LIGHT_NAME: Record<Light, string> = { puvodni: 'původní obraz', stoji: 'čas stojí', cyklus: 'den za minutu', bezStinu: 'den za minutu bez stínů', noc: 'plná noc, všechna umělá světla', nocBez: 'plná noc bez umělých světel', vecer: 'den za minutu od 15.00 s umělými světly', vecerBez: 'den za minutu od 15.00 bez umělých světel' };
const RUNNING: Partial<Record<Light, number>> = { cyklus: 5, bezStinu: 5, vecer: 15, vecerBez: 15 };
/** Umělé osvětlení během průjezdu. priRozsvecovani jsou snímky, kdy se aspoň jedna skupina rozjasňuje. */
interface Lamps { dlazdic: number; pozadavku: number; MB: number; grafickaNejvicMB: number; nahraniSkript: Spread; snimkySNahranim: Frames; priRozsvecovani: Frames }
const ROUTE_RATE = 24 / 60, ROUTE_HOUR = 5;
/** Běžel den, když se spustilo měření „Toto nastavení“? */
let running = false;
/** data = čekání na dlaždici nebo geometrii, zpracovani = vyhodnocení po načtení, obraz = od klepnutí po snímek se zvýrazněním. */
interface PickReport { vzorku: number; nedokonceno: number; domy: number; objekty: number; pozadi: number; zpracovani: Spread; obraz: Spread; studene: { vzorku: number; data: Spread; obraz: Spread } }
/** Objekty, po kterých na obrazovce opravdu něco zbylo; veVyrezu proti tomu počítá i ty schované za domy. */
interface Seen { mist: number; nejmenePx: number; chodcuPrumer: number; chodcuNejvic: number; vozidelPrumer: number; vozidelNejvic: number }
interface Run { metoda: Method; chodcu: number; vozidel: number; svetlo: string; /** Od verze 5: světlo na objektech podle polohy. */ d2?: boolean; vyhlazeniM?: number; oznaceni: { vybrano: string; domuVRodinach: number; zvyrazneni: boolean }; studena: Pass; zahrata: Pass; vyber?: PickReport; viditelne?: Seen; pamet: Record<string, number> }
type StartInfo = { prvniObraz: number; uplny: number; pozadavku: number; MB: number };
interface Report { verze: 5; id: string; /** Od verze 5: kód stránky a identita sady. */ kod: Code; sada: ReturnType<typeof setIdentity>; kdy: string; vyhlazovani: boolean; prostredi: Record<string, string>; start: Record<string, StartInfo>; osvetleni?: { prekladMs: number; geometrieMs: number; prvniStavMs: number; mapaStinu: number; umeleSvetlo?: { zadaniPrekladuMs: number; prvniDataMs: number } }; behy: Run[] }
/** Čím se sada pozná: otisk pečení města, zvlášť otisk map pro objekty, formáty a kód, který je upekl. Starší sady commit neznají. */
const setIdentity = () => ({ id: m.id, otisk: m.build, scena: m.fingerprint, verzeManifestu: m.version, kod: m.code ?? null, objekty: m.actors ? { otisk: m.actors.build, verze: m.actors.version, kod: m.actors.code } : null });
const STORE = 'mapa-test';
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const ready = () => map!.complete && (!cycling || !sun || sun.settled) && !map!.last.missing && (!cycling || !objects.count || !local || local.settled) && (method !== 'B' || (occluder?.complete ?? true));
async function settled(): Promise<void> {
  do { paint(); await new Promise(requestAnimationFrame); } while (!ready());
}
const traffic = () => ({ n: map!.requests + (occluder?.requests ?? 0) + (sun?.requests ?? 0) + (lamps?.requests ?? 0) + (local?.requests ?? 0), b: map!.bytes + (occluder?.bytes ?? 0) + (sun?.bytes ?? 0) + (lamps?.bytes ?? 0) + (local?.bytes ?? 0) });
async function pass(light: Light | null = null): Promise<Pass> {
  const before = traffic(), idBefore = map!.idBytes, c: Coverage = { snimkuBezDat: 0, snimkuHrubsich: 0, snimkuBezGeometrie: 0, nejvicNepokryto: 0 };
  const people: number[] = [], cars: number[] = [], calls: number[] = [], tris: number[] = [];
  timer.samples = [];
  timer.enabled = true;
  const raw = { intervals: [] as number[], work: [] as number[] }, did: number[] = [], lampDid: number[] = [], rising: boolean[] = [], lit = cycling && sun ? sun : null, rate = lit && ((light && RUNNING[light] !== undefined) || (!light && running)) ? ROUTE_RATE : 0, from = (light && RUNNING[light]) ?? ROUTE_HOUR, lampsNow = lit ? lamps : null, lampBefore = { n: lamps?.requests ?? 0, b: lamps?.bytes ?? 0 };
  const here = lit && local?.on ? local : null, hereBefore = { n: local?.requests ?? 0, b: local?.bytes ?? 0 };
  here?.clearStats();
  if (lampsNow) { lampsNow.clearStats(); lampsNow.peak = lampsNow.memory; }
  if (lit) { lit.clearStats(); lit.rate = rate; if (rate) lit.hour = from; }
  map!.composing = () => timer.begin();
  const r = await runRoute((p, t) => {
    Object.assign(view, p); clock = t;
    if (lit && rate) lit.hour = wrap(from + rate * t);
    const level = lampsNow ? [...lampsNow.level] : [];
    paint(); timer.end();
    lampDid.push(lampsNow?.did ?? 0); rising.push(!!lampsNow && lampsNow.level.some((v, i) => v > level[i]!));
    did.push(lit ? (lit.did.map ? 2 : lit.did.tiles ? 1 : 0) : 0);
    const l = map!.last, o = objects.last, g = method === 'B' ? occluder?.last : undefined;
    if (l.missing) c.snimkuBezDat++;
    if (l.coarse) c.snimkuHrubsich++;
    if (g?.missing) c.snimkuBezGeometrie++;
    c.nejvicNepokryto = Math.max(c.nejvicNepokryto, round(l.missing / Math.max(1, l.need)));
    const on = objects.count > 0;
    people.push(on ? o.people : 0); cars.push(on ? o.cars : 0);
    calls.push(painter.calls + lampCalls + (on ? o.calls : 0) + (g?.calls ?? 0));
    tris.push(painter.calls * 2 + (on ? o.triangles : 0) + (g?.triangles ?? 0));
  }, raw);
  map!.composing = null; timer.enabled = false;
  if (lit) lit.rate = 0;
  const avg = (v: number[]) => round(v.reduce((a, b) => a + b, 0) / Math.max(1, v.length), 1), top = (v: number[]) => Math.max(0, ...v), after = traffic();
  const gpu = timer.samples.length > 20 ? { median: round(quantile(timer.samples, 0.5)), p95: round(quantile(timer.samples, 0.95)), vzorku: timer.samples.length } : null;
  const only = (f: (i: number) => boolean): Frames => { const v = raw.intervals.filter((_, i) => f(i)); return { snimku: v.length, nad20: v.filter((x) => x > 20).length, ...spread(v) }; }, frames = (k: number) => only((i) => did[i] === k), kind = (k: string) => (timer.by[k]?.length ? spread(timer.by[k]!, 2) : null);
  const prepocet: Recount | undefined = lit ? { stavu: lit.stats.stavu, dlazdic: lit.stats.dlazdic, snimkySMapou: frames(2), snimkySDlazdicemi: frames(1), snimkyBez: frames(0), mapaSkript: spread(lit.stats.mapCpuMs, 2), mapaGpu: kind('mapa'), dlazdiceGpu: kind('dlazdice'), dokonceniStavu: spread(lit.stats.stavMs) } : undefined;
  const svetla: Lamps | undefined = lampsNow?.on ? { dlazdic: lampsNow.stats.dlazdic, pozadavku: lampsNow.requests - lampBefore.n, MB: round(mb(lampsNow.bytes - lampBefore.b), 3), grafickaNejvicMB: round(mb(lampsNow.peak), 1), nahraniSkript: spread(lampsNow.stats.nahraniMs, 2), snimkySNahranim: only((i) => lampDid[i]! > 0), priRozsvecovani: only((i) => rising[i]!) } : undefined;
  const objekty: Local | undefined = here ? { pozadavku: here.requests - hereBefore.n, kB: round((here.bytes - hereBefore.b) / 1024, 1), grafickaKB: round(here.memory / 1024, 1), snimkuBezMapy: here.waited, pruchodSkript: spread(here.spent, 2), pruchodGpu: kind('objekty') } : undefined;
  return { ...r, ...c, ...(objekty ? { objekty } : {}), ...(prepocet ? { prepocet } : {}), ...(svetla ? { svetla } : {}), pozadavku: after.n - before.n, MB: round(mb(after.b - before.b)), MBmapID: round(mb(map!.idBytes - idBefore), 3), gpu,
    veVyrezu: { chodcuPrumer: avg(people), chodcuNejvic: top(people), vozidelPrumer: avg(cars), vozidelNejvic: top(cars), kresleniPrumer: avg(calls), kresleniNejvic: top(calls), trojuhelnikuPrumer: Math.round(avg(tris)), trojuhelnikuNejvic: top(tris) } };
}
const spread = (v: number[], d = 1): Spread => ({ median: round(quantile(v, 0.5), d), p95: round(quantile(v, 0.95), d), max: round(Math.max(0, ...v), d) });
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
async function measure(next: Method, count: Load, picks = false, light: Light | null = null, d2: boolean | null = null): Promise<Run> {
  if (local && d2 !== null) local.on = d2;
  if (light) { illuminate(light !== 'puvodni'); if (sun) { sun.shadows = light !== 'bezStinu'; sun.hold = false; sun.hour = light === 'noc' || light === 'nocBez' ? 22 : RUNNING[light] ?? 15.5; sun.rate = 0; } if (lamps) { lamps.on = light === 'noc' || light === 'vecer'; lamps.manual = null; } }
  configure(next, count);
  const mode = (q: RequestCache) => { map!.fetchMode = q; if (occluder) occluder.fetchMode = q; if (sun) sun.fetchMode = q; if (lamps) lamps.fetchMode = q; if (local) local.fetchMode = q; };
  mode('reload');
  // I mapa pro objekty se ve studeném průjezdu stahuje znovu.
  if (local?.on) { local.on = false; local.on = true; }
  map!.clear(); occluder?.clear();
  map!.cache.peak = 0; map!.cache.evicted = 0; map!.peakBitmaps = 0; painter.markPeak = 0; if (occluder) occluder.peak = 0;
  const studena = await pass(light);
  mode('default');
  const zahrata = await pass(light);
  const marked = { vybrano: codeOf(selection.target), domuVRodinach: selection.marks.family.size, zvyrazneni: selection.marks.enabled }, masks = mb(painter.markPeak), index = mb(map!.idMemory);
  const localMemory = mb(cycling && local?.on ? local.memory : 0), sunMemory = cycling && sun ? sun.memory : { mapy: 0, geometrie: 0 }, perTile = cycling ? NORMAL_BYTES + LIGHT_BYTES : 0;
  const textures = mb(map!.cache.peak * map!.tileBytes), geometry = mb(occluder && method === 'B' ? occluder.peak : 0), models = mb(objects.count ? objects.memory : 0);
  const stats = { peak: map!.cache.peak, evicted: map!.cache.evicted, bitmaps: map!.peakBitmaps }, lampMemory = Math.max(studena.svetla?.grafickaNejvicMB ?? 0, zahrata.svetla?.grafickaNejvicMB ?? 0), seen = (light === 'cyklus' || light === 'noc') && objects.count ? { viditelne: await measureSeen() } : {}, extra = picks && selection.ready && objects.count ? { vyber: await measurePicks(), viditelne: await measureSeen() } : {};
  return { metoda: method, chodcu: count[0], vozidel: count[1], svetlo: light ? LIGHT_NAME[light] : cycling ? `${running ? LIGHT_NAME.cyklus : LIGHT_NAME.stoji}${sun!.shadows ? '' : ' bez stínů'}` : LIGHT_NAME.puvodni, d2: cycling && !!local?.on, ...(local?.on ? { vyhlazeniM: local.radius } : {}), oznaceni: marked, studena, zahrata, ...seen, ...extra, pamet: { dlazdicNejvic: stats.peak, strop: map!.cache.limit, vyrazeno: stats.evicted, rozbalenychObrazuNejvic: stats.bitmaps, texturyMB: round(textures, 1), pomocnaGeometrieMB: round(geometry, 2), objektyMB: round(models, 2), texturyZvyrazneniMB: round(masks, 1), mapyIdMB: round(index, 1), zTohoNormalyASvetloMB: round(mb(stats.peak * perTile), 1), mapyStinuMB: round(mb(sunMemory.mapy), 1), vrhaceStinuMB: round(mb(sunMemory.geometrie), 2), umeleSvetloMB: lampMemory, svetloObjektuMB: round(localMemory, 2), grafickaMB: round(textures + geometry + models + masks + lampMemory + localMemory + mb(sunMemory.mapy + sunMemory.geometrie), 1), celkemMB: round(textures + geometry + models + masks + index + lampMemory + localMemory + mb(sunMemory.mapy + sunMemory.geometrie), 1) } };
}
const startInfo = (): StartInfo => ({ prvniObraz: Math.round(start.first), uplny: Math.round(start.full), pozadavku: traffic().n, MB: round(mb(traffic().b)) });
/** Trasa s vybraným domem a několika rodinami; po ní se změří rychlost výběru a skutečně viditelné objekty. */
const PICK_PLAN = 'vyber';
const SUN_PLAN = 'slunce', LAMP_PLAN = 'svetla', LOCAL_PLAN = 'objekty';
type Step = readonly [Method, Load, Light?, boolean?];
const PLANS: Record<string, readonly Step[]> = {
  // Dvojice bez D2 a s ním; pořadí uvnitř dvojic se střídá, aby zahřívání nenadržovalo.
  [LOCAL_PLAN]: [...(['stoji', 'noc', 'vecer'] as const).flatMap((q) => [['A', LOADS[2]!, q, false], ['A', LOADS[2]!, q, true], ['B', LOADS[2]!, q, true], ['B', LOADS[2]!, q, false]] as const), ['A', LOADS[3]!, 'vecer', true], ['B', LOADS[3]!, 'vecer', true], ['B', LOADS[3]!, 'vecer', false]],
  [LAMP_PLAN]: [['A', LOADS[2]!, 'nocBez'], ['B', LOADS[2]!, 'nocBez'], ['A', LOADS[2]!, 'noc'], ['B', LOADS[2]!, 'noc'], ['A', LOADS[2]!, 'vecerBez'], ['A', LOADS[2]!, 'vecer'], ['B', LOADS[2]!, 'vecer'], ['A', LOADS[3]!, 'noc'], ['B', LOADS[3]!, 'noc'], ['B', LOADS[3]!, 'vecer']],
  [SUN_PLAN]: [['A', LOADS[2]!, 'puvodni'], ...(['stoji', 'cyklus', 'bezStinu'] as const).flatMap((q) => [['A', LOADS[2]!, q], ['B', LOADS[2]!, q]] as const), ['A', LOADS[3]!, 'cyklus'], ['B', LOADS[3]!, 'cyklus']],
  srovnani: [['0', LOADS[0]!], ['A', LOADS[2]!], ['B', LOADS[2]!]],
  [PICK_PLAN]: [['A', LOADS[2]!], ['B', LOADS[2]!], ['A', LOADS[3]!], ['B', LOADS[3]!]],
  uplne: [['0', LOADS[0]!], ['A', LOADS[0]!], ['B', LOADS[0]!], ['A', LOADS[1]!], ['B', LOADS[1]!], ['A', LOADS[2]!], ['B', LOADS[2]!], ['A', LOADS[3]!], ['B', LOADS[3]!]],
};
function describe(r: Report): string {
  const s = (n: string, t: StartInfo) => `${n}: první obraz ${t.prvniObraz} ms, úplný ${t.uplny} ms (${t.pozadavku} požadavků, načteno ${fmt(t.MB, 2)} MB včetně cache prohlížeče)`;
  const line = (n: string, t: Pass) => `  ${n}: ${fmt(t.fps)} FPS, medián ${fmt(t.median)}, p95 ${fmt(t.p95)}, nejdelší ${fmt(t.max)} ms; nad 20 ms ${t.over20} z ${t.frames}\n    skript medián ${fmt(t.workMedian, 2)}, p95 ${fmt(t.workP95, 2)} ms; GPU ${t.gpu ? `medián ${fmt(t.gpu.median, 2)}, p95 ${fmt(t.gpu.p95, 2)} ms` : 'prohlížeč neměří'}\n    bez obrazu ${t.snimkuBezDat}, hrubší podklad ${t.snimkuHrubsich}, bez pomocné geometrie ${t.snimkuBezGeometrie} snímků; ${t.pozadavku} požadavků, ${fmt(t.MB, 2)} MB${t.prepocet ? `\n${recount(t.prepocet)}` : ''}${t.svetla ? `\n${lampLine(t.svetla)}` : ''}${t.objekty ? `\n${localLine(t.objekty)}` : ''}`;
  const localLine = (t: Local) => `    světlo na objektech: ${t.pozadavku} požadavků, ${fmt(t.kB)} kB, grafická paměť ${fmt(t.grafickaKB, 0)} kB, bez mapy ${t.snimkuBezMapy} snímků; průchod skript medián ${fmt(t.pruchodSkript.median, 2)}, p95 ${fmt(t.pruchodSkript.p95, 2)} ms, GPU ${t.pruchodGpu ? `medián ${fmt(t.pruchodGpu.median, 2)}, p95 ${fmt(t.pruchodGpu.p95, 2)} ms` : 'prohlížeč neměří'}`;
  const code = (c: Code | null) => (c?.sha ? `${c.sha.slice(0, 10)}${c.dirty ? ' s neuloženými změnami' : ''}` : 'neuvedený');
  const lampLine = (t: Lamps) => { const q = (v: Frames) => `${v.snimku} snímků, p95 ${fmt(v.p95)}, nejdelší ${fmt(v.max)} ms, nad 20 ms ${v.nad20}`; return `    umělá světla: ${t.dlazdic} dlaždic nahráno, ${t.pozadavku} požadavků, ${fmt(t.MB, 2)} MB, grafická paměť nejvýš ${fmt(t.grafickaNejvicMB)} MB, nahrání skript max ${fmt(t.nahraniSkript.max, 2)} ms\n      s nahráním: ${q(t.snimkySNahranim)}\n      při rozsvěcování: ${q(t.priRozsvecovani)}`; };
  const recount = (t: Recount) => { const q = (v: Frames) => `${v.snimku} snímků, p95 ${fmt(v.p95)}, nejdelší ${fmt(v.max)} ms, nad 20 ms ${v.nad20}`, g = (v: Spread | null) => (v ? `medián ${fmt(v.median, 2)}, p95 ${fmt(v.p95, 2)} ms` : 'prohlížeč neměří');
    return `    přepočet stínů: ${t.stavu} stavů, ${t.dlazdic} dlaždic, stav hotový za ${fmt(t.dokonceniStavu.median, 0)} ms (nejdéle ${fmt(t.dokonceniStavu.max, 0)})\n      s mapou stínů: ${q(t.snimkySMapou)}\n      s dlaždicemi: ${q(t.snimkySDlazdicemi)}\n      bez přepočtu: ${q(t.snimkyBez)}\n      mapa stínů: skript medián ${fmt(t.mapaSkript.median, 2)}, max ${fmt(t.mapaSkript.max, 2)} ms, GPU ${g(t.mapaGpu)}; dlaždice v jednom snímku: GPU ${g(t.dlazdiceGpu)}`; };
  return [`2D, sada ${r.id}, vyhlazování ${r.vyhlazovani ? 'zapnuté' : 'vypnuté'}`, `Kód stránky ${code(r.kod)}; sada ${r.sada.otisk}, manifest ${r.sada.verzeManifestu}, kód bakeru ${code(r.sada.kod)}${r.sada.objekty ? `; mapy pro objekty ${r.sada.objekty.otisk}, formát ${r.sada.objekty.verze}, kód ${code(r.sada.objekty.kod)}` : ''}`, ...Object.entries(r.start).map(([k, v]) => s(k === 'studeny' ? 'Studený start' : 'Opakovaný start', v)),
    ...(r.osvetleni ? [`Denní cyklus: překlad programů ${fmt(r.osvetleni.prekladMs)} ms, načtení vrhačů ${fmt(r.osvetleni.geometrieMs)} ms, první stav ${fmt(r.osvetleni.prvniStavMs)} ms po zapnutí, mapa stínů ${r.osvetleni.mapaStinu} × ${r.osvetleni.mapaStinu}${r.osvetleni.umeleSvetlo ? `; umělá světla: zadání překladu ${fmt(r.osvetleni.umeleSvetlo.zadaniPrekladuMs)} ms, první data za ${fmt(r.osvetleni.umeleSvetlo.prvniDataMs)} ms` : ''}`] : []),
    ...r.behy.flatMap((b) => [`\n${METHOD_NAME[b.metoda]}, ${b.chodcu} chodců, ${b.vozidel} vozidel, ${b.svetlo}, D2 ${b.d2 ? `zapnuté, vyhlazení ${fmt(b.vyhlazeniM ?? 0, 2)} m` : 'vypnuté'}${b.oznaceni.vybrano || b.oznaceni.domuVRodinach ? `, vybráno ${b.oznaceni.vybrano || 'nic'}, v rodinách ${b.oznaceni.domuVRodinach} domů${b.oznaceni.zvyrazneni ? '' : ', zvýraznění vypnuté'}` : ''}`, line('studená', b.studena), line('zahřátá', b.zahrata),
      `  ve výřezu průměr ${fmt(b.zahrata.veVyrezu.chodcuPrumer)} + ${fmt(b.zahrata.veVyrezu.vozidelPrumer)}, nejvíc ${b.zahrata.veVyrezu.chodcuNejvic} + ${b.zahrata.veVyrezu.vozidelNejvic}; ${fmt(b.zahrata.veVyrezu.kresleniPrumer, 0)} vykreslení, ${b.zahrata.veVyrezu.trojuhelnikuPrumer.toLocaleString('cs')} trojúhelníků`,
      ...(b.viditelne ? [`  opravdu vidět průměr ${fmt(b.viditelne.chodcuPrumer)} + ${fmt(b.viditelne.vozidelPrumer)}, nejvíc ${b.viditelne.chodcuNejvic} + ${b.viditelne.vozidelNejvic} (${b.viditelne.mist} míst trasy)`] : []),
      ...(b.vyber ? [`  výběr (${b.vyber.vzorku}×: ${b.vyber.domy} domů, ${b.vyber.objekty} objektů, ${b.vyber.pozadi} pozadí; nedokončeno ${b.vyber.nedokonceno}): zpracování medián ${fmt(b.vyber.zpracovani.median)}, p95 ${fmt(b.vyber.zpracovani.p95)}, max ${fmt(b.vyber.zpracovani.max)} ms; do obrazu medián ${fmt(b.vyber.obraz.median)}, p95 ${fmt(b.vyber.obraz.p95)} ms`,
        `  výběr bez dat v paměti (${b.vyber.studene.vzorku}×): čekání na data medián ${fmt(b.vyber.studene.data.median)}, max ${fmt(b.vyber.studene.data.max)} ms`] : []),
      `  paměť (odhad): dlaždice ${fmt(b.pamet.texturyMB!)} + geometrie ${fmt(b.pamet.pomocnaGeometrieMB!)} + objekty ${fmt(b.pamet.objektyMB!, 2)} + zvýraznění ${fmt(b.pamet.texturyZvyrazneniMB!)} + mapy ID ${fmt(b.pamet.mapyIdMB!)} + mapy stínů ${fmt(b.pamet.mapyStinuMB!)} + vrhače ${fmt(b.pamet.vrhaceStinuMB!)} + umělá světla ${fmt(b.pamet.umeleSvetloMB!)} + světlo objektů ${fmt(b.pamet.svetloObjektuMB!, 2)} = ${fmt(b.pamet.celkemMB!)} MB, z toho grafická ${fmt(b.pamet.grafickaMB!)} MB`]), '', ...Object.entries(r.prostredi).map(([k, v]) => `${k}: ${v}`)].join('\n');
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
  const keep = [method, load] as const, restore = selection.save(), light = { on: cycling, shadows: sun?.shadows ?? true, hold: sun?.hold ?? false, hour: sun?.hour ?? 0, rate: sun?.rate ?? 0, lamps: lamps?.on ?? false, manual: lamps?.manual ?? null, local: local?.on ?? false };
  // Dosavadní srovnání běží bez označení, aby šlo porovnat s iterací 05B.
  if (PLANS[stage]) { selection.preset(stage === PICK_PLAN || stage === SUN_PLAN || stage === LAMP_PLAN || stage === LOCAL_PLAN); if (stage !== SUN_PLAN && stage !== LAMP_PLAN && stage !== LOCAL_PLAN) illuminate(false); if (lamps) lamps.on = false; if (local) local.on = false; }
  running = light.on && light.rate > 0;
  if (sun) sun.rate = 0;
  say('Měří se…');
  await settled();
  const head = (): Report => ({ verze: 5, id: m.id, kod: __CODE__, sada: setIdentity(), kdy: new Date().toISOString(), vyhlazovani: painter.gl.getContextAttributes()?.antialias ?? false, prostredi: environment(painter.gl), start: {}, behy: [] });
  let r: Report;
  if (stage === '2') {
    r = JSON.parse(sessionStorage.getItem(STORE) ?? 'null') as Report ?? head();
    r.start.opakovany = startInfo();
  } else {
    r = head();
    if (stage === '1') r.start.studeny = startInfo();
    const plan = PLANS[stage] ?? [keep];
    await new Promise((q) => setTimeout(q, 500));
    for (const [i, [a, b, q, d]] of (plan as readonly Step[]).entries()) { say(`Měření ${i + 1} z ${plan.length}: ${METHOD_NAME[a]}, ${b[0]} chodců, ${b[1]} vozidel${q ? `, ${LIGHT_NAME[q]}` : ''}${d === undefined ? '' : `, D2 ${d ? 'zapnuté' : 'vypnuté'}`}.`); r.behy.push(await measure(a, b, stage === PICK_PLAN || (stage === LOCAL_PLAN && q === 'noc' && b === LOADS[2] && a === 'B' && !!d), q ?? null, d ?? null)); }
    if (sun && r.behy.some((b) => b.pamet.mapyStinuMB)) r.osvetleni = { prekladMs: round(sun.stats.prekladMs, 1), geometrieMs: round(sun.stats.geometrieMs, 1), prvniStavMs: round(sun.stats.prvniStavMs, 1), mapaStinu: sun.resolution, ...(lamps && painter.nightMs ? { umeleSvetlo: { zadaniPrekladuMs: round(painter.nightMs + lamps.stats.prekladMs, 1), prvniDataMs: round(lamps.stats.prvniDataMs, 1) } } : {}) };
    if (stage === '1') {
      sessionStorage.setItem(STORE, JSON.stringify(r));
      params.set('test', '2');
      location.search = params.toString();
      return;
    }
  }
  if (sun) { illuminate(light.on); sun.shadows = light.shadows; sun.hold = light.hold; sun.hour = light.hour; sun.rate = light.rate; }
  if (lamps) { lamps.on = light.lamps; lamps.manual = light.manual; }
  if (local) local.on = light.local;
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
$('compareLocal').onclick = () => launch(LOCAL_PLAN);
$('compareLamps').onclick = () => launch(LAMP_PLAN);
$('compareSun').onclick = () => launch(SUN_PLAN);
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

// ── Měření energie ───────────────────────────────────────────
/** Jeden běh: zahřátí cache, ustálení, měřený úsek a zpráva. Časy značek jsou v hodinách telefonu. */
async function energyRun(job: Extract<Job, { akce: 'mer' }>, mode: Mode): Promise<void> {
  const missing = { snimkuBezDat: 0, snimkuHrubsich: 0 };
  const frame = (t: number, hour: number) => {
    Object.assign(view, routeAt(t % ROUTE_SECONDS)); clock = t; sun!.hour = hour;
    paint();
    if (map!.last.missing) missing.snimkuBezDat++;
    if (map!.last.coarse) missing.snimkuHrubsich++;
  };
  document.body.classList.remove('pauza');
  document.body.classList.add('bare');
  selection.preset(true);
  illuminate(true);
  sun!.shadows = true; sun!.hold = false; sun!.rate = 0; sun!.hour = mode.hour;
  if (lamps) { lamps.on = mode.lamps; lamps.manual = null; }
  // Bez údaje v úkolu platí stav, ve kterém se měřila řada E0.
  if (local) { local.on = !!job.d2; local.radius = SMOOTH; } else if (job.d2) throw new Error('Sada nemá mapy světla pro objekty.');
  configure(job.metoda, job.zatez);
  // Průjezd se opakuje, dokud se něco stahuje ze sítě; obvykle jen při prvním běhu.
  let network = 0;
  const net = new PerformanceObserver((l) => { for (const e of l.getEntries()) if ((e as PerformanceResourceTiming).transferSize > 0) network++; });
  net.observe({ type: 'resource' });
  for (const hour of mode.warm) for (let k = 0, n = -1; k < 3 && n !== network; k++) { n = network; await drive(ROUTE_SECONDS, mode.fps, (t) => frame(t, hour)); }
  Object.assign(view, mode.still ? { u: home[0], v: home[1], pxm: 10.3 } : routeAt(0)); clock = 0; sun!.hour = mode.hour;
  daylight();
  await settled();
  // Umělá světla dobíhají samostatně; bez nich by začátek měřil nahrávání.
  for (const until = performance.now() + 10_000; lamps?.busy && performance.now() < until;) await settled();
  await new Promise((q) => setTimeout(q, 3000));
  sun!.rate = mode.rate;
  Object.assign(missing, { snimkuBezDat: 0, snimkuHrubsich: 0 });
  let hidden = document.hidden;
  const watch = () => { hidden ||= document.hidden; }, before = traffic(), awake = !!lock && !lock.released;
  // Dlaždice vyřazené z paměti se berou z cache prohlížeče; přes síť nemá jít nic.
  network = 0;
  document.addEventListener('visibilitychange', watch);
  const r = mode.still ? await stand(job.delka) : await drive(job.delka, mode.fps, (t) => frame(t, hourAt(mode, t)));
  document.removeEventListener('visibilitychange', watch);
  net.disconnect();
  sun!.rate = 0;
  const after = traffic();
  document.body.classList.add('pauza');
  await talk('zprava', { beh: job.beh, rezim: mode.id, start: r.start, stop: r.stop, sada: m.id, verze: 2, kod: __CODE__, identitaSady: setIdentity(), d2: !!local?.on, ...(local?.on ? { vyhlazeniM: local.radius } : {}), metoda: method, chodcu: load[0], vozidel: load[1], vybrano: codeOf(selection.target), domuVRodinach: selection.marks.family.size, denOd: mode.hour, hodinDneZaSekundu: mode.rate, stropFps: mode.fps, snimku: r.work.length, snimky: r.intervals.length ? summarize(r.intervals, r.work) : null, ...missing, pozadavku: after.n - before.n, MB: round(mb(after.b - before.b), 3), pozadavkuPoSiti: network, preruseno: hidden, displejDrzen: awake, platno: `${w} × ${h}`, prostredi: environment(painter.gl) });
}
let lock: WakeLockSentinel | null = null;
/** Stránku řídí nástroj na počítači (npm run energie): vydává úkoly a sbírá zprávy. */
async function energy(): Promise<void> {
  testing = true;
  const say = (v: string) => { document.body.classList.remove('bare'); document.body.classList.add('pauza'); $('status').textContent = v; };
  if (!sun || !lamps || !occluder) throw new Error('Měření energie potřebuje sadu s denním cyklem a umělým osvětlením.');
  const hold = async () => { try { if (!document.hidden) lock = await navigator.wakeLock.request('screen'); } catch { lock = null; } };
  await hold();
  document.addEventListener('visibilitychange', () => void hold());
  for (;;) {
    const job = (await talk('ukol')) as Job;
    if (job.akce === 'mer') {
      const mode = MODES.find((q) => q.id === job.rezim);
      try { if (!mode) throw new Error(`Neznámý režim ${job.rezim}`); await energyRun(job, mode); } catch (e) { await talk('zprava', { beh: job.beh, rezim: job.rezim, chyba: e instanceof Error ? e.message : String(e) }); }
      continue;
    }
    say(job.text);
    if (job.akce === 'konec') { await lock?.release(); return; }
    await new Promise((q) => setTimeout(q, 3000));
  }
}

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
  if (m.sunlight && m.depth) {
    sun = new Sunlight(painter.gl, m, base, [1024, 2048, 4096].find((v) => v === num('mapa', 2048)) ?? 2048, timer, draw);
    sun.fetchMode = map.fetchMode;
    sun.hour = wrap(num('hodina', 15.5));
    $<HTMLSelectElement>('day').value = String(day);
    shading(params.get('stiny') !== '0', params.get('prepocet') !== '0');
    if (m.lamps) {
      lamps = new Lamplight(painter.gl, m, base, draw);
      lamps.fetchMode = map.fetchMode;
      painter.freeLamps = (t) => lamps!.free(t);
      const v = params.get('skupiny')?.split(',').map(Number);
      lampsBy(v?.every(Number.isFinite) ? v : null);
      lampsOn(params.get('svetla') !== '0');
      if (m.actors && routes.length) {
        local = new LocalLight(painter.gl, m, base, timer, draw);
        local.fetchMode = map.fetchMode;
        panel = new LocalPanel(local, objects, draw);
        localBy(params.get('d2') !== '0', num('vyhlazeni', SMOOTH));
      }
    } else $<HTMLButtonElement>('compareLamps').disabled = true;
  } else { cycling = false; $<HTMLButtonElement>('compareLamps').disabled = true; $<HTMLSelectElement>('light').disabled = true; $<HTMLButtonElement>('compareSun').disabled = true; }
  $<HTMLButtonElement>('compareLocal').disabled = !local;
  illuminate(cycling);
  if (sun && params.get('bezi') === '1') play(true);
  clampView();
  if (occluder) configure(method, load); else { method = '0'; load = LOADS[0]!; }
  selection.open(m);
  resize();
  if (params.has('energie')) await energy();
  else if (stage) await test(stage);
}
Object.assign(window, { mapa: {
  set(u: number, v: number, pxm: number) { Object.assign(view, { u, v, pxm }); paint(); },
  configure, objects, occluder: () => occluder, sun: () => sun, lamps: () => lamps, local: () => local, localBy, code: __CODE__, identity: setIdentity, lampsBy, lampsOn, illuminate, setHour, play, shading, paint, measure, pick, selection, picker,
  get picked() { return codeOf(selection.target); },
  time(t: number) { clock = t; paint(); },
  mask(on: boolean) { objects.mask = on; paint(); },
  async settled() { await settled(); paint(); },
  get state() { return { ...map!.last, cache: map!.cache.size, limit: map!.cache.limit, peak: map!.cache.peak, requests: map!.requests, bytes: map!.bytes, view: { ...view }, start: { ...start }, idle: map!.idle, hour: sun?.hour }; },
  get manifest() { return m; }, tiles: () => map, painter,
} });
begin().catch((e: unknown) => { $('status').textContent = e instanceof Error ? e.message : String(e); });

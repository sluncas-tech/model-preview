import './mapa.css';
import { Painter, TEXTURE_BYTES } from './draw.ts';
import { PX_PER_M, budgetTiles, project, type Camera, type Manifest } from './grid.ts';
import { environment, runRoute, type FrameReport } from './route.ts';
import { TileMap } from './tiles.ts';

/**
 * 2D prohlížeč předpečené scény. Zná jen manifest a obrázky; z 3D části
 * nedováží nic. Rozsah přístupu hlídá test `tests/dist.test.mjs`.
 */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const canvas = $<HTMLCanvasElement>('map');
const num = (k: string, d: number) => { const v = Number(params.get(k)); return params.has(k) && Number.isFinite(v) ? v : d; };
const fmt = (v: number, d = 1) => v.toFixed(d).replace('.', ',');
const mb = (b: number) => b / 2 ** 20;
if (params.get('holy') === '1') document.body.classList.add('bare');

const painter = new Painter(canvas);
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
  const l = map.last;
  if (!start.first && l.need && l.missing === 0) start.first = performance.now();
  if (!start.full && l.need && map.complete) start.full = performance.now();
}
function draw(): void {
  if (queued || testing) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; if (!testing) { paint(); status(); } });
}
function status(): void {
  if (!map) return;
  const l = map.last;
  $('status').textContent = `${fmt(view.pxm)} px/m · úroveň ${m.levels[l.level]!.px} · ${map.cache.size} dlaždic, ${fmt(mb(map.textureBytes), 0)} MB${map.errors ? ` · nedostupné: ${map.errors}, zkouší se znovu` : l.missing ? ' · načítá se' : ''}`;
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
const tileLimit = () => (params.has('cache') ? Math.max(4, Math.floor((num('cache', 64) * 2 ** 20) / TEXTURE_BYTES)) : budgetTiles(w, h));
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
canvas.addEventListener('webglcontextrestored', () => { map?.clear(); painter.init(); draw(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) draw(); });

// ── Měření ───────────────────────────────────────────────────
interface Coverage { snimkuBezDat: number; snimkuHrubsich: number; nejvicNepokryto: number }
interface Report { id: string; prostredi: Record<string, string>; start: Record<string, { prvniObraz: number; uplny: number; pozadavku: number; MB: number }>; trasa: Record<string, FrameReport & Coverage & { pozadavku: number; MB: number }>; pamet: Record<string, number> }
const STORE = 'mapa-test';
async function settled(): Promise<void> {
  while (!map!.complete || map!.last.missing) { paint(); await new Promise(requestAnimationFrame); }
}
async function pass(): Promise<FrameReport & Coverage & { pozadavku: number; MB: number }> {
  const q0 = map!.requests, b0 = map!.bytes, c: Coverage = { snimkuBezDat: 0, snimkuHrubsich: 0, nejvicNepokryto: 0 };
  const r = await runRoute((p) => {
    Object.assign(view, p); paint();
    const l = map!.last;
    if (l.missing) c.snimkuBezDat++;
    if (l.coarse) c.snimkuHrubsich++;
    c.nejvicNepokryto = Math.max(c.nejvicNepokryto, Math.round((l.missing / Math.max(1, l.need)) * 100) / 100);
  });
  return { ...r, ...c, pozadavku: map!.requests - q0, MB: Math.round(mb(map!.bytes - b0) * 100) / 100 };
}
const startInfo = () => ({ prvniObraz: Math.round(start.first), uplny: Math.round(start.full), pozadavku: map!.requests, MB: Math.round(mb(map!.bytes) * 100) / 100 });
/** 1. načtení: studený start a trasa dvakrát. 2. načtení: start s HTTP cache prohlížeče. */
async function test(stage: number): Promise<void> {
  testing = true;
  $('status').textContent = 'Měří se, nechte stránku na popředí…';
  await settled();
  if (stage === 1) {
    const report: Report = { id: m.id, prostredi: environment(painter.gl), start: { studeny: startInfo() }, trasa: {}, pamet: {} };
    await new Promise((r) => setTimeout(r, 500));
    map!.clear();
    report.trasa.studena = await pass();
    report.trasa.zahrata = await pass();
    report.pamet = { dlazdicNejvic: map!.cache.peak, strop: map!.cache.limit, texturyMB: Math.round(mb(map!.cache.peak * TEXTURE_BYTES)), vyrazeno: map!.cache.evicted, rozbalenychObrazuNejvic: map!.peakBitmaps };
    sessionStorage.setItem(STORE, JSON.stringify(report));
    params.set('test', '2');
    location.search = params.toString();
    return;
  }
  const report = JSON.parse(sessionStorage.getItem(STORE) ?? '{}') as Report;
  report.start = { ...report.start, opakovany: startInfo() };
  testing = false;
  Object.assign(window, { vysledekTrasy: report });
  const line = (n: string, t: Report['trasa'][string]) => `${n}: ${fmt(t.fps)} FPS, medián ${fmt(t.median)} ms, p95 ${fmt(t.p95)} ms, nejdelší ${fmt(t.max)} ms\n  snímků nad 20 ms: ${t.over20} z ${t.frames}, skript medián ${fmt(t.workMedian, 2)} ms\n  snímků s nepokrytým místem ${t.snimkuBezDat}, s hrubším podkladem ${t.snimkuHrubsich}\n  ${t.pozadavku} požadavků, ${fmt(t.MB, 2)} MB`;
  const s = (n: string, t: Report['start'][string]) => `${n}: první obraz ${t.prvniObraz} ms, úplný ${t.uplny} ms (${t.pozadavku} požadavků, ${fmt(t.MB, 2)} MB)`;
  $('report').textContent = [`2D, sada ${report.id}`, s('Studený start', report.start.studeny!), s('Opakovaný start', report.start.opakovany!), line('Trasa, studená cache', report.trasa.studena!), line('Trasa, zahřátá cache', report.trasa.zahrata!), `Textury nejvýš ${report.pamet.texturyMB} MB (${report.pamet.dlazdicNejvic} dlaždic, strop ${report.pamet.strop})`, ...Object.entries(report.prostredi).map(([k, v]) => `${k}: ${v}`), '', JSON.stringify(report)].join('\n');
  $('result').hidden = false;
  history.replaceState(null, '', '?' + new URLSearchParams([...params].filter(([k]) => k !== 'test')));
  Object.assign(view, { u: home[0], v: home[1], pxm: 10.3 });
  draw();
}
$('test').onclick = () => { params.set('test', '1'); location.search = params.toString(); };
$('close').onclick = () => { $('result').hidden = true; };
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('report').textContent ?? ''); } catch {
    // Přes http v místní síti schránka není dostupná: text se aspoň označí.
    getSelection()?.selectAllChildren($('report'));
  }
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
  const stage = Number(params.get('test'));
  if (stage === 1) map.fetchMode = 'reload';
  clampView();
  resize();
  if (stage) await test(stage);
}
Object.assign(window, { mapa: {
  set(u: number, v: number, pxm: number) { Object.assign(view, { u, v, pxm }); paint(); },
  async settled() { await settled(); paint(); },
  get state() { return { ...map!.last, cache: map!.cache.size, limit: map!.cache.limit, peak: map!.cache.peak, requests: map!.requests, bytes: map!.bytes, view: { ...view }, start: { ...start }, idle: map!.idle }; },
  get manifest() { return m; }, tiles: () => map, painter,
} });
begin().catch((e: unknown) => { $('status').textContent = e instanceof Error ? e.message : String(e); });

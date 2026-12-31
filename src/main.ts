import * as THREE from 'three';
import './style.css';
import { buildScene, describe, type SceneId, type StreetModel } from './scene';
import { formatReport, measureNight } from './diagnostics';
import { Materials, type MaterialMode } from './materials';
import { View } from './view';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const DEFAULT_SEED = 'collina-1934';
const canvas = $<HTMLCanvasElement>('scene');
const params = new URLSearchParams(location.search);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
const view = new View(canvas);

const sky = new THREE.HemisphereLight();
const sun = new THREE.DirectionalLight();
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.035;
scene.add(sky, sun, sun.target);
let lamps: THREE.PointLight[] = [];

let model: StreetModel | null = null;
let night = params.get('noc') === '1';
let seed = params.get('seed') || DEFAULT_SEED;
let sceneId: SceneId = params.get('scena') === 'ulice' ? 'ulice' : 'ctvrt';
const MODE_IDS = { A: 'matA', B: 'matB', C: 'matC' } as const;
const wanted = (params.get('material') ?? '').toUpperCase();
let mode: MaterialMode = wanted === 'A' || wanted === 'B' ? wanted : 'C';
let queued = false;
// Během měření kreslí jen měření samo.
let busy = params.get('mereni') === '1';

function draw(): void {
  if (queued || busy) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    renderer.render(scene, view.camera);
    const angle = view.isFixedAngle ? 'pevný úhel' : 'volný úhel';
    $('status').textContent = `${angle} · ${view.pxPerMetre.toFixed(1).replace('.', ',')} px/m`;
  });
}

function applyLight(redraw = true): void {
  document.body.classList.toggle('night', night);
  $('night').setAttribute('aria-pressed', String(night));
  $('night').textContent = night ? 'Den' : 'Noc';
  model?.materials.setNight(night);
  if (night) {
    sky.color.set(0x5f7fb8); sky.groundColor.set(0x2a2632); sky.intensity = 0.95;
    sun.color.set(0x9db8ea); sun.intensity = 0.85;
    renderer.toneMappingExposure = 1.15;
  } else {
    sky.color.set(0xcfe0f2); sky.groundColor.set(0xa98f6c); sky.intensity = 1.75;
    sun.color.set(0xffe3b8); sun.intensity = 3.9;
    renderer.toneMappingExposure = 0.92;
  }
  // Ve dne se světla vypnou úplně, aby je shader nepočítal.
  lamps.forEach((l) => (l.visible = night));
  if (redraw) draw();
}

function syncUrl(): void {
  const q = new URLSearchParams({ scena: sceneId, seed, material: mode });
  if (night) q.set('noc', '1');
  history.replaceState(null, '', `?${q}`);
}

/** Mění jen uniformní proměnnou: geometrie, kamera i světla zůstávají. */
function setMaterial(m: MaterialMode): void {
  mode = m;
  Materials.setMode(m);
  for (const k of ['A', 'B', 'C'] as const) $(MODE_IDS[k]).setAttribute('aria-pressed', String(k === m));
  syncUrl();
  draw();
}

function rebuild(next: string): void {
  seed = next.trim() || DEFAULT_SEED;
  if (model) {
    scene.remove(model.group);
    model.dispose();
  }
  model = buildScene(sceneId, seed);
  scene.add(model.group);
  scene.remove(...lamps);
  lamps = model.lampPositions.map((p) => {
    const l = new THREE.PointLight(0xffb066, 28, 15, 1.8);
    l.position.copy(p);
    return l;
  });
  scene.add(...lamps);

  const mid = model.centre;
  view.setHome(mid);
  sun.target.position.copy(mid);
  sun.position.copy(mid).add(new THREE.Vector3(-34, 62, 48));
  const c = sun.shadow.camera;
  const R = model.shadowRadius;
  Object.assign(c, { left: -R, right: R, top: R * 0.87, bottom: -R * 0.87, near: 86 - 1.7 * R, far: 86 + 1.8 * R });
  // Větší scéna dostane jemnější mapu stínů, pokud ji karta umí.
  const size = sceneId === 'ctvrt' ? Math.min(8192, renderer.capabilities.maxTextureSize) : 4096;
  if (sun.shadow.mapSize.x !== size) {
    sun.shadow.mapSize.set(size, size);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  }
  c.updateProjectionMatrix();

  $<HTMLInputElement>('seed').value = seed;
  $('houses').replaceChildren(...describe(model).map(({ name, info }) => {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = name;
    li.append(strong, document.createElement('br'), info);
    return li;
  }));
  $('stats').textContent = `otisk ${model.fingerprint} · ${Math.round(model.triangles / 1000)} tis. trojúhelníků · geometrie ${(model.buildMs / 1000).toFixed(1).replace('.', ',')} s`;
  for (const id of ['ctvrt', 'ulice'] as const) $(id).setAttribute('aria-pressed', String(id === sceneId));
  $('housesTitle').textContent = `Domy (${model.row.length}${sceneId === 'ctvrt' ? ' a kostel' : ' od západu k východu'})`;
  syncUrl();
  applyLight();
}

const fixed = () => { view.fixed(); draw(); };
const fit = () => { if (model) { view.fit(model.group); draw(); } };
const toggleNight = () => { night = !night; syncUrl(); applyLight(); };
const random = () => rebuild(`via-${Math.floor(Math.random() * 1e6)}`);

$('fixed').onclick = fixed;
$('fit').onclick = fit;
$('night').onclick = toggleNight;
$('random').onclick = random;
for (const id of ['ctvrt', 'ulice'] as const)
  $(id).onclick = () => { if (sceneId !== id) { sceneId = id; rebuild(seed); fixed(); } };
for (const k of ['A', 'B', 'C'] as const) $(MODE_IDS[k]).onclick = () => setMaterial(k);
$('measure').onclick = () => {
  // Měří se po čerstvém načtení, jinak už mohou být noční programy přeložené.
  const q = new URLSearchParams({ scena: sceneId, seed, material: mode, mereni: '1' });
  if ($<HTMLInputElement>('cold').checked) q.set('studene', '1');
  location.search = q.toString();
};
$<HTMLFormElement>('seedForm').onsubmit = (e) => {
  e.preventDefault();
  rebuild($<HTMLInputElement>('seed').value);
};
addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
  const f = { r: fixed, c: fit, n: toggleNight, g: random, 1: () => setMaterial('A'), 2: () => setMaterial('B'), 3: () => setMaterial('C') }[e.key.toLowerCase()];
  if (f) f();
});
view.controls.addEventListener('change', draw);

function resize(): void {
  const w = innerWidth;
  const h = innerHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(w, h, false);
  view.resize(w, h);
  draw();
}
addEventListener('resize', resize);

const measuring = params.get('mereni') === '1';
const cold = params.get('studene') === '1';
if (measuring) {
  night = false;
  if (cold) Materials.salt = ` diffuseColor.r+=${(1e-6 + Math.random() * 1e-6).toFixed(12)};`;
}
try {
  await Materials.load(Math.min(16, renderer.capabilities.getMaxAnisotropy()));
} catch {
  mode = 'A';
  $('notice').textContent = 'Bitmapy se nepodařilo načíst, k dispozici jsou jen procedurální materiály.';
  $<HTMLButtonElement>('matB').disabled = $<HTMLButtonElement>('matC').disabled = true;
}

resize();
rebuild(seed);
setMaterial(mode);
fixed();

async function runMeasurement(): Promise<void> {
  const out = $('report');
  $<HTMLDetailsElement>('diag').open = true;
  out.textContent = 'Měří se, okno teď může na desítky sekund zamrznout…';
  await new Promise((r) => setTimeout(r, 200));
  // Volitelně méně lamp (?lamp=9): ukáže, jak na nich závisí překlad a kreslení.
  if (params.has('lamp')) scene.remove(...lamps.splice(Math.max(0, Number(params.get('lamp')) || 0)));
  const report = await measureNight({
    renderer,
    render: () => renderer.render(scene, view.camera),
    setNight: (n) => { night = n; applyLight(false); },
    lights: () => lamps.length,
    shadows: (u) => { renderer.shadowMap.autoUpdate = u; },
    lampsOnly: (v) => lamps.forEach((l) => (l.visible = v)),
  }, cold, model!.triangles);
  out.textContent = formatReport(report);
  Object.assign(window, { nightReport: report });
  busy = false;
  applyLight();
}

// Přístup z konzole a pro automatické ověření.
Object.assign(window, { preview: { view, scene, rebuild, fit, fixed, THREE, renderer, setMaterial, get model() { return model; } } });
if (measuring) await runMeasurement();

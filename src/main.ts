import * as THREE from 'three';
import './style.css';
import { buildStreet, describe, type StreetModel } from './scene';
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
// Počet světel je stálý (5 fasádních + 3 stožárová), ve dne mají nulovou intenzitu.
const lamps = Array.from({ length: 8 }, () => new THREE.PointLight(0xffb066, 0, 15, 1.8));
scene.add(...lamps);

let model: StreetModel | null = null;
let night = params.get('noc') === '1';
let seed = params.get('seed') || DEFAULT_SEED;
let queued = false;

function draw(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    renderer.render(scene, view.camera);
    const angle = view.isFixedAngle ? 'pevný úhel' : 'volný úhel';
    $('status').textContent = `${angle} · ${view.pxPerMetre.toFixed(1).replace('.', ',')} px/m`;
  });
}

function applyLight(): void {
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
  lamps.forEach((l) => (l.intensity = night ? 28 : 0));
  draw();
}

function syncUrl(): void {
  const q = new URLSearchParams({ seed });
  if (night) q.set('noc', '1');
  history.replaceState(null, '', `?${q}`);
}

function rebuild(next: string): void {
  seed = next.trim() || DEFAULT_SEED;
  if (model) {
    scene.remove(model.group);
    model.dispose();
  }
  model = buildStreet(seed);
  scene.add(model.group);
  model.lampPositions.forEach((p, i) => lamps[i]?.position.copy(p));

  const t = model.terrain;
  const mid = new THREE.Vector3((t.rowX0 + t.rowX1) / 2, t.street(0) + 3.2, 0);
  view.setHome(mid);
  sun.target.position.copy(mid);
  sun.position.copy(mid).add(new THREE.Vector3(-34, 62, 48));
  const c = sun.shadow.camera;
  Object.assign(c, { left: -46, right: 46, top: 40, bottom: -40, near: 10, far: 170 });
  c.updateProjectionMatrix();

  $<HTMLInputElement>('seed').value = seed;
  $('houses').replaceChildren(...describe(model).map(({ name, info }) => {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = name;
    li.append(strong, document.createElement('br'), info);
    return li;
  }));
  $('stats').textContent = `otisk ${model.fingerprint} · ${Math.round(model.triangles / 1000)} tis. trojúhelníků`;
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
$<HTMLFormElement>('seedForm').onsubmit = (e) => {
  e.preventDefault();
  rebuild($<HTMLInputElement>('seed').value);
};
addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
  const f = { r: fixed, c: fit, n: toggleNight, g: random }[e.key.toLowerCase()];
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

resize();
rebuild(seed);
fixed();

// Přístup z konzole a pro automatické ověření.
Object.assign(window, { preview: { view, scene, rebuild, fit, fixed, THREE, renderer, get model() { return model; } } });

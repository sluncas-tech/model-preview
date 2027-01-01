import * as THREE from 'three';
import { Materials } from './materials';
import { environment } from './mapa/route';
import { extent, project } from './mapa/grid';
import { layPaving } from './paving';
import { bakePaving } from './pavingBake';
import { NOMINAL, Rig } from './rig';
import { buildScene, type SceneId } from './scene';
import { FIXED_ZOOM } from './view';

/**
 * Pracovní stránka bakeru. Sestaví scénu stejným kódem jako náhled a vykresluje
 * ji po výřezech do plátna velikosti výřezu. Celý obraz na GPU nikdy není.
 */
const canvas = document.getElementById('bake') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
const scene = new THREE.Scene();
const rig = new Rig(renderer, scene);
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 400);
camera.position.set(1, 1, 1).normalize().multiplyScalar(140);
camera.lookAt(0, 0, 0);
let origin: [number, number] = [0, 0];

// Three.js rozptyluje hranu stínu šumem podle polohy pixelu na plátně. Při pečení
// se poloha počítá v celém obraze, aby šum přes hranice výřezů plynule pokračoval.
const shift = { value: new THREE.Vector2() };
const NOISE_AT = 'interleavedGradientNoise( gl_FragCoord.xy )';
if (!THREE.ShaderChunk.shadowmap_pars_fragment.includes(NOISE_AT)) throw new Error('Three.js změnil filtr stínů, upravte src/bake.ts.');
THREE.ShaderChunk.shadowmap_pars_fragment = 'uniform vec2 uBakeShift;\n' + THREE.ShaderChunk.shadowmap_pars_fragment.replaceAll(NOISE_AT, 'interleavedGradientNoise( gl_FragCoord.xy + uBakeShift )');
function anchorNoise(root: THREE.Object3D): void {
  const done = new Set<THREE.Material>();
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    for (const m of [o.material].flat() as THREE.Material[]) {
      if (done.has(m)) continue;
      done.add(m);
      const key = m.customProgramCacheKey(), before = m.onBeforeCompile;
      m.onBeforeCompile = (s, r) => { before.call(m, s, r); s.uniforms.uBakeShift = shift; };
      m.customProgramCacheKey = () => key;
    }
  });
}

function render(x: number, y: number, w: number, h: number): Uint8Array<ArrayBuffer> {
  renderer.setPixelRatio(1);
  if (canvas.width !== w || canvas.height !== h) renderer.setSize(w, h, false);
  const l = (x - origin[0]) / FIXED_ZOOM, t = -(y - origin[1]) / FIXED_ZOOM;
  Object.assign(camera, { left: l, right: l + w / FIXED_ZOOM, top: t, bottom: t - h / FIXED_ZOOM });
  camera.updateProjectionMatrix();
  shift.value.set(x, -(y + h));
  renderer.render(scene, camera);
  const gl = renderer.getContext(), px = new Uint8Array(w * h * 4), out = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  for (let r = 0; r < h; r++) out.set(px.subarray((h - 1 - r) * w * 4, (h - r) * w * 4), r * w * 4);
  return out;
}

const baker = {
  async prepare(o: { scene: SceneId; seed: string; stone: number; joint: number }) {
    const t0 = performance.now();
    await Materials.load(Math.min(16, renderer.capabilities.getMaxAnisotropy()));
    const t1 = performance.now();
    const model = buildScene(o.scene, o.seed);
    scene.add(model.group);
    anchorNoise(model.group);
    const t2 = performance.now();
    const size = NOMINAL * o.stone;
    Materials.setPaving(bakePaving(renderer, layPaving(model.net, { size, joint: size * o.joint }, o.seed), model.net.road, model.area, Materials.stones!, Math.min(16, renderer.capabilities.getMaxAnisotropy())));
    Materials.setMode('D');
    model.materials.setNight(false);
    rig.setNight(false);
    rig.place(model);
    const t3 = performance.now();
    // Obálka ze skutečných vrcholů, tedy i s přesahy střech, korunami stromů a okrajem podstavce.
    const b = { u0: Infinity, v0: Infinity, u1: -Infinity, v1: -Infinity };
    model.group.updateMatrixWorld(true);
    const p = new THREE.Vector3();
    model.group.traverse((q) => {
      if (!(q instanceof THREE.Mesh)) return;
      const a = q.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) {
        p.fromBufferAttribute(a, i).applyMatrix4(q.matrixWorld);
        const [u, v] = project(p.x, p.y, p.z);
        b.u0 = Math.min(b.u0, u); b.v0 = Math.min(b.v0, v); b.u1 = Math.max(b.u1, u); b.v1 = Math.max(b.v1, v);
      }
    });
    const e = extent(b);
    origin = e.origin;
    const t4 = performance.now();
    // První snímek přeloží shadery a vykreslí stíny celé scény; dál se stíny nemění.
    render(0, 0, 64, 64);
    renderer.shadowMap.autoUpdate = false;
    const t5 = performance.now();
    return { ...e, bounds: b, fingerprint: model.fingerprint, triangles: model.triangles, shadowMap: rig.sun.shadow.mapSize.x,
      environment: environment(renderer.getContext()),
      timing: { textury: t1 - t0, generovani: t2 - t1, dlazba: t3 - t2, obalka: t4 - t3, prvniSnimek: t5 - t4 } };
  },
  /** Vykreslí výřez a odešle surové RGBA (barva násobená krytím). */
  async chunk(x: number, y: number, w: number, h: number) {
    const t0 = performance.now(), px = render(x, y, w, h), t1 = performance.now();
    const r = await fetch(`/peceni/vyrez?x=${x}&y=${y}&w=${w}&h=${h}`, { method: 'POST', body: px });
    if (!r.ok) throw new Error(`výřez ${x},${y}: ${r.status}`);
    return { render: t1 - t0, send: performance.now() - t1 };
  },
  /** Odchylka od průmětu, který používá kamera three.js (px). Kontrola shodné projekce. */
  projectionError(): number {
    let worst = 0;
    for (const [x, y, z] of [[0, 0, 0], [50, 0, -50], [-50, 20, 30], [17, 9.5, -3]] as const) {
      const q = new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse), [u, v] = project(x, y, z);
      worst = Math.max(worst, Math.abs(q.x * FIXED_ZOOM - u), Math.abs(-q.y * FIXED_ZOOM - v));
    }
    return worst;
  },
  /** Doba dekódování obrázků prohlížečem, medián z opakování v ms na dlaždici. */
  async decode(urls: string[], rounds = 5): Promise<number> {
    const blobs = await Promise.all(urls.map(async (u) => (await fetch(u)).blob())), t: number[] = [];
    for (let i = 0; i < rounds; i++) for (const b of blobs) { const a = performance.now(); (await createImageBitmap(b)).close(); t.push(performance.now() - a); }
    return t.sort((a, b) => a - b)[t.length >> 1]!;
  },
};
Object.assign(window, { baker });
export type Baker = typeof baker;

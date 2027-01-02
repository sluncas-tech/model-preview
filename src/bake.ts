import * as THREE from 'three';
import { Materials } from './materials';
import { environment } from './mapa/route';
import { extent, project } from './mapa/grid';
import { towards } from './mapa/depth';
import { decodeNormal, encodeNormal } from './mapa/normals';
import { SUNRISE, SUNSET, shadowDir } from './mapa/sun';
import { layPaving } from './paving';
import { bakePaving } from './pavingBake';
import { bakeLight, markGlow, neonLamp, planLamps, planNeon, type Emitter } from './lampBake';
import { GLOW_STEPS } from './mapa/lamps';
import { NOMINAL, Rig } from './rig';
import { buildScene, type SceneId, type StreetModel } from './scene';
import { FIXED_ZOOM } from './view';
import { planWays } from './ways';
import { bakeWorld } from './worldBake';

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
let origin: [number, number] = [0, 0], imageSize: [number, number] = [0, 0];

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

// ── Hloubka a pomocná geometrie (iterace 05B) ───────────────
const range = { lo: { value: 0 }, hi: { value: 1 } };
const meshId = { value: 0 };
let model: StreetModel | null = null, proxy: { group: THREE.Group; meshes: THREE.Mesh[]; first: number[]; count: number; seen: Uint8Array } | null = null;
let target: THREE.WebGLRenderTarget | null = null;
const PASS_VS = /* glsl */ `out float vD; flat out int vTri; void main(){ vec4 w=modelMatrix*vec4(position,1.); vD=(w.x+w.y+w.z)/sqrt(3.); vTri=gl_VertexID/3; gl_Position=projectionMatrix*viewMatrix*w; }`;
/** Dva průchody: hloubka na 16 bitů, nebo pořadové číslo trojúhelníku na 24 bitů. Strany se ořezávají stejně jako v obraze. */
const pass = (fragment: string, uniforms: Record<string, THREE.IUniform>) => [THREE.FrontSide, THREE.DoubleSide].map((side) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, side, uniforms, vertexShader: PASS_VS, fragmentShader: `precision highp float; precision highp int; in float vD; flat in int vTri; out vec4 o; ${fragment}`, toneMapped: false }));
const DEPTH_PASS = pass('uniform float lo; uniform float hi; void main(){ int q=1+int(clamp((vD-lo)/(hi-lo),0.,1.)*65534.+.5); o=vec4(float(q>>8),float(q&255),0.,255.)/255.; }', range);
const ID_PASS = pass('uniform int first; void main(){ int q=first+vTri+1; o=vec4(float(q&255),float((q>>8)&255),float(q>>16),255.)/255.; }', { first: meshId });
/** Třetí průchod: značka domu, ke kterému patří viditelný povrch. Žádné vyhlazení ani míchání. */
const TAG_PASS = [THREE.FrontSide, THREE.DoubleSide].map((side) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, side, toneMapped: false,
  vertexShader: 'in float tag; flat out int vTag; void main(){ vTag=int(tag+.5); gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.); }',
  fragmentShader: 'precision highp float; precision highp int; flat in int vTag; out vec4 o; void main(){ o=vec4(float(vTag&255),float(vTag>>8),0.,255.)/255.; }' }));
/** Čtvrtý průchod (iterace 05D1a): normála povrchu v oktaedrickém zápisu 2 × 8 bitů. Listy sdílejí normálu koruny, rub se u nich neotáčí. */
const NORMAL_PASS = ([[THREE.FrontSide, 0], [THREE.DoubleSide, 1], [THREE.DoubleSide, 0]] as const).map(([side, flip]) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, side, toneMapped: false,
  vertexShader: 'out vec3 vN; void main(){ vN=mat3(modelMatrix)*normal; gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.); }',
  fragmentShader: `precision highp float; in vec3 vN; out vec4 o; void main(){ vec3 n=normalize(vN); ${flip ? 'if(!gl_FrontFacing) n=-n;' : ''}
    n/=abs(n.x)+abs(n.y)+abs(n.z); vec2 q=n.y>=0.?n.xz:(1.-abs(n.zx))*vec2(n.x>=0.?1.:-1.,n.z>=0.?1.:-1.); o=vec4(floor((q*.5+.5)*254.+.5)/255.,0.,1.); }` }));
/** Pátý průchod (iterace 05D1b): které pixely samy svítí, kolik a ve které skupině. Okno je dole světlejší. */
const GLOW_PASS = [THREE.FrontSide, THREE.DoubleSide].map((side) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, side, toneMapped: false,
  vertexShader: 'in vec3 glow; flat out vec2 vG; out float vH; void main(){ vG=glow.xy; vH=glow.z; gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.); }',
  fragmentShader: `precision highp float; flat in vec2 vG; in float vH; out vec4 o; void main(){ float s=vG.y*(.93-.22*vH); int v=vG.y<=0.?0:1+int(vG.x+.5)*${GLOW_STEPS}+clamp(int(s*${GLOW_STEPS - 1}.+.5),1,${GLOW_STEPS - 1}); o=vec4(float(v)/255.,0.,0.,1.); }` }));
let emitters: Emitter[] = [];
let tagged = false;
function tagGeometry(group: THREE.Group): void {
  group.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const n = o.geometry.attributes.position!.count, runs = (o.userData.runs ?? [[0, 0]]) as [number, number][], tag = new Float32Array(n);
    runs.forEach(([from, t], i) => tag.fill(t, from, runs[i + 1]?.[0] ?? n));
    o.geometry.setAttribute('tag', new THREE.BufferAttribute(tag, 1));
  });
}
// Nerozvinuté objekty (cedule) mají index; číslo trojúhelníku z gl_VertexID platí jen bez něj.
const plain = (g: THREE.BufferGeometry) => (g.index ? g.toNonIndexed() : g);
function data(group: THREE.Group, x: number, y: number, size: number, k: number, pick: THREE.Material[], each?: (i: number) => void, own?: THREE.Camera): Uint8Array {
  if (target?.width !== size) { target?.dispose(); target = new THREE.WebGLRenderTarget(size, size, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, samples: 0, colorSpace: THREE.NoColorSpace }); }
  const eye = own ?? camera, z = FIXED_ZOOM * k, l = (x - origin[0] * k) / z, t = -(y - origin[1] * k) / z;
  Object.assign(camera, { left: l, right: l + size / z, top: t, bottom: t - size / z });
  camera.updateProjectionMatrix();
  const saved: [THREE.Mesh, THREE.Material | THREE.Material[], boolean][] = [];
  let i = 0;
  group.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const m = o.material as THREE.Material;
    saved.push([o, m, o.visible]);
    // Poloprůhledné sklo hloubku nezapisuje ani v obraze.
    o.visible = !m.transparent;
    o.material = (m.userData.kind === 'leaf' && pick[2]) || pick[m.side === THREE.DoubleSide ? 1 : 0]!;
    const n = i++;
    if (each) o.onBeforeRender = () => { each(n); (o.material as THREE.ShaderMaterial).uniformsNeedUpdate = true; };
  });
  const auto = renderer.shadowMap.enabled;
  renderer.shadowMap.enabled = false;
  renderer.setRenderTarget(target);
  renderer.setClearColor(0, 0);
  renderer.clear();
  renderer.render(group, eye);
  const px = new Uint8Array(size * size * 4);
  renderer.readRenderTargetPixels(target, 0, 0, size, size, px);
  renderer.setRenderTarget(null);
  renderer.shadowMap.enabled = auto;
  for (const [o, m, v] of saved) { o.material = m; o.visible = v; o.onBeforeRender = () => {}; }
  return px;
}
const send = async (path: string, body: Uint8Array<ArrayBuffer>) => { const r = await fetch(`/peceni/${path}`, { method: 'POST', body }); if (!r.ok) throw new Error(`${path}: ${r.status}`); };

const short = (v: readonly number[]) => v.map((q) => Math.round(q * 1000) / 1000);

const baker = {
  /** Vykreslí hloubku výřezu: jeden vzorek ve středu pixelu, 16 bitů, řádky shora. `group` volí skutečnou nebo pomocnou geometrii. */
  async depth(x: number, y: number, size: number, which: 'skutecna' | 'pomocna' = 'skutecna') {
    const px = data(which === 'pomocna' ? proxy!.group : model!.group, x, y, size, 1, DEPTH_PASS), out = new Uint16Array(size * size);
    for (let r = 0; r < size; r++) for (let c = 0, i = (size - 1 - r) * size * 4, o = r * size; c < size; c++, i += 4, o++) out[o] = (px[i]! << 8) | px[i + 1]!;
    await send(`hloubka?x=${x}&y=${y}&w=${size}&h=${size}`, new Uint8Array(out.buffer));
  },
  /** Sestaví scénu znovu se zjednodušenými střechami, korunami a tyčemi. */
  prepareProxy(o: { scene: SceneId; seed: string }) {
    const g = buildScene(o.scene, o.seed, true).group, meshes: THREE.Mesh[] = [], first: number[] = [];
    let count = 0;
    g.traverse((q) => { if (q instanceof THREE.Mesh) { q.geometry = plain(q.geometry); meshes.push(q); first.push(count); count += q.geometry.attributes.position!.count / 3; } });
    g.updateMatrixWorld(true);
    proxy = { group: g, meshes, first, count, seen: new Uint8Array(count) };
    return { triangles: count };
  },
  /** Označí trojúhelníky, které jsou z pevné kamery vidět aspoň v jednom vzorku; k = násobek 36 px/m. */
  mark(x: number, y: number, size: number, k: number) {
    const p = proxy!, px = data(p.group, x, y, size, k, ID_PASS, (i) => { meshId.value = p.first[i]!; });
    for (let i = 0; i < px.length; i += 4) { const q = px[i]! | (px[i + 1]! << 8) | (px[i + 2]! << 16); if (q) p.seen[q - 1] = 1; }
  },
  /** Odešle viditelnou pomocnou geometrii po buňkách obrazu: svařené vrcholy na 2 mm a indexy. */
  async cells(size: number, step: number) {
    const p = proxy!, cells = new Map<string, { key: Map<string, number>; pos: number[]; idx: number[]; box: number[] }>();
    const v = new THREE.Vector3();
    p.meshes.forEach((m, k) => {
      const a = m.geometry.attributes.position as THREE.BufferAttribute;
      for (let t = 0; t < a.count / 3; t++) {
        if (!p.seen[p.first[k]! + t]) continue;
        const q = [0, 1, 2].map((i) => { v.fromBufferAttribute(a, t * 3 + i).applyMatrix4(m.matrixWorld); return [Math.round(v.x / step), Math.round(v.y / step), Math.round(v.z / step)] as const; });
        const uv = q.map((w) => project(w[0] * step, w[1] * step, w[2] * step)).map(([u, w]) => [u + origin[0], w + origin[1]] as const);
        const id = `${Math.max(0, Math.floor((uv[0]![0] + uv[1]![0] + uv[2]![0]) / 3 / size))}_${Math.max(0, Math.floor((uv[0]![1] + uv[1]![1] + uv[2]![1]) / 3 / size))}`;
        let c = cells.get(id);
        if (!c) cells.set(id, (c = { key: new Map(), pos: [], idx: [], box: [Infinity, Infinity, -Infinity, -Infinity] }));
        const ix = q.map((w) => { const s = w.join(); let n = c!.key.get(s); if (n === undefined) { n = c!.pos.length / 4; c!.key.set(s, n); c!.pos.push(...w, 0); } return n; });
        if (ix[0] === ix[1] || ix[1] === ix[2] || ix[0] === ix[2]) continue;
        c.idx.push(...ix);
        for (const [u, w] of uv) { c.box[0] = Math.min(c.box[0]!, u); c.box[1] = Math.min(c.box[1]!, w); c.box[2] = Math.max(c.box[2]!, u); c.box[3] = Math.max(c.box[3]!, w); }
      }
    });
    const out: { id: string; vertices: number; triangles: number; box: number[] }[] = [];
    for (const [id, c] of cells) {
      const vertices = c.pos.length / 4, wide = vertices > 65535;
      if (c.pos.some((q) => Math.abs(q) > 32767)) throw new Error('Pomocná geometrie přesahuje rozsah 16 bitů.');
      const head = new Uint32Array([vertices, c.idx.length]), pos = Int16Array.from(c.pos), idx = wide ? Uint32Array.from(c.idx) : Uint16Array.from(c.idx);
      const body = new Uint8Array(8 + pos.byteLength + idx.byteLength);
      body.set(new Uint8Array(head.buffer), 0); body.set(new Uint8Array(pos.buffer), 8); body.set(new Uint8Array(idx.buffer), 8 + pos.byteLength);
      await send(`bunka?id=${id}`, body);
      out.push({ id, vertices, triangles: c.idx.length / 3, box: [Math.floor(c.box[0]!), Math.floor(c.box[1]!), Math.ceil(c.box[2]!), Math.ceil(c.box[3]!)] });
    }
    return { cells: out, seen: p.seen.reduce((a, b) => a + b, 0) };
  },
  /**
   * Normály výřezu, dva bajty na pixel, řádky shora. Průměr ze čtyř vzorků ve stejné
   * hloubce jako střed pixelu: úzká hrana obrubníku tak neudělá řadu tmavých bodů.
   */
  async normals(x: number, y: number, size: number) {
    const near = (0.45 / (range.hi.value - range.lo.value)) * 65534, out = new Uint16Array(size * size);
    const deep = (v: Uint8Array, i: number) => (v[i]! << 8) | v[i + 1]!;
    const mid = data(model!.group, x, y, size, 1, DEPTH_PASS), one = data(model!.group, x, y, size, 1, NORMAL_PASS);
    for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) {
      const X = 2 * x + a * size, Y = 2 * y + b * size, d = data(model!.group, X, Y, size, 2, DEPTH_PASS), n = data(model!.group, X, Y, size, 2, NORMAL_PASS), H = size / 2;
      for (let r = 0; r < H; r++) for (let c = 0; c < H; c++) {
        const o = (b * H + r) * size + a * H + c, q = ((size - 1 - (b * H + r)) * size + a * H + c) * 4, D = deep(mid, q);
        let v = one[q]! | (one[q + 1]! << 8);
        if (D) {
          const s = [0, 0, 0];
          for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
            const k = ((size - 1 - (2 * r + j)) * size + 2 * c + i) * 4, e = deep(d, k);
            if (e && Math.abs(e - D) < near) decodeNormal(n[k]! | (n[k + 1]! << 8)).forEach((w, t) => { s[t]! += w; });
          }
          if (Math.hypot(...s) > 0.3) v = encodeNormal(s as unknown as readonly [number, number, number]);
        }
        out[o] = v;
      }
    }
    await send(`normaly?x=${x}&y=${y}&w=${size}&h=${size}`, new Uint8Array(out.buffer));
  },
  /**
   * Vrhače stínů: trojúhelníky zjednodušené scény, které na své dráze vidí slunce
   * aspoň v jednom ze `count` směrů. Nezávisí na kameře, obsahují i odvrácené zdi a střechy.
   */
  async casters(count: number, size: number, step: number) {
    const p = proxy!, seen = new Uint8Array(p.count), eye = new THREE.OrthographicCamera(), R = model!.shadowRadius, mid = model!.centre;
    for (let k = 0; k < count; k++) {
      const d = new THREE.Vector3(...shadowDir(SUNRISE + ((SUNSET - SUNRISE) * k) / (count - 1)));
      // Půl pixelu posunu střídavě, aby úzké plochy nepropadly vždy stejným rastrem.
      const o = ((k % 2) * R) / size;
      Object.assign(eye, { left: -R + o, right: R + o, top: R + o, bottom: -R + o, near: 1, far: 4 * R });
      eye.position.copy(mid).addScaledVector(d, 2 * R); eye.lookAt(mid); eye.updateProjectionMatrix(); eye.updateMatrixWorld();
      const px = data(p.group, 0, 0, size, 1, ID_PASS, (i) => { meshId.value = p.first[i]!; }, eye);
      for (let i = 0; i < px.length; i += 4) { const q = px[i]! | (px[i + 1]! << 8) | (px[i + 2]! << 16); if (q) seen[q - 1] = 1; }
    }
    const key = new Map<string, number>(), pos: number[] = [], idx: number[] = [], v = new THREE.Vector3();
    p.meshes.forEach((m, k) => {
      const a = m.geometry.attributes.position as THREE.BufferAttribute;
      for (let t = 0; t < a.count / 3; t++) {
        if (!seen[p.first[k]! + t]) continue;
        const ix = [0, 1, 2].map((i) => { v.fromBufferAttribute(a, t * 3 + i).applyMatrix4(m.matrixWorld); const w = [Math.round(v.x / step), Math.round(v.y / step), Math.round(v.z / step)], s = w.join(); let n = key.get(s); if (n === undefined) { n = pos.length / 4; key.set(s, n); pos.push(...w, 0); } return n; });
        if (ix[0] !== ix[1] && ix[1] !== ix[2] && ix[0] !== ix[2]) idx.push(...ix);
      }
    });
    if (pos.some((q) => Math.abs(q) > 32767)) throw new Error('Vrhače stínů přesahují rozsah 16 bitů.');
    const vertices = pos.length / 4, head = new Uint32Array([vertices, idx.length]), P = Int16Array.from(pos), I = vertices > 65535 ? Uint32Array.from(idx) : Uint16Array.from(idx);
    const body = new Uint8Array(8 + P.byteLength + I.byteLength);
    body.set(new Uint8Array(head.buffer), 0); body.set(new Uint8Array(P.buffer), 8); body.set(new Uint8Array(I.buffer), 8 + P.byteLength);
    await send('bunka?id=vrhace', body);
    const box = [0, 1, 2].map((c) => { let lo = Infinity, hi = -Infinity; for (let i = c; i < pos.length; i += 4) { lo = Math.min(lo, pos[i]!); hi = Math.max(hi, pos[i]!); } return [lo * step, hi * step]; });
    return { vertices, triangles: idx.length / 3, box };
  },
  /**
   * Přepne scénu na barevný základ: jen barva povrchu s kresbou, patinou a spárami, bez
   * slunce, nebe, odlesků a tónování. Volá se až po upečení denního obrazu, který se nemění.
   */
  prepareBase() {
    renderer.toneMapping = THREE.NoToneMapping;
    const done = new Set<THREE.Material>(), HOOK = '#include <opaque_fragment>';
    model!.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      for (const m of [o.material].flat() as THREE.Material[]) {
        if (done.has(m)) continue;
        done.add(m);
        const key = m.customProgramCacheKey(), before = m.onBeforeCompile;
        m.onBeforeCompile = (s, r) => {
          before.call(m, s, r);
          if (!s.fragmentShader.includes(HOOK)) throw new Error('Three.js změnil shader materiálu, upravte src/bake.ts.');
          s.fragmentShader = s.fragmentShader.replace(HOOK, `outgoingLight=diffuseColor.rgb*(1.-metalnessFactor);\n${HOOK}`);
        };
        m.customProgramCacheKey = () => `${key}|zaklad`;
        m.needsUpdate = true;
      }
    });
  },
  /** Zdroje umělého světla a neon; stejné pro osvit města i pro mapy objektů. */
  sources() {
    const neon = planNeon(model!, (p) => { const [u, v] = project(p.x, p.y, p.z), px = data(model!.group, Math.round(u + origin[0]) - 2, Math.round(v + origin[1]) - 2, 4, 1, DEPTH_PASS), i = 2 * 16 + 8, D = range.lo.value + ((((px[i]! << 8) | px[i + 1]!) - 1) / 65534) * (range.hi.value - range.lo.value); return Math.abs(D - towards(p.x, p.y, p.z)) < 0.25; });
    emitters = planLamps(model!, neon?.building ?? -1);
    if (neon) emitters.push(neonLamp(neon, emitters.length + 1));
    return neon;
  },
  /** Seznam zdrojů tak, jak se ukládá do zdroje.json. */
  listed: () => emitters.map((e) => ({ id: e.id, kind: e.kind, group: e.group, position: short(e.position), normal: e.normal && short(e.normal), power: short([e.power])[0]!, reach: e.reach, building: e.building, halo: e.halo })),
  /** Mapy umělého světla pro pohyblivé objekty (iterace 05D2). */
  async world() {
    const t0 = performance.now();
    if (!emitters.length) this.sources();
    const r = bakeWorld(renderer, model!, emitters, planWays(model!.district!));
    await send('bunka?id=objekty', r.body);
    return { ...r.info, free: r.free, onRoutes: r.onRoutes, blocked: r.blocked, ms: performance.now() - t0 };
  },
  /** Umělé světlo: zdroje, osvit celého města v polovičním rozlišení a neon. */
  async lamps() {
    const t0 = performance.now(), g = model!.group, size = [imageSize[0], imageSize[1]] as const, neon = this.sources();
    const r = bakeLight(renderer, model!, emitters, origin, size, (target, pick, x, y) => {
      const z = FIXED_ZOOM, l = (x - origin[0]) / z, t = (origin[1] - y) / z, saved: [THREE.Mesh, THREE.Material | THREE.Material[], boolean][] = [], auto = renderer.shadowMap.enabled;
      Object.assign(camera, { left: l, right: l + target.width / z, top: t, bottom: t - target.height / z });
      camera.updateProjectionMatrix();
      g.traverse((o) => { if (!(o instanceof THREE.Mesh)) return; const m = o.material as THREE.Material; saved.push([o, m, o.visible]); o.visible = !m.transparent; o.material = m.userData.kind === 'shop' && pick[3] ? pick[3] : m.userData.kind === 'leaf' ? pick[2]! : pick[m.side === THREE.DoubleSide ? 1 : 0]!; });
      renderer.shadowMap.enabled = false; renderer.setRenderTarget(target); renderer.setClearColor(0, 0); renderer.clear(); renderer.render(g, camera);
      renderer.setRenderTarget(null); renderer.shadowMap.enabled = auto;
      for (const [o, m, v] of saved) { o.material = m; o.visible = v; }
    });
    const ms = performance.now() - t0;
    await send('osvit?cast=4', r.four as Uint8Array<ArrayBuffer>);
    await send('osvit?cast=1', r.fifth as Uint8Array<ArrayBuffer>);
    if (neon) await send('bunka?id=neon', neon.pixels);
    markGlow(model!, emitters);
    return { w: r.w, h: r.h, maps: r.maps, ms, neon: neon && { corner: short(neon.corner), right: short(neon.right), down: short(neon.up), size: neon.size, text: neon.text, building: neon.building },
      sources: this.listed(), halos: emitters.filter((e) => e.halo).map((e) => [...short(e.bulb!.toArray()), e.halo, e.group]) };
  },
  /** Svítící plochy výřezu v plném rozlišení. */
  async glow(x: number, y: number, size: number) {
    const px = data(model!.group, x, y, size, 1, GLOW_PASS), out = new Uint16Array(size * size);
    for (let r = 0; r < size; r++) for (let c = 0, i = (size - 1 - r) * size * 4, o = r * size; c < size; c++, i += 4, o++) out[o] = px[i]!;
    await send(`svit?x=${x}&y=${y}&w=${size}&h=${size}`, new Uint8Array(out.buffer));
  },
  ways: () => planWays(model!.district!),
  buildings: () => model!.district!.buildings ?? [],
  /** Vykreslí značky domů ve výřezu: vzorek ve středu pixelu jako u hloubky. */
  async tags(x: number, y: number, size: number) {
    if (!tagged) { tagGeometry(model!.group); tagged = true; }
    const px = data(model!.group, x, y, size, 1, TAG_PASS), out = new Uint16Array(size * size);
    for (let r = 0; r < size; r++) for (let c = 0, i = (size - 1 - r) * size * 4, o = r * size; c < size; c++, i += 4, o++) out[o] = px[i]! | (px[i + 1]! << 8);
    await send(`znacky?x=${x}&y=${y}&w=${size}&h=${size}`, new Uint8Array(out.buffer));
  },
  async prepare(o: { scene: SceneId; seed: string; stone: number; joint: number }) {
    const t0 = performance.now();
    await Materials.load(Math.min(16, renderer.capabilities.getMaxAnisotropy()));
    const t1 = performance.now();
    model = buildScene(o.scene, o.seed);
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
    let near = Infinity, far = -Infinity;
    model.group.traverse((q) => {
      if (!(q instanceof THREE.Mesh)) return;
      const a = q.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) {
        p.fromBufferAttribute(a, i).applyMatrix4(q.matrixWorld);
        const [u, v] = project(p.x, p.y, p.z), d = towards(p.x, p.y, p.z);
        near = Math.min(near, d); far = Math.max(far, d);
        b.u0 = Math.min(b.u0, u); b.v0 = Math.min(b.v0, v); b.u1 = Math.max(b.u1, u); b.v1 = Math.max(b.v1, v);
      }
    });
    const e = extent(b);
    origin = e.origin; imageSize = e.size;
    // Rezerva pro pohyblivé objekty, které mohou být blíž než nejbližší kus města.
    range.lo.value = Math.floor(near) - 1; range.hi.value = Math.ceil(far) + 4;
    const t4 = performance.now();
    // První snímek přeloží shadery a vykreslí stíny celé scény; dál se stíny nemění.
    render(0, 0, 64, 64);
    renderer.shadowMap.autoUpdate = false;
    const t5 = performance.now();
    return { ...e, bounds: b, depth: { lo: range.lo.value, hi: range.hi.value }, fingerprint: model.fingerprint, triangles: model.triangles, shadowMap: rig.sun.shadow.mapSize.x,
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

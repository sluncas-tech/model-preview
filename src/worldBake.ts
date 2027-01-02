import * as THREE from 'three';
import { BLOCKER_GLSL, obstacles, soup, type Emitter } from './lampBake';
import { GROUPS } from './mapa/lamps';
import { ANCHOR, FREE, LAYERS, LOCAL_MAX, STEP, encodeLight, packLocal, type WorldGrid } from './mapa/local';
import type { RouteData } from './mapa/traffic';
import type { StreetModel } from './scene';

/** Průnik úseček s trojúhelníky scény; trojúhelníky jsou roztříděné do metrových buněk půdorysu. */
class Walls {
  private cells = new Map<number, number[]>();
  private pos: Float32Array;
  constructor(pos: Float32Array, box: Float32Array) {
    this.pos = pos;
    for (let t = 0; 6 * t < box.length; t++) for (let i = Math.floor(box[6 * t]!); i <= Math.floor(box[6 * t + 3]!); i++) for (let j = Math.floor(box[6 * t + 2]!); j <= Math.floor(box[6 * t + 5]!); j++) { const k = i * 4096 + j, l = this.cells.get(k); if (l) l.push(t); else this.cells.set(k, [t]); }
  }
  /** Krátká úsečka: prohledají se buňky jejího obdélníku. */
  hit(a: readonly [number, number, number], b: readonly [number, number, number]): boolean {
    const p = this.pos, d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    for (let i = Math.floor(Math.min(a[0], b[0])); i <= Math.floor(Math.max(a[0], b[0])); i++) for (let j = Math.floor(Math.min(a[2], b[2])); j <= Math.floor(Math.max(a[2], b[2])); j++) for (const t of this.cells.get(i * 4096 + j) ?? []) {
      const o = 9 * t, ex = p[o + 3]! - p[o]!, ey = p[o + 4]! - p[o + 1]!, ez = p[o + 5]! - p[o + 2]!, fx = p[o + 6]! - p[o]!, fy = p[o + 7]! - p[o + 1]!, fz = p[o + 8]! - p[o + 2]!;
      const hx = d[1] * fz - d[2] * fy, hy = d[2] * fx - d[0] * fz, hz = d[0] * fy - d[1] * fx, det = ex * hx + ey * hy + ez * hz;
      if (Math.abs(det) < 1e-12) continue;
      const sx = a[0] - p[o]!, sy = a[1] - p[o + 1]!, sz = a[2] - p[o + 2]!, u = (sx * hx + sy * hy + sz * hz) / det;
      if (u < 0 || u > 1) continue;
      const qx = sy * ez - sz * ey, qy = sz * ex - sx * ez, qz = sx * ey - sy * ex, v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
      if (v < 0 || u + v > 1) continue;
      const k = (fx * qx + fy * qy + fz * qz) / det;
      if (k >= 0 && k <= 1) return true;
    }
    return false;
  }
}

/**
 * Pět map umělého světla pro pohyblivé objekty. Bod mapy leží metr nad zemí, na trasách
 * nad jejich skutečnou výškou (schody, průchod). Zdroje, útlum i zákryty jsou tytéž jako
 * u osvitu města v lampBake.ts. Místo natočení plochy se bere průměr přes osvětlenou
 * polovinu koule, tedy polovina dopadajícího světla: model dostane jedinou hodnotu.
 */
export function bakeWorld(renderer: THREE.WebGLRenderer, model: StreetModel, emitters: readonly Emitter[], routes: readonly RouteData[]) {
  const B = model.area, grid: WorldGrid = { x0: B.x0, z0: B.z0, step: STEP, nx: Math.ceil((B.x1 - B.x0) / STEP), nz: Math.ceil((B.z1 - B.z0) / STEP) }, { nx, nz } = grid, N = nx * nz;
  const X = (i: number) => grid.x0 + (i + 0.5) * STEP, Z = (j: number) => grid.z0 + (j + 0.5) * STEP;
  const ground = model.district!.ground, y = new Float32Array(N), near = new Float32Array(N).fill(Infinity), seeds: [number, number, number, number][] = [];
  for (let j = 0, k = 0; j < nz; j++) for (let i = 0; i < nx; i++, k++) y[k] = ground.height(X(i), Z(j));
  // Podél tras platí jejich výška: v průchodu domem se podlaha liší od terénu pod ním.
  for (const r of routes) for (let q = 0; q < r.pts.length; q += 3) {
    const [px, py, pz] = [r.pts[q]! / 100, r.pts[q + 1]! / 100, r.pts[q + 2]! / 100], i0 = Math.floor((px - grid.x0) / STEP), j0 = Math.floor((pz - grid.z0) / STEP);
    for (let j = j0 - 1; j <= j0 + 1; j++) for (let i = i0 - 1; i <= i0 + 1; i++) {
      if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
      const d = Math.hypot(X(i) - px, Z(j) - pz), k = j * nx + i;
      if (d < 0.6 && d < near[k]!) { near[k] = d; y[k] = py; }
    }
    if (i0 >= 0 && j0 >= 0 && i0 < nx && j0 < nz) seeds.push([j0 * nx + i0, px, py, pz]);
  }
  let drift = 0;
  for (const [k, , py] of seeds) drift = Math.max(drift, Math.abs(y[k]! - py));

  // Volný prostor: kam se dá od tras dojít, aniž by cesta ve výšce kotvy prošla zdí, sklem nebo autem.
  const whole = soup(model.group, true), walls = new Walls(whole.pos, whole.box), free = new Uint8Array(N), queue: number[] = [];
  const at = (k: number) => [X(k % nx), y[k]! + ANCHOR, Z(Math.floor(k / nx))] as const;
  for (const [k, px, py, pz] of seeds) if (!free[k] && !walls.hit([px, py + ANCHOR, pz], at(k))) { free[k] = 1; queue.push(k); }
  for (let k; (k = queue.pop()) !== undefined; ) { const i = k % nx, j = Math.floor(k / nx); for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const q = k + a + b * nx; if (i + a < 0 || j + b < 0 || i + a >= nx || j + b >= nz || free[q] || walls.hit(at(k), at(q))) continue; free[q] = 1; queue.push(q); } }

  const place = new Float32Array(4 * N);
  for (let k = 0; k < N; k++) place.set([...at(k), free[k]!], 4 * k);
  const spots = new THREE.DataTexture(place, nx, nz, THREE.RGBAFormat, THREE.FloatType); spots.needsUpdate = true;
  const cube = obstacles(renderer, model), target = () => new THREE.WebGLRenderTarget(nx, nz, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, samples: 0, colorSpace: THREE.NoColorSpace, generateMipmaps: false, type: THREE.FloatType, depthBuffer: false }), sums = [target(), target()];
  const u = { L: cube.L, ...cube.uniforms, place: { value: spots }, dir: { value: new THREE.Vector4() }, power: { value: 0 }, reach: { value: 1 }, mask: { value: new THREE.Vector4() } };
  const light = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, toneMapped: false, uniforms: u, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, vertexShader: 'void main(){ gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader: `precision highp float; uniform sampler2D place; uniform vec3 L; uniform vec4 dir; uniform float power,reach; uniform vec4 mask; out vec4 o; ${BLOCKER_GLSL}
      void main(){ vec4 P=texelFetch(place,ivec2(gl_FragCoord.xy),0); if(P.a==0.) discard; vec3 v=P.xyz-L; float d=length(v); if(d>=reach) discard;
        vec3 e=v/max(d,1e-3); float c=dir.w>0.?max(0.,dot(dir.xyz,e)):1.; if(c<=0.) discard;
        vec3 a=normalize(abs(e.y)<.9?cross(e,vec3(0.,1.,0.)):vec3(1.,0.,0.)), b=cross(e,a); float seen=0.;
        for(int i=0;i<8;i++){ float t=float(i)*.785398, r=(i%2==0?.012:.026)*d; seen+=blocker(v+(a*cos(t)+b*sin(t))*r)>d-.02?.125:0.; }
        float x=d/reach, fall=pow(max(d,.35),-1.8)*pow(max(0.,1.-x*x*x*x),2.);
        o=mask*(.5*power*c*fall*seen); }` });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), light), flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), was = renderer.shadowMap.enabled, auto = renderer.autoClear;
  quad.frustumCulled = false;
  renderer.shadowMap.enabled = false; renderer.autoClear = false; renderer.setClearColor(0, 0);
  for (const s of sums) { renderer.setRenderTarget(s); renderer.clear(); }
  for (const e of emitters) for (const p of e.points) {
    cube.draw(p, e.reach, e.normal ? 0.12 : 0.45);
    u.power.value = e.power / e.points.length; u.reach.value = e.reach; u.dir.value.set(...(e.normal ?? [0, 0, 0]), e.normal ? 1 : 0); u.mask.value.set(0, 0, 0, 0).setComponent(e.group % 4, 1);
    renderer.setRenderTarget(sums[e.group < 4 ? 0 : 1]!); renderer.render(quad, flat);
  }
  const px = new Float32Array(4 * N), layers = Array.from({ length: LAYERS }, () => new Uint8Array(N)), peak = GROUPS.map(() => 0);
  for (const k of [0, 1]) {
    renderer.readRenderTargetPixels(sums[k]!, 0, 0, nx, nz, px);
    for (let g = 4 * k; g < Math.min(GROUPS.length, 4 * k + 4); g++) {
      let v: Float32Array<ArrayBuffer> = new Float32Array(N), known = Uint8Array.from(free);
      for (let i = 0; i < N; i++) { v[i] = px[4 * i + g - 4 * k]!; peak[g] = Math.max(peak[g]!, v[i]!); }
      // Hodnota se protáhne dvě buňky do zdí, aby dvojlineární čtení u fasády netmavlo.
      for (let pass = 0; pass < 2; pass++) {
        const w = Float32Array.from(v), known2 = Uint8Array.from(known);
        for (let j = 0, q = 0; j < nz; j++) for (let i = 0; i < nx; i++, q++) {
          if (known[q]) continue;
          let s = 0, n = 0;
          for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const I = i + a, J = j + b; if (I >= 0 && J >= 0 && I < nx && J < nz && known[J * nx + I]) { s += v[J * nx + I]!; n++; } }
          if (n) { w[q] = s / n; known2[q] = 1; }
        }
        v = w; known = known2;
      }
      for (let i = 0; i < N; i++) layers[g]![i] = encodeLight(v[i]!);
    }
  }
  for (let i = 0; i < N; i++) layers[FREE]![i] = free[i] ? 255 : 0;
  renderer.setRenderTarget(null); renderer.shadowMap.enabled = was; renderer.autoClear = auto;
  cube.dispose(); spots.dispose(); light.dispose(); for (const s of sums) s.dispose();
  const { body, tiles } = packLocal(layers, grid), blocked = seeds.filter(([k]) => !free[k]).length;
  return { body, info: { ...grid, tiles, of: Math.ceil(nx / 32) * Math.ceil(nz / 32), peak: peak.map((v) => Math.round(v * 1000) / 1000), max: LOCAL_MAX, anchor: ANCHOR, storeys: 1, sources: emitters.length, drift: Math.round(drift * 1000) / 1000, raw: body.length }, free: free.reduce((s, v) => s + v, 0), onRoutes: seeds.length, blocked };
}

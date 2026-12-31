import * as THREE from 'three';
import type { Rect } from './ground';
import { inside, type Ring } from './network';
import type { Paving } from './paving';
import atlas from './stoneAtlas.json';

/**
 * Upeče lože s kameny do čtvercových dlaždic textury (půdorys, světové metry).
 * Vozovka pak čte hotový obraz s mipmapami jako každou jinou texturu. Stejný
 * postup lze spustit na serveru: vstupem je seznam loží a atlas, výstupem obrázky.
 */
export const TILE = 16;
export const GUTTER = 0.5;
export const PIXELS = 1024;
export const MAX_TILES = 64;

export interface BakedPaving {
  texture: THREE.Texture; layer: number[]; origin: THREE.Vector2; cols: number; layers: number;
  ms: number; megabytes: number; triangles: number; dispose: () => void;
}

export function bakePaving(renderer: THREE.WebGLRenderer, paving: Paving, road: readonly Ring[], area: Rect, stones: THREE.Texture, anisotropy: number): BakedPaving {
  const t0 = performance.now();
  const cols = Math.ceil((area.x1 - area.x0) / TILE), rows = Math.ceil((area.z1 - area.z0) / TILE);
  if (cols * rows > MAX_TILES) throw new Error('Vozovka je větší než mřížka dlaždic');
  const layer: number[] = new Array<number>(MAX_TILES).fill(-1);
  let layers = 0;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    let hit = false;
    for (let x = -0.5; x <= TILE + 0.5 && !hit; x += 0.7) for (let z = -0.5; z <= TILE + 0.5 && !hit; z += 0.7)
      hit = inside(road, area.x0 + i * TILE + x, area.z0 + j * TILE + z);
    if (hit) layer[j * cols + i] = layers++;
  }

  // Každé lože je síť 2 × 2, aby se kresba na lichoběžníku nelámala po úhlopříčce.
  const pos: number[] = [], uv: number[] = [];
  const S = atlas.size;
  for (const s of paving.stones) {
    const c = atlas.kinds[s.kind][s.cell]!.q as number[][];
    let t = c;
    if (s.mirror) t = c.length === 3 ? [c[0]!, c[2]!, c[1]!] : [c[1]!, c[0]!, c[3]!, c[2]!];
    if (s.q.length === 3) {
      for (let i = 0; i < 3; i++) { pos.push(s.q[i]!.x, s.q[i]!.z); uv.push(t[i]![0]! / S, t[i]![1]! / S); }
      continue;
    }
    const at = (u: number, v: number) => {
      const w = [(1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v];
      let x = 0, z = 0, a = 0, b = 0;
      for (let i = 0; i < 4; i++) { x += s.q[i]!.x * w[i]!; z += s.q[i]!.z * w[i]!; a += t[i]![0]! * w[i]!; b += t[i]![1]! * w[i]!; }
      pos.push(x, z); uv.push(a / S, b / S);
    };
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      const [u0, u1, v0, v1] = [i / 2, (i + 1) / 2, j / 2, (j + 1) / 2];
      at(u0, v0); at(u1, v0); at(u1, v1);
      at(u0, v0); at(u1, v1); at(u0, v1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 2));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.boundingSphere = new THREE.Sphere(); // dvousložková poloha, kouli nelze spočítat
  const origin = { value: new THREE.Vector2() };
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: stones }, o: origin, size: { value: TILE + 2 * GUTTER } },
    vertexShader: 'uniform vec2 o; uniform float size; varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4((position.xy-o)/size*2.-1.,0.,1.); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main(){ vec4 c=texture2D(map,vUv); gl_FragColor=vec4(c.rgb,smoothstep(.12,.88,c.a)); }',
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
  });
  // Lože je jen tmavá spárová hmota bez kresby; tón je z nejtmavších míst dlažby z iterace 03.
  const bed = new THREE.ShaderMaterial({
    uniforms: { o: origin, size: { value: TILE + 2 * GUTTER } },
    vertexShader: 'uniform vec2 o; uniform float size; varying vec2 w; void main(){ w=o+(position.xy*.5+.5)*size; gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader: `varying vec2 w; float h(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
      float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
      void main(){ gl_FragColor=vec4(vec3(.040,.030,.020)*(.7+.35*n(w*3.)+.35*n(w*23.)),1.); }`,
    depthTest: false, depthWrite: false,
  });
  const scene = new THREE.Scene();
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bed);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 1;
  plate.frustumCulled = mesh.frustumCulled = false;
  scene.add(plate, mesh);
  const cam = new THREE.Camera();

  const rt = new THREE.WebGLArrayRenderTarget(PIXELS, PIXELS, layers, {
    colorSpace: THREE.SRGBColorSpace, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    generateMipmaps: true, depthBuffer: false, anisotropy,
  });
  const before = renderer.getRenderTarget();
  layer.forEach((l, k) => {
    if (l < 0) return;
    origin.value.set(area.x0 + (k % cols) * TILE - GUTTER, area.z0 + Math.floor(k / cols) * TILE - GUTTER);
    // Mipmapy se počítají pro celé pole najednou, proto až po poslední vrstvě.
    rt.texture.generateMipmaps = l === 0 || l === layers - 1;
    renderer.setRenderTarget(rt, l);
    renderer.render(scene, cam);
  });
  renderer.setRenderTarget(before);
  geo.dispose(); mat.dispose(); bed.dispose(); plate.geometry.dispose();
  return {
    texture: rt.texture, layer, origin: new THREE.Vector2(area.x0, area.z0), cols, layers,
    ms: performance.now() - t0, megabytes: (layers * PIXELS * PIXELS * 4 * 4) / 3 / 2 ** 20, triangles: pos.length / 6,
    dispose: () => rt.dispose(),
  };
}

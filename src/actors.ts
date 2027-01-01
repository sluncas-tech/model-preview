import * as THREE from 'three';
import { ACTOR_DAY, ACTOR_FS, ACTOR_GLSL, BLOB_FS, BLOB_GLSL, BLOB_SIZE, FLAT } from './mapa/actorShader';
import { car, pedestrian, STRIDE, type Model } from './mapa/models';
import { PER_ACTOR, pose, type Actor, type populate } from './mapa/traffic';

/** Tytéž objekty v plnohodnotné 3D scéně: reference, kde zakrývání řeší skutečné město. */
export class SceneActors {
  readonly group = new THREE.Group();
  private sets: { actors: Actor[]; car: boolean; buffer: THREE.InstancedInterleavedBuffer; f: Float32Array; u: Uint32Array; material: THREE.RawShaderMaterial }[] = [];
  private light = { uSunDir: { value: [...ACTOR_DAY.dir] }, uSunTone: { value: [...ACTOR_DAY.tone.sun] }, uSkyTone: { value: [...ACTOR_DAY.tone.sky] }, uGroundTone: { value: [...ACTOR_DAY.tone.ground] } };
  set lighting(l: typeof ACTOR_DAY) { this.light.uSunDir.value = [...l.dir]; this.light.uSunTone.value = [...l.tone.sun]; this.light.uSkyTone.value = [...l.tone.sky]; this.light.uGroundTone.value = [...l.tone.ground]; }
  constructor(list: ReturnType<typeof populate>) {
    this.add(pedestrian(), list.people, false);
    this.add(car(), list.cars, true);
  }
  private add(m: Model, actors: Actor[], isCar: boolean): void {
    if (!actors.length) return;
    const f = new Float32Array(actors.length * PER_ACTOR), buffer = new THREE.InstancedInterleavedBuffer(f, PER_ACTOR, 1);
    buffer.setUsage(THREE.DynamicDrawUsage);
    const bytes = new THREE.InstancedInterleavedBuffer(new Uint8Array(f.buffer), PER_ACTOR * 4, 1);
    bytes.setUsage(THREE.DynamicDrawUsage);
    const own = new THREE.InterleavedBuffer(m.data, STRIDE);
    const instanced = (g: THREE.InstancedBufferGeometry) => {
      g.setAttribute('iPos', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
      g.setAttribute('iDir', new THREE.InterleavedBufferAttribute(buffer, 4, 4));
      g.instanceCount = actors.length;
    };
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('aPos', new THREE.InterleavedBufferAttribute(own, 3, 0));
    g.setAttribute('aNor', new THREE.InterleavedBufferAttribute(own, 3, 3));
    g.setAttribute('aKind', new THREE.InterleavedBufferAttribute(own, 2, 6));
    instanced(g);
    g.setDrawRange(0, m.vertices); // geometrie nemá atribut „position“, z něhož by three.js počet odvodil
    ['iA', 'iB', 'iC'].forEach((n, k) => g.setAttribute(n, new THREE.InterleavedBufferAttribute(bytes, 4, 32 + 4 * k, true)));
    const head = 'precision highp float; precision highp int; uniform mat4 projectionMatrix, viewMatrix;\n';
    const material = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: { uFlat: { value: isCar ? FLAT.car : 0 }, ...this.light }, vertexShader: `${head}${ACTOR_GLSL}void main(){ gl_Position=projectionMatrix*viewMatrix*vec4(actor(),1.); }`, fragmentShader: ACTOR_FS });
    const mesh = new THREE.Mesh(g, material);
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('aCorner', new THREE.BufferAttribute(new Float32Array([-1, -1, -1, 1, 1, 1, -1, -1, 1, 1, 1, -1]), 2));
    instanced(quad);
    quad.setDrawRange(0, 6);
    const blob = new THREE.Mesh(quad, new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, uniforms: { uBlob: { value: new THREE.Vector2(...BLOB_SIZE[isCar ? 'vuz' : 'chodec']) } }, vertexShader: `${head}${BLOB_GLSL}void main(){ gl_Position=projectionMatrix*viewMatrix*vec4(blob(),1.); }`, fragmentShader: BLOB_FS }));
    for (const q of [blob, mesh]) { q.frustumCulled = false; this.group.add(q); }
    this.sets.push({ actors, car: isCar, buffer, f, u: new Uint32Array(f.buffer), material });
    this.bytes.push(bytes);
  }
  private bytes: THREE.InstancedInterleavedBuffer[] = [];
  update(t: number): void {
    for (const s of this.sets) { s.actors.forEach((a, i) => pose(a, s.car, t, s.f, s.u, i * PER_ACTOR)); s.buffer.needsUpdate = true; }
    for (const b of this.bytes) b.needsUpdate = true;
  }
  set mask(on: boolean) { for (const s of this.sets) s.material.uniforms.uFlat!.value = (s.car ? FLAT.car : 0) | (on ? FLAT.mask : 0); this.group.children.forEach((c, i) => { if (i % 2 === 0) c.visible = !on; }); }
  dispose(): void { this.group.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } }); }
}

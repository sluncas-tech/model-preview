import * as THREE from 'three';
import type { Source } from './builder';
import { GROUPS, LIGHT_MAX, GLOW_MAX, type LampSource } from './mapa/lamps';
import { project } from './mapa/grid';
import type { StreetModel } from './scene';

/** Světelná vlastnost jedné svítící plochy. */
export interface Emitter extends LampSource { /** Body, ze kterých se svítí; víc bodů dá měkčí stín. */ points: THREE.Vector3[]; /** Jas plochy v lineárním světle. */ glow: number; /** Střed záře, když leží jinde než bod světla. */ bulb?: THREE.Vector3; source: Source | null }
const hash = (x: number, y: number, z: number) => { const s = Math.sin(Math.round(x * 20) * 12.9898 + Math.round(y * 20) * 78.233 + Math.round(z * 20) * 37.719) * 43758.5453; return s - Math.floor(s); };

/**
 * Z ploch generátoru udělá zdroje a rozdělí je do skupin. Závisí jen na scéně, proto je vždy stejné.
 * `late` je dům s neonem: i jeho výloha, dveře a lucerna patří k večerním podnikům.
 */
export function planLamps(m: StreetModel, late: number): Emitter[] {
  const out: Emitter[] = [], warm = [...m.lampPositions];
  const add = (e: Omit<Emitter, 'id' | 'position'>) => { const p = e.points.reduce((a, q) => a.add(q), new THREE.Vector3()).divideScalar(e.points.length); out.push({ ...e, id: out.length + 1, position: [p.x, p.y, p.z] }); };
  for (const s of m.group.userData.sources as Source[]) {
    const c = s.centre, n = s.normal, r = hash(c.x, c.y, c.z), area = s.size[0] * s.size[1], building = s.tag;
    if (s.kind === 'výloha') {
      const side = new THREE.Vector3(n.z, 0, -n.x), at = (k: number) => c.clone().addScaledVector(n, 0.5).addScaledVector(side, k * s.size[0] * 0.33);
      add({ kind: 'výloha', group: building === late ? 3 : 0, points: [at(-1), at(0), at(1)], normal: [n.x, n.y, n.z], power: 3.4 * area, reach: 9, building, halo: 0, glow: 0, source: s });
    } else if (s.kind === 'okno') {
      const group = s.venue === 'obchod' ? (building === late ? 3 : 0) : s.venue === 'podnik' ? 3 : s.venue === 'kostel' ? 4 : r < 0.35 ? 0 : r < 0.75 ? 1 : 4;
      const bright = (s.venue === 'kostel' ? 0.55 : 1) * (0.7 + 0.5 * hash(c.z, c.x, c.y));
      add({ kind: 'okno', group, points: [c.clone().addScaledVector(n, 0.55)], normal: [n.x, n.y, n.z], power: 2.6 * area * bright, reach: 7, building, halo: 0, glow: 2.6 * bright, source: s });
    } else if (s.size[0] > 1) {
      add({ kind: 'hodiny', group: 2, points: [c.clone().addScaledVector(n, 0.5)], normal: [n.x, n.y, n.z], power: 2, reach: 5, building, halo: 0, glow: 1.3, source: s });
    } else if (s.size[0] < 0.08) {
      add({ kind: 'svíčka', group: 3, points: [c.clone().add(new THREE.Vector3(0, 0.12, 0))], normal: null, power: 0.5, reach: 2.5, building, halo: 0.22, glow: 3, source: s, bulb: c });
    } else {
      // Místo pro bodové světlo určuje generátor tak, aby ho nestínila vlastní konstrukce.
      const k = warm.reduce((b, p, i) => (p.distanceTo(c) < warm[b]!.distanceTo(c) ? i : b), 0), street = !building;
      add({ kind: street ? 'lampa' : 'lucerna', group: s.venue === 'podnik' || (building && building === late) ? 3 : 2, points: [warm[k]!.clone()], normal: null, power: street ? 28 : 15, reach: street ? 15 : 10, building, halo: street ? 1.5 : 0.95, glow: 4.5, source: s, bulb: c });
    }
  }
  return out;
}

export interface NeonSign { /** Levý horní roh a hrany doprava a dolů plochy i s okrajem pro záři, v metrech. */ corner: number[]; right: number[]; up: number[]; size: [number, number]; pixels: Uint8Array<ArrayBuffer>; text: string; building: number }
/** Z nápisu jednoho podniku udělá neon: písmena z textury cedule a rozostřená záře. Scéna se nemění. Když čtvrť nemá trattorii, vezme obchod. */
export function planNeon(m: StreetModel, seen: (p: THREE.Vector3) => boolean): NeonSign | null {
  const signs: THREE.Mesh[] = [];
  m.group.traverse((o) => { if (o instanceof THREE.Mesh && o.name === 'sign' && (o.geometry as THREE.PlaneGeometry).parameters.height === 0.5) signs.push(o); });
  // Přednost má trattoria, pak obchod s výlohou, pak blízkost náměstí.
  const shops = new Set((m.group.userData.sources as Source[]).filter((q) => q.kind === 'výloha').map((q) => q.tag)), p0 = new THREE.Vector3();
  const rank = (o: THREE.Mesh) => (o.userData.venue === 'podnik' ? 0 : shops.has((o.userData.runs as [number, number][])[0]![1]) ? 100 : 200) + p0.setFromMatrixPosition(o.matrixWorld).distanceTo(m.centre) / 10;
  signs.sort((a, b) => rank(a) - rank(b));
  for (const o of signs) {
    const g = (o.geometry as THREE.PlaneGeometry).parameters, P = 72, PAD = 0.55, w = Math.round((g.width + 2 * PAD) * P), h = Math.round((g.height + 2 * PAD) * P);
    const n = new THREE.Vector3(0, 0, 1).transformDirection(o.matrixWorld), c = new THREE.Vector3().applyMatrix4(o.matrixWorld);
    if (n.x + n.y + n.z < 0.3 || !seen(c)) continue;
    // Maska písma: krytí nátěru, u cedule s podkladem vzdálenost od jeho barvy.
    const art = ((o.material as THREE.MeshStandardMaterial).map!).image as HTMLCanvasElement, tube = document.createElement('canvas'); tube.width = art.width; tube.height = art.height;
    const ink = tube.getContext('2d')!; ink.drawImage(art, 0, 0);
    const im = ink.getImageData(0, 0, art.width, art.height), px = im.data, far0 = (i: number) => Math.hypot(px[i]! - bg[0]!, px[i + 1]! - bg[1]!, px[i + 2]! - bg[2]!), bg = [...px.slice(0, 4)];
    if (bg[3]! > 200) { let top = 1; for (let i = 0; i < px.length; i += 4) top = Math.max(top, far0(i)); for (let i = 0; i < px.length; i += 4) px[i + 3] = 255 * Math.min(1, Math.max(0, (far0(i) / top - 0.25) * 1.6)); }
    ink.putImageData(im, 0, 0);
    const draw = (blur: number) => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const q = cv.getContext('2d')!; if (blur) q.filter = `blur(${blur}px)`; q.drawImage(tube, PAD * P, PAD * P, g.width * P, g.height * P); return q.getImageData(0, 0, w, h).data; };
    const core = draw(0.6), near = draw(6), far = draw(20), pixels = new Uint8Array(2 * w * h);
    for (let i = 0; i < w * h; i++) { pixels[2 * i] = core[4 * i + 3]!; pixels[2 * i + 1] = Math.min(255, near[4 * i + 3]! * 0.8 + far[4 * i + 3]! * 1.1); }
    const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(o.matrixWorld), a = at(-g.width / 2 - PAD, g.height / 2 + PAD, 0.04), b = at(g.width / 2 + PAD, g.height / 2 + PAD, 0.04), d = at(-g.width / 2 - PAD, -g.height / 2 - PAD, 0.04);
    return { corner: a.toArray(), right: b.sub(a).toArray(), up: d.sub(a).toArray(), size: [w, h], pixels, text: m.district?.buildings?.find((q) => q.id === (o.userData.runs as [number, number][])[0]![1])?.name ?? '', building: (o.userData.runs as [number, number][])[0]![1] };
  }
  return null;
}
export function neonLamp(n: NeonSign, id: number): Emitter {
  const a = new THREE.Vector3(...n.corner), r = new THREE.Vector3(...n.right), u = new THREE.Vector3(...n.up), out = r.clone().cross(u).normalize().negate(), at = (k: number) => a.clone().addScaledVector(r, k).addScaledVector(u, 0.5).addScaledVector(out, 0.45), p = at(0.5);
  return { id, kind: 'neon', group: 3, points: [at(0.25), at(0.5), at(0.75)], position: [p.x, p.y, p.z], normal: [out.x, out.y, out.z], power: 7, reach: 7, building: n.building, halo: 0, glow: 0, source: null };
}

/** Všechny neprůhledné trojúhelníky scény v jednom poli, aby šly rychle vybrat ty v dosahu zdroje. */
export function soup(group: THREE.Group, glass = false): { pos: Float32Array; box: Float32Array } {
  const meshes: THREE.Mesh[] = [];
  group.traverse((o) => { if (o instanceof THREE.Mesh && (glass || !(o.material as THREE.Material).transparent) && o.name !== 'bulb') meshes.push(o); });
  const parts = meshes.map((m) => { const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry; return { a: g.attributes.position as THREE.BufferAttribute, w: m.matrixWorld }; });
  const n = parts.reduce((s, p) => s + p.a.count, 0), pos = new Float32Array(3 * n), box = new Float32Array((6 * n) / 3), v = new THREE.Vector3();
  let o = 0;
  for (const p of parts) for (let i = 0; i < p.a.count; i++) { v.fromBufferAttribute(p.a, i).applyMatrix4(p.w); pos[o++] = v.x; pos[o++] = v.y; pos[o++] = v.z; }
  for (let t = 0; t < n / 3; t++) for (let c = 0; c < 3; c++) { const a = pos[9 * t + c]!, b = pos[9 * t + 3 + c]!, d = pos[9 * t + 6 + c]!; box[6 * t + c] = Math.min(a, b, d); box[6 * t + 3 + c] = Math.max(a, b, d); }
  return { pos, box };
}
/** Osvit zboží a stěn uvnitř výlohy. */
const INSIDE = 2.6;
const FACE = 512;
/** Šest směrů krychle kolem zdroje: osa, nahoru. */
const FACES = [[1, 0, 0, 0, 1, 0], [-1, 0, 0, 0, 1, 0], [0, 1, 0, 0, 0, 1], [0, -1, 0, 0, 0, 1], [0, 0, 1, 0, 1, 0], [0, 0, -1, 0, 1, 0]] as const;
const FLOAT = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, samples: 0, colorSpace: THREE.NoColorSpace, generateMipmaps: false } as const;
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
quad.frustumCulled = false;

/** Nejbližší překážka od zdroje ve směru v; čte krychlovou mapu z `obstacles`. */
export const BLOCKER_GLSL = `uniform sampler2D cube; uniform vec3 axis[6]; uniform vec3 over[6];
      float blocker(vec3 v){ vec3 a=abs(v); int k=a.x>=a.y&&a.x>=a.z?(v.x>0.?0:1):a.y>=a.z?(v.y>0.?2:3):(v.z>0.?4:5);
        vec3 f=axis[k], t=over[k], r=cross(f,t); float d=dot(v,f); vec2 q=clamp(vec2(dot(v,r),dot(v,t))/d*.5+.5,.5/${FACE}.,1.-.5/${FACE}.);
        float b=texture(cube,(q+vec2(float(k%3),float(k/3)))/vec2(3.,2.)).r; return b==0.?1e9:b; }`;
/** Krychlová mapa vzdáleností ze všech překážek v dosahu zdroje. Kreslí se znovu pro každý bod zdroje. */
export function obstacles(renderer: THREE.WebGLRenderer, model: StreetModel) {
  const all = soup(model.group), pick = new Float32Array(all.pos.length), geometry = new THREE.BufferGeometry(), attribute = new THREE.BufferAttribute(pick, 3);
  attribute.setUsage(THREE.DynamicDrawUsage); geometry.setAttribute('position', attribute);
  const eye = new THREE.PerspectiveCamera(90, 1, 0.02, 20), L = { value: new THREE.Vector3() }, skip = { value: 0.45 };
  const far = new THREE.Mesh(geometry, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, toneMapped: false, side: THREE.DoubleSide, uniforms: { L, skip }, vertexShader: 'out vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*viewMatrix*vec4(position,1.); }', fragmentShader: 'precision highp float; uniform vec3 L; uniform float skip; in vec3 vP; out vec4 o; void main(){ float d=distance(vP,L); if(d<skip) discard; o=vec4(d); }' }));
  far.frustumCulled = false;
  const cube = new THREE.WebGLRenderTarget(3 * FACE, 2 * FACE, { ...FLOAT, format: THREE.RedFormat, type: THREE.FloatType });
  return {
    L, uniforms: { cube: { value: cube.texture }, axis: { value: FACES.map((f) => new THREE.Vector3(f[0], f[1], f[2])) }, over: { value: FACES.map((f) => new THREE.Vector3(f[3], f[4], f[5])) } },
    /** Bližší překážky než `near` jsou vlastní konstrukce zdroje a nestíní. */
    draw(p: THREE.Vector3, r: number, near: number): void {
      let n = 0;
      for (let t = 0, b = all.box; 6 * t < b.length; t++) {
        const i = 6 * t;
        if (b[i]! > p.x + r || b[i + 3]! < p.x - r || b[i + 1]! > p.y + r || b[i + 4]! < p.y - r || b[i + 2]! > p.z + r || b[i + 5]! < p.z - r) continue;
        pick.set(all.pos.subarray(9 * t, 9 * t + 9), n); n += 9;
      }
      attribute.clearUpdateRanges(); attribute.addUpdateRange(0, n); attribute.needsUpdate = true;
      geometry.setDrawRange(0, n / 3);
      L.value.copy(p); skip.value = near; eye.far = r + 1; eye.updateProjectionMatrix();
      renderer.setRenderTarget(cube); renderer.setScissorTest(false); cube.viewport.set(0, 0, 3 * FACE, 2 * FACE); cube.scissorTest = false; renderer.setRenderTarget(cube); renderer.clear();
      FACES.forEach((f, k) => {
        cube.viewport.set((k % 3) * FACE, Math.floor(k / 3) * FACE, FACE, FACE);
        renderer.setRenderTarget(cube);
        eye.position.copy(p); eye.up.set(f[3], f[4], f[5]); eye.lookAt(p.x + f[0], p.y + f[1], p.z + f[2]); eye.updateMatrixWorld();
        renderer.render(far, eye);
      });
    },
    dispose(): void { cube.dispose(); geometry.dispose(); },
  };
}

/**
 * Osvit celého města umělým světlem. Počítá se ve čtyřech dílech v plném rozlišení
 * obrazu a ukládá se průměr 2 × 2 pixelů, aby úzké hrany nezubatěly. Pro každý bod zdroje
 * vznikne krychlová mapa vzdáleností ze všech překážek v dosahu a z ní světlo na
 * každém viditelném povrchu: vzdálenost, natočení a zákryt. Skupiny se sčítají zvlášť.
 */
export function bakeLight(renderer: THREE.WebGLRenderer, model: StreetModel, emitters: readonly Emitter[], origin: readonly [number, number], size: readonly [number, number], surface: (target: THREE.WebGLRenderTarget, materials: THREE.Material[], x: number, y: number) => void): { four: Uint8Array; fifth: Uint8Array; w: number; h: number; maps: number } {
  const w = size[0] >> 1, h = size[1] >> 1, K = { glslVersion: THREE.GLSL3, toneMapped: false } as const;
  const place = new THREE.WebGLRenderTarget(w, h, { ...FLOAT, type: THREE.FloatType }), face = new THREE.WebGLRenderTarget(w, h, { ...FLOAT, type: THREE.HalfFloatType });
  const gVS = 'out vec3 vP; out vec3 vN; void main(){ vec4 q=modelMatrix*vec4(position,1.); vP=q.xyz; vN=mat3(modelMatrix)*normal; gl_Position=projectionMatrix*viewMatrix*q; }';
  const three = (fragment: string) => ([[THREE.FrontSide, 0], [THREE.DoubleSide, 1], [THREE.DoubleSide, 0]] as const).map(([side, flip]) => new THREE.ShaderMaterial({ ...K, side, vertexShader: gVS, fragmentShader: `precision highp float; in vec3 vP; in vec3 vN; out vec4 o; void main(){ vec3 n=normalize(vN); ${flip ? 'if(!gl_FrontFacing) n=-n;' : ''} ${fragment} }` }));
  // Čtvrtý materiál je vnitřek výloh: svítí v něm vlastní světlo, zdroj před sklem míří ven.
  const spot = three('o=vec4(vP,1.);');
  const where = [...spot, new THREE.ShaderMaterial({ ...K, side: THREE.DoubleSide, vertexShader: gVS, fragmentShader: 'precision highp float; in vec3 vP; out vec4 o; void main(){ o=vec4(vP,2.); }' })], turn = three('o=vec4(n,1.);');

  const cube = obstacles(renderer, model), { L } = cube;
  const sums = [0, 1].map(() => new THREE.WebGLRenderTarget(w, h, { ...FLOAT, type: THREE.HalfFloatType, depthBuffer: false }));
  const u = { L, place: { value: place.texture }, face: { value: face.texture }, ...cube.uniforms, dir: { value: new THREE.Vector4() }, power: { value: 0 }, reach: { value: 1 }, mask: { value: new THREE.Vector4() }, room: { value: new THREE.Vector4() } };
  const light = new THREE.ShaderMaterial({ ...K, uniforms: u, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, vertexShader: 'void main(){ gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader: `precision highp float; uniform sampler2D place,face; uniform vec3 L; uniform vec4 dir; uniform float power,reach; uniform vec4 mask; uniform vec4 room; out vec4 o;
      ${BLOCKER_GLSL}
      void main(){ ivec2 q=ivec2(gl_FragCoord.xy); vec4 P=texelFetch(place,q,0); if(P.a==0.) discard; vec3 n=texelFetch(face,q,0).xyz, v=P.xyz-L; float d=length(v); if(d>=reach) discard;
        // Vnitřek výlohy osvětluje jen ona sama, a to rovnoměrně.
        if(P.a>1.5){ if(d>3.5||abs(dot(v,room.xyz))>room.w) discard; o=mask*${INSIDE.toFixed(2)}; return; }
        vec3 e=v/max(d,1e-3); float c=max(0.,-dot(n,e)); if(dir.w>0.) c*=max(0.,dot(dir.xyz,e)); if(c<=0.) discard;
        // Posun po normále a proti směru světla; měkkost ze čtyř směrů kolem paprsku.
        vec3 s=v+n*(.03+.012*d)-e*.03, a=normalize(abs(e.y)<.9?cross(e,vec3(0.,1.,0.)):vec3(1.,0.,0.)), b=cross(e,a); float m=length(s), seen=0.;
        for(int i=0;i<8;i++){ float t=float(i)*.785398, r=(i%2==0?.012:.026)*m; seen+=blocker(s+(a*cos(t)+b*sin(t))*r)>m-.02?.125:0.; }
        float x=d/reach, fall=pow(max(d,.35),-1.8)*pow(max(0.,1.-x*x*x*x),2.);
        o=mask*(power*c*fall*seen); }` });
  const was = renderer.shadowMap.enabled, auto = renderer.autoClear;
  renderer.shadowMap.enabled = false; renderer.autoClear = false;
  renderer.setClearColor(0, 0);
  const hw = w >> 1, hh = h >> 1, bytes = new THREE.WebGLRenderTarget(hw, hh, { ...FLOAT, depthBuffer: false }), px = new Uint8Array(4 * hw * hh);
  let maps = 0;
  const four = new Uint8Array(4 * w * h), fifth = new Uint8Array(w * h);
  for (const [X, Y] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
  surface(place, where, X * w, Y * h); surface(face, turn, X * w, Y * h);
  for (const s of sums) { s.scissorTest = false; renderer.setRenderTarget(s); renderer.setClearColor(0, 0); renderer.clear(); }
  quad.material = light;
  for (const e of emitters) for (const [k, p] of e.points.entries()) {
    const r = e.reach, wide = e.kind === 'výloha' && k === 1;
    // Jen výřez obrazu, kam zdroj dosáhne: koule v metrech je v průmětu kruh.
    const [a, c] = project(p.x, p.y, p.z), R = r * 44.1 + 3, x = a + origin[0] - X * w, y = h - (c + origin[1] - Y * h);
    const x0 = Math.max(0, Math.floor(x - R)), y0 = Math.max(0, Math.floor(y - R)), x1 = Math.min(w, Math.ceil(x + R)), y1 = Math.min(h, Math.ceil(y + R));
    if (x1 <= x0 || y1 <= y0) continue;
    cube.draw(p, r, e.normal ? 0.12 : 0.45);
    maps++;
    const out = sums[e.group < 4 ? 0 : 1]!;
    out.scissor.set(x0, y0, x1 - x0, y1 - y0); out.scissorTest = true;
    u.power.value = e.power / e.points.length; u.reach.value = r; u.dir.value.set(...(e.normal ?? [0, 0, 0]), e.normal ? 1 : 0); u.mask.value.set(0, 0, 0, 0).setComponent(e.group % 4, 1);
    u.room.value.set(wide ? e.normal![2] : 0, 0, wide ? -e.normal![0] : 0, wide ? e.source!.size[0] / 2 + 0.25 : -1);
    renderer.setRenderTarget(out); renderer.render(quad, flat);
  }
  // Převod na 8 bitů: průměr 2 × 2 v lineárním světle, odmocnina rozloží kroky rovnoměrněji pro oko.
  for (const k of [0, 1]) {
    quad.material = new THREE.ShaderMaterial({ ...K, depthTest: false, depthWrite: false, uniforms: { t: { value: sums[k]!.texture } }, vertexShader: 'void main(){ gl_Position=vec4(position.xy,0.,1.); }', fragmentShader: `precision highp float; uniform sampler2D t; out vec4 o; void main(){ ivec2 q=2*ivec2(gl_FragCoord.xy); o=sqrt(clamp((texelFetch(t,q,0)+texelFetch(t,q+ivec2(1,0),0)+texelFetch(t,q+ivec2(0,1),0)+texelFetch(t,q+ivec2(1,1),0))/${(4 * LIGHT_MAX).toFixed(1)},0.,1.)); }`, blending: THREE.NoBlending });
    renderer.setRenderTarget(bytes); renderer.clear(); renderer.render(quad, flat);
    renderer.readRenderTargetPixels(bytes, 0, 0, hw, hh, px);
    for (let r = 0; r < hh; r++) for (let c = 0, i = (hh - 1 - r) * hw * 4, q = (Y * hh + r) * w + X * hw; c < hw; c++, i += 4, q++) { if (k) fifth[q] = px[i]!; else for (let d = 0; d < 4; d++) four[4 * q + d] = px[i + d]!; }
  }
  }
  renderer.setRenderTarget(null); renderer.shadowMap.enabled = was; renderer.autoClear = auto;
  for (const t of [place, face, cube, bytes, ...sums]) t.dispose();
  return { four, fifth, w, h, maps };
}

/** Vrcholům svítících ploch připíše skupinu, sílu a výšku ve zdroji; ostatní mají nulu. */
export function markGlow(model: StreetModel, emitters: readonly Emitter[]): void {
  const by = new Map(emitters.filter((e) => e.source).map((e) => [e.source!.id, e]));
  model.group.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const p = o.geometry.attributes.position as THREE.BufferAttribute, runs = (o.userData.lit ?? []) as [number, number][], a = new Float32Array(3 * p.count);
    runs.forEach(([from, id], k) => {
      const e = by.get(id);
      if (!e || !e.glow) return;
      for (let i = from; i < (runs[k + 1]?.[0] ?? p.count); i++) { a[3 * i] = e.group; a[3 * i + 1] = Math.sqrt(Math.min(1, e.glow / GLOW_MAX)); a[3 * i + 2] = (p.getY(i) - e.source!.centre.y) / Math.max(0.1, e.source!.size[1]); }
    });
    o.geometry.setAttribute('glow', new THREE.BufferAttribute(a, 3));
  });
}
if (GROUPS.length !== 5) throw new Error('Formát dlaždic počítá s pěti skupinami.');

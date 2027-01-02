import type { Painter, Tile } from './draw.ts';
import { program, uniforms } from './gl.ts';
import { TILE, type Manifest, type TileId } from './grid.ts';
import { DECODE_GLSL } from './normals.ts';
import { States } from './states.ts';
import { shadowDir, sunAt, toneAt, type Tone } from './sun.ts';
import type { GpuTimer } from './timer.ts';
import { inflate } from './unpacker.ts';

type V3 = readonly [number, number, number];
const CAST_VS = `in vec3 aPos; uniform float uStep; uniform mat4 uSun; void main(){ gl_Position=uSun*vec4(aPos*uStep,1.); gl_Position.xyz=gl_Position.xyz*2.-1.; }`;
const CAST_FS = `precision lowp float; void main(){}`;
const FULL_VS = `void main(){ gl_Position=vec4(vec2(gl_VertexID&1,gl_VertexID>>1)*4.-1.,0.,1.); }`;
/**
 * Světlo jednoho pixelu dlaždice: poloha ve světě z hloubky, orientace z normály,
 * viditelnost slunce z mapy stínů. Tři stavy jdou do R, G, B; A je podíl oblohy.
 */
const LIGHT_FS = `precision highp float; precision highp int; precision highp sampler2DShadow; precision highp usampler2D;
uniform usampler2D deep; uniform sampler2D face; uniform sampler2DShadow sun0; uniform sampler2DShadow sun1; uniform sampler2DShadow sun2;
uniform mat4 uSun[3]; uniform vec3 uDir[3]; uniform vec3 uTexel[3]; uniform ivec3 uUse; uniform vec3 uTile; uniform vec2 uRange; uniform bool uShadow; uniform vec2 uOrigin; out vec4 o;
${DECODE_GLSL}
float seen(sampler2DShadow s,mat4 m,vec3 p){ vec3 q=(m*vec4(p,1.)).xyz; float d=.7/float(textureSize(s,0).x);
  return .25*(texture(s,q+vec3(-d,-d,0.))+texture(s,q+vec3(d,-d,0.))+texture(s,q+vec3(-d,d,0.))+texture(s,q+vec3(d,d,0.))); }
/* Posun po normále překlene hrubost mapy i rozdíl mezi skutečnou a zjednodušenou střechou. */
#define STATE(I,S,C) if(uUse[I]==1){ float l=dot(n,uDir[I]); if(l>0.&&uShadow) l*=seen(S,uSun[I],p+n*(.07+1.6*uTexel[I].x*sqrt(1.-l*l))+uDir[I]*.05); o.C=max(l,0.); }
void main(){ ivec2 q=ivec2(gl_FragCoord.xy); uint v=texelFetch(deep,q,0).r; o=vec4(0.,0.,0.,1.); if(v==0u) return;
  float d=uRange.x+float(v-1u)/65534.*(uRange.y-uRange.x);
  vec2 w=(uTile.xy+gl_FragCoord.xy)*uTile.z-uOrigin; vec3 n=facing(texelFetch(face,q,0).rg);
  float a=w.x/31.17691453623979, s=(d*1.7320508075688772+w.y/36.)/1.5;
  vec3 p=vec3((s+a)*.5,s*.5-w.y/36.,(s-a)*.5);
  STATE(0,sun0,r) STATE(1,sun1,g) STATE(2,sun2,b) o.a=.5*n.y+.5; }`;
interface Map { tex: WebGLTexture; fbo: WebGLFramebuffer; matrix: Float32Array; dir: V3; texel: V3 }
export interface SunStats { stavu: number; mapCpuMs: number[]; mapGpuMs: number[]; dlazdic: number; stavMs: number[]; prekladMs: number; geometrieMs: number; prvniStavMs: number }

/** Matice ze světa do <0, 1>³ mapy stínů; výřez těsně obepíná vrhače ve směru slunce. */
export function sunMatrix(dir: V3, box: readonly (readonly [number, number])[], size: number): { matrix: Float32Array; texel: V3 } {
  const l = Math.hypot(dir[0], dir[2]) || 1, right: V3 = [dir[2] / l, 0, -dir[0] / l];
  const up: V3 = [dir[1] * right[2] - dir[2] * right[1], dir[2] * right[0] - dir[0] * right[2], dir[0] * right[1] - dir[1] * right[0]];
  const axes = [right, up, [-dir[0], -dir[1], -dir[2]] as V3], m = new Float32Array(16), texel = [0, 0, 0];
  axes.forEach((a, r) => {
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < 8; k++) { const v = a[0] * box[0]![k & 1]! + a[1] * box[1]![(k >> 1) & 1]! + a[2] * box[2]![k >> 2]!; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    lo -= 0.5; hi += 0.5;
    const s = 1 / (hi - lo);
    m[r] = a[0] * s; m[4 + r] = a[1] * s; m[8 + r] = a[2] * s; m[12 + r] = -lo * s;
    texel[r] = (hi - lo) / size;
  });
  m[15] = 1;
  return { matrix: m, texel: [Math.max(texel[0]!, texel[1]!), texel[1]!, texel[2]!] };
}

/**
 * Sluneční světlo nad upečeným městem. Nový stav: jednou mapa stínů z pomocné
 * geometrie, pak po několika dlaždicích za snímek přepočet jejich textury světla.
 * Běžný snímek z ní už jen čte, na počtu stavů ani na stínech nezávisí.
 */
export class Sunlight {
  readonly states = new States();
  hour = 15; rate = 0;
  /** Vypnuté stíny: plochy se dál světlí podle natočení ke slunci. */
  private shadow = true;
  /** Zastavený přepočet: stíny zůstanou, kde jsou, tónování běží dál. */
  hold = false;
  /** Kolik dlaždic se smí přepočítat v jednom snímku. */
  budget = 3;
  stats!: SunStats;
  fetchMode: RequestCache = 'default';
  bytes = 0; requests = 0;
  private size: number;
  get resolution(): number { return this.size; }
  private gl: WebGL2RenderingContext;
  private m: Manifest;
  private base: string;
  private changed: () => void;
  private cast!: { p: WebGLProgram; u: Record<'uStep' | 'uSun', WebGLUniformLocation | null> };
  private light!: { p: WebGLProgram; u: Record<'deep' | 'face' | 'sun0' | 'sun1' | 'sun2' | 'uSun' | 'uDir' | 'uTexel' | 'uUse' | 'uTile' | 'uRange' | 'uShadow' | 'uOrigin', WebGLUniformLocation | null> };
  private empty: WebGLVertexArrayObject | null = null;
  private maps: Map[] = [];
  private target: WebGLFramebuffer | null = null;
  private mesh: { vao: WebGLVertexArrayObject; buffers: WebGLBuffer[]; count: number; type: number; bytes: number } | null = null;
  private loading = false;
  /** Cena překladu se zaznamená jen při prvním zapnutí. */
  compiled = false;
  private last = 0; private asked = 0;
  private timer: GpuTimer | null;
  /** Co se dělo v posledním snímku; měření podle toho třídí snímky. */
  did = { map: false, tiles: 0 };
  tone: Tone = toneAt(90);
  dir: V3 = [0, 1, 0];
  altitude = 90;
  constructor(gl: WebGL2RenderingContext, m: Manifest, base: string, size: number, timer: GpuTimer | null, changed: () => void) {
    this.gl = gl; this.m = m; this.base = base; this.size = size; this.timer = timer; this.changed = changed;
    this.clearStats();
  }
  clearStats(): void { const s = this.stats; this.stats = { stavu: 0, mapCpuMs: [], mapGpuMs: [], dlazdic: 0, stavMs: [], prekladMs: s?.prekladMs ?? 0, geometrieMs: s?.geometrieMs ?? 0, prvniStavMs: s?.prvniStavMs ?? 0 }; }
  /** Při zapnutí a po obnově kontextu: programy, mapy stínů a znovu i geometrie. */
  init(): void {
    const gl = this.gl, t = performance.now(), a = program(gl, CAST_VS, CAST_FS, ['aPos']), b = program(gl, FULL_VS, LIGHT_FS);
    this.cast = { p: a, u: uniforms(gl, a, ['uStep', 'uSun']) };
    const names = ['deep', 'face', 'sun0', 'sun1', 'sun2', 'uSun', 'uDir', 'uTexel', 'uUse', 'uTile', 'uRange', 'uShadow', 'uOrigin'] as const;
    this.light = { p: b, u: uniforms(gl, b, names) };
    gl.useProgram(b);
    gl.uniform1i(this.light.u.deep, 0); gl.uniform1i(this.light.u.face, 1);
    gl.uniform1i(this.light.u.sun0, 2); gl.uniform1i(this.light.u.sun1, 3); gl.uniform1i(this.light.u.sun2, 4);
    if (!this.compiled) this.stats.prekladMs += performance.now() - t;
    this.compiled = true;
    this.empty = gl.createVertexArray();
    this.target = gl.createFramebuffer();
    this.maps = [0, 1, 2].map(() => {
      const tex = gl.createTexture()!, fbo = gl.createFramebuffer()!;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT16, this.size, this.size);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
      gl.drawBuffers([gl.NONE]);
      return { tex, fbo, matrix: new Float32Array(16), dir: [0, 1, 0] as V3, texel: [0, 0, 0] as V3 };
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.mesh = null; this.loading = false; this.asked = performance.now();
    this.states.reset();
    void this.load();
  }
  /** Uvolní všechno z grafické karty při návratu k původnímu obrazu. */
  free(): void {
    const gl = this.gl;
    for (const q of this.maps) { gl.deleteTexture(q.tex); gl.deleteFramebuffer(q.fbo); }
    this.maps = [];
    if (this.mesh) { gl.deleteVertexArray(this.mesh.vao); this.mesh.buffers.forEach((b) => gl.deleteBuffer(b)); this.mesh = null; }
    gl.deleteFramebuffer(this.target); gl.deleteVertexArray(this.empty); gl.deleteProgram(this.cast?.p ?? null); gl.deleteProgram(this.light?.p ?? null);
    this.states.reset();
  }
  get on(): boolean { return this.maps.length > 0; }
  get ready(): boolean { return !!this.mesh || !this.shadow; }
  get shadows(): boolean { return this.shadow; }
  set shadows(v: boolean) { if (v !== this.shadow) { this.shadow = v; this.states.reset(); this.changed(); } }
  get memory(): { mapy: number; geometrie: number } { return { mapy: this.maps.length * this.size * this.size * 2, geometrie: this.mesh?.bytes ?? 0 }; }
  /** Obraz už odpovídá nastavenému času; při běžícím dni stačí, že nějaký stav je. */
  get settled(): boolean { return this.hold && this.states.any ? true : this.rate ? this.states.any : this.states.exact(this.hour); }
  get busy(): boolean { return this.rate > 0 || !this.settled; }
  private async load(): Promise<void> {
    if (this.loading || this.mesh) return;
    this.loading = true;
    const t = performance.now(), c = this.m.sunlight!.casters, mine = this.maps;
    try {
      const r = await fetch(`${this.base}${c.path}?v=${this.m.build}`, { cache: this.fetchMode });
      if (!r.ok) throw new Error(String(r.status));
      const body = await r.arrayBuffer();
      this.bytes += body.byteLength; this.requests++;
      const raw = await inflate(body);
      if (mine !== this.maps) return;
      const [vertices, count] = new Uint32Array(raw, 0, 2) as unknown as [number, number], wide = vertices > 65535, gl = this.gl;
      const vao = gl.createVertexArray()!, vb = gl.createBuffer()!, ib = gl.createBuffer()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Int16Array(raw, 8, vertices * 4), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.SHORT, false, 8, 0);
      const index = wide ? new Uint32Array(raw, 8 + vertices * 8, count) : new Uint16Array(raw, 8 + vertices * 8, count);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      this.mesh = { vao, buffers: [vb, ib], count, type: wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, bytes: vertices * 8 + index.byteLength };
      this.stats.geometrieMs = performance.now() - t;
    } catch { if (mine === this.maps) setTimeout(() => { if (mine === this.maps && !this.mesh) { this.loading = false; void this.load(); } }, 2000); }
    this.changed();
  }
  /** Začátek snímku: posune prolínání a případně založí nový stav. Mapa stínů stojí jeden snímek, dlaždice až další. */
  frame(now: number): void {
    const dt = this.last ? Math.min(100, now - this.last) : 16;
    this.last = now;
    this.did = { map: false, tiles: 0 };
    const s = sunAt(this.hour);
    this.altitude = s.altitude; this.dir = shadowDir(this.hour); this.tone = toneAt(s.altitude);
    if (!this.ready) return;
    const slot = this.states.tick(this.hour, this.rate, dt, this.hold);
    if (slot >= 0) this.castInto(slot);
  }
  private castInto(k: number): void {
    const gl = this.gl, q = this.maps[k]!, t = performance.now(), g = this.m.sunlight!.casters;
    q.dir = shadowDir(this.states.slots[k]!.hour);
    Object.assign(q, sunMatrix(q.dir, g.box, this.size));
    this.asked = this.states.any ? t : this.asked;
    this.stats.stavu++;
    if (!this.shadow || !this.mesh) return;
    this.did.map = true;
    this.timer?.begin('mapa');
    gl.bindFramebuffer(gl.FRAMEBUFFER, q.fbo);
    gl.viewport(0, 0, this.size, this.size);
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.cast.p);
    gl.uniform1f(this.cast.u.uStep, g.step);
    gl.uniformMatrix4fv(this.cast.u.uSun, false, q.matrix);
    gl.bindVertexArray(this.mesh.vao);
    gl.drawElements(gl.TRIANGLES, this.mesh.count, this.mesh.type, 0);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.timer?.end();
    this.stats.mapCpuMs.push(performance.now() - t);
  }
  /** Která místa dlaždice neodpovídají současným stavům. Nová dlaždice nemá ani podíl oblohy. */
  private stale(t: Tile): number { let b = t.lit ? 0 : 8; const on = this.states.active; for (let i = 0; i < 3; i++) if (on[i] && t.versions[i] !== this.states.slots[i]!.version) b |= 1 << i; return b; }
  /** Může se dlaždice ukázat? Stačí stavy, které se právě prolínají. */
  shows(t: Tile): boolean { return t.lit && this.states.weights.every((w, i) => w === 0 || t.versions[i] === this.states.slots[i]!.version); }
  /** Přepočítá nejvýš `budget` dlaždic v pořadí důležitosti. Po viditelných dožene i zbytek paměti. */
  refresh(list: readonly { id: TileId; tile: Tile; needed: boolean }[]): void {
    const gl = this.gl, work = this.states.working;
    let n = 0, waiting = false;
    for (const q of list) {
      const s = this.stale(q.tile);
      if (!s) continue;
      // Ve snímku s mapou stínů se počítají jen dlaždice, bez kterých by chyběl obraz.
      if (n >= this.budget || (this.did.map && this.shows(q.tile))) { if (q.needed && work >= 0 && s & (1 << work)) waiting = true; continue; }
      if (!n++) this.open();
      this.relight(q.id, q.tile, s);
    }
    if (n) { gl.colorMask(true, true, true, true); gl.bindFramebuffer(gl.FRAMEBUFFER, null); this.timer?.end(); }
    this.did.tiles = n; this.stats.dlazdic += n;
    if (work >= 0 && !waiting && !this.did.map && list.some((q) => q.needed)) { const ms = performance.now() - this.asked; this.states.cost += (Math.min(2, ms / 1000) - this.states.cost) * 0.3; if (this.states.any) this.stats.stavMs.push(ms); else if (!this.stats.prvniStavMs) this.stats.prvniStavMs = ms; this.states.done(); }
    if (n) this.changed();
  }
  private open(): void {
    const gl = this.gl, u = this.light.u, d = this.m.depth!;
    this.timer?.begin('dlazdice');
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.viewport(0, 0, TILE, TILE);
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.light.p);
    gl.bindVertexArray(this.empty);
    gl.uniform2f(u.uRange, d.lo, d.hi); gl.uniform2f(u.uOrigin, ...this.m.origin); gl.uniform1i(u.uShadow, this.shadow ? 1 : 0);
    gl.uniformMatrix4fv(u.uSun, false, this.maps.flatMap((q) => [...q.matrix]));
    gl.uniform3fv(u.uDir, this.maps.flatMap((q) => [...q.dir])); gl.uniform3fv(u.uTexel, this.maps.flatMap((q) => [...q.texel]));
    this.maps.forEach((q, i) => { gl.activeTexture(gl.TEXTURE2 + i); gl.bindTexture(gl.TEXTURE_2D, q.tex); });
  }
  private relight(id: TileId, t: Tile, stale: number): void {
    const gl = this.gl, u = this.light.u, use = (i: number) => (stale & (1 << i) ? 1 : 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.light, 0);
    gl.colorMask(!!use(0), !!use(1), !!use(2), !!(stale & 8));
    gl.uniform3i(u.uUse, use(0), use(1), use(2));
    gl.uniform3f(u.uTile, id.i * TILE, id.j * TILE, 2 ** id.level);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t.normal);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.depth);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    for (let i = 0; i < 3; i++) if (use(i)) t.versions[i] = this.states.slots[i]!.version;
    t.lit = true;
  }
  /** Pro objekty mimo obraz: mapy stínů, jejich matice a váhy právě prolínaných stavů. Bez vržených stínů jsou váhy nulové; null, dokud žádný stav není. */
  get receivers(): { maps: WebGLTexture[]; matrix: Float32Array; dir: number[]; texel: number[]; weights: number[] } | null {
    if (this.maps.length < 3 || !this.states.any) return null;
    return { maps: this.maps.map((q) => q.tex), matrix: Float32Array.from(this.maps.flatMap((q) => [...q.matrix])), dir: this.maps.flatMap((q) => [...q.dir]), texel: this.maps.map((q) => q.texel[0]), weights: this.shadow ? [...this.states.weights] : [0, 0, 0] };
  }
  /** Nastaví skládání snímku podle času a vah stavů. */
  apply(p: Painter): void { p.lighting = { tone: this.tone, weights: this.states.weights }; }
}

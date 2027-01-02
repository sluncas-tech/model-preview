import { linked, uniforms, type Pending } from './gl.ts';
import type { Manifest } from './grid.ts';
import type { Lamplight } from './lamplight.ts';
import { LUMA, RADIUS, STRETCH, TAPS, sampleLocal, unpackLocal } from './local.ts';
import { PER_ACTOR } from './traffic.ts';
import type { Sunlight } from './sunlight.ts';
import type { GpuTimer } from './timer.ts';
import { inflate } from './unpacker.ts';

const f = (v: number) => v.toFixed(5);
/** Nejvyšší součet umělého světla, který se vejde do výsledku; ukládá se odmocnina na 16 bitů. */
const MOST = 32;
/** Když mapa dorazí až za běhu, světlo se do objektů prolne. V ms. */
const OPEN = 500;
/**
 * Jeden bod na objekt: poloha v textuře je pořadí objektu, hodnota jeho osvětlení.
 * Tělo si ji pak přečte ve vertex shaderu. Kreslí se před městem do vlastního cíle.
 */
const VS = `in vec4 iPos; in vec4 iDir; uniform vec2 uSize; uniform float uRow,uAnchor; flat out vec3 vAt; flat out vec3 vFw;
void main(){ vec3 side=normalize(vec3(-iDir.z,0.,iDir.x)); vAt=iPos.xyz+cross(side,iDir.xyz)*uAnchor; vFw=iDir.xyz;
  gl_PointSize=1.; gl_Position=vec4((float(gl_VertexID)+.5)/uSize.x*2.-1.,(uRow+.5)/uSize.y*2.-1.,0.,1.); }`;
/** Totéž jako sampleLocal v local.ts, navíc slunce ze tří map stínů s vahami jejich stavů. */
const FS = `precision highp float; precision highp int; precision highp sampler2DShadow;
uniform sampler2D four; uniform sampler2D rest; uniform sampler2DShadow sun0; uniform sampler2DShadow sun1; uniform sampler2DShadow sun2;
uniform mat4 uSun[3]; uniform vec3 uDir[3]; uniform vec3 uTexel; uniform vec3 uWeight; uniform vec4 uGrid; uniform float uLevel[5]; uniform vec2 uReach; uniform float uOpen; flat in vec3 vAt; flat in vec3 vFw; out vec4 o;
const vec3 TAP[${TAPS.length}]=vec3[${TAPS.length}](${TAPS.map((t) => `vec3(${t.map(f).join(',')})`).join(',')});
float seen(sampler2DShadow s,int i,vec3 p){ return texture(s,(uSun[i]*vec4(p+uDir[i]*(.05+uTexel[i]),1.)).xyz); }
void main(){ vec3 side=normalize(vec3(-vFw.z,0.,vFw.x)); float all=0.,sun=0.,lamp=0.; bool lit=uWeight.x+uWeight.y+uWeight.z>0., dark=uLevel[0]+uLevel[1]+uLevel[2]+uLevel[3]+uLevel[4]>0.;
  for(int i=0;i<${TAPS.length};i++){ vec3 t=TAP[i], p=vAt+t.x*uReach.x*vFw+t.y*uReach.y*side; vec2 h=(p.xz-uGrid.xy)*uGrid.zw, r=texture(rest,h).rg; float w=t.z*(i==0?1.:r.g); if(w<=0.) continue; all+=w;
    if(lit){ float v=0.; if(uWeight.x>0.) v+=uWeight.x*seen(sun0,0,p); if(uWeight.y>0.) v+=uWeight.y*seen(sun1,1,p); if(uWeight.z>0.) v+=uWeight.z*seen(sun2,2,p); sun+=w*v; }
    if(dark){ vec4 q=texture(four,h); q*=q; lamp+=w*(dot(q,vec4(uLevel[0],uLevel[1],uLevel[2],uLevel[3]))+r.r*r.r*uLevel[4]); } }
  float v=lit?sun/all/(uWeight.x+uWeight.y+uWeight.z):1., q=floor(sqrt(min(1.,lamp/all*uOpen/${MOST}.))*65535.+.5);
  o=vec4(mix(1.,v,uOpen),floor(q/256.)/255.,mod(q,256.)/255.,1.); }`;
/** Přídavek do vertex shaderu těla. Vypnuté D2 dá plné slunce a žádnou lampu, tedy přesně původní výpočet. */
export const LOCAL_GLSL = `uniform highp sampler2D uHere; uniform int uRow;
vec2 here(){ if(uRow<0) return vec2(1.,0.); vec4 q=texelFetch(uHere,ivec2(gl_InstanceID,uRow),0); float v=(q.g*65280.+q.b*255.)/65535.; return vec2(q.r,${MOST}.*v*v); }
#define LOCAL here()
`;
/** Skupina objektů jednoho druhu: buffer s polohami a kolik jich je ve výřezu. */
export interface Row { car: boolean; buffer: WebGLBuffer; points: WebGLVertexArrayObject | null; shown: number }
/** Přečtené osvětlení jednoho objektu: podíl viditelného slunce a součet umělého světla. */
export interface Reading { sun: number; lamp: number }

/**
 * Osvětlení pohyblivých objektů podle polohy (iterace 05D2). Slunce čte z týchž map
 * stínů jako město, lampy z pěti map v souřadnicích světa. Jedna hodnota na celý objekt,
 * počítaná znovu každý snímek: nic se nedotahuje v čase, skok hodin se projeví hned.
 */
export class LocalLight {
  private enabled = true;
  /** Poloměr vyhlazení v metrech. */
  radius = RADIUS;
  fetchMode: RequestCache = 'default';
  bytes = 0; requests = 0;
  /** Čas skriptu na jeden průchod v ms. */
  spent: number[] = [];
  /** Snímky, ve kterých objekty čekaly na mapu a svítily jen globálně. */
  waited = 0;
  layers: Uint8Array<ArrayBuffer>[] | null = null;
  readonly map: NonNullable<Manifest['actors']>;
  private gl: WebGL2RenderingContext;
  private base: string;
  private timer: GpuTimer;
  private changed: () => void;
  private pass: { p: WebGLProgram; u: Record<'uSize' | 'uRow' | 'uAnchor' | 'four' | 'rest' | 'sun0' | 'sun1' | 'sun2' | 'uSun' | 'uDir' | 'uTexel' | 'uWeight' | 'uGrid' | 'uLevel' | 'uReach' | 'uOpen', WebGLUniformLocation | null> } | null = null;
  /** Program se překládá na pozadí, aby první snímek nečekal. */
  private coming: Pending | null = null;
  private maps: WebGLTexture[] = [];
  private target: { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number } | null = null;
  private loading = false;
  private open = 0; private last = 0;
  /** Dotaz na jediný objekt pro diagnostiku; čte se bez čekání. */
  private probe: { buffer: WebGLBuffer; sync: WebGLSync; done: (r: Reading | null) => void } | null = null;
  private ask: { car: boolean; index: number; done: (r: Reading | null) => void } | null = null;
  constructor(gl: WebGL2RenderingContext, m: Manifest, base: string, timer: GpuTimer, changed: () => void) { this.gl = gl; this.map = m.actors!; this.base = base; this.timer = timer; this.changed = changed; }
  get on(): boolean { return this.enabled; }
  set on(v: boolean) { if (v === this.enabled) return; this.enabled = v; if (!v) this.free(); this.changed(); }
  /** Textura s výsledkem, nebo null, když objekty zůstávají jen s globálním světlem. */
  get result(): WebGLTexture | null { return this.enabled && this.open > 0 ? this.target?.tex ?? null : null; }
  get settled(): boolean { return !this.enabled || this.open >= 1; }
  get busy(): boolean { return this.enabled && this.open < 1; }
  /** Diagnostika čeká na hodnotu z některého z dalších snímků. */
  get asking(): boolean { return !!this.ask || !!this.probe; }
  /** Grafická paměť v bajtech: mapy a cíl průchodu. */
  get memory(): number { return (this.maps.length ? this.map.nx * this.map.nz * 6 : 0) + (this.target ? this.target.w * 8 : 0); }
  clearStats(): void { this.spent = []; this.waited = 0; }
  /** Po ztrátě kontextu se staré objekty jen zapomenou. Rozbalené mapy zůstávají, znovu se nestahují. */
  init(): void { this.pass = null; this.coming = null; this.maps = []; this.target = null; this.probe?.done(null); this.ask?.done(null); this.probe = this.ask = null; }
  free(): void {
    const gl = this.gl;
    if (this.coming) gl.deleteProgram(this.coming.p);
    for (const t of this.maps) gl.deleteTexture(t);
    if (this.target) { gl.deleteTexture(this.target.tex); gl.deleteFramebuffer(this.target.fbo); }
    this.init(); this.open = 0; this.layers = null;
  }
  private async load(): Promise<void> {
    this.loading = true;
    try {
      this.requests++;
      const r = await fetch(`${this.base}${this.map.path}?v=${this.map.build}`, { cache: this.fetchMode });
      if (!r.ok) throw new Error(String(r.status));
      const b = await r.arrayBuffer();
      this.bytes += b.byteLength;
      const v = unpackLocal(new Uint8Array(await inflate(b)), this.map);
      if (this.enabled) this.layers = v;
      this.loading = false;
    } catch { setTimeout(() => { this.loading = false; this.changed(); }, 2000); }
    this.changed();
  }
  private texture(format: number, w: number, h: number, layout: number, data: Uint8Array | null, filter: number): WebGLTexture {
    const gl = this.gl, t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    if (data) { gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, layout, gl.UNSIGNED_BYTE, data); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); }
    return t;
  }
  private prepare(width: number): void {
    const gl = this.gl, { nx, nz } = this.map, v = this.layers!;
    if (!this.pass) {
      this.coming!.check();
      const p = this.coming!.p, u = uniforms(gl, p, ['uSize', 'uRow', 'uAnchor', 'four', 'rest', 'sun0', 'sun1', 'sun2', 'uSun', 'uDir', 'uTexel', 'uWeight', 'uGrid', 'uLevel', 'uReach', 'uOpen']);
      this.pass = { p, u };
      gl.useProgram(p);
      (['four', 'rest', 'sun0', 'sun1', 'sun2'] as const).forEach((n, i) => gl.uniform1i(u[n], i));
    }
    if (!this.maps.length) {
      const zip = (k: readonly number[]) => { const d = new Uint8Array(nx * nz * k.length); for (let i = 0; i < nx * nz; i++) k.forEach((l, c) => { d[i * k.length + c] = v[l]![i]!; }); return d; };
      this.maps = [this.texture(gl.RGBA8, nx, nz, gl.RGBA, zip([0, 1, 2, 3]), gl.LINEAR), this.texture(gl.RG8, nx, nz, gl.RG, zip([4, 5]), gl.LINEAR)];
    }
    if (this.target && this.target.w < width) { gl.deleteTexture(this.target.tex); gl.deleteFramebuffer(this.target.fbo); this.target = null; }
    if (!this.target) {
      const tex = this.texture(gl.RGBA8, width, 2, gl.RGBA, null, gl.NEAREST), fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.target = { tex, fbo, w: width };
    }
  }
  /** Jednou za snímek před kreslením města. Řádky se v textuře neposouvají: 0 chodci, 1 vozy. */
  frame(now: number, rows: readonly Row[], width: number, sun: Sunlight, lamps: Lamplight | null): void {
    const dt = this.last ? Math.min(100, now - this.last) : 16, gl = this.gl;
    this.last = now;
    if (!this.enabled) return;
    this.coming ??= linked(gl, VS, FS, ['iPos', 'iDir']);
    if (!this.layers && !this.loading) void this.load();
    if (!this.layers || !(this.pass || this.coming.ready())) { this.waited++; return; }
    const s = sun.receivers;
    // Než má slunce první stav, zůstává globální světlo; pak se obojí otevře najednou.
    if (!s) { if (!this.open) this.waited++; return; }
    this.open = Math.min(1, this.open + dt / OPEN);
    const t = performance.now();
    this.prepare(width);
    this.timer.begin('objekty');
    const { u, p } = this.pass!, g = this.map, level = lamps?.level ?? [];
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target!.fbo);
    gl.viewport(0, 0, this.target!.w, 2);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.colorMask(true, true, true, true);
    gl.useProgram(p);
    gl.uniform2f(u.uSize, this.target!.w, 2); gl.uniform1f(u.uAnchor, g.anchor);
    gl.uniform4f(u.uGrid, g.x0, g.z0, 1 / (g.nx * g.step), 1 / (g.nz * g.step));
    gl.uniformMatrix4fv(u.uSun, false, s.matrix); gl.uniform3fv(u.uDir, s.dir); gl.uniform3fv(u.uTexel, s.texel); gl.uniform3fv(u.uWeight, s.weights);
    gl.uniform1fv(u.uLevel, LUMA.map((l, i) => l * (level[i] ?? 0) * g.max)); gl.uniform1f(u.uOpen, this.open);
    [...this.maps, ...s.maps].forEach((x, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, x); });
    for (const r of rows) if (r.shown) {
      if (!r.points) {
        r.points = gl.createVertexArray()!;
        gl.bindVertexArray(r.points); gl.bindBuffer(gl.ARRAY_BUFFER, r.buffer);
        for (const k of [0, 1]) { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, 4, gl.FLOAT, false, PER_ACTOR * 4, 16 * k); }
      }
      gl.uniform1f(u.uRow, r.car ? 1 : 0); gl.uniform2f(u.uReach, this.radius * (r.car ? STRETCH : 1), this.radius);
      gl.bindVertexArray(r.points); gl.drawArrays(gl.POINTS, 0, r.shown);
    }
    gl.bindVertexArray(null);
    this.read();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.timer.end();
    this.spent.push(performance.now() - t);
    if (this.spent.length > 20000) this.spent.length = 0;
  }
  /** Přečte světlo jednoho objektu, jak ho opravdu dostane. Jen pro otevřenou diagnostiku, nejvýš jeden dotaz najednou. */
  inspect(car: boolean, index: number): Promise<Reading | null> { if (!this.result || this.ask || this.probe) return Promise.resolve(null); return new Promise((done) => { this.ask = { car, index, done }; }); }
  private read(): void {
    const gl = this.gl, q = this.probe, a = this.ask;
    if (q) {
      const s = gl.clientWaitSync(q.sync, 0, 0);
      if (s === gl.TIMEOUT_EXPIRED) return;
      const v = new Uint8Array(4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, q.buffer); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, v); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(q.buffer); gl.deleteSync(q.sync); this.probe = null;
      q.done(s === gl.WAIT_FAILED ? null : { sun: v[0]! / 255, lamp: MOST * ((v[1]! * 256 + v[2]!) / 65535) ** 2 });
    } else if (a) {
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer); gl.bufferData(gl.PIXEL_PACK_BUFFER, 4, gl.STREAM_READ);
      gl.readPixels(a.index, a.car ? 1 : 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      this.ask = null;
      if (sync) this.probe = { buffer, sync, done: a.done }; else { gl.deleteBuffer(buffer); a.done(null); }
    }
  }
  /** Osvit pěti skupin v místě objektu při plné intenzitě; počítá procesor z téže mapy. f = poloha a směr z bufferu. */
  at(f: ArrayLike<number>, car: boolean): number[] | null {
    if (!this.layers) return null;
    const h = Math.hypot(f[4]!, f[6]!) || 1;
    return sampleLocal(this.layers, this.map, f[0]! - (f[4]! * f[5]!) / h * this.map.anchor, f[2]! - (f[6]! * f[5]!) / h * this.map.anchor, this.radius, f[4]!, f[6]!, car ? STRETCH : 1);
  }
}

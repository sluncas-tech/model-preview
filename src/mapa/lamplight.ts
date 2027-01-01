import type { Painter, Tile } from './draw.ts';
import { WORLD_GLSL, linked, uniforms, type Pending } from './gl.ts';
import { TILE, type Key, type Manifest, type TileId } from './grid.ts';
import { FIELD, GROUPS, NEON, intensityAt, soon } from './lamps.ts';
import { inflate } from './unpacker.ts';

/** Textury umělého světla jedné dlaždice; kde skupina nesvítí, nic nezabírá. */
export interface LampTextures { four: WebGLTexture | null; fifth: WebGLTexture | null; glow: WebGLTexture | null; bytes: number }
const PARALLEL = 4;
/** Kolik sekund skutečného a hodin herního času předem se data začnou načítat. */
const AHEAD_SECONDS = 8, AHEAD_HOURS = 0.5;
/** Když data dorazí až po rozsvícení, světlo se za tuto dobu rozjasní najednou v celém výřezu. V ms. */
const OPEN = 500;
/** Síla záře a neonu v obraze. */
const HALO = 0.62;
const HALO_VS = `in vec4 aAt; in float aGroup; uniform vec3 uLamp[5]; out vec2 vQ; flat out vec3 vColour; ${WORLD_GLSL}
void main(){ vQ=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; vColour=uLamp[int(aGroup+.5)]; gl_Position=screen(aAt.xyz); float r=aAt.w*44.09; gl_Position.xy+=vQ*r*uCam.zw; if(max(vColour.r,vColour.g)<=0.) gl_Position=vec4(2.,2.,2.,1.); }`;
/** Kulatá záře a pod lampou mírně protažený kužel; prolíná se režimem Screen. */
const HALO_FS = `precision highp float; in vec2 vQ; flat in vec3 vColour; out vec4 o;
void main(){ float r=length(vQ); if(r>=1.) discard; float e=1.-r*r, a=e*e*(.16+.84*exp(-9.*r)); float cone=vQ.y<0.?.10*e*e*smoothstep(.55,0.,abs(vQ.x)/max(-vQ.y,.08)):0.;
  vec3 c=pow(vColour,vec3(1./2.2)); o=vec4(mix(c,vec3(1.,.96,.88)*max(c.r,c.g),exp(-26.*r*r))*min(1.,(a*1.5+cone)*${HALO.toFixed(2)}*2.),0.); }`;
const NEON_VS = `uniform vec3 uCorner,uRight,uDown; out vec2 uv; ${WORLD_GLSL} void main(){ uv=vec2(gl_VertexID&1,gl_VertexID>>1); gl_Position=screen(uCorner+uv.x*uRight+uv.y*uDown); }`;
const NEON_FS = `precision highp float; uniform sampler2D map; uniform vec3 uTint; uniform float uPower; in vec2 uv; out vec4 o;
void main(){ vec2 t=texture(map,uv).rg; vec3 c=pow(uTint,vec3(1./2.2)); o=vec4(min(vec3(1.),c*t.g*1.15+mix(c,vec3(1.,.9,.86),.72)*t.r)*uPower,0.); }`;

export interface LampStats { dlazdic: number; nahraniMs: number[]; prekladMs: number; prvniDataMs: number }

/**
 * Umělé osvětlení nad denním cyklem. Data dlaždic se načtou před rozsvícením, po
 * rozednění se uvolní. Rozsvícení jen mění pět čísel, nic se nepřepočítává.
 */
export class Lamplight {
  /** Hlavní vypínač. */
  on = true;
  /** Ruční intenzity místo času; šestá je neon. */
  manual: number[] | null = null;
  /** Skutečné intenzity skupin a neonu v posledním snímku, včetně rozjasnění po opožděném načtení. */
  level: number[] = [0, 0, 0, 0, 0, 0];
  fetchMode: RequestCache = 'default';
  bytes = 0; requests = 0; memory = 0; peak = 0;
  stats: LampStats = { dlazdic: 0, nahraniMs: [], prekladMs: 0, prvniDataMs: 0 };
  /** Kolik dlaždic se v posledním snímku nahrálo na kartu. */
  did = 0;
  private gate = 0;
  private want = false;
  private asked = 0;
  private last = 0;
  private loading = new Map<Key, AbortController>();
  private ready = new Map<Key, ArrayBuffer>();
  private retry = new Map<Key, number>();
  private gl: WebGL2RenderingContext;
  private m: NonNullable<Manifest['lamps']>;
  private px: readonly number[];
  private range: { lo: number; hi: number };
  private base: string;
  private build: string;
  private changed: () => void;
  private halo: { p: Pending; u: Record<'uCam' | 'uDepth' | 'uLamp', WebGLUniformLocation | null> | null; vao: WebGLVertexArrayObject; count: number } | null = null;
  private neon: { p: Pending; u: Record<'uCam' | 'uDepth' | 'uCorner' | 'uRight' | 'uDown' | 'uTint' | 'uPower', WebGLUniformLocation | null> | null; map: WebGLTexture | null; vao: WebGLVertexArrayObject } | null = null;
  private buffer: WebGLBuffer | null = null;
  private neonAsked = false;
  constructor(gl: WebGL2RenderingContext, m: Manifest, base: string, changed: () => void) {
    this.gl = gl; this.m = m.lamps!; this.px = m.levels.map((l) => l.px); this.range = m.depth!; this.base = base; this.build = m.build; this.changed = changed;
  }
  /** Po ztrátě kontextu nebo při vypnutí denního cyklu. Textury dlaždic uvolní malíř s dlaždicemi. */
  reset(): void {
    for (const a of this.loading.values()) a.abort();
    this.loading.clear(); this.ready.clear(); this.retry.clear();
    const gl = this.gl;
    // Po obnově kontextu staré objekty neplatí a mazat se nesmí.
    if (this.halo && gl.isProgram(this.halo.p.p)) { gl.deleteProgram(this.halo.p.p); gl.deleteVertexArray(this.halo.vao); gl.deleteBuffer(this.buffer); }
    if (this.neon && gl.isProgram(this.neon.p.p)) { gl.deleteProgram(this.neon.p.p); gl.deleteVertexArray(this.neon.vao); gl.deleteTexture(this.neon.map); }
    this.halo = this.neon = null; this.neonAsked = false; this.gate = 0; this.memory = 0;
  }
  clearStats(): void { const s = this.stats; this.stats = { dlazdic: 0, nahraniMs: [], prekladMs: s.prekladMs, prvniDataMs: s.prvniDataMs }; }
  /** Požadované intenzity bez ohledu na to, jestli jsou data. */
  wished(hour: number): number[] {
    if (!this.on) return [0, 0, 0, 0, 0, 0];
    if (this.manual) return this.manual;
    const v = GROUPS.map((g) => intensityAt(g, hour));
    return [...v, v[3]!];
  }
  get active(): boolean { return this.level.some((v) => v > 0); }
  get busy(): boolean { return this.want && (this.gate < 1 || this.loading.size > 0 || this.ready.size > 0); }
  private exists(t: TileId): boolean { return this.m.present[t.level]?.[t.j]?.[t.i] === '1'; }
  /** Má dlaždice umělé světlo připravené? Dlaždice bez světla je připravená vždy. */
  has(t: Tile, id: TileId): boolean { return !!t.lamps || !this.exists(id); }
  /** Dlaždice, které světlo ještě nemá, zastoupí hrubší úroveň; před prvním rozsvícením na data nečeká nikdo. */
  shows(t: Tile, id: TileId): boolean { return !this.active || this.has(t, id); }
  /** Obraz odpovídá intenzitám a viditelné dlaždice mají data. */
  settled(needed: readonly { id: TileId; tile: Tile }[]): boolean { return !this.want || (this.gate >= 1 && needed.every((q) => this.has(q.tile, q.id)) && (!this.neonAsked || !!this.neon?.map)); }
  /** complete: všechny viditelné dlaždice už jsou v paměti. Jednou za snímek: rozhodne, co načíst, nahraje nejvýš jednu dlaždici a nastaví intenzity. */
  frame(now: number, hour: number, rate: number, painter: Painter, list: readonly { id: TileId; tile: Tile; needed: boolean }[], complete: boolean): void {
    const dt = this.last ? Math.min(100, now - this.last) : 16, wish = this.wished(hour), shining = wish.some((v) => v > 0);
    this.last = now; this.did = 0;
    const want = this.on && (shining || (!this.manual && soon(hour, Math.max(AHEAD_HOURS, rate * AHEAD_SECONDS))));
    if (want && !this.want) this.asked = now;
    this.want = want;
    if (!want) {
      // Přes den textury nepotřebuje nikdo; příští večer je vrátí cache prohlížeče.
      if (this.memory) for (const q of list) this.free(q.tile);
      for (const a of this.loading.values()) a.abort();
      this.loading.clear(); this.ready.clear(); this.gate = 0; this.level = [0, 0, 0, 0, 0, 0];
      return;
    }
    this.prepare(painter);
    const keys = new Map(list.map((q) => [`${q.id.level}/${q.id.i}/${q.id.j}`, q]));
    for (const [k, a] of this.loading) if (!keys.has(k)) { a.abort(); this.loading.delete(k); }
    for (const k of this.ready.keys()) if (!keys.has(k)) this.ready.delete(k);
    for (const [k, q] of keys) {
      if (q.tile.lamps || !this.exists(q.id)) continue;
      const b = this.ready.get(k);
      if (b) { if (!this.did) { this.upload(q.tile, b); this.ready.delete(k); this.did = 1; } } else if (!this.loading.has(k) && this.loading.size < PARALLEL && this.ready.size < 2 * PARALLEL && now > (this.retry.get(k) ?? 0)) void this.load(k, q.id);
    }
    // Světlo se otevře najednou, až ho má každé viditelné místo aspoň v hrubší úrovni.
    const level = (q: { id: TileId }, l: number) => `${l}/${q.id.i >> (l - q.id.level)}/${q.id.j >> (l - q.id.level)}`;
    const covered = painter.nightReady && complete && list.length > 0 && list.every((q) => !q.needed || this.has(q.tile, q.id) || this.px.some((_, l) => { const c = l > q.id.level ? keys.get(level(q, l)) : undefined; return !!c && this.has(c.tile, c.id); }));
    if (this.gate === 0 && covered && !this.stats.prvniDataMs) this.stats.prvniDataMs = now - this.asked;
    if (covered || this.gate > 0) this.gate = shining ? Math.min(1, this.gate + dt / OPEN) : 1;
    this.level = wish.map((v) => v * this.gate);
    if (this.did || this.gate < 1) this.changed();
  }
  /** Programy se zadají k překladu předem; výsledek se čte, až když ho prohlížeč hlásí hotový. */
  private prepare(painter: Painter): void {
    const gl = this.gl, t = performance.now();
    painter.prepareNight();
    if (!this.halo) {
      const vao = gl.createVertexArray()!, f = new Float32Array(this.m.halos.length * 5);
      // Záře leží o kousek blíž ke kameře, aby ji neuřízla zeď hned za lampou.
      this.m.halos.forEach(([x, y, z, r, g], i) => f.set([x + 0.35, y + 0.35, z + 0.35, r, g], 5 * i));
      this.buffer = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.bufferData(gl.ARRAY_BUFFER, f, gl.STATIC_DRAW);
      for (const [k, n, o] of [[0, 4, 0], [1, 1, 16]] as const) { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, n, gl.FLOAT, false, 20, o); gl.vertexAttribDivisor(k, 1); }
      gl.bindVertexArray(null);
      this.halo = { p: linked(gl, HALO_VS, HALO_FS, ['aAt', 'aGroup']), u: null, vao, count: this.m.halos.length };
      if (this.m.neon) this.neon = { p: linked(gl, NEON_VS, NEON_FS), u: null, map: null, vao: gl.createVertexArray()! };
      this.stats.prekladMs += performance.now() - t;
    }
    if (this.neon && !this.neonAsked) { this.neonAsked = true; void this.loadNeon(); }
  }
  private async get(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    this.requests++;
    const r = await fetch(`${this.base}${path}?v=${this.build}`, { cache: this.fetchMode, ...(signal ? { signal } : {}) });
    if (!r.ok) throw new Error(String(r.status));
    const b = await r.arrayBuffer();
    this.bytes += b.byteLength;
    return b;
  }
  private async loadNeon(): Promise<void> {
    const n = this.neon!, q = this.m.neon!;
    try {
      const raw = new Uint8Array(await inflate(await this.get(q.path)));
      if (n !== this.neon) return;
      n.map = this.texture(this.gl.RG8, this.gl.RG, q.size[0], q.size[1], raw, true);
    } catch { setTimeout(() => { if (n === this.neon) { this.neonAsked = false; this.changed(); } }, 2000); }
    this.changed();
  }
  private async load(k: Key, id: TileId): Promise<void> {
    const a = new AbortController();
    this.loading.set(k, a);
    try {
      const raw = await inflate(await this.get(this.m.path.replace('{px}', String(this.px[id.level])).replace('{i}', String(id.i)).replace('{j}', String(id.j)), a.signal), -1);
      if (this.loading.get(k) === a) this.ready.set(k, raw);
    } catch { if (!a.signal.aborted) { this.retry.set(k, performance.now() + 2000); setTimeout(this.changed, 2050); } } finally { if (this.loading.get(k) === a) this.loading.delete(k); }
    this.changed();
  }
  private texture(format: number, layout: number, w: number, h: number, data: Uint8Array, smooth: boolean): WebGLTexture {
    const gl = this.gl, t = gl.createTexture()!, f = smooth ? gl.LINEAR : gl.NEAREST;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, f], [gl.TEXTURE_MAG_FILTER, f], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, layout, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    return t;
  }
  private upload(t: Tile, raw: ArrayBuffer): void {
    const gl = this.gl, from = performance.now(), mask = new Uint8Array(raw, 0, 1)[0]!, n = FIELD * FIELD;
    let o = 4;
    const part = (bytes: number) => { const v = new Uint8Array(raw, o, bytes); o += bytes; return v; };
    const four = mask & 15 ? this.texture(gl.RGBA8, gl.RGBA, FIELD, FIELD, part(4 * n), true) : null;
    const fifth = mask & 16 ? this.texture(gl.R8, gl.RED, FIELD, FIELD, part(n), true) : null;
    const glow = mask & 32 ? this.texture(gl.R8UI, gl.RED_INTEGER, TILE, TILE, part(TILE * TILE), false) : null;
    t.lamps = { four, fifth, glow, bytes: o - 4 };
    this.memory += o - 4; this.peak = Math.max(this.peak, this.memory);
    this.stats.dlazdic++; this.stats.nahraniMs.push(performance.now() - from);
  }
  /** Uvolní světlo dlaždice; volá i malíř, když dlaždice opouští paměť. */
  free(t: Tile): void {
    const q = t.lamps, gl = this.gl;
    if (!q) return;
    t.lamps = null; this.memory = Math.max(0, this.memory - q.bytes);
    for (const x of [q.four, q.fifth, q.glow]) if (x && gl.isTexture(x)) gl.deleteTexture(x);
  }
  /** Barvy skupin pro skládání: barva × intenzita. */
  get colours(): Float32Array { const f = new Float32Array(15); GROUPS.forEach((g, i) => f.set(g.colour.map((c) => c * this.level[i]!), 3 * i)); return f; }
  /** Záře lamp a neon po městě i objektech; hloubka je zakryje za domem i za chodcem. Vrátí počet vykreslení. */
  draw(cam: readonly [number, number, number, number], bias: number, clock: number, depth: boolean): number {
    const gl = this.gl;
    let calls = 0;
    if (!this.active || !this.halo) return 0;
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ZERO, gl.ONE);
    if (depth) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); } else gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false); gl.disable(gl.CULL_FACE);
    const open = (q: { p: Pending; u: Record<string, WebGLUniformLocation | null> | null }, names: readonly string[], lift: number) => {
      if (!q.u) { q.p.check(); q.u = uniforms(gl, q.p.p, names); }
      gl.useProgram(q.p.p); gl.uniform4f(q.u.uCam!, ...cam); gl.uniform3f(q.u.uDepth!, this.range.lo, this.range.hi, lift);
      return q.u;
    };
    if (this.halo.p.ready()) {
      const u = open(this.halo, ['uCam', 'uDepth', 'uLamp'], bias + 0.35);
      gl.uniform3fv(u.uLamp!, this.colours);
      gl.bindVertexArray(this.halo.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.halo.count); calls++;
    }
    const n = this.neon, q = this.m.neon;
    if (n?.map && q && this.level[5]! > 0 && n.p.ready()) {
      const u = open(n, ['uCam', 'uDepth', 'uCorner', 'uRight', 'uDown', 'uTint', 'uPower'], bias + 0.12);
      gl.uniform3f(u.uCorner!, ...(q.corner as [number, number, number])); gl.uniform3f(u.uRight!, ...(q.right as [number, number, number])); gl.uniform3f(u.uDown!, ...(q.down as [number, number, number]));
      gl.uniform3f(u.uTint!, ...NEON); gl.uniform1f(u.uPower!, this.level[5]! * flicker(clock));
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, n.map);
      gl.bindVertexArray(n.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); calls++;
    }
    gl.bindVertexArray(null); gl.disable(gl.BLEND); gl.depthMask(true);
    return calls;
  }
}
/** Neon občas krátce problikne. Mění se jen on sám, okolí zůstává; závisí jen na čase. */
export function flicker(t: number): number { const k = Math.floor(t / 5), at = 5 * k + 1 + 3 * (((k * 0.618034) % 1 + 1) % 1), q = t - at; return q > 0 && q < 0.42 ? (q < 0.08 || (q > 0.16 && q < 0.22) ? 0.25 : 0.85) : 1; }


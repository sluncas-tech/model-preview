import { GUTTER, TILE, type Camera, type Piece } from './grid.ts';
import { linked, program, uniforms, type Pending } from './gl.ts';
import { ID_BYTES, MAX_IDS, type IdTile } from './ids.ts';
import { CHOSEN, type Style } from './marks.ts';
import type { LampTextures } from './lamplight.ts';
import { FIELD, GLOW_MAX, GLOW_STEPS, LIGHT_MAX } from './lamps.ts';
import type { Tone } from './sun.ts';

const VS = `uniform vec4 box; uniform vec4 tex; out highp vec2 uv;
void main(){ vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);
  gl_Position=vec4(c.x>.5?box.z:box.x,c.y>.5?box.w:box.y,0.,1.); uv=mix(tex.xy,tex.zw,c); }`;
/** Při zmenšení bere čtyři vzorky, aby mezi úrovněmi nic neblikalo; v měřítku 1 : 1 jediný přesný. */
const COLOUR = `uniform sampler2D map; uniform float spread; in highp vec2 uv; out vec4 o;
void colour(){ if(spread==0.) { o=texture(map,uv); return; }
  o=.25*(texture(map,uv+vec2(-spread,-spread))+texture(map,uv+vec2(spread,-spread))+texture(map,uv+vec2(-spread,spread))+texture(map,uv+vec2(spread,spread))); }`;
const SIDE = TILE + 2 * GUTTER;
/**
 * Zvýraznění domů podle identifikační mapy: rodina Overlay, výběr Screen. ID se
 * čte přesně po pixelech; mezi sousedy se váží až výsledná barva, takže okraj je
 * hladký a barva nikdy nepatří jinému domu.
 */
const MARK = `uniform highp usampler2D who; uniform vec4 family[${MAX_IDS + 1}]; uniform int chosen;
int at(ivec2 q){ return int(texelFetch(who,clamp(q,ivec2(0),ivec2(${TILE - 1})),0).r); }
vec3 dress(vec3 c,int k){ vec4 f=family[k]; c=mix(c,mix(2.*c*f.rgb,1.-2.*(1.-c)*(1.-f.rgb),step(.5,c)),f.a);
  return k==chosen?1.-(1.-c)*(1.-vec3(${CHOSEN.colour.map((v) => v.toFixed(4)).join(',')})*${CHOSEN.strength.toFixed(2)}):c; }
void mark(){ if(o.a==0.) return; vec2 p=uv*${SIDE}.-${GUTTER}.,f=vec2(.5); int a,b,c,d;
  if(spread==0.){ p-=.5; ivec2 q=ivec2(floor(p)); f=p-floor(p); a=at(q); b=at(q+ivec2(1,0)); c=at(q+ivec2(0,1)); d=at(q+ivec2(1,1)); }
  else { float s=spread*${SIDE}.; a=at(ivec2(floor(p-s))); b=at(ivec2(floor(p+vec2(s,-s)))); c=at(ivec2(floor(p+vec2(-s,s)))); d=at(ivec2(floor(p+s))); }
  vec3 r=o.rgb/o.a;
  // Uvnitř domu i pozadí jsou všechny čtyři stejné a stačí jediný výpočet.
  if(a==b&&a==c&&a==d){ if(a==0) return; r=dress(r,a); }
  else r=mix(mix(dress(r,a),dress(r,b),f.x),mix(dress(r,c),dress(r,d),f.x),f.y);
  o.rgb=r*o.a; }`;
/** ACES ve tvaru, který používá three.js, a převod na sRGB. Vstup je odražené světlo včetně expozice. */
export const ACES_GLSL = `vec3 film(vec3 c){ c=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777)*(c/.6);
  c=(c*(c+.0245786)-.000090537)/(c*(.983729*c+.4329510)+.238081);
  c=clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*c,0.,1.); return mix(1.055*pow(c,vec3(1./2.4))-.055,12.92*c,step(c,vec3(.0031308))); }`;
/**
 * Denní cyklus: barevný základ × (slunce podle prolnutých stavů + obloha). Všechno se
 * sčítá v lineárním světle, další nezávislý zdroj se proto přidá jako další sčítanec.
 */
const DAYLIGHT = `uniform sampler2D light; uniform vec3 weights; uniform vec3 sunTone; uniform vec3 skyTone; uniform vec3 groundTone; ${ACES_GLSL}`;
const LIT = `${DAYLIGHT}
void lit(){ if(o.a==0.) return; vec4 l=texture(light,(uv*${SIDE}.-${GUTTER}.)/${TILE}.);
  vec3 e=sunTone*dot(l.rgb,weights)+mix(groundTone,skyTone,l.a); o.rgb=film(o.rgb/o.a*e*.3183099)*o.a; }`;
/**
 * Večer: k témuž součtu přibude osvit skupin × barva povrchu a svit samotných ploch.
 * Sčítá se v lineárním světle před tónováním, jasná místa proto nepřetečou do jednolité barvy.
 * Svítící plochy se čtou po pixelech a váží se až jejich jas, skupiny se nikdy nesmíchají.
 */
const NIGHT = `uniform sampler2D four; uniform sampler2D fifth; uniform highp usampler2D glow; uniform vec3 lamp[5]; uniform ivec3 part; ${DAYLIGHT}
vec3 shine(ivec2 q){ int v=int(texelFetch(glow,clamp(q,ivec2(0),ivec2(${TILE - 1})),0).r); if(v==0) return vec3(0.); float s=float((v-1)%${GLOW_STEPS})/${GLOW_STEPS - 1}.; return lamp[(v-1)/${GLOW_STEPS}]*s*s*${GLOW_MAX.toFixed(1)}; }
void lit(){ if(o.a==0.) return; vec2 p=uv*${SIDE}.-${GUTTER}.; vec4 l=texture(light,p/${TILE}.);
  vec3 e=sunTone*dot(l.rgb,weights)+mix(groundTone,skyTone,l.a), g=vec3(0.);
  vec2 h=(p*.5+1.)/${FIELD}.; if(part.x==1){ vec4 v=texture(four,h); v*=v*${LIGHT_MAX.toFixed(1)}; e+=lamp[0]*v.r+lamp[1]*v.g+lamp[2]*v.b+lamp[3]*v.a; }
  if(part.y==1){ float v=texture(fifth,h).r; e+=lamp[4]*v*v*${LIGHT_MAX.toFixed(1)}; }
  if(part.z==1){
    if(spread==0.){ vec2 a=p-.5, f=a-floor(a); ivec2 q=ivec2(floor(a)); g=mix(mix(shine(q),shine(q+ivec2(1,0)),f.x),mix(shine(q+ivec2(0,1)),shine(q+ivec2(1,1)),f.x),f.y); }
    else { float s=spread*${SIDE}.; g=.25*(shine(ivec2(floor(p-s)))+shine(ivec2(floor(p+vec2(s,-s))))+shine(ivec2(floor(p+vec2(-s,s))))+shine(ivec2(floor(p+s)))); } }
  o.rgb=film(o.rgb/o.a*e*.3183099+g*.3183099)*o.a; }`;
const flat = (mark: boolean, lit = false) => `precision highp float; precision highp int; ${COLOUR} ${lit ? LIT : ''} ${mark ? MARK : ''} void main(){ colour(); ${lit ? 'lit();' : ''} ${mark ? 'mark();' : ''} }`;
/** Metoda A: tentýž průchod zapíše i hloubku města. Hodnoty se nefiltrují, průměr popředí a pozadí by nic neznamenal. */
const deepen = (mark: boolean, lit = false) => `precision highp float; precision highp int; uniform highp usampler2D deep; ${COLOUR} ${lit ? LIT : ''} ${mark ? MARK : ''}
void main(){ colour(); ${lit ? 'lit();' : ''} ${mark ? 'mark();' : ''} ivec2 q=clamp(ivec2(floor(uv*${SIDE}.))-${GUTTER},ivec2(0),ivec2(${TILE - 1}));
  uint v=texelFetch(deep,q,0).r; gl_FragDepth=v==0u?1.:1.-float(v-1u)/65534.; }`;
export const TEXTURE_BYTES = SIDE * SIDE * 4;
export const DEPTH_BYTES = TILE * TILE * 2;
export const NORMAL_BYTES = TILE * TILE * 2;
export const LIGHT_BYTES = TILE * TILE * 4;
/** Obraz dlaždice a v metodě A i její hloubka; načítají a uvolňují se vždy spolu. */
export interface Tile { colour: WebGLTexture; depth: WebGLTexture | null; /** Identifikační mapa v paměti; null = jen pozadí. */ ids: IdTile | null; /** Její textura vznikne, až když se v dlaždici něco zvýrazní. */ who: WebGLTexture | null; fresh: boolean;
  /** Denní cyklus: normály a spočtené světlo (tři stavy slunce a podíl oblohy) s vydáním každého stavu. */
  normal: WebGLTexture | null; light: WebGLTexture | null; lit: boolean; versions: [number, number, number];
  /** Umělé světlo; spravuje ho lamplight.ts. */
  lamps: LampTextures | null }
type Name = 'box' | 'tex' | 'spread' | 'map' | 'deep' | 'who' | 'family' | 'chosen' | 'light' | 'weights' | 'sunTone' | 'skyTone' | 'groundTone' | 'four' | 'fifth' | 'glow' | 'lamp' | 'part';
interface Program { p: WebGLProgram; u: Record<Name, WebGLUniformLocation | null> }

export class Painter {
  readonly gl: WebGL2RenderingContext;
  /** [bez hloubky, s hloubkou] × [bez zvýraznění, se zvýrazněním] */
  private programs: [Program, Program][] = [];
  private pair!: [Program, Program];
  /** Totéž s denním cyklem; přeloží se až při jeho zapnutí. */
  private litPrograms: [Program, Program][] | null = null;
  private make!: (fs: string) => Program;
  /** Večerní varianty; překládají se na pozadí a použijí se, až když umělé světlo svítí. */
  private nightPending: Pending[] | null = null;
  private nightPrograms: [Program, Program][] | null = null;
  lamps: Float32Array | null = null;
  freeLamps: ((t: Tile) => void) | null = null;
  nightMs = 0;
  lighting: { tone: Tone; weights: readonly number[] } | null = null;
  private night: [Program, Program] | null = null;
  private lightSet = new Set<Program>();
  private now: Program | null = null;
  private whoCount = 0;
  /** Nejvíc paměti, kterou zabraly textury zvýraznění. */
  markPeak = 0;
  private vao: WebGLVertexArrayObject | null = null;
  /** Uvolněné textury se použijí znovu, aby se za běhu nealokovalo. */
  private pool: Tile[] = [];
  private poolMax = 8;
  calls = 0;
  constructor(canvas: HTMLCanvasElement, antialias: boolean) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias, depth: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('Prohlížeč neumí WebGL 2.');
    this.gl = gl;
    this.init();
  }
  init(): void {
    const gl = this.gl;
    this.pool = [];
    this.whoCount = 0;
    const make = (fs: string): Program => {
      const p = program(gl, VS, fs), u = uniforms(gl, p, ['box', 'tex', 'spread', 'map', 'deep', 'who', 'family', 'chosen', 'light', 'weights', 'sunTone', 'skyTone', 'groundTone', 'four', 'fifth', 'glow', 'lamp', 'part']);
      gl.useProgram(p);
      gl.uniform1i(u.map, 0); gl.uniform1i(u.deep, 1); gl.uniform1i(u.who, 2); gl.uniform1i(u.light, 3);
      return { p, u };
    };
    this.make = make; this.litPrograms = null; this.nightPending = null; this.nightPrograms = null;
    this.programs = [[make(flat(false)), make(flat(true))], [make(deepen(false)), make(deepen(true))]];
    this.vao = gl.createVertexArray();
  }
  /** Přeloží programy denního cyklu a vrátí, jak dlouho to trvalo v ms. */
  prepareLit(): number {
    if (this.litPrograms) return 0;
    const t = performance.now();
    this.litPrograms = [[this.make(flat(false, true)), this.make(flat(true, true))], [this.make(deepen(false, true)), this.make(deepen(true, true))]];
    return performance.now() - t;
  }
  /** Zadá večerní programy k překladu; hlavní vlákno na ně nečeká. */
  prepareNight(): void {
    if (this.nightPending) return;
    const t = performance.now(), swap = (s: string) => s.replace(LIT, () => NIGHT);
    this.nightPending = [flat(false, true), flat(true, true), deepen(false, true), deepen(true, true)].map((s) => linked(this.gl, VS, swap(s)));
    this.nightMs += performance.now() - t;
  }
  get nightReady(): boolean {
    if (this.nightPrograms) return true;
    if (!this.nightPending?.every((q) => q.ready())) return false;
    const gl = this.gl, t = performance.now(), all = this.nightPending.map((q): Program => {
      q.check();
      const u = uniforms(gl, q.p, ['box', 'tex', 'spread', 'map', 'deep', 'who', 'family', 'chosen', 'light', 'weights', 'sunTone', 'skyTone', 'groundTone', 'four', 'fifth', 'glow', 'lamp', 'part']);
      gl.useProgram(q.p);
      gl.uniform1i(u.map, 0); gl.uniform1i(u.deep, 1); gl.uniform1i(u.who, 2); gl.uniform1i(u.light, 3); gl.uniform1i(u.four, 4); gl.uniform1i(u.fifth, 5); gl.uniform1i(u.glow, 6);
      return { p: q.p, u };
    });
    this.nightPrograms = [[all[0]!, all[1]!], [all[2]!, all[3]!]];
    this.nightMs += performance.now() - t;
    return true;
  }
  /** Jedna dlaždice do textur; prázdné místo ve skladu se použije znovu. */
  upload(image: ImageBitmap, depth: Uint16Array | null, ids: IdTile | null, normals: Uint8Array | null = null): Tile {
    const gl = this.gl;
    const k = this.pool.findIndex((t) => !t.depth === !depth && !t.normal === !normals);
    const tile: Tile = k >= 0 ? this.pool.splice(k, 1)[0]! : { colour: this.texture(normals ? gl.SRGB8_ALPHA8 : gl.RGBA8, SIDE, gl.LINEAR), depth: depth ? this.texture(gl.R16UI, TILE, gl.NEAREST) : null, ids: null, who: null, fresh: false, normal: normals ? this.texture(gl.RG8, TILE, gl.NEAREST) : null, light: normals ? this.texture(gl.RGBA8, TILE, gl.LINEAR) : null, lit: false, versions: [0, 0, 0], lamps: null };
    tile.lit = false; tile.versions = [0, 0, 0];
    tile.ids = ids; tile.fresh = false;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tile.colour);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
    if (depth) {
      gl.bindTexture(gl.TEXTURE_2D, tile.depth);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TILE, TILE, gl.RED_INTEGER, gl.UNSIGNED_SHORT, depth);
    }
    if (normals) {
      gl.bindTexture(gl.TEXTURE_2D, tile.normal);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TILE, TILE, gl.RG, gl.UNSIGNED_BYTE, normals);
    }
    return tile;
  }
  private texture(format: number, side: number, filter: number): WebGLTexture {
    const gl = this.gl, t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, side, side);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }
  /** Po obnově ztraceného kontextu staré textury neplatí a zahodí se. */
  release(t: Tile): void {
    t.ids = null;
    if (t.lamps) { this.freeLamps?.(t); t.lamps = null; }
    if (!this.gl.isTexture(t.colour)) return;
    if (this.pool.length < this.poolMax) this.pool.push(t); else this.drop(t);
  }
  private drop(t: Tile): void { this.gl.deleteTexture(t.colour); if (t.depth) this.gl.deleteTexture(t.depth); if (t.normal) this.gl.deleteTexture(t.normal); if (t.light) this.gl.deleteTexture(t.light); if (t.who) { this.gl.deleteTexture(t.who); this.whoCount--; } }
  /** Při změně metody zahodí zásobu textur, aby se hloubka nedržela zbytečně. */
  drain(): void { for (const t of this.pool.splice(0)) if (this.gl.isTexture(t.colour)) this.drop(t); }
  /** depth: dlaždice nesou hloubku a zapíšou ji (metoda A). */
  begin(c: Camera, depth: boolean, lit = false): void {
    const gl = this.gl;
    this.calls = 0;
    gl.viewport(0, 0, c.w, c.h);
    gl.depthMask(true);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.pair = (lit ? this.litPrograms! : this.programs)[depth ? 1 : 0]!;
    this.night = lit && this.lamps && this.nightPrograms ? this.nightPrograms[depth ? 1 : 0]! : null;
    this.lightSet.clear();
    this.now = null;
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    // Hloubka se zapisuje jen při zapnutém testu; ALWAYS ji prostě nastaví.
    if (depth) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.ALWAYS); } else gl.disable(gl.DEPTH_TEST);
  }
  /** Sousední kusy počítají společnou hranu stejným výrazem, proto mezi nimi nevznikne spára. */
  piece(t: Tile, p: Piece, c: Camera, style: Style | null = null): void {
    const gl = this.gl, q = (this.night && t.lamps ? this.night : this.pair)[style ? 1 : 0];
    if (q !== this.now) { gl.useProgram(q.p); this.now = q; }
    const u = q.u;
    if (u.light) {
      if (!this.lightSet.has(q)) { const { tone, weights } = this.lighting!; this.lightSet.add(q); gl.uniform3f(u.weights, weights[0]!, weights[1]!, weights[2]!); gl.uniform3f(u.sunTone, ...tone.sun); gl.uniform3f(u.skyTone, ...tone.sky); gl.uniform3f(u.groundTone, ...tone.ground); if (u.lamp) gl.uniform3fv(u.lamp, this.lamps!); }
      if (u.part && t.lamps) {
        const q = t.lamps;
        gl.uniform3i(u.part, q.four ? 1 : 0, q.fifth ? 1 : 0, q.glow ? 1 : 0);
        if (q.four) { gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, q.four); }
        if (q.fifth) { gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, q.fifth); }
        if (q.glow) { gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, q.glow); }
      }
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, t.light);
    }
    if (style) {
      if (!t.who) { t.who = this.texture(gl.R8UI, TILE, gl.NEAREST); t.fresh = false; this.markPeak = Math.max(this.markPeak, ++this.whoCount * ID_BYTES); }
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, t.who);
      if (!t.fresh) { gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TILE, TILE, gl.RED_INTEGER, gl.UNSIGNED_BYTE, t.ids!.index); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); t.fresh = true; }
      gl.uniform4fv(u.family, style.families, 0, 4 * style.length);
      gl.uniform1i(u.chosen, style.chosen);
    }
    const X = (v: number) => (((v - c.u) * c.scale) / c.w) * 2, Y = (v: number) => ((-(v - c.v) * c.scale) / c.h) * 2;
    const ratio = p.size / ((p.u1 - p.u0) * c.scale); // texelů na pixel
    gl.uniform4f(u.box, X(p.u0), Y(p.v0), X(p.u1), Y(p.v1));
    gl.uniform4f(u.tex, (p.sx + GUTTER) / SIDE, (p.sy + GUTTER) / SIDE, (p.sx + GUTTER + p.size) / SIDE, (p.sy + GUTTER + p.size) / SIDE);
    gl.uniform1f(u.spread, ratio > 1.0001 ? (Math.min(ratio, 2 * (ratio - 1)) * 0.25) / SIDE : 0);
    if (t.depth && u.deep) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t.depth); }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.colour);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.calls++;
  }
}

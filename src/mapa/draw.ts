import { GUTTER, TILE, type Camera, type Piece } from './grid.ts';
import { program, uniforms } from './gl.ts';
import { ID_BYTES, MAX_IDS, type IdTile } from './ids.ts';
import { CHOSEN, type Style } from './marks.ts';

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
const flat = (mark: boolean) => `precision highp float; precision highp int; ${COLOUR} ${mark ? MARK : ''} void main(){ colour(); ${mark ? 'mark();' : ''} }`;
/** Metoda A: tentýž průchod zapíše i hloubku města. Hodnoty se nefiltrují, průměr popředí a pozadí by nic neznamenal. */
const deepen = (mark: boolean) => `precision highp float; precision highp int; uniform highp usampler2D deep; ${COLOUR} ${mark ? MARK : ''}
void main(){ colour(); ${mark ? 'mark();' : ''} ivec2 q=clamp(ivec2(floor(uv*${SIDE}.))-${GUTTER},ivec2(0),ivec2(${TILE - 1}));
  uint v=texelFetch(deep,q,0).r; gl_FragDepth=v==0u?1.:1.-float(v-1u)/65534.; }`;
export const TEXTURE_BYTES = SIDE * SIDE * 4;
export const DEPTH_BYTES = TILE * TILE * 2;
/** Obraz dlaždice a v metodě A i její hloubka; načítají a uvolňují se vždy spolu. */
export interface Tile { colour: WebGLTexture; depth: WebGLTexture | null; /** Identifikační mapa v paměti; null = jen pozadí. */ ids: IdTile | null; /** Její textura vznikne, až když se v dlaždici něco zvýrazní. */ who: WebGLTexture | null; fresh: boolean }
type Name = 'box' | 'tex' | 'spread' | 'map' | 'deep' | 'who' | 'family' | 'chosen';
interface Program { p: WebGLProgram; u: Record<Name, WebGLUniformLocation | null> }

export class Painter {
  readonly gl: WebGL2RenderingContext;
  /** [bez hloubky, s hloubkou] × [bez zvýraznění, se zvýrazněním] */
  private programs: [Program, Program][] = [];
  private pair!: [Program, Program];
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
      const p = program(gl, VS, fs), u = uniforms(gl, p, ['box', 'tex', 'spread', 'map', 'deep', 'who', 'family', 'chosen']);
      gl.useProgram(p);
      gl.uniform1i(u.map, 0); gl.uniform1i(u.deep, 1); gl.uniform1i(u.who, 2);
      return { p, u };
    };
    this.programs = [[make(flat(false)), make(flat(true))], [make(deepen(false)), make(deepen(true))]];
    this.vao = gl.createVertexArray();
  }
  upload(image: ImageBitmap, depth: Uint16Array | null, ids: IdTile | null): Tile {
    const gl = this.gl;
    const k = this.pool.findIndex((t) => !t.depth === !depth);
    const tile = k >= 0 ? this.pool.splice(k, 1)[0]! : { colour: this.texture(gl.RGBA8, SIDE, gl.LINEAR), depth: depth ? this.texture(gl.R16UI, TILE, gl.NEAREST) : null, ids: null, who: null, fresh: false };
    tile.ids = ids; tile.fresh = false;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tile.colour);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
    if (depth) {
      gl.bindTexture(gl.TEXTURE_2D, tile.depth);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TILE, TILE, gl.RED_INTEGER, gl.UNSIGNED_SHORT, depth);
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
    if (!this.gl.isTexture(t.colour)) return;
    if (this.pool.length < this.poolMax) this.pool.push(t); else this.drop(t);
  }
  private drop(t: Tile): void { this.gl.deleteTexture(t.colour); if (t.depth) this.gl.deleteTexture(t.depth); if (t.who) { this.gl.deleteTexture(t.who); this.whoCount--; } }
  /** Při změně metody zahodí zásobu textur, aby se hloubka nedržela zbytečně. */
  drain(): void { for (const t of this.pool.splice(0)) if (this.gl.isTexture(t.colour)) this.drop(t); }
  /** depth: dlaždice nesou hloubku a zapíšou ji (metoda A). */
  begin(c: Camera, depth: boolean): void {
    const gl = this.gl;
    this.calls = 0;
    gl.viewport(0, 0, c.w, c.h);
    gl.depthMask(true);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.pair = this.programs[depth ? 1 : 0]!;
    this.now = null;
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    // Hloubka se zapisuje jen při zapnutém testu; ALWAYS ji prostě nastaví.
    if (depth) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.ALWAYS); } else gl.disable(gl.DEPTH_TEST);
  }
  /** Sousední kusy počítají společnou hranu stejným výrazem, proto mezi nimi nevznikne spára. */
  piece(t: Tile, p: Piece, c: Camera, style: Style | null = null): void {
    const gl = this.gl, q = this.pair[style ? 1 : 0];
    if (q !== this.now) { gl.useProgram(q.p); this.now = q; }
    const u = q.u;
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

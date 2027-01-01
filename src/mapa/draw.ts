import { GUTTER, TILE, type Camera, type Piece } from './grid.ts';

const VS = `#version 300 es
uniform vec4 box; uniform vec4 tex; out highp vec2 uv;
void main(){ vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);
  gl_Position=vec4(c.x>.5?box.z:box.x,c.y>.5?box.w:box.y,0.,1.); uv=mix(tex.xy,tex.zw,c); }`;
/** Při zmenšení bere čtyři vzorky, aby mezi úrovněmi nic neblikalo; v měřítku 1 : 1 jediný přesný. */
const FS = `#version 300 es
precision highp float; uniform sampler2D map; uniform float spread; in highp vec2 uv; out vec4 o;
void main(){ if(spread==0.) { o=texture(map,uv); return; }
  o=.25*(texture(map,uv+vec2(-spread,-spread))+texture(map,uv+vec2(spread,-spread))+texture(map,uv+vec2(-spread,spread))+texture(map,uv+vec2(spread,spread))); }`;
const SIDE = TILE + 2 * GUTTER;
export const TEXTURE_BYTES = SIDE * SIDE * 4;

export class Painter {
  readonly gl: WebGL2RenderingContext;
  private u!: { box: WebGLUniformLocation; tex: WebGLUniformLocation; spread: WebGLUniformLocation };
  /** Uvolněné textury se použijí znovu, aby se za běhu nealokovalo. */
  private pool: WebGLTexture[] = [];
  private poolMax = 8;
  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('Prohlížeč neumí WebGL 2.');
    this.gl = gl;
    this.init();
  }
  init(): void {
    const gl = this.gl, p = gl.createProgram()!;
    this.pool = [];
    for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]] as const) { const q = gl.createShader(t)!; gl.shaderSource(q, s); gl.compileShader(q); gl.attachShader(p, q); }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) ?? 'shader');
    gl.useProgram(p);
    gl.bindVertexArray(gl.createVertexArray());
    const at = (n: string) => gl.getUniformLocation(p, n)!;
    this.u = { box: at('box'), tex: at('tex'), spread: at('spread') };
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }
  upload(image: ImageBitmap): WebGLTexture {
    const gl = this.gl;
    let t = this.pool.pop();
    if (t) gl.bindTexture(gl.TEXTURE_2D, t);
    else {
      t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, SIDE, SIDE);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
    return t;
  }
  /** Po obnově ztraceného kontextu staré textury neplatí a zahodí se. */
  release(t: WebGLTexture): void { if (!this.gl.isTexture(t)) return; if (this.pool.length < this.poolMax) this.pool.push(t); else this.gl.deleteTexture(t); }
  begin(c: Camera): void { const gl = this.gl; gl.viewport(0, 0, c.w, c.h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
  /** Sousední kusy počítají společnou hranu stejným výrazem, proto mezi nimi nevznikne spára. */
  piece(t: WebGLTexture, p: Piece, c: Camera): void {
    const gl = this.gl;
    const X = (u: number) => (((u - c.u) * c.scale) / c.w) * 2, Y = (v: number) => ((-(v - c.v) * c.scale) / c.h) * 2;
    const ratio = p.size / ((p.u1 - p.u0) * c.scale); // texelů na pixel
    gl.uniform4f(this.u.box, X(p.u0), Y(p.v0), X(p.u1), Y(p.v1));
    gl.uniform4f(this.u.tex, (p.sx + GUTTER) / SIDE, (p.sy + GUTTER) / SIDE, (p.sx + GUTTER + p.size) / SIDE, (p.sy + GUTTER + p.size) / SIDE);
    gl.uniform1f(this.u.spread, ratio > 1.0001 ? (Math.min(ratio, 2 * (ratio - 1)) * 0.25) / SIDE : 0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

import { ACTOR_FS, ACTOR_GLSL, BLOB_FS, BLOB_GLSL, BLOB_SIZE, FLAT } from './actorShader.ts';
import { PX_PER_M, project, type Camera } from './grid.ts';
import { WORLD_GLSL, program, uniforms } from './gl.ts';
import { STRIDE, car, pedestrian, type Model } from './models.ts';
import { PER_ACTOR, pose, type Actor } from './traffic.ts';

const NAMES = ['aPos', 'aNor', 'aKind', 'iPos', 'iDir', 'iA', 'iB', 'iC'] as const;
interface Batch { model: Model; car: boolean; actors: Actor[]; f: Float32Array; u: Uint32Array; buffer: WebGLBuffer; mesh: WebGLVertexArrayObject; blob: WebGLVertexArrayObject; shown: number }

/** Chodci a vozy: jedna sdílená geometrie na druh a jedno vykreslení všech kusů najednou. */
export class Objects {
  private batches: Batch[] = [];
  private body!: { p: WebGLProgram; u: Record<'uCam' | 'uDepth' | 'uFlat', WebGLUniformLocation | null> };
  private shade!: { p: WebGLProgram; u: Record<'uCam' | 'uDepth' | 'uBlob', WebGLUniformLocation | null> };
  private actors: { people: Actor[]; cars: Actor[] } = { people: [], cars: [] };
  mask = false;
  last = { people: 0, cars: 0, calls: 0, triangles: 0 };
  constructor(private gl: WebGL2RenderingContext) { this.init(); }
  init(): void {
    const gl = this.gl, a = program(gl, `${ACTOR_GLSL}${WORLD_GLSL}void main(){ gl_Position=screen(actor()); }`, ACTOR_FS, NAMES), b = program(gl, `${BLOB_GLSL}${WORLD_GLSL}void main(){ gl_Position=screen(blob()); }`, BLOB_FS, ['aCorner', 'iPos', 'iDir']);
    this.body = { p: a, u: uniforms(gl, a, ['uCam', 'uDepth', 'uFlat']) };
    this.shade = { p: b, u: uniforms(gl, b, ['uCam', 'uDepth', 'uBlob']) };
    this.batches = [];
    this.set(this.actors);
  }
  get count(): number { return this.actors.people.length + this.actors.cars.length; }
  get memory(): number { return this.batches.reduce((s, b) => s + b.model.data.byteLength + b.f.byteLength, 0); }
  set(list: { people: Actor[]; cars: Actor[] }): void {
    const gl = this.gl;
    for (const b of this.batches) { gl.deleteVertexArray(b.mesh); gl.deleteVertexArray(b.blob); gl.deleteBuffer(b.buffer); }
    this.actors = list;
    this.batches = [[pedestrian(), false, list.people] as const, [car(), true, list.cars] as const].filter(([, , l]) => l.length).map(([model, isCar, actors]) => {
      const f = new Float32Array(actors.length * PER_ACTOR), buffer = gl.createBuffer()!, own = gl.createBuffer()!, corner = gl.createBuffer()!;
      const instanced = (at: number, extra: boolean) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        const attr = (k: number, type: number, norm: boolean, o: number) => { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, 4, type, norm, PER_ACTOR * 4, o); gl.vertexAttribDivisor(k, 1); };
        attr(at, gl.FLOAT, false, 0); attr(at + 1, gl.FLOAT, false, 16);
        if (extra) for (let k = 0; k < 3; k++) attr(at + 2 + k, gl.UNSIGNED_BYTE, true, 32 + 4 * k);
      };
      const mesh = gl.createVertexArray()!;
      gl.bindVertexArray(mesh);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, f.byteLength, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, own); gl.bufferData(gl.ARRAY_BUFFER, model.data, gl.STATIC_DRAW);
      for (const [k, n, o] of [[0, 3, 0], [1, 3, 3], [2, 2, 6]] as const) { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, n, gl.FLOAT, false, STRIDE * 4, o * 4); }
      instanced(3, true);
      const blob = gl.createVertexArray()!;
      gl.bindVertexArray(blob);
      gl.bindBuffer(gl.ARRAY_BUFFER, corner); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      instanced(1, false);
      gl.bindVertexArray(null);
      return { model, car: isCar, actors, f, u: new Uint32Array(f.buffer), buffer, mesh, blob, shown: 0 };
    });
  }
  /** t v sekundách; bias v metrech ke kameře vyrovná hrubost hloubky. */
  draw(c: Camera, cam: readonly [number, number, number, number], range: { lo: number; hi: number }, bias: number, t: number): void {
    const gl = this.gl;
    const last = { people: 0, cars: 0, calls: 0, triangles: 0 };
    const hw = c.w / 2 / c.scale, hh = c.h / 2 / c.scale;
    for (const b of this.batches) {
      // Mimo výřez se nic neposílá; rozměr modelu v obraze je nejvýš 2,5 m.
      const r = (b.car ? 2.5 : 1.1) * PX_PER_M;
      let n = 0;
      for (const a of b.actors) {
        const o = n * PER_ACTOR;
        pose(a, b.car, t, b.f, b.u, o);
        const [u, v] = project(b.f[o]!, b.f[o + 1]! + 0.8, b.f[o + 2]!);
        if (Math.abs(u - cam[0]) < hw + r && Math.abs(v - cam[1]) < hh + r) n++;
      }
      b.shown = n;
      if (b.car) last.cars = n; else last.people = n;
      if (n) { gl.bindBuffer(gl.ARRAY_BUFFER, b.buffer); gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.f, 0, n * PER_ACTOR); }
    }
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    if (!this.mask) {
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
      gl.depthMask(false);
      gl.useProgram(this.shade.p);
      gl.uniform4f(this.shade.u.uCam, ...cam);
      for (const b of this.batches) if (b.shown) {
        // Stín leží na zemi, proto potřebuje větší rezervu než tělo.
        gl.uniform3f(this.shade.u.uDepth, range.lo, range.hi, bias + 0.04);
        const [bx, bz] = BLOB_SIZE[b.car ? 'vuz' : 'chodec'];
        gl.uniform2f(this.shade.u.uBlob, bx, bz);
        gl.bindVertexArray(b.blob); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.shown);
        last.calls++; last.triangles += 2 * b.shown;
      }
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
    gl.useProgram(this.body.p);
    gl.uniform4f(this.body.u.uCam, ...cam);
    gl.uniform3f(this.body.u.uDepth, range.lo, range.hi, bias);
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
    for (const b of this.batches) if (b.shown) {
      gl.uniform1i(this.body.u.uFlat, (b.car ? FLAT.car : 0) | (this.mask ? FLAT.mask : 0));
      gl.bindVertexArray(b.mesh); gl.drawArraysInstanced(gl.TRIANGLES, 0, b.model.vertices, b.shown);
      last.calls++; last.triangles += b.model.triangles * b.shown;
    }
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(null);
    this.last = last;
  }
}

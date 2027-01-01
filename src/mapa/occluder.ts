import type { Camera, Manifest } from './grid.ts';
import { WORLD_GLSL, program, uniforms } from './gl.ts';
import { inflate } from './unpacker.ts';

const VS = `in vec3 aPos; uniform float uStep; ${WORLD_GLSL} void main(){ gl_Position=screen(aPos*uStep); }`;
const FS = `precision lowp float; out vec4 o; void main(){ o=vec4(1.); }`;
/** Kolik pixelů obrazu kolem výřezu se načítá předem a v jaké vzdálenosti se buňka uvolní. */
const AHEAD = 512, KEEP = 2048;
interface Cell { vao: WebGLVertexArrayObject; buffers: WebGLBuffer[]; count: number; type: number; bytes: number }
type Info = NonNullable<Manifest['geometry']>['cells'][number];

/**
 * Metoda B: pomocná geometrie města jen do hloubky. Žádné materiály ani původní
 * generátor; soubory jsou vrcholy na 2 mm a indexy po buňkách obrazu.
 */
export class Occluder {
  private cells = new Map<string, Cell>();
  private loading = new Map<string, AbortController>();
  private retry = new Map<string, number>();
  private p!: WebGLProgram;
  private u!: Record<'uStep' | 'uCam' | 'uDepth', WebGLUniformLocation | null>;
  fetchMode: RequestCache = 'default';
  requests = 0; bytes = 0; peak = 0;
  last = { calls: 0, triangles: 0, missing: 0 };
  constructor(private gl: WebGL2RenderingContext, private m: Manifest, private base: string, private changed: () => void) { this.init(); }
  init(): void { this.p = program(this.gl, VS, FS, ['aPos']); this.u = uniforms(this.gl, this.p, ['uStep', 'uCam', 'uDepth']); }
  get memory(): number { let s = 0; for (const c of this.cells.values()) s += c.bytes; return s; }
  clear(): void { for (const a of this.loading.values()) a.abort(); this.loading.clear(); this.retry.clear(); for (const c of this.cells.values()) this.free(c); this.cells.clear(); }
  private free(c: Cell): void { const gl = this.gl; if (gl.isVertexArray(c.vao)) { gl.deleteVertexArray(c.vao); c.buffers.forEach((b) => gl.deleteBuffer(b)); } }
  private near(q: Info, c: Camera, margin: number): boolean {
    const hw = c.w / 2 / c.scale + margin, hh = c.h / 2 / c.scale + margin;
    return q.box[0]! < c.u + hw && q.box[2]! > c.u - hw && q.box[1]! < c.v + hh && q.box[3]! > c.v - hh;
  }
  get complete(): boolean { return this.last.missing === 0; }
  /** Je načtené všechno, co může zakrýt daný výřez? */
  covers(c: Camera): boolean { return this.m.geometry!.cells.every((q) => !this.near(q, c, 0) || this.cells.has(q.id)); }
  /** Zapíše hloubku města. Volá se po obrazu; barvu nemění. passive: jen kreslí, nic nenačítá ani neuvolňuje. */
  draw(c: Camera, cam: readonly [number, number, number, number], passive = false): void {
    const gl = this.gl, g = this.m.geometry!, d = this.m.depth!;
    let calls = 0, triangles = 0, missing = 0;
    gl.useProgram(this.p);
    gl.uniform1f(this.u.uStep, g.step);
    gl.uniform4f(this.u.uCam, ...cam);
    gl.uniform3f(this.u.uDepth, d.lo, d.hi, 0);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true);
    gl.colorMask(false, false, false, false);
    for (const q of g.cells) {
      const cell = this.cells.get(q.id);
      if (this.near(q, c, 0)) {
        if (!cell) missing++;
        else { gl.bindVertexArray(cell.vao); gl.drawElements(gl.TRIANGLES, cell.count, cell.type, 0); calls++; triangles += cell.count / 3; }
      }
      if (passive) continue;
      if (!cell && !this.loading.has(q.id) && this.loading.size < 4 && performance.now() > (this.retry.get(q.id) ?? 0) && this.near(q, c, AHEAD)) void this.load(q);
      if (cell && !this.near(q, c, KEEP)) { this.free(cell); this.cells.delete(q.id); }
    }
    gl.colorMask(true, true, true, true);
    if (!passive) this.last = { calls, triangles, missing };
  }
  private async load(q: Info): Promise<void> {
    const a = new AbortController();
    this.loading.set(q.id, a);
    this.requests++;
    try {
      const r = await fetch(`${this.base}${this.m.geometry!.path.replace('{id}', q.id)}?v=${this.m.build}`, { signal: a.signal, cache: this.fetchMode });
      if (!r.ok) throw new Error(String(r.status));
      const body = await r.arrayBuffer();
      this.bytes += body.byteLength;
      const raw = await inflate(body);
      if (this.loading.get(q.id) !== a) return;
      const [vertices, count] = new Uint32Array(raw, 0, 2) as unknown as [number, number], wide = vertices > 65535;
      const gl = this.gl, vao = gl.createVertexArray()!, vb = gl.createBuffer()!, ib = gl.createBuffer()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Int16Array(raw, 8, vertices * 4), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.SHORT, false, 8, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      const index = wide ? new Uint32Array(raw, 8 + vertices * 8, count) : new Uint16Array(raw, 8 + vertices * 8, count);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      this.cells.set(q.id, { vao, buffers: [vb, ib], count, type: wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, bytes: vertices * 8 + index.byteLength });
      this.peak = Math.max(this.peak, this.memory);
    } catch { if (!a.signal.aborted) { this.retry.set(q.id, performance.now() + 2000); setTimeout(this.changed, 2050); } } finally { if (this.loading.get(q.id) === a) this.loading.delete(q.id); }
    this.changed();
  }
}

import { ACTOR_DAY, ACTOR_FS, ACTOR_GLSL, BLOB_FS, BLOB_GLSL, BLOB_SIZE, FLAT } from './actorShader.ts';
import { PX_PER_M, project, type Camera } from './grid.ts';
import { WORLD_GLSL, program, uniforms } from './gl.ts';
import { LOCAL_GLSL, type LocalLight, type Row } from './localLight.ts';
import { CHOSEN } from './marks.ts';
import { STRIDE, car, pedestrian, type Model } from './models.ts';
import { PER_ACTOR, pose, type Actor } from './traffic.ts';

const NAMES = ['aPos', 'aNor', 'aKind', 'iPos', 'iDir', 'iA', 'iB', 'iC'] as const;
interface Batch extends Row { model: Model; actors: Actor[]; f: Float32Array; u: Uint32Array; mesh: WebGLVertexArrayObject; blob: WebGLVertexArrayObject; /** Který objekt je na kterém místě v bufferu. */ order: Uint16Array }
/** Pohyblivý objekt: druh a pořadí, stálé po dobu jedné zátěže. */
export interface Mover { car: boolean; index: number }
const YELLOW = `vec3(${CHOSEN.colour.map((v) => v.toFixed(4)).join(',')})`;
/** Kroužek na zemi pod vybraným objektem; poloosy elipsy v metrech. */
const RING_SIZE = { chodec: [0.62, 0.62], vuz: [2.4, 1.3] } as const;
const RING_VS = `uniform vec3 uPos; uniform vec3 uDir; uniform vec2 uSize; out vec2 vQ; ${WORLD_GLSL}
void main(){ vQ=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; vec3 side=normalize(vec3(-uDir.z,0.,uDir.x)), up=cross(side,uDir);
  gl_Position=screen(uPos+vQ.x*uSize.x*uDir+vQ.y*uSize.y*side+up*.02); }`;
const RING_FS = `precision highp float; in vec2 vQ; out vec4 o; void main(){ float r=length(vQ),w=fwidth(r); float a=smoothstep(.74-w,.74,r)*(1.-smoothstep(1.-w,1.,r)); if(a<=0.) discard; o=vec4(${YELLOW}*a,a); }`;
const PICK_FS = `precision highp float; precision highp int; flat in int vId; out vec4 o; void main(){ o=vec4(float(vId&255),float(vId>>8),0.,255.)/255.; }`;

/** Chodci a vozy: jedna sdílená geometrie na druh a jedno vykreslení všech kusů najednou. */
export class Objects {
  private batches: Batch[] = [];
  private body!: { p: WebGLProgram; u: Record<'uCam' | 'uDepth' | 'uFlat' | 'uChosen' | 'uSunDir' | 'uSunTone' | 'uSkyTone' | 'uGroundTone' | 'uHere' | 'uRow', WebGLUniformLocation | null> };
  /** Globální světlo objektů. Místní přidává `local`; vlastní stíny nevrhají. */
  lighting: typeof ACTOR_DAY = ACTOR_DAY;
  private who!: { p: WebGLProgram; u: Record<'uCam' | 'uDepth' | 'uFlat' | 'uBase', WebGLUniformLocation | null> };
  private ring!: { p: WebGLProgram; u: Record<'uCam' | 'uDepth' | 'uPos' | 'uDir' | 'uSize', WebGLUniformLocation | null>; vao: WebGLVertexArrayObject };
  /** Vybraný objekt; zvýrazní se kroužkem a žlutým nádechem. */
  chosen: Mover | null = null;
  /** Zvýraznění vybraného objektu jde vypnout. */
  glow = true;
  /** Osvětlení podle polohy (05D2); null u původního obrazu a starších sad. */
  local: LocalLight | null = null;
  /** Polohy pro tento snímek už jsou spočítané. */
  private placed = false;
  private shade!: { p: WebGLProgram; u: Record<'uCam' | 'uDepth' | 'uBlob', WebGLUniformLocation | null> };
  private actors: { people: Actor[]; cars: Actor[] } = { people: [], cars: [] };
  mask = false;
  last = { people: 0, cars: 0, calls: 0, triangles: 0 };
  constructor(private gl: WebGL2RenderingContext) { this.init(); }
  init(): void {
    const gl = this.gl, a = program(gl, `${LOCAL_GLSL}${ACTOR_GLSL}${WORLD_GLSL}uniform int uChosen; void main(){ gl_Position=screen(actor()); if(gl_InstanceID==uChosen) vColour=1.-(1.-vColour)*(1.-${YELLOW}*${CHOSEN.strength.toFixed(2)}); }`, ACTOR_FS, NAMES), b = program(gl, `${BLOB_GLSL}${WORLD_GLSL}void main(){ gl_Position=screen(blob()); }`, BLOB_FS, ['aCorner', 'iPos', 'iDir']);
    this.body = { p: a, u: uniforms(gl, a, ['uCam', 'uDepth', 'uFlat', 'uChosen', 'uSunDir', 'uSunTone', 'uSkyTone', 'uGroundTone', 'uHere', 'uRow']) };
    const w = program(gl, `${ACTOR_GLSL}${WORLD_GLSL}uniform int uBase; flat out int vId; void main(){ gl_Position=screen(actor()); vId=uBase+gl_InstanceID+1; }`, PICK_FS, NAMES), r = program(gl, RING_VS, RING_FS);
    this.who = { p: w, u: uniforms(gl, w, ['uCam', 'uDepth', 'uFlat', 'uBase']) };
    this.ring = { p: r, u: uniforms(gl, r, ['uCam', 'uDepth', 'uPos', 'uDir', 'uSize']), vao: gl.createVertexArray()! };
    this.shade = { p: b, u: uniforms(gl, b, ['uCam', 'uDepth', 'uBlob']) };
    this.batches = []; this.placed = false;
    this.set(this.actors);
  }
  has(q: Mover): boolean { return q.index < (q.car ? this.actors.cars : this.actors.people).length; }
  get count(): number { return this.actors.people.length + this.actors.cars.length; }
  get memory(): number { return this.batches.reduce((s, b) => s + b.model.data.byteLength + b.f.byteLength, 0); }
  set(list: { people: Actor[]; cars: Actor[] }): void {
    const gl = this.gl;
    for (const b of this.batches) { gl.deleteVertexArray(b.mesh); gl.deleteVertexArray(b.blob); gl.deleteVertexArray(b.points); gl.deleteBuffer(b.buffer); }
    this.placed = false;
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
      return { model, car: isCar, actors, f, u: new Uint32Array(f.buffer), buffer, mesh, blob, points: null, shown: 0, order: new Uint16Array(actors.length) };
    });
  }
  /** Spočítá polohy v čase t a do bufferu pošle jen objekty, které mohou zasáhnout výřez. */
  private cull(c: Camera, cam: readonly [number, number, number, number], t: number): void {
    const gl = this.gl, hw = c.w / 2 / c.scale, hh = c.h / 2 / c.scale;
    for (const b of this.batches) {
      // Mimo výřez se nic neposílá; rozměr modelu v obraze je nejvýš 2,5 m.
      const r = (b.car ? 2.5 : 1.1) * PX_PER_M;
      let n = 0;
      for (let i = 0; i < b.actors.length; i++) {
        const o = n * PER_ACTOR;
        pose(b.actors[i]!, b.car, t, b.f, b.u, o);
        const [u, v] = project(b.f[o]!, b.f[o + 1]! + 0.8, b.f[o + 2]!);
        if (Math.abs(u - cam[0]) < hw + r && Math.abs(v - cam[1]) < hh + r) b.order[n++] = i;
      }
      b.shown = n;
      if (n) { gl.bindBuffer(gl.ARRAY_BUFFER, b.buffer); gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.f, 0, n * PER_ACTOR); }
    }
  }
  /**
   * Nakreslí místo barev pořadová čísla objektů, se stejným hloubkovým testem jako
   * na obrazovce. Vrátí převod čísla na objekt; 0 znamená, že tu žádný není vidět.
   */
  identify(c: Camera, cam: readonly [number, number, number, number], range: { lo: number; hi: number }, bias: number, t: number): (n: number) => Mover | null {
    const gl = this.gl, starts: { base: number; car: boolean; order: Uint16Array }[] = [];
    this.cull(c, cam, t); this.placed = false;
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND);
    gl.useProgram(this.who.p);
    gl.uniform4f(this.who.u.uCam, ...cam);
    gl.uniform3f(this.who.u.uDepth, range.lo, range.hi, bias);
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
    let base = 0;
    for (const b of this.batches) if (b.shown) {
      gl.uniform1i(this.who.u.uFlat, b.car ? FLAT.car : 0);
      gl.uniform1i(this.who.u.uBase, base);
      gl.bindVertexArray(b.mesh); gl.drawArraysInstanced(gl.TRIANGLES, 0, b.model.vertices, b.shown);
      starts.push({ base, car: b.car, order: b.order.slice(0, b.shown) });
      base += b.shown;
    }
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(null);
    return (n) => { for (const s of starts) if (n > s.base && n <= s.base + s.order.length) return { car: s.car, index: s.order[n - s.base - 1]! }; return null; };
  }
  /** Před kreslením města: polohy tohoto snímku a světlo v místech objektů. */
  prepare(c: Camera, cam: readonly [number, number, number, number], t: number, light: (rows: readonly Row[], width: number) => void): void {
    if (!this.count) return;
    this.cull(c, cam, t); this.placed = true;
    light(this.batches, Math.max(this.actors.people.length, this.actors.cars.length));
  }
  /** Poloha a směr objektu, jak se naposledy poslaly na kartu, a jeho místo v textuře světla; null mimo výřez. */
  find(q: Mover): { at: number; f: Float32Array } | null {
    const b = this.batches.find((x) => x.car === q.car), at = b ? b.order.subarray(0, b.shown).indexOf(q.index) : -1;
    return at < 0 ? null : { at, f: b!.f.slice(at * PER_ACTOR, (at + 1) * PER_ACTOR) };
  }
  /** Polohy všech objektů ve výřezu v půdorysu, pro náhled map. */
  *places(): Generator<{ x: number; z: number; car: boolean }> { for (const b of this.batches) for (let i = 0; i < b.shown; i++) yield { x: b.f[i * PER_ACTOR]!, z: b.f[i * PER_ACTOR + 2]!, car: b.car }; }
  /** t v sekundách; bias v metrech ke kameře vyrovná hrubost hloubky. */
  draw(c: Camera, cam: readonly [number, number, number, number], range: { lo: number; hi: number }, bias: number, t: number): void {
    const gl = this.gl;
    const last = { people: 0, cars: 0, calls: 0, triangles: 0 };
    if (!this.placed) this.cull(c, cam, t);
    this.placed = false;
    for (const b of this.batches) if (b.car) last.cars = b.shown; else last.people = b.shown;
    const pick = this.glow ? this.chosen : null, at = (b: Batch) => (pick && pick.car === b.car ? b.order.subarray(0, b.shown).indexOf(pick.index) : -1);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    if (!this.mask) {
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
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
      for (const b of this.batches) {
        const k = at(b) * PER_ACTOR, u = this.ring.u;
        if (k < 0) continue;
        const [sx, sz] = RING_SIZE[b.car ? 'vuz' : 'chodec'];
        gl.useProgram(this.ring.p);
        gl.uniform4f(u.uCam, ...cam);
        gl.uniform3f(u.uDepth, range.lo, range.hi, bias + 0.06);
        gl.uniform3f(u.uPos, b.f[k]!, b.f[k + 1]!, b.f[k + 2]!);
        gl.uniform3f(u.uDir, b.f[k + 4]!, b.f[k + 5]!, b.f[k + 6]!);
        gl.uniform2f(u.uSize, sx, sz);
        gl.bindVertexArray(this.ring.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        last.calls++; last.triangles += 2;
      }
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
    gl.useProgram(this.body.p);
    gl.uniform4f(this.body.u.uCam, ...cam);
    gl.uniform3f(this.body.u.uDepth, range.lo, range.hi, bias);
    gl.uniform3f(this.body.u.uSunDir, ...this.lighting.dir); gl.uniform3f(this.body.u.uSunTone, ...this.lighting.tone.sun); gl.uniform3f(this.body.u.uSkyTone, ...this.lighting.tone.sky); gl.uniform3f(this.body.u.uGroundTone, ...this.lighting.tone.ground);
    const here = this.local?.result ?? null;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, here); gl.uniform1i(this.body.u.uHere, 0);
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
    for (const b of this.batches) if (b.shown) {
      gl.uniform1i(this.body.u.uRow, here ? (b.car ? 1 : 0) : -1);
      gl.uniform1i(this.body.u.uFlat, (b.car ? FLAT.car : 0) | (this.mask ? FLAT.mask : 0));
      gl.uniform1i(this.body.u.uChosen, at(b));
      gl.bindVertexArray(b.mesh); gl.drawArraysInstanced(gl.TRIANGLES, 0, b.model.vertices, b.shown);
      last.calls++; last.triangles += b.model.triangles * b.shown;
    }
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(null);
    this.last = last;
  }
}

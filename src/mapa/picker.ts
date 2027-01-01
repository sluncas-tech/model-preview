import type { Mover } from './objects.ts';

/**
 * Výběr podle skutečné viditelnosti: malé okolí dotyku se vykreslí mimo
 * obrazovku se stejnou hloubkou jako obraz a přečte se, čí pixely v něm zbyly.
 */
export class Picker {
  private gl: WebGL2RenderingContext;
  private fbo: WebGLFramebuffer | null = null;
  private colour: WebGLRenderbuffer | null = null;
  private depth: WebGLRenderbuffer | null = null;
  private size = [0, 0];
  constructor(gl: WebGL2RenderingContext) { this.gl = gl; }
  /** Po obnově kontextu. */
  init(): void { this.fbo = null; this.size = [0, 0]; }
  private open(w: number, h: number): void {
    const gl = this.gl;
    if (!this.fbo) { this.fbo = gl.createFramebuffer(); this.colour = gl.createRenderbuffer(); this.depth = gl.createRenderbuffer(); this.size = [0, 0]; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    if (this.size[0] === w && this.size[1] === h) return;
    this.size = [w, h];
    for (const [b, format, at] of [[this.colour, gl.RGBA8, gl.COLOR_ATTACHMENT0], [this.depth, gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]] as const) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, b);
      gl.renderbufferStorage(gl.RENDERBUFFER, format, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, b);
    }
  }
  /** Pomocná paměť po kontrole celého výřezu se vrátí. */
  free(): void { const gl = this.gl; gl.deleteFramebuffer(this.fbo); gl.deleteRenderbuffer(this.colour); gl.deleteRenderbuffer(this.depth); this.init(); }
  get bytes(): number { return this.size[0]! * this.size[1]! * 8; }
  /** backdrop vykreslí hloubku města, objects pořadová čísla objektů. */
  private render(w: number, h: number, backdrop: () => void, objects: () => (n: number) => Mover | null): (n: number) => Mover | null {
    const gl = this.gl;
    this.open(w, h);
    gl.viewport(0, 0, w, h);
    gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    backdrop();
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return objects();
  }
  /**
   * Nejbližší viditelný objekt ke středu čtverce o straně n (lichá), nejvýš radius
   * pixelů daleko. Čte se bez čekání na grafickou kartu, aby výběr nezdržel snímek.
   */
  async nearest(n: number, radius: number, backdrop: () => void, objects: () => (n: number) => Mover | null): Promise<Mover | null> {
    const gl = this.gl, name = this.render(n, n, backdrop, objects), px = new Uint8Array(n * n * 4), b = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, px.length, gl.STREAM_READ);
    gl.readPixels(0, 0, n, n, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const lost = () => new Error('Výběr se nepodařilo přečíst.'), until = performance.now() + 3000;
    if (!sync) throw lost();
    for (;;) {
      const s = gl.clientWaitSync(sync, 0, 0);
      if (s === gl.WAIT_FAILED || gl.isContextLost() || performance.now() > until) throw lost();
      if (s !== gl.TIMEOUT_EXPIRED) break;
      await new Promise((r) => setTimeout(r, 2));
    }
    gl.deleteSync(sync);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteBuffer(b);
    return name(nearestId(px, n, radius));
  }
  /** Které objekty jsou v celém výřezu opravdu vidět (aspoň `least` pixelů). Jen pro měření, na kartu čeká. */
  census(w: number, h: number, least: number, backdrop: () => void, objects: () => (n: number) => Mover | null): { people: number; cars: number } {
    const gl = this.gl, name = this.render(w, h, backdrop, objects), px = new Uint8Array(w * h * 4), count = new Map<number, number>();
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (let i = 0; i < px.length; i += 4) { const id = px[i]! | (px[i + 1]! << 8); if (id) count.set(id, (count.get(id) ?? 0) + 1); }
    const out = { people: 0, cars: 0 };
    for (const [id, c] of count) if (c >= least) { if (name(id)?.car) out.cars++; else out.people++; }
    return out;
  }
}
/** Číslo v RGBA čtverci n × n, které leží nejblíž středu; 0 = v dosahu nic není. */
export function nearestId(px: Uint8Array, n: number, radius: number): number {
  const m = (n - 1) / 2;
  let best = 0, d = radius * radius + 1e-6;
  for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++, i += 4) {
    const id = px[i]! | (px[i + 1]! << 8);
    if (!id) continue;
    const q = (x - m) ** 2 + (y - m) ** 2;
    if (q < d || (q === d && id < best)) { d = q; best = id; }
  }
  return best;
}

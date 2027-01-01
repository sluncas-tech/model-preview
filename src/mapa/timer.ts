/** Čas snímku na grafické kartě, pokud ho prohlížeč zpřístupní. Jinak zůstane prázdný. */
export class GpuTimer {
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private open: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;
  samples: number[] = [];
  constructor(private gl: WebGL2RenderingContext) { this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as typeof this.ext; }
  get available(): boolean { return !!this.ext; }
  begin(): void { if (!this.ext || this.open.length > 8) return; this.active = this.gl.createQuery(); this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.active!); }
  end(): void {
    const gl = this.gl, e = this.ext;
    if (!e) return;
    if (this.active) { gl.endQuery(e.TIME_ELAPSED_EXT); this.open.push(this.active); this.active = null; }
    const broken = gl.getParameter(e.GPU_DISJOINT_EXT) as boolean;
    while (this.open.length && gl.getQueryParameter(this.open[0]!, gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.open.shift()!;
      if (!broken) this.samples.push((gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6);
      gl.deleteQuery(q);
    }
  }
}

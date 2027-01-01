/** Čas snímku na grafické kartě, pokud ho prohlížeč zpřístupní. Jinak zůstane prázdný. */
export class GpuTimer {
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private open: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;
  /** Časy podle druhu práce; `samples` je skládání snímku. */
  by: Record<string, number[]> = {};
  private kinds: string[] = [];
  get samples(): number[] { return (this.by.snimek ??= []); }
  set samples(v: number[]) { this.by = { snimek: v }; }
  constructor(private gl: WebGL2RenderingContext) { this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as typeof this.ext; }
  get available(): boolean { return !!this.ext; }
  /** Mimo měření se nic nedotazuje. */
  enabled = false;
  /** Dotazy se nesmí vnořit; nový proto ukončí předchozí. */
  begin(kind = 'snimek'): void { if (!this.ext || !this.enabled || this.open.length > 24) return; if (this.active) this.end(); this.kinds.push(kind); this.active = this.gl.createQuery(); this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.active!); }
  end(): void {
    const gl = this.gl, e = this.ext;
    if (!e || !this.enabled) return;
    if (this.active) { gl.endQuery(e.TIME_ELAPSED_EXT); this.open.push(this.active); this.active = null; }
    const broken = gl.getParameter(e.GPU_DISJOINT_EXT) as boolean;
    while (this.open.length && gl.getQueryParameter(this.open[0]!, gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.open.shift()!, kind = this.kinds.shift()!;
      if (!broken) (this.by[kind] ??= []).push((gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6);
      gl.deleteQuery(q);
    }
  }
}

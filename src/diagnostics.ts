import type * as THREE from 'three';

/**
 * Měření přepnutí den → noc. Odděluje:
 *  - js: čas, po který je hlavní vlákno uvnitř renderer.render
 *  - preklad: část js strávená ve voláních, která čekají na překlad a sestavení shaderů
 *  - celkem: od začátku přepnutí po dokončení snímku (readPixels vynutí dokončení práce GPU)
 *  - gpu: čas GPU podle EXT_disjoint_timer_query_webgl2, pokud je dostupný
 */
export interface Phase { faze: string; celkem: number; js: number; preklad: number; programu: number; gpu: number | null; }
export interface NightReport {
  gpu: string; prohlizec: string; platno: string; svetel: number; trojuhelniku: number; studene: boolean; skryteOkno: boolean;
  faze: Phase[]; volani: Record<string, number>; nejdelsi: { volani: string; ms: number }[];
}

export interface Rig {
  renderer: THREE.WebGLRenderer;
  render: () => void;
  setNight: (night: boolean) => void;
  lights: () => number;
  /** Nechá stíny přepočítávat, nebo použije poslední mapu stínů. */
  shadows: (update: boolean) => void;
  /** Zapne noční náladu bez bodových světel (stejný počet programů jako ve dne). */
  lampsOnly: (visible: boolean) => void;
}

const COMPILE = ['shaderSource', 'compileShader', 'attachShader', 'linkProgram', 'getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getShaderInfoLog', 'getActiveUniform', 'getActiveAttrib', 'getUniformLocation', 'getAttribLocation'] as const;

export async function measureNight(rig: Rig, cold: boolean, triangles: number): Promise<NightReport> {
  const gl = rig.renderer.getContext() as WebGL2RenderingContext;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const calls: Record<string, number> = {};
  const slow: { volani: string; ms: number }[] = [];
  let inCompile = 0;
  const target = gl as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const name of COMPILE) {
    const original = target[name]!.bind(gl);
    target[name] = (...a: unknown[]) => {
      const t = performance.now();
      const r = original(...a);
      const d = performance.now() - t;
      inCompile += d;
      calls[name] = (calls[name] ?? 0) + d;
      if (d > 5) slow.push({ volani: name, ms: d });
      return r;
    };
  }
  const px = new Uint8Array(4);
  const pause = () => new Promise<void>((r) => setTimeout(r, 60));

  const frame = async (faze: string, before: () => void): Promise<Phase> => {
    await pause();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const programs = rig.renderer.info.programs?.length ?? 0;
    inCompile = 0;
    const q = ext ? gl.createQuery() : null;
    const t0 = performance.now();
    before();
    if (q) gl.beginQuery(ext!.TIME_ELAPSED_EXT, q);
    rig.render();
    if (q) gl.endQuery(ext!.TIME_ELAPSED_EXT);
    const t1 = performance.now();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const t2 = performance.now();
    let gpu: number | null = null;
    for (let i = 0; q && i < 100; i++) {
      await pause();
      if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
        if (!gl.getParameter(ext!.GPU_DISJOINT_EXT)) gpu = (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6;
        break;
      }
    }
    const r = (v: number) => Math.round(v * 10) / 10;
    return { faze, celkem: r(t2 - t0), js: r(t1 - t0), preklad: r(inCompile), programu: (rig.renderer.info.programs?.length ?? 0) - programs, gpu: gpu === null ? null : r(gpu) };
  };

  const none = () => {};
  const day = () => rig.setNight(false);
  const night = () => rig.setNight(true);
  const faze: Phase[] = [];
  faze.push(await frame('den, první snímek', day));
  faze.push(await frame('den, ustálený', none));
  faze.push(await frame('den, ustálený 2', none));
  // Rozpis volání patří jen prvnímu přepnutí na noc.
  for (const k of Object.keys(calls)) delete calls[k];
  slow.length = 0;
  faze.push(await frame('NOC, první přepnutí', night));
  const volani = Object.fromEntries(Object.entries(calls).filter(([, v]) => v > 0.5).map(([k, v]) => [k, Math.round(v)]));
  const nejdelsi = [...slow].sort((a, b) => b.ms - a.ms).slice(0, 6).map((s) => ({ ...s, ms: Math.round(s.ms) }));
  faze.push(await frame('noc, ustálený', none));
  faze.push(await frame('noc, ustálený 2', none));
  faze.push(await frame('zpět na den', day));
  faze.push(await frame('NOC, druhé přepnutí', night));
  faze.push(await frame('zpět na den 2', day));
  faze.push(await frame('NOC, třetí přepnutí', night));
  rig.shadows(false);
  faze.push(await frame('noc bez přepočtu stínů', none));
  faze.push(await frame('den bez přepočtu stínů', day));
  rig.shadows(true);
  faze.push(await frame('noční nálada bez lamp', () => { night(); rig.lampsOnly(false); }));
  day();
  for (const name of COMPILE) delete target[name];

  return {
    gpu: String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
    prohlizec: navigator.userAgent, platno: `${gl.drawingBufferWidth} × ${gl.drawingBufferHeight}`,
    svetel: rig.lights(), trojuhelniku: triangles, studene: cold, skryteOkno: document.hidden, faze, volani, nejdelsi,
  };
}

export function formatReport(r: NightReport): string {
  const n = (v: number | null) => (v === null ? '–' : v.toFixed(0)).padStart(8);
  return [
    `GPU: ${r.gpu}`, `Plátno: ${r.platno}, lamp: ${r.svetel}, trojúhelníků: ${Math.round(r.trojuhelniku / 1000)} tis.`,
    `Mezipaměť shaderů: ${r.studene ? 'obejitá' : 'ponechaná'}${r.skryteOkno ? '; okno bylo skryté' : ''}`, '',
    `${'fáze (ms)'.padEnd(26)}${['celkem', 'js', 'překlad', 'gpu', 'program'].map((s) => s.padStart(8)).join('')}`,
    ...r.faze.map((f) => f.faze.padEnd(26) + n(f.celkem) + n(f.js) + n(f.preklad) + n(f.gpu) + String(f.programu).padStart(8)), '',
    `První noc, volání: ${Object.entries(r.volani).map(([k, v]) => `${k} ${v} ms`).join(', ') || 'žádné nad 0,5 ms'}`,
  ].join('\n');
}

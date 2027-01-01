/** Společná zkušební trasa pro 3D i 2D a vyhodnocení časů snímků. Bez závislostí. */
import { project } from './grid.ts';

/** čas (s), světový bod (x, z) ve výšce 1,5 m, měřítko v CSS px/m */
const STOPS: readonly (readonly [number, number, number, number])[] = [
  [0, 3, -4, 10.3], [3, -24, 8, 10.3], [6, 24, -6, 10.3], [8, 6, -4, 36], [12, -28, 12, 36], [14, -22, 10, 18],
  [17, 30, -16, 18], [19, 3, -8, 9], [21, 14, -26, 14], [23, 14, -30, 36], [26, 32, -16, 36], [28, 3, -4, 10.3],
];
export const ROUTE_SECONDS = STOPS[STOPS.length - 1]![0];
/** Poloha na trase: střed pohledu v pixelech průmětu a měřítko v CSS px/m. */
export function routeAt(t: number): { u: number; v: number; pxm: number } {
  let k = 1;
  while (k < STOPS.length - 1 && t > STOPS[k]![0]) k++;
  const a = STOPS[k - 1]!, b = STOPS[k]!;
  const q = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))), e = q * q * (3 - 2 * q);
  const mix = (i: 1 | 2) => a[i] + (b[i] - a[i]) * e;
  const [u, v] = project(mix(1), 1.5, mix(2));
  return { u, v, pxm: Math.exp(Math.log(a[3]) + (Math.log(b[3]) - Math.log(a[3])) * e) };
}

export interface FrameReport { frames: number; seconds: number; fps: number; median: number; p95: number; max: number; over20: number; over34: number; workMedian: number; workP95: number }
export const quantile = (v: readonly number[], q: number): number => {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] ?? s[0]!;
};
/** intervals = čas mezi snímky, work = čas skriptu uvnitř snímku; obojí v ms. */
export function summarize(intervals: readonly number[], work: readonly number[]): FrameReport {
  const sum = intervals.reduce((a, b) => a + b, 0), r = (x: number) => Math.round(x * 100) / 100;
  const over = (ms: number) => intervals.filter((x) => x > ms).length;
  return { frames: intervals.length, seconds: r(sum / 1000), fps: r((intervals.length * 1000) / Math.max(1, sum)), median: r(quantile(intervals, 0.5)), p95: r(quantile(intervals, 0.95)), max: r(Math.max(0, ...intervals)), over20: over(20), over34: over(34), workMedian: r(quantile(work, 0.5)), workP95: r(quantile(work, 0.95)) };
}
/** Projede trasu po snímcích prohlížeče. Poloha závisí na čase, takže pomalé zařízení snímky vynechá, ne zpomalí. */
export function runRoute(frame: (p: { u: number; v: number; pxm: number }, t: number) => void, raw?: { intervals: number[]; work: number[] }): Promise<FrameReport> {
  return new Promise((done) => {
    const intervals: number[] = [], work: number[] = [];
    let start = -1, last = -1;
    const tick = (now: number) => {
      if (start < 0) start = now; else intervals.push(now - last);
      last = now;
      const t = (now - start) / 1000;
      if (t >= ROUTE_SECONDS) { if (raw) Object.assign(raw, { intervals, work }); return done(summarize(intervals, work)); }
      const w = performance.now();
      frame(routeAt(t), t);
      work.push(performance.now() - w);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
/** Údaje o prostředí pro zprávu. */
export function environment(gl: WebGLRenderingContext | WebGL2RenderingContext | null): Record<string, string> {
  const e = gl?.getExtension('WEBGL_debug_renderer_info');
  return {
    prohlizec: navigator.userAgent, gpu: gl ? String(gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'není',
    okno: `${innerWidth} × ${innerHeight} CSS px`, dpr: String(devicePixelRatio), displej: `${screen.width} × ${screen.height} CSS px`,
  };
}

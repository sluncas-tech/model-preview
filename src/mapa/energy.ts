/**
 * Režimy měření energie (iterace 05E0) a časovaný průjezd. Jen řídí, co a jak
 * dlouho se kreslí; renderer ani stíny nemění. Bez závislosti na GPU, proto
 * stejnou tabulku čte i nástroj na počítači a testy.
 */
export interface Mode {
  id: string; name: string;
  /** Denní doba na začátku. */ hour: number;
  /** Hodin dne za sekundu, 0 = slunce stojí. */ rate: number;
  /** Po tolika hodinách se denní úsek vrátí na začátek. */ span: number;
  lamps: boolean;
  /** Nakreslí se jediný snímek a smyčka stojí. */ still: boolean;
  /** Strop snímků za sekundu; jen zkušební přepínač. */ fps: number | null;
  seconds: number;
  /** Délku nejde změnit, protože ji určuje celý den. */ fixed?: boolean;
  /** Denní doby, ve kterých se před měřením projede trasa kvůli cache. */ warm: readonly number[];
}
/** Den za čtyři minuty, stejně rychle jako v nabídce prohlížeče. */
const DAY_RATE = 24 / 240;
const still = { rate: 0, span: 24, still: true, fps: null, seconds: 60, warm: [] }, drive60 = { rate: 0, span: 24, still: false, fps: null, seconds: 60 };
export const MODES: readonly Mode[] = [
  { id: 'E0', name: 'statický denní obraz, renderer stojí', hour: 15.5, lamps: false, ...still },
  { id: 'E0N', name: 'statický noční obraz se světly, renderer stojí', hour: 22, lamps: true, ...still },
  { id: 'E1', name: 'den, pevné slunce 15.30', hour: 15.5, lamps: false, ...drive60, warm: [15.5] },
  // 10.30 až 16.30: celé za dne a skončí dřív, než se začnou načítat večerní světla.
  { id: 'E2', name: 'den, dynamické stíny 10.30 až 16.30', hour: 10.5, lamps: false, ...drive60, rate: DAY_RATE, span: 6, warm: [13.5] },
  { id: 'E3', name: 'noc 22.00 bez umělých světel', hour: 22, lamps: false, ...drive60, warm: [22] },
  { id: 'E4', name: 'noc 22.00, všechna umělá světla', hour: 22, lamps: true, ...drive60, warm: [22] },
  { id: 'E5', name: 'celý den za 4 minuty od 5.00', hour: 5, lamps: true, ...drive60, rate: DAY_RATE, seconds: 240, fixed: true, warm: [13.5, 22] },
  { id: 'E6', name: 'noc 22.00, všechna umělá světla, nejvýš 30 FPS', hour: 22, lamps: true, ...drive60, fps: 30, warm: [22] },
];
/** Jméno skupiny v souhrnu: běhy bez D2 i starší protokoly bez tohoto údaje si nechávají původní. */
export const label = (id: string, d2?: boolean): string => (d2 ? `${id}+D2` : id);
export interface Step { mode: Mode; r: number; d2: boolean }
/** Pořadí běhů. Při srovnání D2 jdou oba stavy hned po sobě a kdo je první, se střídá mezi režimy i opakováními. */
export function planRuns(modes: readonly Mode[], repeats: number, d2: 'vyp' | 'zap' | 'srovnat'): Step[] {
  return Array.from({ length: repeats }, (_, r) => modes.flatMap((mode, i) => (d2 === 'srovnat' ? ((r + i) % 2 ? [true, false] : [false, true]) : [d2 === 'zap']).map((q) => ({ mode, r: r + 1, d2: q })))).flat();
}
export const hourAt = (m: Mode, t: number): number => (m.hour + (m.rate ? (m.rate * t) % m.span : 0)) % 24;

/** Úkol od nástroje na počítači. */
export type Job = { akce: 'mer'; beh: number; rezim: string; delka: number; metoda: 'A' | 'B'; zatez: [number, number]; /** Světlo na objektech podle polohy (05D2). */ d2?: boolean } | { akce: 'cekej'; text: string } | { akce: 'konec'; text: string };
/** Značky jsou v čase telefonu (ms od 1970), stejné hodiny čte i vzorkování přes ADB. */
export interface Driven { start: number; stop: number; intervals: number[]; work: number[] }
/** Snímek se vynechá, když od posledního neuplynula skoro celá perioda; 4 ms jsou rezerva na kolísání. */
export const due = (since: number, fps: number | null): boolean => !fps || since >= 1000 / fps - 4;
export function drive(seconds: number, fps: number | null, frame: (t: number) => void): Promise<Driven> {
  return new Promise((done, fail) => {
    const r: Driven = { start: 0, stop: 0, intervals: [], work: [] };
    let start = -1, last = -1;
    const tick = (now: number) => {
      const t = start < 0 ? 0 : (now - start) / 1000;
      if (t >= seconds) { r.stop = Date.now(); done(r); return; }
      if (start < 0 || due(now - last, fps)) {
        if (start < 0) { start = now; r.start = Date.now(); } else r.intervals.push(now - last);
        last = now;
        const w = performance.now();
        try { frame(t); } catch (e) { fail(e); return; }
        r.work.push(performance.now() - w);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
export async function stand(seconds: number): Promise<Driven> {
  const start = Date.now();
  await new Promise((r) => setTimeout(r, seconds * 1000));
  return { start, stop: Date.now(), intervals: [], work: [] };
}
/** Spojení s nástrojem jde přes ADB tunel; po výpadku Wi-Fi se zkouší znovu. */
export async function talk(path: string, body?: unknown): Promise<unknown> {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(`/energie/${path}`, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.status === 404) throw new Error('Stránku musí řídit nástroj: npm run energie -- mereni');
      if (r.ok) return await r.json();
    } catch (e) { if (!(e instanceof TypeError) || k > 60) throw e; }
    await new Promise((q) => setTimeout(q, 3000));
  }
}

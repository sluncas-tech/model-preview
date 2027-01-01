import { TILE } from './grid.ts';

/**
 * Umělé světlo (iterace 05D1b): pět skupin podle času rozsvěcování, jejich časy a
 * formát dlaždic. Bez závislostí na GPU; používá ho baker, klient i testy.
 */
type V3 = readonly [number, number, number];
export interface Group { id: string; name: string; /** Lineární barva světla; osvit dlaždic je jen skalár. */ colour: V3; /** Náběh od–do a útlum od–do v hodinách. */ on: readonly [number, number]; off: readonly [number, number] }
const lin = (h: number): V3 => [16, 8, 0].map((s) => { const c = ((h >> s) & 255) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as unknown as V3;
/** Časy jsou experimentální hodnoty. Mezi 21.36 a 22.24 svítí všechno. */
export const GROUPS: readonly Group[] = [
  { id: 'vylohy', name: 'Výlohy a první okna', colour: lin(0xffc37a), on: [17.9, 18.7], off: [22.4, 23.2] },
  { id: 'okna', name: 'Další okna', colour: lin(0xffac5c), on: [18.6, 19.6], off: [23.2, 24.2] },
  { id: 'lampy', name: 'Pouliční lampy', colour: lin(0xffb872), on: [19, 19.5], off: [4.7, 5.3] },
  { id: 'podniky', name: 'Večerní podniky', colour: lin(0xff8e4e), on: [19.5, 20.3], off: [1, 1.8] },
  { id: 'pozdni', name: 'Pozdní světla', colour: lin(0xffa260), on: [20.6, 21.6], off: [3, 4.2] },
];
export const NEON: V3 = lin(0xff2f3a);
/** Hodiny od poledne, aby se večer a ráno daly porovnávat bez přechodu přes půlnoc. */
const noon = (h: number) => (((h - 12) % 24) + 24) % 24;
const ease = (q: number) => { const t = Math.min(1, Math.max(0, q)); return t * t * (3 - 2 * t); };
/** Intenzita skupiny 0–1 v dané hodině. */
export function intensityAt(g: Group, hour: number): number {
  const t = noon(hour), ramp = ([a, b]: readonly [number, number]) => ease((t - noon(a)) / (noon(b) - noon(a)));
  return ramp(g.on) * (1 - ramp(g.off));
}
/** Bude v nejbližších `ahead` hodinách svítit aspoň jedna skupina? */
export function soon(hour: number, ahead: number): boolean { for (let k = 0; k <= 8; k++) if (GROUPS.some((g) => intensityAt(g, hour + (ahead * k) / 8) > 0)) return true; return false; }

/** Osvit má poloviční rozlišení dlaždice a pixel přesahu ze sousedů. Ukládá se odmocnina z podílu LIGHT_MAX. */
export const HALF = TILE / 2, FIELD = HALF + 2, LIGHT_MAX = 12;
/** Svítící plochy v plném rozlišení: 1 + skupina · 50 + síla 0–49, 0 = nesvítí. Síla je odmocnina z podílu GLOW_MAX. */
export const GLOW_STEPS = 50, GLOW_MAX = 6;
export const glowCode = (group: number, strength: number): number => (strength > 0 ? 1 + group * GLOW_STEPS + Math.min(GLOW_STEPS - 1, Math.max(1, Math.round(strength * (GLOW_STEPS - 1)))) : 0);
export const glowOf = (v: number): { group: number; strength: number } => (v ? { group: Math.floor((v - 1) / GLOW_STEPS), strength: ((v - 1) % GLOW_STEPS) / (GLOW_STEPS - 1) } : { group: 0, strength: 0 });
const N = FIELD * FIELD;
/** Předpověď podle sousedů jako u hloubky, na 8 bitů. */
function predict(v: Uint8Array, i: number, x: number, y: number): number {
  if (!y) return x ? v[i - 1]! : 0;
  if (!x) return v[i - FIELD]!;
  const a = v[i - 1]!, b = v[i - FIELD]!, c = v[i - FIELD - 1]!, hi = Math.max(a, b), lo = Math.min(a, b);
  return c >= hi ? lo : c <= lo ? hi : a + b - c;
}
/** Jeden soubor na dlaždici: bitová maska neprázdných částí a jen ty části. Prázdná dlaždice soubor nemá (null). */
export function packLamps(fields: readonly (Uint8Array | null)[], glow: Uint8Array | null): Uint8Array<ArrayBuffer> | null {
  const used = GROUPS.map((_, g) => fields[g] ?? null).map((f) => (f?.some((v) => v) ? f : null)), shine = glow?.some((v) => v) ? glow : null;
  const mask = used.reduce((m, f, g) => m | (f ? 1 << g : 0), 0) | (shine ? 1 << GROUPS.length : 0);
  if (!mask) return null;
  const out = new Uint8Array(1 + used.filter(Boolean).length * N + (shine ? TILE * TILE : 0));
  out[0] = mask;
  let o = 1;
  for (const f of used) if (f) { for (let y = 0, i = 0; y < FIELD; y++) for (let x = 0; x < FIELD; x++, i++) out[o + i] = f[i]! - predict(f, i, x, y); o += N; }
  if (shine) out.set(shine, o);
  return out;
}
/** Rozbalené pro kartu: první čtyři skupiny střídavě v RGBA, pátá a svítící plochy zvlášť. */
export interface LampTile { mask: number; four: Uint8Array<ArrayBuffer> | null; fifth: Uint8Array<ArrayBuffer> | null; glow: Uint8Array<ArrayBuffer> | null }
export function unpackLamps(raw: Uint8Array): LampTile {
  const mask = raw[0]!, bits = GROUPS.reduce((n, _, g) => n + ((mask >> g) & 1), 0), shine = (mask >> GROUPS.length) & 1;
  if (!mask || raw.length !== 1 + bits * N + shine * TILE * TILE) throw new Error('Poškozené umělé světlo.');
  const four = mask & 15 ? new Uint8Array(4 * N) : null;
  let fifth: Uint8Array<ArrayBuffer> | null = null, o = 1;
  for (let g = 0; g < GROUPS.length; g++) {
    if (!(mask & (1 << g))) continue;
    const f = new Uint8Array(N);
    for (let y = 0, i = 0; y < FIELD; y++) for (let x = 0; x < FIELD; x++, i++) f[i] = raw[o + i]! + predict(f, i, x, y);
    if (g < 4) for (let i = 0; i < N; i++) four![4 * i + g] = f[i]!; else fifth = f;
    o += N;
  }
  return { mask, four, fifth, glow: shine ? raw.slice(o) : null };
}
/** Statický zdroj v manifestu zdrojů; slouží i budoucímu osvětlení pohyblivých objektů. */
export interface LampSource { id: number; kind: string; group: number; /** Odkud svítí, v metrech; u oken těsně před fasádou. */ position: V3; /** Směr u plošných zdrojů, null = všemi směry. */ normal: V3 | null; /** Svítivost ve stejných jednotkách jako slunce v sun.ts na vzdálenost 1 m. */ power: number; reach: number; /** Dům nebo kostel, 0 = ulice. */ building: number; /** Poloměr záře v metrech, 0 = bez záře. */ halo: number }

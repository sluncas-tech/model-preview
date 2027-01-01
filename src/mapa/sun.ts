/**
 * Den na jednom místě: dráha slunce, tónování a rozvrh stínových stavů.
 * Bez závislostí, používá ho klient, 3D reference, baker i testy.
 */
type V3 = readonly [number, number, number];
const RAD = Math.PI / 180;
/** Věrohodná parametrická dráha: zeměpisná šířka střední Itálie a deklinace začátku května. Bez kalendáře. */
const LATITUDE = 43 * RAD, DECLINATION = 15 * RAD;
export const wrap = (h: number): number => ((h % 24) + 24) % 24;
export interface Sun { /** Směr ke slunci; +X východ, +Y nahoru, +Z jih. */ dir: V3; /** Stupně od severu po směru hodin. */ azimuth: number; /** Stupně nad obzorem. */ altitude: number }
export function sunAt(hour: number): Sun {
  const t = (wrap(hour) - 12) * 15 * RAD, c = Math.cos(DECLINATION), s = Math.sin(DECLINATION);
  const east = -c * Math.sin(t), up = Math.sin(LATITUDE) * s + Math.cos(LATITUDE) * c * Math.cos(t), south = Math.sin(LATITUDE) * c * Math.cos(t) - Math.cos(LATITUDE) * s;
  return { dir: [east, up, south], azimuth: (Math.atan2(east, -south) / RAD + 360) % 360, altitude: Math.asin(up) / RAD };
}
const half = Math.acos(-Math.tan(LATITUDE) * Math.tan(DECLINATION)) / RAD / 15;
export const SUNRISE = 12 - half, SUNSET = 12 + half;
/** Nejnižší výška pro výpočet stínů. Pod ní se směr nesklání, jen přímé světlo dál slábne do nuly na obzoru. */
export const LOWEST = 4;
export function shadowDir(hour: number): V3 {
  const { dir: [x, , z], altitude } = sunAt(hour), a = Math.max(altitude, LOWEST) * RAD, f = Math.cos(a) / Math.hypot(x, z);
  return [x * f, Math.sin(a), z * f];
}

/** Barva světla v lineárních složkách včetně síly a expozice. */
export interface Tone { sun: V3; sky: V3; ground: V3 }
interface Key { at: number; sun: number; sunPower: number; sky: number; ground: number; power: number; exposure: number }
/** Klíče podle výšky slunce ve stupních. Horní je dosavadní denní světlo scény, dolní je měsíčná noc bez stínů. */
const KEYS: readonly Key[] = [
  { at: -14, sun: 0xff6a3a, sunPower: 0, sky: 0x5f7fb8, ground: 0x3c3a50, power: 2.1, exposure: 1.15 },
  { at: -6, sun: 0xff6a3a, sunPower: 0, sky: 0x7c8cc8, ground: 0x5a5468, power: 1.95, exposure: 1.08 },
  { at: 0, sun: 0xff7a40, sunPower: 0, sky: 0xa8a4cc, ground: 0x8a7480, power: 2.1, exposure: 1.1 },
  { at: 5, sun: 0xff9a55, sunPower: 2.6, sky: 0xc4bcd4, ground: 0x9c8074, power: 2.15, exposure: 1.08 },
  { at: 15, sun: 0xffc98c, sunPower: 3.4, sky: 0xc6d2e8, ground: 0xa08a70, power: 1.9, exposure: 1 },
  { at: 35, sun: 0xffe3b8, sunPower: 3.9, sky: 0xcfe0f2, ground: 0xa98f6c, power: 1.75, exposure: 0.92 },
];
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const split = (h: number): V3 => [linear((h >> 16) / 255), linear(((h >> 8) & 255) / 255), linear((h & 255) / 255)];
export function toneAt(altitude: number): Tone {
  let k = 1;
  while (k < KEYS.length - 1 && altitude > KEYS[k]!.at) k++;
  const a = KEYS[k - 1]!, b = KEYS[k]!, q = Math.min(1, Math.max(0, (altitude - a.at) / (b.at - a.at)));
  const mix = (x: number, y: number) => x + (y - x) * q, e = mix(a.exposure, b.exposure);
  const colour = (x: number, y: number, p: number): V3 => { const s = split(x), t = split(y); return [0, 1, 2].map((i) => mix(s[i]!, t[i]!) * p * e) as unknown as V3; };
  const power = mix(a.power, b.power);
  return { sun: colour(a.sun, b.sun, mix(a.sunPower, b.sunPower)), sky: colour(a.sky, b.sky, power), ground: colour(a.ground, b.ground, power) };
}
/** Pevné denní světlo iterací 02 až 05C, pro původní obraz. */
export const DAY: { dir: V3; tone: Tone } = { dir: [-34, 62, 48].map((v) => v / Math.hypot(34, 62, 48)) as unknown as V3, tone: toneAt(90) };

/** Podle stínu osmimetrového domu se určuje, jak často se stíny přepočítají. */
export const HEIGHT = 8;
/** Dovolený posun konce stínu mezi dvěma stavy v metrech: půl metru a 3 % délky, dlouhý stín snese víc. */
export const allowed = (h: number): number => { const [x, y] = tip(h); return 0.5 + 0.03 * Math.hypot(x, y); };
const tip = (h: number): [number, number] => { const [x, y, z] = shadowDir(h); return [(-x / y) * HEIGHT, (-z / y) * HEIGHT]; };
/** O kolik metrů se mezi dvěma časy posune konec stínu. */
export const drift = (a: number, b: number): number => { const p = tip(a), q = tip(b); return Math.hypot(p[0] - q[0], p[1] - q[1]); };
/**
 * Časy stínových stavů od východu do západu: hustě při nízkém slunci, řídce kolem
 * poledne. `least` v hodinách je nejkratší krok, který zrychlený den dovolí spočítat.
 */
export function schedule(least = 0): number[] {
  const out = [SUNRISE], tiny = 1 / 240;
  while (out[out.length - 1]! < SUNSET) {
    const a = out[out.length - 1]!;
    let b = a, sum = 0;
    while (b < SUNSET && (b - a < least || sum < allowed(a))) { sum += drift(b, Math.min(SUNSET, b + tiny)); b = Math.min(SUNSET, b + tiny); }
    // Poslední zbytek kratší než půl kroku se připojí k předchozímu stavu.
    if (SUNSET - b < (b - a) / 2) b = SUNSET;
    out.push(b);
  }
  return out;
}
export const clockText = (h: number): string => { const m = Math.floor(wrap(h) * 60 + 1e-6); return `${Math.floor(m / 60)}.${String(m % 60).padStart(2, '0')}`; };

/**
 * Výpočty k měření energie (iterace 05E0): čtení výstupu telefonu, jednotky,
 * znaménko a integrace. Bez závislostí; používá je nástroj tools/energie.mjs i testy.
 * Co telefon nedodá, zůstává null, nic se nedopočítává.
 */
export interface Sample { /** Monotónní čas telefonu v s. */ t: number; /** Proud tak, jak ho telefon vrátil. */ current: number | null; /** Napětí z teplotní zóny vbat, mV. */ vbat: number | null; /** Nejteplejší čidlo GPU, °C. */ gpuC: number | null; /** Podíl času, kdy GPU pracovala, v %. */ gpuBusy: number | null }
export interface State { t: number; /** ms od 1970 podle hodin telefonu. */ epoch: number | null; voltage: number | null; counter: number | null; temperature: number | null; level: number | null; status: number | null; powered: string[]; /** Někdo hodnoty přepsal příkazem dumpsys battery set. */ simulated: boolean; /** Procesorový čas vzorkování od jeho začátku, s. */ cpu: number | null }
export interface Recording { interval: number; samples: Sample[]; states: State[] }

const int = (v: string | undefined): number | null => (v !== undefined && /^-?\d+$/.test(v.trim()) ? Number(v) : null);
export function parseBattery(text: string): Omit<State, 't' | 'epoch' | 'cpu'> {
  const get = (k: string) => new RegExp(`^\\s*${k}:\\s*(.*?)\\s*$`, 'mi').exec(text)?.[1];
  const temp = int(get('temperature')), powered = [...text.matchAll(/^\s*(AC|USB|Wireless|Dock) powered:\s*true/gim)].map((q) => q[1]!);
  return { voltage: int(get('voltage')), counter: int(get('Charge counter')), temperature: temp === null ? null : temp / 10, level: int(get('level')), status: int(get('status')), powered, simulated: /UPDATES STOPPED/i.test(text) };
}
/** Součet časů z příkazu `times`: řádky ve tvaru 0m01.13s 0m01.95s. */
export function parseTimes(text: string): number | null {
  const v = [...text.matchAll(/(\d+)m([\d.]+)s/g)];
  return v.length ? v.reduce((a, q) => a + Number(q[1]) * 60 + Number(q[2]), 0) : null;
}
/** Skládá řádky z telefonu do vzorků. Blok stavu začíná „B“, řádek „K“ v něm odděluje `times` a „E“ ho končí. */
export class Reader {
  readonly samples: Sample[] = [];
  readonly states: State[] = [];
  private block: string[] | null = null;
  line(raw: string): void {
    const s = raw.trimEnd();
    if (/^B /.test(s)) { this.block = [s]; return; }
    if (this.block) {
      if (s !== 'E') { this.block.push(s); return; }
      const [head, ...rest] = this.block, cut = rest.indexOf('K'), q = head!.split(' ');
      this.block = null;
      const t = Number(q[1]), ns = Number(q[2]);
      if (Number.isFinite(t) && cut >= 0) this.states.push({ t, epoch: ns > 1e17 ? ns / 1e6 : null, ...parseBattery(rest.slice(0, cut).join('\n')), cpu: parseTimes(rest.slice(cut).join('\n')) });
      return;
    }
    if (!/^S \d/.test(s)) return;
    // S čas|proud|vbat|gpu0|gpu1|busy celkem
    const f = s.slice(2).split('|'), t = Number(f[0]), gpu = [int(f[3]), int(f[4])].filter((v): v is number => v !== null && v > 0), b = (f[5] ?? '').trim().split(/\s+/).map(Number);
    if (Number.isFinite(t)) this.samples.push({ t, current: int(f[1]), vbat: int(f[2]), gpuC: gpu.length ? Math.max(...gpu) / 1000 : null, gpuBusy: b.length === 2 && b[1]! > 0 ? (100 * b[0]!) / b[1]! : null });
  }
}

const median = (v: readonly number[]): number => { const s = [...v].sort((a, b) => a - b), k = s.length >> 1; return s.length % 2 ? s[k]! : (s[k - 1]! + s[k]!) / 2; };
const mean = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / v.length;
const deviation = (v: readonly number[]): number => { const m = mean(v); return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1)); };
/** Android slibuje µA, někteří výrobci vracejí mA. Telefon s displejem bere stovky mA, řád je proto rozliší. */
export function currentUnit(v: readonly number[]): 'uA' | 'mA' | null { const q = v.filter((x) => x !== 0).map(Math.abs); return q.length ? (median(q) >= 10_000 ? 'uA' : 'mA') : null; }
/** Totéž pro čítač náboje: µAh podle dokumentace, mAh například na Redmi Note 13 Pro. */
export const counterUnit = (v: readonly number[]): 'uAh' | 'mAh' | null => (v.some((x) => x > 0) ? (Math.max(...v) >= 100_000 ? 'uAh' : 'mAh') : null);
/** Odpojený telefon se musí vybíjet, znaménko tedy ukáže samo. Smíšená znaménka = nevíme. */
export function dischargeSign(v: readonly number[]): 1 | -1 | null {
  const q = v.filter((x) => x !== 0);
  if (q.length < 5) return null;
  const up = q.filter((x) => x > 0).length / q.length;
  return up >= 0.8 ? 1 : up <= 0.2 ? -1 : null;
}
export const charging = (s: State): boolean => s.powered.length > 0 || s.status === 2;
type Point = readonly [number, number];
/** Hodnota v čase t mezi sousedními body; mimo rozsah krajní hodnota. */
export function valueAt(p: readonly Point[], t: number): number | null {
  if (!p.length) return null;
  let k = p.findIndex((q) => q[0] >= t);
  if (k === 0) return p[0]![1];
  if (k < 0) return p[p.length - 1]![1];
  const a = p[k - 1]!, b = p[k]!;
  return b[0] === a[0] ? b[1] : a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]);
}
/** Lichoběžníky podle skutečných rozestupů, oříznuté na [a, b]. Mezera delší než `gap` se nepočítá a zkrátí `covered`. */
export function integrate(p: readonly Point[], a: number, b: number, gap: number): { sum: number; covered: number } {
  let sum = 0, covered = 0;
  for (let k = 1; k < p.length; k++) {
    const [t0, v0] = p[k - 1]!, [t1, v1] = p[k]!, x = Math.max(a, t0), y = Math.min(b, t1);
    if (y <= x || t1 - t0 > gap) continue;
    const at = (t: number) => v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    sum += ((at(x) + at(y)) / 2) * (y - x); covered += y - x;
  }
  return { sum, covered };
}
/** Rozdíl hodin telefonu (ms od 1970) a monotónního času (s) v daném okamžiku. */
export function toMonotonic(states: readonly State[], epoch: number): number | null {
  const q = states.filter((s) => s.epoch !== null);
  if (!q.length) return null;
  const s = q.reduce((a, b) => (Math.abs(b.epoch! - epoch) < Math.abs(a.epoch! - epoch) ? b : a));
  return s.t + (epoch - s.epoch!) / 1000;
}
/** Polovina 95% intervalu průměru. Sousední vzorky nejsou nezávislé, počet se proto zmenší podle jejich podobnosti. */
export function margin(v: readonly number[]): number | null {
  if (v.length < 8) return null;
  const m = mean(v), d = deviation(v);
  if (!d) return 0;
  let c = 0;
  for (let i = 1; i < v.length; i++) c += (v[i]! - m) * (v[i - 1]! - m);
  const r = Math.min(0.95, Math.max(0, c / ((v.length - 1) * d * d)));
  return (1.96 * d) / Math.sqrt(Math.max(2, (v.length * (1 - r)) / (1 + r)));
}

export interface Result {
  delkaS: number;
  /** Proč chybí příkon; prázdné, když je v pořádku. */ duvody: string[];
  prikonW: number | null; energieJ: number | null; energieMWh: number | null; mJNaSnimek: number | null;
  /** Statistická nejistota průměru v procentech, 95 %. Přesnost čidla neobsahuje. */ nejistotaPct: number | null;
  prumerProudMA: number | null; prumerNapetiV: number | null;
  /** Čistý proud baterie při nabíjení; není to spotřeba telefonu. */ cistyProudPriNabijeniMA: number | null;
  pokrytiPct: number; vzorku: number; chybiVzorku: number; zmenCidla: number;
  naboj: { integrovanyMAh: number | null; citacMAh: number | null; krokCitaceMAh: number | null; rozdilPct: number | null };
  teplotaBaterieC: { zacatek: number | null; konec: number | null; max: number | null };
  gpu: { teplotaMaxC: number | null; vytizeniPct: number | null };
  jednotky: { proud: string | null; znamenkoVybijeni: number | null; citac: string | null };
  /** Podíl jednoho jádra procesoru, který spotřebovalo samotné vzorkování. */ rezieVzorkovaniPct: number | null;
}
const cut = (v: number | null, d = 3): number | null => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
/** Vyhodnotí úsek [a, b] v monotónním čase telefonu. `frames` = počet skutečně nakreslených snímků. */
export function evaluate(rec: Recording, a: number, b: number, frames = 0): Result {
  const gap = 3.5 * rec.interval, length = b - a, reasons: string[] = [];
  const inside = rec.samples.filter((s) => s.t >= a && s.t <= b), around = rec.states.filter((s) => s.t >= a - 7 && s.t <= b + 7), within = rec.states.filter((s) => s.t >= a && s.t <= b);
  const known = rec.samples.filter((s): s is Sample & { current: number } => s.current !== null), free = rec.states.filter((s) => !charging(s) && !s.simulated);
  const unit = currentUnit(known.map((s) => s.current)), scale = unit === 'mA' ? 1 : 1e-3;
  // Znaménko jen z doby, kdy telefon nabíječku neměl: nejbližší stav musí být odpojený.
  const nearest = (t: number) => rec.states.reduce<State | null>((p, s) => (!p || Math.abs(s.t - t) < Math.abs(p.t - t) ? s : p), null);
  const sign = free.length ? dischargeSign(known.filter((s) => { const q = nearest(s.t); return q && !charging(q) && !q.simulated; }).map((s) => s.current)) : null;
  const powered = around.some(charging), simulated = around.some((s) => s.simulated);
  const volts: Point[] = rec.states.filter((s) => s.voltage !== null && s.voltage > 0).map((s) => [s.t, s.voltage! > 100_000 ? s.voltage! / 1e6 : s.voltage! / 1e3]);
  const voltage: readonly Point[] = volts.length ? volts : rec.samples.filter((s) => s.vbat && s.vbat > 2000).map((s) => [s.t, s.vbat! / 1e3]);
  if (simulated) reasons.push('hodnoty baterie jsou nasimulované příkazem dumpsys battery');
  if (!around.length) reasons.push('chybí stav baterie, nelze vyloučit nabíjení');
  if (powered) reasons.push('telefon se nabíjel nebo byl připojený k napájení');
  if (!unit) reasons.push('telefon nevrací proud baterie');
  else if (sign === null && !powered) reasons.push('nelze určit znaménko vybíjecího proudu');
  if (!voltage.length) reasons.push('telefon nevrací napětí baterie');
  const amps: Point[] = known.map((s) => [s.t, s.current * scale * (sign ?? 1)]), flow = integrate(amps, a, b, gap), coverage = length > 0 ? flow.covered / length : 0;
  if (unit && coverage < 0.9) reasons.push(`vzorky pokrývají jen ${Math.round(coverage * 100)} % úseku`);
  const ok = !reasons.length && flow.covered > 0, watts: Point[] = ok ? amps.map(([t, i]) => [t, (i / 1000) * valueAt(voltage, t)!]) : [];
  const power = ok ? integrate(watts, a, b, gap).sum / flow.covered : null, energy = power === null ? null : power * length;
  const spread = ok ? margin(watts.filter(([t]) => t >= a && t <= b).map((q) => q[1])) : null, averageMA = flow.covered ? flow.sum / flow.covered : null;
  const counters = rec.states.filter((s) => s.counter !== null && s.counter > 0), cUnit = counterUnit(counters.map((s) => s.counter!)), cScale = cUnit === 'uAh' ? 1e-3 : 1;
  const near = (t: number) => { const q = counters.filter((s) => Math.abs(s.t - t) <= 7); return q.length ? q.reduce((p, s) => (Math.abs(s.t - t) < Math.abs(p.t - t) ? s : p)) : null; };
  const c0 = near(a), c1 = near(b), steps = counters.slice(1).map((s, i) => Math.abs(s.counter! - counters[i]!.counter!) * cScale).filter((v) => v > 0);
  const step = steps.length ? median(steps) : null, drop = c0 && c1 && c0 !== c1 && !simulated ? (c0.counter! - c1.counter!) * cScale : null, charge = ok ? (averageMA! * length) / 3600 : null;
  const temps = within.map((s) => s.temperature).filter((v): v is number => v !== null), gpuT = inside.map((s) => s.gpuC).filter((v): v is number => v !== null), busy = inside.map((s) => s.gpuBusy).filter((v): v is number => v !== null);
  const run = rec.samples.filter((s) => s.t >= a - gap && s.t <= b + gap), lost = run.slice(1).reduce((n, s, i) => n + Math.max(0, Math.round((s.t - run[i]!.t) / rec.interval) - 1), 0) + inside.filter((s) => s.current === null).length;
  const cpu = within.filter((s) => s.cpu !== null), last = cpu[cpu.length - 1];
  return {
    delkaS: cut(length)!, duvody: reasons, prikonW: cut(power), energieJ: cut(energy, 1), energieMWh: cut(energy === null ? null : energy / 3.6, 2), mJNaSnimek: frames > 0 && energy !== null ? cut((energy * 1000) / frames, 2) : null,
    nejistotaPct: spread === null || !power ? null : cut((100 * spread) / power, 1),
    prumerProudMA: ok ? cut(averageMA, 1) : null, prumerNapetiV: voltage.length ? cut(integrate(voltage, a, b, 30).sum / Math.max(1e-9, integrate(voltage, a, b, 30).covered) || valueAt(voltage, (a + b) / 2)) : null,
    cistyProudPriNabijeniMA: powered && !simulated && unit ? cut(mean((inside.length ? inside : rec.samples).filter((s) => s.current !== null).map((s) => s.current! * scale)), 1) : null,
    pokrytiPct: cut(coverage * 100, 1)!, vzorku: inside.filter((s) => s.current !== null).length, chybiVzorku: lost,
    zmenCidla: inside.slice(1).filter((s, i) => s.current !== inside[i]!.current).length,
    naboj: { integrovanyMAh: cut(charge, 2), citacMAh: cut(drop, 2), krokCitaceMAh: cut(step, 2), rozdilPct: charge && drop ? cut((100 * (charge - drop)) / drop, 1) : null },
    teplotaBaterieC: { zacatek: temps[0] ?? null, konec: temps[temps.length - 1] ?? null, max: temps.length ? Math.max(...temps) : null },
    gpu: { teplotaMaxC: gpuT.length ? Math.max(...gpuT) : null, vytizeniPct: busy.length ? cut(mean(busy), 1) : null },
    jednotky: { proud: unit, znamenkoVybijeni: sign, citac: cUnit },
    rezieVzorkovaniPct: last && last !== cpu[0] ? cut((100 * (last.cpu! - cpu[0]!.cpu!)) / (last.t - cpu[0]!.t), 1) : null,
  };
}

/**
 * Nezávislá kontrola za celé měření. Čítač na Redmi stojí i několik minut a pak skočí o desítky mAh,
 * platný je proto jen v okamžiku skoku: porovnává se náboj mezi prvním a posledním skokem.
 */
export function chargeCheck(rec: Recording): { minut: number; citacMAh: number; integrovanyMAh: number; rozdilPct: number } | null {
  const S = rec.states.filter((s) => s.counter !== null && s.counter > 0), jumps = S.filter((s, i) => i > 0 && s.counter !== S[i - 1]!.counter), a = jumps[0], b = jumps[jumps.length - 1];
  if (jumps.length < 3 || rec.states.some((s) => s.simulated || charging(s))) return null;
  const known = rec.samples.filter((s): s is Sample & { current: number } => s.current !== null), unit = currentUnit(known.map((s) => s.current)), sign = dischargeSign(known.map((s) => s.current));
  const drop = (a!.counter! - b!.counter!) * (counterUnit(S.map((s) => s.counter!)) === 'uAh' ? 1e-3 : 1), length = b!.t - a!.t;
  if (!unit || !sign || drop <= 0) return null;
  const flow = integrate(known.map((s) => [s.t, s.current * sign * (unit === 'mA' ? 1 : 1e-3)]), a!.t, b!.t, 3.5 * rec.interval);
  if (flow.covered < 0.9 * length) return null;
  const charge = ((flow.sum / flow.covered) * length) / 3600;
  return { minut: cut(length / 60, 1)!, citacMAh: cut(drop, 1)!, integrovanyMAh: cut(charge, 1)!, rozdilPct: cut((100 * (charge - drop)) / drop, 1)! };
}

/** Doba, za kterou by statistická nejistota klesla na `target` procent; klesá s odmocninou délky. */
export const neededSeconds = (seconds: number, pct: number, target = 5): number => (pct <= target ? seconds : Math.ceil((seconds * (pct / target) ** 2) / 60) * 60);
/** Koeficienty Studentova rozdělení pro 95 % a malý počet opakování. */
const STUDENT: Record<number, number> = { 3: 4.3, 4: 3.18, 5: 2.78, 6: 2.57 };
export interface Group { rezim: string; behu: number; prikonW: number; /** Polovina 95% intervalu: z opakování, při méně než třech z kolísání uvnitř běhu. */ plusMinusW: number; zOpakovani: boolean }
export function group(rezim: string, runs: readonly { prikonW: number | null; nejistotaPct: number | null }[]): Group | null {
  const v = runs.filter((r): r is { prikonW: number; nejistotaPct: number | null } => r.prikonW !== null);
  if (!v.length) return null;
  const w = v.map((r) => r.prikonW), m = mean(w), inner = mean(v.map((r) => ((r.nejistotaPct ?? 0) / 100) * r.prikonW)) / Math.sqrt(v.length), many = v.length >= 3;
  return { rezim, behu: v.length, prikonW: m, plusMinusW: many ? Math.max(inner, ((STUDENT[v.length] ?? 2.45) * deviation(w)) / Math.sqrt(v.length)) : inner, zOpakovani: many };
}
/** Rozdíl b − a s nejistotou; `clear` = je větší než nejistota. */
export function difference(a: Group, b: Group): { W: number; plusMinusW: number; clear: boolean } { const W = b.prikonW - a.prikonW, e = Math.hypot(a.plusMinusW, b.plusMinusW); return { W, plusMinusW: e, clear: Math.abs(W) > e }; }
/** Jak často se hodnota opravdu mění: medián času mezi změnami, v sekundách. */
export function updatePeriod(p: readonly Point[]): number | null {
  const at = p.filter((q, i) => i > 0 && q[1] !== p[i - 1]![1]).map((q) => q[0]);
  return at.length < 3 ? null : median(at.slice(1).map((t, i) => t - at[i]!));
}

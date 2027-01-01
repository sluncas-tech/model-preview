import { SUNRISE, SUNSET, schedule } from './sun.ts';

/** Nejkratší skutečný čas mezi dvěma stavy při zrychleném dni, v sekundách. */
export const LEAST = 0.45;
/** Ruční skok se prolne za tuto dobu; rozvrh se nikdy nemění rychleji. V ms. */
export const FADE = 250;
const EPS = 1e-6;
type Three = [number, number, number];
export interface Slot { hour: number; /** Roste s každým přepočtem; dlaždice si pamatuje, které vydání má. */ version: number }

/**
 * Tři místa na stínové stavy: dva se prolínají a třetí se mezitím počítá. Prolíná
 * se výsledná intenzita podle vah, hloubky se nikdy nemíchají. Starý stav zůstává,
 * dokud není nový hotový. Jen rozhodování, kreslení je v sunlight.ts.
 */
export class States {
  readonly slots: [Slot, Slot, Slot] = [{ hour: NaN, version: 0 }, { hour: NaN, version: 0 }, { hour: NaN, version: 0 }];
  weights: Three = [0, 0, 0];
  private from: Three = [0, 0, 0];
  private base = -1;
  private to = -1;
  private p = 0;
  private timed = true;
  private begin = 0;
  private pending: { slot: number; timed: boolean; done: boolean } | null = null;
  private nodes: number[] = [];
  private nodesFor = -1;
  /** Zahodí všechno, například po ztrátě kontextu nebo vypnutí stínů. Vydání rostou dál. */
  reset(): void { for (const s of this.slots) s.hour = NaN; this.weights = [0, 0, 0]; this.from = [0, 0, 0]; this.base = this.to = -1; this.pending = null; }
  /** Jak dlouho trvá dokončit jeden stav, v sekundách; o tolik dopředu se plánuje. */
  cost = 0.1;
  get working(): number { return this.pending && !this.pending.done ? this.pending.slot : -1; }
  get active(): boolean[] { return this.slots.map((_, i) => this.weights[i]! > 0 || i === this.to || i === this.base || i === this.pending?.slot); }
  /** Obraz odpovídá přesně zadanému času a nic se nepočítá. V noci slunce nesvítí, na stavu nezáleží. */
  exact(hour: number): boolean { return this.base >= 0 && this.to < 0 && !this.pending && (night(hour) || Math.abs(this.slots[this.base]!.hour - hour) < EPS); }
  get any(): boolean { return this.base >= 0; }
  /** Všechny viditelné dlaždice mají rozpočítaný stav hotový. */
  done(): void { if (this.pending) this.pending.done = true; }
  private plan(rate: number): number[] { const k = Math.round(rate * 1e4); if (k !== this.nodesFor) { this.nodesFor = k; this.nodes = schedule(rate * LEAST); } return this.nodes; }
  /** rate = hodin dne za sekundu, 0 = čas stojí. Vrátí místo, do kterého se má začít počítat nový stav, nebo −1. */
  tick(hour: number, rate: number, dt: number, frozen = false): number {
    if (frozen && this.base >= 0) return -1;
    const dark = night(hour);
    if (this.to >= 0) {
      const h1 = this.slots[this.to]!.hour;
      if (!this.timed && (rate === 0 || hour < this.begin - EPS || hour > h1 + (h1 - this.begin))) this.timed = true;
      const most = this.p + dt / FADE, aim = this.timed || dark ? most : (hour - this.begin) / Math.max(EPS, h1 - this.begin);
      this.p = Math.max(this.p, Math.min(1, aim, most));
      this.weights = this.from.map((w, i) => w * (1 - this.p) + (i === this.to ? this.p : 0)) as Three;
      if (this.p >= 1) { this.base = this.to; this.to = -1; }
    }
    const b = this.to >= 0 ? this.to : this.base, cur = b >= 0 ? this.slots[b]!.hour : NaN;
    let wish: number, timed = true;
    if (rate === 0) wish = dark ? (b >= 0 ? cur : hour < 12 ? SUNRISE : SUNSET) : hour;
    else {
      const nodes = this.plan(rate), after = (h: number) => nodes.find((n) => n > h + EPS) ?? nodes[0]!;
      const gap = Math.max(rate * LEAST, after(cur) - cur);
      if (b < 0) wish = dark ? nodes[0]! : hour;
      else if (dark) wish = nodes[0]!;
      else if (hour < cur - 1.5 * gap || hour > cur + 1.5 * gap) wish = hour;
      else { wish = after(Math.max(cur, hour + rate * Math.max(0.25 * LEAST, 1.2 * this.cost))); timed = false; if (wish < cur) wish = cur; }
    }
    if (this.pending?.done && this.to < 0) {
      const q = this.pending, h = this.slots[q.slot]!.hour;
      this.pending = null;
      // Hotový stav se použije, když stále patří k času, nebo když uživatel právě táhne posuvníkem.
      if (Math.abs(h - wish) < EPS || q.timed || !timed) {
        this.from = [...this.weights]; this.to = q.slot; this.p = 0; this.begin = Number.isNaN(cur) ? hour : Math.max(hour, cur); this.timed = q.timed;
        if (dark) { this.weights = [0, 0, 0]; this.weights[q.slot] = 1; this.base = q.slot; this.to = -1; }
        return -1;
      }
    }
    if (this.pending || !(Math.abs(wish - cur) > EPS || Number.isNaN(cur))) return -1;
    const free = [0, 1, 2].find((i) => i !== this.base && i !== this.to && this.weights[i] === 0);
    if (free === undefined) return -1;
    this.slots[free]!.hour = wish; this.slots[free]!.version++;
    this.pending = { slot: free, timed, done: false };
    return free;
  }
}
const night = (h: number): boolean => h <= SUNRISE || h >= SUNSET;

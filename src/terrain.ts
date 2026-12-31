import type { Rng } from './rng';

/**
 * Souřadnice: +X = východ, +Y = nahoru, +Z = jih, jednotka = metr.
 * Uliční čára domů leží na Z = 0, domy pokračují na sever (−Z).
 */
export const Z = {
  north: -23,
  hillKink: -12,
  gardenWall: -0.4,
  front: 0,
  curbN: 3.0,
  curbS: 8.6,
  parapetN: 10.2,
  parapetS: 10.6,
  south: 22,
} as const;

export const CURB = 0.14;
export const ALLEY = 2.4;

/** Jediný zdroj výšek. Vše, co stojí na zemi, se ptá těchto funkcí. */
export class Terrain {
  readonly xMin: number;
  readonly xMax: number;
  readonly base: number;
  private slope: number;
  private a: number;
  private p1: number;
  private p2: number;

  constructor(rng: Rng, readonly rowX0: number, readonly rowX1: number) {
    this.slope = rng.range(0.05, 0.068);
    this.a = rng.range(0.45, 0.62);
    this.p1 = rng.range(0, Math.PI * 2);
    this.p2 = rng.range(0, Math.PI * 2);
    this.xMin = rowX0 - 9;
    this.xMax = rowX1 + 11;
    this.base = Math.min(this.garden(this.xMin, Z.south), this.garden(this.xMax, Z.south)) - 2.4;
  }

  /** Niveleta ulice (hrana vozovky u obrubníku). */
  street(x: number): number {
    return -this.slope * x + this.a * Math.sin(x * 0.14 + this.p1) + 0.09 * Math.sin(x * 0.41 + this.p2);
  }
  gradient(x: number): number {
    return (this.street(x + 0.05) - this.street(x - 0.05)) / 0.1;
  }
  walk(x: number): number {
    return this.street(x) + CURB;
  }
  road(x: number, z: number): number {
    const t = (z - (Z.curbN + Z.curbS) / 2) / ((Z.curbS - Z.curbN) / 2);
    return this.street(x) + 0.09 * (1 - t * t);
  }
  /** Svah za domy a zahrady po stranách. */
  hill(x: number, z: number): number {
    const d = -z;
    return (
      this.walk(x) + 0.5 + 0.25 * Math.min(d, 12) + 0.07 * Math.max(0, d - 12) +
      0.22 * Math.sin(x * 0.27 + this.p2) * Math.sin(d * 0.3)
    );
  }
  /** Zahrada pod opěrnou zdí na jižní straně ulice. */
  garden(x: number, z: number): number {
    const d = z - Z.parapetS;
    return this.street(x) - 2.7 - 0.09 * d + 0.25 * Math.sin(x * 0.33 + this.p1) * Math.sin(d * 0.45);
  }

  /** Vzorkování po X; sdílené všemi pásy, aby na sebe hrany přesně navazovaly. */
  xs(from: number, to: number): number[] {
    const out = [from];
    for (let i = Math.floor(from * 2) + 1; i / 2 < to - 1e-6; i++) if (i / 2 > from + 1e-6) out.push(i / 2);
    out.push(to);
    return out;
  }
  range = range;
}

export function range(f: (x: number) => number, a: number, b: number): { min: number; max: number } {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i <= 24; i++) {
      const v = f(a + ((b - a) * i) / 24);
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    return { min, max };
}

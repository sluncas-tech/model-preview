import { MAX_IDS, type IdTile } from './ids.ts';

/** Zvýraznění vybraného domu: žlutá jako v Mafii, prolnutí Screen. */
export const CHOSEN = { colour: [0xed / 255, 0xc1 / 255, 0x13 / 255] as const, strength: 0.45 };
const FAMILY_STRENGTH = 0.62;
/** Testovací rodiny; barva se prolíná režimem Overlay, kresba domu proto zůstane čitelná. */
export const FAMILIES = [
  { name: 'Rossi', colour: 0xd0342c }, { name: 'Bianchi', colour: 0x2c74c9 }, { name: 'Conti', colour: 0x1f9d55 }, { name: 'Moretti', colour: 0x9446b8 },
] as const;

export interface Style { /** Po čtyřech: barva a síla rodiny; pořadí jako v dlaždici, 0 = pozadí. */ families: Float32Array; length: number; /** Pořadí vybraného domu, −1 = není tu. */ chosen: number }

/** Co je právě označené. Jen stav v paměti: změna nic nestahuje ani nepeče. */
export class Marks {
  enabled = true;
  chosen = 0;
  readonly family = new Map<number, number>();
  private out: Style = { families: new Float32Array(4 * (MAX_IDS + 1)), length: 0, chosen: -1 };
  /** Barvy pro jednu dlaždici, nebo null, když se jí žádné označení netýká. Výsledek platí do dalšího volání. */
  style(t: IdTile | null): Style | null {
    if (!t || !this.enabled || (!this.chosen && !this.family.size)) return null;
    const o = this.out, n = t.ids.length;
    o.families.fill(0, 0, 4 * (n + 1));
    o.length = n + 1; o.chosen = -1;
    let any = false;
    for (let i = 0; i < n; i++) {
      const id = t.ids[i]!, f = this.family.get(id);
      if (f !== undefined) { const c = FAMILIES[f]!.colour; o.families.set([(c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255, FAMILY_STRENGTH], 4 * (i + 1)); any = true; }
      if (id === this.chosen) { o.chosen = i + 1; any = true; }
    }
    return any ? o : null;
  }
}

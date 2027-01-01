import type { Logical, Manifest } from './grid.ts';
import { FAMILIES, Marks } from './marks.ts';
import type { Mover, Objects } from './objects.ts';

export type Target = { id: number } | Mover | null;
const KINDS = { chodec: false, vuz: true } as const;
/** Zápis výběru do adresy: dum-3, chodec-12, vuz-4. Pořadí objektů se čísluje od jedné. */
export const codeOf = (t: Target): string => (!t ? '' : 'id' in t ? `dum-${t.id}` : `${t.car ? 'vuz' : 'chodec'}-${t.index + 1}`);
export function targetOf(s: string | null): Target {
  const q = /^(dum|chodec|vuz)-([1-9]\d{0,4})$/.exec(s ?? '');
  return !q ? null : q[1] === 'dum' ? { id: Number(q[2]) } : { car: KINDS[q[1] as keyof typeof KINDS], index: Number(q[2]) - 1 };
}

/** Testovací panel a stav výběru. Nic neukládá na server; stav je jen v paměti a v adrese stránky. */
export class Selection {
  readonly marks = new Marks();
  target: Target = null;
  private logical = new Map<number, Logical>();
  private available = false;
  private root: HTMLElement = document.getElementById('pick')!;
  private q = <T extends HTMLElement>(s: string) => this.root.querySelector<T>(s)!;
  private objects: Objects;
  private params: URLSearchParams;
  private changed: () => void;
  constructor(objects: Objects, params: URLSearchParams, changed: () => void) {
    this.objects = objects; this.params = params; this.changed = changed;
    const list = this.q('#families');
    for (const [i, f] of [{ name: 'žádná', colour: -1 }, ...FAMILIES].entries()) {
      const b = document.createElement('button');
      b.dataset.family = String(i - 1);
      b.title = b.ariaLabel = `Rodina ${f.name}`;
      if (f.colour >= 0) b.style.setProperty('--family', `#${f.colour.toString(16).padStart(6, '0')}`);
      b.onclick = () => { if (this.target && 'id' in this.target) this.family(this.target.id, i - 1); };
      list.append(b);
    }
    this.q('#several').onclick = () => this.several(!this.marks.family.size);
    const on = this.q<HTMLInputElement>('#glow');
    on.onchange = () => this.enable(on.checked);
  }
  /** Starší sada bez identifikační mapy výběr nenabízí. */
  open(m: Manifest): void {
    this.available = !!m.ids && !!m.objects;
    if (!this.available) { this.root.classList.add('off'); this.q('#picked').textContent = 'Sada nemá identifikační mapu, upečte ji znovu.'; return; }
    for (const o of m.objects!) this.logical.set(o.id, o);
    for (const q of (this.params.get('rodiny') ?? '').split(',')) { const [id, f] = q.split(':').map(Number); if (this.logical.has(id!) && FAMILIES[f! - 1]) this.marks.family.set(id!, f! - 1); }
    this.marks.enabled = this.params.get('zvyrazneni') !== '0';
    this.choose(targetOf(this.params.get('vyber')));
  }
  get ready(): boolean { return this.available; }
  /** Neznámý cíl výběr zruší, nikdy nevybere něco jiného. */
  choose(t: Target): void {
    const ok = t && ('id' in t ? this.logical.has(t.id) : this.objects.has(t));
    this.target = ok ? t : null;
    this.update();
  }
  family(id: number, f: number): void { if (f < 0) this.marks.family.delete(id); else this.marks.family.set(id, f); this.update(); }
  /** Několik domů najednou, pro zkoušky: každý druhý dům, rodiny se střídají. */
  several(on: boolean): void {
    this.marks.family.clear();
    if (on) [...this.logical.values()].filter((o) => o.type === 'dům').filter((_, i) => i % 2 === 0).forEach((o, i) => this.marks.family.set(o.id, i % FAMILIES.length));
    this.update();
  }
  enable(on: boolean): void { this.marks.enabled = on; this.update(); }
  /** Stav pro měření: největší dům vybraný a několik dalších v rodinách, nebo bez označení. */
  preset(on: boolean): void {
    this.marks.enabled = true;
    this.several(on);
    const big = [...this.logical.values()].filter((o) => o.type === 'dům').sort((a, b) => b.pixels - a.pixels)[0];
    this.choose(on && big ? { id: big.id } : null);
  }
  save(): () => void {
    const t = this.target, f = [...this.marks.family], on = this.marks.enabled;
    return () => { this.marks.family.clear(); for (const [k, v] of f) this.marks.family.set(k, v); this.marks.enabled = on; this.choose(t); };
  }
  /** Zpráva místo popisu, například když se čeká na data. */
  say(text: string): void { this.q('#picked').textContent = text; this.q('#where').textContent = ''; }
  private update(): void {
    const t = this.target, house = t && 'id' in t ? this.logical.get(t.id)! : null;
    this.marks.chosen = house?.id ?? 0;
    this.objects.chosen = t && !('id' in t) ? t : null;
    this.objects.glow = this.marks.enabled;
    const name = house ? `${house.type === 'dům' ? 'Dům' : 'Kostel'} ${house.id}` : t && !('id' in t) ? `${t.car ? 'Vozidlo' : 'Chodec'} ${t.index + 1}` : 'Klepněte na dům, chodce nebo vozidlo';
    this.q('#picked').textContent = house && house.type === 'dům' ? `${name} · ${house.name}` : name;
    this.q('#where').textContent = house ? house.zone : '';
    this.q('#families').hidden = !house;
    const f = house ? this.marks.family.get(house.id) ?? -1 : -2;
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-family]')) b.ariaPressed = String(Number(b.dataset.family) === f);
    this.q('#several').textContent = this.marks.family.size ? 'Zrušit rodiny' : 'Označit více domů';
    this.q<HTMLInputElement>('#glow').checked = this.marks.enabled;
    const put = (k: string, v: string) => { if (v) this.params.set(k, v); else this.params.delete(k); };
    put('vyber', codeOf(t));
    put('rodiny', [...this.marks.family].map(([id, q]) => `${id}:${q + 1}`).join(','));
    put('zvyrazneni', this.marks.enabled ? '' : '0');
    this.changed();
  }
}

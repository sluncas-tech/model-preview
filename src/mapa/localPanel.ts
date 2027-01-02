import { GROUPS } from './lamps.ts';
import type { Lamplight } from './lamplight.ts';
import { FREE, LUMA, type ObjectLight } from './local.ts';
import type { LocalLight, Reading } from './localLight.ts';
import type { Objects } from './objects.ts';

const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const n = (v: number) => v.toFixed(2).replace('.', ',');
/** Panel D2: náhled map v půdorysu a světlo vybraného objektu. Počítá jen otevřený, pětkrát za sekundu. */
export class LocalPanel {
  private at = 0;
  private picture: ImageData | null = null;
  private drawn = '';
  private seen: { code: string; r: Reading } | null = null;
  private canvas = q<HTMLCanvasElement>('localMap');
  private which = q<HTMLSelectElement>('localWhich');
  private light: LocalLight;
  private objects: Objects;
  private changed: () => void;
  constructor(light: LocalLight, objects: Objects, changed: () => void) {
    this.light = light; this.objects = objects; this.changed = changed;
    this.which.replaceChildren(new Option('bez náhledu', ''), new Option('součet podle intenzit', 'soucet'), ...GROUPS.map((g, i) => new Option(g.name, String(i))), new Option('volný prostor', 'prostor'));
    this.which.onchange = q('d2').ontoggle = () => { this.at = 0; changed(); };
  }
  get open(): boolean { return q<HTMLDetailsElement>('d2').open && !q('d2').hidden; }
  /** Barva jedné buňky: síla světla odmocninou, aby byly vidět i slabé okraje. */
  private paint(g: ObjectLight, layers: readonly Uint8Array[], level: readonly number[]): ImageData {
    const key = this.which.value, k = key === 'prostor' ? FREE : key === 'soucet' ? -1 : Number(key), code = `${key} ${k < 0 ? level.map((v) => v.toFixed(2)).join() : ''}`;
    if (this.picture && code === this.drawn) return this.picture;
    const d = new ImageData(g.nx, g.nz);
    for (let i = 0; i < g.nx * g.nz; i++) {
      const v = k >= 0 ? layers[k]![i]! : 255 * Math.sqrt(Math.min(1, LUMA.reduce((s, l, c) => s + l * (level[c] ?? 0) * (layers[c]![i]! / 255) ** 2, 0))), free = layers[FREE]![i]!;
      d.data.set(k === FREE ? [v, v, v, 255] : [Math.max(free ? 28 : 70, v * 1.5), Math.max(free ? 32 : 46, v * 1.3), Math.max(free ? 44 : 50, v * 0.8), 255], 4 * i);
    }
    this.drawn = code; return (this.picture = d);
  }
  update(now: number, lamps: Lamplight | null, code: string): void {
    const L = this.light, mover = this.objects.chosen;
    if (!this.open || now - this.at < 200) return;
    this.at = now;
    const layers = L.layers, level = lamps?.level ?? [], show = !!this.which.value && !!layers, text = q('localInfo');
    this.canvas.hidden = !show;
    const found = mover ? this.objects.find(mover) : null;
    if (show) {
      const g = L.map, c = this.canvas.getContext('2d')!;
      if (this.canvas.width !== g.nx) { this.canvas.width = g.nx; this.canvas.height = g.nz; }
      c.putImageData(this.paint(g, layers, level), 0, 0);
      const dot = (x: number, z: number, r: number, colour: string) => { c.fillStyle = colour; c.fillRect((x - g.x0) / g.step - r, (z - g.z0) / g.step - r, 2 * r, 2 * r); };
      for (const p of this.objects.places()) dot(p.x, p.z, p.car ? 1.5 : 1, p.car ? '#6fc3ff' : '#ff8fd0');
      if (found) dot(found.f[0]!, found.f[2]!, 2.5, '#ffe14a');
    }
    if (!L.on) { text.textContent = 'Objekty mají jen globální denní světlo.'; return; }
    if (!layers) { text.textContent = 'Načítá se mapa světla…'; return; }
    if (!mover) { text.textContent = 'Vyberte chodce nebo vozidlo, ukáže se jeho osvětlení.'; return; }
    if (!found) { text.textContent = 'Vybraný objekt není ve výřezu.'; return; }
    const groups = L.at(found.f, mover.car)!.map((e, i) => e * LUMA[i]! * (level[i] ?? 0)), r = this.seen?.code === code ? this.seen.r : null;
    void L.inspect(mover.car, found.at).then((v) => { if (!v || (r && r.sun === v.sun && r.lamp === v.lamp)) return; this.seen = { code, r: v }; this.at = 0; this.changed(); });
    text.textContent = `Vidí ${r ? Math.round(r.sun * 100) : '–'} % slunce, umělé světlo ${r ? n(r.lamp) : '–'}${groups.some((v) => v >= 0.005) ? `: ${groups.flatMap((v, i) => (v >= 0.005 ? [`${GROUPS[i]!.name.toLowerCase()} ${n(v)}`] : [])).join(', ')}` : ''}`;
  }
}

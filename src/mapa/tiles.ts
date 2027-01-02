import { Lru } from './cache.ts';
import { DEPTH_BYTES, LIGHT_BYTES, NORMAL_BYTES, Painter, TEXTURE_BYTES, type Tile } from './draw.ts';
import { ID_BYTES, idAt, unpackIds, type IdTile } from './ids.ts';
import type { Marks } from './marks.ts';
import { TILE, compose, exists, keyOf, plan, visible, type Camera, type Key, type Manifest, type TileId } from './grid.ts';
import type { Lamplight } from './lamplight.ts';
import { unpackNormals } from './normals.ts';
import type { Sunlight } from './sunlight.ts';
import { inflate } from './unpacker.ts';

const PARALLEL = 6;
const UPLOADS_PER_FRAME = 2;

/** Načítání, dekódování a kreslení dlaždic. Paměť drží LRU se stropem podle displeje. */
export class TileMap {
  readonly cache: Lru<Tile>;
  private loading = new Map<Key, AbortController>();
  private ready = new Map<Key, { image: ImageBitmap; depth: Uint16Array | null; ids: IdTile | null; normals: Uint8Array | null }>();
  /** Metoda A: s každým obrazem se načte i jeho hloubka. */
  private deep = false;
  private failed = new Map<Key, { tries: number; at: number }>();
  private wanted = new Map<Key, number>();
  private needed = new Set<Key>();
  private waiting: TileId[] = [];
  /** `reload` obejde HTTP cache prohlížeče (studené měření). */
  fetchMode: RequestCache = 'default';
  requests = 0;
  bytes = 0;
  depthBytes = 0;
  idBytes = 0;
  normalBytes = 0;
  /** Denní cyklus; null = původní upečený obraz. */
  private sun: Sunlight | null = null;
  /** Umělé osvětlení; pracuje jen s denním cyklem. */
  lamps: Lamplight | null = null;
  /** Zvýraznění, které se do obrazu domů přimíchá. */
  marks: Marks | null = null;
  peakBitmaps = 0;
  last = { level: 0, missing: 0, coarse: 0, drawn: 0, need: 0 };
  private m: Manifest;
  private base: string;
  private painter: Painter;
  private changed: () => void;
  constructor(m: Manifest, base: string, painter: Painter, limit: number, changed: () => void) {
    this.m = m; this.base = base; this.painter = painter; this.changed = changed;
    this.cache = new Lru<Tile>(limit, (t) => painter.release(t));
  }
  url(t: TileId, path = this.m.path): string {
    const L = this.m.levels[t.level]!;
    return `${this.base}${path.replace('{px}', String(L.px)).replace('{i}', String(t.i)).replace('{j}', String(t.j))}?v=${this.m.build}`;
  }
  /** Přepnutí metody zahodí dlaždice: obraz a hloubka se drží vždy spolu. */
  set depth(on: boolean) { if (on !== this.deep) { this.clear(); this.painter.drain(); this.deep = on; } }
  get depth(): boolean { return this.deep; }
  /** Denní cyklus má jiný obraz a ke každé dlaždici potřebuje hloubku a normály, i v metodě B. */
  set daylight(s: Sunlight | null) { if (s !== this.sun) { this.clear(); this.painter.drain(); this.sun = s; } }
  get daylight(): Sunlight | null { return this.sun; }
  get tileBytes(): number { return TEXTURE_BYTES + (this.deep || this.sun ? DEPTH_BYTES : 0) + (this.sun ? NORMAL_BYTES + LIGHT_BYTES : 0); }
  get textureBytes(): number { return this.cache.size * this.tileBytes; }
  /** Identifikační mapy drží běžná paměť, ne grafická. */
  get idMemory(): number { return this.m.ids ? this.cache.peak * ID_BYTES : 0; }
  get errors(): number { return this.failed.size; }
  get idle(): boolean { return !this.loading.size && !this.ready.size && !this.waiting.length && !this.failed.size; }
  clear(): void {
    for (const a of this.loading.values()) a.abort();
    for (const b of this.ready.values()) b.image.close();
    this.loading.clear(); this.ready.clear(); this.failed.clear(); this.cache.clear();
  }
  frame(c: Camera): void {
    const { level, need, wanted } = plan(this.m, c);
    const use = wanted.slice(0, this.cache.limit);
    this.wanted = new Map(use.map((t, n) => [keyOf(t), n]));
    this.needed = new Set(need.map(keyOf));
    // Co už není potřeba, se nedostahuje ani nedrží rozbalené.
    for (const [k, a] of this.loading) if (!this.wanted.has(k)) { a.abort(); this.loading.delete(k); }
    for (const [k, b] of this.ready) if (!this.wanted.has(k)) { b.image.close(); this.ready.delete(k); }
    const order = [...this.ready.keys()].sort((a, b) => this.wanted.get(a)! - this.wanted.get(b)!);
    for (const k of order.slice(0, UPLOADS_PER_FRAME)) {
      const b = this.ready.get(k)!;
      if (this.cache.put(k, () => this.painter.upload(b.image, b.depth, b.ids, b.normals), (q) => this.wanted.has(q))) { b.image.close(); this.ready.delete(k); }
    }
    for (const t of [...use].reverse()) this.cache.get(keyOf(t)); // nejdůležitější zůstane nejčerstvější
    const now = performance.now();
    this.waiting = use.filter((t) => { const k = keyOf(t), f = this.failed.get(k); return !this.cache.has(k) && !this.ready.has(k) && !this.loading.has(k) && !(f && now < f.at); });
    this.pump();

    if (this.sun) {
      const seen = new Set<Key>(), list: { id: TileId; tile: Tile; needed: boolean }[] = [];
      for (const t of use) { const k = keyOf(t); if (this.cache.has(k)) { seen.add(k); list.push({ id: t, tile: this.cache.get(k)!, needed: this.needed.has(k) }); } }
      // Zbytek paměti naposled, aby po změně měřítka nečekal.
      this.cache.each((tile, k) => { if (!seen.has(k)) { const [level, i, j] = k.split('/').map(Number) as [number, number, number]; list.push({ id: { level, i, j }, tile, needed: false }); } });
      this.sun.refresh(list);
      this.sun.apply(this.painter);
      const L = this.lamps;
      if (L) { L.frame(performance.now(), this.sun.hour, this.sun.rate, this.painter, list, [...this.needed].every((k) => this.cache.has(k))); this.painter.lamps = L.active ? L.colours : null; } else this.painter.lamps = null;
    }
    this.before?.();
    this.composing?.();
    this.last = { level, need: need.length, ...this.compose(c, need, this.marks, this.sun) };
    if (this.ready.size) this.changed();
  }
  /** Nakreslí dlaždice do právě nastaveného cíle; co chybí, nahradí jinou úrovní. */
  /** Zavolá se těsně před skládáním obrazu; měření tím oddělí čas grafické karty. */
  composing: (() => void) | null = null;
  /** Práce do vlastních cílů, která už zná světlo tohoto snímku. Později by mobilní karta musela obraz uložit a zase načíst. */
  before: (() => void) | null = null;
  private compose(c: Camera, need: TileId[], marks: Marks | null, sun: Sunlight | null = null): { missing: number; coarse: number; drawn: number } {
    this.painter.begin(c, this.deep, !!sun);
    let missing = 0, coarse = 0, drawn = 0;
    // Dlaždice bez platného světla se neukáže; zastoupí ji jiná úroveň jako při načítání.
    const sunny = (t: TileId) => { const k = keyOf(t); return this.cache.has(k) && (!sun || sun.shows(this.cache.get(k)!)); }, L = sun ? this.lamps : null;
    const has = L?.active ? (t: TileId) => sunny(t) && L.shows(this.cache.get(keyOf(t))!, t) : sunny;
    for (const t of need) {
      let r = compose(this.m, t, has);
      // Raději na okamžik bez lamp než díra v obraze.
      if (r.missing && has !== sunny) r = compose(this.m, t, sunny);
      missing += r.missing;
      if (!r.exact && r.missing === 0) coarse++;
      for (const p of r.pieces) { const q = this.cache.get(keyOf(p.from))!; this.painter.piece(q, p, c, marks?.style(q.ids)); drawn++; }
    }
    return { missing, coarse, drawn };
  }
  /** Hloubka města pro výběr (metoda A): táž úroveň jako na obrazovce, nic se kvůli ní nenačítá. */
  backdrop(c: Camera): void { this.compose(c, visible(this.m, c, this.last.level), null); }
  /** Je celý daný výřez načtený přímo v úrovni, která je vidět? */
  covers(c: Camera): boolean { return visible(this.m, c, this.last.level).every((t) => this.cache.has(keyOf(t))); }
  /**
   * ID domu v bodě obrazu. Platí jen dlaždice úrovně, která je vidět; dokud není
   * načtená, vrátí null. Hrubší náhradě se nevěří, na hraně by mohla ukázat na souseda.
   */
  idAt(u: number, v: number): number | null {
    const level = this.last.level, x = Math.floor(u / 2 ** level), y = Math.floor(v / 2 ** level);
    const t = { level, i: Math.floor(x / TILE), j: Math.floor(y / TILE) };
    if (x < 0 || y < 0 || !exists(this.m, t)) return 0;
    const q = this.cache.get(keyOf(t));
    return !q ? null : q.ids ? idAt(q.ids, x % TILE, y % TILE) : 0;
  }
  private pump(): void {
    while (this.loading.size < PARALLEL && this.ready.size < 2 * PARALLEL && this.waiting.length) void this.load(this.waiting.shift()!);
  }
  private async load(t: TileId): Promise<void> {
    const k = keyOf(t), a = new AbortController();
    this.loading.set(k, a);
    this.requests++;
    try {
      const get = async (url: string) => { const r = await fetch(url, { signal: a.signal, cache: this.fetchMode }); if (!r.ok) throw new Error(String(r.status)); return r; };
      const picture = get(this.url(t, this.sun ? this.m.sunlight!.base.path : this.m.path)).then((r) => r.blob()).then((blob) => { this.bytes += blob.size; return createImageBitmap(blob, { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' }); });
      const distance = this.deep || this.sun ? get(this.url(t, this.m.depth!.path)).then((r) => r.arrayBuffer()).then((q) => { this.bytes += q.byteLength; this.depthBytes += q.byteLength; this.requests++; return inflate(q, TILE); }).then((q) => new Uint16Array(q)) : null;
      const who = this.m.ids?.present[t.level]?.[t.j]?.[t.i] === '1' ? get(this.url(t, this.m.ids.path)).then((r) => r.arrayBuffer()).then((q) => { this.bytes += q.byteLength; this.idBytes += q.byteLength; this.requests++; return inflate(q); }).then(unpackIds) : null;
      const facing = this.sun ? get(this.url(t, this.m.sunlight!.normals.path)).then((r) => r.arrayBuffer()).then((q) => { this.bytes += q.byteLength; this.normalBytes += q.byteLength; this.requests++; return inflate(q); }).then((q) => unpackNormals(new Uint8Array(q))) : null;
      // Když jedna část selže, druhá se musí uvolnit a dlaždice se zkusí celá znovu.
      const [p, d, n, f] = await Promise.allSettled([picture, distance, who, facing]);
      if (p.status === 'rejected' || d.status === 'rejected' || n.status === 'rejected' || f.status === 'rejected') { if (p.status === 'fulfilled') p.value.close(); throw new Error('dlaždice'); }
      if (this.loading.get(k) !== a) { p.value.close(); return; }
      this.ready.set(k, { image: p.value, depth: d.value, ids: n.value, normals: f.value });
      this.peakBitmaps = Math.max(this.peakBitmaps, this.ready.size);
      this.failed.delete(k);
    } catch {
      if (a.signal.aborted) return;
      const tries = (this.failed.get(k)?.tries ?? 0) + 1, wait = Math.min(15000, 500 * 2 ** tries);
      this.failed.set(k, { tries, at: performance.now() + wait });
      setTimeout(this.changed, wait + 20);
    } finally {
      if (this.loading.get(k) === a) this.loading.delete(k);
    }
    this.pump();
    this.changed();
  }
  /** Je celý výřez v cílovém rozlišení? */
  get complete(): boolean { return [...this.needed].every((k) => this.cache.has(k) && (!this.sun || this.sun.shows(this.cache.get(k)!))) && (!this.sun || !this.lamps || this.lamps.settled([...this.needed].map((k) => { const [level, i, j] = k.split('/').map(Number) as [number, number, number]; return { id: { level, i, j }, tile: this.cache.get(k)! }; }))); }
}

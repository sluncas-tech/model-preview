import { Lru } from './cache.ts';
import { DEPTH_BYTES, Painter, TEXTURE_BYTES, type Tile } from './draw.ts';
import { ID_BYTES, idAt, unpackIds, type IdTile } from './ids.ts';
import type { Marks } from './marks.ts';
import { TILE, compose, exists, keyOf, plan, visible, type Camera, type Key, type Manifest, type TileId } from './grid.ts';
import { inflate } from './unpacker.ts';

const PARALLEL = 6;
const UPLOADS_PER_FRAME = 2;

/** Načítání, dekódování a kreslení dlaždic. Paměť drží LRU se stropem podle displeje. */
export class TileMap {
  readonly cache: Lru<Tile>;
  private loading = new Map<Key, AbortController>();
  private ready = new Map<Key, { image: ImageBitmap; depth: Uint16Array | null; ids: IdTile | null }>();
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
  get tileBytes(): number { return TEXTURE_BYTES + (this.deep ? DEPTH_BYTES : 0); }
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
      if (this.cache.put(k, () => this.painter.upload(b.image, b.depth, b.ids), (q) => this.wanted.has(q))) { b.image.close(); this.ready.delete(k); }
    }
    for (const t of [...use].reverse()) this.cache.get(keyOf(t)); // nejdůležitější zůstane nejčerstvější
    const now = performance.now();
    this.waiting = use.filter((t) => { const k = keyOf(t), f = this.failed.get(k); return !this.cache.has(k) && !this.ready.has(k) && !this.loading.has(k) && !(f && now < f.at); });
    this.pump();

    this.last = { level, need: need.length, ...this.compose(c, need, this.marks) };
    if (this.ready.size) this.changed();
  }
  /** Nakreslí dlaždice do právě nastaveného cíle; co chybí, nahradí jinou úrovní. */
  private compose(c: Camera, need: TileId[], marks: Marks | null): { missing: number; coarse: number; drawn: number } {
    this.painter.begin(c, this.deep);
    let missing = 0, coarse = 0, drawn = 0;
    const has = (t: TileId) => this.cache.has(keyOf(t));
    for (const t of need) {
      const r = compose(this.m, t, has);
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
      const picture = get(this.url(t)).then((r) => r.blob()).then((blob) => { this.bytes += blob.size; return createImageBitmap(blob, { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' }); });
      const distance = this.deep ? get(this.url(t, this.m.depth!.path)).then((r) => r.arrayBuffer()).then((q) => { this.bytes += q.byteLength; this.depthBytes += q.byteLength; this.requests++; return inflate(q, TILE); }).then((q) => new Uint16Array(q)) : null;
      const who = this.m.ids?.present[t.level]?.[t.j]?.[t.i] === '1' ? get(this.url(t, this.m.ids.path)).then((r) => r.arrayBuffer()).then((q) => { this.bytes += q.byteLength; this.idBytes += q.byteLength; this.requests++; return inflate(q); }).then(unpackIds) : null;
      // Když jedna část selže, druhá se musí uvolnit a dlaždice se zkusí celá znovu.
      const [p, d, n] = await Promise.allSettled([picture, distance, who]);
      if (p.status === 'rejected' || d.status === 'rejected' || n.status === 'rejected') { if (p.status === 'fulfilled') p.value.close(); throw new Error('dlaždice'); }
      if (this.loading.get(k) !== a) { p.value.close(); return; }
      this.ready.set(k, { image: p.value, depth: d.value, ids: n.value });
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
  get complete(): boolean { return [...this.needed].every((k) => this.cache.has(k)); }
}

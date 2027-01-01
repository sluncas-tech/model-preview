import { Lru } from './cache.ts';
import { Painter, TEXTURE_BYTES } from './draw.ts';
import { compose, keyOf, plan, type Camera, type Key, type Manifest, type TileId } from './grid.ts';

const PARALLEL = 6;
const UPLOADS_PER_FRAME = 2;

/** Načítání, dekódování a kreslení dlaždic. Paměť drží LRU se stropem podle displeje. */
export class TileMap {
  readonly cache: Lru<WebGLTexture>;
  private loading = new Map<Key, AbortController>();
  private ready = new Map<Key, ImageBitmap>();
  private failed = new Map<Key, { tries: number; at: number }>();
  private wanted = new Map<Key, number>();
  private needed = new Set<Key>();
  private waiting: TileId[] = [];
  /** `reload` obejde HTTP cache prohlížeče (studené měření). */
  fetchMode: RequestCache = 'default';
  requests = 0;
  bytes = 0;
  peakBitmaps = 0;
  last = { level: 0, missing: 0, coarse: 0, drawn: 0, need: 0 };
  constructor(private m: Manifest, private base: string, private painter: Painter, limit: number, private changed: () => void) {
    this.cache = new Lru<WebGLTexture>(limit, (t) => painter.release(t));
  }
  url(t: TileId): string {
    const L = this.m.levels[t.level]!;
    return `${this.base}${this.m.path.replace('{px}', String(L.px)).replace('{i}', String(t.i)).replace('{j}', String(t.j))}?v=${this.m.build}`;
  }
  get textureBytes(): number { return this.cache.size * TEXTURE_BYTES; }
  get errors(): number { return this.failed.size; }
  get idle(): boolean { return !this.loading.size && !this.ready.size && !this.waiting.length && !this.failed.size; }
  clear(): void {
    for (const a of this.loading.values()) a.abort();
    for (const b of this.ready.values()) b.close();
    this.loading.clear(); this.ready.clear(); this.failed.clear(); this.cache.clear();
  }
  frame(c: Camera): void {
    const { level, need, wanted } = plan(this.m, c);
    const use = wanted.slice(0, this.cache.limit);
    this.wanted = new Map(use.map((t, n) => [keyOf(t), n]));
    this.needed = new Set(need.map(keyOf));
    // Co už není potřeba, se nedostahuje ani nedrží rozbalené.
    for (const [k, a] of this.loading) if (!this.wanted.has(k)) { a.abort(); this.loading.delete(k); }
    for (const [k, b] of this.ready) if (!this.wanted.has(k)) { b.close(); this.ready.delete(k); }
    const order = [...this.ready.keys()].sort((a, b) => this.wanted.get(a)! - this.wanted.get(b)!);
    for (const k of order.slice(0, UPLOADS_PER_FRAME)) {
      const b = this.ready.get(k)!;
      if (this.cache.put(k, () => this.painter.upload(b), (q) => this.wanted.has(q))) { b.close(); this.ready.delete(k); }
    }
    for (const t of [...use].reverse()) this.cache.get(keyOf(t)); // nejdůležitější zůstane nejčerstvější
    const now = performance.now();
    this.waiting = use.filter((t) => { const k = keyOf(t), f = this.failed.get(k); return !this.cache.has(k) && !this.ready.has(k) && !this.loading.has(k) && !(f && now < f.at); });
    this.pump();

    this.painter.begin(c);
    let missing = 0, coarse = 0, drawn = 0;
    const has = (t: TileId) => this.cache.has(keyOf(t));
    for (const t of need) {
      const r = compose(this.m, t, has);
      missing += r.missing;
      if (!r.exact && r.missing === 0) coarse++;
      for (const p of r.pieces) { this.painter.piece(this.cache.get(keyOf(p.from))!, p, c); drawn++; }
    }
    this.last = { level, missing, coarse, drawn, need: need.length };
    if (this.ready.size) this.changed();
  }
  private pump(): void {
    while (this.loading.size < PARALLEL && this.ready.size < 2 * PARALLEL && this.waiting.length) void this.load(this.waiting.shift()!);
  }
  private async load(t: TileId): Promise<void> {
    const k = keyOf(t), a = new AbortController();
    this.loading.set(k, a);
    this.requests++;
    try {
      const r = await fetch(this.url(t), { signal: a.signal, cache: this.fetchMode });
      if (!r.ok) throw new Error(String(r.status));
      const blob = await r.blob();
      this.bytes += blob.size;
      const b = await createImageBitmap(blob, { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' });
      if (this.loading.get(k) !== a) { b.close(); return; }
      this.ready.set(k, b);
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

/** LRU s pevným stropem. `keep` chrání to, co je právě vidět. */
export class Lru<T> {
  private map = new Map<string, T>();
  evicted = 0;
  peak = 0;
  limit: number;
  private free: (v: T) => void;
  constructor(limit: number, free: (v: T) => void) { this.limit = limit; this.free = free; }
  get size(): number { return this.map.size; }
  has(k: string): boolean { return this.map.has(k); }
  get(k: string): T | undefined {
    const v = this.map.get(k);
    if (v !== undefined) { this.map.delete(k); this.map.set(k, v); }
    return v;
  }
  /** Uvolní místo předem, aby strop nebyl překročen ani na chvíli. Vrátí false, když není co uvolnit. */
  put(k: string, make: () => T, keep: (k: string) => boolean): boolean {
    if (this.map.has(k)) return true;
    while (this.map.size >= this.limit) {
      let victim: string | undefined;
      for (const q of this.map.keys()) if (!keep(q)) { victim = q; break; }
      if (victim === undefined) return false;
      this.free(this.map.get(victim)!);
      this.map.delete(victim);
      this.evicted++;
    }
    this.map.set(k, make());
    this.peak = Math.max(this.peak, this.map.size);
    return true;
  }
  /** Projde obsah bez vlivu na pořadí. */
  each(f: (v: T, k: string) => void): void { for (const [k, v] of this.map) f(v, k); }
  clear(): void { for (const v of this.map.values()) this.free(v); this.map.clear(); }
}

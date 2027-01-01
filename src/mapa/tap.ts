/** Klepnutí = jeden prst, krátce a bez posunu. Cokoli jiného je posun nebo přiblížení a nic nevybírá. */
export const TAP = { ms: 500, touch: 9, mouse: 4 } as const;
interface Point { x: number; y: number }
export class Tap {
  private from: (Point & { id: number; t: number; slop: number }) | null = null;
  private down = new Set<number>();
  /** blocked: dotyk jen zastavil doběh posunu. */
  press(id: number, p: Point, t: number, touch: boolean, blocked = false): void {
    this.down.add(id);
    this.from = this.down.size === 1 && !blocked ? { id, x: p.x, y: p.y, t, slop: touch ? TAP.touch : TAP.mouse } : null;
  }
  move(p: Point): void { if (this.from && Math.hypot(p.x - this.from.x, p.y - this.from.y) > this.from.slop) this.from = null; }
  /** Vrátí true, když právě skončilo klepnutí. */
  release(id: number, p: Point, t: number): boolean {
    this.move(p);
    const f = this.from;
    this.down.delete(id);
    this.from = null;
    return !!f && f.id === id && t - f.t <= TAP.ms;
  }
  cancel(id: number): void { this.down.delete(id); this.from = null; }
}

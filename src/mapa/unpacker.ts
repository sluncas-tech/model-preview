/** Fronta na pracovní vlákno z inflate.ts. */
let worker: Worker | null = null, next = 0;
const waiting = new Map<number, { ok: (b: ArrayBuffer) => void; fail: (e: Error) => void }>();
function start(): Worker {
  const w = new Worker(new URL('./inflate.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<{ id: number; out?: ArrayBuffer; error?: string }>) => {
    const q = waiting.get(e.data.id);
    waiting.delete(e.data.id);
    if (e.data.out) q?.ok(e.data.out); else q?.fail(new Error(e.data.error));
  };
  w.onerror = () => { for (const q of waiting.values()) q.fail(new Error('Pracovní vlákno selhalo.')); waiting.clear(); };
  return w;
}
/** side > 0: hloubková dlaždice dané strany; 0: prostá data; −1: umělé světlo dlaždice. */
export function inflate(body: ArrayBuffer, side = 0): Promise<ArrayBuffer> {
  worker ??= start();
  const id = next++;
  return new Promise((ok, fail) => { waiting.set(id, { ok, fail }); worker!.postMessage({ id, body, side }, [body]); });
}

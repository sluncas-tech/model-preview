import { unpackDepth } from './depth.ts';
import { unpackLamps } from './lamps.ts';

/** Umělé světlo připravené k nahrání: maska na 4 bajtech a za ní jen neprázdné části. */
function lamps(raw: Uint8Array): ArrayBuffer {
  const t = unpackLamps(raw), parts = [t.four, t.fifth, t.glow].filter((q) => q !== null), out = new Uint8Array(4 + parts.reduce((s, q) => s + q.length, 0));
  out[0] = t.mask;
  let o = 4;
  for (const q of parts) { out.set(q, o); o += q.length; }
  return out.buffer;
}

/** Rozbalování dat mimo hlavní vlákno, aby načítání nezdržovalo snímky. */
self.onmessage = async (e: MessageEvent<{ id: number; body: ArrayBuffer; side: number }>) => {
  const { id, body, side } = e.data;
  try {
    const raw = await new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    const out = side < 0 ? lamps(new Uint8Array(raw)) : side ? unpackDepth(new Uint8Array(raw), side).buffer : raw;
    (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage({ id, out }, [out]);
  } catch (error) { self.postMessage({ id, error: String(error) }); }
};

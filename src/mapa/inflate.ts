import { unpackDepth } from './depth.ts';

/** Rozbalování dat mimo hlavní vlákno, aby načítání nezdržovalo snímky. */
self.onmessage = async (e: MessageEvent<{ id: number; body: ArrayBuffer; side: number }>) => {
  const { id, body, side } = e.data;
  try {
    const raw = await new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    const out = side ? unpackDepth(new Uint8Array(raw), side).buffer : raw;
    (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage({ id, out }, [out]);
  } catch (error) { self.postMessage({ id, error: String(error) }); }
};

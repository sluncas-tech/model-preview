// Lokální server pro prohlížení z počítače i telefonu v téže síti: npm run mapa
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT, SETS, lan, listen, option } from './server.mjs';

const port = Number(option('port', '4180')), sets = resolve(option('sady', SETS));
if (!existsSync(join(ROOT, 'dist', 'mapa.html'))) { console.error('Chybí sestavení. Spusťte nejdřív: npm run build'); process.exit(1); }
if (!existsSync(sets)) console.warn(`Složka se sadami neexistuje: ${sets}\nUpečte ji příkazem: npm run bake`);
await listen({ port, host: '0.0.0.0', sets }).catch((e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} je obsazený, zkuste --port 4181.` : e.message); process.exit(1); });
console.log(`2D prohlížeč   http://localhost:${port}/mapa.html`);
for (const ip of lan()) console.log(`  z telefonu   http://${ip}:${port}/mapa.html`);
console.log(`3D reference   http://localhost:${port}/\nSady           ${sets}`);

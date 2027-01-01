import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Upečené sady leží mimo repozitář. Jinou složku určí proměnná SADY nebo --sady. */
export const SETS = resolve(process.env.SADY ?? join(ROOT, '..', 'model-preview-podklady', 'iterace-05d1b', 'sady'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml' };

/** Soubor uvnitř kořene, nebo null. Cesta ven z kořene neprojde. */
export function locate(root, path) {
  let p;
  try { p = resolve(root, '.' + sep + decodeURIComponent(path)); } catch { return null; }
  if (p !== root && !p.startsWith(root + sep)) return null;
  return existsSync(p) && statSync(p).isFile() ? p : null;
}
function send(req, res, file, cache) {
  const s = statSync(file), tag = `"${s.size.toString(36)}-${Math.round(s.mtimeMs).toString(36)}"`;
  res.setHeader('ETag', tag);
  res.setHeader('Cache-Control', cache);
  if (req.headers['if-none-match'] === tag) { res.statusCode = 304; res.end(); return; }
  res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
  res.setHeader('Content-Length', s.size);
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}
/** Distribuce sad: /sady/index.json, manifesty a dlaždice. Nic negeneruje. */
export function serveSets(dir = SETS) {
  return (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith('/sady/') || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
    const path = url.pathname.slice('/sady/'.length);
    if (path === 'index.json') {
      const sets = !existsSync(dir) ? [] : readdirSync(dir).flatMap((id) => {
        try { const m = JSON.parse(readFileSync(join(dir, id, 'manifest.json'), 'utf8')); return [{ id, seed: m.seed }]; } catch { return []; }
      });
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(JSON.stringify(sets));
      return;
    }
    const file = locate(dir, path);
    if (!file) { res.statusCode = 404; res.end(); return; }
    // Adresa dlaždice nese otisk pečení, proto smí v mezipaměti zůstat natrvalo.
    send(req, res, file, url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache');
  };
}
export function serveDist(dir = join(ROOT, 'dist')) {
  return (req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const file = locate(dir, path.endsWith('/') ? `${path}index.html` : path);
    if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) { res.statusCode = 404; res.end(); return; }
    send(req, res, file, path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  };
}
export function listen({ port = 0, host = '127.0.0.1', sets = SETS, extra } = {}) {
  const a = serveSets(sets), b = serveDist();
  const server = createServer((req, res) => { const rest = () => a(req, res, () => b(req, res)); if (extra) extra(req, res, rest); else rest(); });
  return new Promise((ok, fail) => server.once('error', fail).listen(port, host, () => ok({ server, port: server.address().port })));
}
export const lan = () => Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
export const option = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : (process.argv[i + 1] ?? ''); };

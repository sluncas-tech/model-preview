import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Co rozhoduje o výsledku; dokumentace a cizí soubory v kořeni stav nemění. */
const CODE = ['src', 'tools', 'public', 'index.html', 'mapa.html', 'bake.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.js'];
/**
 * Kód, který právě běží: commit a jestli se od něj soubory liší, včetně nových.
 * Bez gitu se nic nehádá: sha je prázdné a dirty null.
 */
export function identity(root = ROOT) {
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  try { return { sha: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--untracked-files=all', '--', ...CODE) !== '' }; } catch { return { sha: '', dirty: null }; }
}
export const codeName = (c) => (!c?.sha ? 'neznámý kód' : `${c.sha.slice(0, 7)}${c.dirty ? ' s neuloženými změnami' : ''}`);

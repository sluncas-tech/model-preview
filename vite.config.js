import { defineConfig } from 'vite';
import { serveSets } from './tools/server.mjs';
import { identity } from './tools/version.mjs';

// Tři nezávislé stránky: 3D náhled, 2D prohlížeč předpečených dlaždic a pracovní stránka bakeru.
export default defineConfig({
  // Identita kódu v sestavení: protokoly měření podle ní poznají, co se měřilo.
  define: { __CODE__: JSON.stringify(identity()) },
  build: { rollupOptions: { input: { index: 'index.html', mapa: 'mapa.html', bake: 'bake.html' } } },
  plugins: [{ name: 'sady', configureServer: (s) => { s.middlewares.use(serveSets()); }, configurePreviewServer: (s) => { s.middlewares.use(serveSets()); } }],
});

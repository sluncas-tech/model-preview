// Měření energetické náročnosti na telefonu (iterace 05E0): npm run energie -- diagnostika | mereni | prepocet
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { charging, counterUnit, currentUnit, difference, dischargeSign, evaluate, group, neededSeconds, toMonotonic, updatePeriod } from '../src/energyMath.ts';
import { MODES } from '../src/mapa/energy.ts';
import { Adb, Sampler, phoneState } from './adb.mjs';
import { ROOT, SETS, listen, option } from './server.mjs';

const command = process.argv[2], flag = (n) => process.argv.includes(`--${n}`), wait = (s) => new Promise((r) => setTimeout(r, s * 1000));
const fmt = (v, d = 1) => (v === null || v === undefined ? '–' : v.toFixed(d).replace('.', ','));
const fail = (t) => { throw new Error(t); };
const count = (name, d, min, max) => { const v = Number(option(name, d)); return Number.isFinite(v) && v >= min && v <= max ? v : fail(`--${name} musí být číslo od ${min} do ${max}.`); };
const OUT = resolve(option('vystup', join(ROOT, '..', 'model-preview-podklady', 'iterace-05e0')));
const save = (name, data) => { mkdirSync(OUT, { recursive: true }); const f = join(OUT, name); writeFileSync(f, JSON.stringify(data, null, 1)); return f; };
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
const HELP = `Použití:
  npm run energie -- diagnostika                   co telefon umí změřit (40 s, jen čte)
  npm run energie -- mereni --rezim E1,E4          měření zvolených režimů
  npm run energie -- prepocet --soubor cesta.json  nové vyhodnocení uloženého protokolu

Volby měření:
  --rezim E1,E4 | vse    ${MODES.map((m) => `${m.id} ${m.name}`).join('\n                         ')}
  --opakovani 1          kolikrát zopakovat celou řadu (pro závěry nejméně 3)
  --delka 60             sekund na běh; E5 trvá vždy 240
  --metoda B             zakrývání A nebo B
  --pauza 120            nejkratší pauza mezi běhy v sekundách
  --presto               měřit i přes nesplněné podmínky (při nabíjení bez příkonu)
Společné: --zarizeni SERIAL, --adb cesta, --interval 1, --vystup složka, --port 4185, --sady složka`;

const adb = new Adb(option('adb', ''));
let sampler = null, tunnel = null, server = null;
async function cleanup() {
  sampler?.stop(); server?.close(); server?.closeAllConnections?.();
  if (tunnel) { const t = tunnel; tunnel = null; await adb.run(['reverse', '--remove', t], { soft: true, timeout: 5000 }); }
}
process.on('SIGINT', () => void cleanup().finally(() => process.exit(130)));

async function connect() {
  const d = await adb.choose(option('zarizeni', '')), phone = await phoneState(adb);
  console.log(`Telefon: ${phone.model || d.model}, Android ${phone.android || '?'}, připojení ${d.wifi ? 'Wi-Fi' : 'USB'}`);
  return { ...phone, pripojeni: d.wifi ? 'Wi-Fi' : 'USB' };
}
async function diagnose() {
  const phone = await connect();
  console.log('Vzorkuje se 40 s…');
  // Hustší vzorkování než při měření, aby bylo vidět, jak často se čidlo obnovuje.
  sampler = new Sampler(adb, 0.25, 4);
  sampler.start(); await wait(40); sampler.stop();
  const rec = sampler.recording, cur = rec.samples.filter((s) => s.current !== null), S = rec.states, last = S.at(-1);
  if (!last) fail('Telefon nevrátil žádný stav baterie. Zkontrolujte spojení příkazem adb devices.');
  const pick = (k) => S.filter((s) => s[k] !== null).map((s) => [s.t, s[k]]), free = !S.some((s) => charging(s) || s.simulated), unit = currentUnit(cur.map((s) => s.current));
  const sign = free ? dischargeSign(cur.map((s) => s.current)) : null, period = (p) => { const v = updatePeriod(p); return v === null ? 'beze změny nebo málo změn' : `asi ${fmt(v)} s`; };
  const rows = [['veličina', 'hodnota', 'zdroj', 'obnovuje se'],
    ['proud', cur.length ? `${cur.at(-1).current} ${unit ?? '(vždy nula)'}` : 'nedostupný', 'cmd battery get current_now', period(cur.map((s) => [s.t, s.current]))],
    ['napětí', last.voltage ? `${last.voltage} mV` : 'nedostupné', 'dumpsys battery', period(pick('voltage'))],
    ['čítač náboje', last.counter > 0 ? `${last.counter} ${counterUnit(S.map((s) => s.counter ?? 0))}` : 'nedostupný', 'dumpsys battery', period(pick('counter'))],
    ['teplota baterie', last.temperature !== null ? `${fmt(last.temperature)} °C` : 'nedostupná', 'dumpsys battery', period(pick('temperature'))],
    ['čítač energie', 'nedostupný', 'shell ho neumí přečíst', '–'],
    ['teplota GPU', rec.samples.at(-1)?.gpuC != null ? `${fmt(rec.samples.at(-1).gpuC)} °C` : 'nedostupná', 'thermal_zone gpuss', period(rec.samples.filter((s) => s.gpuC !== null).map((s) => [s.t, s.gpuC]))],
    ['vytížení GPU', rec.samples.some((s) => s.gpuBusy !== null) ? `${fmt(rec.samples.findLast((s) => s.gpuBusy !== null).gpuBusy)} %` : 'nedostupné nebo GPU spí', 'kgsl gpubusy', '–'],
    ['tepelný stav', phone.tepelnyStav ?? 'nedostupný', 'dumpsys thermalservice', '–'],
    ['napájení', last.simulated ? 'NASIMULOVANÉ' : last.powered.join(', ') || (charging(last) ? 'nabíjí se' : 'odpojeno'), 'dumpsys battery', '–']];
  const width = [0, 1, 2].map((i) => Math.max(...rows.map((r) => String(r[i]).length)));
  for (const r of rows) console.log(`  ${r.map((v, i) => String(v).padEnd(width[i] ?? 0)).join('  ')}`);
  const able = !!unit && !!last.voltage && !last.simulated;
  console.log(last.simulated ? '\nHodnoty baterie jsou přepsané. Vraťte skutečné: adb shell dumpsys battery reset'
    : !able ? '\nPříkon takto změřit nejde. Nejmenší další krok: pomocná aplikace pro Android s BatteryManager, po dohodě.'
      : !free ? '\nTelemetrie stačí. Telefon je ale napájený, znaménko a příkon se ověří až po odpojení USB.'
        : sign ? `\nTelemetrie stačí. Vybíjení má ${sign > 0 ? 'kladné' : 'záporné'} znaménko.` : '\nZnaménko proudu není jednoznačné, zopakujte diagnostiku se zapnutým displejem.');
  console.log(`Uloženo: ${save(`diagnostika-${stamp()}.json`, { verze: 1, druh: 'diagnostika', kdy: new Date().toISOString(), telefon: phone, jednotky: { proud: unit, znamenkoVybijeni: sign }, zaznam: rec })}`);
}

/** Podmínky, bez kterých výsledek nejde srovnávat. */
function obstacles(phone, s) {
  return [charging(s) && 'telefon je napájený: odpojte USB i nabíječku', s.simulated && 'hodnoty baterie jsou nasimulované: adb shell dumpsys battery reset', phone.automatickyJas && 'je zapnutý automatický jas: nastavte pevný', phone.uspornyRezim && 'je zapnutý úsporný režim: vypněte ho'].filter(Boolean);
}
const line = (b) => {
  const v = b.vysledek, f = b.zprava?.snimky;
  if (!v) return `${b.rezim} č. ${b.opakovani}: ${b.chyba}`;
  return [`${b.rezim} č. ${b.opakovani}: ${v.prikonW === null ? `příkon neurčen (${v.duvody.join('; ')})` : `${fmt(v.prikonW, 2)} W ± ${fmt(v.nejistotaPct)} %, ${fmt(v.energieJ)} J = ${fmt(v.energieMWh)} mWh za ${fmt(v.delkaS)} s${v.mJNaSnimek ? `, ${fmt(v.mJNaSnimek)} mJ na snímek` : ''}`}`,
    `   ${f ? `${fmt(f.fps)} FPS, p95 ${fmt(f.p95)} ms; ` : ''}baterie ${fmt(v.teplotaBaterieC.zacatek)} → ${fmt(v.teplotaBaterieC.konec)} °C, max ${fmt(v.teplotaBaterieC.max)}; vzorků ${v.vzorku}, chybí ${v.chybiVzorku}; náboj ${fmt(v.naboj.integrovanyMAh)} mAh, podle čítače ${fmt(v.naboj.citacMAh)}${v.gpu.vytizeniPct !== null ? `; GPU vytížená na ${fmt(v.gpu.vytizeniPct, 0)} %` : ''}`,
    ...b.varovani.map((w) => `   Pozor: ${w}`)].join('\n');
};
function judge(mode, run) {
  const v = run.vysledek, z = run.zprava, out = [];
  if (z.preruseno) out.push('stránka nebyla celou dobu na popředí, běh opakujte');
  if (!z.displejDrzen) out.push('prohlížeč nezaručil rozsvícený displej');
  if (z.pozadavkuPoSiti) out.push(`během měření šlo ${z.pozadavkuPoSiti} požadavků po síti, cache nebyla zahřátá`);
  if (z.snimkuBezDat) out.push(`${z.snimkuBezDat} snímků bez části obrazu`);
  if (run.telefonPo.obnovovaciHz && Math.abs(run.telefonPo.obnovovaciHz - 60) > 2) out.push(`displej běžel na ${Math.round(run.telefonPo.obnovovaciHz)} Hz, ne na 60`);
  if (run.telefonPo.tepelnyStav > 0) out.push('telefon omezoval výkon kvůli teplotě');
  if (run.teplejsi) out.push('baterie před během nevychladla na výchozí teplotu');
  if (v.nejistotaPct > 5 && !mode.fixed) out.push(`nejistota je nad 5 %, doporučená délka je ${neededSeconds(v.delkaS, v.nejistotaPct)} s`);
  // Krok čítače je v krátkém běhu velká část náboje, proto se rozdíl hlásí jen nad jeho rozlišení.
  const n = v.naboj;
  if (n.citacMAh !== null && n.integrovanyMAh !== null && Math.abs(n.integrovanyMAh - n.citacMAh) > Math.max(2 * (n.krokCitaceMAh ?? 1), 0.2 * n.integrovanyMAh)) out.push('proud a čítač náboje se rozcházejí víc než o rozlišení čítače');
  return out;
}
const PAIRS = [['E1', 'E2', 'dynamické stíny'], ['E3', 'E4', 'umělá světla'], ['E6', 'E4', '60 místo 30 FPS'], ['E0', 'E1', 'běžící renderer ve dne, jiný obraz'], ['E0N', 'E4', 'běžící renderer v noci, jiný obraz'], ['E0N', 'E0', 'denní místo nočního obrazu, hlavně displej']];
function summary(runs) {
  const good = runs.filter((b) => b.vysledek && !b.zprava.preruseno), groups = MODES.map((m) => group(m.id, good.filter((b) => b.rezim === m.id).map((b) => b.vysledek))).filter(Boolean), by = (id) => groups.find((g) => g.rezim === id);
  const diffs = PAIRS.flatMap(([a, b, co]) => (by(a) && by(b) ? [{ od: a, k: b, co, ...difference(by(a), by(b)) }] : []));
  return { skupiny: groups, rozdily: diffs };
}
function report(runs) {
  const s = summary(runs);
  const text = [];
  if (s.skupiny.length) text.push('Průměry (celý telefon včetně displeje a Wi-Fi):', ...s.skupiny.map((g) => `  ${g.rezim.padEnd(4)} ${fmt(g.prikonW, 2)} ± ${fmt(g.plusMinusW, 2)} W, ${g.behu}×${g.zOpakovani ? '' : ' (jen kolísání uvnitř běhu, pro závěr opakujte aspoň 3×)'}`));
  if (s.rozdily.length) text.push('Rozdíly:', ...s.rozdily.map((d) => `  ${d.k} − ${d.od}: ${d.W >= 0 ? '+' : '−'}${fmt(Math.abs(d.W), 2)} ± ${fmt(d.plusMinusW, 2)} W, ${d.co}; ${d.clear ? 'větší než nejistota' : 'v mezích nejistoty, nelze rozlišit'}`));
  text.push('Nejistota je statistická. Přesnost čidla proudu není známá a samostatný příkon GPU telefon neměří.');
  return { ...s, text: text.join('\n') };
}

async function measure() {
  const wanted = option('rezim', ''), modes = wanted.toLowerCase() === 'vse' ? [...MODES] : wanted.split(',').filter(Boolean).map((q) => MODES.find((m) => m.id === q.trim().toUpperCase()) ?? fail(`Neznámý režim „${q}“.\n\n${HELP}`));
  if (!modes.length) fail(`Zvolte režim.\n\n${HELP}`);
  const repeats = count('opakovani', '1', 1, 20), seconds = count('delka', '60', 10, 1800), pause = count('pauza', '120', 0, 3600), interval = count('interval', '1', 0.25, 10), port = count('port', '4185', 1, 65535), method = option('metoda', 'B').toUpperCase(), anyway = flag('presto'), sets = resolve(option('sady', SETS));
  if (!['A', 'B'].includes(method)) fail('--metoda je A nebo B.');
  if (!existsSync(join(ROOT, 'dist', 'mapa.html'))) fail('Chybí sestavení. Spusťte nejdřív: npm run build');
  if (!existsSync(join(sets, 'collina-1934', 'manifest.json'))) fail(`Sada collina-1934 není v ${sets}.`);
  const phone = await connect();
  sampler = new Sampler(adb, interval);
  sampler.start();
  for (let k = 0; !sampler.last; k++) { if (k > 30) fail('Telefon nevrací stav baterie. Spusťte diagnostiku.'); await wait(0.5); }
  // Na odpojení se počká, všechno ostatní se musí změnit před spuštěním.
  const stuck = () => obstacles(phone, sampler.last);
  if (!anyway) {
    if (charging(sampler.last) && !sampler.last.simulated) { console.log(phone.pripojeni === 'USB' ? 'Telefon je připojený přes USB. Pro měření ho připojte přes Wi-Fi (README) a kabel odpojte.' : 'Odpojte telefon od napájení, čeká se nejvýš 5 minut…'); for (let k = 0; k < 300 && phone.pripojeni !== 'USB' && charging(sampler.last); k++) await wait(1); }
    if (stuck().length) fail(`Měření nezačalo:\n- ${stuck().join('\n- ')}\nPřesto měřit: --presto`);
  } else for (const q of stuck()) console.log(`Pozor: ${q}`);
  if (sampler.last.level !== null && sampler.last.level < 25) console.log('Pozor: baterie má pod 25 %, telefon může omezit výkon.');
  const plan = Array.from({ length: repeats }, (_, r) => modes.map((mode) => ({ mode, r: r + 1 }))).flat(), base = sampler.last.temperature;
  const minutes = plan.reduce((a, { mode }) => a + (mode.fixed ? mode.seconds : seconds) + mode.warm.length * 28 + 10, 0) / 60 + ((plan.length - 1) * pause) / 60;
  console.log(`${plan.length} běhů, nejméně ${Math.ceil(minutes)} min. Baterie ${sampler.last.level ?? '–'} %, ${fmt(base)} °C.`);

  let job = { akce: 'cekej', text: 'Připravuje se měření…' }, settle = null, seen = 0;
  const reply = (res, v, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(v)); };
  const extra = (req, res, next) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (!path.startsWith('/energie/')) return next();
    if (path === '/energie/ukol' && req.method === 'GET') { seen = Date.now(); reply(res, job); if (job.akce === 'mer') job = { akce: 'cekej', text: 'Běh už byl vydán jiné stránce.' }; return; }
    if (path !== '/energie/zprava' || req.method !== 'POST') return reply(res, {}, 404);
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => { try { const z = JSON.parse(body); reply(res, {}); settle?.(z); } catch { reply(res, {}, 400); } });
  };
  ({ server } = await listen({ port, host: '127.0.0.1', sets, extra }).catch((e) => fail(e.code === 'EADDRINUSE' ? `Port ${port} je obsazený, zkuste --port 4186.` : e.message)));
  // Tunel dá stránce adresu localhost. Jen na ní smí prohlížeč držet rozsvícený displej a nezávisí na firewallu.
  await adb.run(['reverse', `tcp:${port}`, `tcp:${port}`]); tunnel = `tcp:${port}`;
  const address = `http://localhost:${port}/mapa.html?sada=collina-1934&energie=1`;
  await adb.shell(`am start -a android.intent.action.VIEW -d '${address}' com.android.chrome`, { soft: true });
  console.log(`V telefonu se otevře Chrome. Kdyby ne, otevřete v něm: ${address}`);
  for (let k = 0; !seen; k++) { if (k > 180) fail('Stránka v telefonu se do 3 minut neozvala. Je displej odemčený?'); await wait(1); }

  const runs = [], file = `mereni-energie-${stamp()}.json`, head = { verze: 1, druh: 'mereni', kdy: new Date().toISOString(), telefon: phone, nastaveni: { rezimy: modes.map((m) => m.id), opakovani: repeats, delka: seconds, pauza: pause, interval, metoda: method }, zacatek: { baterieProcent: sampler.last.level, teplotaBaterieC: base } };
  for (const [i, { mode, r }] of plan.entries()) {
    let hot = false;
    if (i) {
      const t0 = Date.now(), elapsed = () => (Date.now() - t0) / 1000, warm = () => base !== null && sampler.last.temperature !== null && sampler.last.temperature > base + 1;
      console.log(`Pauza, nejméně ${pause} s…`);
      job = { akce: 'cekej', text: 'Telefon chladne. Nechte ho ležet, displej zůstane tmavý.' };
      while (elapsed() < pause || (pause && warm() && elapsed() < Math.max(600, pause))) await wait(1);
      hot = warm();
    }
    const length = mode.fixed ? mode.seconds : seconds, id = i + 1, started = sampler.last;
    console.log(`\n${id}/${plan.length} ${mode.id}: ${mode.name}`);
    const run = { rezim: mode.id, opakovani: r, poradi: id, baterieProcentPred: started.level, teplejsi: hot, varovani: [] };
    const z = await new Promise((done) => {
      const timer = setTimeout(() => done({ chyba: 'stránka neposlala výsledek' }), (length + mode.warm.length * 3 * 28 + 120) * 1000);
      settle = (q) => { if (q.beh === id) { clearTimeout(timer); done(q); } };
      job = { akce: 'mer', beh: id, rezim: mode.id, delka: length, metoda: method, zatez: [100, 30] };
    });
    settle = null; job = { akce: 'cekej', text: 'Zpracovává se výsledek…' };
    runs.push(run);
    if (z.chyba) { run.chyba = z.chyba; console.log(line(run)); if (z.chyba.startsWith('stránka')) break; continue; }
    run.telefonPo = await phoneState(adb);
    // Ještě jeden stav baterie za koncem, kvůli čítači a kontrole nabíjení.
    await wait(6 * interval);
    const a = toMonotonic(sampler.recording.states, z.start), b = toMonotonic(sampler.recording.states, z.stop);
    run.zprava = z;
    if (a === null || b === null) { run.chyba = 'chybí hodiny telefonu'; delete run.zprava; console.log(line(run)); continue; }
    run.usek = { od: a, do: b };
    run.zaznam = sampler.slice(a, b);
    run.vysledek = evaluate(run.zaznam, a, b, z.snimku);
    run.varovani = judge(mode, run);
    console.log(line(run));
    save(file, { ...head, obnovenychSpojeni: sampler.restarts, souhrn: summary(runs), behy: runs });
  }
  job = { akce: 'konec', text: 'Hotovo. Stránku můžete zavřít.' };
  await wait(4);
  const end = report(runs);
  const path = save(file, { ...head, obnovenychSpojeni: sampler.restarts, souhrn: { skupiny: end.skupiny, rozdily: end.rozdily }, behy: runs });
  console.log(`\n${'─'.repeat(60)}\n${end.text}\n\nProtokol: ${path}`);
  if (runs.length < plan.length || runs.some((b) => b.chyba)) process.exitCode = 1;
}
function recompute() {
  const p = option('soubor', '');
  if (!p) fail('Zadejte --soubor.');
  const d = JSON.parse(readFileSync(p, 'utf8'));
  if (d.druh !== 'mereni') fail('Soubor není protokol měření.');
  for (const b of d.behy) if (b.zaznam) { b.vysledek = evaluate(b.zaznam, b.usek.od, b.usek.do, b.zprava.snimku); b.varovani = judge(MODES.find((m) => m.id === b.rezim), b); }
  console.log([...d.behy.map(line), '', report(d.behy).text].join('\n'));
}
try {
  if (command === 'diagnostika') await diagnose();
  else if (command === 'mereni') await measure();
  else if (command === 'prepocet') recompute();
  else console.log(HELP);
} catch (e) { console.error(`\n${e.message}`); process.exitCode = 1; } finally { await cleanup(); }

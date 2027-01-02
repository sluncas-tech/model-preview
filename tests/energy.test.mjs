import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Reader, chargeCheck, counterUnit, currentUnit, difference, dischargeSign, evaluate, group, integrate, margin, neededSeconds, parseBattery, toMonotonic, updatePeriod } from '../src/energyMath.ts';
import { MODES, due, hourAt } from '../src/mapa/energy.ts';
import { GROUPS, soon } from '../src/mapa/lamps.ts';
import { SUNRISE, SUNSET } from '../src/mapa/sun.ts';
import { Adb, samplerScript } from '../tools/adb.mjs';

const near = (a, b, e = 1e-6) => assert.ok(a !== null && Math.abs(a - b) <= e, `${a} ≠ ${b}`);
const state = (t, o = {}) => ({ t, epoch: 1.8e12 + t * 1000, voltage: 4000, counter: 3000, temperature: 30, level: 80, status: 3, powered: [], simulated: false, cpu: t * 0.05, ...o });
/** Záznam 0–80 s: proud a napětí jako funkce času. */
const record = ({ current = () => 500_000, states = {}, times } = {}) => {
  const at = times ?? Array.from({ length: 81 }, (_, i) => i);
  return { interval: 1, samples: at.map((t) => ({ t, current: current(t), vbat: null, gpuC: null, gpuBusy: null })), states: Array.from({ length: 17 }, (_, i) => state(i * 5, typeof states === 'function' ? states(i * 5) : states)) };
};
test('energie: 500 mA při 4 V po 60 s jsou 2 W, 120 J, 33,33 mWh', () => {
  const r = evaluate(record(), 10, 70, 3600);
  assert.deepEqual(r.duvody, []);
  near(r.prikonW, 2); near(r.energieJ, 120); near(r.energieMWh, 33.33); near(r.mJNaSnimek, 33.33); near(r.naboj.integrovanyMAh, 8.33); near(r.pokrytiPct, 100);
  assert.equal(r.chybiVzorku, 0);
});
test('energie: znaménko a jednotky výrobce výsledek nemění', () => {
  for (const f of [() => -500_000, () => 500, () => -500]) near(evaluate(record({ current: f }), 10, 70).prikonW, 2);
  assert.equal(evaluate(record({ current: () => -500 }), 10, 70).jednotky.znamenkoVybijeni, -1);
  near(evaluate(record({ states: { voltage: 4_000_000 } }), 10, 70).prikonW, 2);
  assert.equal(currentUnit([-400000, 0, 800000]), 'uA'); assert.equal(currentUnit([350, -900]), 'mA'); assert.equal(currentUnit([0, 0]), null);
  assert.equal(counterUnit([2786]), 'mAh'); assert.equal(counterUnit([2786000]), 'uAh'); assert.equal(counterUnit([0]), null);
  assert.equal(dischargeSign([1, 1, -1, -1, 1, -1]), null);
});
test('energie: nepravidelné vzorky se váží skutečnou délkou intervalu', () => {
  // Hustě vzorkovaná první půlka má 1 A, řídká druhá 0,2 A; prostý průměr vzorků by vyšel špatně.
  const times = [...Array.from({ length: 161 }, (_, i) => i / 4), ...Array.from({ length: 20 }, (_, i) => 42 + 2 * i)];
  const r = evaluate(record({ times, current: (t) => (t <= 40 ? 1e6 : 2e5) }), 10, 70);
  near(r.prumerProudMA, (1000 * 30 + 600 * 2 + 200 * 28) / 60, 0.1);
  const q = integrate([[0, 0], [10, 10]], 2, 4, 20);
  near(q.sum, 6); near(q.covered, 2);
});
test('energie: výpadek se nevymýšlí, dlouhý příkon zruší', () => {
  const without = (a, b) => record({ times: Array.from({ length: 81 }, (_, i) => i).filter((t) => t <= a || t >= b) });
  const small = evaluate(without(30, 35), 10, 70);
  near(small.prikonW, 2); assert.equal(small.chybiVzorku, 4); near(small.pokrytiPct, 91.7);
  const large = evaluate(without(20, 50), 10, 70);
  assert.equal(large.prikonW, null); assert.match(large.duvody.join(), /pokrývají jen 50 %/);
});
test('energie: při nabíjení se proud baterie nevydává za spotřebu', () => {
  const r = evaluate(record({ current: () => -400_000, states: { powered: ['USB'], status: 2 } }), 10, 70, 100);
  assert.equal(r.prikonW, null); assert.equal(r.energieJ, null); assert.equal(r.mJNaSnimek, null); near(r.cistyProudPriNabijeniMA, -400);
  // Stačí krátké připojení uprostřed.
  assert.equal(evaluate(record({ states: (t) => (t === 40 ? { powered: ['USB'] } : {}) }), 10, 70).prikonW, null);
  assert.match(evaluate(record({ states: { simulated: true } }), 10, 70).duvody.join(), /nasimulované/);
});
test('energie: chybějící veličiny jsou null s důvodem', () => {
  const r = evaluate(record({ current: () => null, states: { counter: null, temperature: null } }), 10, 70);
  assert.equal(r.prikonW, null); assert.equal(r.naboj.citacMAh, null); assert.equal(r.teplotaBaterieC.max, null); assert.match(r.duvody.join(), /nevrací proud/);
  assert.match(evaluate(record({ states: { voltage: null } }), 10, 70).duvody.join(), /napětí/);
  assert.match(evaluate({ interval: 1, samples: record().samples, states: [] }, 10, 70).duvody.join(), /chybí stav baterie/);
});
test('energie: čítač náboje se porovná s integrací', () => {
  const r = evaluate(record({ states: (t) => ({ counter: Math.round(3000 - (t * 500) / 3600) }) }), 10, 70);
  near(r.naboj.citacMAh, 9); assert.equal(r.naboj.krokCitaceMAh, 1);
});
test('čtení telefonu: skutečný tvar výstupu, napájení a přepsané hodnoty', () => {
  const text = 'Current Battery Service state:\r\n  AC powered: false\r\n  USB powered: true\r\n  Max charging voltage: 5000000\r\n  Charge counter: 2786\r\n  status: 2\r\n  level: 63\r\n  voltage: 3952\r\n Time when the latest updated value of the voltage was sent via battery changed broadcast: +21d2h59m2s\r\n  temperature: 280\r\n';
  assert.deepEqual(parseBattery(text), { voltage: 3952, counter: 2786, temperature: 28, level: 63, status: 2, powered: ['USB'], simulated: false });
  assert.equal(parseBattery(`  (UPDATES STOPPED -- use 'reset' to restart)\n${text}`).simulated, true);
  const r = new Reader();
  for (const l of ['S 100.50|-469000|3986|30500|32000|101947 1007370', 'B 100.60 1798885061044710826', ...text.split('\n'), 'K', '0m00.04s 0m00.23s', '0m01.13s 0m01.95s', 'E', 'S 101.5|||||', 'smetí', 'S 102.5|1|2']) r.line(l);
  assert.equal(r.samples.length, 3); near(r.samples[0].gpuBusy, 10.12, 0.01); assert.equal(r.samples[0].gpuC, 32); assert.equal(r.samples[1].current, null);
  assert.equal(r.states.length, 1); near(r.states[0].cpu, 3.35); near(toMonotonic(r.states, r.states[0].epoch + 2500), 103.1, 1e-3);
});
test('nejistota, opakování a rozdíly', () => {
  const noise = (n) => Array.from({ length: n }, (_, i) => 2 + 0.3 * Math.sin(i * 12.9898) * (i % 3 ? 1 : -1));
  assert.ok(margin(noise(400)) < margin(noise(60))); assert.equal(margin([1, 2]), null);
  // Pomalé kolísání nese méně informace než stejně velký rychlý šum.
  assert.ok(margin(Array.from({ length: 60 }, (_, i) => 2 + Math.sin(i / 8))) > margin(Array.from({ length: 60 }, (_, i) => 2 + Math.sin(i * 2.5))));
  assert.equal(neededSeconds(60, 4), 60); assert.equal(neededSeconds(60, 10), 240);
  const runs = (...w) => w.map((prikonW) => ({ prikonW, nejistotaPct: 2 })), a = group('E3', runs(2, 2.1, 1.9)), b = group('E4', runs(3, 3.1, 2.9));
  assert.ok(a.zOpakovani && !group('E1', runs(2)).zOpakovani); assert.equal(group('E1', runs(null)), null);
  assert.ok(difference(a, b).clear); near(difference(a, b).W, 1); assert.ok(!difference(a, group('E1', runs(2.05, 2.15, 1.95))).clear);
  near(updatePeriod(Array.from({ length: 40 }, (_, i) => [i / 4, Math.floor(i / 4)])), 1);
});
test('režimy: E2 zůstane ve dne a bez světel, noc má všechna světla, strop 30 FPS', () => {
  const mode = (id) => MODES.find((m) => m.id === id), e2 = mode('E2');
  for (let t = 0; t <= 600; t += 0.5) { const h = hourAt(e2, t); assert.ok(h > SUNRISE && h < SUNSET && !soon(h, Math.max(0.5, e2.rate * 8)), String(h)); }
  near(hourAt(mode('E5'), 240), 5); assert.equal(mode('E5').seconds * mode('E5').rate, 24);
  const { id, name, fps, ...e6 } = mode('E6'), { id: i4, name: n4, fps: f4, ...e4 } = mode('E4');
  assert.deepEqual(e6, e4); assert.equal(fps, 30); assert.equal(f4, null); assert.equal(GROUPS.length, 5);
  for (const hz of [60, 90, 120]) { let last = 0, n = 0; for (let i = 1; i <= hz * 10; i++) { const now = (i * 1000) / hz; if (due(now - last, 30)) { last = now; n++; } } near(n, 300, 1); }
});
test('vzorkování na telefonu jen čte', () => {
  const s = samplerScript(1, 5);
  assert.ok(!/battery (set|unplug|reset)|settings put|\bsu\b|setprop|dumpsys battery [a-z]/.test(s)); assert.match(s, /sleep 0\.87/);
});
test('výběr telefonu: týž telefon uvedený dvakrát se pozná, dva různé ne', async () => {
  const choose = async (ids) => { process.env.FAKE_IDS = ids; try { return (await new Adb('tests/fake-adb.mjs').choose('')).serial; } finally { delete process.env.FAKE_IDS; } };
  assert.equal(await choose('abc,abc'), '192.0.2.1:5555'); assert.equal(await choose(''), '192.0.2.1:5555');
  await assert.rejects(choose('abc,def'), /Vyberte zařízení/);
});
test('kontrola nábojem: hrubé skoky čítače se porovnají jen mezi skoky', () => {
  // 500 mA po 20 min; čítač se obnoví jednou za 250 s, mezitím stojí.
  const states = Array.from({ length: 241 }, (_, i) => state(i * 5, { counter: Math.round(3000 - (Math.floor((i * 5) / 250) * 250 * 500) / 3600) })), samples = Array.from({ length: 1201 }, (_, t) => ({ t, current: 500_000, vbat: null, gpuC: null, gpuBusy: null }));
  const r = chargeCheck({ interval: 1, samples, states });
  near(r.integrovanyMAh, 104.2, 0.1); near(r.rozdilPct, 0, 1);
  assert.equal(chargeCheck({ interval: 1, samples, states: states.slice(0, 60) }), null);
  assert.equal(chargeCheck({ interval: 1, samples, states: states.map((s, i) => (i === 9 ? { ...s, powered: ['USB'] } : s)) }), null);
});

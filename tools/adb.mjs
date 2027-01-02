// Spojení s telefonem přes ADB pro měření energie. Na telefonu jen čte, nic nenastavuje.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Reader } from '../src/energyMath.ts';

const sdk = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe') : '';
/** Skript .mjs místo adb slouží testům, které telefon napodobují. */
export class Adb {
  constructor(path = '') {
    const p = path || process.env.ADB || (sdk && existsSync(sdk) ? sdk : 'adb');
    [this.file, this.head] = p.endsWith('.mjs') ? [process.execPath, [p]] : [p, []];
    this.serial = '';
  }
  args(a) { return [...this.head, ...(this.serial ? ['-s', this.serial] : []), ...a]; }
  /** Výstup příkazu; při chybě vyhodí její text, s `soft` vrátí prázdný řetězec. */
  run(a, { soft = false, timeout = 20_000 } = {}) {
    return new Promise((ok, fail) => execFile(this.file, this.args(a), { timeout, maxBuffer: 2 ** 25, windowsHide: true }, (e, out, err) => {
      if (!e || soft) return ok(e ? '' : out);
      fail(new Error(e.code === 'ENOENT' ? 'Příkaz adb nebyl nalezen. Nainstalujte Android Platform Tools, nebo zadejte --adb "C:\\cesta\\adb.exe".' : `adb ${a.join(' ').slice(0, 80)}: ${(err || e.message).trim()}`));
    }));
  }
  shell(cmd, o) { return this.run(['shell', cmd], o); }
  async devices() {
    const out = await this.run(['devices', '-l']);
    return out.split('\n').slice(1).map((q) => q.trim()).filter((q) => q && !q.startsWith('*')).map((q) => {
      const [, serial, state] = /^(.+?)\s+(device|offline|unauthorized|authorizing|connecting|recovery|no permissions)\b/.exec(q) ?? [];
      return { serial, state, model: /model:(\S+)/.exec(q)?.[1] ?? '', wifi: /:\d+$|_adb-tls-connect/.test(serial ?? '') };
    }).filter((d) => d.serial);
  }
  /**
   * Zvolené zařízení, jinak jediné připojené; z více má přednost jediné přes Wi-Fi.
   * Po `adb connect` bývá tentýž telefon v seznamu dvakrát: pod adresou a pod jménem, které adb našlo samo.
   */
  async choose(wanted) {
    const all = await this.devices(), on = all.filter((d) => d.state === 'device'), air = on.filter((d) => d.wifi);
    const ids = !wanted && air.length > 1 ? await Promise.all(air.map((d) => this.run(['-s', d.serial, 'shell', 'getprop ro.serialno'], { soft: true, timeout: 8000 }).then((v) => v.trim()))) : [];
    const same = ids.length > 0 && ids[0] !== '' && ids.every((v) => v === ids[0]), wifi = same ? [air.find((d) => /:\d+$/.test(d.serial)) ?? air[0]] : air;
    const list = all.map((d) => `  ${d.serial}  ${d.model}  ${d.wifi ? 'Wi-Fi' : 'USB'}  ${d.state}`).join('\n');
    const d = wanted ? on.find((q) => q.serial === wanted) : on.length === 1 ? on[0] : wifi.length === 1 ? wifi[0] : null;
    if (!d) throw new Error(!all.length ? 'Žádné zařízení. Spárujte a připojte telefon podle README, kapitola „Měření energie“.' : `Vyberte zařízení přes --zarizeni:\n${list}${all.some((q) => q.state === 'unauthorized') ? '\nStav unauthorized: potvrďte ladění na displeji telefonu.' : ''}`);
    this.serial = d.serial;
    return d;
  }
}

/** Jedna trvalá smyčka na telefonu; nový příkaz adb pro každý vzorek by telefon víc zatížil. */
export function samplerScript(interval, every, max = 20_000) {
  return ['V=; G=; H=; for d in /sys/class/thermal/thermal_zone*; do n=; read n <$d/type; case "$n" in vbat) V=$d/temp;; gpuss-0) G=$d/temp;; gpuss-1) H=$d/temp;; esac; done 2>/dev/null',
    `k=0; while [ $k -lt ${max} ]; do read u r </proc/uptime; c=$(cmd battery get -f current_now 2>/dev/null); case "$c" in *[!0-9-]*) c=;; esac`,
    'v=; g=; h=; q=; { read v <$V; read g <$G; read h <$H; read q </sys/class/kgsl/kgsl-3d0/gpubusy; } 2>/dev/null; echo "S $u|$c|$v|$g|$h|$q"',
    `if [ $((k%${every})) -eq 0 ]; then read u r </proc/uptime; echo "B $u $(date +%s%N)"; dumpsys battery; echo K; times; echo E; fi`,
    // Čtení samo trvá na Redmi asi 0,13 s.
    `k=$((k+1)); sleep ${Math.max(0.05, interval - 0.13).toFixed(2)}; done`].join('; ');
}
/** Průběžné vzorkování; po výpadku spojení se samo obnoví a mezera zůstane v datech vidět. */
export class Sampler {
  reader = new Reader();
  restarts = 0;
  constructor(adb, interval = 1, every = 5) { Object.assign(this, { adb, interval, every, live: false }); }
  get recording() { return { interval: this.interval, samples: this.reader.samples, states: this.reader.states }; }
  get last() { return this.reader.states.at(-1) ?? null; }
  start() {
    this.live = true;
    this.child = spawn(this.adb.file, this.adb.args(['shell', samplerScript(this.interval, this.every)]), { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    createInterface({ input: this.child.stdout }).on('line', (l) => this.reader.line(l));
    this.child.on('error', () => {});
    this.child.on('close', () => { if (this.live) { this.restarts++; this.timer = setTimeout(() => { if (this.live) this.start(); }, 2000); } });
  }
  stop() { this.live = false; clearTimeout(this.timer); this.child?.kill(); }
  /** Část záznamu kolem úseku, aby protokol obsahoval syrová data ke každému běhu. */
  slice(a, b, pad = 10) { const f = (q) => q.t >= a - pad && q.t <= b + pad; return { interval: this.interval, samples: this.reader.samples.filter(f), states: this.reader.states.filter(f) }; }
}
/** Nastavení telefonu, která měření ovlivní. */
export async function phoneState(adb) {
  const get = (c) => adb.shell(c, { soft: true }).then((v) => v.trim()), num = (v) => (/^-?[\d.]+$/.test(v) ? Number(v) : null);
  const [model, android, system, brightness, auto, saver, timeout, display, thermal] = await Promise.all(['getprop ro.product.model', 'getprop ro.build.version.release', 'getprop ro.mi.os.version.name', 'settings get system screen_brightness', 'settings get system screen_brightness_mode', 'settings get global low_power', 'settings get system screen_off_timeout', 'dumpsys display | grep -m1 mActiveRenderFrameRate', 'dumpsys thermalservice | grep -m1 "Thermal Status"'].map(get));
  return { model, android, system, jas: num(brightness), automatickyJas: auto === '' ? null : auto === '1', uspornyRezim: saver === '' ? null : saver === '1', zhasnutiS: num(timeout) === null ? null : num(timeout) / 1000, obnovovaciHz: num(/=([\d.]+)/.exec(display)?.[1] ?? ''), tepelnyStav: num(/:\s*(\d+)/.exec(thermal)?.[1] ?? '') };
}

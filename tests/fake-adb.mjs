// Náhrada adb pro zkoušky: telefon, který se vybíjí přesně 700 mA při 3,8 V. Hodnoty jsou vymyšlené, do měření nepatří.
const a = process.argv.slice(2).join(' '), up = () => (Date.now() / 1000 - 1.79e9).toFixed(2), usb = process.env.FAKE_USB === '1';
const battery = () => `Current Battery Service state:\n  AC powered: false\n  USB powered: ${usb}\n  Wireless powered: false\n  Dock powered: false\n  Max charging current: 0\n  Charge counter: ${Math.round(4000 - ((Date.now() / 1000) % 10000) * (700 / 3600))}\n  status: ${usb ? 2 : 3}\n  level: 80\n  voltage: 3800\n  temperature: 281\n`;
const twins = (process.env.FAKE_IDS ?? '').split(',').filter(Boolean), names = ['adb-fake-1._adb-tls-connect._tcp', '192.0.2.1:5555'];
if (a.startsWith('devices')) console.log(['List of devices attached', ...(twins.length ? names : names.slice(1)).map((n, i) => `${n} device product:fake model:Zkusebni_telefon transport_id:${i + 1}`)].join('\n'));
else if (a.includes('ro.serialno')) console.log(twins[names.findIndex((n) => a.includes(n))] ?? '');
else if (a.includes('while [')) {
  const every = Number(/k%(\d+)/.exec(a)[1]), pause = Number(/sleep ([\d.]+)/.exec(a)[1]);
  let k = 0;
  const tick = () => {
    console.log(`S ${up()}|${usb ? -400000 : 700000 + (k % 2 ? 1000 : -1000)}|3800|45000|46000|500000 1000000`);
    if (k % every === 0) console.log(`B ${up()} ${Date.now()}000000\n${battery()}K\n0m00.01s 0m00.02s\n0m00.${String(k % 60).padStart(2, '0')}s 0m00.00s\nE`);
    k++;
  };
  tick(); setInterval(tick, pause * 1000);
} else if (a.includes('ro.product.model')) console.log('Zkušební telefon');
else if (a.includes('build.version.release')) console.log('16');
else if (a.includes('brightness_mode') || a.includes('low_power')) console.log('0');
else if (a.includes('mActiveRenderFrameRate')) console.log('    mActiveRenderFrameRate=60.000004');

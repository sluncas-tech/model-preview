# Měření energie na Redmi Note 13 Pro: návod a meze

Měří se odběr celého telefonu: displej, procesor, GPU, paměť i Wi-Fi. Samostatný příkon GPU telefon neposkytuje.

## 1. Co telefon umí

Ověřeno 2. 1. 2027 čtením přes USB na připojeném Redmi (2312DRA50G, Android 16, HyperOS 3), bez rootu a bez změny nastavení.

| Veličina | Zdroj | Zjištění |
|---|---|---|
| Proud baterie | `cmd battery get -f current_now` | ano, v µA, nová hodnota asi po 1 s |
| Průměrný proud | `cmd battery get current_average` | vrací stále 0, nepoužívá se |
| Napětí | `dumpsys battery` | ano, v mV |
| Čítač náboje | `dumpsys battery`, Charge counter | ano, ale v mAh místo obvyklých µAh; při měření stojí i několik minut a pak skočí o desítky mAh |
| Čítač energie | – | shell ho nenabízí |
| Teplota baterie, stav nabíjení | `dumpsys battery` | ano |
| Tepelný stav | `dumpsys thermalservice` | ano |
| Teplota GPU | teplotní zóny `gpuss-0`, `gpuss-1` | ano |
| Vytížení GPU | `kgsl-3d0/gpubusy` | ano, v procentech času; není to příkon |
| `/sys/class/power_supply` | – | přístup odepřen, neobchází se |
| Měřiče větví napájení | `dumpsys powerstats` | prázdné |

**Znaménko je opačné, než uvádí dokumentace Androidu:** kladný proud je vybíjení, záporný nabíjení. Nástroj se na to nespoléhá a určí znaménko z doby, kdy je telefon odpojený. Jednotky pozná podle velikosti čísel.

**Vysvětlení poklesu baterie při USB:** port dává telefonu nejvýš 500 mA. Při zátěži čítač náboje klesal i s připojeným kabelem, telefon tedy bral víc, než dostával.

Proud i napětí jsou k dispozici, pomocná aplikace pro Android proto není potřeba.

## 2. Připojení přes Wi-Fi

Počítač i telefon musí být ve stejné síti. Příkaz `adb` je na počítači dostupný, nainstaloval se se scrcpy. Jinde stačí Android Platform Tools.

1. V telefonu: Nastavení → Další nastavení → Možnosti pro vývojáře → Bezdrátové ladění → zapnout. Názvy se mohou podle verze HyperOS mírně lišit.
2. Tamtéž „Spárovat zařízení pomocí párovacího kódu“. Telefon ukáže adresu s portem a šestimístný kód. Na počítači zadejte tuto adresu a potom kód:

   ```powershell
   adb pair ADRESA:PORT_PAROVANI
   ```

3. Zavřete okno s kódem. Na obrazovce Bezdrátové ladění je jiná adresa s jiným portem. Tu použijte pro připojení:

   ```powershell
   adb connect ADRESA:PORT
   ```

4. Odpojte USB a zkontrolujte, že v seznamu zůstal telefon s adresou a stavem `device`. Týž telefon tam může být dvakrát, nástroj to pozná:

   ```powershell
   adb devices -l
   ```

Párování stačí jednou. Port pro připojení se mění po každém zapnutí bezdrátového ladění. Po měření ladění vypněte.

## 3. Diagnostika

S odpojeným USB a rozsvíceným displejem:

```powershell
npm run energie -- diagnostika
```

Trvá 40 s. Vypíše, co se čte, v jakých jednotkách a jak často se to mění. Na konci má být „Telemetrie stačí. Vybíjení má kladné znaménko.“

## 4. Příprava telefonu

- Obnovovací frekvence pevně 60 Hz, automatický jas vypnutý, jas nastavený a dál neměněný.
- Úsporný režim vypnutý, ostatní aplikace zavřené, telefon na stole mimo slunce a bez krytu.
- Baterie mezi 40 a 80 %, odpojené USB i nabíječka.
- Displej odemčený. Během měření se telefonu nedotýkejte.

Nabíjení, automatický jas a úsporný režim nástroj kontroluje a bez nápravy měření nezačne. Nastavení telefonu sám nemění.

## 5. Pilot

Připravte sestavení a spusťte dva režimy po třech opakováních, 20 až 30 minut:

```powershell
npm run build
```

```powershell
npm run energie -- mereni --rezim E3,E4 --opakovani 3
```

V Chrome na telefonu se otevře stránka sama. Mezi běhy je displej černý a telefon chladne nejméně 2 minuty a než se baterie vrátí na výchozí teplotu s tolerancí 1 °C, nejdéle 10 minut.

Pilot rozhodne, jestli 60 s stačí:

- nejistota běhu do 5 %: stačí,
- nad 5 %: nástroj sám napíše doporučenou délku, zadá se jako `--delka 180`,
- opakování téhož režimu se liší víc než nejistota jednotlivých běhů: pomůže víc opakování nebo delší pauza, ne delší běh.

### Výsledek pilotu 2. 1. 2027

Jas 27, 60 Hz, 59,8 až 59,9 FPS, baterie 29 až 30 °C, všechny běhy platné.

| Režim | Běhy (W) | Průměr | Energie na snímek | Vytížení GPU |
|---|---|---|---|---|
| E3 noc bez světel | 1,67 / 1,72 / 1,63 | 1,68 ± 0,11 W | 28,0 mJ | 67 % |
| E4 noc se světly | 1,85 / 1,87 / 2,02 | 1,91 ± 0,23 W | 32,0 mJ | 75 % |

Rozdíl E4 − E3 je +0,24 ± 0,25 W. Ve všech třech dvojicích má stejný směr, 95% mez ale těsně nesplnil. Nejistota jednoho běhu byla 2,6 až 6,1 %, 60 s je tedy na hraně a pro celou řadu se používá 120 s.

Celá řada trvá dvě až čtyři a půl hodiny podle toho, jak rychle telefon mezi běhy chladne:

```powershell
npm run energie -- mereni --rezim vse --opakovani 3 --delka 120
```

### Výsledek celé řady 2. 1. 2027

Jas 27, 60 Hz, 8 režimů po 3 opakováních, 120 s na běh (E5 240 s). Všech 24 běhů je platných, bez chybějících vzorků a bez požadavků po síti. Řada trvala 4 h 20 min a vzala 26 % baterie. Náboj integrovaný z proudu se od čítače telefonu liší o 0,7 %.

| Režim | Běhy (W) | Průměr | Energie na snímek | Vytížení GPU |
|---|---|---|---|---|
| E0 statický den | 1,03 / 0,94 / 0,94 | 0,97 ± 0,13 W | – | – |
| E0N statická noc | 0,96 / 0,98 / 0,91 | 0,95 ± 0,09 W | – | – |
| E1 den, pevné slunce | 1,69 / 1,75 / 1,75 | 1,73 ± 0,09 W | 28,9 mJ | 67 % |
| E2 den, dynamické stíny | 1,84 / 1,73 / 1,78 | 1,78 ± 0,14 W | 29,8 mJ | 68 % |
| E3 noc bez světel | 1,70 / 1,72 / 1,72 | 1,71 ± 0,04 W | 28,6 mJ | 69 % |
| E4 noc se světly | 1,83 / 1,91 / 1,93 | 1,89 ± 0,13 W | 31,6 mJ | 75 % |
| E5 celý den | 1,86 / 1,87 / 1,82 | 1,85 ± 0,06 W | 30,9 mJ | 71 % |
| E6 jako E4, 30 FPS | 1,47 / 1,41 / 1,40 | 1,43 ± 0,09 W | 47,6 mJ | 65 % |

| Rozdíl | Příkon | Závěr |
|---|---|---|
| E4 − E6, 60 místo 30 FPS | +0,47 ± 0,15 W | prokázaný |
| E4 − E3, umělá světla | +0,18 ± 0,13 W | prokázaný, potvrzuje směr pilotu |
| E2 − E1, dynamické stíny | +0,05 ± 0,17 W | neprokázaný, v jedné ze tří dvojic opačný |
| E1 − E0, běžící renderer ve dne | +0,76 ± 0,16 W | prokázaný |
| E4 − E0N, běžící renderer v noci | +0,94 ± 0,15 W | prokázaný |

Režimy bez stropu držely 59,8 až 59,9 FPS, p95 16,8 ms. E6 držel 29,9 FPS. Vytížení GPU se mezi režimy nedá převést na příkon, protože nástroj nezaznamenává takt GPU.

- **Varování „baterie nevychladla“** má 17 z 24 běhů. Řada začala s baterií na 26 °C a telefon se na 27 °C většinou nevrátil, takže pauzy trvaly celých 10 minut. Baterie byla po celou řadu mezi 26 a 29,7 °C, tepelný stav systému zůstal 0 a průměr všech režimů se mezi opakováními nezvýšil (1,55 / 1,54 / 1,53 W). Na závěry to vliv nemá.
- **Nejistota jednoho běhu nad 5 %** zůstala u všech běhů E6 (6,5 až 11,4 %) a u dvou běhů E0N. Opakování se přesto shodují.

## 6. Režimy

Vždy `collina-1934`, 100 chodců a 30 vozidel, vybraný dům a rodiny, metoda B (jinak `--metoda A`), stejná 28s trasa dokola. Před každým během se trasa projede naprázdno kvůli cache a zahřátí.

| Režim | Obsah | Délka |
|---|---|---|
| E0 | statický denní obraz, smyčka stojí | 60 s |
| E0N | statický noční obraz se světly, smyčka stojí | 60 s |
| E1 | den, slunce stojí v 15.30 | 60 s |
| E2 | den 10.30 až 16.30, dynamické stíny, 0,1 h dne za sekundu (den za 4 minuty) | 60 s |
| E3 | noc 22.00 bez umělých světel | 60 s |
| E4 | noc 22.00, všechna světla | 60 s |
| E5 | celý den od 5.00, stejná rychlost jako E2 | 240 s |
| E6 | jako E4, nejvýš 30 FPS; jen zkušební přepínač | 60 s |

Při jiné délce se úsek E2 po 60 s vrací na 10.30. Skok stojí jeden přepočet stínů navíc.

## 7. Jak výsledek číst

- **Příkon** je vybíjecí proud × napětí, integrovaný podle skutečných časů vzorků. Začátek a konec úseku hlásí stránka v hodinách telefonu, stejné hodiny čte i vzorkování.
- **Porovnávejte rozdíly:** E2 − E1 dynamické stíny, E4 − E3 umělá světla, E4 − E6 šedesát místo třiceti snímků. Nástroj je vypíše a řekne, zda jsou větší než nejistota.
- **Displej:** AMOLED bere podle obrazu. E4 − E3 proto obsahuje i jasnější obraz. E0 − E0N ukazuje hlavně vliv displeje mezi dnem a nocí; při jiném pohledu než na trase je to jen odhad.
- **Nejistota** je statistická, 95 %. Při třech a více opakováních vychází z jejich rozptylu. Přesnost samotného čidla výrobce neuvádí, absolutní watty proto berte jako orientační.
- **Čítač náboje** je nezávislá kontrola. Pro jednotlivý běh je moc hrubý, nástroj ho proto porovná s proudem až za celé měření včetně pauz.
- **Nabíjení:** při napájení zůstane příkon prázdný a uvede se jen čistý proud baterie.
- **Výpadky** se nedopočítávají. Pod 90 % pokrytí úseku je příkon prázdný. Co telefon neposkytl, je v protokolu `null`.
- **Teplota baterie** není teplota GPU. Ta je v protokolu zvlášť, z vlastního čidla.
- **Režie:** vzorkování po 1 s zabralo na telefonu asi 8 % jednoho jádra a běží i Wi-Fi. Je ve všech režimech stejná, rozdíly tedy neovlivní, absolutní hodnoty mírně zvyšuje.

Protokoly se syrovými vzorky se ukládají do `C:\dev\model-preview-podklady\iterace-05e0`. Starší protokol znovu vyhodnotí:

```powershell
npm run energie -- prepocet --soubor CESTA.json
```

## 8. Když něco nejde

- **Stránka se neotevře:** otevřete v Chrome na telefonu adresu, kterou nástroj vypsal. Začíná `localhost`, vede tunelem ADB. Jen na ní smí prohlížeč držet rozsvícený displej.
- **Více různých zařízení:** přidejte `--zarizeni` a označení z `adb devices`.
- **Krátký výpadek Wi-Fi:** vzorkování se obnoví samo, mezera je v protokolu. Když se ztratí celé připojení, zopakujte `adb connect` a měření.
- **Zkouška bez odpojení USB:** `--presto` projde celý postup, příkon ale zůstane prázdný.

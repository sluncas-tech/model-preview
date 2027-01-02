# Osvětlení chodců a vozidel podle polohy (iterace 05D2)

Chodec nebo vozidlo dostane jedno číslo pro slunce a jedno pro umělé světlo podle místa, kde zrovna je. Barva modelu, jeho prostorové stínování, denní tón i zvýraznění výběru zůstávají. Objekty dál nevrhají stíny a světlo lamp je nebarví.

![Noc, collina-1934: nahoře bez D2, dole s ním](noc-collina.jpg)
![Podvečer 17.00, roma: nahoře bez D2, dole s ním](den-roma.jpg)

## Mapy umělého světla

Baker spočítá pět map, jednu pro každou skupinu světel z D1b, a k nim mapu volného prostoru.

| Vlastnost | Hodnota |
|---|---|
| Souřadnice | světové metry, x východ, z jih; `x0`, `z0` v manifestu je severozápadní roh, hodnota patří středu buňky |
| Hustota | 2 vzorky na metr, 204 × 168 vzorků |
| Výška | 1 m nad zemí; podél tras nad skutečnou výškou trasy, tedy i na schodech a v průjezdu |
| Jednotka | osvit ve stejné škále jako slunce a dlaždice D1b |
| Uložení | 8 bitů, `v = 255 · √(E / 12)`, zpět `E = 12 · (v / 255)²` |
| Interpolace | dvojlineární na uložené hodnotě, umocní se až po ní |
| Řídkost | dlaždice 32 × 32 vzorků; prázdné se neukládají, které existují, říká maska |
| Soubor | `objekty.bin`, zabalený deflate; popis je v manifestu pod `actors`, formát verze 1 |

Zdroje, útlum i zákryty jsou tytéž jako u D1b a počítá je společný kód. Model není plocha s jedním natočením, proto se bere průměr přes osvětlenou polovinu koule, tedy polovina dopadajícího světla.

| | collina-1934 | roma |
|---|---|---|
| Zabaleno | 27,2 kB | 27,4 kB |
| Uložené dlaždice ze 42 (pět skupin a volný prostor) | 34, 31, 30, 4, 27, 42 | 31, 33, 29, 4, 32, 42 |
| Největší osvit skupin | 5,3 / 1,7 / 8,1 / 4,1 / 1,1 | 20,3 / 10,7 / 9,8 / 4,7 / 1,9 |
| Body tras mimo volný prostor | 0 z 6 407 | 0 z 6 265 |
| Výška tras proti mapě, nejvíc | 0,11 m | 0,24 m |
| Výpočet map | asi 2 s | asi 2 s |

Rozsah 12 překročí v sadě `roma` jediný vzorek těsně u lampy, na trase neleží. Na trasách rozsah stačí všude.

**Jedna výšková úroveň stačí:** žádné dvě trasy neleží nad sebou. Kontroluje to rozdíl výšky tras a mapy v tabulce a test. Kdyby přibyl průchod nad průchodem, rozdíl vyskočí a formát bude potřebovat druhou vrstvu; `storeys` v manifestu je na to připravené.

**Domy neprosvítají:** mapa volného prostoru vzniká postupem od tras tak, že se ve výšce kotvy nesmí projít zdí ani sklem. Vzorky uvnitř domů se do vyhlazení nepočítají, ani světlé, ani tmavé.

## Jak to běží

1. Před kreslením města se pro každý objekt ve výřezu nakreslí jeden bod do malé textury. Shader v něm vyhodnotí slunce a součet lamp v kotvě objektu.
2. Slunce čte z týchž tří map stínů jako město a se stejnými vahami, proto se prolíná přesně s ním. Statické stíny se nezměnily.
3. Lampy násobí skutečná intenzita skupin z D1b, včetně rozjasnění a ručních posuvníků.
4. Model si svou hodnotu přečte při běžném kreslení. Procesor z grafické karty nic nečte.

**Vyhlazení** je prostorové: 48 bodů v kruhu o poloměru 0,75 m, u vozu podél jízdy 1,5krát protaženém. V čase se nic nedotahuje, po skoku hodin se světlo objektů ustálí zároveň s městem. Poloměr jde měnit od 0 do 1,5 m.

**Chybějící data:** dokud mapa není načtená, mají objekty společné světlo jako dřív. Pak se během půl sekundy prolnou. Nepovedené stažení se zkouší znovu po 2 s.

## Ovládání

Panel „Světlo na objektech (D2)“ má přepínač, vyhlazení, náhled map v půdorysu a hodnoty vybraného chodce nebo vozidla. Růžové body jsou chodci, modré vozidla a žlutý je vybraný objekt.

![Diagnostika: součet map podle času a hodnoty vybraného vozidla](diagnostika.jpg)

Adresa: `d2=0` vypne, `vyhlazeni=0.5` nastaví poloměr. Čas a skupiny ovládají stejné prvky jako D1b.

## Pečení

Obě sady vznikly doplněním sad z D1b. Všechny jejich soubory kromě manifestu jsou bajt po bajtu stejné, přibyl jen `objekty.bin`:

```powershell
npm run bake -- --seed collina-1934 --doplnit C:\dev\model-preview-podklady\iterace-05d1b\sady
```

Baker před doplněním ověří, že scéna i všechny zdroje světla odpovídají uložené sadě. Běžné `npm run bake -- --seed …` upeče všechno včetně map objektů. Sady jsou v `C:\dev\model-preview-podklady\iterace-05d2\sady` a prohlížeč je bere jako výchozí.

## Ukázky pohybu

Nahoře bez D2, dole s ním. Sledovaný objekt je uprostřed.

![Vozidlo vjíždí do stínu domu, collina-1934, 9.30](vuz-stin.jpg)
![Chodec vychází z průjezdu, collina-1934, 11.00](prujezd-den.jpg)
![Chodec odchází od osvětleného obchodu, collina-1934, 22.00](chodec-noc.jpg)
![Schodiště Gradonata, roma, 22.00](schody-noc.jpg)

## Co se ověřilo na počítači

Počítač: Intel UHD 630, Chrome bez okna, obraz 393 × 780 při hustotě 2,75, trasa 28 s. Hodnoty jsou informativní, o telefonu nic neříkají.

Sada `collina-1934`, 100 chodců a 30 vozidel, průjezd s teplou cache (měřeno na commitu `c583994`):

| Čas | Metoda | D2 vyp: FPS, p95, snímků nad 20 ms | D2 zap: FPS, p95, snímků nad 20 ms |
|---|---|---|---|
| den, čas stojí | A | 59,9, 16,8 ms, 2 | 59,9, 16,8 ms, 0 |
| den, čas stojí | B | 59,9, 16,8 ms, 0 | 59,9, 16,8 ms, 0 |
| noc | A | 59,9, 16,8 ms, 0 | 59,9, 16,8 ms, 0 |
| noc | B | 59,9, 16,8 ms, 0 | 59,9, 16,8 ms, 0 |
| cyklus, den za minutu | A | 59,9, 16,8 ms, 1 | 59,9, 17,8 ms, 8 |
| cyklus, den za minutu | B | 59,9, 16,8 ms, 0 | 59,9, 16,8 ms, 2 |

- Nejhorší studený průjezd: cyklus, metoda A, D2 zapnuté, p95 18,2 ms a 24 snímků nad 20 ms; bez D2 to bylo 16,9 ms a 3 snímky. Jde o jediné opakování, příčinu rozdílu z něj určit nelze.
- 200 chodců a 60 vozidel během cyklu s D2: 59,8 až 59,9 FPS, p95 nejvýš 16,9 ms.
- Průchod D2: medián 0,3 až 0,5 ms na GPU a 0,1 ms ve skriptu.
- Přenos navíc: jeden požadavek, asi 27 kB, při teplé cache nic. Grafická paměť navíc asi 0,2 MB.
- V prvním průjezdu se program překládal při prvním zapnutí a jednou zdržel snímek o 116 ms. Od commitu `62235e9` se překládá na pozadí; v doměření trval nejdelší průchod ve skriptu 4,2 ms. Kolem načtení mají objekty 7 až 10 snímků společné světlo.
- Doměření na `62235e9`, metoda B, teplá cache: `collina-1934` den, `roma` noc s D2 i bez a `roma` cyklus mají 59,9 FPS a p95 16,8 ms.

Dál se ověřilo:

- Vypnuté D2 dává stejný obraz jako předchozí verze: 8 záběrů z obou sad, 0 odlišných hodnot.
- Hodnota z grafické karty se od výpočtu na procesoru liší nejvýš o 0,003.
- Po skoku času se objekty ustálí zároveň s městem (17 a 17 ms do noci, asi 440 ms na denní hodinu, kdy se nejdřív kreslí mapa stínů).
- Při chůzi a jízdě po všech druzích tras se světlo lamp změní nejvýš o 6,5 % za snímek a slunce nejvýš o 0,18 u vozidel na ostré hraně stínu.
- Chybějící mapa (404) ani ztráta grafického kontextu nezpůsobí chybu ani skok.
- Nástroj na energii prošel celým srovnáním se simulovaným telefonem. Na skutečném telefonu se `--d2` nespouštělo.
- Celé pečení `collina-1934` předchozí a novou verzí na stejném počítači dalo shodné soubory. Navíc je jen `objekty.bin` a údaje v manifestu. Uložené sady z D1b vznikly na jiném stroji, s novým pečením se proto bajt po bajtu neshodují; z toho důvodu se doplňovaly, nepekly znovu.
- Build a 72 testů projdou.

Surové výsledky jsou v `C:\dev\model-preview-podklady\iterace-05d2`, soubory `mereni-pocitac-*.json`.

## Identita měření

Protokoly E0 ani testů v prohlížeči dosud neuváděly commit, stav souborů ani otisk sady. Nově obsahují:

| Údaj | Test v prohlížeči (verze 5) | Energie (verze 2) |
|---|---|---|
| Commit stránky a neuložené změny | `kod` | `behy[].zprava.kod` |
| Commit nástroje a neuložené změny | – | `nastroj` |
| Otisk sady, scény, verze manifestu, commit bakeru | `sada` | `sada`, `behy[].zprava.identitaSady` |
| Otisk, formát a commit map pro objekty | `sada.objekty` | `sada.objekty` |
| Stav D2 a vyhlazení | `behy[].d2`, `vyhlazeniM` | `behy[].d2`, `zprava.d2`, `zprava.vyhlazeniM` |

Jde jen o nová pole. Staré protokoly zůstaly, jak byly, a `npm run energie -- prepocet` je čte se stejnými výsledky. Sady z D1b commit bakeru neznají, proto je u nich `kod: null`. Když stránka a nástroj pocházejí z různých commitů, nástroj to u běhu ohlásí.

## Energetické srovnání na Redmi

Telefon připravte podle [návodu E0](../iterace-05e0/navod.md), kapitoly 2 a 4, se stejným jasem jako minule (27) a 60 Hz. Potom:

```powershell
npm run build
```

```powershell
npm run energie -- mereni --rezim E4,E5 --d2 srovnat --opakovani 3 --delka 120
```

Je to 12 běhů metodou B se 100 chodci a 30 vozidly: E4 po 120 s, E5 vždy celých 240 s. Běh bez D2 a s ním jdou po sobě a jejich pořadí se střídá. Nejkratší doba je asi 75 minut, podle chladnutí telefonu spíš dvě hodiny.

Souhrn uvede rozdíly „E4+D2 − E4“ a „E5+D2 − E5“ s 95% mezí. V E0 měla E4 mez ±0,13 W a E5 ±0,06 W, rozdíl menší než asi 0,1 až 0,2 W proto toto měření nerozliší. Takový výsledek znamená „menší než mez“, ne „nulový“. Bez `--d2` se měří stav řady E0.

## Meze

- Celý objekt má jednu hodnotu. Vůz napůl ve stínu se ztmaví celý, postupně.
- Světlo z opačné strany nízké zídky se může ve vyhlazení projevit do 0,75 m.
- Slunce se vyhodnocuje ve zjednodušené geometrii map stínů, stejně jako u města.
- Objekty nestíní sobě navzájem ani městu; to by byla etapa D3.

# model-preview

Pokus: procedurálně sestavené italské město 30. let ve svahu, prohlížené v prohlížeči. Three.js, TypeScript, Vite.

![Křivá čtvrť, seed collina-1934](docs/iterace-04/05-celek-collina-1934-den-D.jpg)

Jsou tu tři scény, přepínají se v panelu nebo parametrem `scena` v adrese:

- **Křivá** (`?scena=nepravidelna`, výchozí, iterace 04): zakřivené ulice, šikmá křižovatka, klínové a lichoběžníkové domy.
- **Čtvrť** (`?scena=ctvrt`, iterace 02): 23 až 24 domů a kostel, tři ulice, stupňovitá ulička, křižovatky, náměstí a vnitroblok.
- **Ulice** (`?scena=ulice`, iterace 01): původní řada pěti domů beze změny geometrie.

## Spuštění

Vyžaduje Node.js 22.12 nebo novější a prohlížeč s WebGL 2.

```
npm install
npm run dev      # vypíše adresu, obvykle http://localhost:5173
npm run build    # kontrola typů a sestavení do dist/
npm run preview  # náhled sestavené verze
npm test         # technické testy dlaždic, cache a 2D prohlížeče
```

Předpečený 2D obraz pro počítač i telefon popisuje kapitola [Předpečená čtvrť](#předpečená-čtvrť-a-2d-prohlížeč-iterace-05a).

## Ovládání

| Akce | Myš / tlačítko | Klávesa |
| --- | --- | --- |
| Otáčení | levé tlačítko | |
| Posun | pravé tlačítko | |
| Přiblížení | kolečko | |
| Pevný pohled, 36 px/m | Pevný pohled | R |
| Stejný úhel, celý model v okně | Celý model | C |
| Den / noc | Noc | N |
| Náhodný seed | Náhodný | G |
| Materiály A původní / B bitmapy / C hybrid / D kameny | Původní, Bitmapy, Hybrid, Kameny | 1, 2, 3, 4 |
| Měřítko pevného pohledu | 10,3 / 20 / 36 px/m | |
| Velikost kamenů a spár (režim D) | posuvníky, 1× až 4× | |

Scéna, seed, materiály i noční režim jsou v adrese, například `?scena=ctvrt&seed=via-7&material=B&noc=1`. V režimu D přibývá `kamen` (násobek řady 16 cm, 0,75 až 5, výchozí 4) a `spara` (podíl spáry na šířce řady, 0,04 až 0,3, výchozí 0,12). Výchozí je režim D. Stejný seed dá stejnou scénu. Rozbalovací seznam domů ukazuje jejich parametry, počet trojúhelníků, čas výpočtu geometrie a otisk, podle kterého lze shodu ověřit.

## Souřadnice a projekce

- Jednotka je metr. +X je východ, +Y nahoru, +Z jih.
- Pevný pohled je pravá izometrie: ortografická kamera ve směru (1, 1, 1) od středu ulice, azimut 45°, elevace asin(1/√3) ≈ 35,264°.
- Kamera stojí na **jihovýchodě a hledí k severozápadu**. Jen tak jsou vidět jižní a východní fasády; z kamery na severozápadě by byly vidět severní a západní.
- Na obrazovce míří východ (+X) vpravo dolů pod −30°, jih (+Z) vlevo dolů pod −150° (tedy osa se sklonem +30°) a výška svisle vzhůru.
- Měřítko 36 px/m se měří **podél průmětu vodorovné osy**: 1 m po ose X nebo Z zabere na obrazovce úsečku 36 CSS px (31,18 px vodorovně, 18 px svisle). V pravé izometrii platí totéž pro výšku.
- Zkrácení os je √(2/3), zoom kamery je proto 36 / √(2/3) ≈ 44,09 px na metr v rovině kolmé k pohledu.

## Jak to funguje

| Soubor | Obsah |
| --- | --- |
| `src/rng.ts` | generátor náhody ze seedu s nezávislými podproudy |
| `src/terrain.ts` | jediný zdroj výšek: ulice, chodníky, svah, zahrada |
| `src/builder.ts` | skladač geometrie; slévá díly podle materiálu |
| `src/materials.ts` | povrchy počítané ze světové pozice, režimy A, B, C |
| `src/rig.ts` | nebe, slunce a stíny společné pro náhled i baker |
| `src/diagnostics.ts` | měření přepnutí na noc |
| `src/bake.ts`, `bake.html` | iterace 05A: pracovní stránka bakeru |
| `src/mapa/`, `mapa.html` | iterace 05A: 2D prohlížeč, nedováží nic z 3D části |
| `tools/bake.mjs`, `tools/pyramid.mjs` | iterace 05A: pečení, zmenšování, komprese |
| `tools/serve.mjs`, `tools/server.mjs` | iterace 05A: server pro počítač a telefon |
| `tests/` | technické testy (`npm test`) |
| `src/mapa/models.ts`, `traffic.ts`, `actorShader.ts` | iterace 05B: modely, pohyb a shader objektů, společné pro 2D i 3D |
| `src/mapa/objects.ts`, `occluder.ts`, `depth.ts` | iterace 05B: kreslení objektů ve 2D, metoda B a kodek hloubky metody A |
| `src/lampBake.ts` | iterace 05D1b: zdroje z generátoru, rozdělení do skupin, osvit se zákryty a neon |
| `src/mapa/lamps.ts`, `lamplight.ts` | iterace 05D1b: skupiny, jejich časy a formát dlaždic; načítání, záře a neon v klientovi |
| `src/worldBake.ts`, `src/mapa/local.ts` | iterace 05D2: mapy umělého světla v souřadnicích světa, jejich formát a vzorkování |
| `src/mapa/localLight.ts`, `localPanel.ts` | iterace 05D2: světlo objektů podle polohy a diagnostický panel |
| `tools/version.mjs` | commit a neuložené změny pro protokoly a manifesty |
| `src/mapa/sun.ts`, `states.ts` | iterace 05D1a: dráha slunce, tónování a rozvrh stínových stavů, bez závislostí |
| `src/mapa/sunlight.ts`, `normals.ts` | iterace 05D1a: mapy stínů, přepočet světla po dlaždicích, zápis normál |
| `src/mapa/ids.ts`, `marks.ts`, `picker.ts` | iterace 05C: identifikační mapa, barvy označení, výběr podle viditelnosti |
| `src/mapa/selection.ts`, `tap.ts` | iterace 05C: stav výběru s testovacím panelem, rozlišení klepnutí a posunu |
| `src/ways.ts`, `src/actors.ts` | iterace 05B: trasy z plánu čtvrti a tytéž objekty ve 3D referenci |
| `tools/prepare_textures.py` | příprava runtime kopií textur z originálů |
| `src/facade.ts` | okna, dveře, okenice, balkony, markýzy, štíty |
| `src/roof.ts` | sedlová střecha z jednotlivých tašek, pobytová terasa |
| `src/house.ts` | parametry domu, osazení na terén a sestavení domu |
| `src/street.ts` | iterace 01: vozovka, chodníky, opěrné zdi; sdílené vybavení |
| `src/ground.ts` | iterace 02: povrch z jedné mřížky a podélné profily ulic |
| `src/district.ts` | iterace 02: plán čtvrti, parcely, osazení, vybavení |
| `src/church.ts` | kostel se zvonicí |
| `src/network.ts` | iterace 04: osy ulic, křižovatky, zaoblená nároží, operace s mnohoúhelníky |
| `src/planGround.ts` | iterace 04: povrch z obecných mnohoúhelníků, svislé stěny na výškových rozdílech |
| `src/quarter.ts` | iterace 04: plán a osazení křivé čtvrti |
| `src/paving.ts` | iterace 04: geometrie lože, tedy tvar a poloha každého kamene |
| `src/pavingBake.ts` | iterace 04: vykreslení kamenů z atlasu do dlaždic |
| `src/stoneAtlas.json` | rohy a průměrný tón všech 144 kamenů atlasu |
| `src/square.ts` | kašna a stánek sdílené oběma čtvrtěmi |
| `tools/prepare_stones.py` | příprava atlasu kamenů z originálů |
| `src/view.ts` | kamera a projekce |

- **Dům** je seznam parametrů (`HouseSpec`): funkce, šířka, hloubka, podlaží, osy oken, střecha, barvy, balkony. Všech pět domů staví stejný kód.
- **Osazení:** podlaha leží 17 cm nad nejvyšším bodem chodníku před domem. Rozdíl k terénu vyrovnává sokl s patou pod povrchem a vstupní schody, jejichž počet se dopočítá.
- **Návaznost v ulici 01:** povrchy jsou pásy se společnými hranami a stejným vzorkováním.
- **Textury** se počítají ze světové pozice, takže se na styku dílů nelámou.

### Čtvrť

- **Výšky:** dolní a horní ulice mají vlastní podélný profil a svah mezi nimi je plynule prolíná. V pásu každé příčné ulice je podélný sklon nulový, proto jsou křižovatky vodorovné a všechny větve v nich mají stejnou výšku.
- **Povrch:** každý kus (vozovka, obrubník, chodník, schod, zídka, dvůr) je obdélník s vlastní výškovou funkcí. Všechny leží na jedné mřížce. Kde se sousední buňky výškou liší, vloží se svislá stěna, takže mezera nemůže vzniknout.
- **Domy** staví tentýž generátor jako v iteraci 01. Dostane jen popis okolí: výšku terénu na čtyřech stranách a sousedy. Okna, sokly a pavlače se vynechají tam, kde stojí soused nebo svah.
- **Rohové domy** mají druhou uliční fasádu s okny v přízemí, průběžné římsy, nárožní bosáž a valbu.
- **Vnitroblok** má vodorovný dvůr ve výšce podlahy domu s klenutým průchodem z gradonaty.
- **Seed mění i prostor:** šířku a hloubku náměstí a bloku, sklony, převýšení, polohu schodiště a kostela, dělení parcel, stranu průchodu i počet domů v horní řadě.

### Křivá čtvrť

- **Osy:** Via Curva je esovitá, Via Obliqua ji protíná šikmo a stoupá, Via del Clivo mezi nimi opisuje oblouk. Za kostelem vede stupňovitá Gradonata. Seed mění tvar os, úhel křižovatky, sklony, parcely i počet domů.
- **Parcely** mají boky kolmé k ose ulice, takže v oblouku vycházejí lichoběžníkové. V ostrém nároží stojí klínový dům. Šikmé boky má celý dům včetně říms a střechy.
- **Výšky:** každá ulice má podélný profil a napříč je vodorovná. Mimo ulice se profily prolínají podle vzdálenosti. Uzly jsou vodorovné; za ostrým nárožím drží Via Obliqua rovinu déle, jinak by se chodníky obou ulic výškově rozešly.
- **Povrch** je omezená triangulace jediné sítě hran. Kde se sousední plochy výškou liší, vznikne svislá stěna, takže mezera nemůže vzniknout. Pás podél ulice bez domu dostane zeď.

## Materiály (iterace 03)

![Srovnání A, B, C](docs/iterace-03/srovnani-krizovatka-36pxm-den-collina-1934.jpg)

Režimy se týkají vozovky, dlažby a omítky, ostatní povrchy jsou vždy procedurální. Přepínač mění jedinou uniformní proměnnou, takže geometrie, kamera, světla ani shadery se nemění.

- **A původní:** vykreslení shodné s iterací 02.
- **B bitmapy:** vozovka a dlažba 2 × 2 m, omítka 4 × 4 m. Omítka se dělí svou průměrnou barvou a násobí barvou domu, takže domy zůstávají barevně rozlišené.
- **C hybrid:** bitmapa nese kameny, spáry a praskliny. Procedurálně se přidává jen to, co je větší než dlaždice nebo závisí na místě: tónové odchylky, špína, vlhká místa s nižší drsností, vzlínání u soklu a stékání pod římsou. Procedurální spáry a stíny kamenů z režimu A se nepřidávají, aby se stínování nepočítalo dvakrát.

**Mapování.** Vozovka a dlažba se promítají shora ve světových metrech s jedinou orientací, proto kresba prochází křižovatkou i přes hranice dílů. Na svahu se tím kameny protáhnou nejvýš asi o 2 % (sklon 21 %). Svislé plochy berou výšku ze světové osy Y. Každý dům má vlastní posun omítky, bez rotace. V hybridu se střídají dva odběry téže omítky, aby opakování po 4 m nebylo vidět. Povrch dlažby sdílejí i náměstí, schodiště a dvůr; terakotové střešní terasy zůstávají procedurální.

**Filtrování.** Kopie mají 1024 px, trilineární mipmapy a anizotropii až 16×.

**Příprava kopií** (`python tools/prepare_textures.py <originály>`, potřebuje numpy, scipy, Pillow): vyrovnání velkých skvrn, srovnání tónu protilehlých okrajů, u omítky překrytí mechového pruhu u spodní hrany. Proporce kamenů se nemění a originály se jen čtou.

## Vozovka z jednotlivých kamenů (iterace 04, režim D)

![Křižovatka, velikosti a měřítka](docs/iterace-04/01-krizovatka-velikosti.jpg)

Mění se jen vozovka. Chodníky a omítky zůstávají v hybridu C.

**Lože** (`src/paving.ts`) neví nic o grafice. Vydá seznam čtyřúhelníků a trojúhelníků:

1. Řady běží rovnoběžně s osou ulice a každá má vlastní staničení ve skutečných metrech. V oblouku se proto kameny neroztahují, vnější řada jich má víc.
2. Přednostní ulice prochází křižovatkou, ostatní u ní končí šikmo seříznutými kameny.
3. Nároží vyplní vějíř soustředných řad kolem oblouku obrubníku. Krátké řady u hrotu se dělí poměrně, aby nezbyly úlomky.

**Výběr kamene:** tvar otvoru určí kategorii (čtverec, obdélník, lichoběžník, trojúhelník). Varianta se losuje ze seedu a polohy tak, aby se nesešla s blízkým stejným kamenem a aby vyrovnávala tón okolí. Obraz se namapuje na rohy otvoru.

**Render** (`src/pavingBake.ts`): kameny se jednou vykreslí shora do dlaždic 16 × 16 m po 1024 px (zhruba 60 px/m) s přesahem 0,5 m a mipmapami. Důvody:

- při 10,3 px/m má kámen jen pár pixelů, a mipmapy ho zprůměrují klidněji než tisíce samostatných hran;
- pečení je oddělený krok se vstupem „seznam kamenů a atlas“, takže ho lze přesunout na server;
- cena za snímek nezávisí na počtu kamenů.

**Atlas** `public/textures/road-stones.webp`: 2048 × 2048 px, 12 × 12 buněk po 170 px. Delší strana kamene má 130 px, kolem je nejméně 20 px průhledného okraje s rozlitou barvou. Kvadranty: čtverce vlevo nahoře, obdélníky vpravo nahoře, lichoběžníky vlevo dole, trojúhelníky vpravo dole, vždy 6 × 6 variant. `src/stoneAtlas.json` obsahuje pro každý kámen rohy v pixelech (levý horní, pravý horní, pravý dolní, levý dolní; u trojúhelníku vrchol, pravý, levý) a průměrný tón v lineárním prostoru.

Příprava (`python tools/prepare_stones.py <originály> [nahled.png]`, potřebuje numpy, scipy, Pillow): najde kámen v každé buňce, odřízne pozadí, mřížku a zář, zmenší ho a uloží. Kresba kamenů se nemění a originály se jen čtou.

**Výchozí nastavení je 4×**: řada 65 cm, spára 7,7 cm (rozhodnutí zadavatele, iterace 04 doporučovala 3×). Je to nadsázka kvůli čitelnosti při 10,3 px/m, skutečná kostka má kolem 16 cm. Šířka řady se mírně zaokrouhlí, aby se na šířku ulice vešel celý počet řad.

### Měření přepnutí na noc

Panel „Měření přepnutí na noc“ stránku znovu načte a změří první a opakované přepnutí. Sloupec *celkem* končí dokončením snímku, *js* je zablokovaná stránka, *překlad* čekání na překlad shaderů uvnitř js, *gpu* čas z časovače GPU. Je-li první přepnutí výrazně delší než druhé, rozdíl připadá na jednorázovou přípravu nočních shaderů. Ustálený noční snímek ukazuje trvalou zátěž. Parametr `&lamp=9` v adrese měření omezí počet lamp.

## Předpečená čtvrť a 2D prohlížeč (iterace 05A)

![Srovnání 3D a 2D](docs/iterace-05a/02-krizovatka-collina-1934.jpg)

Křivá čtvrť se jednou vykreslí do obrazových dlaždic. Prohlížeč pak stahuje jen obrázky, bez geometrie, materiálů a světel.

```
npm install
npm run build                     # sestaví všechny tři stránky
npm run bake -- --seed collina-1934
npm run bake -- --seed roma
npm run mapa                      # server, vypíše adresy pro počítač i telefon
```

- **Počítač:** `http://localhost:4180/mapa.html`, 3D reference je na `http://localhost:4180/`.
- **Telefon:** musí být ve stejné síti. Otevřete adresu, kterou `npm run mapa` vypíše u řádku „z telefonu“. Při prvním spuštění Windows nabídne povolení Node.js ve firewallu, stačí soukromá síť.
- Sady zná i `npm run dev` a `npm run preview`. Server spuštěný před stažením iterace 05A je nutné spustit znovu.
- **Sady** se ukládají do `../model-preview-podklady/iterace-05d2/sady`, mimo repozitář. Jinou složku určí `--sady <cesta>` nebo proměnná `SADY`, u obou příkazů stejně.
- **Prohlížeč pro pečení** je nainstalovaný Chrome nebo Edge. Jiný určí `--prohlizec <cesta>`. Všechny volby vypíše `npm run bake -- --help`.

Adresa 2D prohlížeče bere `sada`, `u`, `v` (střed pohledu), `m` (px/m), `cache` (strop v MB) a `holy=1` (bez ovládání). Parametry `u`, `v`, `m` a `holy` zná i 3D náhled, takže lze otevřít přesně stejný výřez.

### Jak se peče

1. `npm run bake` otevře na pozadí stránku `bake.html`. Ta sestaví scénu stejným kódem jako 3D náhled, v denním světle, s dlažbou 4×.
2. Obálka se spočítá ze všech vrcholů, tedy i s přesahy střech. Celý obraz se vykresluje po výřezech 1024 × 1024 px; na grafické kartě nikdy není vcelku. Mapa stínů se počítá jednou pro celou scénu, takže stíny vrhají i objekty mimo výřez.
3. Three.js rozptyluje hrany stínů šumem podle polohy pixelu na plátně. Baker polohu počítá v celém obraze, aby šum přes hranice výřezů navazoval. Návaznost pokaždé ověří kontrolním výřezem přes hranice ostatních.
4. Úrovně 18 a 9 px/m vznikají zmenšením nejvyšší úrovně (Lanczos, osm vzorků na osu, ve světelné škále). Filtr čte sousední dlaždice, hranice proto nemají šev.
5. Dlaždice se uloží bezztrátově. Hotová sada nahradí starou až po úspěšném dokončení.

Surový obraz drží Node v operační paměti: 4 B na pixel, u této čtvrti asi 115 MB. Pro město řádově větší by bylo nutné odkládat výřezy na disk.

### Formát sady

- Souřadnice obrazu jsou pixely při 36 px/m: `u = (x − z) · 36 · cos 30°`, `v = (x + z) · 18 − y · 36`. `origin` v manifestu je poloha světového počátku v obraze. Všechny úrovně začínají ve stejném rohu a každá je přesně poloviční.
- Dlaždice nese 512 × 512 px obsahu a po obvodu 2 px ze sousedů, soubor má tedy 516 × 516 px. Přesah brání spárám při plynulém přiblížení.
- Cesta je `{px}/{i}_{j}.webp`. Zcela prázdné dlaždice se neukládají, `present` v manifestu je vyznačuje nulou.
- `manifest.json` obsahuje seed, otisk geometrie, materiál, projekci, rozsah, úrovně, velikosti, prostředí a časy pečení.
- Zvolený formát je WebP bez ztráty: na vzorku 42 dlaždic vyšel o 35 % menší než PNG, dekódování trvalo 6,3 ms proti 3,9 ms na dlaždici. Porovnání zopakuje volba `--porovnat`.

### Jak se zobrazuje

- Jedna úroveň se vybere podle skutečných pixelů displeje tak, aby se zvětšovala nejvýš o 10 %. Kreslí se ve WebGL 2 jako texturované obdélníky se společnými hranami; Canvas 2D dělá při zlomkovém přiblížení mezi dlaždicemi spáry.
- Dokud dlaždice chybí, nahradí ji výřez hrubší úrovně nebo jemnější potomci.
- Pořadí načítání: hrubý podklad, viditelný detail, sousední dlaždice. Běží nejvýš 6 požadavků, nepotřebné se ruší, neúspěšné se opakují s prodlevou.
- Cache má strop podle plochy displeje, ne podle velikosti města. Jedna dlaždice zabírá v grafické paměti 1,02 MB.

## Pohyblivé 3D objekty v upečeném městě (iterace 05B)

![Srovnání 3D, A a B](docs/iterace-05b/01-krizovatka-collina-1934.jpg)

Město je obraz, chodci a vozidla jsou skutečné 3D modely. Aby je domy správně zakrývaly, naplní se nejdřív hloubkový buffer hloubkou města a objekty se pak kreslí běžným hloubkovým testem. Ten zároveň řeší zakrývání mezi objekty navzájem. Hloubku města umí dodat dvě metody, přepínají se v liště:

- **A, hloubka dlaždic:** ke každé obrazové dlaždici patří dlaždice s hloubkou. Shader obrazu ji zapíše v tomtéž průchodu.
- **B, pomocná geometrie:** po obrazu se bez barev vykreslí zjednodušené město.

Sady z iterace 05A hloubku nemají, je nutné je upéct znovu příkazem `npm run bake`.

### Data

Hloubka je `D = (x + y + z) / √3`, vzdálenost v metrech proti směru pohledu. Rozsah scény `lo` až `hi` je v manifestu.

- **A:** `hloubka/{px}/{i}_{j}.bin`, 512 × 512 hodnot po 16 bitech, krok 1,8 mm, 0 znamená prázdno. Hodnota patří středu pixelu, bez vyhlazení. Ukládá se odchylka od předpovědi ze sousedů (MED), zvlášť horní a dolní bajty, komprese deflate. Vše je bezztrátové. Nižší úroveň bere ze čtyř pixelů druhý nejbližší; průměr popředí a pozadí by dal hloubku, která nikde není. Hloubka se nikdy nefiltruje.
- **B:** `geometrie/{i}_{j}.bin` po buňkách obrazu 1024 px: počet vrcholů a indexů, vrcholy jako celá čísla po 2 mm, indexy. Baker postaví scénu znovu s hladkými střechami, jednoduchými korunami a tenčími tyčemi, a ponechá jen trojúhelníky, které jsou z pevné kamery vidět při 36 nebo 72 px/m. Obraz se nemění.
- **Trasy:** `provoz.json`, body po zhruba 25 cm v centimetrech.
- Poloprůhledné sklo (výlohy) hloubku nezapisuje, objekt za ním by byl vidět.

### Modely a provoz

- Chodec a vůz jsou jednoduché testovací modely napsané pro tento projekt v `src/mapa/models.ts`, bez cizích podkladů a licencí. Chůzi i otáčení kol počítá shader z ujeté dráhy.
- Každý druh má jednu geometrii a kreslí se jedním voláním. Objekt má vlastní polohu, směr, fázi, měřítko a tři barvy. Pod ním je jednoduchý kontaktní stín.
- Poloha závisí jen na čase, proto lze tentýž okamžik otevřít ve 2D i ve 3D: parametry `zatez=100-30` a `cas=5`. Metodu určuje `zakryti=A`, `B` nebo `0`.
- Objekty mají stálé denní světlo. Stíny domů na ně nepadají.
- Trasy vedou po chodnících, schodišti, náměstí a vozovce. Objekty se sobě nevyhýbají, ve velké zátěži se vozidla na křižovatce prolínají.

### Testy výkonu

Nabídka „Testy“ ve 2D prohlížeči:

- **Toto nastavení:** studený start, trasa se studenou a zahřátou cache, opakovaný start.
- **Srovnání A a B:** bez objektů, pak A a B se 100 chodci a 30 vozidly.
- **Všechny zátěže:** totéž pro 0, 25 + 10, 100 + 30 a 200 + 60.

Trasa trvá 28 sekund a je stejná jako v iteraci 05A. Výsledek lze stáhnout jako JSON nebo zkopírovat, obojí funguje i na telefonu přes `http` v místní síti. Čas GPU se zobrazí, jen pokud ho prohlížeč zpřístupní. 3D náhled má test stejné trasy v panelu, v sekci „Test trasy“.

Na telefonu zapněte 60Hz obnovování, vypněte úsporný režim a nechte stránku na popředí. Cíl je 95. percentil do 20 ms u trasy se zahřátou cache.

## Výběr a zvýraznění objektů (iterace 05C)

![Vybraný dům a testovací rodiny](docs/iterace-05c/01-rodiny-collina-1934.jpg)

Klepnutím nebo kliknutím se vybere viditelný dům, kostel, chodec nebo vozidlo. Klepnutí na pozadí výběr zruší. Posun, přiblížení dvěma prsty, dlouhý stisk ani zastavení doběhu nevybírají. Panel vlevo dole ukazuje druh, ID a umístění objektu, přiřazuje domu testovací rodinu a umí zvýraznění vypnout, aby šlo snímek porovnat s původním. Nic se neukládá na server.

Sady z iterace 05B identifikační mapu nemají. Fungují dál, jen bez výběru; kvůli němu je upečte znovu příkazem `npm run bake`. Barevné dlaždice, hloubka i pomocná geometrie vyjdou stejně.

### Identifikační mapa

- Baker vykreslí scénu ještě jednou stejnou kamerou. Místo barev zapisuje číslo domu, bez vyhlazení a bez barevných převodů. K domu patří i jeho balkony, květináče a vstupní schody. Strom nebo lampa před domem jsou pozadí.
- ID jsou stálá v rámci sady. `manifest.json` má v poli `objects` ke každému ID druh, název, umístění a viditelnou plochu v pixelech.
- Soubor `id/{px}/{i}_{j}.bin` odpovídá obrazové dlaždici: počet objektů, jejich ID po 16 bitech a 512 × 512 bajtů s pořadím v tomto seznamu (0 je pozadí), komprese deflate. V jedné dlaždici smí být nejvýš 63 objektů, baker to hlídá. Dlaždice bez domu se neukládá, pole `ids.present` říká, kde soubor je.
- Nižší úroveň bere ze čtyř pixelů nejčastější ID. Při shodě má dům přednost před pozadím. Nová čísla vzniknout nemohou.
- Mapa se načítá spolu s obrazem dlaždice a spolu s ním se i uvolní.

### Jak se vybírá

1. Okolí dotyku (poloměr 8 CSS px, u myši 3) se vykreslí mimo obrazovku. Nejdřív se naplní hloubkou města podle zvolené metody A nebo B, pak se nakreslí pořadová čísla chodců a vozidel se stejným hloubkovým testem jako na obrazovce. Vyhraje viditelný objekt nejblíž středu.
2. Když tam žádný není, přečte se ID domu přesně v pixelu, na který se klepnulo. Použije se úroveň dlaždic, která je právě vidět.
3. Dokud potřebná data chybí, nevybere se nic a panel hlásí načítání. Čeká se nejvýš 4 sekundy nebo do změny pohledu.

Čtení z grafické karty je odložené, takže výběr nezdrží snímek.

### Zvýraznění

Rodina se do obrazu domu přimíchá režimem Overlay, výběr žlutou `#edc113` režimem Screen. Dělá se to přímo při kreslení dlaždice, objekty se kreslí až potom, proto zůstanou před domem bez zabarvení. Shader se zvýrazněním dostanou jen dlaždice, kterých se označení týká, ostatní se kreslí jako dřív. Na hraně domu se míchají výsledné barvy, nikdy čísla. Vybraný chodec nebo vozidlo má žlutý nádech a kroužek na zemi, obojí za domem zmizí spolu s ním.

Síla a barvy jsou v `src/mapa/marks.ts`.

Parametry adresy: `vyber=dum-3`, `chodec-12` nebo `vuz-4`, `rodiny=3:1,5:2` (ID domu a číslo rodiny 1 až 4), `zvyrazneni=0`.

### Test

Nabídka „Testy“, položka „Výběr a rodiny, A a B“: stejná trasa jako v iteraci 05B se 100 + 30 a 200 + 60 objekty, s vybraným domem a několika označenými. Po trase se změří 48 výběrů za běhu, 5 výběrů na místě bez načtených dat a počet skutečně viditelných objektů. Zpracování a čekání na data jsou ve výsledku zvlášť. Dosavadní srovnání běží bez označení, aby šlo porovnat s iterací 05B.

## Denní cyklus a sluneční stíny (iterace 05D1a)

![Ráno, poledne, odpoledne, podvečer, soumrak a noc](docs/iterace-05d1a/01-den-collina-1934.jpg)

Prohlížeč se otevře s denním cyklem. Panel vlevo dole má posuvník času, spuštění dne ve třech rychlostech, azimut a výšku slunce, vypnutí stínů a zastavení jejich přepočtu. Původní upečený obraz zůstal v nabídce „původní obraz“ a vychází stejně jako v iteraci 05C. Tlačítko „Skrýt panely“ uvolní výhled na telefonu.

Starší sady cyklus nenabízejí, upečte je znovu příkazem `npm run bake`.

### Co se peče

Poloha slunce se nepředpočítává. Baker k dosavadním datům přidá:

- `zaklad/`: barevný obraz bez slunce, oblohy a stínů. Zůstává barva povrchu, kresba, spáry a patina.
- `normaly/`: natočení povrchu v každém pixelu, 2 × 8 bitů. Bez něj nejde poznat, které stěny jsou ke slunci přivrácené. Dopočet z hloubky by byl na hranách a střešních taškách nespolehlivý.
- `vrhace.bin`: zjednodušené město, asi 140 tisíc trojúhelníků. Geometrie metody B nestačí, protože obsahuje jen plochy viditelné z kamery a chybí jí odvrácené zdi a střechy. Vybírají se trojúhelníky, které na své dráze vidí slunce.

### Jak to běží

1. Z vrhačů se ve směru slunce vykreslí mapa stínů 2048 × 2048.
2. Pro každý pixel dlaždice se z hloubky spočítá místo ve městě a z mapy stínů, jestli na něj svítí slunce. Výsledek se uloží do textury světla té dlaždice. Přepočítají se nejvýš tři dlaždice za snímek, nejdřív viditelné.
3. Běžný snímek jen násobí základ: slunce z textury světla plus obloha podle natočení plochy. Sčítá se v lineárním světle, takže další světla půjde přidat jako další sčítanec.

Textura světla má místo na tři stavy. Dva se prolínají, třetí se mezitím počítá, a starý zůstává do dokončení nového. Prolíná se intenzita, ne hloubka. Stav patří městu, ne výřezu, proto s ním posun ani přiblížení nehnou a stíny vrhají i domy mimo obraz. Dlaždice bez platného světla se neukáže, zastoupí ji hrubší úroveň.

**Jak často:** nový stav vznikne, když se konec stínu osmimetrového domu posune o půl metru plus 3 % své délky. V poledne je to asi po čtvrt hodině, při nízkém slunci po několika minutách. Při zrychleném dni jsou stavy od sebe nejméně 0,45 s skutečného času. Ruční skok se prolne za čtvrt sekundy a skončí přesně ve zvoleném čase.

**Obzor:** přímé světlo mezi 5° a obzorem slábne do nuly. Směr pro stíny neklesne pod 4°, jinak by se stíny protáhly do nekonečna. Dráha je parametrická, pro 43° severní šířky a začátek května: východ 5.02, západ 18.57.

Metody A a B dál určují jen to, co zakrývá chodce a vozidla. Denní cyklus potřebuje hloubku dlaždic i vrhače v obou. Chodci a vozidla mají společné tónování; stín domu na ně dopadá od iterace 05D2.

Parametry adresy: `svetlo=puvodni`, `hodina=15.5`, `bezi=1`, `den=60|240|1440` (sekund na den), `stiny=0`, `prepocet=0`, `mapa=1024|2048|4096`. 3D reference bere `hodina` také: `index.html?hodina=15.5`.

Tónování je v tabulce `KEYS` v `src/mapa/sun.ts`, hustota stavů ve funkci `allowed` tamtéž a konstantě `LEAST` v `states.ts`.

### Test

Nabídka „Testy“, položka „Denní cyklus a stíny“: devět běhů na stejné trase s vybraným domem a rodinami. Srovnává původní obraz, stojící čas, den za minutu a den bez stínů, v metodách A a B. Výsledek odděluje snímky s mapou stínů, s přepočtem dlaždic a bez přepočtu, k tomu uvádí překlad programů, první stav a paměť. Dosavadní testy běží nad původním obrazem, aby šly porovnat se staršími iteracemi.

## Umělé osvětlení (iterace 05D1b)

![Postupné rozsvěcování od soumraku do svítání](docs/iterace-05d1b/01-vecer-collina-1934.jpg)

S denním cyklem se večer postupně rozsvítí pět skupin světel a ráno zhasnou. Panel „Umělá světla“ má hlavní vypínač, řízení podle času a posuvník pro každou skupinu a pro neon. Jakmile pohnete posuvníkem, přejdou světla na ruční řízení. Stíny, tónování, výběr, rodiny i metody A a B zůstaly z předchozích iterací a bez světel vychází obraz pixel po pixelu stejně.

| Skupina | Co v ní svítí | Náběh | Útlum |
|---|---|---|---|
| Výlohy a první okna | obchody a asi třetina oken | 17.54–18.42 | 22.24–23.12 |
| Další okna | většina zbylých oken | 18.36–19.36 | 23.12–0.12 |
| Pouliční lampy | lampy, lucerny u dveří, hodiny | 19.00–19.30 | 4.42–5.18 |
| Večerní podniky | podnik s neonem, trattorie | 19.30–20.18 | 1.00–1.48 |
| Pozdní světla | zbylá okna a kostel | 20.36–21.36 | 3.00–4.12 |

Časy a barvy skupin jsou v tabulce `GROUPS` v `src/mapa/lamps.ts`, jas a dosah zdrojů v `src/lampBake.ts`.

### Co se peče

- **Zdroje** jsou svítící materiály generátoru: skla oken, výlohy, žárovky lamp. Generátor je jen zapíše, scéna se nemění. Rozdělení do skupin závisí jen na poloze a druhu zdroje, je tedy pro daný seed stálé.
- **Osvit:** kolem každého zdroje se vykreslí, co ho zakrývá (domy, terén, sloupek lampy, markýza), a z toho světlo na všech viditelných plochách. Ukládá se jen síla světla na skupinu, 8 bitů. Barvu má skupina jednu. Kresbu povrchu doplní až barevný základ, proto stačí poloviční rozlišení.
- **Svítící plochy** mají vlastní masku v plném rozlišení, aby rámy oken zůstaly ostré.
- **Neon** je nápis jednoho podniku ve čtvrti, převzatý z jeho cedule. Má vlastní intenzitu a občas problikne. Okolí se při tom nepřepočítává.
- Dlaždice má jeden soubor `svetla/{px}/{i}_{j}.bin` a v něm jen skupiny, které do ní svítí. Dlaždice bez světla soubor nemá.
- `zdroje.json` popisuje všechny zdroje a skupiny: polohu, směr, sílu, dosah a časy. Je připravený pro pozdější osvětlení chodců a vozidel, prohlížeč ho zatím nečte.

### Jak to běží

Světlo skupin se v lineárním prostoru přičte k obloze a slunci, vynásobí barvou povrchu a teprve pak se tónuje. Rozsvícení mění jen pět čísel. Záři lamp a neon kreslí klient zvlášť, po chodcích a vozidlech a s hloubkovým testem, takže je správně zakryjí. Chodce a vozidla osvětluje od iterace 05D2 samostatná mapa.

Data se načítají 8 sekund nebo půl hodiny herního času před prvním rozsvícením, nejvýš jedna dlaždice za snímek. Když se opozdí, světla počkají a pak se rozjasní najednou. Po rozednění se grafická paměť uvolní a další večer se data vezmou z cache prohlížeče. Programy pro noc se překládají na pozadí.

Parametry adresy: `svetla=0`, `skupiny=1,0.5,0,0,0,0` (pět skupin a neon). 3D reference při večerní hodině také rozsvítí své lampy a okna: `index.html?hodina=22`. Její lampy ale nemají zákryty, světlo proto prosvítá za domy.

### Test

Nabídka „Testy“, položka „Umělé osvětlení“: deset běhů na stejné trase s vybraným domem a rodinami. Srovnává plnou noc a večer za minutu se světly a bez nich. Výsledek zvlášť uvádí snímky s nahráním dlaždice, snímky při rozsvěcování, přenos a paměť. Ostatní testy běží bez umělých světel, aby šly porovnat se staršími iteracemi.

## Světlo na chodcích a vozidlech (iterace 05D2)

![Noc bez D2 a s ním](docs/iterace-05d2/noc-collina.jpg)

Objekt dostane jednu hodnotu slunce a jednu umělého světla podle místa, kde je. Slunce se čte ze stejných map stínů jako u města, lampy z pěti malých map v souřadnicích světa (asi 27 kB na čtvrť). Hodnoty se počítají každý snímek na grafické kartě a hranice stínů se vyhlazují v prostoru, ne v čase.

Ovládá se panelem „Světlo na objektech (D2)“ nebo v adrese: `d2=0`, `vyhlazeni=0.5` (metry). Panel umí i náhled map a hodnoty vybraného objektu. Nabídka „Testy“, položka „Světlo na objektech, D2“, projede stejnou trasu s D2 a bez něj ve dne, v noci a během cyklu.

Hotovou sadu z 05D1b doplní bez nového pečení `npm run bake -- --seed roma --doplnit <složka se sadami>`. Formát map, výsledky, identita verzí v protokolech a postup energetického srovnání jsou v [popisu](docs/iterace-05d2/popis.md).

## Měření energie na telefonu (iterace 05E0)

Nástroj na počítači čte přes ADB proud a napětí baterie a zároveň řídí zkušební režimy ve 2D prohlížeči. Vychází z něj příkon celého telefonu, energie na snímek a rozdíly mezi režimy i s nejistotou. Renderer ani stíny se nemění.

```
npm run energie -- diagnostika                            # co telefon umí změřit, 40 s
npm run build
npm run energie -- mereni --rezim E3,E4 --opakovani 3     # pilot
```

Připojení telefonu přes Wi-Fi, podmínky měření, popis režimů E0 až E6 a meze výsledků jsou v [návodu](docs/iterace-05e0/navod.md).

Kód: režimy v `src/mapa/energy.ts`, výpočty v `src/energyMath.ts`, spojení s telefonem v `tools/adb.mjs`, průběh v `tools/energie.mjs`.

## Známá omezení

- Schéma obou čtvrtí je pevné. Seed mění rozměry, tvar os a parcely, ne počet a propojení ulic.
- Kameny v atlasu mají zapečené světlo shora. Natáčejí se s ulicí, takže světlé hrany nesouhlasí všude se sluncem.
- Pečená vozovka křivé čtvrti zabírá asi 117 MB grafické paměti bez ohledu na velikost kamenů.
- Kameny jsou ploché, normálové mapy chybí.
- V pevném pohledu zástavba na jižní straně zakrývá část ulic za sebou.
- Lampy v noci nevrhají stíny, jejich světlo proto může prosvítat za rohy. Čtvrť jich má přes 30, noční režim je tedy na slabší grafické kartě pomalejší než den.
- Interiéry mají jen výlohy obchodů. Ostatní okna jsou neprůhledná.
- Auta a stromy jsou zjednodušené.
- Ovládání není laděné pro mobil.
- Předpečený obraz má nejvýš 36 px/m. Na displeji telefonu (DPR 2,75) je ostrý asi do 13 CSS px/m, blíž se zvětšuje a měkne.
- Nápisy se při pečení kreslí písmem počítače, který peče. Sady z různých počítačů se v nich mohou lišit.
- Zaparkovaná auta jsou součástí statické scény, proto jsou i v předpečeném obraze.
- Průjezd domem je v modelu zezadu zazděný: otvor se do zkosené zadní zdi nevejde. Chodci v něm proto jen zajdou pod dům a vrátí se.
- U seedu `roma` stojí kostel přes schodiště Gradonata. Trasa chodců je tam rozdělená na dva úseky.
- Umělé světlo skupiny má jednu barvu a v detailu 36 px/m je o něco měkčí než kresba, protože má poloviční rozlišení.
- Chodec i vozidlo mají jednu hodnotu světla na celý model, bez barvy lamp. Vlastní stíny nevrhají.
- Denní cyklus: tenké sloupky lamp a mříže vrhají při mapě stínů 2048 slabší stín než ve 3D, přesnější je `mapa=4096`. Odlesky na skle a kovu v něm chybí.
- Při dni za minutu a nízkém slunci se dlouhé stíny posouvají o metry, prolnutí je tam vidět jako rozostření.
- Ze statické scény lze vybrat jen domy a kostel, ne zaparkovaná auta, stánky nebo kašnu.
- Číslo chodce nebo vozidla platí jen pro jednu zátěž, její změna výběr objektu zruší.
- Chodci nevnímají vstupní schody a sudy na chodníku, místy jimi projdou nohama.

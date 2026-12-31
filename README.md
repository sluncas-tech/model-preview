# model-preview

Pokus: procedurálně sestavené italské město 30. let ve svahu, prohlížené v prohlížeči. Three.js, TypeScript, Vite.

![Čtvrť, seed collina-1934](docs/iterace-02/01-celek-den.jpg)

Jsou tu dvě scény, přepínají se v panelu nebo parametrem `scena` v adrese:

- **Čtvrť** (`?scena=ctvrt`, výchozí, iterace 02): 23 až 24 domů a kostel, tři ulice, stupňovitá ulička, křižovatky, náměstí a vnitroblok.
- **Ulice** (`?scena=ulice`, iterace 01): původní řada pěti domů beze změny geometrie.

## Spuštění

Vyžaduje Node.js 22.12 nebo novější a prohlížeč s WebGL 2.

```
npm install
npm run dev      # vypíše adresu, obvykle http://localhost:5173
npm run build    # kontrola typů a sestavení do dist/
npm run preview  # náhled sestavené verze
```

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
| Materiály A původní / B bitmapy / C hybrid | Původní, Bitmapy, Hybrid | 1, 2, 3 |

Scéna, seed, materiály i noční režim jsou v adrese, například `?scena=ctvrt&seed=via-7&material=B&noc=1`. Výchozí je hybrid. Stejný seed dá stejnou scénu. Rozbalovací seznam domů ukazuje jejich parametry, počet trojúhelníků, čas výpočtu geometrie a otisk, podle kterého lze shodu ověřit.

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
| `src/diagnostics.ts` | měření přepnutí na noc |
| `tools/prepare_textures.py` | příprava runtime kopií textur z originálů |
| `src/facade.ts` | okna, dveře, okenice, balkony, markýzy, štíty |
| `src/roof.ts` | sedlová střecha z jednotlivých tašek, pobytová terasa |
| `src/house.ts` | parametry domu, osazení na terén a sestavení domu |
| `src/street.ts` | iterace 01: vozovka, chodníky, opěrné zdi; sdílené vybavení |
| `src/ground.ts` | iterace 02: povrch z jedné mřížky a podélné profily ulic |
| `src/district.ts` | iterace 02: plán čtvrti, parcely, osazení, vybavení |
| `src/church.ts` | kostel se zvonicí |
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

## Materiály (iterace 03)

![Srovnání A, B, C](docs/iterace-03/srovnani-krizovatka-36pxm-den-collina-1934.jpg)

Režimy se týkají vozovky, dlažby a omítky, ostatní povrchy jsou vždy procedurální. Přepínač mění jedinou uniformní proměnnou, takže geometrie, kamera, světla ani shadery se nemění.

- **A původní:** vykreslení shodné s iterací 02.
- **B bitmapy:** vozovka a dlažba 2 × 2 m, omítka 4 × 4 m. Omítka se dělí svou průměrnou barvou a násobí barvou domu, takže domy zůstávají barevně rozlišené.
- **C hybrid:** bitmapa nese kameny, spáry a praskliny. Procedurálně se přidává jen to, co je větší než dlaždice nebo závisí na místě: tónové odchylky, špína, vlhká místa s nižší drsností, vzlínání u soklu a stékání pod římsou. Procedurální spáry a stíny kamenů z režimu A se nepřidávají, aby se stínování nepočítalo dvakrát.

**Mapování.** Vozovka a dlažba se promítají shora ve světových metrech s jedinou orientací, proto kresba prochází křižovatkou i přes hranice dílů. Na svahu se tím kameny protáhnou nejvýš asi o 2 % (sklon 21 %). Svislé plochy berou výšku ze světové osy Y. Každý dům má vlastní posun omítky, bez rotace. V hybridu se střídají dva odběry téže omítky, aby opakování po 4 m nebylo vidět. Povrch dlažby sdílejí i náměstí, schodiště a dvůr; terakotové střešní terasy zůstávají procedurální.

**Filtrování.** Kopie mají 1024 px, trilineární mipmapy a anizotropii až 16×.

**Příprava kopií** (`python tools/prepare_textures.py <originály>`, potřebuje numpy, scipy, Pillow): vyrovnání velkých skvrn, srovnání tónu protilehlých okrajů, u omítky překrytí mechového pruhu u spodní hrany. Proporce kamenů se nemění a originály se jen čtou.

### Měření přepnutí na noc

Panel „Měření přepnutí na noc“ stránku znovu načte a změří první a opakované přepnutí. Sloupec *celkem* končí dokončením snímku, *js* je zablokovaná stránka, *překlad* čekání na překlad shaderů uvnitř js, *gpu* čas z časovače GPU. Je-li první přepnutí výrazně delší než druhé, rozdíl připadá na jednorázovou přípravu nočních shaderů. Ustálený noční snímek ukazuje trvalou zátěž. Parametr `&lamp=9` v adrese měření omezí počet lamp.

## Známá omezení

- Plán čtvrti je pravoúhlý a její schéma pevné. Seed mění rozměry, ne uspořádání ulic. Zatáčky, šikmé ulice a zaoblené rohy obrubníků chybí.
- V pevném pohledu zástavba na jižní straně zakrývá část ulic za sebou.
- Lampy v noci nevrhají stíny, jejich světlo proto může prosvítat za rohy. Čtvrť jich má přes 30, noční režim je tedy na slabší grafické kartě pomalejší než den.
- Interiéry mají jen výlohy obchodů. Ostatní okna jsou neprůhledná.
- Auta a stromy jsou zjednodušené.
- Ovládání není laděné pro mobil.

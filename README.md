# model-preview

Pokus: procedurálně sestavená ulice italského města 30. let ve svahu, prohlížená v prohlížeči. Three.js, TypeScript, Vite.

![Celá ulice, seed collina-1934](docs/iterace-01/02-cela-ulice-den.jpg)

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
| Stejný úhel, celý model v okně | Celá ulice | C |
| Den / noc | Noc | N |
| Náhodný seed | Náhodný | G |

Seed a noční režim jsou v adrese, například `?seed=via-7&noc=1`. Stejný seed dá stejnou scénu. Panel „Domy od západu k východu“ ukazuje parametry domů a otisk geometrie, podle kterého lze shodu ověřit.

## Souřadnice a projekce

- Jednotka je metr. +X je východ, +Y nahoru, +Z jih. Průčelí domů leží na Z = 0 a míří na jih.
- Pevný pohled je pravá izometrie: ortografická kamera ve směru (1, 1, 1) od středu ulice, azimut 45°, elevace asin(1/√3) ≈ 35,264°.
- Kamera stojí na **jihovýchodě a hledí k severozápadu**. Jen tak jsou vidět jižní a východní fasády; z kamery na severozápadě by byly vidět severní a západní.
- Na obrazovce míří východ (+X) vpravo dolů pod −30°, jih (+Z) vlevo dolů pod −150° (tedy osa se sklonem +30°) a výška svisle vzhůru.
- Měřítko 36 px/m se měří **podél průmětu vodorovné osy**: 1 m po ose X nebo Z zabere na obrazovce úsečku 36 CSS px (31,18 px vodorovně, 18 px svisle). V pravé izometrii platí totéž pro výšku.
- Zkrácení os je √(2/3), zoom kamery je proto 36 / √(2/3) ≈ 44,09 px na metr v rovině kolmé k pohledu.

Pokud by 36 px/m mělo znamenat něco jiného (třeba jen vodorovnou složku), mění se jediná konstanta `FIXED_ZOOM` v `src/view.ts`.

## Jak to funguje

| Soubor | Obsah |
| --- | --- |
| `src/rng.ts` | generátor náhody ze seedu s nezávislými podproudy |
| `src/terrain.ts` | jediný zdroj výšek: ulice, chodníky, svah, zahrada |
| `src/builder.ts` | skladač geometrie; slévá díly podle materiálu |
| `src/materials.ts` | procedurální povrchy počítané ze světové pozice |
| `src/facade.ts` | okna, dveře, okenice, balkony, markýzy, štíty |
| `src/roof.ts` | sedlová střecha z jednotlivých tašek, pobytová terasa |
| `src/house.ts` | parametry domu, osazení na terén a sestavení domu |
| `src/street.ts` | vozovka, chodníky, opěrné zdi, schodiště, vybavení |
| `src/view.ts` | kamera a projekce |

- **Dům** je seznam parametrů (`HouseSpec`): funkce, šířka, hloubka, podlaží, osy oken, střecha, barvy, balkony. Všech pět domů staví stejný kód.
- **Osazení:** podlaha leží 17 cm nad nejvyšším bodem chodníku před domem. Rozdíl k terénu vyrovnává sokl s patou pod povrchem a vstupní schody, jejichž počet se dopočítá.
- **Návaznost:** povrchy jsou pásy se společnými hranami a stejným vzorkováním. Textury se počítají ze světové pozice, takže se na styku dílů nelámou.

## Známá omezení

- Generuje se jedna ulice s pěti domy v přímé řadě. Křižovatky, zatáčky a náměstí generátor neumí.
- Lampy v noci nevrhají stíny, jejich světlo proto může mírně prosvítat za rohy.
- Interiéry mají jen výlohy obchodů. Ostatní okna jsou neprůhledná.
- Auto a stromy jsou zjednodušené.
- Ovládání není laděné pro mobil.

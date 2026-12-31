import type * as THREE from 'three';
import { Builder, type P2 } from './builder';
import { foliage, GREENS, pot, sign } from './facade';
import type { Lights, Placed } from './house';
import type { Rng } from './rng';
import { ALLEY, Z, type Terrain } from './terrain';

const GRASS = 0x767f4c;
const STONE = 0xb0a48c;
const SLAB = 0xbdb39f;
const step = (a: number, b: number, d: number): number[] => {
  const n = Math.max(1, Math.round(Math.abs(b - a) / d));
  return Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
};

/** Povrchy jsou pásy se společnými hranami, takže mezi nimi nemůže být mezera. */
export function buildGround(b: Builder, t: Terrain, row: readonly Placed[], stairX: number): void {
  const all = t.xs(t.xMin, t.xMax);
  b.sweep('slab', all, (x) => [[Z.front - 0.4, t.walk(x)], [Z.curbN - 0.2, t.walk(x)]], SLAB);
  b.sweep('trim', all, (x) => [[Z.curbN - 0.2, t.walk(x)], [Z.curbN - 0.2, t.walk(x) + 0.012], [Z.curbN, t.walk(x) + 0.012], [Z.curbN, t.street(x)]], 0xcfc6b3);
  const roadZ = step(Z.curbN, Z.curbS, 0.7);
  b.sweep('cobble', all, (x) => roadZ.map((z): P2 => [z, t.road(x, z)]), 0x8d867a);
  b.sweep('trim', all, (x) => [[Z.curbS, t.street(x)], [Z.curbS, t.walk(x) + 0.012], [Z.curbS + 0.2, t.walk(x) + 0.012], [Z.curbS + 0.2, t.walk(x)]], 0xcfc6b3);
  b.sweep('slab', all, (x) => [[Z.curbS + 0.2, t.walk(x)], [Z.parapetN, t.walk(x)]], SLAB);

  // Jižní opěrná zeď se zábradelní částí; přerušená schodištěm do zahrady
  const gap: P2 = [stairX - 1.05, stairX + 1.05];
  for (const [a, c] of [[t.xMin, gap[0]], [gap[1], t.xMax]] as const) {
    const xs = t.xs(a, c);
    const top = (x: number) => t.walk(x) + 0.82;
    const foot = (x: number) => t.garden(x, Z.parapetS) - 0.5;
    b.sweep('stone', xs, (x) => [[Z.parapetN, t.walk(x) - 0.1], [Z.parapetN, top(x)], [Z.parapetS, top(x)], [Z.parapetS, foot(x)]], STONE);
    b.sweep('trim', xs, (x) => [[Z.parapetN - 0.06, top(x)], [Z.parapetN - 0.06, top(x) + 0.1], [Z.parapetS + 0.06, top(x) + 0.1], [Z.parapetS + 0.06, top(x)]], 0xcdc2ab);
    for (const x of [Math.max(a, t.xMin + 0.31), Math.min(c, t.xMax - 0.31)]) {
      b.box('stone', [x - 0.24, x + 0.24], [t.garden(x, Z.parapetS) - 0.6, t.walk(x) + 1.06], [Z.parapetN - 0.1, Z.parapetS + 0.12], 0xb9ad96);
      b.box('trim', [x - 0.3, x + 0.3], [t.walk(x) + 1.06, t.walk(x) + 1.16], [Z.parapetN - 0.16, Z.parapetS + 0.18], 0xcdc2ab);
    }
  }
  b.box('stone', [gap[0], gap[1]], [t.garden(stairX, Z.parapetS) - 0.6, t.range((x) => t.walk(x), gap[0], gap[1]).min - 0.02], [Z.parapetN, Z.parapetS], STONE);
  b.sweep('slab', t.xs(gap[0], gap[1]), (x) => [[Z.parapetN, t.walk(x)], [Z.parapetS, t.walk(x)], [Z.parapetS, t.walk(x) - 0.4]], SLAB);
  gardenStairs(b, t, stairX);

  const gz = step(Z.parapetS - 0.1, Z.south, 0.6);
  b.sweep('grass', all, (x) => gz.map((z): P2 => [z, t.garden(x, z)]), GRASS);

  // Svah za domy: pro každý dům od jeho zadní stěny, po stranách od zahradní zdi
  const hillFrom = (z: number): number[] => [Z.north, ...step(Z.north + 0.5, Z.hillKink, 0.75), ...step(Z.hillKink, z, 0.6).slice(1)];
  const patch = (x0: number, x1: number, z: number) => {
    const zs = hillFrom(z);
    b.sweep('grass', t.xs(x0, x1), (x) => zs.map((q): P2 => [q, t.hill(x, q)]), GRASS);
  };
  const x0 = t.rowX0;
  const x1 = t.rowX1;
  patch(t.xMin, x0, Z.gardenWall + 0.1);
  for (const h of row) patch(h.spec.x0, h.spec.x0 + h.spec.width, -h.spec.depth + 0.15);
  // Ulička stoupá schody; její terén drží boční zeď
  b.sweep('grass', t.xs(x1, x1 + ALLEY), (x) => step(Z.north, -13.4, 0.75).map((q): P2 => [q, t.hill(x, q)]), GRASS);
  patch(x1 + ALLEY, t.xMax, Z.gardenWall + 0.1);
  alley(b, t, x1, row[row.length - 1]!.spec.depth);

  // Zahradní opěrné zídky v uliční čáře
  for (const [a, c] of [[t.xMin, x0], [x1 + ALLEY, t.xMax]] as const) {
    const xs = t.xs(a, c);
    const top = (x: number) => t.walk(x) + 1.15;
    b.sweep('stone', xs, (x) => [[Z.gardenWall, t.hill(x, Z.gardenWall) - 0.3], [Z.gardenWall, top(x)], [0, top(x)], [0, t.walk(x) - 0.2]], STONE);
    b.sweep('trim', xs, (x) => [[Z.gardenWall - 0.05, top(x)], [Z.gardenWall - 0.05, top(x) + 0.09], [0.05, top(x) + 0.09], [0.05, top(x)]], 0xcdc2ab);
  }

  skirts(b, t, all);
}

/** Boky výřezu: řez zeminou přesně podle povrchu, aby model nebyl dutý. */
function skirts(b: Builder, t: Terrain, all: readonly number[]): void {
  b.sweep('earth', all, (x) => [[Z.south, t.garden(x, Z.south)], [Z.south, t.base]], 0x9a7a58);
  b.sweep('earth', all, (x) => [[Z.north, t.base], [Z.north, t.hill(x, Z.north)]], 0x9a7a58);
  const profile = (x: number): P2[] => [
    [Z.north, t.base], [Z.north, t.hill(x, Z.north)],
    ...step(Z.north + 0.5, Z.hillKink, 0.75).map((z): P2 => [z, t.hill(x, z)]),
    ...step(Z.hillKink, Z.gardenWall, 0.6).slice(1).map((z): P2 => [z, t.hill(x, z)]),
    [Z.gardenWall, t.walk(x) + 1.15], [0, t.walk(x) + 1.15], [0, t.walk(x)],
    [Z.curbN, t.walk(x)], ...step(Z.curbN, Z.curbS, 0.7).map((z): P2 => [z, t.road(x, z)]),
    [Z.curbS, t.walk(x)], [Z.parapetN, t.walk(x)], [Z.parapetN, t.walk(x) + 0.82], [Z.parapetS, t.walk(x) + 0.82],
    ...step(Z.parapetS, Z.south, 0.6).map((z): P2 => [z, t.garden(x, z)]), [Z.south, t.base],
  ];
  b.prismZY('earth', profile(t.xMax), t.xMax - 0.02, t.xMax + 0.001, 0x9a7a58);
  b.prismZY('earth', profile(t.xMin), t.xMin - 0.001, t.xMin + 0.02, 0x9a7a58);
}

function gardenStairs(b: Builder, t: Terrain, x: number): void {
  const w: P2 = [x - 1.0, x + 1.0];
  const top = t.range((q) => t.walk(q), w[0], w[1]).min;
  const tread = 0.3;
  const rise = 0.17;
  let z = Z.parapetS;
  let y = top;
  const zs: P2[] = [];
  while (y - rise > t.garden(x, z + tread) - 0.02 && zs.length < 40) {
    y -= rise;
    const lo = Math.min(t.garden(w[0], z), t.garden(w[1], z + tread), t.garden(x, z)) - 0.5;
    b.box('slab', w, [lo, y], [z, z + tread], zs.length % 2 ? 0xc0b59f : 0xc9bea8);
    zs.push([z, y]);
    z += tread;
  }
  const foot = t.garden(x, z) - 0.7;
  for (const s of [-1, 1]) {
    const cx = x + s * 1.12;
    b.prismZY('stone', [[Z.parapetS, foot], [z + 0.1, foot], [z + 0.1, y + 0.4], [Z.parapetS + 0.3, top + 0.45], [Z.parapetS, top + 0.45]], cx - 0.13, cx + 0.13, STONE);
    b.prismZY('trim', [[z + 0.16, y + 0.4], [z + 0.16, y + 0.48], [Z.parapetS + 0.3, top + 0.53], [Z.parapetS, top + 0.53], [Z.parapetS, top + 0.45], [Z.parapetS + 0.3, top + 0.45]], cx - 0.17, cx + 0.17, 0xcdc2ab);
  }
}

/** Schodišťová ulička podél volného štítu posledního domu. */
function alley(b: Builder, t: Terrain, x1: number, houseDepth: number): void {
  const x: P2 = [x1, x1 + ALLEY];
  const start = t.range((q) => t.walk(q), x[0], x[1]);
  const end = t.range((q) => t.hill(q, -13.4), x[0], x[1]).max + 0.05;
  const n = Math.round((end - start.max) / 0.155);
  const rise = (end - start.max) / n;
  const run = 11.9 / n;
  for (let i = 0; i < n; i++) {
    const z1 = -0.1 - i * run;
    b.box('slab', x, [start.min - 0.6, start.max + (i + 1) * rise], [z1 - run, z1], i % 2 ? 0xbcb19b : 0xc6bba5);
  }
  b.box('slab', x, [start.min - 0.6, end], [-13.6, -12.0], 0xc6bba5);
  const wx = x[1];
  const topAt = (z: number) => Math.max(t.hill(wx, z), t.hill(wx + 0.35, z), start.max - z * (rise / run)) + 0.42;
  const zs = step(-13.6, 0, 0.68);
  b.prismZY('stone', [[0, start.min - 0.6], [-13.6, start.min - 0.6], ...zs.map((z): P2 => [z, topAt(z)])], wx, wx + 0.35, STONE);
  const cap = zs.map((z): P2 => [z, topAt(z)]);
  b.prismZY('trim', [...cap, ...[...cap].reverse().map((p): P2 => [p[0], p[1] + 0.08])], wx - 0.05, wx + 0.4, 0xcdc2ab);

  // Za domem drží svah nad schody protější zídka
  const near = -houseDepth + 0.1;
  const topW = (z: number) => Math.max(t.hill(x1, z), t.hill(x1 - 0.3, z), start.max - z * (rise / run)) + 0.3;
  const zw = step(-13.6, near, 0.6);
  const capW = zw.map((z): P2 => [z, topW(z)]);
  b.prismZY('stone', [[near, start.min - 0.6], [-13.6, start.min - 0.6], ...capW], x1 - 0.3, x1 + 0.02, STONE);
  b.prismZY('trim', [...capW, ...[...capW].reverse().map((p): P2 => [p[0], p[1] + 0.08])], x1 - 0.35, x1 + 0.07, 0xcdc2ab);
}

// ── Vybavení ulice ───────────────────────────────────────────────

export function buildProps(b: Builder, t: Terrain, row: readonly Placed[], stairX: number, rng: Rng, lights: Lights): void {
  const L = t.rowX1 - t.rowX0;
  // Stožárové lampy
  for (let i = 0; i < 3; i++) {
    let x = t.rowX0 + L * (0.14 + 0.36 * i);
    if (Math.abs(x - stairX) < 1.7) x += 2.2;
    lamp(b, x, t.walk(x), Z.curbS + 0.42, lights);
  }
  const free = (x: number) => Math.abs(x - stairX) > 2.4;
  let cx = t.rowX0 + L * rng.range(0.25, 0.4);
  if (!free(cx)) cx += 4;
  car(b, t, cx, Z.curbS - 1.05, rng.pick([0x3b2f2b, 0x4a2a2a, 0x2f3f3a, 0x33394a]));
  bench(b, t.rowX0 - 4.2, t);
  for (let i = 0; i < 5; i++) {
    const x = rng.range(t.rowX0, t.rowX1);
    if (free(x)) pot(b, x, t.walk(x) + 0.92, (Z.parapetN + Z.parapetS) / 2, rng.range(0.6, 0.8), rng, true);
  }
  // Sudy u restaurace
  const inn = row.find((h) => h.spec.kind === 'trattoria');
  if (inn) {
    const s = inn.spec;
    const upWest = t.walk(s.x0) > t.walk(s.x0 + s.width);
    const bx = upWest ? s.x0 + 0.5 : s.x0 + s.width - 0.5;
    // Mimo schody i předzahrádku, u hrany chodníku
    barrel(b, bx, t.walk(bx) - 0.04, 2.35);
    barrel(b, bx + (upWest ? 0.7 : -0.7), t.walk(bx + (upWest ? 0.7 : -0.7)) - 0.04, 2.45);
  }
  const gardenTree = (x: number, z: number, h: number) => olive(b, x, t.garden(x, z) - 0.1, z, h, rng);
  const spots: P2[] = [];
  for (let i = 0; i < 60 && spots.length < 9; i++) {
    const x = rng.range(t.xMin + 2.5, t.xMax - 2.5);
    const z = rng.range(14.2, Z.south - 2);
    if (Math.abs(x - stairX) > 3.2 && spots.every((q) => Math.hypot(q[0] - x, q[1] - z) > 4.4)) spots.push([x, z]);
  }
  for (const [x, z] of spots) gardenTree(x, z, rng.range(2.1, 2.7));
  vines(b, t, stairX, rng);
  // Cypřiše jen tam, kde v pevném pohledu nezakryjí průčelí
  for (const [x, z, h] of [
    [t.xMin + 2.2, -3.4, 8.2], [t.xMin + 4.6, -5.2, 9.6], [t.xMin + 6.7, -3.0, 7.2], [t.rowX0 + 7, -16.5, 9.5], [t.rowX0 + 11, -18, 8.5],
    [t.xMax - 2.4, -12.5, 8.6], [t.xMax - 5.0, -15.5, 9.4],
  ] as const) cypress(b, x, t.hill(x, z) - 0.15, z, h * rng.range(0.9, 1.08), rng);
  for (let i = 0; i < 5; i++) {
    const x = rng.range(t.rowX0 + 13, t.rowX1);
    const z = rng.range(-20.5, -15);
    olive(b, x, t.hill(x, z) - 0.1, z, rng.range(2.6, 3.4), rng);
  }
  for (let i = 0; i < 16; i++) {
    const left = rng.chance(0.4);
    const x = left ? rng.range(t.xMin + 0.8, t.rowX0 - 0.8) : rng.range(t.rowX1 + ALLEY + 1, t.xMax - 0.8);
    const z = rng.range(-11, -1.2);
    const s = rng.range(0.35, 0.7);
    foliage(b, [x, t.hill(x, z) + s * 0.4, z], [s, s * 0.7, s], 130, 0.1, GREENS, rng);
  }
  // Plakáty na zahradní zdi
  const px = t.rowX1 + ALLEY + 1.6;
  sign(b, ['GRAN', 'CIRCO'], px, t.walk(px) + 0.62, 0.62, 0.86, 0.012, { bg: '#d8c08a', fg: '#8e2f25', border: '#8e2f25' });
  sign(b, ['OPERA', '1934'], px + 0.8, t.walk(px + 0.8) + 0.62, 0.62, 0.86, 0.012, { bg: '#cfc7b0', fg: '#2f4652', border: '#2f4652' });
}

export function lamp(b: Builder, x: number, y: number, z: number, lights: Lights): void {
  const iron = 0x2b302b;
  b.rod('iron', [x, y - 0.1, z], [x, y + 0.5, z], 0.13, 0.1, iron, 10);
  b.rod('iron', [x, y + 0.5, z], [x, y + 0.6, z], 0.12, 0.07, iron, 10);
  b.rod('iron', [x, y + 0.6, z], [x, y + 3.5, z], 0.055, 0.04, iron, 8);
  b.rod('iron', [x - 0.3, y + 3.1, z], [x + 0.3, y + 3.1, z], 0.018, 0.018, iron, 6);
  b.rod('iron', [x, y + 3.5, z], [x, y + 3.6, z], 0.05, 0.13, iron, 6);
  b.rod('bulb', [x, y + 3.6, z], [x, y + 4.0, z], 0.12, 0.19, 0xefe2c0, 6);
  b.rod('iron', [x, y + 4.0, z], [x, y + 4.2, z], 0.24, 0.05, iron, 6);
  b.rod('iron', [x, y + 4.2, z], [x, y + 4.32, z], 0.02, 0.01, iron, 5);
  lights.warm.push(b.world(x, y + 3.75, z - 0.35));
}

export function bench(b: Builder, x: number, t: { walk: (x: number) => number }, z = 0.45): void {
  const y = Math.max(t.walk(x - 0.8), t.walk(x + 0.8)) + 0.4;
  for (const s of [-0.65, 0.65]) b.box('stone', [x + s - 0.09, x + s + 0.09], [t.walk(x + s) - 0.15, y], [z - 0.2, z + 0.2], 0xb7ab94);
  b.box('trim', [x - 0.85, x + 0.85], [y, y + 0.09], [z - 0.24, z + 0.24], 0xcfc5b0);
}

export function barrel(b: Builder, x: number, y: number, z: number): void {
  const w = 0x7d5434;
  b.rod('wood', [x, y, z], [x, y + 0.42, z], 0.24, 0.31, w, 14);
  b.rod('wood', [x, y + 0.42, z], [x, y + 0.84, z], 0.31, 0.24, w, 14);
  for (const [h, r] of [[0.1, 0.268], [0.3, 0.303], [0.54, 0.303], [0.74, 0.268]] as const) b.rod('iron', [x, y + h - 0.02, z], [x, y + h + 0.02, z], r, r, 0x34302b, 14);
}

export function olive(b: Builder, x: number, y: number, z: number, h: number, rng: Rng): void {
  const lean = rng.range(-0.25, 0.25);
  const bark = 0x6f6250;
  b.rod('timber', [x, y - 0.2, z], [x + lean, y + h * 0.42, z], 0.2, 0.13, bark, 7);
  const tints = [0x71805a, 0x7f8d68, 0x62704c, 0x8c9878];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + rng.range(-0.4, 0.4);
    const c: [number, number, number] = [x + lean + Math.cos(a) * h * 0.24, y + h * rng.range(0.66, 0.84), z + Math.sin(a) * h * 0.24];
    b.rod('timber', [x + lean, y + h * 0.4, z], c, 0.09, 0.04, bark, 5);
    foliage(b, c, [h * 0.31, h * 0.22, h * 0.31], 260, 0.1, tints, rng);
  }
}

export function cypress(b: Builder, x: number, y: number, z: number, h: number, rng: Rng): void {
  b.rod('timber', [x, y - 0.2, z], [x, y + 0.7, z], 0.14, 0.12, 0x5f4d3a, 7);
  const tints = [0x3b4c30, 0x465a38, 0x33442c, 0x51633d];
  const n = 13;
  for (let i = 0; i < n; i++) {
    const k = i / (n - 1);
    const r = (h / 9) * (0.42 + 0.62 * Math.sin(Math.PI * Math.min(1, 0.16 + k * 0.84))) * (1 - k * 0.45);
    foliage(b, [x, y + 0.75 + k * (h - 1.1), z], [r, h / n, r], 150, 0.13, tints, rng);
  }
}

function vines(b: Builder, t: Terrain, stairX: number, rng: Rng): void {
  const z = 12.4;
  for (let x = t.xMin + 1; x < t.xMax - 1; x += 1.15) {
    if (Math.abs(x - stairX) < 2.1) continue;
    const y = t.garden(x, z);
    b.box('timber', [x - 0.025, x + 0.025], [y - 0.2, y + 1.25], [z - 0.025, z + 0.025], 0x6b5540);
    foliage(b, [x + 0.5, t.garden(x + 0.5, z) + 0.85, z], [0.58, 0.33, 0.2], 70, 0.1, [0x71813c, 0x7f8f45, 0x5f7034], rng);
  }
}

/** Obecný malý vůz 30. let; stojí na vozovce ve skutečném sklonu. */
function car(b: Builder, t: Terrain, x: number, z: number, colour: number): void {
  const wb = 1.15;
  const yA = t.road(x - wb, z);
  const yB = t.road(x + wb, z);
  b.at(x, (yA + yB) / 2, z, 0, () => carBody(b, colour), Math.atan2(yB - yA, 2 * wb));
}

export function carBody(b: Builder, colour: number): void {
  const wb = 1.15;
  const black = 0x1e1c1a;
    // Lokálně jede vůz k +X; karoserie je řez v rovině XY vytažený do šířky.
    const body = (kind: 'paint' | 'glass', pts: P2[], w: number, tint: number | THREE.Color) => b.extrude(kind, pts, [], -w / 2, w, tint);
    body('paint', [[-1.6, 0.42], [1.72, 0.42], [1.74, 0.92], [0.55, 1.02], [-1.0, 1.02], [-1.5, 0.9], [-1.68, 0.62]], 1.06, colour);
    body('paint', [[-1.25, 0.98], [0.5, 1.0], [0.34, 1.52], [0.2, 1.6], [-0.95, 1.6], [-1.18, 1.48]], 1.16, colour);
    body('glass', [[-0.95, 1.1], [-0.36, 1.1], [-0.36, 1.46], [-0.92, 1.46]], 1.18, 0x27302f);
    body('glass', [[-0.26, 1.1], [0.38, 1.1], [0.27, 1.46], [-0.26, 1.46]], 1.18, 0x27302f);
    b.cbox('glass', [0.435, 1.27, 0], [0.02, 0.36, 0.98], 0x27302f, [0, 0, 0.29]);
    b.box('iron', [1.73, 1.77], [0.5, 0.95], [-0.27, 0.27], 0x9b978c);
    b.box('paint', [-1.0, 0.9], [0.36, 0.42], [-0.76, 0.76], black);
    for (const s of [-1, 1]) {
      for (const wx of [-wb, wb]) {
        b.rod('paint', [wx, 0.33, s * 0.55], [wx, 0.33, s * 0.69], 0.33, 0.33, black, 20);
        b.rod('paint', [wx, 0.33, s * 0.69], [wx, 0.33, s * 0.7], 0.2, 0.2, 0xb8ad93, 16);
        const arc: P2[] = [];
        for (let i = 0; i <= 12; i++) { const a = (i / 12) * Math.PI; arc.push([wx + Math.cos(a) * 0.46, 0.36 + Math.sin(a) * 0.42]); }
        for (let i = 12; i >= 0; i--) { const a = (i / 12) * Math.PI; arc.push([wx + Math.cos(a) * 0.4, 0.36 + Math.sin(a) * 0.37]); }
        b.extrude('paint', arc, [], s > 0 ? 0.5 : -0.76, 0.26, black);
      }
      b.rod('iron', [1.55, 0.86, s * 0.42], [1.78, 0.86, s * 0.42], 0.08, 0.12, 0xa9a599, 12);
      b.box('iron', [1.86, 1.9], [0.42, 0.5], [-0.72, 0.72], 0x9b978c);
    }
}


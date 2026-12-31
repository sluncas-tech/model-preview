import type * as THREE from 'three';
import { Builder, type P2 } from './builder';
import { door, lantern, outline, surround, type Opening } from './facade';
import { entrySteps, type Entry, type Lights } from './house';
import { gableRoof } from './roof';
import type { Rng } from './rng';

export interface ChurchSpec { x0: number; width: number; depth: number; front: number; floorY: number; eave: number; ridge: number; tower: number; deep: number; wall: number; }

/** Jednolodní kostel s průčelím k jihu a zvonicí. Lokálně X podél průčelí, −Z do hloubky. */
export function buildChurch(b: Builder, c: ChurchSpec, ground: (u: number) => number, lights: Lights, entries: Entry[], rng: Rng): void {
  const { width: W, depth: D, floorY: f, eave } = c;
  const trim = 0xddd2ba;
  const mid = W / 2;
  const T = 0.45;
  b.setPlaster(f, c.ridge);
  b.at(c.x0, 0, c.front, 0, () => {
    // Štítové průčelí převyšuje střechu
    const portal: Opening = { u: mid, y: f + 0.02, w: 1.9, h: 3.5, arch: true };
    const rose: Opening = { u: mid, y: f + 5.3, w: 1.7, h: 1.7 };
    const ring = (r: number): P2[] => Array.from({ length: 24 }, (_, i): P2 => [mid + Math.cos((i / 24) * Math.PI * 2) * r, rose.y + 0.85 + Math.sin((i / 24) * Math.PI * 2) * r]);
    const top = c.ridge + 0.55;
    const shape: P2[] = [[0, f], [W, f], [W, eave + 0.35], [W - 0.8, eave + 0.5], [mid, top], [0.8, eave + 0.5], [0, eave + 0.35]];
    b.extrude('plaster', shape, [outline(portal), ring(0.85)], -T, T, c.wall);
    b.extrude('lit', ring(0.85), [], -0.28, 0.02, 0x5a4a58);
    b.extrude('trim', ring(1.08), [ring(0.85)], 0, 0.12, trim);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI;
      const dx = Math.cos(a) * 0.85;
      const dy = Math.sin(a) * 0.85;
      b.rod('trim', [mid - dx, rose.y + 0.85 - dy, -0.2], [mid + dx, rose.y + 0.85 + dy, -0.2], 0.045, 0.045, trim, 6);
    }
    door(b, portal, 0x5b3a26, 'none');
    surround(b, portal, 0.28, trim, 0.14);
    b.box('trim', [mid - 1.5, mid + 1.5], [f + 3.95, f + 4.1], [0, 0.34], trim);
    b.extrude('trim', [[mid - 1.5, f + 4.1], [mid + 1.5, f + 4.1], [mid, f + 4.75]], [], 0, 0.26, trim);
    // Pilastry, kladí a štítová římsa
    for (const x of [0.32, W * 0.27, W * 0.73, W - 0.32]) {
      b.box('trim', [x - 0.3, x + 0.3], [f, f + 0.5], [0, 0.22], trim);
      b.box('trim', [x - 0.23, x + 0.23], [f + 0.5, eave - 0.35], [0, 0.13], trim);
      b.box('trim', [x - 0.31, x + 0.31], [eave - 0.35, eave - 0.05], [0, 0.2], trim);
    }
    b.box('trim', [0, W], [eave - 0.05, eave + 0.12], [0, 0.18], trim);
    b.box('trim', [-0.06, W + 0.06], [eave + 0.12, eave + 0.3], [0, 0.32], trim);
    const cope = (a: P2, d: P2) => b.extrude('trim', [[a[0], a[1]], [d[0], d[1]], [d[0], d[1] + 0.2], [a[0], a[1] + 0.2]], [], -T - 0.05, T + 0.3, trim);
    cope([W - 0.8, eave + 0.5], [mid, top]);
    cope([mid, top], [0.8, eave + 0.5]);
    b.box('trim', [mid - 0.05, mid + 0.05], [top + 0.1, top + 1.25], [-0.3, -0.2], 0x3a3630);
    b.box('trim', [mid - 0.32, mid + 0.32], [top + 0.8, top + 0.9], [-0.3, -0.2], 0x3a3630);

    b.box('stone', [0, W], [c.deep, f - 0.07], [-T, 0.1], 0xada28c);
    b.box('trim', [0, W], [f - 0.07, f + 0.012], [-T, 0.15], 0xc2b79f);
    const e = entrySteps(b, mid, 4.2, f, ground);
    entries.push({ house: -1, u: mid, ...e, width: portal.w });

    // Loď
    for (const [x, rot] of [[W, Math.PI / 2], [0, -Math.PI / 2]] as const)
      b.at(x, 0, rot > 0 ? 0 : -D, rot, () => {
        const s = rot > 0 ? 1 : -1;
        const span: P2 = s > 0 ? [T, D] : [0, D - T];
        const ops: Opening[] = [0.3, 0.55, 0.8].map((k) => ({ u: s > 0 ? D * k : D * (1 - k), y: eave - 2.9, w: 0.9, h: 2.1, arch: true }));
        b.extrude('plaster', [[span[0], c.deep], [span[1], c.deep], [span[1], eave], [span[0], eave]], ops.map((o) => outline(o)), -0.3, 0.3, c.wall);
        for (const o of ops) { b.extrude('lit', outline(o), [], -0.22, 0.02, 0x5a4a58); surround(b, o, 0.12, trim); }
        b.box('trim', [span[0], span[1]], [eave - 0.24, eave - 0.1], [0, 0.18], trim);
      });
    b.at(W, 0, -D, Math.PI, () => b.extrude('plaster', [[0, c.deep], [W, c.deep], [W, eave], [mid, c.ridge], [0, eave]], [], -0.3, 0.3, c.wall));
    // Hřeben kolmo k ulici
    b.at(W, 0, -T, Math.PI / 2, () =>
      gableRoof(b, { width: D - T, depth: W, eave, pitch: (c.ridge - eave) / mid, tone: 0.95, overWest: 0, overEast: 0.15 }, rng, 0));

    // Zvonice prostupuje zadní částí lodi
    const s = 3.5;
    const tx: P2 = [0.5, 0.5 + s];
    const tz: P2 = [-D + 1.2, -D + 1.2 + s];
    const bell = c.tower - 3.4;
    const cx = (tx[0] + tx[1]) / 2;
    const cz = (tz[0] + tz[1]) / 2;
    b.box('plaster', tx, [eave - 3, bell], tz, c.wall);
    for (const y of [eave + 2.2, bell - 0.1]) b.box('trim', [tx[0] - 0.14, tx[1] + 0.14], [y, y + 0.2], [tz[0] - 0.14, tz[1] + 0.14], trim);
    for (const rot of [0, Math.PI / 2, Math.PI, -Math.PI / 2])
      b.at(cx, 0, cz, rot, () => {
        const o: Opening = { u: 0, y: bell + 0.75, w: 1.35, h: 2.2, arch: true };
        // Každá stěna je zkrácená o tloušťku, aby se rohy neprolínaly.
        b.extrude('plaster', [[-s / 2, bell], [s / 2 - 0.35, bell], [s / 2 - 0.35, c.tower], [-s / 2, c.tower]], [outline(o)], s / 2 - 0.35, 0.35, c.wall);
        b.at(0, 0, s / 2, 0, () => { surround(b, o, 0.16, trim); b.box('trim', [-0.85, 0.85], [o.y - 0.12, o.y], [-0.3, 0.14], trim); });
      });
    b.box('trim', [tx[0] - 0.25, tx[1] + 0.25], [c.tower, c.tower + 0.28], [tz[0] - 0.25, tz[1] + 0.25], trim);
    b.rod('iron', [cx, bell + 1.25, cz], [cx, bell + 2.1, cz], 0.52, 0.24, 0x8a6b3a, 14);
    b.box('wood', [tx[0] + 0.2, tx[1] - 0.2], [bell + 2.1, bell + 2.25], [cz - 0.08, cz + 0.08], 0x5a3f2b);
    // Jehlan z tašek
    const py = c.tower + 0.28;
    b.at(cx, py, cz, Math.PI / 4, () => b.rod('tile', [0, 0, 0], [0, 2.3, 0], (s / 2 + 0.2) * Math.SQRT2, 0.05, 0xa9705a, 4));
    b.rod('iron', [cx, py + 2.2, cz], [cx, py + 3.4, cz], 0.035, 0.03, 0x3a3630, 6);
    b.box('iron', [cx - 0.28, cx + 0.28], [py + 2.95, py + 3.02], [cz - 0.03, cz + 0.03], 0x3a3630);
    // Hodiny k náměstí
    const hy = bell - 1.35;
    b.rod('trim', [cx, hy, tz[1]], [cx, hy, tz[1] + 0.07], 0.78, 0.78, trim, 24);
    b.rod('bulb', [cx, hy, tz[1] + 0.07], [cx, hy, tz[1] + 0.09], 0.64, 0.64, 0xe9e0c8, 24);
    b.cbox('iron', [cx + 0.02, hy + 0.2, tz[1] + 0.1], [0.05, 0.46, 0.02], 0x23211e, [0, 0, -0.12]);
    b.cbox('iron', [cx + 0.14, hy + 0.04, tz[1] + 0.1], [0.32, 0.05, 0.02], 0x23211e, [0, 0, 0.2]);

    lights.warm.push(lantern(b, mid + 1.9, f + 2.6) as THREE.Vector3);
  });
}

import * as THREE from 'three';
import { Builder, type P2 } from './builder';
import { awning, foliage } from './facade';
import type { Rng } from './rng';

/** Vybavení náměstí sdílené oběma čtvrtěmi. */
export function fountain(b: Builder, px: number, y: number, pz: number): void {
  b.rod('slab', [px, y - 0.1, pz], [px, y + 0.14, pz], 2.35, 2.35, 0xbfb49d, 8);
  const ring = (ro: number, ri: number): [P2[], P2[]] => {
    const c = (q: number) => Array.from({ length: 8 }, (_, i): P2 => [Math.cos(((i + 0.5) / 8) * Math.PI * 2) * q, Math.sin(((i + 0.5) / 8) * Math.PI * 2) * q]);
    return [c(ro), c(ri)];
  };
  const [o, i] = ring(1.8, 1.5);
  const basin = (pts: P2[], hole: P2[], h: number, y0: number, tint: number) => {
    const s = new THREE.Shape(pts.map((q) => new THREE.Vector2(...q)));
    s.holes.push(new THREE.Path(hole.map((q) => new THREE.Vector2(...q))));
    const e = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false });
    e.rotateX(-Math.PI / 2);
    e.translate(px, y0, pz);
    b.geo('trim', e, tint);
  };
  basin(o, i, 0.62, y + 0.1, 0xcabfa8);
  const [o2] = ring(1.92, 1.5);
  basin(o2, i, 0.1, y + 0.7, 0xd6ccb6);
  b.rod('glass', [px, y + 0.14, pz], [px, y + 0.6, pz], 1.55, 1.55, 0x5d8a8c, 8);
  b.rod('trim', [px, y + 0.1, pz], [px, y + 1.7, pz], 0.26, 0.17, 0xcabfa8, 10);
  b.rod('trim', [px, y + 1.5, pz], [px, y + 1.75, pz], 0.2, 0.72, 0xd6ccb6, 16);
  b.rod('glass', [px, y + 1.75, pz], [px, y + 1.76, pz], 0.62, 0.62, 0x6f9a9a, 16);
  b.rod('trim', [px, y + 1.7, pz], [px, y + 2.35, pz], 0.13, 0.07, 0xcabfa8, 8);
}

export function stall(b: Builder, px: number, y: number, pz: number, rot: number, f: Rng): void {
  const c = f.pick([0x8a3d33, 0x40604f, 0x415767]);
  b.at(px, y, pz, rot, () => {
    for (const sx of [0, 2.4]) for (const [sz, h] of [[0, 2.35], [1.35, 1.8]] as const) b.box('timber', [sx - 0.03, sx + 0.03], [0, h], [sz - 0.03, sz + 0.03], 0x6b4d36);
    awning(b, [-0.12, 2.52], 2.4, c, 1.45);
    b.box('wood', [0.05, 2.35], [0.78, 0.84], [0.25, 1.25], 0x9a7650);
    b.quad('cloth', new THREE.Vector3(0.05, 0.12, 1.25), new THREE.Vector3(2.35, 0.12, 1.25), new THREE.Vector3(2.35, 0.8, 1.25), new THREE.Vector3(0.05, 0.8, 1.25), 0xd9cdb2);
    for (let i = 0; i < 4; i++) foliage(b, [0.36 + i * 0.56, 0.92, 0.75], [0.24, 0.1, 0.36], 80, 0.06, [f.pick([0xc8452e, 0xd98a2b, 0x7f9a3f, 0xd9b23c, 0x7a3550])], f);
  });
}

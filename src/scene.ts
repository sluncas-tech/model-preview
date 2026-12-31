import * as THREE from 'three';
import { Builder } from './builder';
import { buildHouse, KIND_CZ, placeRow, planRow, type Lights, type Placed } from './house';
import { Materials } from './materials';
import { Rng } from './rng';
import { buildGround, buildProps } from './street';
import { Terrain } from './terrain';

export interface StreetModel {
  group: THREE.Group;
  materials: Materials;
  terrain: Terrain;
  row: Placed[];
  lampPositions: THREE.Vector3[];
  /** Otisk geometrie; shodný seed musí dát shodný otisk. */
  fingerprint: string;
  triangles: number;
  dispose(): void;
}

export function buildStreet(seed: string): StreetModel {
  const rng = new Rng(seed);
  const plan = planRow(rng.fork('domy'));
  const terrain = new Terrain(rng.fork('teren'), plan.x0, plan.x1);
  const row = placeRow(plan.specs, terrain);
  const materials = new Materials();
  const b = new Builder(materials);
  const lights: Lights = { warm: [] };
  const stairX = plan.x0 + (plan.x1 - plan.x0) * rng.fork('schody').range(0.56, 0.8);

  buildGround(b, terrain, row, stairX);
  for (const p of row) buildHouse(b, p, row, terrain, rng, lights);
  buildProps(b, terrain, row, stairX, rng.fork('vybaveni'), lights);
  const group = b.finish();

  let triangles = 0;
  let h = 2166136261;
  group.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry as THREE.BufferGeometry;
    const p = g.attributes.position!;
    triangles += (g.index ? g.index.count : p.count) / 3;
    const bytes = new Uint32Array((p.array as Float32Array).buffer);
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 16777619);
  });

  return {
    group, materials, terrain, row, lampPositions: lights.warm, triangles,
    fingerprint: (h >>> 0).toString(16).padStart(8, '0'),
    dispose() {
      group.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.dispose();
        if (o.name === 'sign') {
          const m = o.material as THREE.MeshStandardMaterial;
          m.map?.dispose();
          m.dispose();
        }
      });
      materials.dispose();
    },
  };
}

export function describe(m: StreetModel): { name: string; info: string }[] {
  const f = (n: number) => n.toFixed(1).replace('.', ',');
  return m.row.map(({ spec: s, floorY, eave }) => ({
    name: s.title || (s.kind === 'casa' ? 'Obytný dům' : 'Palazzo'),
    info: `${KIND_CZ[s.kind]} · š. ${f(s.width)} m · výška ${f(eave - floorY)} m · ${s.floors.length + 1} podl. · ${s.roof}`,
  }));
}

import * as THREE from 'three';
import { Builder } from './builder';
import { buildHouse, KIND_CZ, placeRow, planRow, rowSite, type Lights, type Placed } from './house';
import { buildDistrict, type District } from './district';
import { Materials } from './materials';
import { Rng } from './rng';
import { buildGround, buildProps } from './street';
import { Terrain, Z } from './terrain';
import { Axis, Network } from './network';
import { buildQuarter } from './quarter';
import type { Rect } from './ground';

export type SceneId = 'nepravidelna' | 'ctvrt' | 'ulice';
export const SCENES: readonly SceneId[] = ['nepravidelna', 'ctvrt', 'ulice'];

export interface StreetModel {
  scene: SceneId;
  group: THREE.Group;
  materials: Materials;
  row: Placed[];
  centre: THREE.Vector3;
  shadowRadius: number;
  lampPositions: THREE.Vector3[];
  /** Otisk geometrie; shodný seed musí dát shodný otisk. */
  fingerprint: string;
  triangles: number;
  buildMs: number;
  terrain?: Terrain;
  district?: District;
  /** Osy ulic a rozsah modelu: vstup pro pokládku kamenů. */
  net: Network;
  area: Rect;
  dispose(): void;
}

export function buildScene(scene: SceneId, seed: string, proxy = false): StreetModel {
  const t0 = performance.now();
  const rng = new Rng(seed);
  const materials = new Materials();
  const b = new Builder(materials, proxy);
  const lights: Lights = { warm: [] };
  let part: Pick<StreetModel, 'row' | 'centre' | 'shadowRadius' | 'terrain' | 'district' | 'net' | 'area'>;

  if (scene === 'ulice') {
    const plan = planRow(rng.fork('domy'));
    const terrain = new Terrain(rng.fork('teren'), plan.x0, plan.x1);
    const row = placeRow(plan.specs, terrain);
    const stairX = plan.x0 + (plan.x1 - plan.x0) * rng.fork('schody').range(0.56, 0.8);
    buildGround(b, terrain, row, stairX);
    for (const p of row) buildHouse(b, p, rowSite(b, p, row, terrain), rng, lights);
    buildProps(b, terrain, row, stairX, rng.fork('vybaveni'), lights);
    const zr = (Z.curbN + Z.curbS) / 2;
    const net = new Network([new Axis('Ulice', [{ x: terrain.xMin - 5, z: zr }, { x: 0, z: zr }, { x: terrain.xMax + 5, z: zr }], (Z.curbS - Z.curbN) / 2, 2)], [], 0);
    part = { net, area: { x0: terrain.xMin, x1: terrain.xMax, z0: Z.curbN - 1, z1: Z.curbS + 1 }, row, terrain, centre: new THREE.Vector3((plan.x0 + plan.x1) / 2, terrain.street(0) + 3.2, 0), shadowRadius: 46 };
  } else {
    const district = scene === 'ctvrt' ? buildDistrict(b, rng.fork('ctvrt'), lights) : buildQuarter(b, rng.fork('nepravidelna'), lights);
    part = { net: district.net, area: district.ground.bounds, row: district.row, district, centre: district.centre, shadowRadius: district.shadowRadius };
  }
  const group = b.finish();
  const buildMs = performance.now() - t0;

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
    scene, group, materials, ...part, lampPositions: lights.warm, triangles, buildMs,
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

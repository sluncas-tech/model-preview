import * as THREE from 'three';
import { Materials, type Surface } from './materials';

export type P2 = readonly [number, number];
export type Tint = number | THREE.Color;

const SCRATCH = new THREE.Color();
const Q = new Array<number>(12).fill(0);
const ORDER = [0, 3, 6, 0, 6, 9] as const;

/** runs: od kterého vrcholu platí která značka objektu; lit: totéž pro světelný zdroj. */
interface Bucket { mat: THREE.Material; pos: number[]; nor: number[]; col: number[]; runs: [from: number, tag: number][]; lit: [from: number, source: number][]; }
/** Provoz domu, ke kterému patří svítící plocha; podle něj se zdroje dělí do skupin. */
export type Venue = '' | 'obchod' | 'podnik' | 'kostel';
/** Svítící plocha z materiálu generátoru (iterace 05D1b). Jen záznam, geometrii ani náhodu nemění. */
export interface Source { id: number; kind: 'okno' | 'žárovka' | 'výloha'; tag: number; venue: Venue; centre: THREE.Vector3; /** Ven z domu. */ normal: THREE.Vector3; size: [w: number, h: number] }

/**
 * Sběrač geometrie. Díly se zapisují v lokálních souřadnicích aktuální
 * transformace a slévají se podle materiálu do několika málo meshů.
 */
export class Builder {
  readonly group = new THREE.Group();
  private buckets = new Map<THREE.Material, Bucket>();
  private m = new THREE.Matrix4();
  private stack: THREE.Matrix4[] = [];
  private plasterRange: [number, number] = [-99, 999];
  /** Značka objektu, ke kterému patří následující geometrie (dům, kostel); 0 = pozadí. Geometrii nemění. */
  tag = 0;
  venue: Venue = '';
  readonly sources: Source[] = [];
  private source = 0;

  /**
   * proxy: pomocná geometrie pro zakrývání. Střechy jsou hladké, koruny tvoří jednoduchá
   * tělesa a tyče mají méně hran. Náhodná čísla se čerpají stejně, scéna je proto táž.
   */
  constructor(readonly mats: Materials, readonly proxy = false) {}

  /** Provede fn v posunuté a kolem Y (a volitelně Z) natočené soustavě. */
  at(x: number, y: number, z: number, rotY: number, fn: () => void, rotZ = 0): void {
    this.stack.push(this.m.clone());
    this.m.multiply(
      new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rotY, rotZ, 'ZYX')),
        new THREE.Vector3(1, 1, 1),
      ),
    );
    fn();
    this.m = this.stack.pop()!;
  }
  world(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z).applyMatrix4(this.m);
  }
  setPlaster(base: number, top: number): void {
    this.plasterRange = [base, top];
  }

  private bucket(kind: Surface): Bucket {
    const mat = kind === 'plaster' ? this.mats.get(kind, ...this.plasterRange) : this.mats.get(kind);
    let b = this.buckets.get(mat);
    if (!b) this.buckets.set(mat, (b = { mat, pos: [], nor: [], col: [], runs: [], lit: [] }));
    if (b.runs[b.runs.length - 1]?.[1] !== this.tag) b.runs.push([b.pos.length / 3, this.tag]);
    if ((b.lit[b.lit.length - 1]?.[1] ?? 0) !== this.source) b.lit.push([b.pos.length / 3, this.source]);
    return b;
  }
  /** Zapíše zdroj s rozměry v rovině XY místní soustavy a provede fn; její geometrie ke zdroji patří. */
  light(kind: Source['kind'], x: P2, y: P2, z: number, fn: () => void): void {
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(this.m);
    this.sources.push({ id: this.sources.length + 1, kind, tag: this.tag, venue: this.venue, centre: this.world((x[0] + x[1]) / 2, (y[0] + y[1]) / 2, z), normal, size: [x[1] - x[0], y[1] - y[0]] });
    this.source = this.sources.length;
    fn();
    this.source = 0;
  }

  geo(kind: Surface, g: THREE.BufferGeometry, tint: Tint, local?: THREE.Matrix4): void {
    if ((kind === 'lit' || kind === 'bulb') && !this.source) {
      g.computeBoundingBox();
      const q = g.boundingBox!.clone();
      if (local) q.applyMatrix4(local);
      this.light(kind === 'lit' ? 'okno' : 'žárovka', [q.min.x, q.max.x], [q.min.y, q.max.y], kind === 'lit' ? q.max.z : (q.min.z + q.max.z) / 2, () => this.geo(kind, g, tint, local));
      return;
    }
    const src = g.index ? g.toNonIndexed() : g;
    if (!src.attributes.normal) src.computeVertexNormals();
    const p = src.attributes.position!;
    const n = src.attributes.normal!;
    const m = local ? this.m.clone().multiply(local) : this.m;
    const nm = new THREE.Matrix3().getNormalMatrix(m);
    const c = new THREE.Color(tint);
    const b = this.bucket(kind);
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m);
      b.pos.push(v.x, v.y, v.z);
      v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize();
      b.nor.push(v.x, v.y, v.z);
      b.col.push(c.r, c.g, c.b);
    }
    if (src !== g) src.dispose();
    g.dispose();
  }

  /** Čtyřúhelník proti směru hodinových ručiček při pohledu z líce. */
  quad(kind: Surface, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, tint: Tint, normal?: THREE.Vector3): void {
    const k = this.bucket(kind);
    const col = typeof tint === 'number' ? SCRATCH.setHex(tint) : tint;
    const e = this.m.elements;
    // Bez dočasných objektů: čtyřúhelníků jsou statisíce.
    const p = [a, b, c, d];
    for (let i = 0; i < 4; i++) {
      const { x, y, z } = p[i]!;
      Q[i * 3] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
      Q[i * 3 + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
      Q[i * 3 + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
    }
    let nx: number, ny: number, nz: number;
    if (normal) {
      const { x, y, z } = normal;
      nx = e[0]! * x + e[4]! * y + e[8]! * z;
      ny = e[1]! * x + e[5]! * y + e[9]! * z;
      nz = e[2]! * x + e[6]! * y + e[10]! * z;
    } else {
      const ax = Q[6]! - Q[0]!, ay = Q[7]! - Q[1]!, az = Q[8]! - Q[2]!;
      const bx = Q[9]! - Q[3]!, by = Q[10]! - Q[4]!, bz = Q[11]! - Q[5]!;
      nx = ay * bz - az * by;
      ny = az * bx - ax * bz;
      nz = ax * by - ay * bx;
    }
    const l = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    for (const i of ORDER) {
      k.pos.push(Q[i]!, Q[i + 1]!, Q[i + 2]!);
      k.nor.push(nx * l, ny * l, nz * l);
      k.col.push(col.r, col.g, col.b);
    }
  }

  tri(kind: Surface, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, tint: Tint): void {
    const k = this.bucket(kind);
    const col = new THREE.Color(tint);
    const [A, B, C] = [a, b, c].map((q) => q.clone().applyMatrix4(this.m)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
    const n = B.clone().sub(A).cross(C.clone().sub(A)).normalize();
    for (const q of [A, B, C]) {
      k.pos.push(q.x, q.y, q.z);
      k.nor.push(n.x, n.y, n.z);
      k.col.push(col.r, col.g, col.b);
    }
  }

  /** Kvádr zadaný rozsahy [od, do] v osách X, Y, Z. */
  box(kind: Surface, x: P2, y: P2, z: P2, tint: Tint): void {
    const g = new THREE.BoxGeometry(x[1] - x[0], y[1] - y[0], z[1] - z[0]);
    g.translate((x[0] + x[1]) / 2, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2);
    this.geo(kind, g, tint);
  }
  /** Kvádr zadaný středem, rozměry a libovolným natočením. */
  cbox(kind: Surface, c: [number, number, number], s: [number, number, number], tint: Tint, rot: [number, number, number] = [0, 0, 0]): void {
    this.geo(kind, new THREE.BoxGeometry(...s), tint,
      new THREE.Matrix4().compose(new THREE.Vector3(...c), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)), new THREE.Vector3(1, 1, 1)));
  }
  /** Válec / kužel mezi dvěma body. */
  rod(kind: Surface, a: [number, number, number], b: [number, number, number], r0: number, r1: number, tint: Tint, seg = 8): void {
    const A = new THREE.Vector3(...a);
    const B = new THREE.Vector3(...b);
    const d = B.clone().sub(A);
    const g = new THREE.CylinderGeometry(r1, r0, d.length(), this.proxy ? Math.min(seg, 6) : seg);
    this.geo(kind, g, tint, new THREE.Matrix4().compose(
      A.add(B).multiplyScalar(0.5),
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()),
      new THREE.Vector3(1, 1, 1)));
  }
  /** Vytažení obrysu v rovině XY podél +Z od z0 o hloubku depth. */
  extrude(kind: Surface, outline: readonly P2[], holes: readonly (readonly P2[])[], z0: number, depth: number, tint: Tint, miter?: readonly [number, number, number]): void {
    const s = new THREE.Shape(outline.map((p) => new THREE.Vector2(p[0], p[1])));
    for (const h of holes) s.holes.push(new THREE.Path(h.map((p) => new THREE.Vector2(p[0], p[1]))));
    const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false });
    g.translate(0, 0, z0);
    if (miter) {
      // Zkosení konců zdi v rubu, aby se na nepravoúhlém rohu sešly v ose úhlu.
      const p = g.attributes.position!;
      for (let i = 0; i < p.count; i++) {
        if (p.getZ(i) > z0 + depth / 2) continue;
        if (p.getX(i) < 1e-4) p.setX(i, miter[0]);
        else if (p.getX(i) > miter[2] - 1e-4) p.setX(i, miter[2] - miter[1]);
      }
      g.computeVertexNormals();
    }
    this.geo(kind, g, tint);
  }
  /** Hranol s obrysem v rovině (Z, Y), vytažený od x0 do x1. */
  prismZY(kind: Surface, outline: readonly P2[], x0: number, x1: number, tint: Tint): void {
    const s = new THREE.Shape(outline.map((p) => new THREE.Vector2(-p[0], p[1])));
    const g = new THREE.ExtrudeGeometry(s, { depth: x1 - x0, bevelEnabled: false });
    g.rotateY(Math.PI / 2);
    g.translate(x0, 0, 0);
    this.geo(kind, g, tint);
  }
  /**
   * Pás tažený po ose X. Řez je lomená čára (z, y) od severu k jihu; líc je
   * nahoru, respektive k jihu na klesající svislé hraně.
   */
  sweep(kind: Surface, xs: readonly number[], section: (x: number) => P2[], tint: Tint): void {
    const v = (x: number, p: P2) => new THREE.Vector3(x, p[1], p[0]);
    for (let i = 0; i + 1 < xs.length; i++) {
      const A = section(xs[i]!);
      const B = section(xs[i + 1]!);
      for (let j = 0; j + 1 < A.length; j++)
        this.quad(kind, v(xs[i]!, A[j]!), v(xs[i]!, A[j + 1]!), v(xs[i + 1]!, B[j + 1]!), v(xs[i + 1]!, B[j]!), tint);
    }
  }

  /** Samostatný objekt (cedule s texturou) v aktuální soustavě. */
  object(o: THREE.Object3D): void {
    o.applyMatrix4(this.m);
    o.userData.runs = [[0, this.tag]];
    o.userData.venue = this.venue;
    this.group.add(o);
  }

  finish(): THREE.Group {
    for (const b of this.buckets.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
      const mesh = new THREE.Mesh(g, b.mat);
      const kind = b.mat.userData.kind as Surface;
      mesh.castShadow = kind !== 'pane' && kind !== 'bulb';
      mesh.receiveShadow = kind !== 'bulb';
      mesh.name = kind;
      mesh.userData.runs = b.runs;
      mesh.userData.lit = b.lit;
      this.group.add(mesh);
    }
    this.buckets.clear();
    this.group.userData.sources = this.sources;
    return this.group;
  }
}

export function shade(hex: number, k: number): THREE.Color {
  return new THREE.Color(hex).multiplyScalar(k);
}

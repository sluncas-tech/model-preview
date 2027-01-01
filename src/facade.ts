import * as THREE from 'three';
import { Builder, shade, type P2, type Tint } from './builder';
import type { Rng } from './rng';

/**
 * Stavební prvky fasády. Lokální soustava: X podél zdi, Y nahoru, +Z ven.
 * Stejné prvky slouží průčelí, štítu i zadní stěně, liší se jen transformací.
 */
export const WALL = 0.3;

export interface Opening { u: number; y: number; w: number; h: number; arch?: boolean; }

export interface Style {
  wall: number;
  trim: number;
  shutter: number;
  joinery: number;
}

export function outline(o: Opening, grow = 0, bottom = 0): P2[] {
  const l = o.u - o.w / 2 - grow;
  const r = o.u + o.w / 2 + grow;
  const y0 = o.y - bottom;
  const y1 = o.y + o.h + grow;
  if (!o.arch) return [[l, y0], [r, y0], [r, y1], [l, y1]];
  const rad = (r - l) / 2;
  const pts: P2[] = [[l, y0], [r, y0]];
  for (let i = 0; i <= 14; i++) {
    const a = (Math.PI * i) / 14;
    pts.push([o.u + Math.cos(a) * rad, y1 - rad + Math.sin(a) * rad]);
  }
  return pts;
}

/** Zeď se skutečnými otvory; ostění vzniká vytažením do tloušťky zdi. */
/** miter: zkosení rubu na levém a pravém konci a délka zdi. */
export function wall(b: Builder, shape: readonly P2[], ops: readonly Opening[], tint: Tint, miter?: readonly [number, number, number]): void {
  b.extrude('plaster', shape, ops.map((o) => outline(o)), -WALL, WALL, tint, miter);
}

export function surround(b: Builder, o: Opening, width: number, tint: Tint, depth = 0.05): void {
  // Vnitřní obrys přesahuje dolů, aby se otvor nedotýkal vnějšího obrysu.
  const outer = outline(o, width);
  const inner = outline(o);
  const ring: P2[] = [...outer.slice(1), outer[0]!, inner[0]!, ...inner.slice(1).reverse(), inner[1]!];
  const seen: P2[] = [];
  for (const p of ring) {
    const q = seen[seen.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > 1e-6 || Math.abs(q[1] - p[1]) > 1e-6) seen.push(p);
  }
  b.extrude('trim', seen, [], 0, depth, tint);
}

function panes(b: Builder, o: Opening, lit: boolean, rng: Rng): void {
  const z = -0.2;
  b.extrude(lit ? 'lit' : 'glass', outline(o), [], z - 0.02, 0.02, lit ? 0x4a4438 : shade(0x3b4a50, rng.range(0.7, 1.1)));
  if (!lit && rng.chance(0.65)) {
    const cw = o.w * rng.range(0.18, 0.3);
    const top = o.y + o.h - (o.arch ? o.w / 2 : 0);
    for (const s of [-1, 1]) {
      const x = o.u + (s * (o.w - cw)) / 2;
      b.box('cloth', [x - cw / 2, x + cw / 2], [o.y + 0.05, top], [z, z + 0.008], 0x9d9684);
    }
  }
}

export function joinery(b: Builder, o: Opening, tint: Tint, bars = 2): void {
  const [z0, z1] = [-0.2, -0.12];
  const l = o.u - o.w / 2;
  const r = o.u + o.w / 2;
  const top = o.arch ? o.y + o.h - o.w / 2 : o.y + o.h;
  const f = 0.065;
  b.box('paint', [l, l + f], [o.y, top], [z0, z1], tint);
  b.box('paint', [r - f, r], [o.y, top], [z0, z1], tint);
  b.box('paint', [l, r], [o.y, o.y + f], [z0, z1], tint);
  b.box('paint', [l, r], [top - f, top], [z0, z1], tint);
  b.box('paint', [o.u - 0.04, o.u + 0.04], [o.y, o.y + o.h - 0.01], [z0, z1 + 0.01], tint);
  for (let i = 1; i <= bars; i++) {
    const y = o.y + ((top - o.y) * i) / (bars + 1);
    b.box('paint', [l, r], [y - 0.02, y + 0.02], [z0, z1 - 0.02], tint);
  }
}

export interface WindowOpts {
  lit: boolean;
  shutters?: 'open' | 'closed' | 'ajar' | 'none';
  hood?: 'none' | 'flat' | 'pediment';
  sill?: boolean;
  grille?: boolean;
  flowers?: boolean;
}

export function windowUnit(b: Builder, o: Opening, st: Style, rng: Rng, w: WindowOpts): void {
  panes(b, o, w.lit, rng);
  joinery(b, o, st.joinery);
  surround(b, o, 0.11, st.trim);
  const top = o.y + o.h + 0.11;
  if (w.sill !== false) b.box('trim', [o.u - o.w / 2 - 0.2, o.u + o.w / 2 + 0.2], [o.y - 0.11, o.y], [-0.16, 0.16], st.trim);
  if (w.hood && w.hood !== 'none' && !o.arch) {
    const hw = o.w / 2 + 0.24;
    b.box('trim', [o.u - hw, o.u + hw], [top + 0.12, top + 0.2], [0, 0.2], st.trim);
    b.box('trim', [o.u - hw + 0.07, o.u + hw - 0.07], [top, top + 0.12], [0, 0.09], st.trim);
    if (w.hood === 'pediment')
      b.extrude('trim', [[o.u - hw, top + 0.2], [o.u + hw, top + 0.2], [o.u, top + 0.5]], [], 0, 0.15, st.trim);
  }
  if (w.shutters && w.shutters !== 'none') shutters(b, o, st.shutter, w.shutters, rng);
  if (w.grille) grille(b, o);
  if (w.flowers) flowerBox(b, o.u, o.y, o.w * 0.9, rng);
}

function shutters(b: Builder, o: Opening, tint: number, mode: 'open' | 'closed' | 'ajar', rng: Rng): void {
  const w = o.w / 2 - 0.01;
  const y: P2 = [o.y + 0.02, o.y + o.h - 0.02];
  for (const s of [-1, 1] as const) {
    const hinge = o.u + (s * o.w) / 2;
    // Úhel od zavřené polohy: 0 = v otvoru, π = přitisknuto na zeď.
    const a = mode === 'closed' ? 0 : mode === 'open' ? Math.PI - 0.06 : rng.range(1.9, 2.6);
    b.at(hinge, 0, mode === 'closed' ? -0.06 : 0.07, s < 0 ? -a : a, () => {
      const x: P2 = s < 0 ? [0, w] : [-w, 0];
      b.box('louver', [x[0] + 0.05, x[1] - 0.05], [y[0] + 0.07, y[1] - 0.07], [-0.012, 0.012], tint);
      b.box('paint', [x[0], x[0] + 0.05], y, [-0.022, 0.022], tint);
      b.box('paint', [x[1] - 0.05, x[1]], y, [-0.022, 0.022], tint);
      const mid = (y[0] + y[1]) / 2;
      for (const yy of [y[0], mid - 0.035, y[1] - 0.07]) b.box('paint', [x[0] + 0.05, x[1] - 0.05], [yy, yy + 0.07], [-0.022, 0.022], tint);
    });
  }
}

function grille(b: Builder, o: Opening): void {
  const l = o.u - o.w / 2 - 0.05;
  const r = o.u + o.w / 2 + 0.05;
  const n = Math.round((r - l) / 0.15);
  for (let i = 0; i <= n; i++) {
    const x = l + ((r - l) * i) / n;
    b.box('iron', [x - 0.011, x + 0.011], [o.y + 0.02, o.y + o.h], [0.09, 0.112], 0x25231f);
  }
  for (const k of [0.08, 0.5, 0.92]) {
    const y = o.y + o.h * k;
    b.box('iron', [l, r], [y - 0.015, y + 0.015], [0.085, 0.117], 0x25231f);
  }
  for (const x of [l, r]) for (const k of [0.08, 0.92]) b.box('iron', [x - 0.012, x + 0.012], [o.y + o.h * k - 0.012, o.y + o.h * k + 0.012], [-0.02, 0.1], 0x25231f);
}

/** Shluk listů; normály míří ze středu, takže koruna působí objemově. */
export function foliage(b: Builder, c: [number, number, number], r: [number, number, number], count: number, leaf: number, tints: readonly number[], rng: Rng): void {
  for (let i = 0; i < count; i++) {
    const t = rng.range(-1, 1);
    const a = rng.range(0, Math.PI * 2);
    const q = Math.sqrt(1 - t * t);
    const n = new THREE.Vector3(q * Math.cos(a), t, q * Math.sin(a));
    const k = rng.range(0.7, 1.05);
    const p = new THREE.Vector3(c[0] + n.x * r[0] * k, c[1] + n.y * r[1] * k, c[2] + n.z * r[2] * k);
    const u = new THREE.Vector3(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)).normalize();
    const v = new THREE.Vector3().crossVectors(u, n).normalize().multiplyScalar(leaf * rng.range(0.5, 1));
    u.crossVectors(n, v).normalize().multiplyScalar(leaf * rng.range(0.5, 1)).addScaledVector(n, leaf * rng.range(-0.4, 0.4));
    const tint = shade(rng.pick(tints), rng.range(0.7, 1.15));
    if (!b.proxy) b.quad('leaf', p.clone().sub(u).sub(v), p.clone().add(u).sub(v), p.clone().add(u).add(v), p.clone().sub(u).add(v),
      tint, n);
  }
  // Pomocné těleso sahá zhruba tam, kde je listí souvislé.
  if (b.proxy) b.geo('leaf', new THREE.IcosahedronGeometry(1, 1), 0xffffff, new THREE.Matrix4().compose(new THREE.Vector3(...c), new THREE.Quaternion(), new THREE.Vector3(r[0] * 0.95, r[1] * 0.95, r[2] * 0.95)));
}

export const GREENS = [0x5c6b36, 0x6b7a3e, 0x4d5e33, 0x788247] as const;
const BLOOMS = [0xb23a34, 0xc75a4a, 0xd98a8a, 0xc9486a] as const;

export function flowerBox(b: Builder, u: number, y: number, w: number, rng: Rng): void {
  b.box('paint', [u - w / 2, u + w / 2], [y, y + 0.17], [0.02, 0.2], 0x8c4f35);
  foliage(b, [u, y + 0.24, 0.13], [w / 2, 0.13, 0.13], 40, 0.055, GREENS, rng);
  foliage(b, [u, y + 0.29, 0.15], [w / 2, 0.11, 0.13], 22, 0.045, [rng.pick(BLOOMS)], rng);
}

export function pot(b: Builder, x: number, y: number, z: number, s: number, rng: Rng, bloom = rng.chance(0.5)): void {
  b.rod('tile', [x, y, z], [x, y + 0.36 * s, z], 0.13 * s, 0.2 * s, 0xa8603f, 10);
  foliage(b, [x, y + 0.6 * s, z], [0.27 * s, 0.32 * s, 0.27 * s], 60, 0.075 * s, GREENS, rng);
  if (bloom) foliage(b, [x, y + 0.66 * s, z], [0.29 * s, 0.31 * s, 0.29 * s], 22, 0.055 * s, [rng.pick(BLOOMS)], rng);
}

export function railing(b: Builder, x: P2, y: number, z: P2, h = 0.95): void {
  const iron = 0x23211e;
  const side = (ax: number, az: number, bx: number, bz: number) => {
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.round(len / 0.13));
    for (let i = 0; i <= n; i++) {
      const px = ax + ((bx - ax) * i) / n;
      const pz = az + ((bz - az) * i) / n;
      b.box('iron', [px - 0.01, px + 0.01], [y, y + h], [pz - 0.01, pz + 0.01], iron);
    }
    for (const yy of [y + 0.06, y + h - 0.16, y + h])
      b.box('iron', [Math.min(ax, bx) - 0.018, Math.max(ax, bx) + 0.018], [yy - 0.018, yy + 0.018], [Math.min(az, bz) - 0.018, Math.max(az, bz) + 0.018], iron);
  };
  side(x[0], z[1], x[1], z[1]);
  side(x[0], z[0], x[0], z[1]);
  side(x[1], z[0], x[1], z[1]);
}

export function balcony(b: Builder, u: number, y: number, w: number, st: Style, rng: Rng, depth = 0.95): void {
  const x: P2 = [u - w / 2, u + w / 2];
  b.box('trim', x, [y - 0.1, y], [0, depth], st.trim);
  b.box('trim', [x[0] + 0.06, x[1] - 0.06], [y - 0.17, y - 0.1], [0, depth - 0.07], st.trim);
  const n = Math.max(2, Math.round(w / 1.3) + 1);
  for (let i = 0; i < n; i++) {
    const cx = x[0] + 0.22 + ((w - 0.44) * i) / (n - 1);
    b.prismZY('trim', [[0, y - 0.17], [0, y - 0.55], [0.16, y - 0.46], [depth * 0.72, y - 0.17]], cx - 0.08, cx + 0.08, st.trim);
  }
  railing(b, [x[0] + 0.05, x[1] - 0.05], y, [0.02, depth - 0.06]);
  for (const s of [-1, 1]) if (rng.chance(0.6)) pot(b, u + s * (w / 2 - 0.3), y, depth - 0.32, 0.75, rng);
}

/** Dvoukřídlé kazetové dveře. */
export function door(b: Builder, o: Opening, tint: number, glazed: 'none' | 'lit' | 'dark'): void {
  const top = o.arch ? o.y + o.h - o.w / 2 : o.y + o.h - 0.45;
  const l = o.u - o.w / 2;
  const kind = glazed === 'lit' ? 'lit' : 'glass';
  // Nadsvětlík
  b.extrude(kind, outline(o), [], -0.24, 0.02, glazed === 'lit' ? 0x4a4438 : 0x36444a);
  b.box('paint', [l, l + o.w], [top - 0.06, top + 0.05], [-0.23, -0.1], tint);
  b.box('paint', [o.u - 0.025, o.u + 0.025], [top, o.y + o.h - 0.02], [-0.22, -0.16], tint);
  for (const s of [0, 1]) {
    const x0 = l + (s * o.w) / 2 + 0.01;
    const x1 = x0 + o.w / 2 - 0.02;
    if (glazed === 'none') b.box('wood', [x0, x1], [o.y, top - 0.06], [-0.22, -0.16], tint);
    const f = 0.09;
    b.box('wood', [x0, x0 + f], [o.y, top - 0.06], [-0.2, -0.13], tint);
    b.box('wood', [x1 - f, x1], [o.y, top - 0.06], [-0.2, -0.13], tint);
    for (const k of [0, 0.36, 0.93]) b.box('wood', [x0 + f, x1 - f], [o.y + (top - o.y) * k, o.y + (top - o.y) * k + 0.13], [-0.2, -0.13], tint);
    if (glazed !== 'none') b.box('wood', [x0 + f, x1 - f], [o.y + 0.1, o.y + (top - o.y) * 0.37], [-0.21, -0.16], tint);
    else b.box('wood', [x0 + 0.17, x1 - 0.17], [o.y + (top - o.y) * 0.5, o.y + (top - o.y) * 0.85], [-0.17, -0.12], shade(tint, 1.25));
  }
  b.cbox('iron', [o.u + 0.09, o.y + 1.05, -0.1], [0.05, 0.05, 0.07], 0xb08d4a);
}

export function awning(b: Builder, x: P2, y: number, colour: number, depth = 1.25): void {
  const n = Math.max(4, Math.round((x[1] - x[0]) / 0.26));
  const drop = depth * 0.42;
  const V = (a: number, c: number, d: number) => new THREE.Vector3(a, c, d);
  for (let i = 0; i < n; i++) {
    const a = x[0] + ((x[1] - x[0]) * i) / n;
    const c = x[0] + ((x[1] - x[0]) * (i + 1)) / n;
    const t = i % 2 ? 0xe2d8c0 : colour;
    b.quad('cloth', V(a, y, 0.04), V(a, y - drop, depth), V(c, y - drop, depth), V(c, y, 0.04), t);
    b.quad('cloth', V(a, y - drop, depth), V(a, y - drop - 0.2, depth + 0.01), V(c, y - drop - 0.2, depth + 0.01), V(c, y - drop, depth), t);
  }
  for (const s of x) b.rod('iron', [s, y - drop - 0.25, 0.03], [s, y - drop, depth], 0.014, 0.014, 0x2a2824, 5);
}

export function lantern(b: Builder, u: number, y: number): THREE.Vector3 {
  const iron = 0x23211e;
  b.rod('iron', [u, y + 0.3, 0], [u, y + 0.38, 0.5], 0.018, 0.014, iron, 6);
  b.rod('iron', [u, y, 0.02], [u, y + 0.34, 0.32], 0.012, 0.012, iron, 5);
  b.rod('iron', [u, y + 0.38, 0.5], [u, y + 0.27, 0.5], 0.01, 0.01, iron, 5);
  b.rod('iron', [u, y + 0.2, 0.5], [u, y + 0.3, 0.5], 0.15, 0.03, iron, 6);
  b.rod('bulb', [u, y - 0.06, 0.5], [u, y + 0.2, 0.5], 0.07, 0.11, 0xefe2c0, 6);
  b.rod('iron', [u, y - 0.1, 0.5], [u, y - 0.06, 0.5], 0.04, 0.08, iron, 6);
  return b.world(u, y - 0.05, 0.85);
}

export interface SignOpts { bg?: string; fg: string; font?: string; border?: string; faded?: boolean; }

/** Textová cedule nebo malovaný nápis; jediné místo s bitmapou (canvas). */
export function sign(b: Builder, text: string | string[], u: number, y: number, w: number, h: number, z: number, o: SignOpts): void {
  const lines = Array.isArray(text) ? text : [text];
  const cv = document.createElement('canvas');
  const k = Math.min(160, 1024 / Math.max(w, h));
  cv.width = Math.round(w * k);
  cv.height = Math.round(h * k);
  const g = cv.getContext('2d')!;
  if (o.bg) {
    g.fillStyle = o.bg;
    g.fillRect(0, 0, cv.width, cv.height);
  }
  if (o.border) {
    g.strokeStyle = o.border;
    g.lineWidth = k * 0.025;
    const m = k * 0.05;
    g.strokeRect(m, m, cv.width - 2 * m, cv.height - 2 * m);
  }
  g.fillStyle = o.fg;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const lh = cv.height / lines.length;
  lines.forEach((t, i) => {
    let size = lh * 0.66;
    g.font = `700 ${size}px ${o.font ?? 'Georgia, "Times New Roman", serif'}`;
    const tw = g.measureText(t).width;
    if (tw > cv.width * 0.88) size *= (cv.width * 0.88) / tw;
    g.font = `700 ${size}px ${o.font ?? 'Georgia, "Times New Roman", serif'}`;
    g.fillText(t, cv.width / 2, lh * (i + 0.53));
  });
  if (o.faded) {
    // Sešlapaný okraj bez náhody: pravidelné, ale nesoudělné škrábance.
    g.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 900; i++) {
      g.globalAlpha = 0.25 + 0.5 * ((i * 0.618) % 1);
      g.fillRect(((i * 0.7548) % 1) * cv.width, ((i * 0.5698) % 1) * cv.height, k * 0.12 * ((i * 0.37) % 1), k * 0.05);
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, transparent: !o.bg, opacity: o.faded ? 0.62 : 1, polygonOffset: true, polygonOffsetFactor: -2 });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  mesh.position.set(u, y, z);
  mesh.updateMatrix();
  mesh.receiveShadow = true;
  mesh.name = 'sign';
  b.object(mesh);
}

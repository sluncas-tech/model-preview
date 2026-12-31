import * as THREE from 'three';
import { GUTTER, TILE, type BakedPaving } from './pavingBake';

/**
 * Všechny povrchy se počítají ze světové pozice, nepotřebují UV a na styku
 * dvou dílů nevzniká šev. Vozovka, chodník a omítka mají tři režimy:
 *   A  původní procedurální
 *   B  bitmapa v nominálním měřítku
 *   C  hybrid: bitmapa a místní procedurální vlhkost, špína a barevné odchylky
 *   D  jako C, ale vozovku skládají jednotlivé kameny (upečené v pavingBake.ts)
 * Režim je společná uniformní proměnná, přepnutí proto nic nepřekládá znovu.
 */
export type MaterialMode = 'A' | 'B' | 'C' | 'D';
const MODES: readonly MaterialMode[] = ['A', 'B', 'C', 'D'];
export type Surface =
  | 'plaster' | 'stone' | 'trim' | 'slab' | 'cobble' | 'road' | 'grass' | 'earth' | 'tile' | 'wood' | 'timber' | 'louver'
  | 'paint' | 'iron' | 'glass' | 'lit' | 'pane' | 'bulb' | 'shop' | 'leaf' | 'cloth';

const NOISE = /* glsl */ `
varying vec3 vW; varying vec3 vWN;
uniform float uBase; uniform float uTop;
float h3(vec3 p){ p=fract(p*vec3(.1031,.1030,.0973)); p+=dot(p,p.yxz+33.33); return fract((p.x+p.y)*p.z); }
float n3(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
float fbm(vec3 p){ return .5*n3(p)+.27*n3(p*2.1+7.)+.15*n3(p*4.3+3.)+.08*n3(p*9.1); }
vec2 face(){ vec3 a=abs(vWN); return a.y>.6 ? vW.xz : (a.x>a.z ? vW.zy : vW.xy); }
// Zdivo na vazbu: x = tón kamene, y = spára
vec2 bond(vec2 p, vec2 s, float gap){ p/=s; float r=floor(p.y); p.x+=.5*mod(r,2.)+.25*h3(vec3(r,3.,1.));
  vec2 c=floor(p), f=fract(p); vec2 d=min(f,1.-f)*s; float aa=fwidth(p.x*s.x)+fwidth(p.y*s.y);
  return vec2(h3(vec3(c,5.)), smoothstep(gap,gap+.012+aa,min(d.x,d.y))); }
`;

const BODY: Partial<Record<Surface, string>> = {
  plaster: /* glsl */ `
    float a=fbm(vW*.55), b=fbm(vW*2.3+11.);
    c*=.86+.26*a; c*=.95+.1*b;
    float peel=smoothstep(.60,.64,fbm(vW*.8+31.))*smoothstep(uBase+3.6,uBase+.4,vW.y);
    c=mix(c,vec3(.50,.40,.31)*(.7+.5*b),peel*.6);
    float drip=n3(vec3(vW.x*4.,vW.y*.35,vW.z*4.));
    c*=1.-.26*smoothstep(.45,.9,drip)*smoothstep(uTop-2.6,uTop,vW.y);
    c*=1.-.34*exp(-max(vW.y-uBase,0.)*1.7)*(.6+.6*a);`,
  stone: `vec2 b=bond(face(),vec2(.62,.31),.012); c*=(.72+.42*b.x)*(.82+.3*fbm(vW*3.)); c*=mix(.52,1.,b.y);`,
  trim: `c*=.86+.24*fbm(vW*1.8);`,
  slab: `vec2 b=bond(vW.zx,vec2(.95,.62),.008); c*=(.84+.24*b.x)*(.84+.28*fbm(vW*1.4)); c*=mix(.6,1.,b.y);`,
  cobble: /* glsl */ `
    vec2 p=vW.xz; p.y+=.16*sin(p.x*2.2); vec2 b=bond(p,vec2(.21,.17),.008);
    c*=(.68+.55*b.x)*(.72+.5*fbm(vW*.45)); c*=mix(.5,1.,b.y);
    float edge=smoothstep(.55,0.,min(vW.z-3.,8.6-vW.z)); c*=1.-.28*edge;`,
  // Dlažba bez vazby na konkrétní ulici, použitelná v libovolném směru
  road: /* glsl */ `
    vec2 p=vW.xz; p.y+=.16*sin(p.x*2.2); vec2 b=bond(p,vec2(.21,.17),.008);
    c*=(.68+.55*b.x)*(.72+.5*fbm(vW*.45)); c*=mix(.5,1.,b.y);`,
  grass: /* glsl */ `
    float a=fbm(vW*.35), b=n3(vW*7.);
    c=mix(c,vec3(.52,.45,.24),smoothstep(.42,.68,a)*.75); c*=.7+.5*b; c*=.85+.3*n3(vW*19.);`,
  earth: `float s=fbm(vec3(vW.x*.25,vW.y*2.2,vW.z*.25)); c*=.62+.7*s; c*=.86+.28*n3(vW*8.);`,
  tile: `c*=.72+.5*fbm(vW*1.3); c=mix(c,vec3(.36,.35,.26),smoothstep(.56,.74,fbm(vW*.9+50.))*.5);`,
  wood: `c*=.72+.5*n3(vec3(vW.x*14.,vW.y*1.5,vW.z*14.));`,
  timber: `c*=.72+.5*n3(vec3(vW.x*14.,vW.y*1.5,vW.z*14.));`,
  louver: `float l=fract(vW.y*11.); c*=mix(.8,.62+.5*smoothstep(0.,.5,l)*smoothstep(1.,.7,l),clamp(1.4-fwidth(vW.y*11.)*2.,0.,1.)); c*=.85+.3*fbm(vW*2.);`,
  paint: `c*=.88+.2*fbm(vW*2.);`,
  leaf: `c*=.75+.5*n3(vW*3.);`,
};

/** Bitmapy: soubor, strana dlaždice v metrech, průměr v lineárním světle, drsnost. */
const BITMAP: Partial<Record<Surface, { file: string; metres: number; mean: readonly [number, number, number]; roughness: number }>> = {
  road: { file: 'road-cobblestone-01', metres: 2, mean: [0.1739, 0.1364, 0.1044], roughness: 0.85 },
  cobble: { file: 'road-cobblestone-01', metres: 2, mean: [0.1739, 0.1364, 0.1044], roughness: 0.85 },
  slab: { file: 'sidewalk-stone-01', metres: 2, mean: [0.4205, 0.3552, 0.279], roughness: 0.85 },
  plaster: { file: 'wall-plaster-01', metres: 4, mean: [0.6468, 0.4724, 0.2802], roughness: 0.95 },
};

const MAPPED = /* glsl */ `
uniform sampler2D uTex; uniform int uMode; uniform float uMetres; uniform vec3 uMean; uniform float uRough;
// Vlhkost spočtená u barvy se použije ještě u drsnosti.
float gDamp=0.;
`;

/**
 * Půdorys: X vpravo, −Z nahoru, jediná orientace pro všechny ulice, takže
 * kresba prochází křižovatkou bez přerušení. Zeď: X nebo Z vodorovně, Y nahoru.
 */
const MAPPED_BODY: Partial<Record<Surface, string>> = {
  road: /* glsl */ `
    vec2 p=face(); if(abs(vWN.y)>.6) p.y=-p.y;
    vec3 t=texture2D(uTex,p/uMetres).rgb*(c/vec3(.2664,.2384,.1946));
    if(uMode==3){
      // Upečené kameny; derivace ze spojité polohy, aby na hranicích dlaždic nevznikl šev.
      vec2 q=(vW.xz-uPaveOrigin)/uPaveTile.x; ivec2 k=ivec2(floor(q));
      float full=uPaveTile.x+2.*uPaveTile.y;
      vec2 uv=(fract(q)*uPaveTile.x+uPaveTile.y)/full;
      int l=uPaveLayer[clamp(k.y*uPaveCols+k.x,0,63)];
      t=l<0?vec3(.04,.03,.02):textureGrad(uPave,vec3(uv,float(l)),dFdx(vW.xz)/full,dFdy(vW.xz)/full).rgb;
      // Místní efekty jen v měřítku větším než kámen a slabší než u opakované bitmapy.
      float a=fbm(vW*.28), b=fbm(vW*.9+17.);
      t*=.88+.26*a;
      t=mix(t,vec3(.17,.14,.10)*(.6+.8*b),.20*smoothstep(.58,.74,b));
      gDamp=.8*smoothstep(.56,.71,fbm(vW*.33+9.)+.12*(b-.5));
      t*=1.-.30*gDamp;
    }
    if(uMode==2){
      // Bitmapa nese kameny a spáry; doplňuje se jen to, co je větší než dlaždice.
      float a=fbm(vW*.28), b=fbm(vW*.9+17.);
      t*=.80+.44*a;
      t*=mix(vec3(1.03,1.,.95),vec3(.96,1.,1.04),smoothstep(.36,.62,fbm(vW*.17+40.)));
      t=mix(t,vec3(.17,.14,.10)*(.6+.8*b),.38*smoothstep(.56,.72,b));
      gDamp=smoothstep(.55,.70,fbm(vW*.33+9.)+.12*(b-.5));
      t*=1.-.36*gDamp;
    }
    c=t;`,
  slab: /* glsl */ `
    // Terakota střešních teras sdílí povrch s dlažbou; pozná se podle sytosti a zůstává procedurální.
    vec3 src=c; { PROCEDURAL } vec3 proc=c; c=src;
    vec2 p=face(); if(abs(vWN.y)>.6) p.y=-p.y;
    vec3 t=texture2D(uTex,p/uMetres).rgb*(c/vec3(.5089,.4508,.3467));
    if(uMode>=2){
      float a=fbm(vW*.3+5.), b=fbm(vW*1.1+23.);
      t*=.83+.38*a;
      t*=mix(vec3(1.05,1.,.93),vec3(.95,1.,1.05),smoothstep(.36,.62,fbm(vW*.2+60.)));
      t*=1.-.30*smoothstep(.55,.74,b);
      gDamp=.8*smoothstep(.58,.72,fbm(vW*.4+31.));
      t*=1.-.28*gDamp;
    }
    bool terra=src.b<src.r*.4; if(terra) gDamp=0.;
    c=terra?proc:t;`,
  plaster: /* glsl */ `
    // Posun podle domu, aby sousedé neměli stejnou skvrnu na stejném místě. Bez rotace.
    vec2 o=fract(vec2(uBase*7.31+uTop*3.17,uTop*5.77+uBase*1.93));
    vec2 q=face()/uMetres;
    vec3 d=texture2D(uTex,q+o).rgb/uMean;
    if(uMode==1) c*=d;
    else {
      // Druhý odběr téže bitmapy se střídá v nepravidelných plochách: opakování po 4 m zmizí.
      vec3 e=texture2D(uTex,vec2(-q.x,q.y)+o.yx+vec2(.37,.53)).rgb/uMean;
      float n=fbm(vW*.42+13.);
      d=mix(d,e,smoothstep(.44,.54,n));
      float h=max(vW.y-uBase,0.), a=fbm(vW*.55), b=fbm(vW*1.7+11.);
      // Opotřebení: dole a v nepravidelných plochách plná bitmapa, jinde klidnější omítka.
      float worn=clamp(1.15*smoothstep(3.4,.2,h+2.*(a-.5))+smoothstep(.50,.66,fbm(vW*.5+31.)),0.,1.);
      d=mix(vec3(1.),d,mix(.42,1.,worn));
      c*=d*(.88+.24*a);
      // Vzlínající vlhkost u soklu a stékání pod římsou; bitmapa tuto polohu nezná.
      gDamp=.9*smoothstep(1.5+1.1*(b-.4),.1,h);
      c*=mix(vec3(1.),vec3(.66,.68,.63),gDamp*(.55+.6*b));
      float drip=n3(vec3(vW.x*4.,vW.y*.35,vW.z*4.));
      c*=1.-.24*smoothstep(.45,.9,drip)*smoothstep(uTop-2.4,uTop,vW.y);
    }`,
};
MAPPED_BODY.cobble = MAPPED_BODY.road;
const PAVED = `uniform highp sampler2DArray uPave; uniform int uPaveLayer[64]; uniform vec2 uPaveOrigin; uniform vec2 uPaveTile; uniform int uPaveCols;\n`;

const BASE: Record<Surface, THREE.MeshStandardMaterialParameters> = {
  plaster: { roughness: 0.95 }, stone: { roughness: 0.95 }, trim: { roughness: 0.9 }, slab: { roughness: 0.9 },
  cobble: { roughness: 0.82 }, road: { roughness: 0.82 }, grass: { roughness: 1 }, earth: { roughness: 1 }, tile: { roughness: 0.85, side: THREE.DoubleSide },
  wood: { roughness: 0.75 }, timber: { roughness: 0.85 }, louver: { roughness: 0.8 }, paint: { roughness: 0.6 }, iron: { roughness: 0.55, metalness: 0.35 },
  glass: { roughness: 0.18, metalness: 0.1 }, lit: { roughness: 0.18, metalness: 0.1 },
  pane: { roughness: 0.05, transparent: true, opacity: 0.2, depthWrite: false },
  bulb: { roughness: 0.4 }, shop: { roughness: 0.9 },
  leaf: { roughness: 0.9, side: THREE.DoubleSide }, cloth: { roughness: 0.95, side: THREE.DoubleSide },
};

const GLOW: Partial<Record<Surface, [number, number]>> = {
  lit: [0xff9d45, 1.25], bulb: [0xffd08a, 4], shop: [0xff9b48, 0.42],
};

export class Materials {
  private cache = new Map<string, THREE.MeshStandardMaterial>();
  /** Měření: jedinečný dovětek shaderu obejde mezipaměť přeložených programů. */
  static salt = '';
  private static mode = { value: 0 };
  private static maps = new Map<string, THREE.Texture>();
  private static empty = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1);
  private static pave = {
    uPave: { value: Materials.empty as THREE.Texture }, uPaveLayer: { value: new Array<number>(64).fill(-1) },
    uPaveOrigin: { value: new THREE.Vector2() }, uPaveTile: { value: new THREE.Vector2(TILE, GUTTER) }, uPaveCols: { value: 1 },
  };
  static stones: THREE.Texture | null = null;

  /** Vymění upečenou vozovku; null vrátí prázdnou. */
  static setPaving(p: BakedPaving | null): void {
    const u = Materials.pave;
    u.uPave.value = p?.texture ?? Materials.empty;
    u.uPaveLayer.value = p?.layer ?? new Array<number>(64).fill(-1);
    if (p) { u.uPaveOrigin.value.copy(p.origin); u.uPaveCols.value = p.cols; }
  }

  static setMode(m: MaterialMode): void {
    Materials.mode.value = MODES.indexOf(m);
  }
  /** Načte bitmapy jednou pro všechny scény. Sítě je dostanou přes společnou instanci textury. */
  static load(anisotropy: number, loader = new THREE.TextureLoader()): Promise<void[]> {
    const files = new Set([...Object.values(BITMAP).map((b) => b.file), 'road-stones']);
    return Promise.all([...files].map(async (f) => {
      const t = await loader.loadAsync(`${import.meta.env.BASE_URL}textures/${f}.webp`);
      if (f === 'road-stones') { t.flipY = false; Materials.stones = t; }
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = anisotropy;
      t.needsUpdate = true;
      Materials.maps.set(f, t);
    }));
  }

  get(kind: Surface, base = -99, top = 999): THREE.MeshStandardMaterial {
    const key = `${kind}|${base}|${top}`;
    let m = this.cache.get(key);
    if (m) return m;
    m = new THREE.MeshStandardMaterial({ vertexColors: true, ...BASE[kind] });
    const body = BODY[kind];
    const map = BITMAP[kind];
    const paved = kind === 'road' || kind === 'cobble';
    if (body || Materials.salt) {
      const code = map ? `if(uMode==0){ ${body} } else { ${MAPPED_BODY[kind]!.replace('PROCEDURAL', body!)} }` : (body ?? '');
      m.onBeforeCompile = (s) => {
        s.uniforms.uBase = { value: base };
        s.uniforms.uTop = { value: top };
        s.vertexShader = s.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vW; varying vec3 vWN;')
          .replace('#include <project_vertex>',
            '#include <project_vertex>\nvW=(modelMatrix*vec4(transformed,1.)).xyz; vWN=mat3(modelMatrix)*normal;');
        s.fragmentShader = s.fragmentShader
          .replace('#include <common>', `#include <common>\n${NOISE}${map ? MAPPED : ''}${paved ? PAVED : ''}`)
          .replace('#include <color_fragment>', `#include <color_fragment>\n{ vec3 c=diffuseColor.rgb; ${code}\n diffuseColor.rgb=c; ${Materials.salt} }`);
        if (map) {
          s.uniforms.uTex = { value: Materials.maps.get(map.file) };
          s.uniforms.uMode = Materials.mode;
          if (paved) Object.assign(s.uniforms, Materials.pave);
          s.uniforms.uMetres = { value: map.metres };
          s.uniforms.uMean = { value: new THREE.Vector3(...map.mean) };
          s.uniforms.uRough = { value: map.roughness };
          s.fragmentShader = s.fragmentShader.replace('#include <roughnessmap_fragment>',
            `#include <roughnessmap_fragment>\nif(uMode>0) roughnessFactor=mix(uRough,${kind === 'plaster' ? '.8' : '.42'},gDamp*.8);`);
        }
        // Listy sdílejí normálu koruny; u rubové strany se nesmí otočit.
        if (kind === 'leaf')
          s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>',
            '#include <normal_fragment_begin>\nnormal=normalize(vNormal); nonPerturbedNormal=normal;');
      };
      m.customProgramCacheKey = () => (body ? kind : 'prosty') + Materials.salt;
    }
    m.userData.kind = kind;
    this.cache.set(key, m);
    return m;
  }

  setNight(night: boolean): void {
    for (const m of this.cache.values()) {
      const g = GLOW[m.userData.kind as Surface];
      if (g) {
        m.emissive.setHex(g[0]);
        m.emissiveIntensity = night ? g[1] : 0;
      }
    }
  }
  dispose(): void {
    for (const m of this.cache.values()) m.dispose();
    this.cache.clear();
  }
}

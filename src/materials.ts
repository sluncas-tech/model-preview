import * as THREE from 'three';

/**
 * Všechny povrchy jsou procedurální a počítají se ze světové pozice.
 * Nepotřebují UV ani bitmapy a na styku dvou dílů nevzniká šev v textuře.
 */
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

  get(kind: Surface, base = -99, top = 999): THREE.MeshStandardMaterial {
    const key = `${kind}|${base}|${top}`;
    let m = this.cache.get(key);
    if (m) return m;
    m = new THREE.MeshStandardMaterial({ vertexColors: true, ...BASE[kind] });
    const body = BODY[kind];
    if (body) {
      m.onBeforeCompile = (s) => {
        s.uniforms.uBase = { value: base };
        s.uniforms.uTop = { value: top };
        s.vertexShader = s.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vW; varying vec3 vWN;')
          .replace('#include <project_vertex>',
            '#include <project_vertex>\nvW=(modelMatrix*vec4(transformed,1.)).xyz; vWN=mat3(modelMatrix)*normal;');
        s.fragmentShader = s.fragmentShader
          .replace('#include <common>', `#include <common>\n${NOISE}`)
          .replace('#include <color_fragment>', `#include <color_fragment>\n{ vec3 c=diffuseColor.rgb; ${body}\n diffuseColor.rgb=c; }`);
        // Listy sdílejí normálu koruny; u rubové strany se nesmí otočit.
        if (kind === 'leaf')
          s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>',
            '#include <normal_fragment_begin>\nnormal=normalize(vNormal); nonPerturbedNormal=normal;');
      };
      m.customProgramCacheKey = () => kind;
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

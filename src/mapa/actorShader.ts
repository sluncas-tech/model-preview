import { JOINT, PALETTE } from './models.ts';

/**
 * Společný kód objektů pro 2D klienta i 3D referenci, aby se při srovnání lišilo
 * jen zakrývání. Světlo je globální: stejné slunce a nebe jako ve scéně. Kdo před
 * tímto kódem definuje LOCAL, dodá podíl viditelného slunce a umělé světlo v místě objektu. Původní obraz má pevné denní (ACTOR_DAY). Barva se počítá ve vrcholech, plochy jsou rovné.
 */
const f = (v: number) => v.toFixed(5);
const lin = (h: number) => `vec3(${[16, 8, 0].map((s) => f((((h >> s) & 255) / 255) ** 2.2)).join(',')})`;
export const ACTOR_GLSL = /* glsl */ `
in vec3 aPos; in vec3 aNor; in vec2 aKind;
in vec4 iPos; in vec4 iDir; in vec4 iA; in vec4 iB; in vec4 iC;
#ifndef LOCAL
#define LOCAL vec2(1.,0.)
#endif
uniform int uFlat; uniform vec3 uSunDir; uniform vec3 uSunTone; uniform vec3 uSkyTone; uniform vec3 uGroundTone;
out vec3 vColour;
const vec3 PALETTE[8]=vec3[8](${PALETTE.map(lin).join(',')});
vec2 turn(vec2 p,float a){ float c=cos(a),s=sin(a); return vec2(c*p.x-s*p.y,s*p.x+c*p.y); }
void bend(inout vec3 p,inout vec3 n,vec2 at,float a){ p.xy=turn(p.xy-at,a)+at; n.xy=turn(n.xy,a); }
void limbs(inout vec3 p,inout vec3 n,float part,float ph){
  if(part>8.5){ bend(p,n,vec2(part<9.5?${f(JOINT.axle)}:-${f(JOINT.axle)},${f(JOINT.wheel)}),-ph); return; }
  bool left=part<2.5||(part>4.5&&part<6.5);
  float q=left?ph:ph+3.14159265, swing=.45*sin(q);
  if(part>.5&&part<4.5){
    if(part==2.||part==4.) bend(p,n,vec2(0.,${f(JOINT.knee)}),-.08-.8*max(0.,cos(q)));
    bend(p,n,vec2(0.,${f(JOINT.hip)}),swing);
  } else if(part>4.5){
    if(part==6.||part==8.) bend(p,n,vec2(0.,${f(JOINT.elbow)}),.3+.15*sin(q+3.14159265));
    bend(p,n,vec2(0.,${f(JOINT.shoulder)}),-.85*swing);
  }
}
/** Světová poloha vrcholu; zároveň nastaví barvu. */
vec3 actor(){
  vec3 p=aPos,n=aNor; limbs(p,n,aKind.x,iPos.w);
  // Rozkročený chodec klesne v bocích, aby chodidla zůstala na zemi.
  if(aKind.x<8.5&&uFlat<2) p.y-=${f(JOINT.hip)}*(1.-cos(.45*sin(iPos.w)));
  vec3 fw=iDir.xyz, side=normalize(vec3(-fw.z,0.,fw.x)), up=cross(side,fw);
  vec3 N=n.x*fw+n.y*up+n.z*side;
  int slot=int(aKind.y+.5);
  vec3 c=slot==0?pow(iA.rgb,vec3(2.2)):slot==1?pow(iB.rgb,vec3(2.2)):slot==2?pow(iC.rgb,vec3(2.2)):PALETTE[slot];
  // Umělé světlo je jedno číslo na celý model; mírně víc shora, aby model nezplacatěl.
  vec2 here=LOCAL; vec3 light=uSunTone*(max(0.,dot(N,uSunDir))*here.x)+mix(uGroundTone,uSkyTone,.5*N.y+.5)+here.y*(1.+.35*N.y);
  c*=light*(1./3.14159/.6);
  // ACES filmic ve tvaru, který používá three.js
  c=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777)*c;
  c=(c*(c+.0245786)-.000090537)/(c*(.983729*c+.4329510)+.238081);
  c=clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*c,0.,1.);
  vColour=(uFlat&1)==1?vec3(1.,0.,1.):pow(c,vec3(1./2.2));
  return iPos.xyz+iDir.w*(p.x*fw+p.y*up+p.z*side);
}
`;
/** Denní světlo pro původní obraz, včetně expozice. */
const tint = (h: number, p: number) => [16, 8, 0].map((s) => (((h >> s) & 255) / 255) ** 2.2 * p * 0.92) as unknown as readonly [number, number, number];
export const ACTOR_DAY = { dir: [-34, 62, 48].map((v) => v / Math.hypot(34, 62, 48)) as unknown as readonly [number, number, number], tone: { sun: tint(0xffe3b8, 3.9), sky: tint(0xcfe0f2, 1.75), ground: tint(0xa98f6c, 1.75) } };
/** uFlat: bit 0 = jednobarevná maska pro kontrolu zakrývání, bit 1 = model je vůz. */
export const FLAT = { mask: 1, car: 2 } as const;
export const ACTOR_FS = /* glsl */ `precision mediump float; in vec3 vColour; out vec4 o; void main(){ o=vec4(vColour,1.); }`;

/** Kontaktní stín: měkká elipsa na zemi pod objektem. */
export const BLOB_GLSL = /* glsl */ `
in vec2 aCorner; in vec4 iPos; in vec4 iDir; uniform vec2 uBlob; out vec2 vQ;
vec3 blob(){ vQ=aCorner; vec3 fw=iDir.xyz, side=normalize(vec3(-fw.z,0.,fw.x)), up=cross(side,fw);
  return iPos.xyz+iDir.w*(aCorner.x*uBlob.x*fw+aCorner.y*uBlob.y*side)+up*.012; }
`;
export const BLOB_FS = /* glsl */ `precision mediump float; in vec2 vQ; out vec4 o; void main(){ float d=1.-dot(vQ,vQ); if(d<=0.) discard; o=vec4(0.,0.,0.,.42*min(1.,1.6*d)); }`;
export const BLOB_SIZE = { chodec: [0.34, 0.27], vuz: [2.0, 0.9] } as const;

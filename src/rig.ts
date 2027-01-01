import * as THREE from 'three';
import { shadowDir, sunAt, toneAt } from './mapa/sun';
import type { StreetModel } from './scene';

/** Nebe, slunce a nastavení rendereru. Sdílí je 3D náhled i baker, aby obraz vycházel stejně. */
export class Rig {
  readonly sky = new THREE.HemisphereLight();
  readonly sun = new THREE.DirectionalLight();
  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.normalBias = 0.035;
    scene.add(this.sky, this.sun, this.sun.target);
  }
  setNight(night: boolean): void {
    const { sky, sun, renderer } = this;
    if (night) {
      sky.color.set(0x5f7fb8); sky.groundColor.set(0x2a2632); sky.intensity = 0.95;
      sun.color.set(0x9db8ea); sun.intensity = 0.85;
      renderer.toneMappingExposure = 1.15;
    } else {
      sky.color.set(0xcfe0f2); sky.groundColor.set(0xa98f6c); sky.intensity = 1.75;
      sun.color.set(0xffe3b8); sun.intensity = 3.9;
      renderer.toneMappingExposure = 0.92;
    }
  }
  /** Slunce a tónování v dané hodině stejně jako ve 2D klientovi (iterace 05D1a). Síla i expozice už jsou v barvách. */
  setHour(hour: number, model: StreetModel): { dir: readonly [number, number, number]; tone: ReturnType<typeof toneAt> } {
    const { sky, sun, renderer } = this, tone = toneAt(sunAt(hour).altitude), dir = shadowDir(hour);
    sky.color.setRGB(...tone.sky); sky.groundColor.setRGB(...tone.ground); sky.intensity = 1;
    sun.color.setRGB(...tone.sun); sun.intensity = 1;
    renderer.toneMappingExposure = 1;
    const R = model.shadowRadius, c = sun.shadow.camera;
    sun.position.copy(model.centre).addScaledVector(new THREE.Vector3(...dir), 86);
    Object.assign(c, { top: R, bottom: -R, near: 86 - 1.7 * R, far: 86 + 1.8 * R });
    c.updateProjectionMatrix();
    return { dir, tone };
  }
  /** Slunce a mapa stínů pokryjí celý model; na výřezu kamery nezávisí. */
  place(model: StreetModel): void {
    const { sun, renderer } = this, mid = model.centre;
    sun.target.position.copy(mid);
    sun.position.copy(mid).add(new THREE.Vector3(-34, 62, 48));
    const c = sun.shadow.camera;
    const R = model.shadowRadius;
    Object.assign(c, { left: -R, right: R, top: R * 0.87, bottom: -R * 0.87, near: 86 - 1.7 * R, far: 86 + 1.8 * R });
    // Posun je v poměrné hloubce; u rozměrnější scény by pata zdi propouštěla světlo.
    sun.shadow.bias = model.scene === 'nepravidelna' ? -0.0001 : -0.0004;
    // Větší scéna dostane jemnější mapu stínů, pokud ji karta umí.
    const size = model.scene !== 'ulice' ? Math.min(8192, renderer.capabilities.maxTextureSize) : 4096;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
    c.updateProjectionMatrix();
  }
}
/** Nominální šířka řady; odpovídá kamenům bitmapy z iterace 03. */
export const NOMINAL = 0.16;
/** Výchozí dlažba podle rozhodnutí zadavatele v iteraci 05A. */
export const STONE_SCALE = 4;
export const JOINT_SHARE = 0.12;

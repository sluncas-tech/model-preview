import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/**
 * Pevný pohled = pravá izometrie. Kamera stojí na jihovýchodě a hledí
 * k severozápadu, takže jsou vidět jižní a východní fasády.
 * Elevace asin(1/√3) ≈ 35,264° dá průmětům os X a Z sklon ±30° a všem
 * třem osám stejné zkrácení √(2/3).
 */
export const PX_PER_M = 36;
export const FORESHORTENING = Math.sqrt(2 / 3);
/** Pixely obrazovky na metr kolmo k pohledu, aby 1 m vodorovné osy měřil 36 px. */
export const FIXED_ZOOM = PX_PER_M / FORESHORTENING;
const DIR = new THREE.Vector3(1, 1, 1).normalize();
const DIST = 140;

export class View {
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 400);
  readonly controls: OrbitControls;
  private home = new THREE.Vector3();

  constructor(private canvas: HTMLCanvasElement) {
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.maxPolarAngle = THREE.MathUtils.degToRad(89);
    this.controls.minZoom = 6;
    this.controls.maxZoom = 600;
    this.controls.zoomToCursor = true;
  }
  setHome(p: THREE.Vector3): void {
    this.home.copy(p);
  }
  resize(w: number, h: number): void {
    Object.assign(this.camera, { left: -w / 2, right: w / 2, top: h / 2, bottom: -h / 2 });
    this.camera.updateProjectionMatrix();
  }
  /** Přesný návrat do pevného pohledu v měřítku 36 px/m. */
  fixed(target = this.home, zoom = FIXED_ZOOM): void {
    this.camera.up.set(0, 1, 0);
    this.camera.zoom = zoom;
    this.controls.target.copy(target);
    this.camera.position.copy(target).addScaledVector(DIR, DIST);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }
  /** Stejný úhel, měřítko a střed podle skutečného obrysu modelu. */
  fit(root: THREE.Object3D, margin = 0.95): void {
    this.fixed();
    this.camera.updateMatrixWorld();
    const r = new THREE.Box2();
    const v = new THREE.Vector3();
    const q = new THREE.Vector2();
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const p = o.geometry.attributes.position as THREE.BufferAttribute;
      const m = this.camera.matrixWorldInverse.clone().multiply(o.matrixWorld);
      for (let i = 0; i < p.count; i += 3) r.expandByPoint(q.copy(v.fromBufferAttribute(p, i).applyMatrix4(m) as unknown as THREE.Vector2));
    });
    const s = r.getSize(new THREE.Vector2());
    const c = r.getCenter(q);
    const target = this.home.clone()
      .addScaledVector(new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0), c.x)
      .addScaledVector(new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1), c.y);
    this.fixed(target, Math.min(this.canvas.clientWidth / s.x, this.canvas.clientHeight / s.y) * margin);
  }
  /** Průmět světového bodu do CSS pixelů. */
  project(p: THREE.Vector3): THREE.Vector2 {
    this.camera.updateMatrixWorld();
    const q = p.clone().project(this.camera);
    return new THREE.Vector2(((q.x + 1) / 2) * this.canvas.clientWidth, ((1 - q.y) / 2) * this.canvas.clientHeight);
  }
  get isFixedAngle(): boolean {
    return this.camera.position.clone().sub(this.controls.target).normalize().distanceTo(DIR) < 1e-4;
  }
  get pxPerMetre(): number {
    return this.camera.zoom * FORESHORTENING;
  }
}

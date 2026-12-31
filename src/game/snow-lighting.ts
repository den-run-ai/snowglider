import * as THREE from 'three';
import { trackForestReceivers } from '../mountains/forest-shadow.js';

/** Static snow light rig. Keep diffuse highlights below the linear framebuffer's
 * ceiling so slope normals and powder relief survive instead of clipping white.
 * Sky captures the returned sun as its midday endpoint; the cool fill stays fixed.
 */
export function createSnowLighting(scene: THREE.Scene): THREE.DirectionalLight {
  // Divide the irradiance budget between warm direct sun and blue skylight
  // in Linear-sRGB. Three's Lambert term contributes 1 / PI. The sRGB display
  // curve lifts midtones, so less fill keeps the forms legible in shade.
  scene.add(new THREE.AmbientLight(0xffffff, 0.045 * Math.PI));
  scene.add(new THREE.HemisphereLight(0xc8e2ff, 0xa7c6e4, 0.43 * Math.PI));
  const sun = new THREE.DirectionalLight(0xfff2de, 0.56 * Math.PI);
  sun.position.set(50, 100, 50);
  sun.castShadow = true;
  scene.add(sun);
  trackForestReceivers(scene, sun);
  return sun;
}

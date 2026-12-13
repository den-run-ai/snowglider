// Small solids with painted bands. One indexed draw per moving piece, no
// textures or model downloads. Profiles run bottom to top around local Y.
import * as THREE from 'three';
import { withPrivateThreeRandom } from '../scenery/scenery-rng.js';

const NAVY = 0x192b46, BLUE = 0x34547a, INK = 0x101b30;
const RED = 0xf32b3e, SHADE = 0xab1326, CREAM = 0xfff0ce, GOLD = 0xffb33e;

type Ring = readonly [height: number, radius: number, color: number, depth?: number, z?: number];

function profile(rings: readonly Ring[], sides = 24): THREE.BufferGeometry {
  const xyz: number[] = [], colors: number[] = [], index: number[] = [];
  const tint = new THREE.Color();
  let previousRadius = 0;
  for (const [y, rx, color, rz = rx, z = 0] of rings) {
    const start = xyz.length / 3;
    tint.setHex(color);
    for (let i = 0; i < sides; i++) {
      const angle = 2 * Math.PI * i / sides;
      xyz.push(rx * Math.sin(angle), y, z + rz * Math.cos(angle));
      colors.push(tint.r, tint.g, tint.b);
      if (!start) continue;
      const a = start + i, b = start + (i + 1) % sides;
      if (previousRadius) index.push(a - sides, b - sides, a);
      if (rx) index.push(b - sides, b, a);
    }
    previousRadius = rx;
  }
  const g = new THREE.BufferGeometry();
  g.setIndex(index);
  g.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

/** Flared felt crown, ribbon and rolled brim. Both anchors stay head-local. */
export function createHat() {
  const felt = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86 });
  const hatBase = new THREE.Mesh(profile([
    [-0.14, 0, INK], [-0.13, 0.59, INK], [-0.09, 0.93, NAVY],
    [-0.04, 1.02, BLUE], [0.025, 1.03, BLUE], [0.072, 0.99, NAVY],
    [0.085, 0.92, NAVY], [0.058, 0.55, INK], [0.05, 0, INK]
  ], 36), felt);
  const hatTop = new THREE.Mesh(profile([
    [-0.58, 0, INK], [-0.55, 0.63, INK], [-0.48, 0.64, SHADE],
    [-0.46, 0.65, RED], [-0.31, 0.63, RED], [-0.30, 0.63, GOLD],
    [-0.257, 0.625, GOLD], [-0.25, 0.607, INK], [-0.12, 0.60, NAVY],
    [0.31, 0.659, NAVY], [0.38, 0.654, BLUE], [0.42, 0.60, NAVY],
    [0.425, 0.53, NAVY], [0.405, 0, INK]
  ], 36), felt);
  hatBase.position.y = 7.9;
  hatTop.position.y = 8.45;
  hatBase.castShadow = hatTop.castShadow = true;
  return { hatBase, hatTop };
}

/** The knot sits to one side at the back so the tail is visible from Follow.
 * The two overlapping lengths of cloth pivot separately, including the hem. */
export function createScarf() {
  const wool = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  const scarf = new THREE.Mesh(profile([
    [-0.32, 0, SHADE], [-0.32, 0.8, SHADE], [-0.265, 0.96, RED],
    [-0.205, 0.985, RED], [-0.19, 0.99, CREAM], [-0.13, 0.984, CREAM],
    [-0.119, 0.98, RED], [-0.01, 0.945, RED], [0.022, 0.903, SHADE],
    [0.064, 0.93, RED], [0.18, 0.932, RED], [0.27, 0.87, RED],
    [0.29, 0.76, SHADE], [0.29, 0, SHADE]
  ], 32), wool);
  scarf.position.y = 6.025;
  scarf.rotation.z = -0.08;
  const scarfTail = new THREE.Group();
  scarfTail.position.set(0.53, 6.08, -0.71);
  scarfTail.rotation.set(0.87, -0.22, 0.27);
  const fold = new THREE.Mesh(profile([
    [-1.35, 0, SHADE], [-1.31, 0.28, RED, 0.085], [-0.87, 0.305, RED, 0.11, 0.055],
    [-0.38, 0.32, RED, 0.12], [-0.21, 0.3, SHADE, 0.16],
    [-0.15, 0.36, RED, 0.27], [0.09, 0.345, RED, 0.26], [0.22, 0, SHADE]
  ], 16), wool);
  const scarfHem = new THREE.Mesh(profile([
    [-1.52, 0, SHADE], [-1.49, 0.29, RED, 0.06], [-1.29, 0.31, RED, 0.08],
    [-1.28, 0.31, CREAM, 0.08], [-1.12, 0.312, CREAM, 0.08],
    [-1.11, 0.312, RED, 0.08], [-1.02, 0.313, RED, 0.08],
    [-1.01, 0.313, GOLD, 0.08], [-0.94, 0.314, GOLD, 0.08],
    [-0.93, 0.314, RED, 0.08], [-0.55, 0.32, RED, 0.09, -0.055],
    [0.012, 0.29, RED, 0.09], [0.1, 0, RED]
  ], 16), wool);
  scarfHem.position.y = -1.23;
  scarfHem.rotation.x = -0.36;
  scarfTail.add(fold, scarfHem);
  scarf.castShadow = fold.castShadow = scarfHem.castShadow = true;
  return { scarf, scarfTail, scarfHem };
}

/** Molded toe and heel, two buckle bands, and a padded boot cuff. The shell and
 * sole share the binding transform even as the ski bends under the foot. */
export function bootGeometry(): THREE.BufferGeometry {
  return profile([
    [0.12, 0, INK], [0.13, 0.27, INK, 0.69, 0.035],
    [0.17, 0.34, INK, 0.74, 0.042], [0.25, 0.35, NAVY, 0.74, 0.043],
    [0.265, 0.35, CREAM, 0.73, 0.043], [0.32, 0.35, CREAM, 0.72, 0.043],
    [0.33, 0.344, BLUE, 0.71, 0.043], [0.445, 0.334, BLUE, 0.675, 0.037],
    [0.54, 0.32, NAVY, 0.51, -0.087], [0.57, 0.335, GOLD, 0.493, -0.1],
    [0.64, 0.332, GOLD, 0.441, -0.13], [0.65, 0.317, NAVY, 0.419, -0.14],
    [0.8, 0.329, BLUE, 0.4, -0.135], [0.815, 0.345, RED, 0.418, -0.135],
    [0.94, 0.35, RED, 0.424, -0.13], [0.95, 0.32, INK, 0.4, -0.13],
    [1.12, 0.33, NAVY, 0.398, -0.126], [1.17, 0, INK, 0, -0.126]
  ], 16);
}

/** Dark domed buttons with a raised rolled rim, pressed into the snow. */
export function createButtons(middle: THREE.Mesh, bottom: THREE.Mesh) {
  const geometry = profile([
    [-0.10, 0, INK], [-0.05, 0.18, INK], [0.016, 0.20, NAVY],
    [0.06, 0.19, BLUE], [0.08, 0.165, BLUE], [0.05, 0.14, INK], [0.065, 0, NAVY]
  ]).rotateX(Math.PI / 2);
  const material = withPrivateThreeRandom(() => new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.56
  }));
  function button(ball: THREE.Mesh, radius: number, y: number) {
    const part = new THREE.Mesh(geometry, material);
    part.position.set(0, y, Math.sqrt(radius ** 2 - y ** 2));
    part.rotation.x = -Math.asin(y / radius);
    ball.add(part);
    return part;
  }
  return { button1: button(middle, 1.5, 0.83), button2: button(middle, 1.5, -0.16), button3: button(bottom, 2, 1.02) };
}

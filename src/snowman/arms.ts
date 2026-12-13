// Two rigid twigs joined at a knotted elbow. The mitten centres are also the
// grips, so the pole cannot drift out of the hand as the shoulders counterturn.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withPrivateThreeRandom } from '../scenery/scenery-rng.js';
import { POLE_LENGTH } from './pole-pose.js';

const BARK = 0x713d26, SCARLET = 0xd82838, IVORY = 0xfff0ce, NAVY = 0x192b46, GOLD = 0xffb33e;
const elbow = new THREE.Vector3(1.05, -0.86, -0.18);
const grip = new THREE.Vector3(0.38, 0.18, 1.36);

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const color = new THREE.Color(hex);
  const count = g.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) color.toArray(colors, 3 * i);
  return g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function twig(start: THREE.Vector3, end: THREE.Vector3, from: number, to: number): THREE.BufferGeometry {
  const axis = end.clone().sub(start);
  const g = new THREE.CylinderGeometry(to, from, axis.length(), 8);
  g.translate(0, axis.length() / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize()));
  return paint(g.translate(start.x, start.y, start.z), BARK);
}

// Only the four merged geometries reach the renderer. Temporary primitives use
// private UUIDs, leaving the same 4 geometries + 1 material + 10 nodes (15
// public UUIDs) as the old six stick meshes, two groups and their resources.
function combine(make: () => THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pieces = withPrivateThreeRandom(make);
  const merged = mergeGeometries(pieces);
  for (const g of pieces) g.dispose();
  if (!merged) throw new Error('Incompatible snowman arm geometry');
  return merged;
}

/** Create both arms from one set of mirrored meshes. Local +Z is downhill. */
export function createSkiArms() {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });
  const knot = new THREE.Vector3(0.55, -0.36, -0.14);
  const upper = combine(() => [
    twig(new THREE.Vector3(), knot, 0.15, 0.115),
    twig(knot, elbow, 0.12, 0.1),
    twig(knot, new THREE.Vector3(0.92, -0.25, -0.33), 0.078, 0.04),
    paint(new THREE.SphereGeometry(0.135, 8, 6).translate(elbow.x, elbow.y, elbow.z), BARK)
  ]);
  const bend = grip.clone().multiplyScalar(0.46);
  bend.x += 0.08;
  const lower = combine(() => [
    twig(new THREE.Vector3(), bend, 0.11, 0.092),
    twig(bend, grip, 0.094, 0.075),
    twig(bend, new THREE.Vector3(0.56, 0.26, 0.83), 0.058, 0.03)
  ]);

  // A rounded thumb wraps around the inward side of the grip. Angle the
  // striped cuff along the last twig so the wool always overlaps the wood.
  function cuff(z: number, width: number, radius: number, color: number) {
    return paint(new THREE.CylinderGeometry(radius, radius, width, 14)
      .rotateX(Math.PI / 2).translate(0, 0, z).rotateY(0.15).rotateX(-0.13), color);
  }
  const mitten = combine(() => [
    paint(new THREE.SphereGeometry(1, 16, 10).scale(0.31, 0.36, 0.39), SCARLET),
    paint(new THREE.SphereGeometry(1, 12, 8).scale(0.155, 0.16, 0.245)
      .rotateY(0.37).translate(-0.26, 0.09, 0.02), SCARLET),
    cuff(-0.36, 0.22, 0.246, NAVY),
    cuff(-0.31, 0.075, 0.252, IVORY),
    cuff(-0.43, 0.045, 0.252, GOLD)
  ]);

  const pole = combine(() => [
    paint(new THREE.CylinderGeometry(0.051, 0.036, POLE_LENGTH, 8)
      .translate(0, -POLE_LENGTH / 2, 0), NAVY),
    paint(new THREE.CylinderGeometry(0.097, 0.085, 0.92, 10).translate(0, -0.01, 0), NAVY),
    paint(new THREE.CylinderGeometry(0.11, 0.11, 0.07, 10).translate(0, 0.48, 0), GOLD),
    paint(new THREE.CylinderGeometry(0.055, 0.05, 0.48, 8).translate(0, -0.75, 0), GOLD),
    paint(new THREE.CylinderGeometry(0.18, 0.21, 0.062, 12).translate(0, 0.24 - POLE_LENGTH, 0), NAVY),
    paint(new THREE.CylinderGeometry(0.053, 0.053, 0.16, 8).translate(0, 0.36 - POLE_LENGTH, 0), GOLD)
  ]);

  function arm(side: 1 | -1) {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 1.32, 4.9, 0);
    shoulder.scale.x = side;
    shoulder.rotation.order = 'YZX';
    const branch = new THREE.Mesh(upper, material);
    const forearm = new THREE.Mesh(lower, material);
    const hand = new THREE.Mesh(mitten, material);
    const shaft = new THREE.Mesh(pole, material);
    branch.castShadow = forearm.castShadow = hand.castShadow = shaft.castShadow = true;
    forearm.position.copy(elbow);
    hand.position.copy(grip);
    shaft.rotation.set(0.8, 0, 0.14);
    shoulder.add(branch, forearm);
    forearm.add(hand);
    hand.add(shaft);
    return { shoulder, forearm, hand, shaft };
  }

  return { leftArm: arm(1), rightArm: arm(-1) };
}

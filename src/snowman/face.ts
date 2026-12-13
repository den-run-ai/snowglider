// Snowman face rig — the static procedural expression geometry (issue #364, PR 1).
//
// Builds the thin silhouette-line mouth, twig eyebrows, frosty cheeks, and eye-highlight dots
// and parents them UNDER the head mesh (like the existing eyes/nose), so the flex
// layer's per-frame head squash/stretch carries them along the moving face surface
// (the same fix the eyes/nose/hat got in issue #337). Every new part joins the
// cosmetic part registry so recordBaseTransforms() snapshots its neutral pose; the
// expression controller (src/snowman-expression.ts, PR 2+) animates these as offsets
// from neutral, exactly like the flex layer animates the balls/head/skis.
//
// PURE GEOMETRY here — no animation, no physics, no RNG. Determinism / perf notes:
//  - The snowman is constructed LAST in scene-setup (after terrain/rocks/trees/
//    scenery), so the THREE UUID draws these meshes make have no downstream seeded
//    consumer — placement is already done. This module adds NO Math.random of its own.
//  - Geometry is SHARED across repeated parts (one joint sphere for all 7 mouth joints,
//    one unit segment cylinder for all 6 line segments, one arched brow, one cheek
//    sphere, one highlight sphere) so the live BufferGeometry count grows by 5, not 19
//    (perf-budget `geometries` is tight).
//  - Both new materials are plain MeshStandardMaterials (colour-only), so they share
//    the existing "plain standard" shader program — +0 compiled programs (the
//    perf-budget `programs` ceiling is tight). The coal beads/brows reuse the caller's
//    shared black material.
//  - Face parts do NOT castShadow (matching the existing eyes/nose): tiny parts on the
//    face self-shadow into noise and would only add shadow-pass draw calls.
//  - Blink/squint is done by the controller SCALING the existing eye meshes, so no
//    eyelid geometry is needed here.
//
// Disposal: every mesh here is reachable via obj.geometry / obj.material under the
// snowman in the scene, so disposeGame's dedup scene-traversal sweep (game/teardown.ts)
// frees each unique geometry/material exactly once at unmount. No explicit teardown.
import * as THREE from 'three';
import {
  MOUTH_JOINT_COUNT, MOUTH_Y, MOUTH_HALF_WIDTH, MOUTH_SMILE_BASE, MOUTH_LINE_R,
  surfaceZ, layoutMouthLine,
} from './mouth-line.js';

/** The animatable face parts, handed back to the model so it can merge them into the
 *  cosmetic part registry. Every value is a renderable Object3D. The pre-existing
 *  `leftEye`/`rightEye` stay in the registry unchanged (the controller squashes them
 *  for blink/squint), and their highlight dots ride under them as `leftPupil`/
 *  `rightPupil`. `mouthBeads` are the 7 line JOINTS the controller reshapes;
 *  `mouthSegments` are the 6 line segments layoutMouthLine refits between them. */
export interface SnowmanFaceParts {
  mouth: THREE.Group;
  mouthBeads: THREE.Mesh<THREE.SphereGeometry, THREE.Material>[];
  mouthSegments: THREE.Mesh<THREE.CylinderGeometry, THREE.Material>[];
  leftBrow: THREE.Mesh<THREE.SphereGeometry, THREE.Material>;
  rightBrow: THREE.Mesh<THREE.SphereGeometry, THREE.Material>;
  leftCheek: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  rightCheek: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  leftPupil: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  rightPupil: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
}

// --- Geometry / layout constants (head-LOCAL space) --------------------------
// The head is a unit sphere (radius 1) centred at the head mesh's local origin; the
// face looks down +z (nose at z=1, eyes at z≈0.8). Every position below is head-local.
// Layout tuning (player feedback): the original face read "scary Halloween / Joker" —
// a wide coal-bead mouth climbing the cheeks and thick tilted brows scowling. The
// pleasant-classic-snowman layout keeps the mouth a NARROW thin silhouette line (well
// inside the eyes; layout constants shared with the controller via mouth-line.ts) and
// short, softly arched brows with a level resting angle.
const BROW_Y = 0.52;                  // brows sit above the eyes (eyes at y≈0.2)
const BROW_X = 0.4;                   // same x as the eyes
const CHEEK_X = 0.59;
const CHEEK_Y = -0.135;

/** One rounded root, two shallow growth rings and a softly blunted tip.
 *  The base tucks into the snow so the nose can pivot at the surface. */
export function createCarrotGeometry(): THREE.LatheGeometry {
  const profile = [
    [-0.09, 0.13], [-0.025, 0.152], [0.034, 0.15],
    [0.09, 0.14], [0.106, 0.137], [0.12, 0.124], [0.134, 0.131], [0.15, 0.128],
    [0.242, 0.105], [0.256, 0.1], [0.27, 0.088], [0.284, 0.093], [0.3, 0.09],
    [0.438, 0.046], [0.49, 0.026], [0.504, 0]
  ] as const;
  return new THREE.LatheGeometry(profile.map(([y, r]) => new THREE.Vector2(r, y)), 16);
}

/**
 * Build the face rig and parent it under `head`. `coalMaterial` is the caller's shared
 * black material (reused for the coal beads and twig brows); `leftEye`/`rightEye` are
 * the existing coal eyes (already parented under `head`) that the highlight dots ride.
 * Returns the animatable parts for the registry.
 */
export function createFace(
  head: THREE.Mesh,
  coalMaterial: THREE.Material,
  leftEye: THREE.Object3D,
  rightEye: THREE.Object3D
): SnowmanFaceParts {
  // Frosty cheek + eye-highlight materials. Plain colour-only MeshStandardMaterials so
  // they share the existing "plain standard" shader program (perf-budget: +0 programs).
  const cheekMaterial = new THREE.MeshStandardMaterial({ color: 0xffbec2, roughness: 0.94, emissive: 0x4d2428 });
  const highlightMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, emissive: 0x7b848e });

  // --- Silhouette-line mouth --------------------------------------------------
  // A thin continuous polyline (player feedback: no visible dots): 7 tiny joint
  // spheres — the control points whose y the expression controller reshapes into
  // smile / flat / frown / O — linked by 6 thin cylinder segments that
  // layoutMouthLine refits to the chords, so bending the line never regenerates
  // geometry. Joints share ONE sphere geometry, segments ONE unit-height cylinder;
  // joint radius == line radius, so joints read as the line's rounded bends.
  const jointGeo = new THREE.SphereGeometry(MOUTH_LINE_R, 12, 8);
  const segGeo = new THREE.CylinderGeometry(MOUTH_LINE_R, MOUTH_LINE_R, 1, 6);
  const mouth = new THREE.Group();
  mouth.position.set(0, MOUTH_Y, 0);
  const mouthBeads: SnowmanFaceParts['mouthBeads'] = [];
  for (let i = 0; i < MOUTH_JOINT_COUNT; i++) {
    // Even spread across [-halfWidth, +halfWidth]; single joint guard avoids /0.
    const t = MOUTH_JOINT_COUNT > 1 ? (i / (MOUTH_JOINT_COUNT - 1)) * 2 - 1 : 0; // -1..1
    const x = t * MOUTH_HALF_WIDTH;
    // Neutral = gentle smile: the ends lift by MOUTH_SMILE_BASE*t². y is mouth-LOCAL
    // (the group already sits at MOUTH_Y), so the joint's head-local latitude is MOUTH_Y+y.
    const y = MOUTH_SMILE_BASE * t * t;
    const z = surfaceZ(x, MOUTH_Y + y);
    const joint = new THREE.Mesh(jointGeo, coalMaterial);
    joint.position.set(x, y, z);
    mouth.add(joint);
    mouthBeads.push(joint);
  }
  const mouthSegments: SnowmanFaceParts['mouthSegments'] = [];
  for (let i = 0; i < MOUTH_JOINT_COUNT - 1; i++) {
    const seg = new THREE.Mesh(segGeo, coalMaterial);
    mouth.add(seg);
    mouthSegments.push(seg);
  }
  layoutMouthLine(mouthBeads, mouthSegments); // bake the neutral line pose
  head.add(mouth);

  // Rounded, tapered brows with a soft arch. Bend local +X up and -Z
  // around the forehead, then rotate the long Y axis onto its horizontal
  // tangent. The expression layer updates that tangent as the brows lift.
  const browGeo = new THREE.SphereGeometry(1, 10, 10);
  const v = browGeo.attributes.position!;
  for (let i = 0; i < v.count; i++) {
    const t = v.getY(i);
    v.setXYZ(i, v.getX(i) * 0.031 + 0.018 - 0.036 * t * t,
      t * 0.156, v.getZ(i) * 0.028 - 0.012 * t * t);
  }
  browGeo.computeVertexNormals();
  function makeBrow(sign: number) {
    const brow = new THREE.Mesh(browGeo, coalMaterial);
    const x = sign * BROW_X;
    const z = surfaceZ(x, BROW_Y, 0);
    brow.position.set(x, BROW_Y, z);
    brow.rotation.set(-Math.asin(BROW_Y), Math.atan2(x, z), Math.PI / 2, 'YXZ');
    return brow;
  }
  const leftBrow = makeBrow(1);
  const rightBrow = makeBrow(-1);
  head.add(leftBrow, rightBrow);

  // Press the blush flat along the local face tangent. A world-aligned
  // oval disappears into the sphere along its inner edge in side views.
  const cheekGeo = new THREE.SphereGeometry(0.15, 14, 10);
  function makeCheek(sign: number) {
    const cheek = new THREE.Mesh(cheekGeo, cheekMaterial);
    const x = sign * CHEEK_X;
    const z = surfaceZ(x, CHEEK_Y, 0);
    cheek.position.set(x, CHEEK_Y, z).multiplyScalar(0.988);
    cheek.rotation.set(-Math.asin(CHEEK_Y), Math.atan2(x, z), 0, 'YXZ');
    cheek.scale.set(1, 0.58, 0.29);
    return cheek;
  }
  const leftCheek = makeCheek(1);
  const rightCheek = makeCheek(-1);
  head.add(leftCheek);
  head.add(rightCheek);

  // --- Eye-highlight dots ---------------------------------------------------
  // Tiny white dots parented UNDER each coal eye (eye-local space) so they ride the
  // eye's squash/blink; the controller can also shift them a touch toward a turn/hazard.
  const pupilGeo = new THREE.SphereGeometry(0.049, 10, 8);
  function makePupil() {
    const pupil = new THREE.Mesh(pupilGeo, highlightMaterial);
    pupil.position.set(-0.018, 0.053, 0.135);
    pupil.scale.z = 0.78;
    return pupil;
  }
  const leftPupil = makePupil();
  const rightPupil = makePupil();
  leftEye.add(leftPupil);
  rightEye.add(rightPupil);

  return { mouth, mouthBeads, mouthSegments, leftBrow, rightBrow, leftCheek, rightCheek, leftPupil, rightPupil };
}

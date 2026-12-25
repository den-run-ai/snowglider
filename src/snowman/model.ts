// Snowman geometry/model construction.
import * as THREE from 'three';
import { setSnowmanUserData, type BaseTransform, type SnowmanUserData } from './user-data.js';
import { getSnowmanSnowMaterial } from './snow-material.js';
import { applyOutfit, createHat, createScarf, createButtons } from './outfit.js';
import { createSkis } from './ski.js';
import { createSkiArms } from './arms.js';
import { createCarrotGeometry, createFace } from './face.js';
import { withPrivateThreeRandom } from '../scenery/scenery-rng.js';
import type { Outfit } from '../wardrobe.js';

// The shaped skis (issue #189) — geometry, loft builder, and per-tier top-sheet
// colours — live in ./ski.ts. SKI_TOP_SHEET is re-exported here so existing importers
// of './model.js' (index.ts, the snow-palette tests) keep resolving it unchanged.
export { SKI_TOP_SHEET } from './ski.js';

/** Cosmetic options for createSnowman. Everything defaults to the shipped look. */
export interface SnowmanModelOptions {
  /** Ski top-sheet colour (default: the blue-tier red, SKI_TOP_SHEET.blue). */
  skiTopSheet?: number;
  /** What he wears (default: the outfit he starts with). See src/wardrobe.ts. */
  outfit?: Readonly<Outfit>;
}

// --- Junction-crease shading (completion-plan PR-V4, the last #17 item) -----
// The ring where two snowballs meet is the snowman's "cavity" (cf. the terrain
// cavity/AO vertex term in mountains/snow-surface.ts): real stacked snow reads a
// faint cool shadow in that crease, while a bare white-on-white seam reads plastic.
// Bake the tint into each sphere's vertex colours (the shared snow material has
// `vertexColors` on) — full strength at/beyond the crease latitude (most of that cap
// is hidden inside the neighbouring ball anyway; the visible fringe gets the fade),
// feathering back to plain white over CREASE_FEATHER of latitude.
const CREASE_TINT = { r: 0.86, g: 0.9, b: 0.95 }; // faint cool powder-shadow hue
const CREASE_FEATHER = 0.25;                       // latitude span of the fade

const clamp01 = (t: number): number => Math.max(0, Math.min(1, t));
const smooth01 = (t: number): number => { const c = clamp01(t); return c * c * (3 - 2 * c); };

/** Bake the crease tint into a body sphere's vertex colours. `top`/`bottom` are the
 *  normalized crease latitudes (localY / radius, -1..1) where this ball meets its
 *  neighbour — derived from the sphere-sphere intersection of the shipped layout. */
function bakeJunctionTint(
  geo: THREE.SphereGeometry,
  radius: number,
  creases: { top?: number; bottom?: number }
): void {
  const pos = geo.attributes.position!;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const ny = pos.getY(i) / radius; // -1 (bottom pole) .. 1 (top pole)
    let k = 0;
    if (creases.top !== undefined) {
      k = Math.max(k, smooth01((ny - (creases.top - CREASE_FEATHER)) / CREASE_FEATHER));
    }
    if (creases.bottom !== undefined) {
      k = Math.max(k, smooth01(((creases.bottom + CREASE_FEATHER) - ny) / CREASE_FEATHER));
    }
    colors[i * 3] = 1 - k * (1 - CREASE_TINT.r);
    colors[i * 3 + 1] = 1 - k * (1 - CREASE_TINT.g);
    colors[i * 3 + 2] = 1 - k * (1 - CREASE_TINT.b);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

// Create Snowman (Three Spheres)
export function createSnowman(scene: THREE.Scene, opts: SnowmanModelOptions = {}) {
  const group = new THREE.Group();
  // Shared snowman/debris snow material (PR-V4): the same albedo/normal generators as
  // the terrain snow, so the player stops reading as plastic against the slope. One
  // module-level instance shared with the crash debris — see snow-material.ts for the
  // ownership/teardown contract.
  const snowMaterial = getSnowmanSnowMaterial();
  const blackMaterial = new THREE.MeshStandardMaterial({ color: 0x253348, roughness: 0.45 });
  const carrotMaterial = new THREE.MeshStandardMaterial({ color: 0xff8723, emissive: 0x591a00, roughness: 0.73 });
  // Crease latitudes from the shipped layout (centres y=2/4.5/7, radii 2/1.5/1):
  // bottom↔middle intersect at world y=3.6 (bottom ny=0.8, middle ny=-0.6);
  // middle↔head are tangent at world y=6.0 (middle ny=1.0, head ny=-1.0).

  // Bottom sphere
  const bottomGeo = new THREE.SphereGeometry(2, 24, 24);
  bakeJunctionTint(bottomGeo, 2, { top: 0.8 });
  const bottom = new THREE.Mesh(bottomGeo, snowMaterial);
  bottom.position.y = 2;
  bottom.castShadow = true;
  bottom.receiveShadow = true;
  group.add(bottom);

  // Middle sphere
  const middleGeo = new THREE.SphereGeometry(1.5, 24, 24);
  bakeJunctionTint(middleGeo, 1.5, { top: 1.0, bottom: -0.6 });
  const middle = new THREE.Mesh(middleGeo, snowMaterial);
  middle.position.y = 4.5;
  middle.castShadow = true;
  middle.receiveShadow = true;
  group.add(middle);

  // Head sphere
  const headGeo = new THREE.SphereGeometry(1, 24, 24);
  bakeJunctionTint(headGeo, 1, { bottom: -1.0 });
  const head = new THREE.Mesh(headGeo, snowMaterial);
  head.position.y = 7.0; // Lowered head to sit on middle sphere (4.5 + 1.5 + 1.0)
  head.castShadow = true;
  head.receiveShadow = true;
  group.add(head);
  
  // Oval coal eyes. Bake the mirrored cant into the geometry so a blink
  // always closes along the face's vertical axis.
  function makeEye(side: number) {
    const geo = new THREE.SphereGeometry(0.166, 16, 12);
    geo.scale(1, 1.13, 1).rotateZ(side * 0.12);
    const eye = new THREE.Mesh(geo, blackMaterial);
    eye.position.set(side * 0.4, 7.2, 0.8);
    group.add(eye);
    return eye;
  }
  const leftEye = makeEye(1);
  const rightEye = makeEye(-1);

  // Pivot at the root of the carrot, just where it emerges from the snow.
  const nose = new THREE.Mesh(createCarrotGeometry(), carrotMaterial);
  nose.position.set(0, 7, 1);
  nose.rotation.x = Math.PI / 2 - 0.10; // a slight upturn keeps the smile visible from above
  group.add(nose);

  // Fit the buttons to the sphere surface before any squash or bend (#337).
  const { button1, button2, button3 } = createButtons(middle, bottom);

  const { leftArm, rightArm } = createSkiArms();
  const leftArmGroup = leftArm.shoulder, rightArmGroup = rightArm.shoulder;

  const { hatBase, hatTop } = createHat();

  // --- Shaped skis (issue #189) ---------------------------------------------
  // The lofted ski geometry (sidecut + shovel + tail-kick, steel edges, binding) lives
  // in ./ski.ts. createSkis() parents the two ski root GROUPS under `group`; pose.ts
  // owns each root transform (snowplow wedge / parallel edge+draw) and the flex layer
  // bends the returned tip/tail arms (wired into the part registry below).
  const { left, right } = createSkis(group, opts.skiTopSheet);
  const leftSki = left.root, rightSki = right.root;

  const { scarf, scarfTail, scarfHem } = createScarf();

  // --- Head cluster (issue #53) ---------------------------------------------
  // Parent the head sphere AND its accessories (eyes, nose, hat) into one
  // neck-pivoted group so the flexibility/jiggle layer (src/snowman-flex.ts) can
  // bob/lean the whole face + hat together instead of sliding the accessories off a
  // bare head mesh. Re-basing each child's y by NECK_Y keeps world positions
  // identical at rest, so this is purely structural — no visual or physics change.
  // The shatter animation detaches this whole cluster as one piece.
  const NECK_Y = 6.0; // top of the middle sphere / base of the head — a natural pivot
  const headGroup = new THREE.Group();
  headGroup.position.set(0, NECK_Y, 0);
  head.position.y -= NECK_Y;     // head into headGroup-local space (identical world y)
  headGroup.add(head);           // Object3D.add() reparents from `group`
  // Glue the face + hat to the head MESH (not just the cluster). headGroup carries the
  // whole face when the flex layer BOBS/LEANS it, but the layer also SQUASH-STRETCHES
  // the `head` mesh itself every frame (head is one of the three breathing balls). As
  // siblings of `head` the eyes/nose/hat ignored that scale and detached from the
  // moving head surface, the same defect as the buttons (issue #337). Nesting them
  // under `head` makes them ride (and gently deform with) the head. Positions rebase
  // into head-local so world placement is byte-identical at rest.
  for (const part of [leftEye, rightEye, nose, hatBase, hatTop]) {
    part.position.y -= NECK_Y;         // group -> headGroup-local (identical world y)
    part.position.sub(head.position);  // headGroup-local -> head-local
    head.add(part);                    // Object3D.add() reparents onto the head mesh
  }
  group.add(headGroup);

  // --- Face rig (issue #364) -------------------------------------------------
  // Build the coal-bead mouth, twig brows, frosty cheeks, and eye-highlight dots and
  // parent them under `head` (the eyes are already there after the reparenting above),
  // so the flex/expression layers carry them along the squashing head surface. Purely
  // cosmetic geometry; the expression controller animates these as offsets from neutral.
  const face = createFace(head, blackMaterial, leftEye, rightEye);

  // Articulate about the soles, waist and neck. Only the snowballs deform.
  // A compressed lower ball moves the waist down without squashing all its
  // descendants. Each shoulder can swing independently of the turning chest.
  // Use a private stream for new THREE UUIDs to preserve seeded world draws.
  const { hips, torso, neck } = withPrivateThreeRandom(() => ({
    hips: new THREE.Group(), torso: new THREE.Group(), neck: new THREE.Group()
  }));
  const waistY = 3.5;
  torso.position.y = waistY;
  neck.position.y = NECK_Y - waistY;
  for (const part of [middle, leftArmGroup, rightArmGroup]) {
    part.position.y -= waistY;
    torso.add(part);
  }
  for (const part of [headGroup, scarf, scarfTail]) {
    part.position.y -= NECK_Y;
    neck.add(part);
  }
  torso.add(neck);
  hips.add(bottom, torso);
  group.add(hips);

  // --- Cosmetic part registries (issue #53) ---------------------------------
  // FLEX registry: fine-grained animatable refs read by src/snowman-flex.ts. Every
  // value is a renderable Object3D; headGroup is the neck-pivoted cluster above.
  const parts = {
    hips, torso, neck, bottom, middle,
    headGroup, head,
    leftEye, rightEye, nose,
    button1, button2, button3,
    leftArmGroup, rightArmGroup,
    leftForearm: leftArm.forearm, rightForearm: rightArm.forearm,
    leftMitten: leftArm.hand, rightMitten: rightArm.hand,
    leftPole: leftArm.shaft, rightPole: rightArm.shaft,
    hatBase, hatTop,
    scarf, scarfTail, scarfHem,
    // Ski flex arms (issue #189): the only ski transforms the flex layer writes
    // (rotation.x bend). The ski ROOTS (leftSki/rightSki) stay off the registry so
    // pose.ts keeps sole ownership of the wedge/edge/draw transform.
    leftSkiTip: left.tipArm, leftSkiTail: left.tailArm,
    rightSkiTip: right.tipArm, rightSkiTail: right.tailArm,
    // Face rig (issue #364): the silhouette-line mouth (group + 7 joints + 6 line
    // segments), twig brows, frosty cheeks, and eye-highlight dots. Animated by
    // src/snowman-expression.ts (the segments are refit between the joints each frame).
    mouth: face.mouth,
    mouthBead0: face.mouthBeads[0]!, mouthBead1: face.mouthBeads[1]!, mouthBead2: face.mouthBeads[2]!,
    mouthBead3: face.mouthBeads[3]!, mouthBead4: face.mouthBeads[4]!, mouthBead5: face.mouthBeads[5]!,
    mouthBead6: face.mouthBeads[6]!,
    mouthSeg0: face.mouthSegments[0]!, mouthSeg1: face.mouthSegments[1]!, mouthSeg2: face.mouthSegments[2]!,
    mouthSeg3: face.mouthSegments[3]!, mouthSeg4: face.mouthSegments[4]!, mouthSeg5: face.mouthSegments[5]!,
    leftBrow: face.leftBrow, rightBrow: face.rightBrow,
    leftCheek: face.leftCheek, rightCheek: face.rightCheek,
    leftPupil: face.leftPupil, rightPupil: face.rightPupil
  };
  // Disjoint rigid clusters for a wipeout. Buttons already belong to the two
  // lower snowballs. The face and hat ride with the head, poles with the arms.
  const shatterRoots = [
    bottom, middle, headGroup,
    leftArmGroup, rightArmGroup,
    leftSki, rightSki,
    scarf, scarfTail
  ];
  // --- Freestyle flip pivot (jump-system completion JP-5, plan §6.1) ----------
  // The group root's origin sits at the SKI BASE (spheres at y = 2 / 4.5 / 7), so a
  // flip applied to the root orbits the feet — visually wrong (a somersault rotates
  // about the body's center of mass). Interpose one child group at the mass-weighted
  // center (radii 2 / 1.5 / 1 ⇒ masses ∝ 8 / 3.375 / 1 ⇒ COM ≈ y 3.1) holding EVERY
  // part (skis included — the whole snowman flips). Two independent frames at
  // the soles let the torso tuck and bank while the skis follow the snow plane.
  // The root keeps position/yaw so camera tracking stays steady. The userData
  // part/shatter registries keep their references (debris resolves world transforms
  // via getWorldPosition), and partBaseTransforms below is recorded AFTER the
  // restructure so the flex layer's neutral bases match the new locals.
  const COM_Y = 3.1;
  const flipPivot = new THREE.Group();
  flipPivot.position.y = COM_Y;
  const { bodyPose, skiFrame } = withPrivateThreeRandom(() => ({
    bodyPose: new THREE.Group(), skiFrame: new THREE.Group()
  }));
  bodyPose.position.y = skiFrame.position.y = -COM_Y;
  for (const child of [...group.children]) {
    const frame = child === leftSki || child === rightSki ? skiFrame : bodyPose;
    frame.add(child);
  }
  flipPivot.add(bodyPose, skiFrame);
  group.add(flipPivot);

  // Neutral local transforms, kept OFF the registries so a generic loop over .parts
  // / .shatterRoots only ever sees renderable Object3Ds. Keyed by the same names so
  // the flex layer can pair part <-> base and restore exactly on reset.
  // Retain the concrete model-part types for callers, together with the shared
  // optional physics fields. The checked bag is published only when complete.
  const modelData = {
    leftSki, rightSki,
    leftSkiBaseX: leftSki.position.x, rightSkiBaseX: rightSki.position.x,
    parts, shatterRoots, flipPivot, bodyPose, skiFrame,
    partBaseTransforms: recordBaseTransforms(parts)
  };
  const userData: SnowmanUserData & typeof modelData = modelData;
  const snowman = setSnowmanUserData(group, userData);
  // Dress him once the registries exist, so the pieces go through the same
  // registered meshes the animation layers use. The starting outfit is a no-op.
  if (opts.outfit) applyOutfit(snowman, opts.outfit);

  scene.add(group);
  return snowman;
}

/** Snapshot each part's neutral local position/scale/rotation so the cosmetic flex
 *  layer can animate as offsets from neutral and restore exactly on reset. Stored as
 *  plain numbers (not Vector3/Euler) so the baseline survives independent of the live
 *  object's later mutation. */
function recordBaseTransforms(parts: Record<string, THREE.Object3D>): Record<string, BaseTransform> {
  const out: Record<string, BaseTransform> = {};
  for (const [key, p] of Object.entries(parts)) {
    out[key] = {
      position: { x: p.position.x, y: p.position.y, z: p.position.z },
      scale: { x: p.scale.x, y: p.scale.y, z: p.scale.z },
      rotation: { x: p.rotation.x, y: p.rotation.y, z: p.rotation.z }
    };
  }
  return out;
}

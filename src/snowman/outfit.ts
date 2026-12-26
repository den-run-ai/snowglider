// Small solids with painted bands. One indexed draw per moving piece, no
// textures or model downloads. Profiles run bottom to top around local Y.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withPrivateThreeRandom } from '../scenery/scenery-rng.js';
import { DEFAULT_OUTFIT, type Outfit } from '../wardrobe.js';

const NAVY = 0x192b46, BLUE = 0x34547a, INK = 0x101b30;
const RED = 0xf32b3e, SHADE = 0xab1326, CREAM = 0xfff0ce, GOLD = 0xffb33e;
// Earned pieces (src/wardrobe.ts). The starting outfit uses only the colours above.
const TEAL = 0x1c8f8b, DEEP_TEAL = 0x136462, MINT = 0x4fbcae;
const HONEY = 0xffd772, BRASS = 0xc77a16, OATMEAL = 0xdcc9a2, ORANGE = 0xff8a2a;

type Ring = readonly [height: number, radius: number, color: number, depth?: number, z?: number];

/** `rib` pushes alternate sides in and out by that fraction, for knitted ribs. */
function profile(rings: readonly Ring[], sides = 24, rib = 0): THREE.BufferGeometry {
  const xyz: number[] = [], colors: number[] = [], index: number[] = [];
  const tint = new THREE.Color();
  let previousRadius = 0;
  for (const [y, rx, color, rz = rx, z = 0] of rings) {
    const start = xyz.length / 3;
    tint.setHex(color);
    for (let i = 0; i < sides; i++) {
      const angle = 2 * Math.PI * i / sides;
      const knit = rib ? 1 + (i % 2 ? rib : -rib) : 1;
      xyz.push(rx * knit * Math.sin(angle), y, z + rz * knit * Math.cos(angle));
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

// --- Hats -------------------------------------------------------------------
// Both hats are built in the same two head-local frames: `hatBase` at the brim
// and `hatTop` 0.55 above it. The expression layer bounces and tilts those two
// meshes from their recorded neutral transforms, so a different hat swaps the
// geometry on them and never moves or replaces the meshes.
const BRIM: readonly Ring[] = [
  [-0.14, 0, INK], [-0.13, 0.59, INK], [-0.09, 0.93, NAVY],
  [-0.04, 1.02, BLUE], [0.025, 1.03, BLUE], [0.072, 0.99, NAVY],
  [0.085, 0.92, NAVY], [0.058, 0.55, INK], [0.05, 0, INK]
];
const CROWN: readonly Ring[] = [
  [-0.58, 0, INK], [-0.55, 0.63, INK], [-0.48, 0.64, SHADE],
  [-0.46, 0.65, RED], [-0.31, 0.63, RED], [-0.30, 0.63, GOLD],
  [-0.257, 0.625, GOLD], [-0.25, 0.607, INK], [-0.12, 0.60, NAVY],
  [0.31, 0.659, NAVY], [0.38, 0.654, BLUE], [0.42, 0.60, NAVY],
  [0.425, 0.53, NAVY], [0.405, 0, INK]
];
// The ribbon, proud of the felt and gold from edge to edge.
const GOLD_CROWN: readonly Ring[] = [
  [-0.58, 0, INK], [-0.55, 0.63, INK], [-0.49, 0.64, BRASS],
  [-0.47, 0.668, GOLD], [-0.405, 0.672, GOLD], [-0.40, 0.672, HONEY],
  [-0.345, 0.672, HONEY], [-0.34, 0.672, GOLD], [-0.275, 0.668, GOLD],
  [-0.257, 0.64, BRASS], [-0.25, 0.607, INK], ...CROWN.slice(8)
];
// A ribbed turn-up that sits above the brows, and a knitted dome with one
// stripe above it where the top hat carries its ribbon.
const CUFF: readonly Ring[] = [
  [-0.30, 0.79, OATMEAL], [-0.305, 0.87, OATMEAL], [-0.26, 0.925, CREAM],
  [-0.15, 0.945, CREAM], [-0.05, 0.925, CREAM], [-0.005, 0.87, OATMEAL],
  [0.0, 0.78, OATMEAL]
];
function dome(stripe: readonly Ring[]): readonly Ring[] {
  return [
    [-0.57, 0.78, DEEP_TEAL], [-0.535, 0.855, TEAL], ...stripe,
    [-0.33, 0.85, TEAL], [-0.20, 0.79, TEAL], [-0.07, 0.68, MINT],
    [0.03, 0.54, TEAL], [0.105, 0.36, TEAL], [0.15, 0.17, DEEP_TEAL], [0.16, 0, DEEP_TEAL]
  ];
}
const DOME = dome([
  [-0.515, 0.862, TEAL], [-0.51, 0.866, RED], [-0.425, 0.866, RED],
  [-0.42, 0.866, GOLD], [-0.385, 0.864, GOLD], [-0.38, 0.86, TEAL]
]);
const GOLD_DOME = dome([
  [-0.515, 0.862, TEAL], [-0.51, 0.872, GOLD], [-0.47, 0.874, GOLD],
  [-0.465, 0.874, HONEY], [-0.425, 0.874, HONEY], [-0.42, 0.874, GOLD],
  [-0.385, 0.872, GOLD], [-0.38, 0.86, TEAL]
]);
const POM_Y = 0.33, POM_RADIUS = 0.25;

function brimGeometry(hat: Outfit['hat']): THREE.BufferGeometry {
  return hat === 'bobble' ? profile(CUFF, 36, 0.016) : profile(BRIM, 36);
}

function crownGeometry(hat: Outfit['hat'], band: Outfit['band']): THREE.BufferGeometry {
  if (hat === 'bobble') return profile(band === 'gold' ? GOLD_DOME : DOME, 36, 0.011);
  return profile(band === 'gold' ? GOLD_CROWN : CROWN, 36);
}

/** A tufted ball: alternate rings and sides stand proud, so it reads as yarn. */
function pomGeometry(): THREE.BufferGeometry {
  const rings: Ring[] = [];
  const steps = 9;
  for (let i = 0; i <= steps; i++) {
    const angle = Math.PI * (1 - i / steps);
    const tuft = i % 2 ? 1.07 : 0.95;
    rings.push([POM_RADIUS * Math.cos(angle), i % steps ? POM_RADIUS * Math.sin(angle) * tuft : 0,
      i < 3 ? OATMEAL : CREAM]);
  }
  return profile(rings, 14, 0.07);
}

/** Flared felt crown, ribbon and rolled brim. Both anchors stay head-local. */
export function createHat() {
  const felt = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86 });
  const hatBase = new THREE.Mesh(brimGeometry('classic'), felt);
  const hatTop = new THREE.Mesh(crownGeometry('classic', 'classic'), felt);
  hatBase.position.y = 7.9;
  hatTop.position.y = 8.45;
  hatBase.castShadow = hatTop.castShadow = true;
  return { hatBase, hatTop };
}

// --- Goggles ------------------------------------------------------------------
// Pushed up onto the hat so the eyes and brows stay free to act: round the crown
// of the top hat, clear of its ribbon, or round the cuff of the bobble hat. The
// strap takes colours that show against that hat, and a brass buckle marks it
// from behind, where the Follow camera sits. One merged draw.
const RIM = 0xfff6e0, LENS_LOW = 0xff7b2e, LENS_HIGH = 0xffd35e, GLINT = 0xfff3c4;
const GOGGLE_FIT = {
  classic: { y: 0.52, radius: 0.613, spread: 0.37, strap: CREAM, stripe: BLUE },
  bobble: { y: -0.125, radius: 0.952, spread: 0.265, strap: NAVY, stripe: ORANGE }
} as const;

function lensGeometry(): THREE.BufferGeometry {
  const sides = 16;
  // Built facing local +Y, then stood up to face +Z. Depth becomes height.
  const g = profile([
    [-0.05, 0, RIM], [-0.05, 0.24, RIM, 0.205], [0.035, 0.25, RIM, 0.215],
    [0.06, 0.218, RIM, 0.184], [0.058, 0.193, LENS_LOW, 0.16],
    [0.088, 0.125, LENS_LOW, 0.1], [0.1, 0, LENS_LOW]
  ], sides).rotateX(Math.PI / 2);
  // Tint the glass from a warm base to a bright top edge, with one glint.
  const position = g.getAttribute('position'), color = g.getAttribute('color');
  const low = new THREE.Color(LENS_LOW), high = new THREE.Color(LENS_HIGH), tint = new THREE.Color();
  for (let i = 4 * sides; i < position.count; i++) {
    const t = Math.max(0, Math.min(1, 0.5 + position.getY(i) / 0.32));
    tint.copy(low).lerp(high, t);
    if (position.getX(i) < -0.04 && position.getY(i) > 0.05) tint.setHex(GLINT);
    color.setXYZ(i, tint.r, tint.g, tint.b);
  }
  return g;
}

function gogglesGeometry(hat: Outfit['hat']): THREE.BufferGeometry {
  const fit = GOGGLE_FIT[hat];
  const r = fit.radius;
  const pieces = [
    profile([
      [fit.y - 0.075, r, fit.strap], [fit.y - 0.07, r + 0.03, fit.strap],
      [fit.y - 0.024, r + 0.034, fit.strap], [fit.y - 0.02, r + 0.036, fit.stripe],
      [fit.y + 0.02, r + 0.036, fit.stripe], [fit.y + 0.024, r + 0.034, fit.strap],
      [fit.y + 0.07, r + 0.03, fit.strap], [fit.y + 0.075, r, fit.strap]
    ], 36),
    lensGeometry().translate(0, fit.y, r + 0.035).rotateY(fit.spread),
    lensGeometry().translate(0, fit.y, r + 0.035).rotateY(-fit.spread),
    // A four-sided solid is a flat buckle once it is turned to face backwards.
    profile([
      [0, 0, BRASS], [0, 0.13, BRASS], [0.05, 0.13, HONEY],
      [0.062, 0.085, GOLD], [0.062, 0, GOLD]
    ], 4).rotateY(Math.PI / 4).rotateX(-Math.PI / 2).translate(0, fit.y, -(r + 0.02))
  ];
  const merged = mergeGeometries(pieces);
  for (const piece of pieces) piece.dispose();
  if (!merged) throw new Error('Incompatible goggles geometry');
  return merged;
}

// --- Scarf ------------------------------------------------------------------
const WRAP: readonly Ring[] = [
  [-0.32, 0, SHADE], [-0.32, 0.8, SHADE], [-0.265, 0.96, RED],
  [-0.205, 0.985, RED], [-0.19, 0.99, CREAM], [-0.13, 0.984, CREAM],
  [-0.119, 0.98, RED], [-0.01, 0.945, RED], [0.022, 0.903, SHADE],
  [0.064, 0.93, RED], [0.18, 0.932, RED], [0.27, 0.87, RED],
  [0.29, 0.76, SHADE], [0.29, 0, SHADE]
];
const FOLD: readonly Ring[] = [
  [-1.35, 0, SHADE], [-1.31, 0.28, RED, 0.085], [-0.87, 0.305, RED, 0.11, 0.055],
  [-0.38, 0.32, RED, 0.12], [-0.21, 0.3, SHADE, 0.16],
  [-0.15, 0.36, RED, 0.27], [0.09, 0.345, RED, 0.26], [0.22, 0, SHADE]
];
const HEM: readonly Ring[] = [
  [-1.52, 0, SHADE], [-1.49, 0.29, RED, 0.06], [-1.29, 0.31, RED, 0.08],
  [-1.28, 0.31, CREAM, 0.08], [-1.12, 0.312, CREAM, 0.08],
  [-1.11, 0.312, RED, 0.08], [-1.02, 0.313, RED, 0.08],
  [-1.01, 0.313, GOLD, 0.08], [-0.94, 0.314, GOLD, 0.08],
  [-0.93, 0.314, RED, 0.08], [-0.55, 0.32, RED, 0.09, -0.055],
  [0.012, 0.29, RED, 0.09], [0.1, 0, RED]
];
// Seven stripes, one for each day of the streak that earns the scarf.
const STRIPES = [RED, ORANGE, GOLD, CREAM, MINT, TEAL, BLUE] as const;

/** Repaint a solid in equal bands along its length, keeping its shape and the
 * darker creases. Each colour change gets its own pair of rings, so it is crisp. */
function striped(rings: readonly Ring[], width: number, start: number): Ring[] {
  const dark = new THREE.Color();
  function paint(y: number, crease: boolean): number {
    const band = Math.floor((y - start) / width);
    const hex = STRIPES[((band % STRIPES.length) + STRIPES.length) % STRIPES.length]!;
    return crease ? dark.setHex(hex).multiplyScalar(0.68).getHex() : hex;
  }
  const out: Ring[] = [];
  rings.forEach((ring, i) => {
    const [y, radius, color, depth = radius, z = 0] = ring;
    const previous = rings[i - 1];
    if (previous && y - previous[0] > 1e-6) {
      const [y0, r0, , d0 = r0, z0 = 0] = previous;
      for (let band = Math.floor((y0 - start) / width) + 1; start + band * width < y - 1e-4; band++) {
        const edge = start + band * width;
        if (edge - y0 < 1e-4) continue;
        const t = (edge - y0) / (y - y0);
        const at = [r0 + (radius - r0) * t, d0 + (depth - d0) * t, z0 + (z - z0) * t] as const;
        out.push([edge - 0.004, at[0], paint(edge - width / 2, false), at[1], at[2]],
          [edge + 0.004, at[0], paint(edge + width / 2, false), at[1], at[2]]);
      }
    }
    out.push([y, radius, paint(y, color === SHADE), depth, z]);
  });
  return out;
}

function scarfGeometries(scarf: Outfit['scarf']) {
  if (scarf === 'striped') {
    return {
      wrap: profile(striped(WRAP, 0.125, -0.335), 32),
      fold: profile(striped(FOLD, 0.2, -1.35), 16),
      hem: profile(striped(HEM, 0.2, -1.47), 16)
    };
  }
  return { wrap: profile(WRAP, 32), fold: profile(FOLD, 16), hem: profile(HEM, 16) };
}

/** The knot sits to one side at the back so the tail is visible from Follow.
 * The two overlapping lengths of cloth pivot separately, including the hem. */
export function createScarf() {
  const wool = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  const scarf = new THREE.Mesh(profile(WRAP, 32), wool);
  scarf.position.y = 6.025;
  scarf.rotation.z = -0.08;
  const scarfTail = new THREE.Group();
  scarfTail.position.set(0.53, 6.08, -0.71);
  scarfTail.rotation.set(0.87, -0.22, 0.27);
  const fold = new THREE.Mesh(profile(FOLD, 16), wool);
  const scarfHem = new THREE.Mesh(profile(HEM, 16), wool);
  scarfHem.position.y = -1.23;
  scarfHem.rotation.x = -0.36;
  scarfTail.add(fold, scarfHem);
  scarf.castShadow = fold.castShadow = scarfHem.castShadow = true;
  return { scarf, scarfTail, scarfHem };
}

// --- Wearing an outfit ----------------------------------------------------------
interface Worn {
  outfit: Outfit;
  pom: THREE.Mesh | null;
  goggles: THREE.Mesh | null;
}
// Keyed by the snowman, off userData: nothing here is physics or pose state.
const wearers = new WeakMap<object, Worn>();

function isMesh(part: unknown): part is THREE.Mesh {
  return part instanceof THREE.Mesh;
}

/** Replace a mesh's geometry and free the old one. The name ("hat:bobble")
 * says which piece it is, for the debugger and the browser tests. */
function swap(mesh: THREE.Mesh, geometry: THREE.BufferGeometry, piece = ''): void {
  const old = mesh.geometry;
  geometry.name = piece;
  mesh.geometry = geometry;
  old.dispose();
}

function discard(mesh: THREE.Mesh | null, material: boolean): void {
  if (!mesh) return;
  mesh.removeFromParent();
  mesh.geometry.dispose();
  if (material) (mesh.material as THREE.Material).dispose();
}

/** The outfit a snowman wears now. A snowman never dressed wears the starting one. */
export function getOutfit(snowman: object): Outfit {
  return { ...(wearers.get(snowman)?.outfit ?? DEFAULT_OUTFIT) };
}

/**
 * Dress a snowman built by createSnowman. Cosmetic only: it swaps geometry on
 * the hat and scarf meshes the model registered, and hangs the pom-pom and the
 * goggles under the hat so they bounce, tilt and break apart with the head.
 *
 * Geometry that is replaced is disposed here, so call it only while no crash
 * debris is on screen: fragments borrow the snowman's geometry. A run reset
 * clears the debris first. New THREE objects take private UUIDs, so dressing
 * him mid-session leaves any seeded Math.random stream untouched.
 *
 * Returns whether anything changed.
 */
export function applyOutfit(snowman: THREE.Object3D, outfit: Readonly<Outfit>): boolean {
  const parts = (snowman?.userData as { parts?: Record<string, unknown> } | undefined)?.parts;
  const hatBase = parts?.hatBase, hatTop = parts?.hatTop, wrap = parts?.scarf, hem = parts?.scarfHem;
  const tail = parts?.scarfTail;
  const fold = tail instanceof THREE.Object3D ? tail.children.find(part => part !== hem && isMesh(part)) : null;
  if (!isMesh(hatBase) || !isMesh(hatTop) || !isMesh(wrap) || !isMesh(hem) || !isMesh(fold)) return false;

  const worn = wearers.get(snowman) ?? { outfit: { ...DEFAULT_OUTFIT }, pom: null, goggles: null };
  const was = worn.outfit;
  const next: Outfit = {
    hat: outfit.hat === 'bobble' ? 'bobble' : 'classic',
    band: outfit.band === 'gold' ? 'gold' : 'classic',
    eyewear: outfit.eyewear === 'goggles' ? 'goggles' : 'none',
    scarf: outfit.scarf === 'striped' ? 'striped' : 'classic'
  };
  const newHat = next.hat !== was.hat;
  const newGoggles = newHat || next.eyewear !== was.eyewear;
  if (!newGoggles && next.band === was.band && next.scarf === was.scarf) return false;

  withPrivateThreeRandom(() => {
    if (newHat) {
      swap(hatBase, brimGeometry(next.hat), `hat:${next.hat}`);
      discard(worn.pom, false);
      worn.pom = null;
      if (next.hat === 'bobble') {
        worn.pom = new THREE.Mesh(pomGeometry(), hatTop.material);
        worn.pom.name = 'hatPom';
        worn.pom.position.y = POM_Y;
        worn.pom.castShadow = true;
        hatTop.add(worn.pom);
      }
    }
    if (newHat || next.band !== was.band) swap(hatTop, crownGeometry(next.hat, next.band), `band:${next.band}`);
    if (newGoggles) {
      discard(worn.goggles, true);
      worn.goggles = null;
      if (next.eyewear === 'goggles') {
        // Roughness is a uniform, so the glossy glass shares the felt's program.
        worn.goggles = new THREE.Mesh(gogglesGeometry(next.hat),
          new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34 }));
        worn.goggles.name = 'goggles';
        hatBase.add(worn.goggles);
      }
    }
    if (next.scarf !== was.scarf) {
      const cloth = scarfGeometries(next.scarf);
      swap(wrap, cloth.wrap, `scarf:${next.scarf}`);
      swap(fold, cloth.fold);
      swap(hem, cloth.hem);
    }
  });
  worn.outfit = next;
  wearers.set(snowman, worn);
  return true;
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

// @ts-check
// Headless coverage for the obstacle contact-shadow decals (issue #17).
//
// addContactShadows places one soft AO blob under each tree + large rock as a single
// InstancedMesh, so hazards read as grounded against the bright snow. These assertions
// verify the instance count, placement (on the terrain, sized to the obstacle), the
// no-shadow flags, the empty/headless fall-backs, and that it never throws without a DOM.
// Pure + WebGL-free (THREE buffers only). CommonJS + dynamic import so the
// register-ts-resolve loader resolves the `.ts` sources + 'three'.

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS ✅' : 'FAIL ❌'}: ${name}`); cond ? pass++ : fail++; }
const approx = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;

async function main() {
  const THREE = await import('three');
  const { addContactShadows } = await import('../src/mountains/contact-shadows.ts');

  console.log('--- contact-shadows: placement ---');
  const scene = new THREE.Scene();
  const trees = [
    { x: 5, y: 0, z: -20, scale: 1.0 },
    { x: -8, y: 0, z: -40, scale: 0.1 },  // tiny -> radius floor
  ];
  const rocks = [
    { x: 30, y: 0, z: -60, size: 2.0 },
  ];
  const getH = (x, z) => 100 + x * 0.01 + z * 0.02; // varying terrain height

  const mesh = addContactShadows(scene, trees, rocks, getH);
  check('returns an InstancedMesh', !!mesh && mesh.isInstancedMesh === true);
  check('one instance per tree + rock', mesh.count === trees.length + rocks.length);
  check('named for the cleanup sweep', mesh.name === 'contactShadows');
  check('never casts or receives shadows (it IS the fake shadow)', mesh.castShadow === false && mesh.receiveShadow === false);
  check('added to the scene', scene.children.includes(mesh));

  // Decode instance 0 (tree, scale 1 -> radius 1.15 -> quad span 2.3) and check it sits on
  // the terrain at the obstacle's x/z.
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  mesh.getMatrixAt(0, m); m.decompose(p, q, s);
  check('blob 0 centred on the tree x/z', approx(p.x, 5) && approx(p.z, -20));
  check('blob 0 sits just above the terrain height', approx(p.y, getH(5, -20) + 0.05));
  check('blob 0 sized to the tree footprint (radius 1.15 -> span 2.3)', approx(s.x, 2.3) && approx(s.z, 2.3));

  // Instance 1 is the tiny tree -> radius floored to 0.65 -> span 1.3.
  mesh.getMatrixAt(1, m); m.decompose(p, q, s);
  check('tiny obstacle radius is floored (span 1.3, not 0.23)', approx(s.x, 1.3));

  // Instance 2 is the rock (size 2 -> radius 1.9 -> span 3.8).
  mesh.getMatrixAt(2, m); m.decompose(p, q, s);
  check('rock blob sized by rock.size (radius 1.9 -> span 3.8)', approx(s.x, 3.8) && approx(p.x, 30));

  console.log('\n--- contact-shadows: edge cases ---');
  check('no obstacles -> returns null (no empty draw)', addContactShadows(new THREE.Scene(), [], [], getH) === null);
  // mesh.material is typed Material | Material[]; this build uses a single MeshBasicMaterial.
  const mat = /** @type {any} */ (mesh.material);
  check('headless build has no texture map (document-guarded), did not throw', mat.map === null);
  check('material is a soft transparent overlay', mat.transparent === true && mat.depthWrite === false);
  check('material is subtle cool-grey AO, not a black high-opacity stain',
    mat.color.getHex() === 0x6f7f91 && mat.opacity <= 0.16);

  console.log('\n--- contact-shadows: winding shoulders ---');
  const { courseLineFor, setActiveCourseLine } = await import('../src/course-line.ts');
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const line = courseLineFor(getDifficultyConfig('expert'));
  const z = -75, cx = line.laneX(z);
  const slope = (x, z) => x * -0.4 + z * 0.6;
  const firs = [4, 8.5, 15].map(dx => Object.freeze({ x: cx + dx, y: 0, z, scale: 0.7 }));
  const stone = Object.freeze({ x: cx - 4, y: 0, z, size: 2 });
  const hill = new THREE.Scene();
  setActiveCourseLine(line);
  try {
    const shade = addContactShadows(hill, firs, [stone], slope);
    check('one batch and one quad per obstacle', hill.children.length === 1 && shade.count === 4);
    const spans = [];
    for (let i = 0; i < shade.count; i++) {
      shade.getMatrixAt(i, m);
      m.decompose(p, q, s);
      spans.push(s.x);
      if (i < 2) {
        const edges = [[-0.5, 0], [0.5, 0], [0, -0.5], [0, 0.5]];
        check(`tree ${i} follows the full slope even as its footprint fades`, edges.every(([x, z]) => {
          const edge = new THREE.Vector3(x, 0, z).applyMatrix4(m);
          return approx(edge.y, slope(edge.x, edge.z) + 0.05);
        }));
      }
      if (i >= 2) check(`${i === 2 ? 'background tree' : 'rock'} stays level`, approx(q.w, 1));
    }
    check('small fir contact fades from the winding shoulder to the original forest footprint',
      spans[0] > spans[1] && spans[1] > spans[2] && approx(spans[2], 0.7 * 2.3));
    check('a rock beside the same bend keeps its original footprint', approx(spans[3], 3.8));
  } finally {
    setActiveCourseLine(null);
  }

  // The decal builder must be fed EVERY rendered rock, not just the collision subset
  // (Codex review #243): addRocks fills the optional out-array with all rendered rocks.
  console.log('\n--- contact-shadows: all rendered rocks feed the decals ---');
  const { addRocks } = await import('../src/mountains/rocks.ts');
  const rockScene = new THREE.Scene();
  const allRendered = [];
  const collision = addRocks(rockScene, allRendered);
  check('addRocks fills the out-array with rendered rocks', allRendered.length > 0);
  check('all-rendered is a superset of the collision-hazard subset', allRendered.length >= collision.length);

  console.log(`\ncontact-shadows: ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch(err => { console.error('❌ CONTACT-SHADOWS TESTS FAILED:', err); process.exit(1); });

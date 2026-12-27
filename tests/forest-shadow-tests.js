// @ts-check
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { createSnowLighting } = await import('../src/game/snow-lighting.js');
  const { configureSunShadow } = await import('../src/game/sun-shadow.js');
  const { forestCasterVolume } = await import('../src/mountains/forest-shadow.js');
  const { trimTreeDraw } = await import('../src/mountains/visible-ranges.js');
  const scene = new THREE.Scene();
  const sun = createSnowLighting(scene);
  const renderer = /** @type {import('three').WebGLRenderer} */ ({
    info: { render: { frame: 1 } },
    shadowMap: { type: THREE.PCFShadowMap, autoUpdate: true }
  });
  configureSunShadow(sun, renderer);
  const material = new THREE.MeshStandardMaterial();
  const geometry = new THREE.BoxGeometry();
  const floor = new THREE.Mesh(new THREE.BoxGeometry(120, 1, 120), material);
  floor.position.y = -0.5;
  floor.receiveShadow = true;
  const mobile = new THREE.InstancedMesh(geometry, material, 1);
  mobile.receiveShadow = true;
  mobile.count = 0;
  const tree = new THREE.InstancedMesh(geometry, material, 2);
  tree.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -20));
  tree.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, 15));
  trimTreeDraw(tree, 1.2);
  scene.add(floor, mobile, tree, sun.target);
  const camera = new THREE.PerspectiveCamera(64, 1.65, 0.1, 230);
  const shadow = sun.shadow.camera;
  const group = new THREE.Group();
  const depth = new THREE.MeshDepthMaterial();
  function pose(elevation, azimuth) {
    const phi = elevation * Math.PI / 180;
    sun.position.set(120 * Math.cos(phi) * Math.sin(azimuth), 120 * Math.sin(phi),
      120 * Math.cos(phi) * Math.cos(azimuth));
    scene.updateMatrixWorld();
    sun.shadow.updateMatrices(sun);
    camera.updateMatrixWorld();
    renderer.info.render.frame++;
  }
  function count() {
    tree.onBeforeShadow(renderer, scene, camera, shadow, geometry, depth, group);
    const n = tree.count;
    tree.onAfterShadow(renderer, scene, camera, shadow, geometry, depth, group);
    assert.equal(tree.count, 2, 'restore instance limits after every pass');
    return n;
  }
  camera.position.set(0, 20, 0);
  camera.lookAt(0, 0, -15);
  pose(35, 0);
  assert.equal(count(), 1, 'the uphill tree cannot cast into the view on this ground');
  // A receiver below the terrain extends the length of the possible shadow.
  // Read instance matrices, even after its aggregate box has been cached.
  mobile.computeBoundingBox();
  mobile.count = 1;
  mobile.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, -23, -18));
  pose(35, 0);
  assert.equal(count(), 2, 'keep offscreen tree casting onto mobile receiver');
  mobile.count = 0;
  pose(35, 0);
  assert.equal(count(), 1);
  camera.lookAt(0, 0, 15);
  pose(35, 0);
  assert.equal(count(), 2, 'new view within an animation tick gets its own planes');
  camera.lookAt(0, 0, -15);
  sun.shadow.autoUpdate = false;
  pose(35, 0);
  assert.equal(count(), 2, 'a shared shadow map must retain all offscreen casters');
  sun.shadow.autoUpdate = true;
  floor.material.displacementMap = new THREE.Texture();
  pose(35, 0);
  assert.equal(count(), 2, 'unknown receiver displacement disables additional culling');
  floor.material.displacementMap = null;

  // Construct possible casters directly from visible receiver points. Sample
  // low sun through zenith, both display orientations, look-back and orbit,
  // with an extra offset for PCF near the outer edges of the view.
  let checked = 0;
  for (const aspect of [0.46, 1, 2.2]) {
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    for (const angle of [0, 1.1, Math.PI, 4.8]) {
      camera.lookAt(20 * Math.sin(angle), 0, 20 * Math.cos(angle));
      for (const altitude of [8, 16, 40, 55, 89]) {
        for (const heading of [0, 0.8, 2.1, 4.6]) {
          sun.shadow.mapSize.set(512, 512);
          pose(altitude, heading);
          const volume = forestCasterVolume(tree, renderer, camera, shadow);
          assert.ok(volume);
          const towardSun = sun.position.clone().normalize();
          for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) {
            const ray = new THREE.Vector3(x, y, 0).unproject(camera).sub(camera.position).normalize();
            if (ray.y >= -0.12) continue;
            const receiver = camera.position.clone().addScaledVector(ray, -camera.position.y / ray.y);
            for (const t of [0, 1, 15, 90]) {
              const caster = receiver.clone().addScaledVector(towardSun, t);
              caster.x += 0.38 * (x || 1);
              caster.z -= 0.38 * (y || 1);
              assert.ok(volume.containsPoint(caster), 'possible PCF sample must be retained');
              checked++;
            }
          }
        }
      }
    }
  }
  assert.ok(checked > 5000);
  console.log('Forest shadow rays retained:', checked);
}
main().catch(error => { console.error(error); process.exitCode = 1; });

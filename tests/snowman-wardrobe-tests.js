// @ts-check
// The outfit on the real model (src/snowman/outfit.ts applyOutfit): every piece
// rides the meshes the animation layers already drive, breaks apart with him,
// frees what it replaces, and never draws from a seeded Math.random stream.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { applyOutfit, getOutfit } = await import('../src/snowman/outfit.ts');
  const { Snowman } = await import('../src/snowman.ts');
  const { SnowmanDebris } = await import('../src/debris.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { Expression } = await import('../src/snowman-expression.ts');
  const { DEFAULT_OUTFIT, WARDROBE, WARDROBE_SLOTS } = await import('../src/wardrobe.ts');

  const ALL = /** @type {const} */ ({ hat: 'bobble', band: 'gold', eyewear: 'goggles', scarf: 'striped' });
  /** Every combination of the catalog, so a new piece is covered when it is added. */
  const outfits = WARDROBE_SLOTS.reduce((list, slot) => list.flatMap(outfit =>
    WARDROBE[slot].items.map(item => ({ ...outfit, [slot]: item.id }))), [/** @type {any} */ ({})]);
  assert.equal(outfits.length, 16);

  const meshes = (root) => { const list = []; root.traverse(o => { if (o instanceof THREE.Mesh) list.push(o); }); return list; };
  const materials = (root) => new Set(meshes(root).flatMap(mesh => mesh.material));
  const named = (root, name) => meshes(root).filter(mesh => mesh.name === name);
  const numbers = (geometry, name) => Array.from(geometry.getAttribute(name).array);
  const bases = (rider) => JSON.stringify(rider.userData.partBaseTransforms);
  /** Count Math.random draws made while `fn` runs. */
  function draws(fn) {
    const random = Math.random;
    let count = 0;
    Math.random = () => { count++; return random(); };
    try { fn(); } finally { Math.random = random; }
    return count;
  }
  /** Record which resources `fn` disposes. */
  function disposed(resources, fn) {
    const gone = new Set();
    const listeners = [...resources].map(resource => {
      const listener = () => gone.add(resource);
      resource.addEventListener('dispose', listener);
      return () => resource.removeEventListener('dispose', listener);
    });
    fn();
    for (const stop of listeners) stop();
    return gone;
  }
  const hatAndScarf = (rider) => {
    const { hatBase, hatTop, scarf, scarfTail, scarfHem } = rider.userData.parts;
    const fold = scarfTail.children.find(part => part !== scarfHem && part instanceof THREE.Mesh);
    return { hatBase, hatTop, scarf, fold, scarfHem };
  };

  // --- The starting outfit is the model as it shipped -------------------------
  const plain = createSnowman(new THREE.Scene());
  let dressedDefault;
  const plainDraws = draws(() => { createSnowman(new THREE.Scene()); });
  const defaultDraws = draws(() => { dressedDefault = createSnowman(new THREE.Scene(), { outfit: DEFAULT_OUTFIT }); });
  assert.equal(defaultDraws, plainDraws, 'the starting outfit makes the same public draws');
  assert.equal(meshes(dressedDefault).length, meshes(plain).length);
  for (const [name, mesh] of Object.entries(hatAndScarf(plain))) {
    for (const attribute of ['position', 'normal', 'color']) {
      assert.deepEqual(numbers(hatAndScarf(dressedDefault)[name].geometry, attribute), numbers(mesh.geometry, attribute),
        `${name} ${attribute} is unchanged`);
    }
  }
  assert.deepEqual(getOutfit(plain), DEFAULT_OUTFIT);
  assert.equal(applyOutfit(plain, DEFAULT_OUTFIT), false, 'dressing him in what he wears changes nothing');
  assert.equal(named(plain, 'hatPom').length + named(plain, 'goggles').length, 0);
  assert.equal(typeof Snowman.createSnowman, 'function');

  // An existing seven-day unlock gets solid blue wool on all three moving pieces.
  const earned = createSnowman(new THREE.Scene(), { outfit: { ...DEFAULT_OUTFIT, scarf: 'striped' } });
  const { scarf, fold, scarfHem } = hatAndScarf(earned);
  for (const mesh of [scarf, fold, scarfHem]) {
    const colors = mesh.geometry.getAttribute('color');
    const tint = new THREE.Color();
    const palette = new Set();
    for (let i = 0; i < colors.count; i++) palette.add(tint.fromBufferAttribute(colors, i).getHex());
    assert.deepEqual(palette, new Set([0x206ac5, 0x164686]), 'only blue wool and its shaded creases');
  }

  // --- Building him dressed draws no more from the seeded stream --------------
  // Downstream seeded consumers depend on how many public draws the model makes.
  for (const outfit of outfits) {
    let rider;
    assert.equal(draws(() => { rider = createSnowman(new THREE.Scene(), { outfit }); }), plainDraws,
      `${JSON.stringify(outfit)} keeps the public draw count`);
    assert.deepEqual(getOutfit(rider), outfit);
  }

  // --- Every outfit, on one model, in sequence --------------------------------
  const scene = new THREE.Scene();
  const rider = createSnowman(scene);
  const { parts } = rider.userData;
  const partNames = Object.keys(parts);
  const partObjects = partNames.map(name => parts[name]);
  const neutral = bases(rider);
  const baseMeshes = meshes(rider).length;
  const baseMaterials = materials(rider).size;
  const felt = parts.hatTop.material;
  const crownAnchor = new THREE.Vector3(0, 0.55, 0);
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
  // Out and back, so each piece is put on and taken off against each other piece.
  for (const outfit of [...outfits, ...outfits.slice().reverse(), DEFAULT_OUTFIT]) {
    const label = JSON.stringify(outfit);
    const before = getOutfit(rider);
    const changed = WARDROBE_SLOTS.some(slot => before[slot] !== outfit[slot]);
    const old = { ...hatAndScarf(rider), pom: named(rider, 'hatPom')[0], goggles: named(rider, 'goggles')[0] };
    const oldGeometry = Object.fromEntries(Object.entries(old).filter(([, mesh]) => mesh).map(([key, mesh]) => [key, mesh.geometry]));
    const watched = new Set([...Object.values(oldGeometry), ...materials(rider)]);
    let result;
    const gone = disposed(watched, () => {
      assert.equal(draws(() => { result = applyOutfit(rider, outfit); }), 0, `${label} draws nothing from Math.random`);
    });
    assert.equal(result, changed, `${label} reports whether anything changed`);
    assert.deepEqual(getOutfit(rider), outfit);

    // The registries the animation layers use are untouched.
    assert.deepEqual(Object.keys(parts), partNames, `${label} keeps the part registry`);
    assert.ok(partNames.every((name, i) => parts[name] === partObjects[i]), `${label} keeps the registered objects`);
    assert.equal(bases(rider), neutral, `${label} keeps the neutral transforms`);
    assert.equal(rider.userData.shatterRoots.length, 9);

    // One draw for the pom-pom, one for the goggles, one material for the glass.
    const pom = named(rider, 'hatPom'), goggles = named(rider, 'goggles');
    assert.equal(pom.length, outfit.hat === 'bobble' ? 1 : 0, `${label} pom-pom`);
    assert.equal(goggles.length, outfit.eyewear === 'goggles' ? 1 : 0, `${label} goggles`);
    assert.equal(meshes(rider).length, baseMeshes + pom.length + goggles.length);
    assert.equal(materials(rider).size, baseMaterials + goggles.length);
    if (pom[0]) {
      assert.equal(pom[0].parent, parts.hatTop, 'the pom-pom rides the crown');
      assert.equal(pom[0].material, felt, 'and shares its felt');
      assert.equal(pom[0].castShadow, true);
    }
    if (goggles[0]) {
      assert.equal(goggles[0].parent, parts.hatBase, 'the goggles ride the brim');
      assert.ok(goggles[0].material instanceof THREE.MeshStandardMaterial && goggles[0].material.vertexColors);
      // Pushed up on the hat: within its height, clear of the eyes.
      rider.updateMatrixWorld(true);
      const eyeTop = Math.max(...[parts.leftEye, parts.rightEye].map(eye => box.setFromObject(eye).max.y));
      const hat = box.setFromObject(parts.hatBase).clone();
      const glass = box.setFromObject(goggles[0]);
      assert.ok(glass.min.y > eyeTop + 0.1, `${label} goggles sit above the eyes`);
      assert.ok(glass.min.y > hat.min.y - 1e-6 && glass.max.y < hat.max.y + 1e-6, `${label} goggles sit on the hat`);
    }
    // Each geometry it puts on is named for its piece. The model's own are not.
    const pieceNames = [parts.hatBase, parts.hatTop, parts.scarf].map(mesh => mesh.geometry.name);
    for (const [i, slot] of ['hat', 'band', 'scarf'].entries()) {
      assert.ok(pieceNames[i] === `${slot}:${outfit[slot]}` || (pieceNames[i] === '' && outfit[slot] === 'classic'),
        `${label} names the ${slot} geometry (${pieceNames[i]})`);
    }
    assert.equal(parts.hatTop.material, felt, 'the hat keeps its material');
    assert.equal(parts.hatBase.material, felt);

    // What was replaced is freed, what is kept is not.
    const kept = { ...hatAndScarf(rider), pom: pom[0], goggles: goggles[0] };
    for (const [key, geometry] of Object.entries(oldGeometry)) {
      const replaced = kept[key]?.geometry !== geometry;
      assert.equal(gone.has(geometry), replaced, `${label} ${replaced ? 'frees' : 'keeps'} the old ${key} geometry`);
    }
    if (old.goggles) {
      assert.equal(gone.has(old.goggles.material), kept.goggles !== old.goggles, `${label} frees replaced glass`);
    }
    assert.equal(gone.has(felt), false, 'shared felt is never disposed');
    assert.equal(gone.has(parts.scarf.material), false, 'shared cloth is never disposed');

    // Every piece is a well-formed vertex-coloured solid.
    for (const mesh of Object.values(kept)) {
      if (!mesh) continue;
      const position = mesh.geometry.getAttribute('position');
      assert.ok(position.count > 0);
      for (const attribute of ['normal', 'color']) {
        assert.equal(mesh.geometry.getAttribute(attribute).count, position.count, `${label} ${attribute} count`);
      }
      for (const attribute of ['position', 'normal', 'color']) {
        assert.ok(numbers(mesh.geometry, attribute).every(Number.isFinite), `${label} ${attribute} is finite`);
      }
      assert.ok(mesh.geometry.index && mesh.geometry.index.count % 3 === 0);
    }
  }
  assert.deepEqual(getOutfit(rider), DEFAULT_OUTFIT);
  for (const [name, mesh] of Object.entries(hatAndScarf(plain))) {
    assert.deepEqual(numbers(hatAndScarf(rider)[name].geometry, 'position'), numbers(mesh.geometry, 'position'),
      `${name} returns to the starting shape`);
  }

  // --- Unknown values fall back, piece by piece --------------------------------
  assert.equal(applyOutfit(rider, /** @type {any} */ ({ hat: 'crown', band: 7, eyewear: null, scarf: 'striped' })), true);
  assert.deepEqual(getOutfit(rider), { ...DEFAULT_OUTFIT, scarf: 'striped' });
  assert.equal(applyOutfit(rider, /** @type {any} */ ({})), true);
  assert.deepEqual(getOutfit(rider), DEFAULT_OUTFIT);
  const worn = getOutfit(rider);
  worn.hat = 'bobble';
  assert.equal(getOutfit(rider).hat, 'classic', 'callers get a copy');
  // A rig without the registered meshes (a test double) is left alone.
  for (const double of [new THREE.Group(), { userData: {} }, { userData: { parts: { hatBase: {} } } }, null, undefined]) {
    assert.doesNotThrow(() => assert.equal(applyOutfit(/** @type {any} */ (double), ALL), false));
  }

  // --- The pieces move with the hat through the whole acting stack -------------
  applyOutfit(rider, ALL);
  const pom = named(rider, 'hatPom')[0], goggles = named(rider, 'goggles')[0];
  const pomRest = pom.position.clone(), gogglesRest = goggles.position.clone();
  const dt = 1 / 60;
  for (const technique of ['glide', 'carve', 'tuck', 'air', 'glide']) {
    for (let tick = 0; tick < 40; tick++) {
      const motion = { speed: 18, technique, turnRate: technique === 'carve' ? 1 : 0, isInAir: technique === 'air',
        justLanded: tick === 0 && technique === 'glide', landingForce: 20, windStream: -0.7, windSway: Math.sin(tick / 10) };
      Flex.update(rider, dt, motion);
      Expression.update(rider, dt, motion);
      rider.updateMatrixWorld(true);
      parts.hatBase.worldToLocal(parts.hatTop.getWorldPosition(v));
      assert.ok(v.distanceTo(crownAnchor) < 1e-8, 'crown and brim stay together');
      assert.ok(pom.position.equals(pomRest) && goggles.position.equals(gogglesRest), 'no layer moves the new pieces on their own');
    }
  }
  Flex.reset(rider);
  Expression.reset(rider);
  assert.equal(bases(rider), neutral);

  // --- He breaks apart wearing them ---------------------------------------------
  rider.position.set(-3, 0, -48);
  rider.updateWorldMatrix(true, true);
  const originals = meshes(rider);
  const debris = new SnowmanDebris();
  debris.setTerrainFunction(() => 0);
  assert.equal(draws(() => { debris.shatter(scene, rider, { x: 0, z: -35 }); }), 0);
  scene.updateMatrixWorld(true);
  const copies = scene.children.filter(o => o instanceof THREE.Group && o !== rider).flatMap(meshes);
  assert.equal(copies.length, originals.length, 'every mesh, new pieces included, appears in the wipeout');
  for (const source of originals) {
    const twins = copies.filter(copy => copy.geometry === source.geometry &&
      [source.material].flat().every((material, i) => [copy.material].flat()[i] === material) &&
      source.matrixWorld.elements.every((value, i) => Math.abs(value - copy.matrixWorld.elements[i]) < 1e-5));
    assert.equal(twins.length, 1, `${source.name || 'a mesh'} appears once, where it was`);
  }
  for (const name of ['hatPom', 'goggles']) {
    const copy = copies.find(mesh => mesh.name === name);
    assert.ok(copy, `${name} breaks away with the head`);
    let root = copy;
    while (root.parent && root.parent !== scene) root = root.parent;
    assert.ok(meshes(root).some(mesh => mesh.geometry === parts.head.geometry), `${name} stays on the head fragment`);
  }
  // Clearing the wipeout frees none of his pieces, so the next run can re-dress him.
  const pieces = new Set(originals.flatMap(mesh => [mesh.geometry, mesh.material].flat()));
  assert.equal(disposed(pieces, () => debris.reset()).size, 0, 'debris never frees borrowed pieces');
  assert.equal(rider.visible, true);
  assert.equal(applyOutfit(rider, DEFAULT_OUTFIT), true, 'a run reset can change the outfit after the debris clears');
  assert.equal(meshes(rider).length, baseMeshes);

  console.log('PASS: every outfit keeps the rig, the seeded stream and the wipeout intact, and frees what it replaces');
}

main().catch(error => { console.error(error); process.exitCode = 1; });

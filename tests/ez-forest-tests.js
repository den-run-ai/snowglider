// @ts-check
/**
 * Unit tests for the EZ-Tree evergreen prototype (issue #282):
 * src/mountains/ez-forest.ts (archetype provider) + the opt-in rendering path in
 * src/mountains/trees.ts.
 *
 * Headless notes: the published @dgreenheck/ez-tree build eagerly loads its
 * embedded textures with THREE.TextureLoader at import time, which needs a DOM —
 * ez-forest.ts installs (and removes) a minimal document shim around its lazy
 * import, so this suite runs in plain Node with no loader wiring beyond the usual
 * .js -> .ts resolve hook:
 *   node --import ./tests/loaders/register-ts-resolve.mjs tests/ez-forest-tests.js
 */

let passed = 0;
let failed = 0;

function assert(cond, name, message) {
  if (cond) {
    passed++;
    console.log(`✅ PASS: ${name}${message ? ' - ' + message : ''}`);
  } else {
    failed++;
    console.log(`❌ FAIL: ${name}${message ? ' - ' + message : ''}`);
  }
}

async function main() {
  const THREE = await import('three');
  const { Trees } = await import('../src/trees.js');
  const EzForest = await import('../src/mountains/ez-forest.js');

  // --- Flag: headless default OFF, override wins --------------------------------
  {
    assert(Trees.isEzForestEnabled() === false,
      'EZ forest is OFF by default headless (seeded harness streams must not shift)');
    Trees.setEzForestEnabled(true);
    assert(Trees.isEzForestEnabled() === true, 'setEzForestEnabled(true) turns the flag on');
    Trees.setEzForestEnabled(null);
    assert(Trees.isEzForestEnabled() === false, 'setEzForestEnabled(null) restores the default');
  }

  // --- Flag precedence (pure resolveEzForestEnabled; issue #282 PR 3) ------------
  // override > URL opt-out > URL opt-in > automation gate > player default ON.
  {
    const resolve = EzForest.resolveEzForestEnabled;
    assert(resolve('', false, null) === true,
      'a real player with no URL flags gets the EZ evergreens (default flipped ON)');
    assert(resolve('', true, null) === false,
      'automation (isTestMode/webdriver) keeps the stylized forest by default');
    assert(resolve('?eztrees=1', true, null) === true &&
      resolve('?foo=1&eztrees', true, null) === true,
      'an explicit ?eztrees opt-in beats the automation gate');
    assert(resolve('?classictrees', false, null) === false &&
      resolve('?eztrees=0', false, null) === false &&
      resolve('?eztrees=off', false, null) === false,
      'players can opt back to the stylized forest (?classictrees / ?eztrees=0)');
    assert(resolve('?eztrees=0', true, true) === true &&
      resolve('?eztrees=1', false, false) === false,
      'a setEzForestEnabled override beats every URL flag');
    assert(resolve('?eztreesfoo=1', true, null) === false,
      'unrelated params that merely share the prefix do not opt in');
  }

  // --- Headless gate: a jsdom-ish window with Node's own navigator stays stylized
  // (Node 21+ exposes a global `navigator` with a "Node.js/..." userAgent; a DOM
  // harness that wires window/document but not navigator must NOT read as a real
  // browser and fall through to the player default).
  {
    const g = /** @type {any} */ (globalThis);
    const hadWindow = 'window' in g, savedWindow = g.window;
    const hadDocument = 'document' in g, savedDocument = g.document;
    try {
      g.window = { location: { search: '' } }; // no window.navigator — Node's global leaks through
      g.document = {};
      assert(Trees.isEzForestEnabled() === false,
        'window+document without a browser navigator stays stylized (Node navigator treated as headless)');
    } finally {
      if (hadWindow) g.window = savedWindow; else delete g.window;
      if (hadDocument) g.document = savedDocument; else delete g.document;
    }
  }

  // --- Browser URL gate: only the exact `test` query key means automation -------
  {
    const g = /** @type {any} */ (globalThis);
    const hadWindow = 'window' in g, savedWindow = g.window;
    const hadDocument = 'document' in g, savedDocument = g.document;
    try {
      g.document = {};
      g.window = {
        isTestMode: false,
        location: { search: '?utm_campaign=beta-test' },
        navigator: { userAgent: 'Mozilla/5.0 SnowGlider regression browser', webdriver: false },
      };
      assert(Trees.isEzForestEnabled() === true,
        'campaign URL containing test keeps the real-player EZ forest');
      g.window.location.search = '?test=unified';
      assert(Trees.isEzForestEnabled() === false,
        'exact test query keeps the automation forest fallback');
    } finally {
      if (hadWindow) g.window = savedWindow; else delete g.window;
      if (hadDocument) g.document = savedDocument; else delete g.document;
    }
  }

  // --- Default path untouched when the flag is off ------------------------------
  {
    const scene = new THREE.Scene();
    const positions = Trees.addTrees(scene);
    await Trees.ezForestReady();
    const forest = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    const parts = new Set(forest.map(m => m.userData.forestPart));
    assert(positions.length > 0 && forest.length > 5 && forest.length <= 100,
      'flag OFF: forest has bounded spatial chunks for its five part families',
      `${forest.length} meshes`);
    assert(!parts.has('ezBranches') && !parts.has('ezLeaves'),
      'flag OFF: no EZ families are appended');
  }

  // --- Archetype generation: deterministic, low-poly, stream-neutral ------------
  {
    // Warm the one-time module import OUTSIDE the seeded window: the chunk's
    // import-eval mints texture uuids from the ambient Math.random by design (the
    // private-stream swap must not span the fetch await, or every concurrent game
    // caller would read a deterministic sequence — see loadEzTreeModule). The
    // neutrality contract covers GENERATION, which is what re-runs in the game.
    // Vite retains only the full pine sprite. Check what the actual recipes
    // sample against the unmodified dependency, so a new species cannot
    // silently turn into transparent cards in the optimized browser build.
    const pine = 'data:image/png;base64,' + require('node:fs').readFileSync(
      require('node:path').join(__dirname, '../node_modules/@dgreenheck/ez-tree/src/lib/assets/leaves/pine_color.png'),
      'base64');
    const loader = THREE.TextureLoader.prototype;
    const load = loader.load;
    const pineMaps = new Set();
    loader.load = function(url, ...rest) {
      const texture = load.call(this, url, ...rest);
      if (url === pine) pineMaps.add(texture);
      return texture;
    };
    try {
      const builds = await EzForest.ensureEzArchetypes();
      assert(builds.length > 0 && builds.every(a => pineMaps.has(a.leafMap)),
        'every near and far recipe uses the pine needle sprite kept by Vite');
    } finally {
      loader.load = load;
    }
    EzForest.resetEzForest();

    const seeded = mulberry(42);
    const savedRandom = Math.random;
    Math.random = seeded.next;
    let archetypes;
    try {
      const before = seeded.draws;
      archetypes = await EzForest.ensureEzArchetypes();
      assert(seeded.draws === before,
        'archetype generation is Math.random-stream-neutral',
        `${seeded.draws - before} draws`);
    } finally {
      Math.random = savedRandom;
    }

    const speciesCount = EzForest.EZ_SPECIES_COUNT;
    assert(Array.isArray(archetypes) && archetypes.length === speciesCount * 2,
      'every species is generated at near AND far detail',
      `${archetypes.length} = ${speciesCount} species x 2 LODs`);
    const triCount = (a) => {
      const idx = a.branches.index;
      const leafIdx = a.leaves.index;
      return ((idx ? idx.count : a.branches.getAttribute('position').count) +
        (leafIdx ? leafIdx.count : a.leaves.getAttribute('position').count)) / 3;
    };
    for (const a of archetypes) {
      const tris = triCount(a);
      assert(tris > 0 && tris <= EzForest.EZ_ARCHETYPE_TRIANGLE_BUDGET,
        'archetype stays within the instancing triangle budget',
        `${a.detail}: ${Math.round(tris)} <= ${EzForest.EZ_ARCHETYPE_TRIANGLE_BUDGET}`);
      assert(a.height > 10, 'archetype reports a usable local height', a.height.toFixed(1));
      assert(a.snowAnchors.length >= 8, 'archetype exposes snow shelf anchors',
        `${a.snowAnchors.length}`);
      const midY = a.height / 2;
      assert(a.snowAnchors.every(p => p.y > midY * 0.5),
        'snow anchors sit in the upper canopy (top-biased sampling)');
    }
    // Layout contract trees.ts relies on: near builds at [0, speciesCount), each
    // species' far build exactly speciesCount later — and meaningfully cheaper.
    for (let i = 0; i < speciesCount; i++) {
      const near = archetypes[i];
      const far = archetypes[i + speciesCount];
      assert(near.detail === 'near' && far.detail === 'far' &&
        near.species === i && far.species === i,
        'archetype layout is [near x species..., far x species...]',
        `species ${i}`);
      assert(triCount(far) <= triCount(near) * EzForest.EZ_FAR_TRIANGLE_FRACTION,
        'far build costs at most the far-fraction of its near counterpart',
        `${Math.round(triCount(far))} <= ${EzForest.EZ_FAR_TRIANGLE_FRACTION} * ${Math.round(triCount(near))}`);
      assert(Math.abs(far.height - near.height) < near.height * 0.25,
        'far build keeps roughly the species silhouette height',
        `${far.height.toFixed(1)} vs ${near.height.toFixed(1)}`);
    }
    assert(EzForest.getEzArchetypesSync() === archetypes,
      'getEzArchetypesSync returns the cached archetypes after generation');

    // LOD split (pure): corridor-adjacent trees render near, off-piste far. On
    // straight tiers the centerline is x=0, so the band is a plain |x| check.
    assert(Trees.ezDetailForPlacement(0, -50) === 'near' &&
      Trees.ezDetailForPlacement(30, -50) === 'near',
      'trees inside the corridor band use the near build');
    assert(Trees.ezDetailForPlacement(40, -50) === 'far' &&
      Trees.ezDetailForPlacement(-80, -50) === 'far',
      'off-piste trees use the far build');
  }

  // --- Flag ON: addTrees appends the EZ families with matching counts -----------
  {
    Trees.setEzForestEnabled(true);
    const scene = new THREE.Scene();
    const positions = Trees.addTrees(scene);
    await Trees.ezForestReady();
    const forest = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    const parts = new Set(forest.map(m => m.userData.forestPart));
    assert(parts.has('ezBranches') && parts.has('ezLeaves'),
      'flag ON: EZ branch + needle families are appended', [...parts].sort().join(', '));
    assert(!parts.has('trunk') && !parts.has('cone'),
      'flag ON: the stylized trunk/cone families are replaced (snow collars remain)');
    assert(parts.has('snowPatch'), 'flag ON: ground snow collars still ground each tree');
    assert(parts.has('ezSnowCap') && parts.has('ezSnowPatch'),
      'flag ON: crown snow caps + draped shelves are instanced');

    assert(forest.every(m => m.frustumCulled && m.boundingSphere && Number.isFinite(m.boundingSphere.radius)),
      'every EZ family and ground collar has finite motion-padded culling bounds');
    assert(new Set(forest.map(m => m.userData.forestChunk)).size > 1,
      'EZ families are divided into multiple spatial cells');

    const ezBranchMeshes = forest.filter(m => m.userData.forestPart === 'ezBranches');
    const ezLeafMeshes = forest.filter(m => m.userData.forestPart === 'ezLeaves');
    // The placement grid spans x -100..100 around a ±32 corridor band, so both
    // LOD tiers must be represented in the live build.
    const archetypeIdxs = new Set(ezBranchMeshes.map(m => m.userData.ezArchetype));
    assert([...archetypeIdxs].some(i => i < EzForest.EZ_SPECIES_COUNT) &&
      [...archetypeIdxs].some(i => i >= EzForest.EZ_SPECIES_COUNT),
      'the forest mixes near (corridor) and far (off-piste) LOD builds',
      [...archetypeIdxs].sort((a, b) => a - b).join(', '));
    const branchTotal = ezBranchMeshes.reduce((n, m) => n + m.count, 0);
    const leafTotal = ezLeafMeshes.reduce((n, m) => n + m.count, 0);
    assert(branchTotal === positions.length,
      'one EZ branch instance per collision tree position', `${branchTotal} === ${positions.length}`);
    assert(leafTotal === positions.length,
      'one EZ needle-card instance per collision tree position');
    assert(ezBranchMeshes.every(m => m.instanceColor != null) &&
      ezLeafMeshes.every(m => m.instanceColor != null),
      'EZ families carry per-instance palette tints');
    assert(ezBranchMeshes.every(m => m.castShadow === true) &&
      ezLeafMeshes.every(m => m.castShadow === true),
      'EZ trees cast shadows');
    const ezSnow = forest.filter(m => /^ezSnow/.test(m.userData.forestPart));
    assert(ezSnow.every(m => m.castShadow === false),
      'EZ snow never enters the real shadow map (no snow-on-snow pancakes)');

    // Anchored snow sway (PR 3 follow-up): each snow instance leans by its host
    // tree's height-rooted weight via a per-instance attribute on an OWNED
    // geometry clone (the pooled snow geometry the stylized forest shares must
    // never grow instanced attributes).
    assert(ezSnow.length >= 2 && ezSnow.every(m => m.userData.ownsGeometry === true),
      'EZ snow meshes own their geometry clones (pooled snow buffer untouched)');
    assert(ezSnow.every(m => {
      const attr = m.geometry.getAttribute('aSwayWeight');
      return attr && attr.count === m.count;
    }), 'every EZ snow instance carries an aSwayWeight (one per instance)');
    const capMesh = ezSnow.find(m => m.userData.forestPart === 'ezSnowCap');
    const patchMesh = ezSnow.find(m => m.userData.forestPart === 'ezSnowPatch');
    const capWeights = Array.from(capMesh.geometry.getAttribute('aSwayWeight').array);
    const patchWeights = Array.from(patchMesh.geometry.getAttribute('aSwayWeight').array);
    assert(capWeights.every(w => w === 1),
      'crown snow caps lean with the full canopy weight');
    assert(patchWeights.every(w => w > 0 && w <= 1) && patchWeights.some(w => w < 1),
      'needle shelves lean by their height on the host tree (0 < w <= 1, varied)');
    // Snow parts have their own world transforms; their gust phase must still
    // come from their HOST tree, not the translated shelf's anchor.
    const roots = new Set(positions.map(p => `${Math.fround(p.x)},${Math.fround(p.z)}`));
    assert(ezSnow.every(m => {
      const attr = m.geometry.getAttribute('aSwayOrigin');
      return attr?.itemSize === 2 && attr.count === m.count &&
        Array.from({ length: attr.count }, (_, i) => roots.has(`${attr.getX(i)},${attr.getY(i)}`)).every(Boolean);
    }), 'every snow shelf preserves its host tree root through spatial chunking');
    assert(ezBranchMeshes.every(m => m.geometry.getAttribute('aSnowLoad')?.count === m.count),
      'EZ branches carry the same snow load response as their attached needles');
    const exposures = new Map();
    assert(ezLeafMeshes.every(mesh => {
      const exposure = mesh.geometry.getAttribute('aFrostExposure');
      const p = mesh.geometry.getAttribute('position');
      if (!exposure || exposure.isInstancedBufferAttribute || exposure.count !== p.count || p.count % 4) return false;
      const species = mesh.userData.ezArchetype;
      if (exposures.has(species)) return exposure === exposures.get(species);
      exposures.set(species, exposure);
      // A card's upper vertices should collect more frost than its underside.
      for (let i = 0; i < p.count; i += 4) {
        let low = i, high = i;
        for (let j = i; j < i + 4; j++) {
          if (!Number.isFinite(exposure.getX(j))) return false;
          if (p.getY(j) < p.getY(low)) low = j;
          if (p.getY(j) > p.getY(high)) high = j;
        }
        if (p.getY(high) - p.getY(low) > 1e-4 && exposure.getX(high) <= exposure.getX(low)) return false;
      }
      return true;
    }), 'near and far needle cards share finite, top-weighted frost exposure across chunks');
    Trees.setTreeLoad(0, 0);
    // Compare parts by their shared root after the per-tree load write. Chunk
    // order need not match between families.
    const branchLoads = new Map();
    for (const mesh of ezBranchMeshes) {
      const attr = mesh.geometry.getAttribute('aSnowLoad');
      for (let i = 0; i < mesh.count; i++) {
        const a = mesh.instanceMatrix.array;
        branchLoads.set(`${a[i * 16 + 12]},${a[i * 16 + 14]}`, attr.getX(i));
      }
    }
    assert(ezLeafMeshes.every(mesh => {
      const attr = mesh.geometry.getAttribute('aSnowLoad');
      const a = mesh.instanceMatrix.array;
      return Array.from({ length: mesh.count }, (_, i) =>
        attr.getX(i) === branchLoads.get(`${a[i * 16 + 12]},${a[i * 16 + 14]}`)).every(Boolean);
    }), 'shedding updates branches and needles together (no detached canopy)');
    assert(new Set([capMesh.geometry.uuid, patchMesh.geometry.uuid]).size === 2 &&
      capMesh.geometry !== patchMesh.geometry,
      'cap and shelf clones are distinct geometries');
    const snowMat = capMesh.material;
    assert(/^tree-wind-sway-anchored/.test(snowMat.customProgramCacheKey()),
      'EZ snow material uses the anchored sway profile', snowMat.customProgramCacheKey());
    const snowShaderStub = {
      uniforms: {},
      vertexShader: 'void main() {\n#include <common>\n#include <begin_vertex>\n#include <project_vertex>\n}'
    };
    snowMat.onBeforeCompile(snowShaderStub);
    assert(/TREE_SWAY_INSTANCE_WEIGHT/.test(snowShaderStub.vertexShader) &&
      /attribute float aSwayWeight/.test(snowShaderStub.vertexShader),
      'anchored profile reads the per-instance weight attribute in the shader');
    assert(/swayPhase = dot\( aSwayOrigin/.test(snowShaderStub.vertexShader),
      'anchored snow shader uses its host root phase');
    assert(!/#define TREE_SWAY_FLUTTER/.test(snowShaderStub.vertexShader),
      'snow does not flutter (lean only — snow has mass)');

    // Sway: base-rooted per-archetype height on the visible AND depth materials,
    // sharing the forest's single uniform set.
    const stubVS = 'void main() {\n#include <common>\n#include <begin_vertex>\n#include <project_vertex>\n}';
    const branchMat = ezBranchMeshes[0].material;
    const leafMat = ezLeafMeshes[0].material;
    const branchShader = { uniforms: {}, vertexShader: stubVS };
    const leafShader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    branchMat.onBeforeCompile(branchShader);
    leafMat.onBeforeCompile(leafShader);
    assert(/TREE_SWAY_ROOT_HEIGHT/.test(branchShader.vertexShader),
      'EZ bark sway is rooted against the archetype height');
    assert(/TREE_SWAY_ROOT_HEIGHT/.test(leafShader.vertexShader) &&
      /TREE_SWAY_FLUTTER/.test(leafShader.vertexShader),
      'EZ needles add flutter on top of the height-rooted sway');
    assert(leafMat.customProgramCacheKey().includes('needle-frost') &&
      leafShader.vertexShader.includes('aFrostExposure +') &&
      /smoothstep\( 0\.0, [\d.]+, aSnowLoad \)/.test(leafShader.vertexShader) &&
      leafShader.vertexShader.includes('distance( cameraPosition, instanceMatrix') &&
      leafShader.fragmentShader.includes('diffuseColor.rgb = mix( needles') &&
      !leafShader.fragmentShader.includes('USE_INSTANCING'),
      'visible needles use distance-faded frost that vanishes at zero load');
    const templates = EzForest.getEzArchetypesSync();
    assert(new Set(ezBranchMeshes.map(m => m.material.customProgramCacheKey())).size === 1 &&
      new Set(ezLeafMeshes.map(m => m.material.customProgramCacheKey())).size === 1,
      'height differences do not create additional shader programs');
    assert([...ezBranchMeshes, ...ezLeafMeshes].every(mesh => {
      const expected = Number(templates[mesh.userData.ezArchetype].height.toFixed(2));
      return [mesh.material, mesh.customDepthMaterial].every(mat => {
        const shader = { uniforms: {}, vertexShader: stubVS, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
        mat.onBeforeCompile(shader);
        return shader.uniforms['uTreeRootHeight']?.value === expected;
      });
    }), 'each tree retains its rounded root height in color and depth');
    const depth = ezBranchMeshes[0].customDepthMaterial;
    const leafDepth = ezLeafMeshes[0].customDepthMaterial;
    assert(depth instanceof THREE.MeshDepthMaterial && leafDepth instanceof THREE.MeshDepthMaterial,
      'EZ meshes carry sway depth materials (shadows lean with the trees)');
    const leafShadow = { uniforms: {}, vertexShader: stubVS };
    leafDepth.onBeforeCompile(leafShadow);
    assert(leafDepth.alphaTest > 0 && leafDepth.alphaTest === leafMat.alphaTest && leafDepth.map === leafMat.map &&
      !leafShadow.vertexShader.includes('aFrostExposure') && leafShader.fragmentShader.includes('#include <alphatest_fragment>'),
      'frost leaves needle cutouts and matching depth silhouettes unchanged');
    const depthShader = { uniforms: {}, vertexShader: stubVS };
    depth.onBeforeCompile(depthShader);
    assert(/TREE_SWAY_ROOT_HEIGHT/.test(depthShader.vertexShader),
      'depth sway matches the height-rooted profile');
    assert(depthShader.uniforms.uWindAmp === branchShader.uniforms.uWindAmp,
      'EZ materials share the forest wind uniforms (one updateWind drives all)');

    // Re-init supersedes the async build: an immediate second addTrees must leave
    // exactly one EZ forest in the scene (no stale duplicate append).
    Trees.addTrees(scene);
    const positions3 = Trees.addTrees(scene);
    await Trees.ezForestReady();
    const forest3 = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    const branchTotal3 = forest3.filter(m => m.userData.forestPart === 'ezBranches')
      .reduce((n, m) => n + m.count, 0);
    assert(branchTotal3 === positions3.length,
      'racing re-inits keep exactly one EZ forest (stale async builds dropped)',
      `${branchTotal3} === ${positions3.length}`);

    // Owned snow geometry clones must be freed by the re-init sweep (the pooled
    // families deliberately are not — this pins the ownsGeometry distinction).
    const oldCap = forest3.find(m => m.userData.forestPart === 'ezSnowCap');
    let capGeometryDisposed = false;
    oldCap.geometry.addEventListener('dispose', () => { capGeometryDisposed = true; });
    Trees.addTrees(scene);
    await Trees.ezForestReady();
    assert(capGeometryDisposed,
      're-init disposes the owned EZ snow geometry clone (no leak per rebuild)');

    Trees.setEzForestEnabled(null);
  }

  // --- Chunk-load failure: collider gate, stylized fallback, then retry ----------
  {
    Trees.setEzForestEnabled(true);

    // Swap in a controllable importer (clears the module memo) and drop the cached
    // archetypes so the next build really goes through the failing import.
    /** @type {(err: Error) => void} */
    let rejectImport = () => {};
    let imports = 0;
    EzForest.__setEzModuleImporterForTests(() => {
      imports++;
      return new Promise((_resolve, reject) => { rejectImport = reject; });
    });
    EzForest.resetEzForest();
    Trees.setEzForestEnabled(false);
    EzForest.preloadEzForestModule();
    assert(imports === 0, 'stylized trees never request the detailed forest');
    Trees.setEzForestEnabled(true);
    EzForest.preloadEzForestModule();
    assert(imports === 1 && Trees.treeCollidersReady(),
      'preload starts only the download and leaves collider accounting to the build');

    const scene = new THREE.Scene();
    Trees.addTrees(scene);
    assert(imports === 1, 'the forest build shares the pending module request');
    assert(Trees.treeCollidersReady() === false,
      'tree colliders are gated while the EZ build awaits its chunk');

    rejectImport(new Error('simulated chunk-load failure'));
    await Trees.ezForestReady();
    assert(Trees.treeCollidersReady() === true,
      'tree colliders re-arm once the failed build settles');
    const forest = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    const parts = new Set(forest.map(m => m.userData.forestPart));
    assert(parts.has('trunk') && parts.has('cone'),
      'a failed chunk load falls back to the visible stylized forest',
      [...parts].sort().join(', '));
    assert(!parts.has('ezBranches') && !parts.has('ezLeaves'),
      'no EZ meshes appear on the failure path');

    // The rejected import must not wedge the memo (retry path): restore the real
    // importer and re-init — archetypes must generate again.
    EzForest.__setEzModuleImporterForTests(null);
    EzForest.resetEzForest();
    const retried = await EzForest.ensureEzArchetypes();
    assert(Array.isArray(retried) && retried.length >= 3,
      'a re-init after a failed chunk load retries the import and succeeds');

    Trees.setEzForestEnabled(null);
  }

  // --- Teardown: resetTreePools also frees the EZ pools -------------------------
  {
    const before = EzForest.getEzArchetypesSync();
    assert(before !== null, 'archetypes are cached before the reset');
    Trees.resetTreePools();
    assert(EzForest.getEzArchetypesSync() === null,
      'resetTreePools clears the cached EZ archetypes');
    let threw = false;
    try { Trees.resetTreePools(); } catch { threw = true; }
    assert(!threw, 'resetTreePools stays idempotent with the EZ pools wired in');
    // Regeneration after a reset yields fresh, usable archetypes (dev-HMR path).
    const again = await EzForest.ensureEzArchetypes();
    assert(Array.isArray(again) && again.length >= 3 && again !== before,
      'ensureEzArchetypes regenerates fresh archetypes after a reset');
  }

  // --- Teardown cancels an in-flight EZ build (disposeGame / dev-HMR) -----------
  {
    Trees.setEzForestEnabled(true);
    /** @type {(mod: unknown) => void} */
    let resolveImport = () => {};
    EzForest.__setEzModuleImporterForTests(
      () => new Promise((resolve) => { resolveImport = resolve; }));
    EzForest.resetEzForest();

    const scene = new THREE.Scene();
    Trees.addTrees(scene);
    const meshesBefore = scene.children.filter(c => c.name === 'forestInstanced').length;
    Trees.resetTreePools(); // disposeGame/HMR while the chunk is still in flight
    assert(Trees.treeCollidersReady() === true,
      'a teardown mid-load re-opens the collider gate immediately (not when the import lands)');

    // Let the stale load settle with the REAL module (already in Node's cache).
    resolveImport(await import('@dgreenheck/ez-tree'));
    await Trees.ezForestReady();
    const forest = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    assert(forest.length === meshesBefore &&
      !forest.some(m => m.userData.forestPart === 'ezBranches'),
      'a teardown mid-load cancels the EZ build (nothing appended to the disposed scene)',
      `${forest.length} meshes, unchanged`);
    assert(Trees.treeCollidersReady() === true,
      'the collider gate re-opens after a cancelled build settles');

    EzForest.__setEzModuleImporterForTests(null);
    EzForest.resetEzForest();
    Trees.setEzForestEnabled(null);
  }

  // --- A flag-off rebuild invalidates a still-pending EZ build ------------------
  {
    Trees.setEzForestEnabled(true);
    /** @type {(mod: unknown) => void} */
    let resolveImport = () => {};
    EzForest.__setEzModuleImporterForTests(
      () => new Promise((resolve) => { resolveImport = resolve; }));
    EzForest.resetEzForest();

    const scene = new THREE.Scene();
    Trees.addTrees(scene); // schedules an EZ build that stays in flight
    Trees.setEzForestEnabled(false);
    Trees.addTrees(scene); // stylized rebuild — must stale the pending EZ build
    assert(Trees.treeCollidersReady() === true,
      'a stylized rebuild re-arms the colliders immediately (the staled EZ build settles eagerly)');

    resolveImport(await import('@dgreenheck/ez-tree'));
    await Trees.ezForestReady();
    const forest = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    const parts = new Set(forest.map(m => m.userData.forestPart));
    assert(parts.has('trunk') && parts.has('cone') && !parts.has('ezBranches'),
      'a flag-off rebuild stales the pending EZ build (no EZ meshes over the stylized forest)',
      [...parts].sort().join(', '));
    assert(Trees.treeCollidersReady() === true,
      'the collider gate is open after the staled build settles');

    EzForest.__setEzModuleImporterForTests(null);
    EzForest.resetEzForest();
    Trees.setEzForestEnabled(null);
  }

  // --- A mid-load reset cancels the generation, not just the append -------------
  {
    /** @type {(mod: unknown) => void} */
    let resolveImport = () => {};
    EzForest.__setEzModuleImporterForTests(
      () => new Promise((resolve) => { resolveImport = resolve; }));
    EzForest.resetEzForest();

    const pending = EzForest.ensureEzArchetypes();
    EzForest.resetEzForest(); // teardown while the chunk is still loading
    resolveImport(await import('@dgreenheck/ez-tree'));
    const result = await pending;
    assert(Array.isArray(result) && result.length === 0,
      'a generation cancelled by a mid-load reset resolves empty');
    assert(EzForest.getEzArchetypesSync() === null,
      'a cancelled generation does not repopulate the archetype cache (no orphaned geometries)');

    EzForest.__setEzModuleImporterForTests(null);
    EzForest.resetEzForest();
  }

  // --- Abandoning a stalled build arms colliders with a stylized forest, NOW ----
  // (the run-start timeout path: the run must never begin without visible,
  // collidable trees, even when the chunk fetch hangs without rejecting)
  {
    Trees.setEzForestEnabled(true);
    /** @type {(mod: unknown) => void} */
    let resolveImport = () => {};
    EzForest.__setEzModuleImporterForTests(
      () => new Promise((resolve) => { resolveImport = resolve; }));
    EzForest.resetEzForest();

    const scene = new THREE.Scene();
    Trees.addTrees(scene); // EZ build pending, colliders gated
    assert(Trees.treeCollidersReady() === false,
      'precondition: colliders are gated while the chunk hangs');

    const abandoned = Trees.abandonPendingEzBuild();
    const forest = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    const parts = new Set(forest.map(m => m.userData.forestPart));
    assert(abandoned === true && parts.has('trunk') && parts.has('cone'),
      'abandoning a stalled build constructs the stylized forest synchronously',
      [...parts].sort().join(', '));
    assert(Trees.treeCollidersReady() === true,
      'colliders re-arm the moment the stalled build is abandoned');
    assert(Trees.abandonPendingEzBuild() === false,
      'abandoning twice is a no-op');

    // The hung fetch finally settles: the abandoned BUILD stays inert (no double
    // append, no double collider decrement) — but the tagged fallback UPGRADES in
    // place to the EZ forest (the mobile cone-trees fix): exactly one forest, the
    // cones gone, colliders still armed.
    resolveImport(await import('@dgreenheck/ez-tree'));
    await Trees.ezForestReady();
    const after = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    const afterParts = new Set(after.map(m => m.userData.forestPart));
    assert(afterParts.has('ezBranches') && !afterParts.has('cone') && !afterParts.has('trunk') &&
      !after.some(m => m.userData.ezFallbackTree) &&
      Trees.treeCollidersReady() === true,
      'the late chunk upgrades the fallback to ONE EZ forest (abandoned build itself stays inert)',
      [...afterParts].sort().join(', '));

    EzForest.__setEzModuleImporterForTests(null);
    EzForest.resetEzForest();
    Trees.setEzForestEnabled(null);
  }

  // --- Double-schedule + stalled chunk: the superseded build must not hold the gate
  // Back-to-back addTrees calls on one scene (a restart / re-init — and, before
  // #397 removed the second collision build, every normal scene setup) stale the
  // first build via the second's re-init token bump, but its own finally can't
  // run while the chunk import hangs — its collider accounting must settle eagerly,
  // or abandonPendingEzBuild would re-arm only the latest build and the run-start
  // timeout would begin the run with tree collision disabled (#282 PR 3 review, P1).
  {
    Trees.setEzForestEnabled(true);
    /** @type {(mod: unknown) => void} */
    let resolveImport = () => {};
    EzForest.__setEzModuleImporterForTests(
      () => new Promise((resolve) => { resolveImport = resolve; }));
    EzForest.resetEzForest();

    const scene = new THREE.Scene();
    Trees.addTrees(scene); // build 1 (createTerrain's call in the real setup)
    Trees.addTrees(scene); // build 2 supersedes it; build 1 must settle eagerly
    assert(Trees.treeCollidersReady() === false,
      'precondition: the live (second) build gates the colliders while the chunk hangs');

    const abandoned = Trees.abandonPendingEzBuild();
    assert(abandoned === true && Trees.treeCollidersReady() === true,
      'abandoning after a double-schedule re-arms the colliders (a superseded build cannot hold the gate)');
    const forest = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    const parts = new Set(forest.map(m => m.userData.forestPart));
    assert(parts.has('trunk') && parts.has('cone'),
      'the stylized fallback forest is visible after the double-schedule abandon',
      [...parts].sort().join(', '));

    // The hung fetch finally lands: neither stalled BUILD may append over the
    // fallback (no double forest, no double collider decrement) — the single
    // upgrade path swaps the fallback for exactly one EZ forest.
    resolveImport(await import('@dgreenheck/ez-tree'));
    await Trees.ezForestReady();
    const after = /** @type {any[]} */ (scene.children.filter(c => c.name === 'forestInstanced'));
    const afterParts = new Set(after.map(m => m.userData.forestPart));
    const ezBranchMeshCount = after.filter(m => m.userData.forestPart === 'ezBranches')
      .reduce((n, m) => n + m.count, 0);
    assert(afterParts.has('ezBranches') && !afterParts.has('cone') && !afterParts.has('trunk') &&
      !after.some(m => m.userData.ezFallbackTree) &&
      ezBranchMeshCount === Trees.getTreeLoadState().count &&
      Trees.treeCollidersReady() === true,
      'the late chunk upgrades to ONE EZ forest (stalled builds stay inert, instance count matches the registry)',
      `${ezBranchMeshCount} EZ instances, parts: ${[...afterParts].sort().join(', ')}`);

    EzForest.__setEzModuleImporterForTests(null);
    EzForest.resetEzForest();
    Trees.setEzForestEnabled(null);
  }

  // Exercise the adapter against the INSTALLED dependency, including a simulated
  // upstream shape drift. The previous guard checked only the Tree constructor;
  // strings in numeric fields were silently overwritten/coerced into valid output.
  {
    const installed = await import('@dgreenheck/ez-tree');
    // Compare the exported options path to the SDK's original loadPreset,
    // including all near/far geometry buffers. Count generation calls so
    // falling back to building and discarding a stock mesh cannot go unnoticed.
    const strict = require('node:assert/strict');
    let generated = 0;
    class CountedTree extends installed.Tree {
      generate() {
        generated++;
        super.generate();
      }
    }
    EzForest.resetEzForest();
    const presets = structuredClone(installed.TreePreset);
    EzForest.__setEzModuleImporterForTests(() => Promise.resolve({ Tree: CountedTree, TreePreset: presets }));
    const tuned = await EzForest.ensureEzArchetypes();
    strict.equal(generated, EzForest.EZ_SPECIES_COUNT * 2);
    strict.deepEqual(presets, installed.TreePreset, 'tuning leaves the shared recipes untouched');
    EzForest.resetEzForest();
    EzForest.__setEzModuleImporterForTests(() => Promise.resolve({ Tree: installed.Tree }));
    const reference = await EzForest.ensureEzArchetypes();
    strict.equal(reference.length, tuned.length);
    for (const [i, expected] of reference.entries()) {
      const actual = tuned[i];
      strict.equal(actual.height, expected.height);
      strict.equal(actual.leafMap, expected.leafMap);
      strict.deepEqual(actual.snowAnchors, expected.snowAnchors);
      for (const part of /** @type {const} */ (['branches', 'leaves'])) {
        const a = actual[part], b = expected[part];
        strict.deepEqual(a.index.array, b.index.array);
        strict.deepEqual(Object.keys(a.attributes), Object.keys(b.attributes));
        for (const key of Object.keys(b.attributes)) {
          strict.deepEqual(a.getAttribute(key).array, b.getAttribute(key).array);
        }
      }
    }
    EzForest.resetEzForest();
    for (const stage of ['constructor', 'preset']) {
      let disposed = 0;
      class ChangedTree extends installed.Tree {
        constructor() {
          super();
          this.branchesMesh.geometry.addEventListener('dispose', () => { disposed++; });
          this.leavesMesh.geometry.addEventListener('dispose', () => { disposed++; });
          // Inject malformed third-party data without claiming it matches the SDK.
          if (stage === 'constructor') Reflect.set(this.options.leaves, 'size', '1');
        }
        loadPreset(name) {
          super.loadPreset(name);
          if (stage === 'preset') {
            disposed = 0; // loadPreset already disposed the constructor's empty geometry.
            this.branchesMesh.geometry.addEventListener('dispose', () => { disposed++; });
            this.leavesMesh.geometry.addEventListener('dispose', () => { disposed++; });
            Reflect.set(this.options.branch.children, '1', '0');
          }
        }
      }
      EzForest.resetEzForest();
      EzForest.__setEzModuleImporterForTests(() => Promise.resolve({ Tree: ChangedTree }));
      let rejected = false;
      try { await EzForest.ensureEzArchetypes(); }
      catch (error) { rejected = /incompatible ez-tree instance/.test(String(error)); }
      assert(rejected, `${stage} shape drift is rejected before numeric coercion`);
      assert(disposed === 2, `${stage} rejection releases both allocated geometries`);
      assert(EzForest.getEzArchetypesSync() === null, 'a rejected adapter leaves no partial archetype cache');
    }

    let instances = 0, completedDisposals = 0, textureDisposals = 0;
    const watchedTextures = new Set();
    const onTextureDispose = () => { textureDisposals++; };
    class LaterChangedTree extends installed.Tree {
      constructor() {
        super();
        this.generations = 0;
        instances++;
        if (instances === 2) Reflect.set(this.options.leaves, 'size', NaN);
      }
      generate() {
        super.generate();
        this.generations++;
        // loadPreset generates once itself; watch only the final tuned archetype.
        if (this.generations !== 2) return;
        this.branchesMesh.geometry.addEventListener('dispose', () => { completedDisposals++; });
        this.leavesMesh.geometry.addEventListener('dispose', () => { completedDisposals++; });
        const material = this.leavesMesh.material;
        if (material instanceof THREE.MeshPhongMaterial && material.map) {
          watchedTextures.add(material.map);
          material.map.addEventListener('dispose', onTextureDispose);
        }
      }
    }
    EzForest.resetEzForest();
    EzForest.__setEzModuleImporterForTests(() => Promise.resolve({ Tree: LaterChangedTree }));
    let rejectedLaterSpecies = false;
    try { await EzForest.ensureEzArchetypes(); }
    catch { rejectedLaterSpecies = true; }
    assert(rejectedLaterSpecies && completedDisposals === 2,
      'a later species failure releases geometries from completed earlier archetypes');
    assert(textureDisposals === 0, 'rejection cleanup preserves the dependency shared texture cache');
    for (const texture of watchedTextures) texture.removeEventListener('dispose', onTextureDispose);
    EzForest.resetEzForest();
    EzForest.__setEzModuleImporterForTests(null);
    const restored = await EzForest.ensureEzArchetypes();
    assert(restored.length === EzForest.EZ_SPECIES_COUNT * 2,
      'the installed dependency passes the complete adapter contract after rejected imports');
    EzForest.resetEzForest();
  }

  console.log(`\n=================================`);
  console.log(`EZ forest tests completed: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

/** Tiny seeded PRNG with a draw counter (stream-neutrality assertions). */
function mulberry(seed) {
  let s = seed >>> 0;
  const state = {
    draws: 0,
    next() {
      state.draws++;
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
  };
  return state;
}

main().catch((err) => {
  console.error('EZ forest test harness crashed:', err);
  process.exit(1);
});

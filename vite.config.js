import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import ts from 'typescript';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const outDir = 'dist';

// A waiting worker still serves the previous HTML + bundled game, while the
// score scripts are network-only. Keep each shell's entire scoring graph at
// stable URLs, including relative imports that an HTTP cache may retain.
const scoreVersion = 8;

function versionScoreScripts() {
  return {
    name: 'version-score-scripts',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(/src="src\/boot\/(local-auth|firebase-bootstrap)\.js"/g,
        `src="scores-v${scoreVersion}/boot/$1.js"`);
    }
  };
}

async function publishScoreScripts(distDir) {
  const src = path.join(distDir, 'src');
  const bootstrap = await readFile(path.join(src, 'boot/firebase-bootstrap.js'), 'utf8');
  const authEntry = "authScript.src = 'src/auth.js'";
  if (!bootstrap.includes(authEntry)) throw new Error('Review the score bootstrap entry path');

  // v4–v8 share the same score shape, validators and floors. Keep the ESM
  // graph and classic fallback for each shell on the same fixed version.
  // Never choose a version from a submitted time, run stamp or query string.
  async function pinScoreVersion(dir, version) {
    for (const name of ['run-context.js', 'boot/local-auth.js']) {
      const file = path.join(dir, name);
      const code = await readFile(file, 'utf8');
      const declaration = `const PHYSICS_VERSION = ${scoreVersion};`;
      if (!code.includes(declaration)) throw new Error(`Review cached score compatibility for ${name}`);
      await writeFile(file, code.replace(declaration, `const PHYSICS_VERSION = ${version};`));
    }
  }

  // Every shell that named a versioned folder can still be waiting on a device.
  for (const version of [5, 6, 7, scoreVersion]) {
    const scoreDir = `scores-v${version}`;
    const scores = path.join(distDir, scoreDir);
    await mkdir(path.join(scores, 'boot'), { recursive: true });
    await writeFile(path.join(scores, 'boot/firebase-bootstrap.js'),
      bootstrap.replace(authEntry, `authScript.src = '${scoreDir}/auth.js'`));
    await cp(path.join(src, 'boot/local-auth.js'), path.join(scores, 'boot/local-auth.js'));
    await copyModuleGraph(src, scores, 'auth.js');
    if (version !== scoreVersion) await pinScoreVersion(scores, version);

    // Bundle only after pinning the version. Keep the dependency files for
    // cached copies of the old auth.js, and keep the SDK on its existing CDN.
    const entry = path.join(scores, 'auth.js');
    const bundle = await rolldown({ input: entry, external: [/^https:\/\/www\.gstatic\.com\/firebasejs\//] });
    try {
      const { output } = await bundle.generate({ format: 'es', minify: true });
      if (output.length !== 1 || output[0].type !== 'chunk') {
        throw new Error(`Expected a single ${scoreDir}/auth.js bundle`);
      }
      await writeFile(entry, output[0].code);
    } finally {
      await bundle.close();
    }
  }

  // Only the v4 shell has these unversioned boot tags. The standalone
  // auth page and direct imports must still use the current version.
  await pinScoreVersion(src,
    `typeof document !== 'undefined' && document.querySelector('script[src="src/boot/local-auth.js"]') ? 4 : ${scoreVersion}`);
}

// Replace the placeholder build-id meta in index.html with the actual build
// timestamp, so the badge on the start screen can never go stale. Computed once
// when the config is evaluated: build time for `vite build`, server-start time
// for the dev/preview/puppeteer servers. Runs in both serve and build (no
// `apply`), and only rewrites the meta content — index.html is otherwise
// untouched and is emitted by Vite itself (copyStaticAppFiles does not copy it).
function injectBuildId() {
  const buildId = `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  return {
    name: 'inject-build-id',
    transformIndexHtml(html) {
      return html.replace(
        /(<meta name="build-id" content=")[^"]*(">)/,
        `$1${buildId}$2`
      );
    }
  };
}

// ez-tree 1.1.0 eagerly embeds 20 images in its ESM entry. SnowGlider keeps
// only the pine needle sprite. Bark is procedural and every recipe is a pine.
// Retain the texture objects (including their THREE UUID draws) by replacing
// the unused bytes with one transparent pixel. Match the retained PNG by
// content, never by minified variable name, size, or order in the bundle.
// This load hook leaves the installed package and its generator untouched.
/** @returns {import('vite').Plugin} */
function pineOnlyTextures() {
  const transparent = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  return {
    name: 'pine-only-textures',
    enforce: 'pre',
    async load(id) {
      const [entry] = id.split('?');
      if (!entry.endsWith('/@dgreenheck/ez-tree/build/ez-tree.es.js')) return null;
      const sprite = path.resolve(path.dirname(entry), '../src/lib/assets/leaves/pine_color.png');
      const pine = 'data:image/png;base64,' + await readFile(sprite, 'base64');
      const source = await readFile(entry, 'utf8');
      let retained = 0;
      let discarded = 0;
      const code = source.replace(/data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+/g, (uri) => {
        if (uri === pine) {
          retained++;
          return uri;
        }
        discarded++;
        return transparent;
      });
      if (retained !== 1 || discarded !== 19) {
        throw new Error('Unexpected ez-tree texture inventory. Recheck the pine-only adapter.');
      }
      return code;
    }
  };
}

function copyStaticAppFiles() {
  const entries = [
    ['src', 'src'],
    ['node_modules/uqr/dist/index.mjs', 'node_modules/uqr/dist/index.mjs'],
    ['assets', 'assets'],
    ['tests', 'tests'],
    ['auth.html', 'auth.html'],
    ['CNAME', 'CNAME'],
    ['LICENSE', 'LICENSE'],
    ['README.md', 'README.md'],
    ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md']
  ];

  return {
    name: 'copy-static-app-files',
    apply: 'build',
    async closeBundle() {
      const distDir = path.join(rootDir, outDir);
      await mkdir(distDir, { recursive: true });

      await Promise.all(entries.map(([from, to]) => {
        return cp(path.join(rootDir, from), path.join(distDir, to), {
          recursive: true,
          force: true
        });
      }));

      await rm(path.join(distDir, 'tests', 'verification'), {
        recursive: true,
        force: true
      });

      // Publish the three.js ESM build the page import map points at
      // (`/node_modules/three/build/three.module.min.js`). The bundled game never
      // hits the import map (Vite inlines three into the hashed chunk), but the
      // verbatim-copied browser tests in dist/tests load as `<script type="module">`
      // and import bare `three`, so on Pages — where node_modules is NOT published —
      // they'd 404 and the `?test=…` entry points would fail before registering
      // their window.run*Tests hooks. Since three@0.184 the module build is no
      // longer self-contained — `three.module.min.js` imports `./three.core.min.js`
      // (and a later release could split further) — so follow the relative-import
      // graph and copy every referenced build file, not just the entry. Still only
      // the three build dir, never all of node_modules (issue #84).
      const threeBuildRel = path.join('node_modules', 'three', 'build');
      await mkdir(path.join(distDir, threeBuildRel), { recursive: true });
      await copyModuleGraph(
        path.join(rootDir, threeBuildRel),
        path.join(distDir, threeBuildRel),
        'three.module.min.js'
      );

      await transpileCopiedTypeScriptSources(path.join(distDir, 'src'));
      await rewriteCopiedThreeImports(path.join(distDir, 'src'));
      await rewriteCopiedThreeImports(path.join(distDir, 'tests'));
      await publishScoreScripts(distDir);
    }
  };
}

// Copy a three.js build entry file plus everything it pulls in through relative
// (`./…`) import specifiers, transitively. three's ESM build was a single
// self-contained file through r160 but split into `three.module.min.js` +
// `three.core.min.js` by 0.184, so publishing only the entry leaves the deployed
// `?test=…` pages 404-ing the core chunk. Walking the local import graph copies
// exactly the referenced sibling files (and survives any further split) without
// pulling in unrelated build artifacts (webgpu/tsl/etc.).
async function copyModuleGraph(srcBuildDir, destBuildDir, entryFile) {
  const seen = new Set();
  const queue = [entryFile];

  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);

    const source = await readFile(path.join(srcBuildDir, name), 'utf8');
    await mkdir(path.dirname(path.join(destBuildDir, name)), { recursive: true });
    await writeFile(path.join(destBuildDir, name), source);

    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith('./') && !fileName.startsWith('../')) continue;
      const child = path.normalize(path.join(path.dirname(name), fileName));
      if (child.startsWith('..')) throw new Error(`Import outside module directory: ${child}`);
      queue.push(child);
    }
  }
}

async function transpileCopiedTypeScriptSources(srcDir) {
  const entries = await readdir(srcDir, { withFileTypes: true });

  await Promise.all(entries.map(async (entry) => {
    const filePath = path.join(srcDir, entry.name);

    if (entry.isDirectory()) {
      await transpileCopiedTypeScriptSources(filePath);
      return;
    }

    if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) {
      return;
    }

    const source = await readFile(filePath, 'utf8');
    const result = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        sourceMap: false,
        target: ts.ScriptTarget.ES2022
      },
      fileName: filePath
    });

    await writeFile(filePath.replace(/\.ts$/, '.js'), result.outputText);
    await rm(filePath, { force: true });
  }));
}

async function rewriteCopiedThreeImports(dir) {
  const entries = await readdir(dir, { withFileTypes: true });

  await Promise.all(entries.map(async (entry) => {
    const filePath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      await rewriteCopiedThreeImports(filePath);
      return;
    }

    if (!entry.isFile() || !entry.name.endsWith('.js')) {
      return;
    }

    const source = await readFile(filePath, 'utf8');
    const rewritten = source
      .replace(/(from\s+['"])uqr(['"])/g, '$1/node_modules/uqr/dist/index.mjs$2')
      .replace(/(from\s+['"])three(['"])/g, '$1/node_modules/three/build/three.module.min.js$2')
      .replace(/(import\s*\(\s*['"])three(['"]\s*\))/g, '$1/node_modules/three/build/three.module.min.js$2');

    if (rewritten !== source) {
      await writeFile(filePath, rewritten);
    }
  }));
}

export default defineConfig({
  base: '/',
  // In dev, let the same load hook see the package before any prebundling.
  optimizeDeps: { exclude: ['@dgreenheck/ez-tree'] },
  build: {
    outDir,
    sourcemap: true,
    rollupOptions: {
      // The menu needs only THREE.REVISION, which Rolldown can inline.
      // A separate core also keeps the pine chunk independent of menu edits
      // and lets Vite preload it while the main thread builds terrain.
      output: {
        codeSplitting: {
          groups: [{ name: 'three-core', test: /three\/build\/three\.core\.js$/ }]
        }
      },
      input: {
        // index.html is Vite's HTML entry. As of Phase 2.1 (issue #84) it loads
        // the ES-module bundle via `<script type="module" src="src/main.ts">`,
        // so Vite discovers src/main.ts (and its imports: three + avalanche.ts)
        // from the page itself and emits one hashed chunk referenced by
        // dist/index.html — no separate standalone input needed anymore.
        index: path.resolve(rootDir, 'index.html')
      }
    }
  },
  plugins: [
    injectBuildId(),
    versionScoreScripts(),
    pineOnlyTextures(),
    // PWA service worker (issue #358, PR 3). `injectManifest` lets us hand-author the
    // routing in src/pwa/sw.ts (rather than generateSW) — REQUIRED here because dist/
    // also carries the copied src/, tests/, node_modules/three, auth.html and a large
    // MP3 for the deployed browser suites, which must NEVER be precached. The precache
    // globs are therefore tightly scoped to the true app shell (index.html + the hashed
    // Vite chunks/css + the PR-2 manifest/icons) with defensive globIgnores; the
    // build-artifact test (tests/pwa-build-artifact-tests.js) + verify-pages-dist.sh
    // fail the build if anything forbidden leaks into the generated precache list.
    // Placed BEFORE copyStaticAppFiles so it globs dist while it still holds only the
    // real bundle output — the copied src/tests aren't there yet.
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src/pwa',
      filename: 'sw.ts',
      // We ship our own manifest (public/manifest.webmanifest, PR 2) and register the
      // SW ourselves (src/pwa/register-sw.ts), so disable the plugin's copies.
      manifest: false,
      injectRegister: false,
      injectManifest: {
        globPatterns: ['index.html', 'manifest.webmanifest', 'assets/*.js', 'assets/*.css', 'icons/*.svg'],
        // Keep the pine-only chunk lazy. sw.ts caches it (CacheFirst) after
        // the first online visit. Cone trees cover an offline first run.
        globIgnores: [
          '**/*.map',
          'assets/**/*.mp3',
          'assets/ez-tree*.js',
          'auth.html',
          'src/**',
          'tests/**',
          'node_modules/**',
          'README.md',
          'LICENSE',
          'THIRD_PARTY_NOTICES.md',
        ],
      },
      devOptions: { enabled: false },
    }),
    copyStaticAppFiles()
  ]
});

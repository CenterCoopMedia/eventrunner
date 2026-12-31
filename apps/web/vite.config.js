// Vite config for the attendee/admin frontend.
//
// GENERATED_DIR: deploy-time generation (scripts/generate-content.cjs, §8.6)
// writes snapshot files to an out-of-tree directory instead of overwriting
// the committed synthetic demo copy. A real deploy passes that directory.
// Demo mode ignores it and uses the committed snapshot in src/generated,
// which keeps a specimen or demo build from embedding a client export (§8.1).
//
// Every source import of snapshot data goes through the `@generated` alias
// so the override applies to the whole app, theme.css included.
import { defineConfig, loadEnv, normalizePath, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';
import { parseEventPublicBase } from 'shared/config/publicBase';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { resolveGeneratedDir } from './generatedDir.js';
import { buildVersion } from 'shared/buildVersion';
import { criticalFontTags } from './criticalFonts.js';
import { siteLookTags } from './siteLookTags.js';
import { storagePreconnectTags } from './storagePreconnect.js';
import { heroPreload } from './heroPreload.js';
import { snapshotHtml } from './snapshotHtml.js';
import { specimenBoundary } from './specimenBoundary.js';
import { treeShaking } from './treeShaking.js';
import { isDemoModeFlag } from './src/lib/demoModeFlag.js';
import { offlineBundle } from './offlineBundle.js';
import shellTitle from './shellTitle.js';
import { copyStamp } from './copyStamp.js';
import loadingScreen from './loadingScreen.js';
import { signInDomain } from './signInDomain.js';
import { whatsNewId } from './whatsNewId.js';
import { keepConnections } from './keepConnections.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// react-router's package exports name only its development build, whose
// warnings and dev checks ship to every reader in the first-paint chunk. The
// production build has the same API without them (#957: 505 gzip bytes).
// Builds only: the dev server and tests keep the warnings.
const reactRouterProduction = path.join(
  path.dirname(createRequire(import.meta.url).resolve('react-router/package.json')),
  'dist/production/index.mjs',
);
const generatedDir = resolveGeneratedDir(process.env, path.resolve(here, 'src/generated'));
const entryModule = normalizePath(path.resolve(here, 'src/main.jsx'));
const firebaseModule = normalizePath(path.resolve(here, 'src/firebase.js'));
const pageFramesModule = normalizePath(path.resolve(here, 'src/components/routeFrames.jsx'));
const scheduleModule = normalizePath(path.resolve(here, 'src/pages/Schedule.jsx'));
const speakersModule = normalizePath(path.resolve(here, 'src/pages/Speakers.jsx'));

// Vite 8 bundles with Rolldown. Rollup put every module the entry imports
// statically into the entry chunk. Rolldown splits the same modules into one
// small common chunk per set of importers: about 40 files on first paint, and
// about 8 kB more gzip, because small files compress worse. This group puts
// the static import graph of src/main.jsx back into one chunk, so first paint
// loads the entry, the Rolldown runtime and this chunk. Lazy routes still
// split as before. CSS stays with Vite's CSS plugin.
const staticModules = new WeakMap();
function staticImportGraph(context, entry = entryModule) {
  const cached = staticModules.get(context)?.get(entry);
  if (cached) return cached;
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const id = queue.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const info = context.getModuleInfo(id);
    if (info) queue.push(...info.importedIds);
  }
  if (!staticModules.has(context)) staticModules.set(context, new Map());
  staticModules.get(context).set(entry, seen);
  return seen;
}

function eventAssetBase(mode) {
  const env = loadEnv(mode, here, ['VITE_EVENT_PUBLIC_URL', 'VITE_DEMO_MODE', 'VITE_FIREBASE_PROJECT_ID']);
  if (isDemoModeFlag(env.VITE_DEMO_MODE)) return undefined;
  const { mount, assetBase } = parseEventPublicBase(env.VITE_EVENT_PUBLIC_URL);
  if (mount && !env.VITE_FIREBASE_PROJECT_ID?.trim()) {
    throw new Error('VITE_FIREBASE_PROJECT_ID is required for a mounted event');
  }
  return assetBase;
}

// The site's mount, which keys the loading screen's once-per-visit mark.
function eventMount(mode) {
  const env = loadEnv(mode, here, ['VITE_EVENT_PUBLIC_URL', 'VITE_DEMO_MODE']);
  return isDemoModeFlag(env.VITE_DEMO_MODE) ? '' : parseEventPublicBase(env.VITE_EVENT_PUBLIC_URL).mount;
}

function nonBlockingEntry(demo) {
  let base;
  return {
    name: 'non-blocking-entry',
    apply: 'build',
    configResolved(config) { base = config.base; },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        // A page other than home first draws its wait in its own frame
        // (src/main.jsx), so it fetches the frames beside the entry.
        // The demo's entry asks for them itself. Its HTML holds drawn pages and is
        // just under one round trip (14,600 bytes) in the Lighthouse check; these
        // bytes add a second one, and 150 ms to its largest paint.
        // A test page built with this config has its own entry and no frames.
        const chunkWith = (id) => Object.values(bundle).find((file) => file.moduleIds?.includes(id));
        const framesChunk = chunkWith(entryModule) ? chunkWith(pageFramesModule) : null;
        if (framesChunk === undefined) throw new Error('The build has no page-frames chunk (src/lib/pageFrames.js)');
        // The frames draw while a page loads. A stylesheet of their own comes
        // after that and moves the page, so their rules belong in index.css.
        const late = [...(framesChunk?.viteMetadata?.importedCss ?? [])];
        if (late.length) {
          const message = `The page frames load a stylesheet after they draw: ${late.join(', ')}`;
          // The demo build ends with a later step's own error in place of this one.
          console.error(message);
          throw new Error(message);
        }
        const frames = demo ? null : framesChunk;
        // A held parser-inserted entry script keeps the document loading and
        // Chrome can withhold its accessibility updates. Fetch the same entry
        // from the head and import it without holding the document open.
        return {
          html: html.replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/g,
            '<link rel="modulepreload" crossorigin href="$1" data-app-entry>'),
          tags: [{
            tag: 'script',
            attrs: { 'data-app-entry': true },
            children: `for (const entry of document.querySelectorAll("link[data-app-entry]")) {
  import(entry.href).catch((error) => console.error(error));
}
${!frames ? '' : `if (!/^(admin(\\/|$)|$)/.test(location.pathname.slice(${base.length}))) {
  document.head.append(Object.assign(document.createElement("link"), { rel: "modulepreload", crossOrigin: "", href: ${JSON.stringify(base + frames.fileName)} }));
}`}`,
            injectTo: 'body',
          }],
        };
      },
    },
  };
}

/** Ask for the fonts of the first screen with the page. */
function snapshotFontPreloads() {
  let base = '/';
  return {
    name: 'snapshot-font-preloads',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: 'pre',
      async handler() {
        const { theme, launch } = await import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, 'eventConfig.js')).href);
        return criticalFontTags(readFileSync(path.join(generatedDir, 'theme.css'), 'utf8'), { theme, launch, base });
      },
    },
  };
}

export default defineConfig(({ command, isSsrBuild, mode }) => ({
  base: eventAssetBase(mode),
  define: { __WHATS_NEW_ID__: JSON.stringify(whatsNewId()) },
  plugins: [treeShaking(), react(), keepConnections(), snapshotFontPreloads(), siteLookTags({ generatedDir }), {
    name: 'storage-preconnect',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      handler() {
        const env = loadEnv(mode, here, 'VITE_');
        return storagePreconnectTags({ bucket: env.VITE_FIREBASE_STORAGE_BUCKET, demo: isDemoModeFlag(env.VITE_DEMO_MODE) });
      },
    },
  }, heroPreload({ generatedDir, envDir: here }), {
    // The e2e suite's emulator build names itself, so a deploy can refuse
    // it (scripts/check-web-bundle.cjs). No other build has the tag.
    name: 'e2e-emulator-build-marker',
    apply: 'build',
    transformIndexHtml() {
      if (loadEnv(mode, here, 'VITE_E2E_EMULATOR_BUILD').VITE_E2E_EMULATOR_BUILD !== 'true') return [];
      return [{ tag: 'meta', attrs: { name: 'eventrunner-build', content: 'e2e-emulators' }, injectTo: 'head' }];
    },
  }, nonBlockingEntry(isDemoModeFlag(loadEnv(mode, here, 'VITE_DEMO_MODE').VITE_DEMO_MODE)), shellTitle({ generatedDir }), copyStamp({ generatedDir }),
  loadingScreen({ generatedDir, bucket: loadEnv(mode, here, 'VITE_').VITE_FIREBASE_STORAGE_BUCKET ?? '', site: eventMount(mode) }), snapshotHtml(), specimenBoundary(), signInDomain({ envDir: here }), buildVersion(process.env.EVENT_BUILD_COMMIT),
  offlineBundle({
    root: here,
    generatedDir,
    project: isDemoModeFlag(loadEnv(mode, here, 'VITE_DEMO_MODE').VITE_DEMO_MODE)
      ? null : loadEnv(mode, here, 'VITE_FIREBASE_PROJECT_ID').VITE_FIREBASE_PROJECT_ID,
  })],
  // `shared` is a linked workspace package whose ESM entries re-export CJS
  // sources; linked deps skip prebundling by default, which would break the
  // dev server's CJS interop. Builds and vitest handle it either way.
  optimizeDeps: {
    include: [
      'shared/time',
      'shared/eventDateTime',
      'shared/pitch',
      'shared/pitchCall',
      'shared/delivery',
      'shared/pitchForm',
      'shared/speakerLogistics',
      'shared/speakerDiscussion',
      'shared/registrationForm',
      'shared/promoCodes',
      'shared/registration',
      'shared/announcement',
      'shared/richText',
      'shared/richTextContent',
      'shared/config',
      'shared/config/dayOrder',
      'shared/config/dataDeletion',
      'shared/config/lifecycle',
      'shared/config/publicPath',
      'shared/requestIntent',
      'shared/siteReadCalls',
      'shared/config/socialAccounts',
      'shared/routing',
      'shared/page',
      'shared/pageEditing',
      'shared/pageTemplates',
      'shared/blockTypes',
      'shared/pageMetadata',
      'shared/homepageMetadata',
      'shared/homepageTitle',
      'shared/profile',
      'shared/badges',
      'shared/badgeSelection',
      'shared/customBadgeSave',
      'shared/speaker',
      'shared/theme',
      'shared/themeAppearance',
      'shared/loadingScreen',
      'shared/presetRemapState',
      'shared/presetRemaps',
      'shared/urlSafety',
      'shared/socialPost',
      'shared/venue',
      'shared/venueFields',
      'shared/update',
      'shared/updateContent',
      'shared/seed',
      'shared/seedCount',
      'shared/settingsContent',
      'shared/siteMail',
      'shared/slug',
      'shared/sessionCancelled',
      'shared/nowNext',
      'shared/smallEvent',
      'shared/organizer',
      'shared/siteCoOrganizers',
      'shared/emailDesign',
      'shared/email',
      'shared/readiness',
      'shared/speakerReadiness',
      'shared/invoice',
      'shared/ics',
      'shared/zoneClock',
      'shared/imageSizes',
      'shared/imageCaption',
      'shared/comingSoonPage',
      'shared/comingSoonPageSchema',
      'shared/buttonStyle',
      'shared/ticketCommerce',
      'shared/ticketDays',
      'shared/recentMessages',
      'shared/pasteLimit',
      'shared/webVitals',
      'shared/contentLanguages',
      'shared/builtInSpanish',
      'shared/dayLabel',
      'shared/languageUrls',
    ],
  },
  build: isSsrBuild ? {} : {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              debugName: 'initial',
              name: (id, context) =>
                !/\.css(\?|$)/.test(id) && staticImportGraph(context).has(id) ? 'initial' : null,
            },
            {
              // What a page draws while it loads (src/lib/pageFrames.js), less
              // what the group above already holds.
              debugName: 'page-frames',
              name: (id, context) => !/\.css(\?|$)/.test(id)
                && staticImportGraph(context, pageFramesModule).has(id) ? 'page-frames' : null,
            },
            {
              debugName: 'firebase-sdk',
              name: (id, context) => (id === firebaseModule || id.includes('/node_modules/'))
                && staticImportGraph(context, firebaseModule).has(id) ? 'firebase-sdk' : null,
            },
            {
              debugName: 'public-program',
              name: (id, context) => {
                if (/\.css(\?|$)/.test(id)) return null;
                const schedule = staticImportGraph(context, scheduleModule).has(id);
                const speakers = staticImportGraph(context, speakersModule).has(id);
                return schedule && !speakers ? 'schedule' : speakers && !schedule ? 'speakers' : null;
              },
            },
          ],
        },
      },
    },
  },
  // A snapshot outside the repository (an e2e run's seeded one) is served too.
  server: {
    fs: { allow: [searchForWorkspaceRoot(here), generatedDir] },
    // The browser suite seeds its data after this server starts. The pages are
    // compiled in that time, not inside the first spec that opens each one: the
    // admin then took longer than a spec waits for a page (#2625).
    ...(process.env.VITE_USE_EMULATORS === 'true' ? { warmup: { clientFiles: ['./src/admin/AdminApp.jsx', './src/admin/pages/!(*.test).jsx', './src/pages/!(*.test).jsx'] } } : {}),
  },
  resolve: {
    alias: [
      ...(command === 'build' ? [{ find: /^react-router$/, replacement: reactRouterProduction }] : []),
      { find: '@generated', replacement: generatedDir },
      { find: '@screenshot-ui', replacement: path.resolve(here, '../../packages/shared/src/screenshot-ui') },
      // The demo has one static crawler document. Keep hosted locale metadata
      // out of its import graph.
      {
        find: '@route-title',
        replacement: path.resolve(here, isDemoModeFlag(loadEnv(mode, here, 'VITE_DEMO_MODE').VITE_DEMO_MODE)
          ? 'src/components/RouteTitle.jsx'
          : 'src/components/HostedRouteTitle.jsx'),
      },
      { find: '@', replacement: path.resolve(here, 'src') },
    ],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/stayLocal.js', './src/test/setup.js'],
    css: false,
    // Locally, half the cores. A worker per core left full-admin tests
    // about three times slower than alone, past their one-second waits and
    // five-second limits. CI keeps vitest's default for its runners.
    maxWorkers: process.env.CI ? undefined : '50%',
  },
}));

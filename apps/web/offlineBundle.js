import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { isCanonicalPagePath } from 'shared/routing';
import { criticalFontFiles } from './criticalFonts.js';
import { isNetworkOnlyPath } from './src/lib/offlineRoutes.js';
import { isAdminModule, isMapLibrary, networkOnlyPageModules, savedAppRoutes } from './routeModules.js';

export function offlineBundle({ root, generatedDir, project }) {
  const require = createRequire(path.join(root, 'vite.config.js'));
  let base;
  return {
    name: 'offline-public-inputs',
    apply: 'build',
    configResolved(config) { base = config.base; },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        if (!project || !bundle['index.html']) return;
        const { readGeneratedSnapshot } = require('../../scripts/write-site-files.cjs');
        const { collectPublicRoutes } = require('../../scripts/lib/site-manifest.cjs');
        const { OFFLINE_INPUTS_FILE } = require('../../scripts/lib/offline-public.cjs');
        const snapshot = await readGeneratedSnapshot({ generatedDir });
        const contentRoutes = snapshot.comingSoon ? [] : collectPublicRoutes(snapshot)
          .map((route) => route.path)
          .filter((route) => isCanonicalPagePath(route) && !isNetworkOnlyPath(route));
        const routes = [...contentRoutes, ...savedAppRoutes(root, contentRoutes)];
        const files = new Set(['app-shell.html', 'branding/favicon.svg', 'manifest.webmanifest']);
        // A saved page runs everything its entry can load, except the pages
        // whose routes need the network, the admin and the map library. The list
        // comes from the chunk graph, so code moved out of the initial chunk stays saved.
        const networkOnly = networkOnlyPageModules(root);
        const online = (id) => networkOnly.has(id) || isAdminModule(root, id) || isMapLibrary(id);
        // Rolldown's chunk.dynamicImports can name a file it later renamed,
        // so dynamic imports resolve through module IDs to their chunks.
        // A dynamically imported stylesheet (leaflet.css) is an asset, not a chunk.
        const chunkOf = new Map();
        const assetOf = new Map();
        for (const output of Object.values(bundle)) {
          if (output.type === 'chunk') for (const id of output.moduleIds) chunkOf.set(id, output.fileName);
          else for (const name of output.originalFileNames ?? []) assetOf.set(path.resolve(root, name), output.fileName);
        }
        const addChunk = (file) => {
          if (files.has(file)) return;
          const chunk = bundle[file];
          if (chunk?.type !== 'chunk') this.error(`Missing public offline chunk ${file}`);
          files.add(file);
          for (const css of chunk.viteMetadata?.importedCss ?? []) files.add(css);
          for (const dependency of chunk.imports) addChunk(dependency);
          for (const id of chunk.moduleIds) {
            for (const lazy of this.getModuleInfo(id)?.dynamicallyImportedIds ?? []) {
              if (online(lazy)) continue;
              if (chunkOf.has(lazy)) addChunk(chunkOf.get(lazy));
              else if (assetOf.has(lazy)) files.add(assetOf.get(lazy));
            }
          }
        };
        for (const asset of Object.values(bundle)) {
          if (asset.type === 'chunk' && asset.isEntry) addChunk(asset.fileName);
        }
        // Vite's HTML names the eagerly extracted CSS and critical font faces.
        const html = String(bundle['index.html'].source);
        for (const [, url] of html.matchAll(/href="([^"]+\.css)"/g)) {
          if (url.startsWith(base)) files.add(url.slice(base.length));
        }
        // The look stylesheet is linked at run time too, when the live theme
        // turns a look option on before the next build (siteLookSheet.js), and so
        // is the sheet of a style that has its own.
        for (const file of Object.keys(bundle)) {
          if (/(^|\/)siteLook[A-Z]?[a-z]*-[\w-]+\.css$/.test(file)) files.add(file);
        }
        const css = readFileSync(path.join(generatedDir, 'theme.css'), 'utf8');
        const { theme } = await import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, 'eventConfig.js')).href);
        const fonts = criticalFontFiles(css, theme);
        for (const file of [...fonts.everyPage, ...fonts.headline]) files.add(file.slice(1));
        this.emitFile({
          type: 'asset',
          fileName: OFFLINE_INPUTS_FILE,
          source: JSON.stringify({ project, base, routes: [...new Set(routes)].sort(),
            generatedAt: snapshot.snapshotGeneratedAt, files: [...files].sort() }),
        });
      },
    },
  };
}

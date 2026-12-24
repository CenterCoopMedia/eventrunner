import path from 'node:path';
import { readFileSync } from 'node:fs';
import { needsNetworkDocument } from './src/lib/offlineRoutes.js';

// A route call in src/routes.jsx: pageRoute('<path>', <importer that calls import('<page>')>, …).
const PAGE_ROUTE = /pageRoute\(\s*'([^']+)',\s*(?:\w+\(\s*)?\(\)\s*=>\s*import\('([^']+)'\)/g;

/**
 * Page modules whose routes need the network, so a saved public build
 * leaves their chunks out. A route this pattern cannot read stays saved.
 * @param {string} webRoot apps/web
 * @returns {Set<string>} absolute module paths
 */
export function networkOnlyPageModules(webRoot) {
  const src = path.join(webRoot, 'src');
  const routes = readFileSync(path.join(src, 'routes.jsx'), 'utf8');
  const modules = new Set();
  for (const [, route, page] of routes.matchAll(PAGE_ROUTE)) {
    if (needsNetworkDocument(`/${route}`, '')) modules.add(path.join(src, page));
  }
  return modules;
}

/**
 * Fixed app pages under a saved content page (/schedule/mine under
 * /schedule). The content manifest does not list them, but the saved app
 * renders them, so the worker serves its shell for them too.
 * @param {string} webRoot apps/web
 * @param {string[]} savedRoutes the content routes a saved build serves
 * @returns {string[]}
 */
export function savedAppRoutes(webRoot, savedRoutes) {
  const saved = new Set(savedRoutes);
  const routes = readFileSync(path.join(webRoot, 'src', 'routes.jsx'), 'utf8');
  return [...routes.matchAll(PAGE_ROUTE)].map(([, route]) => `/${route}`).filter((route) => {
    const parent = route.slice(0, route.lastIndexOf('/'));
    return /^(?:\/[\w-]+){2,}$/.test(route) && saved.has(parent) && !needsNetworkDocument(route, '');
  });
}

/** Whether a module is the admin's, which a saved public build never runs. */
export function isAdminModule(webRoot, id) {
  return id.startsWith(path.join(webRoot, 'src', 'admin') + path.sep);
}

/**
 * The map library, 163 KB that a page with no signal cannot use: the pictures
 * of the map come from openstreetmap.org. AreaMap.jsx then shows its message
 * and link, and a saved page with a signal loads the library from the site.
 */
export function isMapLibrary(id) {
  return id.includes(`${path.sep}node_modules${path.sep}leaflet${path.sep}`);
}

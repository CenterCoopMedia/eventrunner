// Two build-only transforms that let the bundler drop code no page uses. The
// dev server and the tests keep the original modules.

import { readFileSync } from 'node:fs';

const SHARED_CJS = /\/packages\/shared\/src\/.+\.cjs$/;
const SHARED_ESM = /\/packages\/shared\/src\/.+\.cjs\.js$/;
const REQUIRE = /^const (\w+|\{[^}]*\}) = require\('([^']+)'\);$/gm;
const EXPORTS = /^module\.exports = \{([^{}]*)\};\s*$/m;
const names = (list) => list.replace(/\/\/.*$/gm, '').split(',').map((name) => name.trim()).filter(Boolean);
const asClause = (name) => name.replace(/^(\w+)\s*:\s*(\w+)$/, '$1 as $2');

/**
 * A shared CommonJS module as the ES module it already describes, or null
 * when its imports or exports have another form. CommonJS exports are one
 * object, so the bundler must keep each of them and its name.
 *
 * @param {string} code
 * @returns {string|null}
 */
export function sharedModuleAsEsm(code) {
  const exported = code.match(EXPORTS);
  if (!exported) return null;
  const list = names(exported[1]);
  if (!list.every((name) => /^\w+(?:\s*:\s*\w+)?$/.test(name))) return null;
  const esm = code
    .replace(EXPORTS, () => `export { ${list.map((name) => name.replace(/^(\w+)\s*:\s*(\w+)$/, '$2 as $1')).join(', ')} };\nexport default { ${list.join(', ')} };\n`)
    .replace(REQUIRE, (_line, binding, from) => (binding.startsWith('{')
      ? `import { ${names(binding.slice(1, -1)).map(asClause).join(', ')} } from '${from}';`
      : `import ${binding} from '${from}';`));
  return /^[^/*\n]*(?:\brequire\(|\bmodule\.exports\b)/m.test(esm) ? null : esm;
}

/**
 * React Router's production file without the code this app cannot reach. The
 * app mounts the plain browser and hash routers, so what serves only a data
 * router (`RouterProvider`) or the server framework never draws: the route
 * error screens and the prefetch of a link's page. `Link` and the route
 * renderer name that code, so the bundler would keep it.
 *
 * The names that React's developer tools read go too, and the component
 * wrappers and classes are marked as free of side effects. Without that the
 * bundler keeps the ones no page imports.
 *
 * @param {string} code
 * @returns {string}
 */
export function plainRouter(code) {
  return code
    .replace(/^\w+\.displayName = "[^"]*";$/gm, '')
    .replace(/^(var \w+ = )(React\d*\.(?:forwardRef|createContext|memo)\()/gm, '$1/* @__PURE__ */ $2')
    .replace(/^(var \w+ = class extends )(React\d*\.Component)(?= \{$)/gm, '$1(/* @__PURE__ */ (() => $2)())')
    .replace(/^RenderErrorBoundary\.contextType = \w+;$/m, '')
    .replace(' || defaultErrorElement;', ';')
    .replace(/return dataRouterState && \(match\.route\.ErrorBoundary [^?]*\? [\s\S]*?\n {6}\) : getChildren\(\);/, 'return getChildren();')
    .replace('let dataRouterState = dataRouterOpts?.state;\n  if (matches == null)', 'const dataRouterState = null;\n  if (matches == null)')
    .replace(/^function PrefetchPageLinks\(/m, 'function PrefetchPageLinks() {\n  return null;\n}\nfunction FrameworkPrefetchPageLinks(')
    .replace(/^function usePrefetchBehavior\(/m, 'function usePrefetchBehavior() {\n  return [false, null, {}];\n}\nfunction useFrameworkPrefetchBehavior(');
}

export function treeShaking() {
  return {
    name: 'tree-shaking',
    apply: 'build',
    enforce: 'pre',
    // The bundler reads every .cjs file as CommonJS, so the ES form needs a
    // name of its own.
    resolveId: {
      filter: { id: /\.cjs$/ },
      async handler(source, importer) {
        const resolved = await this.resolve(source, importer, { skipSelf: true });
        if (!resolved || !SHARED_CJS.test(resolved.id)) return null;
        return sharedModuleAsEsm(readFileSync(resolved.id, 'utf8')) ? `${resolved.id}.js` : resolved;
      },
    },
    load: {
      filter: { id: SHARED_ESM },
      handler: (id) => sharedModuleAsEsm(readFileSync(id.slice(0, -'.js'.length), 'utf8')),
    },
    transform: {
      filter: { id: /\/react-router\/dist\/production\/.+\.mjs$/ },
      handler: (code) => ({ code: plainRouter(code), map: null }),
    },
  };
}

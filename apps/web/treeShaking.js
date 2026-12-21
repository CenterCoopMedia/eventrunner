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
 * React Router's production file without the names it sets for React's
 * developer tools, and with its component wrappers marked as free of side
 * effects. Without this the bundler keeps the wrappers no page imports.
 *
 * @param {string} code
 * @returns {string}
 */
export function pureRouterComponents(code) {
  return code
    .replace(/^\w+\.displayName = "[^"]*";$/gm, '')
    .replace(/^(var \w+ = )(React\d*\.(?:forwardRef|createContext|memo)\()/gm, '$1/* @__PURE__ */ $2');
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
      handler: (code) => ({ code: pureRouterComponents(code), map: null }),
    },
  };
}

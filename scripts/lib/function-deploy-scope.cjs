'use strict';

const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const modules = require('../../functions/src/core/functionModules.json');
const { deploymentFunctionIds, httpRoutesFromFile } = require('./http-layout.cjs');

function isFunctionModulePath(file) {
  return /^functions\/src\/(?:[\w-]+\/)*[\w.-]+\.cjs$/.test(file) && !file.endsWith('.test.cjs');
}

function localImports(file, root) {
  if (path.extname(file) === '.json') return [];
  const { parse } = require('acorn');
  const ast = parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'commonjs' });
  const resolve = createRequire(file).resolve;
  const imports = new Set();
  const barrel = file === path.join(root, 'index.js');

  function add(source) {
    if (source?.type !== 'Literal' || typeof source.value !== 'string') throw new Error('computed module import');
    if (!source.value.startsWith('.') && !source.value.startsWith('/')) return;
    const dependency = resolve(source.value);
    if (!dependency.startsWith(root + path.sep)) throw new Error('module outside the Functions package');
    imports.add(dependency);
  }

  function visit(node, parent) {
    if (node.type === 'Identifier' && node.name === 'require') {
      const literalCall = parent?.type === 'CallExpression' && parent.callee === node && parent.arguments.length === 1;
      // The generated export manifest accounts for the barrel's deferred imports.
      const deferred = barrel && parent?.type === 'CallExpression' && parent.arguments[1] === node
        && ['loadFunctionExports', 'loadGroupedExports'].includes(parent.callee.name);
      const entryCheck = parent?.type === 'MemberExpression' && parent.object === node && !parent.computed && parent.property.name === 'main';
      if (literalCall) add(parent.arguments[0]);
      else if (!deferred && !entryCheck) throw new Error('unresolved require use');
    }
    if (node.type === 'ImportExpression') add(node.source);
    if (node.type === 'MemberExpression' && node.object.name === 'module' && (node.computed || node.property.name === 'require')) {
      throw new Error('unresolved module loader');
    }
    for (const child of Object.values(node).flat()) {
      if (child && typeof child.type === 'string') visit(child, node);
    }
  }

  visit(ast);
  return imports;
}

function functionScope({ projectDir, files, routes, functionModules = modules }) {
  if (!files.length || !files.every(isFunctionModulePath)) return null;
  const root = path.resolve(projectDir, 'functions');
  const graph = new Map();
  function scan(file) {
    if (graph.has(file)) return;
    const dependencies = localImports(file, root);
    graph.set(file, dependencies);
    for (const dependency of dependencies) scan(dependency);
  }
  function dependsOnChange(file, changed, seen = new Set()) {
    if (changed.has(file)) return true;
    if (seen.has(file)) return false;
    seen.add(file);
    return [...graph.get(file)].some((dependency) => dependsOnChange(dependency, changed, seen));
  }
  try {
    const barrel = path.join(root, 'index.js');
    const owners = Object.entries(functionModules).map(([name, file]) => [name, path.resolve(root, file)]);
    scan(barrel);
    for (const [, owner] of owners) scan(owner);
    const changed = new Set(files.map((file) => path.resolve(projectDir, file)));
    // A change loaded from the barrel before target selection can affect every service.
    if ([...changed].some((file) => !graph.has(file)) || dependsOnChange(barrel, changed)) return null;
    const selected = owners.filter(([, file]) => dependsOnChange(file, changed)).map(([name]) => routes[name] ?? name);
    return selected.length > 0 ? new Set(selected) : null;
  } catch {
    return null;
  }
}

function scopedFunctionIds({ projectDir, files, layout, localIds }) {
  try {
    const routes = httpRoutesFromFile(layout);
    if (!routes) return null;
    const manifest = deploymentFunctionIds(routes);
    if (manifest.length !== localIds.size || manifest.some((id) => !localIds.has(id))) return null;
    return functionScope({ projectDir, files: JSON.parse(files), routes });
  } catch {
    return null;
  }
}

module.exports = { isFunctionModulePath, functionScope, scopedFunctionIds };

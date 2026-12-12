'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const STATIC_IMPORT_RE = /\b(?:import|export)\s*(?!\s*\()(?:(?:[^"'`;()]*?)\s*from\s*)?["']([^"']+)["']/g;

function listFiles(directory) {
  const files = [];
  if (!fs.existsSync(directory)) return files;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full));
    else files.push(full);
  }
  return files;
}

function parseStaticImports(source) {
  return [...String(source).matchAll(STATIC_IMPORT_RE)].map((match) => match[1]);
}

function htmlAttribute(tag, name) {
  const match = new RegExp(`\\b${name}=["']([^"']+)["']`, 'i').exec(tag);
  return match ? match[1] : '';
}

function resolveHtmlAsset(dist, href) {
  const clean = String(href).split(/[?#]/, 1)[0].replace(/^\.\//, '');
  const assets = clean.lastIndexOf('/assets/');
  const relative = assets >= 0 ? clean.slice(assets + 1) : clean.replace(/^\/+/, '');
  const target = path.resolve(dist, relative);
  const root = path.resolve(dist);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) return null;
  return target;
}

function resolveImportedAsset(dist, importer, specifier) {
  if (!specifier.endsWith('.js') && !specifier.includes('.js?')) return null;
  const clean = specifier.split(/[?#]/, 1)[0];
  if (clean.startsWith('/')) return resolveHtmlAsset(dist, clean);
  if (!clean.startsWith('.')) return null;
  const target = path.resolve(path.dirname(importer), clean);
  const root = path.resolve(dist);
  if (!target.startsWith(`${root}${path.sep}`)) return null;
  return target;
}

function gzipBytes(buffer) {
  return zlib.gzipSync(buffer, { level: 9 }).length;
}

// Vite names each emitted file <name>-<8-character content hash>.<ext>. The
// initial chunk lists about 150 lazy chunk file names, so an edit to one lazy
// route renames chunks and moves the initial gzip size by tens of bytes with
// no change to the code that runs at first paint. Before gzip, each emitted
// file name in the text gets its hash replaced with fixed text of the same
// length. Raw sizes do not change, a new lazy chunk still adds its name, and
// only names in this build's own output list are touched.
const HASHED_NAME_RE = /^(.+-)([A-Za-z0-9_-]{8})(\.[A-Za-z0-9]+)$/;
const FIXED_HASH = 'x'.repeat(8);

function hashedNameRewriter(files) {
  const names = new Map();
  for (const file of files) {
    const match = HASHED_NAME_RE.exec(path.basename(file));
    if (match) names.set(match[0], `${match[1]}${FIXED_HASH}${match[3]}`);
  }
  if (names.size === 0) return (text) => text;
  const escaped = [...names.keys()]
    .sort((left, right) => right.length - left.length || left.localeCompare(right))
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // A name counts only as a whole path segment: "a-12345678.js" inside
  // "data-12345678.js" is a different file.
  const pattern = new RegExp(`(?<![A-Za-z0-9_.-])(?:${escaped.join('|')})`, 'g');
  return (text) => text.replace(pattern, (name) => names.get(name));
}

function relativeName(dist, file) {
  return path.relative(dist, file).replaceAll(path.sep, '/');
}

function measureBundle(distInput) {
  const dist = path.resolve(distInput);
  const indexPath = path.join(dist, 'index.html');
  if (!fs.existsSync(indexPath)) throw new Error(`bundle budget: missing ${indexPath}`);
  const html = fs.readFileSync(indexPath, 'utf8');
  const initial = new Set();
  const stylesheets = new Set();
  for (const tag of html.match(/<(?:script|link)\b[^>]*>/gi) || []) {
    const name = tag.slice(1).split(/\s|>/, 1)[0].toLowerCase();
    const type = htmlAttribute(tag, 'type').toLowerCase();
    const rel = htmlAttribute(tag, 'rel').toLowerCase();
    const href = name === 'script' ? htmlAttribute(tag, 'src') : htmlAttribute(tag, 'href');
    if (!href) continue;
    if ((name === 'script' && type === 'module') || (name === 'link' && rel === 'modulepreload')) {
      const asset = resolveHtmlAsset(dist, href);
      if (asset && fs.existsSync(asset)) initial.add(asset);
    } else if (name === 'link' && rel === 'stylesheet') {
      const asset = resolveHtmlAsset(dist, href);
      if (asset && fs.existsSync(asset)) stylesheets.add(asset);
    }
  }
  if (initial.size === 0) throw new Error('bundle budget: index.html names no module entry');

  const queue = [...initial];
  while (queue.length > 0) {
    const file = queue.shift();
    const source = fs.readFileSync(file, 'utf8');
    for (const specifier of parseStaticImports(source)) {
      const imported = resolveImportedAsset(dist, file, specifier);
      if (!imported || !fs.existsSync(imported) || initial.has(imported)) continue;
      initial.add(imported);
      queue.push(imported);
    }
  }

  const outputFiles = listFiles(dist);
  const fixHashes = hashedNameRewriter(outputFiles);
  // gzip is the budget measure, with hashes in file names fixed; gzipAsBuilt
  // is the file as served.
  const measureFile = (file) => {
    const buffer = fs.readFileSync(file);
    const fixed = Buffer.from(fixHashes(buffer.toString('utf8')), 'utf8');
    return {
      file: relativeName(dist, file),
      raw: buffer.length,
      gzip: gzipBytes(fixed),
      gzipAsBuilt: gzipBytes(buffer),
    };
  };
  const bySize = (a, b) => b.raw - a.raw || a.file.localeCompare(b.file);
  const sum = (items, metric) => items.reduce((total, item) => total + item[metric], 0);
  const details = [...initial].map(measureFile).sort(bySize);
  const cssDetails = [...stylesheets].map(measureFile).sort(bySize);
  const allJs = outputFiles.filter((file) => file.endsWith('.js'));
  const lazyChunks = allJs
    .filter((file) => !initial.has(path.resolve(file)))
    .map(measureFile)
    .sort(bySize);

  return {
    initial: {
      raw: sum(details, 'raw'),
      gzip: sum(details, 'gzip'),
      gzipAsBuilt: sum(details, 'gzipAsBuilt'),
      chunks: details.length,
      files: details,
    },
    initialCss: {
      raw: sum(cssDetails, 'raw'),
      gzip: sum(cssDetails, 'gzip'),
      gzipAsBuilt: sum(cssDetails, 'gzipAsBuilt'),
      files: cssDetails,
    },
    lazyChunks,
  };
}

function checkBudget(measurement, budget) {
  const problems = [];
  for (const metric of ['raw', 'gzip']) {
    if (measurement.initial[metric] > budget.initial[metric]) {
      problems.push(`initial ${metric}: ${measurement.initial[metric]} > ${budget.initial[metric]}`);
    }
    if (measurement.initialCss[metric] > budget.initialCss[metric]) {
      problems.push(`initial CSS ${metric}: ${measurement.initialCss[metric]} > ${budget.initialCss[metric]}`);
    }
  }
  for (const chunk of measurement.lazyChunks) {
    const ceiling = /^assets\/firebase-sdk-[^/]+\.js$/.test(chunk.file) && budget.firebaseSdkChunk
      ? budget.firebaseSdkChunk : budget.lazyChunk;
    for (const metric of ['raw', 'gzip']) {
      if (chunk[metric] > ceiling[metric]) {
        problems.push(`${chunk.file} ${metric}: ${chunk[metric]} > ${ceiling[metric]}`);
      }
    }
  }
  return problems;
}

function parseArgs(argv) {
  const options = { dist: 'apps/web/dist', json: false, budget: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--dist') options.dist = argv[++index];
    else if (arg === '--budget') options.budget = argv[++index];
    else throw new Error(`bundle budget: unknown argument ${arg}`);
  }
  return options;
}

function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const measurement = measureBundle(options.dist);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(measurement, null, 2)}\n`);
    return 0;
  }
  const budgetPath = path.resolve(options.budget || path.join(__dirname, 'bundle-budget.json'));
  const budget = JSON.parse(fs.readFileSync(budgetPath, 'utf8'));
  const problems = checkBudget(measurement, budget);
  console.log(
    `bundle budget: ${measurement.initial.chunks} initial chunk(s), ` +
    `${measurement.initial.raw} raw bytes, ${measurement.initial.gzip} gzip bytes with hashes in file names fixed ` +
    `(${measurement.initial.gzipAsBuilt} as built)`,
  );
  console.log(
    `bundle budget: initial CSS ${measurement.initialCss.raw} raw bytes, ${measurement.initialCss.gzip} gzip bytes ` +
    `with hashes in file names fixed (${measurement.initialCss.gzipAsBuilt} as built)`,
  );
  const largestInitialAssets = [...measurement.initial.files, ...measurement.initialCss.files]
    .sort((left, right) => right.gzip - left.gzip)
    .slice(0, 15);
  for (const asset of largestInitialAssets) {
    console.log(`bundle budget: initial asset ${asset.file} ${asset.raw} raw bytes, ${asset.gzip} gzip bytes`);
  }
  for (const chunk of measurement.lazyChunks.filter((entry) => /^assets\/firebase-sdk-[^/]+\.js$/.test(entry.file))) {
    console.log(`bundle budget: Firebase SDK ${chunk.raw} raw bytes, ${chunk.gzip} gzip bytes`);
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`- ${problem}`);
    return 1;
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { checkBudget, hashedNameRewriter, main, measureBundle, parseStaticImports };

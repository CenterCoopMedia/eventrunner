#!/usr/bin/env node
'use strict';

/**
 * Build the upload artifact from reviewed public paths, not the docs source
 * directory. ADRs, runbooks, plans and evidence remain available on GitHub.
 * Run after build-pages and build-demo. No dependencies or network access.
 */
const fs = require('node:fs');
const path = require('node:path');
const { PUBLIC_HTML_FILES, isPublicFile } = require('./lib/pages-public-files.cjs');
const { pagesSite } = require('./lib/pages-site.cjs');
const { escapeXml } = require('./lib/site-manifest.cjs');

const ROOT = path.resolve(__dirname, '..');

function collectPublicFiles(source, current = source) {
  const files = [];
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const fullPath = path.join(current, entry.name);
    const relative = path.relative(source, fullPath).replaceAll(path.sep, '/');
    if (entry.isSymbolicLink()) {
      // A directory symlink can hide its type from the allowlist. Refuse all
      // symlinks rather than copying anything outside the source directory.
      throw new Error(`Pages staging refuses a symbolic link: ${relative}`);
    }
    if (entry.isDirectory()) {
      files.push(...collectPublicFiles(source, fullPath));
    } else if (entry.isFile() && isPublicFile(relative)) {
      files.push(relative);
    }
  }
  return files.sort();
}

function stagePages({ root = ROOT, site = pagesSite() } = {}) {
  const source = path.join(root, 'docs');
  const output = path.join(root, 'dist', 'pages');
  const files = collectPublicFiles(source);
  const available = new Set(files);
  // Validate before removing an earlier artifact. An incomplete build must
  // never replace a complete staging directory with a partial website.
  const missing = [...PUBLIC_HTML_FILES, 'demo/index.html'].filter((file) => !available.has(file));
  if (missing.length) throw new Error(`Pages build is incomplete: ${missing.join(', ')}`);
  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(output, { recursive: true });
  for (const file of files) {
    const destination = path.join(output, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(source, file), destination);
  }
  writeSitemap(output, files, site);
  return { output, files };
}

/**
 * List every staged page that search engines may index, at the deployed
 * address, and name the sitemap in robots.txt. Pages marked noindex (the
 * legacy redirect stubs) stay out.
 */
function writeSitemap(output, files, site) {
  const urls = files
    .filter((file) => file.endsWith('index.html'))
    .filter((file) => !/<meta name="robots" content="noindex/.test(fs.readFileSync(path.join(output, file), 'utf8')))
    .map((file) => `${site.url}${file.slice(0, -'index.html'.length)}`);
  const sitemap = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map((url) => `  <url><loc>${escapeXml(url)}</loc></url>`),
    '</urlset>',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(output, 'sitemap.xml'), sitemap);
  fs.writeFileSync(path.join(output, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${site.url}sitemap.xml\n`);
}

function main() {
  try {
    const { output, files } = stagePages();
    console.log(`Staged ${files.length} public files in ${path.relative(ROOT, output)}`);
    return 0;
  } catch (error) {
    console.error(`Pages staging failed: ${error.message}`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = { collectPublicFiles, main, stagePages };

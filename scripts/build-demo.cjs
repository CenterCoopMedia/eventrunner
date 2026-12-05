#!/usr/bin/env node
'use strict';

/**
 * Static showcase build — the click-through demo published from GitHub Pages
 * at `demo/` under the site address in scripts/lib/pages-site.cjs (today
 * https://centercoopmedia.github.io/eventrunner/demo/).
 *
 * It is the ordinary `vite build` of apps/web with two switches thrown:
 *
 *   VITE_DEMO_MODE=1   apps/web/src/lib/demoMode.js — HashRouter instead of
 *                      BrowserRouter, Firestore taken offline before any
 *                      listener attaches, App Check never initialized, the
 *                      sign-in panel replaced with a "disabled in this demo"
 *                      notice, and the standing demo banner mounted.
 *   --base <path>      asset URLs under the Pages subpath.
 *
 * Nothing here is client-specific and nothing here runs in the per-client
 * pipeline: deploy-client.yml and scripts/publish-site.cjs call the same
 * `npm run build -w apps/web` WITHOUT these switches, so every demo branch
 * compiles away to dead code there and their output is unchanged.
 *
 * The content is the approved public historical fixture in apps/web/src/generated.
 * GENERATED_DIR is deliberately NOT
 * honored: pointing this at a real client's Firestore export would publish
 * that client's content into a public repository, which §8.6 exists to
 * prevent. It is cleared for the child process even if the caller set it.
 * The web config also ignores it while VITE_DEMO_MODE=1, so a direct demo
 * build cannot pick it up either.
 *
 * Output is synced into docs/demo/. It is build output, not committed:
 * docs/demo/ is in .gitignore, and .github/workflows/pages.yml runs this
 * script on every push to main and publishes docs/ with the result. Stale
 * contents are deleted first so a renamed hashed asset never lingers.
 *
 * Right after the vite build, scripts/write-site-files.cjs writes
 * sitemap.xml, robots.txt, and the web manifest into the same dist/ before
 * it is copied to --out — the demo gets real ones from the committed
 * snapshot, the same way deploy-client.yml's build job does for a real
 * client, rather than only the neutral fallback Vite copies from
 * apps/web/public/manifest.webmanifest. The demo's public URL is derived
 * from --base: the site's origin + base, since GitHub Pages serves it under
 * a subpath rather than a domain of its own.
 *
 * The default base and the origin both come from the Pages site address
 * (PAGES_BASE_URL, or the committed default), so the demo moves with the
 * documentation when the site moves to a custom domain (#514).
 *
 * Usage:
 *   node scripts/build-demo.cjs                     # build + sync
 *   node scripts/build-demo.cjs --base /other/path/ # different subpath
 *   PAGES_BASE_URL=https://docs.example.org/ node scripts/build-demo.cjs
 *                                                    # another site address
 *   node scripts/build-demo.cjs --out docs/demo     # different destination
 *   node scripts/build-demo.cjs --dry-run           # print the plan only
 *   node scripts/build-demo.cjs --check             # build twice to temp dirs,
 *                                                    # compare, check the budget,
 *                                                    # write nothing (CI)
 *
 * --check is the CI gate for the demo: the demo must build, two builds of
 * the same input must be byte-for-byte identical (including the
 * content-hashed asset file names Vite derives from file contents, not from
 * a clock or build counter), and the result must pass the public bundle
 * budget (scripts/ci/bundle-budget.cjs). Nothing is compared with a
 * committed copy: there is none, so feature branches never conflict on
 * hashed chunk names.
 *
 * Exit codes: 0 ok, 1 unexpected error, two builds differ, or budget exceeded,
 *   2 bad arguments, 4 build failed.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { main: writeSiteFiles } = require('./write-site-files.cjs');
const { appIconPath } = require('shared/appIcons');
const { demoSnapshot } = require('./lib/demo-event.cjs');
const { main: checkBundleBudget } = require('./ci/bundle-budget.cjs');
const { pagesSite } = require('./lib/pages-site.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(REPO_ROOT, 'apps', 'web');
const DIST_DIR = path.join(WEB_DIR, 'dist');

/** The demo lives beside the docs, at `demo/` under the committed site address. */
const DEFAULT_BASE = pagesSite({}).demoBase;
const DEFAULT_OUT = path.join('docs', 'demo');

/** Where GitHub Pages serves this repo from by default; the demo's own public URL is this plus --base. */
const DEMO_ORIGIN = pagesSite({}).origin;

/**
 * Write sitemap.xml, robots.txt, and the manifest into the just-built
 * DIST_DIR, from the committed generated snapshot (write-site-files.cjs's
 * own default — this script already clears GENERATED_DIR for the same
 * reason). Any failure here is treated as this script's own "unexpected
 * error" (exit 1): it is not a vite build failure (exit 4 already means
 * something specific) and not a `--check` drift finding.
 *
 * @param {{ base: string, origin?: string }} args
 * @returns {Promise<void>}
 */
async function writeDemoSiteFiles({ base, origin = DEMO_ORIGIN }) {
  const publicUrl = `${origin}${base.replace(/\/+$/, '')}`;
  const code = await writeSiteFiles(['--dist', DIST_DIR, '--public-url', publicUrl], { hashRouter: true });
  if (code !== 0) {
    console.error(`write-site-files failed while building the demo (exit ${code}).`);
    process.exit(1);
  }
  const snapshot = demoSnapshot();
  // The historical demo bundles its official artwork. Client icon generation
  // still uses the uploaded square mark and its existing fallback policy.
  for (const size of [192, 512]) {
    fs.copyFileSync(
      path.join(WEB_DIR, 'public', 'branding', `nclocal-icon-${size}.png`),
      path.join(DIST_DIR, 'branding', `app-icon-${size}.png`),
    );
  }
  // GitHub Pages has no appIcon function, so the manifest names the files.
  const manifestPath = path.join(DIST_DIR, 'manifest.webmanifest');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.icons = manifest.icons.map((icon) => ({ ...icon, src: appIconPath(Number(icon.sizes.split('x')[0])) }));
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const indexPath = path.join(DIST_DIR, 'index.html');
  fs.writeFileSync(indexPath, demoHeadMetadata(fs.readFileSync(indexPath, 'utf8'), snapshot, publicUrl));
}

function demoHeadMetadata(html, { event, theme }, publicUrl) {
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]
  ));
  const title = `${event.name} · Past-event demo`;
  const image = new URL(event.seo.defaultOgImagePath, `${publicUrl}/`).href;
  const icon = new URL(theme.logos.favicon, `${publicUrl}/`).href;
  const tags = [
    ['name', 'description', event.seo.description],
    ['property', 'og:title', title], ['property', 'og:description', event.seo.description],
    ['property', 'og:type', 'website'], ['property', 'og:url', publicUrl], ['property', 'og:image', image],
    ['property', 'og:image:width', '1200'], ['property', 'og:image:height', '630'],
    ['name', 'twitter:card', 'summary_large_image'], ['name', 'twitter:title', title],
    ['name', 'twitter:description', event.seo.description], ['name', 'twitter:image', image],
  ].map(([attribute, key, value]) => `    <meta ${attribute}="${key}" content="${escape(value)}" />`).join('\n');
  return html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escape(title)}</title>`)
    .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" type="image/svg+xml" href="${escape(icon)}" />`)
    .replace('</head>', `${tags}\n  </head>`);
}

/**
 * Non-secret placeholders for the six required VITE_FIREBASE_* values.
 *
 * The build reads them (firebase.js calls initializeApp unconditionally), but
 * the demo never reaches the network with them: the Firestore client is taken
 * offline at startup and sign-in is disabled. They exist so this script needs
 * no credentials and no .env — same rationale as the dummy values CI passes
 * for the credential-free build. The project id is the demo
 * project name the repo already uses everywhere else.
 */
const DEMO_FIREBASE_ENV = Object.freeze({
  VITE_FIREBASE_API_KEY: 'demo-not-a-real-key',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-run-of-show.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'demo-run-of-show',
  VITE_FIREBASE_STORAGE_BUCKET: 'demo-run-of-show.appspot.com',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '000000000000',
  VITE_FIREBASE_APP_ID: '1:000000000000:web:0000000000000000000000',
});

/**
 * @param {string[]} argv
 * @param {Record<string, string|undefined>} [env] reads PAGES_BASE_URL
 */
function parseArgs(argv, env = process.env) {
  let site;
  try {
    site = pagesSite(env);
  } catch (error) {
    throw new UsageError(error.message);
  }
  const options = {
    base: site.demoBase,
    origin: site.origin,
    out: DEFAULT_OUT,
    dryRun: false,
    check: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--check') {
      options.check = true;
    } else if (arg === '--base' || arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new UsageError(`${arg} needs a value.`);
      }
      options[arg === '--base' ? 'base' : 'out'] = value;
      i += 1;
    } else if (arg.startsWith('--base=')) {
      options.base = arg.slice('--base='.length);
    } else if (arg.startsWith('--out=')) {
      options.out = arg.slice('--out='.length);
    } else {
      throw new UsageError(`Unknown argument: ${arg}`);
    }
  }
  // Vite resolves asset URLs by string concatenation against `base`, so a
  // missing trailing slash silently produces `/demo/demoassets/…`.
  if (!options.base.endsWith('/')) options.base += '/';
  return options;
}

class UsageError extends Error {}

/**
 * Absolute destination, refused unless it is inside the repository. This
 * script deletes the directory before copying into it; a path outside the
 * checkout (or the checkout root itself) turns a typo into data loss.
 */
function resolveOutDir(out) {
  const abs = path.resolve(REPO_ROOT, out);
  const relative = path.relative(REPO_ROOT, abs);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new UsageError(
      `--out must be a path inside the repository; got ${abs}`,
    );
  }
  return abs;
}

function buildCommand(base, { platform = process.platform, execPath = process.execPath } = {}) {
  const npmArgs = ['run', 'build', '-w', 'apps/web', '--', '--base', base];
  if (platform === 'win32') {
    return {
      command: execPath,
      args: [
        path.win32.join(path.win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        ...npmArgs,
      ],
    };
  }
  return { command: 'npm', args: npmArgs };
}

function normalizeLineEndings(text) {
  return text.replace(/\r\n?/g, '\n');
}

function normalizeGeneratedHtml(outDir) {
  const indexPath = path.join(outDir, 'index.html');
  if (!fs.existsSync(indexPath)) return;
  const original = fs.readFileSync(indexPath, 'utf8');
  const normalized = normalizeLineEndings(original);
  if (normalized !== original) fs.writeFileSync(indexPath, normalized);
}

function runBuild({ base, dryRun }) {
  const env = { ...process.env, ...DEMO_FIREBASE_ENV, VITE_DEMO_MODE: '1' };
  // See the header: the demo is the committed synthetic snapshot, never a
  // deploy-time export of a real project.
  delete env.GENERATED_DIR;

  const { command, args } = buildCommand(base);
  if (dryRun) {
    console.log(`[dry-run] npm run build -w apps/web -- --base ${base}  (VITE_DEMO_MODE=1)`);
    return;
  }
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`vite build failed (exit ${result.status}).`);
    process.exit(4);
  }
}

/**
 * A branch-built GitHub Pages site runs Jekyll over what it serves from
 * /docs, and Jekyll drops files and directories whose name starts with `_`.
 * The Actions deploy in .github/workflows/pages.yml does not run Jekyll, but
 * the marker keeps a branch-built site safe too. Vite does not emit any
 * today, but a plugin or a future default could, so the check is done against
 * the real output rather than assumed away. `.nojekyll` at the SITE root is
 * the fix, and this repo's site root is docs/ — a file another agent's docs
 * site shares. It is created only if actually needed, and never modified if
 * it already exists.
 */
function ensureJekyllSafety(outDir, dryRun) {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('_')) {
        offenders.push(path.relative(outDir, path.join(dir, entry.name)));
      }
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
    }
  };
  if (fs.existsSync(outDir)) walk(outDir);

  const siteRoot = path.dirname(outDir);
  const marker = path.join(siteRoot, '.nojekyll');
  if (offenders.length === 0) {
    console.log('No underscore-prefixed output files; .nojekyll not needed.');
    return { offenders, created: false };
  }
  console.log(
    `Underscore-prefixed output (${offenders.join(', ')}) — Jekyll would drop it.`,
  );
  if (fs.existsSync(marker)) {
    console.log(`${path.relative(REPO_ROOT, marker)} already present.`);
    return { offenders, created: false };
  }
  if (dryRun) {
    console.log(`[dry-run] create ${path.relative(REPO_ROOT, marker)}`);
    return { offenders, created: false };
  }
  fs.writeFileSync(marker, '');
  console.log(`Created ${path.relative(REPO_ROOT, marker)}.`);
  return { offenders, created: true };
}

/**
 * Recursively list every file under `dir`, as paths relative to it
 * (POSIX-style separators so the output reads the same on any OS). Used by
 * --check to build the file sets it diffs.
 */
function listFilesRecursive(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        out.push(path.relative(dir, full).split(path.sep).join('/'));
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

/**
 * Byte-for-byte comparison of two directory trees. Returns the relative
 * paths that are missing, extra, or differ in content, all rolled into one
 * `drifted` list (sorted, for stable output) — a renamed content-hashed
 * asset shows up as one path in `missing` and a different one in `extra`,
 * which is exactly the signal a stale commit produces.
 */
function compareDirs(expectedDir, actualDir) {
  const expected = new Set(listFilesRecursive(expectedDir));
  const actual = new Set(listFilesRecursive(actualDir));
  const missing = [...expected].filter((f) => !actual.has(f));
  const extra = [...actual].filter((f) => !expected.has(f));
  const differing = [...expected]
    .filter((f) => actual.has(f))
    .filter((f) => !fs.readFileSync(path.join(expectedDir, f)).equals(
      fs.readFileSync(path.join(actualDir, f)),
    ));
  const drifted = [
    ...missing.map((f) => `missing:  ${f}`),
    ...extra.map((f) => `extra:    ${f}`),
    ...differing.map((f) => `changed:  ${f}`),
  ].sort();
  return { missing, extra, differing, drifted };
}

/**
 * One demo build into `dir`, a scratch directory outside the repository.
 * Vite's own dist/ is the staging area, as in a normal build.
 */
async function buildInto(base, origin, dir) {
  runBuild({ base, dryRun: false });
  if (!fs.existsSync(DIST_DIR)) {
    console.error(`Expected build output at ${DIST_DIR}; it is not there.`);
    return 4;
  }
  await writeDemoSiteFiles({ base, origin });
  fs.cpSync(DIST_DIR, dir, { recursive: true });
  normalizeGeneratedHtml(dir);
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  if (!fs.existsSync(path.join(dir, 'index.html'))) {
    console.error('build-demo --check: the build wrote no index.html.');
    return 1;
  }
  return 0;
}

/**
 * --check: build the demo twice into throwaway directories outside the
 * repository, fail if the two builds differ in any byte, then run the public
 * bundle budget on the result. Writes nothing to the working tree, so it
 * never touches a local docs/demo/ either.
 */
async function runCheck({ base, origin = DEMO_ORIGIN }) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'run-of-show-demo-check-'));
  const first = path.join(tmpRoot, 'first');
  const second = path.join(tmpRoot, 'second');
  try {
    console.log(`Building the demo twice in a scratch dir: ${tmpRoot}`);
    for (const dir of [first, second]) {
      const code = await buildInto(base, origin, dir);
      if (code !== 0) return code;
    }

    const { drifted } = compareDirs(first, second);
    if (drifted.length > 0) {
      console.error(
        `build-demo --check: two builds of the same input differ ` +
          `(${drifted.length} path(s)):\n` +
          drifted.map((d) => `  - ${d}`).join('\n') +
          '\n\nThe demo build must be reproducible. Find the input that varies ' +
          '(a timestamp, a random id, file order) and make it stable.',
      );
      return 1;
    }
    console.log(
      `build-demo --check: two builds are identical ` +
        `(${listFilesRecursive(first).length} file(s)).`,
    );

    const budget = checkBundleBudget(['--dist', first]);
    if (budget !== 0) {
      console.error('build-demo --check: the demo is over the public bundle budget.');
      return 1;
    }
    return 0;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    // Vite's own dist/ is scratch too — leaving a demo-mode build sitting
    // there would be surprising the next time someone builds apps/web.
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
  }
}

function directorySize(dir) {
  let bytes = 0;
  let files = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = directorySize(full);
      bytes += nested.bytes;
      files += nested.files;
    } else {
      bytes += fs.statSync(full).size;
      files += 1;
    }
  }
  return { bytes, files };
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
    options.outDir = resolveOutDir(options.out);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      return 2;
    }
    throw error;
  }

  if (options.check) {
    if (options.dryRun) {
      console.error('--check and --dry-run are mutually exclusive.');
      return 2;
    }
    return runCheck({ base: options.base, origin: options.origin });
  }

  console.log(`Demo build → ${path.relative(REPO_ROOT, options.outDir)}`);
  console.log(`  base: ${options.base}`);
  console.log(`  origin: ${options.origin}`);

  runBuild(options);

  if (options.dryRun) {
    console.log(`[dry-run] write sitemap.xml, robots.txt, and manifest.webmanifest into apps/web/dist`);
    console.log(
      `[dry-run] rm -rf ${path.relative(REPO_ROOT, options.outDir)} && ` +
        `cp -R apps/web/dist/. ${path.relative(REPO_ROOT, options.outDir)}`,
    );
    return 0;
  }

  if (!fs.existsSync(DIST_DIR)) {
    console.error(`Expected build output at ${DIST_DIR}; it is not there.`);
    return 4;
  }

  await writeDemoSiteFiles({ base: options.base, origin: options.origin });

  // Delete first: hashed asset names change every build, so a plain copy
  // would accumulate every past build's chunks forever.
  fs.rmSync(options.outDir, { recursive: true, force: true });
  fs.mkdirSync(options.outDir, { recursive: true });
  fs.cpSync(DIST_DIR, options.outDir, { recursive: true });
  normalizeGeneratedHtml(options.outDir);

  ensureJekyllSafety(options.outDir, options.dryRun);

  const { bytes, files } = directorySize(options.outDir);
  console.log(
    `Synced ${files} files, ${(bytes / 1024 / 1024).toFixed(2)} MB → ` +
      `${path.relative(REPO_ROOT, options.outDir)}`,
  );
  console.log('docs/demo/ is build output and is not committed; the Pages workflow builds it on main.');
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}

module.exports = {
  parseArgs,
  buildCommand,
  normalizeLineEndings,
  resolveOutDir,
  compareDirs,
  listFilesRecursive,
  DEFAULT_BASE,
  DEFAULT_OUT,
  DEMO_ORIGIN,
  DEMO_FIREBASE_ENV,
  UsageError,
  main,
  runCheck,
  writeDemoSiteFiles,
  demoHeadMetadata,
};

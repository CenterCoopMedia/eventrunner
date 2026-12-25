'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const JOB_NAMES = Object.freeze([
  'docs',
  'demo',
  'lint',
  'audit',
  'unit',
  'unitWeb',
  'build',
  'hygiene',
  'rules',
  'e2e',
]);

const DEMO_GENERATOR_PATHS = new Set([
  'scripts/build-demo.cjs',
  'scripts/build-demo.test.cjs',
]);

// The Pages site address. Both generators read it: it decides the
// documentation links and the demo's base, so a change selects both tiers.
const PAGES_SITE_PATHS = new Set([
  'scripts/lib/pages-site.cjs',
  'scripts/lib/pages-site.test.cjs',
]);

const DOCS_GENERATOR_PATHS = new Set([
  'scripts/build-pages.cjs',
  'scripts/build-pages.test.cjs',
  'scripts/lib/markdown-pages.cjs',
  // Publication and verification stay in the public site's tiers too.
  'scripts/check-docs.cjs',
  'scripts/check-docs.test.cjs',
  'scripts/stage-pages.cjs',
  'scripts/stage-pages.test.cjs',
  'scripts/dev/check-public-site.mjs',
]);

const COPY_CHECKED_DOC_FILES = new Set([
  'README.md',
  'docs/index.html',
  'docs/ADMIN_GUIDE.md',
  'docs/CLIENT_ONBOARDING.md',
  'docs/DEPLOY_RUNBOOK.md',
  'docs/POSTMARK_PROVISIONING.md',
  'docs/EVENTBRITE_VERIFICATION.md',
  'console/README.md',
]);

// Documents whose words a unit test reads, so an edit to one runs `unit`:
// functions/src/users/records.test.cjs and scripts/lib/tokens.test.cjs.
const UNIT_READ_DOC_FILES = new Set([
  'docs/ADMIN_GUIDE.md',
  'apps/web/public/fonts/README.md',
]);

const ALWAYS_FULL_PATHS = new Set([
  '.env.example',
  'eslint.config.mjs',
  'firebase.json',
  'firestore.indexes.json',
  'playwright.config.js',
]);

// A pull request that changes the browser tests, or how CI runs them, runs them
// before the merge queue does.
const E2E_PATH_RE = /^(?:e2e\/|scripts\/ci\/e2e-|scripts\/dev\/(?:e2e-|run-e2e|build-e2e)|playwright\.config\.js$|\.github\/workflows\/ci\.yml$)/;

const TOOL_CONFIGURATION_PATH_RE = /(?:^|\/)[^/]+\.config\.(?:[cm]?[jt]s|json|ya?ml|toml)$/;

function normalizePath(value) {
  return String(value)
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.\/+/, '');
}

function uniquePaths(paths) {
  return [...new Set((Array.isArray(paths) ? paths : []).map(normalizePath).filter(Boolean))];
}

function isMarkdownPath(path) {
  return path.endsWith('.md') || path.endsWith('.mdx');
}

function isDemoGeneratorPath(path) {
  return DEMO_GENERATOR_PATHS.has(path) || PAGES_SITE_PATHS.has(path);
}

function isDemoPath(path) {
  return isDemoGeneratorPath(path) || path.startsWith('docs/demo/');
}

function isDocsGeneratorPath(path) {
  return DOCS_GENERATOR_PATHS.has(path) || /^scripts\/lib\/pages-[^/]+\.cjs$/.test(path);
}

// The demo job also checks the rendered marketing site and user guides.
// Keep this classifier standalone: CI loads it from the PR's base commit
// into a temporary directory, without importing proposed site manifests.
function isPublicSitePath(path) {
  // Source notes and review evidence are repository-only, not served Pages assets.
  if (/^docs\/(?:adr|design|examples|handbook|operator|performance|plans|pr-evidence|testing)\//.test(path)) return false;
  return isDocsGeneratorPath(path) ||
    (path.startsWith('docs/') && /\.(?:html|css|[cm]?js|svg|png|webp|jpe?g|gif|avif|ico|woff2?|ttf|otf|mp4|webm|vtt)$/.test(path));
}

function isDocsPath(path) {
  if (isDemoPath(path) && !PAGES_SITE_PATHS.has(path)) return false;
  return isDocsGeneratorPath(path) ||
    isMarkdownPath(path) ||
    path.startsWith('docs/') ||
    path.startsWith('.github/ISSUE_TEMPLATE/') ||
    path.startsWith('.github/DISCUSSION_TEMPLATE/') ||
    path === 'LICENSE' ||
    path === 'NOTICE';
}

function isCopyCheckedDocsPath(path) {
  return COPY_CHECKED_DOC_FILES.has(path) || path.startsWith('docs/handbook/');
}

function isAppPath(path) {
  return path.startsWith('apps/web/') && !isMarkdownPath(path);
}

function isBackendPath(path) {
  return path.startsWith('functions/') && !isMarkdownPath(path);
}

function isSharedPath(path) {
  return path.startsWith('packages/shared/') && !isMarkdownPath(path);
}

function isRulesPath(path) {
  return path === 'firestore.rules' ||
    path === 'storage.rules' ||
    path === 'vitest.rules.config.js';
}

// The client console (ADR 0007) ships separately from event sites, so its
// code changes select the console browser specs. Package and tool files
// still select the full matrix through isFullPath.
function isConsoleAppPath(path) {
  return path.startsWith('console/web/') && !isMarkdownPath(path);
}

function isConsoleBackendPath(path) {
  return path.startsWith('console/functions/') && !isMarkdownPath(path);
}

function isConsoleRulesPath(path) {
  return path === 'console/firestore.rules' || path === 'console/firestore.indexes.json' ||
    /^console\/tests\/[^/]+\.rules\.test\.js$/.test(path);
}

/** Hosting rewrites name the functions and the web build, so both are checked. */
function isConsoleHostingPath(path) {
  return path === 'console/firebase.json';
}

/** A rules suite file. It runs only in the rules job, and lint reads it. */
function isRulesTestPath(path) {
  return /^tests\/[^/]+\.rules\.test\.js$/.test(path);
}

function isFullPath(path) {
  if (ALWAYS_FULL_PATHS.has(path)) return true;
  if (TOOL_CONFIGURATION_PATH_RE.test(path)) return true;
  if (path.startsWith('.github/workflows/')) return true;
  if (path.startsWith('.github/') && !isDocsPath(path)) return true;
  if (path.startsWith('e2e/') || path.startsWith('publisher/')) return true;
  if (isDocsGeneratorPath(path)) return false;
  if (path.startsWith('scripts/') && !DEMO_GENERATOR_PATHS.has(path) && !isMarkdownPath(path)) {
    return true;
  }
  return /(^|\/)package(?:-lock)?\.json$/.test(path);
}

function emptyJobs(value = false) {
  return Object.fromEntries(JOB_NAMES.map((name) => [name, value]));
}

function allJobs() {
  return emptyJobs(true);
}

function resultForPaths(paths, mode, categories) {
  const {
    docs,
    copyDocs,
    unitDocs,
    demo,
    demoGenerator,
    docsGenerator,
    publicSite,
    app,
    backend,
    shared,
    rules,
    rulesTests,
    consoleApp,
    consoleBackend,
    consoleRules,
    consoleRulesTests,
    consoleHosting,
    full,
  } = categories;
  const fullE2e = app || backend || shared || rules || full;
  const consoleE2e = consoleApp || consoleBackend;
  const jobs = {
    docs: docs || full,
    demo: demo || publicSite || app || shared || full,
    // Scanned documentation selects this tier so the copy gate cannot be
    // bypassed by a documentation-only pull request.
    lint: copyDocs || demoGenerator || docsGenerator || app || backend || shared || rulesTests ||
      consoleApp || consoleBackend || consoleRulesTests || full,
    // The audit policy reads package.json/package-lock.json across the
    // workspace. Documentation copy does not change that dependency surface.
    audit: demoGenerator || docsGenerator || app || backend || shared || consoleApp || consoleBackend || full,
    // npm test also runs scripts/** tests that read apps/web, the rules
    // files and the generators, so each of those selects this tier.
    unit: backend || shared || consoleBackend || app || rules || docsGenerator || demoGenerator || unitDocs || full,
    unitWeb: app || shared || consoleApp || full,
    build: app || shared || consoleApp || consoleHosting || full,
    hygiene: app || shared || full,
    rules: rules || rulesTests || backend || shared || consoleRules || consoleHosting || full,
    e2e: fullE2e || consoleE2e,
  };
  return { paths, mode, jobs, e2eConsoleOnly: consoleE2e && !fullE2e };
}

function classifyPaths(input) {
  const paths = uniquePaths(input);
  if (paths.length === 0) {
    return { paths, mode: 'full', jobs: allJobs(), e2eConsoleOnly: false };
  }

  const categories = {
    docs: paths.some(isDocsPath),
    copyDocs: paths.some(isCopyCheckedDocsPath),
    unitDocs: paths.some((path) => UNIT_READ_DOC_FILES.has(path)),
    demo: paths.some(isDemoPath),
    demoGenerator: paths.some(isDemoGeneratorPath),
    docsGenerator: paths.some(isDocsGeneratorPath),
    publicSite: paths.some(isPublicSitePath),
    app: paths.some(isAppPath),
    backend: paths.some(isBackendPath),
    shared: paths.some(isSharedPath),
    rules: paths.some(isRulesPath),
    rulesTests: paths.some(isRulesTestPath),
    consoleApp: paths.some(isConsoleAppPath),
    consoleBackend: paths.some(isConsoleBackendPath),
    consoleRules: paths.some(isConsoleRulesPath),
    consoleRulesTests: paths.some((path) => /^console\/tests\/[^/]+\.rules\.test\.js$/.test(path)),
    consoleHosting: paths.some(isConsoleHostingPath),
    full: paths.some(isFullPath),
  };

  const recognized = categories.docs || categories.demo || categories.app ||
    categories.backend || categories.shared || categories.rules || categories.rulesTests ||
    categories.consoleApp || categories.consoleBackend || categories.consoleRules || categories.consoleHosting ||
    categories.full;
  if (!recognized) categories.full = true;

  // A workflow, tool configuration, dependency manifest, or unknown path is
  // deliberately fail-open. Do not describe a full-matrix selection as a
  // mixed tier merely because the same path also belongs to an app or rules
  // directory.
  if (categories.full) return resultForPaths(paths, 'full', categories);

  const categoryNames = [
    ['docs', categories.docs],
    ['demo', categories.demo],
    ['app', categories.app],
    ['backend', categories.backend],
    ['shared', categories.shared],
    ['rules', categories.rules || categories.rulesTests],
    ['console', categories.consoleApp || categories.consoleBackend || categories.consoleRules || categories.consoleHosting],
    ['full', categories.full],
  ].filter(([, selected]) => selected).map(([name]) => name);
  const mode = categoryNames.length === 1 ? categoryNames[0] : 'mixed';

  return resultForPaths(paths, mode, categories);
}

function changedPaths(base, head, runGit = execFileSync) {
  if (!/^[0-9a-f]{7,64}$/i.test(String(base)) || !/^[0-9a-f]{7,64}$/i.test(String(head))) {
    throw new Error('base and head must be commit ids');
  }
  const output = runGit('git', ['diff', '--name-only', '-z', '--no-renames', `${base}...${head}`], {
    encoding: 'buffer',
  });
  return output.toString('utf8').split('\0').filter(Boolean);
}

function classifyEvent({ eventName, base, head, runGit = execFileSync } = {}) {
  if (eventName !== 'pull_request' && eventName !== 'merge_group') {
    return { paths: [], mode: 'full', jobs: allJobs(), e2eConsoleOnly: false };
  }
  return classifyPaths(changedPaths(base, head, runGit));
}

/**
 * The merge queue runs the browser tests, so a pull request leaves them to it
 * unless it changes them or has the run-e2e label. `label` is 'true' or
 * 'false'; any other value means the labels were not read, and the paths decide.
 */
function pullRequestE2e(result, label) {
  if (label === 'true') return { ...result, jobs: { ...result.jobs, e2e: true } };
  if (label !== 'false') return result;
  if (result.paths.length === 0 || result.paths.some((path) => E2E_PATH_RE.test(path))) return result;
  return { ...result, jobs: { ...result.jobs, e2e: false }, e2eConsoleOnly: false };
}

function writeOutputs(result, outputPath) {
  if (!outputPath) return;
  const lines = [
    `mode=${result.mode}`,
    `paths=${result.paths.length}`,
    `e2eConsoleOnly=${result.e2eConsoleOnly}`,
    ...JOB_NAMES.map((name) => `${name}=${result.jobs[name]}`),
  ];
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`);
}

function main(env = process.env) {
  const classified = classifyEvent({
    eventName: env.GITHUB_EVENT_NAME,
    base: env.GITHUB_BASE_SHA,
    head: env.GITHUB_HEAD_SHA,
  });
  const result = env.GITHUB_EVENT_NAME === 'pull_request' ? pullRequestE2e(classified, env.RUN_E2E) : classified;
  writeOutputs(result, env.GITHUB_OUTPUT);
  const selected = JOB_NAMES.filter((name) => result.jobs[name]);
  const scope = result.e2eConsoleOnly ? '; E2E scope: console' : '';
  console.log(`ci changes: ${result.mode}; selected jobs: ${selected.join(', ')}${scope}`);
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`ci changes: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  JOB_NAMES,
  changedPaths,
  classifyEvent,
  classifyPaths,
  main,
  pullRequestE2e,
};

'use strict';

// The client deploy packs the shared tarball and its lockfiles once and
// hands them to later jobs as one artifact. A warm npm cache can install
// the old package when a newer archive arrives with a stale integrity.
// Those jobs run root `npm ci`, which installs every workspace, so every
// workspace's vendored copy and matching lockfile must exist before it. The
// workflow names no console path (scripts/console-isolation.test.cjs), so
// each job restores the copies with `prepare-functions.cjs --copy`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FUNCTION_DIRS, copyVendored } = require('./prepare-functions.cjs');

const ROOT = path.join(__dirname, '..');
const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy-client.yml'), 'utf8');
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('the functions deploy derives the Auth compute runtime from the target project number', () => {
  assert.equal([...workflow.matchAll(/run: node scripts\/functions-env\.cjs\n/g)].length, 1, 'one runtime env writer');
  const { functionsEnv, projectNumber } = require('./functions-env.cjs');
  const number = projectNumber('demo-runtime-contract', (command, args) => {
    assert.deepEqual([command, ...args], ['gcloud', 'projects', 'describe', 'demo-runtime-contract', '--format=value(projectNumber)']);
    return { status: 0, stdout: '555000111\n' };
  });
  assert.equal(functionsEnv({}, number).get('EVENT_COMPUTE_SERVICE_ACCOUNT'), '555000111-compute@developer.gserviceaccount.com');
  assert.equal(functionsEnv({}, number).has('EVENT_HTTP_LAYOUT'), false);
  assert.equal(functionsEnv({ EVENT_HTTP_LAYOUT: 'grouped-v1' }, number).get('EVENT_HTTP_LAYOUT'), 'grouped-v1');
  assert.throws(() => projectNumber('demo-runtime-contract', () => ({ status: 1, stdout: '' })), /Cannot read the project number/);
});

test('prepare-functions knows every workspace that vendors a tarball', () => {
  const vendoring = rootPkg.workspaces.filter((workspace) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, workspace, 'package.json'), 'utf8'));
    return Object.values({ ...pkg.dependencies, ...pkg.devDependencies }).some((spec) => /^file:\.\/vendor\/.+\.tgz$/.test(spec));
  });
  assert.deepEqual(vendoring.sort(), FUNCTION_DIRS.map((dir) => dir.split(path.sep).join('/')).sort());
});

test('--copy puts the packed tarball in every other vendor folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-copy-'));
  fs.mkdirSync(path.join(dir, 'functions', 'vendor'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'functions', 'vendor', 'shared.tgz'), 'tarball');
  copyVendored(dir);
  for (const fnDir of FUNCTION_DIRS) {
    assert.equal(fs.readFileSync(path.join(dir, fnDir, 'vendor', 'shared.tgz'), 'utf8'), 'tarball');
  }
  fs.rmSync(dir, { recursive: true, force: true });
  assert.throws(() => copyVendored(fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-none-'))), /prepare:functions/);
});

test('deployment artifacts carry archive and matching lockfiles before npm ci', () => {
  const jobs = workflow.split(/\n {2}(?=[a-z][\w-]*:\n)/).filter((job) => job.includes('name: shared-workspace-'));
  const producer = jobs.find((job) => job.includes('actions/upload-artifact'));
  assert.ok(producer, 'the pack job publishes the shared workspace');
  const paths = producer.match(/path: \|\n((?: +[^\n]+\n)+?)(?= +retention-days:)/)?.[1]
    .trim().split('\n').map((entry) => entry.trim());
  assert.ok(paths, 'the artifact preserves paths from the repository root');
  for (const file of ['functions/vendor/shared.tgz', 'functions/function-layout.generated.json', 'package-lock.json',
    ...FUNCTION_DIRS.map((dir) => `${dir.split(path.sep).join('/')}/package-lock.json`)]) {
    assert.ok(paths.some((pattern) => !pattern.startsWith('!') && path.matchesGlob(file, pattern)), `${file} is shipped`);
    assert.ok(!paths.some((pattern) => pattern.startsWith('!') && path.matchesGlob(file, pattern.slice(1))), `${file} is not excluded`);
  }
  const smoke = jobs.find((job) => /^\s*smoke:/.test(job));
  const consumers = jobs.filter((job) => job.includes('actions/download-artifact') && job !== smoke);
  assert.ok(consumers.length >= 3);
  for (const job of consumers) {
    const download = job.indexOf('actions/download-artifact');
    const copy = job.indexOf('node scripts/prepare-functions.cjs --copy');
    if (/^\s*publisher:/.test(job)) {
      assert.match(job.slice(download, copy), /path: \$\{\{ runner\.temp \}\}\/publisher-workspace\n/);
      assert.match(job.slice(download, copy), /cp -a "\$RUNNER_TEMP\/publisher-workspace\/\." \./);
    } else {
      assert.match(job.slice(download), /path: \.(?:\r?\n|$)/, `${job.split('\n')[0]} restores archive and locks at the repository root`);
    }
    assert.ok(copy > download, `${job.split('\n')[0]} copies after the download`);
    const install = job.indexOf('run: npm ci');
    if (install !== -1) assert.ok(copy < install, `${job.split('\n')[0]} copies before npm ci`);
  }
  assert.match(smoke, /actions\/download-artifact[^\n]*\n\s+if: vars\.EVENT_HTTP_LAYOUT != ''/);
});

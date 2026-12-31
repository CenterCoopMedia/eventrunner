'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { buildVersion } = require('../apps/web/buildVersion.js');
const { functionsEnv } = require('./functions-env.cjs');
const { updateArgs } = require('./publisher-release.cjs');

// Normalized to LF: every marker and pattern below matches on literal
// `\n`, and a CRLF checkout (the Windows git default) would otherwise
// leave a stray `\r` right before each `\n`, making every indexOf/regex
// match here miss (issue #102).
const workflow = fs
  .readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'deploy-client.yml'), 'utf8')
  .replace(/\r\n/g, '\n');

function step(name) {
  const marker = `      - name: ${name}\n`;
  const start = workflow.indexOf(marker);
  assert.notEqual(start, -1, `missing workflow step: ${name}`);
  const after = workflow.slice(start + marker.length);
  const next = after.search(/\n {6}- (?:name:|uses:|run:)/);
  return next === -1 ? after : after.slice(0, next);
}

// The functions job writes the env file and the changes job compares it with
// the deployed functions, so both steps must receive the same settings.
function envSteps() {
  const blocks = [step('Write the functions runtime env for this project'), step('Compare code and settings with the deployed functions')];
  const keys = (block) => [...block.matchAll(/\n {10}(EVENT_[A-Z_]+): /g)].map((match) => match[1]).filter((key) => key !== 'EVENT_DEPLOYED_SHAS');
  assert.deepEqual(keys(blocks[1]), keys(blocks[0]));
  return blocks;
}

function job(name) {
  const marker = `\n  ${name}:\n`;
  const start = workflow.indexOf(marker, workflow.indexOf('jobs:\n'));
  assert.notEqual(start, -1, `missing workflow job: ${name}`);
  const after = workflow.slice(start + marker.length);
  const next = after.search(/\n {2}[a-z0-9-]+:\n/);
  return next === -1 ? after : after.slice(0, next);
}

test('the client deploy files are valid YAML', () => {
  // A pull request does not run them, so a syntax error would show only at the next release.
  const { load } = require('js-yaml');
  for (const file of ['deploy.yml', 'deploy-client.yml']) {
    assert.ok(load(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', file), 'utf8')).jobs, file);
  }
});

test('the shared and Functions jobs generate the same grouped route map from their environments', () => {
  const settings = {
    EVENT_HTTP_LAYOUT: require('../functions/src/core/httpLayout.json').layout,
    EVENT_FIREBASE_PROJECT_ID: 'test-route-env', EVENT_FIREBASE_REGION: 'us-west1',
    EVENT_STORAGE_BUCKET: 'test-route-env.firebasestorage.app', EVENT_EMAIL_PROVIDER: 'postmark',
    EVENT_TICKETING_PROVIDER: 'stripe', EVENT_STRIPE_MODE: 'live', EVENT_OPERATOR_NOTIFIER: 'postmark',
    EVENT_SLUG: 'test-event', EVENT_PUBLIC_URL: 'https://test.example', EVENT_HOSTING_SITE: 'test-site',
    EVENT_ALLOWED_ORIGINS: 'https://test.example', EVENT_TICKETING_EVENT_ID: 'test-ticket',
    EVENT_STRIPE_ACCOUNT_ID: 'acct_test', EVENT_GITHUB_REPOSITORY: 'example/project',
    EVENT_APP_CHECK_ENFORCED: 'true', EVENT_OTP_SEND_CEILING_PER_HOUR: '300', EVENT_SITE_PUBLISHER_ENABLED: 'true',
  };
  const { jobs } = require('js-yaml').load(workflow);
  const shared = jobs.shared.steps.find(({ name }) => name === 'Generate the grouped HTTP route map');
  const selected = Object.fromEntries(Object.keys(shared.env).map((name) => [name, settings[name]]));
  const runtime = Object.fromEntries(functionsEnv(settings, '12345'));
  function routeMap(values) {
    const result = spawnSync(process.execPath, ['-e',
      'const { generateHttpRoutes } = require("./scripts/prepare-http-layout.cjs");' +
      'console.log(JSON.stringify(generateHttpRoutes(process.env.EVENT_FIREBASE_PROJECT_ID)))'], {
      cwd: path.join(__dirname, '..'), env: { NODE_PATH: process.env.NODE_PATH, ...values }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const routes = routeMap(selected);
  assert.ok(Object.keys(routes).length > 100);
  assert.deepEqual(routes, routeMap(runtime));
});

test('the settings check uses the function list produced by the same job as the route map', () => {
  const { jobs } = require('js-yaml').load(workflow);
  const generation = jobs.shared.steps.find(({ name }) => name === 'Generate the grouped HTTP route map');
  const changes = jobs.changes.steps.find(({ id }) => id === 'changed');
  assert.ok(jobs.changes.needs.includes('shared'));
  assert.equal(jobs.shared.outputs['function-ids'], `\${{ steps.${generation.id}.outputs.function-ids }}`);
  assert.equal(changes.env.FUNCTION_DEPLOY_IDS, '${{ needs.shared.outputs.function-ids }}');
});

test('only the site changes job can pass code-only paths to the deployment runner', () => {
  const { jobs } = require('js-yaml').load(workflow);
  const deploy = jobs.functions.steps.find(({ id }) => id === 'write-functions');
  assert.equal(jobs.changes.outputs['changed-function-files'], '${{ steps.changed.outputs.changed-function-files }}');
  assert.equal(deploy.env.FUNCTION_CHANGED_FILES, '${{ needs.changes.outputs.changed-function-files }}');
  assert.equal(deploy.env.EVENT_HTTP_LAYOUT, '${{ vars.EVENT_HTTP_LAYOUT }}');
});

test('deploy validation receives the selected client, not a project id', () => {
  const validation = step('Validate Tier A environment (ADR 0001, decision 2) before touching GCP');
  assert.match(validation, /EVENT_DEPLOY_CLIENT: \$\{\{ inputs\.client \}\}/);
  assert.equal(validation.includes('vars.EVENT_DEPLOY_CLIENT'), false);
});

test('keep every cloud job and artifact consumer behind the guard', () => {
  const jobs = [...workflow.slice(workflow.indexOf('jobs:\n')).matchAll(/\n {2}([a-z0-9-]+):\n/g)].map((match) => match[1]);
  const needs = (name) => (job(name).match(/\n {4}needs: \[?([^\]\n]+)/)?.[1] ?? '').split(',').map((need) => need.trim()).filter(Boolean);
  const reachesGuard = (name) => name === 'guard' || needs(name).some(reachesGuard);
  assert.ok(jobs.length > 5);
  for (const name of jobs.filter((name) => name !== 'shared')) assert.ok(reachesGuard(name), `${name} can start before the guard`);
});

test('check out the requested revision except where the guard and pack verify it against main', () => {
  const dispatch = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'deploy.yml'), 'utf8');
  assert.match(dispatch, /inputs\.sha && format\(' \{0\}', inputs\.sha\) \|\| ''\) \}\}\n/);
  assert.match(dispatch, /\n {6}sha: \$\{\{ inputs\.sha \}\}\n/);
  assert.match(workflow, /\n {2}EVENT_DEPLOY_SHA: \$\{\{ inputs\.sha \|\| github\.sha \}\}\n/);
  const afterVerification = workflow.replace(job('guard'), '').replace(job('shared'), '');
  assert.equal(afterVerification.match(/github\.sha|GITHUB_SHA/g).length, 1);
  // The guard's own code comes from the head of main.
  assert.doesNotMatch(job('guard'), / ref: /);
  const checkouts = afterVerification.split('uses: actions/checkout@').slice(1);
  assert.ok(checkouts.length > 5);
  for (const checkout of checkouts) assert.match(checkout, /^\S+ # \S+\n {8}with:\n {10}ref: \$\{\{ env\.EVENT_DEPLOY_SHA \}\}\n/);
});

test('the smoke job checks that the site serves the commit of this run', () => {
  assert.match(job('smoke'), /google-github-actions\/auth@[\s\S]*node scripts\/smoke-test\.cjs[\s\S]*--commit "\$EVENT_DEPLOY_SHA"/);
});

test('deploy validation receives the OTP abuse-control variables', () => {
  const validation = step('Validate Tier A environment (ADR 0001, decision 2) before touching GCP');
  assert.match(
    validation,
    /EVENT_APP_CHECK_ENFORCED: \$\{\{ vars\.EVENT_APP_CHECK_ENFORCED \}\}/,
  );
  assert.match(
    validation,
    /EVENT_OTP_SEND_CEILING_PER_HOUR: \$\{\{ vars\.EVENT_OTP_SEND_CEILING_PER_HOUR \}\}/,
  );
  assert.match(
    validation,
    /VITE_FIREBASE_APP_CHECK_SITE_KEY: \$\{\{ vars\.VITE_FIREBASE_APP_CHECK_SITE_KEY \}\}/,
  );
});

test('Stripe account and mode reach validation, the functions env and its comparison, and the publisher', () => {
  const names = ['EVENT_STRIPE_ACCOUNT_ID', 'EVENT_STRIPE_MODE'];
  const validation = step('Validate Tier A environment (ADR 0001, decision 2) before touching GCP');
  const publisher = step('Write the Cloud Run job environment');
  const written = functionsEnv({ EVENT_STRIPE_ACCOUNT_ID: 'acct_1', EVENT_STRIPE_MODE: 'live' }, '1');
  for (const name of names) {
    for (const block of [validation, publisher, ...envSteps()]) {
      const context = name === 'EVENT_STRIPE_ACCOUNT_ID' ? 'secrets' : 'vars';
      assert.ok(block.includes(name + ': ${{ ' + context + '.' + name + ' }}'), `${name} must come from this client Environment`);
    }
    assert.ok(written.get(name), `${name} must survive functions dotenv generation`);
    assert.ok(publisher.includes(`--arg ${name} "$${name}"`));
    assert.ok(publisher.includes(`${name}: $${name},`), `${name} must survive publisher JSON generation`);
  }
  assert.doesNotMatch(workflow, /vars\.EVENT_STRIPE_ACCOUNT_ID/, 'the first step metadata copy must already be masked');
  for (const secret of ['TICKETING_API_TOKEN', 'TICKETING_WEBHOOK_SECRET']) {
    assert.ok(!written.has(secret), 'payment secrets stay in Secret Manager');
    assert.ok(!publisher.includes(`--arg ${secret} `));
  }
});

test('storage rules deploy does not grant project IAM', () => {
  const provision = job('provision');
  assert.match(provision, /--only firestore:rules,storage\n/);
  assert.doesNotMatch(provision, /add-iam-policy-binding/);
  assert.doesNotMatch(provision, /firestoreServiceAgent/);
});

/**
 * Which jobs of a workflow run, by GitHub's rule: without a status function in
 * its `if`, a job is skipped when any job before it, near or far, did not
 * succeed, and a skipped job did not. `skipped` names jobs with nothing to do.
 */
function jobResults(file, { skipped = [], failed = [], inputs = {}, deployed = true } = {}) {
  const { load } = require('js-yaml');
  const { jobs } = load(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', file), 'utf8'));
  const needsOf = (name) => [].concat(jobs[name].needs || []);
  const before = (name) => needsOf(name).flatMap((need) => [need, ...before(need)]);
  const results = {};
  const resultOf = (name) => {
    if (results[name]) return results[name];
    before(name).forEach(resultOf);
    const succeeded = before(name).every((need) => results[need] === 'success');
    const condition = String(jobs[name].if ?? 'success()').replace(/^\$\{\{|\}\}$/g, '');
    const needs = Object.fromEntries(needsOf(name).map((need) => [need, { result: results[need], outputs: {
      indexes: String(!skipped.includes('indexes')), functions: String(!skipped.includes('functions')), 'publisher-enabled': String(!skipped.includes('publisher')),
      'deployed-shas': deployed ? 'a'.repeat(40) : '',
    } }]));
    const script = condition
      .replace(/needs\.([a-z-]+)\.result/g, "needs['$1'].result")
      .replace(/needs\.([a-z-]+)\.outputs\.([a-z-]+)/g, "needs['$1'].outputs['$2']");
    const github = { ref: 'refs/heads/main', event: { repository: { fork: false } } };
    const state = { success: () => succeeded, always: () => true, cancelled: () => false, github, needs, inputs: { retire_functions: '', ...inputs } };
    const met = Boolean(new Function(...Object.keys(state), `return (${script});`)(...Object.values(state)));
    const allowed = /\b(?:success|always|cancelled|failure)\(/.test(condition) || succeeded;
    results[name] = met && allowed ? (failed.includes(name) ? 'failure' : 'success') : 'skipped';
    return results[name];
  };
  Object.keys(jobs).forEach(resultOf);
  return results;
}

test('the live site is checked after every hosting deploy, whichever jobs had nothing to do', () => {
  for (const skipped of [[], ['indexes'], ['publisher'], ['indexes', 'publisher'], ['functions'], ['indexes', 'functions', 'publisher']]) {
    const results = jobResults('deploy-client.yml', { skipped });
    assert.equal(results.publisher, skipped.includes('publisher') ? 'skipped' : 'success');
    assert.equal(results.functions, skipped.includes('indexes') && skipped.includes('functions') ? 'skipped' : 'success');
    assert.deepEqual([results.hosting, results.smoke], ['success', 'success'], `skipped: ${skipped}`);
  }
});

test('hosting and its check stay behind a failed job and out of a bootstrap deploy', () => {
  for (const name of ['guard', 'provision', 'functions', 'content', 'build']) {
    const results = jobResults('deploy-client.yml', { failed: [name] });
    assert.deepEqual([results.hosting, results.smoke], ['skipped', 'skipped'], `failed: ${name}`);
  }
  assert.equal(jobResults('deploy-client.yml', { failed: ['hosting'] }).smoke, 'skipped');
  const bootstrap = jobResults('deploy-client.yml', { inputs: { bootstrap: true } });
  assert.deepEqual([bootstrap.functions, bootstrap.hosting, bootstrap.smoke], ['success', 'skipped', 'skipped']);
});

test('new functions and hosting wait for the Firestore indexes, and an unchanged file adds no wait', () => {
  const functions = job('functions');
  assert.match(step('Compare the Firestore indexes with the deployed ones'), /run: node scripts\/firestore-indexes\.cjs changed/);
  assert.match(job('changes'), /indexes: \$\{\{ steps\.indexes\.outputs\.indexes \}\}/);
  assert.match(job('changes'), /if: inputs\.bootstrap != true && needs\.guard\.outputs\.deployed-shas != ''/);
  assert.match(step('Deploy Firestore indexes'), /needs\.changes\.outputs\.indexes != 'false'/);
  assert.match(functions, /\n {4}needs: \[guard, shared, validate-env, changes\]\n/);
  assert.ok(functions.indexOf('--only firestore:indexes') < functions.indexOf('node scripts/firestore-indexes.cjs wait'));
  assert.ok(functions.indexOf('node scripts/firestore-indexes.cjs wait') < functions.indexOf('node scripts/deploy-functions.cjs'));
  assert.match(step('Wait until every index is ready'), /if: inputs\.bootstrap != true && needs\.changes\.outputs\.indexes != 'false'/);
  assert.equal(workflow.match(/--only [^\n]*firestore:indexes/g).length, 1);
  assert.match(job('hosting'), /\(needs\.functions\.result == 'success' \|\| needs\.functions\.result == 'skipped'\)/);
});

test('provision lets only the allowed origins read Storage media', () => {
  const cors = step("Let the site's origins read Storage media");
  assert.match(cors, /EVENT_ALLOWED_ORIGINS: \$\{\{ vars\.EVENT_ALLOWED_ORIGINS \}\}/);
  // The functions' own origin list builds the rule (#1462).
  assert.match(cors, /EVENT_HOSTING_SITE: \$\{\{ vars\.EVENT_HOSTING_SITE \}\}/);
  assert.match(cors, /EVENT_PUBLIC_URL: \$\{\{ vars\.EVENT_PUBLIC_URL \}\}/);
  assert.match(cors, /require\("\.\/packages\/shared\/src\/config\/origins\.cjs"\)/);
  assert.match(cors, /method: \["GET", "HEAD"\]/);
  assert.match(cors, /gcloud storage buckets update "gs:\/\/\$EVENT_STORAGE_BUCKET" --cors-file=/);
  assert.doesNotMatch(cors, /"\*"/);
});

test('deploy validation gates every job that consumes the validated environment', () => {
  for (const name of ['provision', 'functions', 'content']) {
    assert.match(job(name), /needs: \[[^\]\n]*validate-env[^\]\n]*\]/);
  }
});

test('functions deployment writes both OTP abuse-control variables with safe defaults', () => {
  for (const block of envSteps()) {
    assert.match(block, /EVENT_APP_CHECK_ENFORCED: \$\{\{ vars\.EVENT_APP_CHECK_ENFORCED \}\}/);
    assert.match(block, /EVENT_OTP_SEND_CEILING_PER_HOUR: \$\{\{ vars\.EVENT_OTP_SEND_CEILING_PER_HOUR \}\}/);
  }
  const written = functionsEnv({}, '1');
  assert.equal(written.get('EVENT_APP_CHECK_ENFORCED'), 'false');
  assert.equal(written.get('EVENT_OTP_SEND_CEILING_PER_HOUR'), '500');
});

test('the new build uses initial function creation and checks the native Hosting pages', () => {
  const deploy = step('Deploy functions');
  assert.match(deploy, /EVENT_BOOTSTRAP: \$\{\{ inputs\.bootstrap \|\| \(inputs\.provision && inputs\.provision_run_id != ''\) \}\}/);
  assert.match(deploy, /run: node scripts\/deploy-functions\.cjs/);
  assert.doesNotMatch(deploy, /--force/);
  const results = jobResults('deploy-client.yml', { inputs: { provision: true, provision_run_id: '123' } });
  assert.deepEqual([results.functions, results.hosting, results.smoke], ['success', 'success', 'success']);
  const smoke = step('Check the state of every function, the live commit and the main pages');
  assert.match(smoke, /EVENT_SITE_BUILD: \$\{\{ inputs\.provision && inputs\.provision_run_id != '' \}\}/);
  assert.match(smoke, /if \[ "\$EVENT_SITE_BUILD" = "true" \]; then[\s\S]*public_url="https:\/\/\$\{EVENT_HOSTING_SITE:-\$EVENT_FIREBASE_PROJECT_ID\}\.web\.app"\n\s+fi/);
  assert.match(smoke, /--public-url "\$public_url" \\\n\s+--commit "\$EVENT_DEPLOY_SHA"\n/);
});

test('the first new-site cloud read retries permissions before the writers can start', () => {
  const { jobs } = require('js-yaml').load(workflow);
  const validation = jobs['validate-env'].steps;
  const setup = validation.findIndex(({ uses }) => uses?.startsWith('google-github-actions/setup-gcloud@'));
  const auth = validation.findIndex(({ uses }) => uses?.startsWith('google-github-actions/auth@'));
  const read = validation.findIndex(({ run }) => run === 'node scripts/check-deploy-identity.cjs');
  assert.ok(setup >= 0 && setup < auth && auth < read);
  for (const index of [setup, auth, read]) assert.equal(validation[index].if, "inputs.provision && inputs.provision_run_id != ''");
  assert.equal(jobs['validate-env'].needs, 'guard');
  for (const name of ['provision', 'functions', 'publisher', 'content']) assert.ok(jobs[name].needs.includes('validate-env'), name);
  assert.match(jobs.changes.if, /needs\.guard\.outputs\.deployed-shas != ''/);
  const first = jobResults('deploy-client.yml', { deployed: false, inputs: { provision: true, provision_run_id: '123' } });
  assert.equal(first.changes, 'skipped');
  assert.equal(first.functions, 'success');
});

test('Prepare artifacts in parallel without granting cloud access or executing an unverified checkout', () => {
  const { jobs } = require('js-yaml').load(workflow);
  const { shared, changes } = jobs;
  assert.equal(shared.needs, undefined);
  assert.deepEqual(shared.permissions, { contents: 'read' });
  assert.equal(shared.steps[0].with.ref, '${{ github.sha }}');
  assert.equal(shared.steps[0].with['persist-credentials'], false);
  assert.match(step('Check out the requested main revision'), /git merge-base --is-ancestor[^\n]+\n[\s\S]*git checkout --detach/);
  assert.deepEqual(changes.needs, ['guard', 'shared']);
  const refused = jobResults('deploy-client.yml', { failed: ['guard'] });
  assert.equal(refused.shared, 'success');
  for (const name of ['changes', 'functions', 'publisher', 'hosting']) assert.equal(refused[name], 'skipped');
});

test('web deployment passes the App Check site key and excludes the debug token', () => {
  const build = step('Build the web app against the generated snapshot');
  assert.match(
    build,
    /VITE_FIREBASE_APP_CHECK_SITE_KEY: \$\{\{ vars\.VITE_FIREBASE_APP_CHECK_SITE_KEY \}\}/,
  );
  assert.doesNotMatch(workflow, /VITE_APP_CHECK_DEBUG_TOKEN/);
});

test('every client VITE_ variable the web build reads also reaches the publisher rebuild', () => {
  // A publish rebuilds the site in the Cloud Run job. A variable missing there
  // silently reverts the setting on the first CMS publish.
  const build = step('Build the web app against the generated snapshot');
  const publisher = step('Write the Cloud Run job environment');
  const names = [...build.matchAll(/^\s+(VITE_\w+): \$\{\{ vars\.\1 \}\}$/gm)].map((match) => match[1]);
  assert.ok(names.includes('VITE_ENABLE_CLIENT_ERROR_REPORTING'));
  for (const name of names) {
    assert.ok(publisher.includes(`${name}: \${{ vars.${name} }}`), `${name} must reach the publisher step`);
    assert.ok(publisher.includes(`--arg ${name} "$${name}"`), `${name} must reach the jq arguments`);
    assert.ok(publisher.includes(`${name}: $${name},`), `${name} must reach publisher-env.json`);
  }
});

test('the code deploy and publisher image both carry the checkout commit into the build', () => {
  const directBuild = step('Build the web app against the generated snapshot');
  assert.match(directBuild, /EVENT_BUILD_COMMIT: \$\{\{ env\.EVENT_DEPLOY_SHA \}\}/);
  const imageBuild = step('Build and push the site-publisher image');
  assert.match(imageBuild, /--build-arg EVENT_BUILD_COMMIT="\$EVENT_DEPLOY_SHA"/);
  const dockerfile = fs.readFileSync(path.join(__dirname, '../publisher/Dockerfile'), 'utf8');
  assert.match(dockerfile, /^ARG EVENT_BUILD_COMMIT\r?\nENV EVENT_BUILD_COMMIT=\$\{EVENT_BUILD_COMMIT\}$/m);
});

test('the public build version contains only the full commit and is served without caching', () => {
  const commit = '0123456789abcdef'.repeat(2) + '01234567';
  const assets = [];
  const context = {
    emitFile: (asset) => assets.push(asset),
    error: (message) => { throw new Error(message); },
  };
  buildVersion(commit).generateBundle.call(context);
  assert.deepEqual(assets, [{ type: 'asset', fileName: 'version.json', source: `${JSON.stringify({ commit })}\n` }]);
  const config = require('../firebase.json');
  assert.deepEqual(config.hosting.headers.find(({ source }) => source === '/version.json')?.headers,
    [{ key: 'Cache-Control', value: 'no-store' }]);

  assets.length = 0;
  buildVersion(undefined).generateBundle.call(context);
  assert.throws(() => buildVersion(`${commit}\n`).generateBundle.call(context), /must be a full Git commit SHA/);
  assert.throws(() => buildVersion('0123456').generateBundle.call(context), /must be a full Git commit SHA/);
  assert.deepEqual(assets, []);
});

// A fresh deployment, and every ordinary code deploy, never runs the
// Cloud Run publisher (that only fires on a CMS publish) — without this
// step apps/web/dist would carry no sitemap.xml or robots.txt until
// someone happened to publish a content change afterward.
test('the build job writes sitemap.xml, robots.txt, and the manifest right after the vite build, from the same generated snapshot', () => {
  const buildJob = job('build');
  const buildIdx = buildJob.indexOf('- name: Build the web app against the generated snapshot');
  const writeIdx = buildJob.indexOf('- name: Write sitemap.xml, robots.txt, and the web manifest');
  assert.notEqual(buildIdx, -1, 'the build step must exist');
  assert.notEqual(writeIdx, -1, 'the site-files write step must exist');
  assert.ok(writeIdx > buildIdx, 'the site-files write must run after the vite build');

  const write = step('Write sitemap.xml, robots.txt, and the web manifest');
  assert.match(write, /node scripts\/write-site-files\.cjs/);
  assert.match(write, /--dist apps\/web\/dist/);
  // The SAME generated snapshot the build step just downloaded and built
  // from (runner.temp/generated), never the committed demo copy.
  assert.match(write, /--generated "\$\{\{ runner\.temp \}\}\/generated"/);
  assert.match(write, /--public-url "\$\{\{ vars\.EVENT_PUBLIC_URL \}\}"/);
  // The app icons read an uploaded square icon from the client's own
  // bucket, over its public download URL, so the step needs no credentials.
  assert.match(write, /--storage-bucket "\$\{\{ vars\.EVENT_STORAGE_BUCKET \}\}"/);
});

// --- site publisher (ADR 0001, decision 4; issue #36) -----------------------------

test('deploy validation receives the site-publisher variables before GCP is touched', () => {
  const validation = step('Validate Tier A environment (ADR 0001, decision 2) before touching GCP');
  for (const name of [
    'EVENT_SITE_PUBLISHER_ENABLED',
    'EVENT_PUBLISHER_SERVICE_ACCOUNT',
    'EVENT_FUNCTIONS_SERVICE_ACCOUNT',
  ]) {
    assert.match(validation, new RegExp(`${name}: \\$\\{\\{ vars\\.${name} \\}\\}`));
  }
});

test('the publisher job is opt-in per client and skipped on a bootstrap run', () => {
  const validation = job('validate-env');
  assert.match(validation, /environment:\n {6}name: \$\{\{ inputs\.client \}\}\n/);
  assert.match(validation, /publisher-enabled: \$\{\{ steps\.validate\.outputs\.publisher-enabled \}\}/);
  const validationStep = step('Validate Tier A environment (ADR 0001, decision 2) before touching GCP');
  assert.match(validationStep, /id: validate\n/);
  assert.match(validationStep, /if \[ "\$EVENT_SITE_PUBLISHER_ENABLED" = "true" \]; then/);
  assert.match(validationStep, /echo "publisher-enabled=\$enabled" >> "\$GITHUB_OUTPUT"/);
  const publisher = job('publisher');
  assert.match(publisher, /needs\.validate-env\.outputs\.publisher-enabled == 'true'/);
  assert.match(publisher, /inputs\.bootstrap != true/);
  assert.match(publisher, /needs: \[[^\]\n]*validate-env[^\]\n]*functions[^\]\n]*\]/);
  assert.equal(jobResults('deploy-client.yml', { failed: ['functions'] }).publisher, 'skipped');
});

test('the publisher image is built into the client\'s own Artifact Registry, tagged by commit', () => {
  const build = step('Build and push the site-publisher image');
  assert.match(build, /\$\{region\}-docker\.pkg\.dev\/\$\{EVENT_FIREBASE_PROJECT_ID\}\/run-of-show\/site-publisher:\$\{EVENT_DEPLOY_SHA\}/);
  assert.match(build, /docker build --provenance=false --sbom=false -f publisher\/Dockerfile/);
  // A floating tag would make "what is this client running" unanswerable.
  assert.doesNotMatch(build, /site-publisher:latest/);
});

test('the Cloud Run job runs as the client\'s own publisher service account', () => {
  const deploy = step('Update the Cloud Run job');
  assert.match(deploy, /EVENT_PUBLISHER_SERVICE_ACCOUNT: \$\{\{ vars\.EVENT_PUBLISHER_SERVICE_ACCOUNT \}\}/);
  assert.match(deploy, /node scripts\/publisher-release\.cjs update/);
  const args = updateArgs({ serviceAccount: 'publisher@example.invalid' });
  assert.equal(args[args.indexOf('--service-account') + 1], 'publisher@example.invalid');
  assert.ok(args.includes('--command='));
  assert.ok(args.includes('--task-timeout=1800s'));
  // publish-site.cjs is idempotent, but a silent retry would hide a
  // flapping publish; cmsPublish already records and alerts on failure.
  assert.ok(args.includes('--max-retries=0'));
});

test('the job environment is written with jq, because EVENT_ALLOWED_ORIGINS contains commas', () => {
  const envStep = step('Write the Cloud Run job environment');
  assert.match(envStep, /jq -n/);
  assert.match(envStep, /EVENT_ALLOWED_ORIGINS: \$\{\{ vars\.EVENT_ALLOWED_ORIGINS \}\}/);
  // Same per-client env the build step consumes — no subdomain coupling.
  assert.match(envStep, /VITE_EVENT_PUBLIC_URL: \$EVENT_PUBLIC_URL/);

  // gcloud's --set-env-vars parser splits on commas, which would shred
  // EVENT_ALLOWED_ORIGINS; the job must be deployed from the file instead.
  const deploy = step('Update the Cloud Run job');
  assert.match(deploy, /update "\$RUNNER_TEMP\/publisher-env\.json"/);
  const args = updateArgs({ envFile: '/publisher-env.json' });
  assert.equal(args[args.indexOf('--env-vars-file') + 1], '/publisher-env.json');
  assert.ok(!args.includes('--set-env-vars'));
});

for (const name of ['EVENT_GOOGLE_SITE_VERIFICATION_FILES', 'EVENT_OFFLINE_COPY']) test(`${name} reaches workflow and publisher Hosting deploys`, () => {
  assert.ok(step('Deploy hosting').includes(`${name}: \${{ vars.${name} }}`));
  const publisher = step('Write the Cloud Run job environment');
  assert.ok(publisher.includes(`${name}: \${{ vars.${name} }}`));
  assert.ok(publisher.includes(`--arg ${name} "$${name}"`));
  assert.ok(publisher.includes(`${name}: $${name},`));
});

test('publisher deployment checks the pre-provisioned registry and job executor grant before pushing', () => {
  const publisher = job('publisher');
  const check = step('Check site-publisher provisioning');
  assert.match(check, /gcloud artifacts repositories describe run-of-show/);
  assert.match(check, /gcloud run jobs get-iam-policy site-publisher/);
  assert.match(check, /roles\/run\.jobsExecutorWithOverrides/);
  assert.match(check, /--arg member "serviceAccount:\$\{runtime_sa\}"/);
  assert.match(check, /-compute@developer\.gserviceaccount\.com/);
  assert.match(check, /gcloud projects describe .* --format='value\(projectNumber\)'/);
  const positions = ['Check site-publisher provisioning', 'Write the Cloud Run job environment', 'Compare the live publisher with this release',
    'Build and push the site-publisher image', 'Update the Cloud Run job'].map((name) => publisher.indexOf(name));
  assert.ok(positions[0] >= 0);
  assert.ok(positions.every((position, i) => i === 0 || position > positions[i - 1]));
  assert.match(step('Build and push the site-publisher image'), /if: steps\.publisher-inputs\.outputs\.update != 'false'/);
  assert.match(step('Update the Cloud Run job'), /if: steps\.publisher-inputs\.outputs\.update != 'false'/);
  assert.doesNotMatch(publisher, /repositories create|run jobs (create|deploy|add-iam-policy-binding|set-iam-policy)/);
});

test('the functions runtime learns about the publisher only when the client enabled it', () => {
  const { SITE_PUBLISHER_JOB_NAME } = require('../packages/shared/src/config/deploy.cjs');
  for (const block of envSteps()) assert.match(block, /EVENT_SITE_PUBLISHER_ENABLED: \$\{\{ vars\.EVENT_SITE_PUBLISHER_ENABLED \}\}/);
  assert.equal(functionsEnv({ EVENT_SITE_PUBLISHER_ENABLED: 'true' }, '1').get('EVENT_SITE_PUBLISHER_JOB'), SITE_PUBLISHER_JOB_NAME);
  assert.equal(functionsEnv({}, '1').has('EVENT_SITE_PUBLISHER_JOB'), false);
});

test('the job name in the workflow matches the one the shared config pins', () => {
  const { SITE_PUBLISHER_JOB_NAME } = require('../packages/shared/src/config/deploy.cjs');
  assert.deepEqual(updateArgs({}).slice(0, 4), ['run', 'jobs', 'update', SITE_PUBLISHER_JOB_NAME]);
});

test('no continue-on-error key anywhere, publisher included', () => {
  // The prose at the top of the workflow explains why; what must not exist
  // is the key itself.
  assert.doesNotMatch(workflow, /^\s*continue-on-error:/m);
});

test('legacy data migrations require a successful functions deploy with possible earlier writes', () => {
  const migrations = [
    'Remove persisted security exposure from earlier releases',
    'Rewrite pitch declines stored as rejected',
    'Rewrite numeric ticket dates as timestamps',
    'Apply the public profiles setting to stored directory copies',
    'Add the email copies of logos and pictures',
  ];
  const deploy = workflow.indexOf('      - name: Deploy functions\n');
  assert.ok(deploy !== -1);
  assert.match(step('Deploy functions'), /EVENT_NO_PRODUCTION_WRITES: \$\{\{ needs\.guard\.outputs\.no-production-writes \}\}/);
  for (const name of migrations) {
    assert.ok(workflow.indexOf(`      - name: ${name}\n`) > deploy, `${name} runs before functions`);
    assert.match(step(name), /if: inputs\.bootstrap != true && steps\.write-functions\.outcome == 'success' && steps\.write-functions\.outputs\.first-deploy != 'true'/);
  }
  const tickets = step('Rewrite numeric ticket dates as timestamps');
  assert.match(tickets, /run: node scripts\/migrate-ticket-dates\.cjs$/m);
  const directory = step('Apply the public profiles setting to stored directory copies');
  assert.match(directory, /run: node scripts\/migrate-directory-visibility\.cjs$/m);
});

// ----------------------------------------------------------- firebase.json
//
// The hosting rewrites decide which requests reach a function and which
// are answered by the static shell, and the deploy steps above patch that
// same file, so the two are checked together.

const firebaseJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'firebase.json'), 'utf8'),
);

/** The private routes that are answered by the shell, never by routeMeta. */
const PRIVATE_SOURCES = [
  '/signin',
  '/profile',
  // Account pages under /profile: the reader's own change requests (#330)
  // and a representative's own organization (#334). One rule covers every
  // nested page.
  '/profile/**',
  '/attendees',
  '/attendees/**',
  '/schedule/mine',
  '/speaker/**',
  '/ticket/**',
  // Signed-in pages: each shows only a sign-in prompt to a visitor with
  // no account, and the order number in a /tickets/status link gives no
  // access by itself.
  '/dashboard',
  '/registration',
  '/registration/**',
  '/tickets/mine',
  '/tickets/status',
  '/admin',
  '/admin/**',
];

test('every private route is rewritten to the static shell, above the routeMeta catch-all', () => {
  const rewrites = firebaseJson.hosting.rewrites;
  const catchAll = rewrites.findIndex((r) => r.source === '**');
  assert.notEqual(catchAll, -1);
  assert.equal(rewrites[catchAll].function.functionId, 'routeMeta');
  assert.equal(catchAll, rewrites.length - 1, 'the catch-all must be last, or it swallows what follows');

  for (const source of PRIVATE_SOURCES) {
    const index = rewrites.findIndex((r) => r.source === source);
    assert.notEqual(index, -1, `missing rewrite for ${source}`);
    assert.equal(rewrites[index].destination, '/app-shell.html', `${source} must not reach a function`);
    assert.ok(index < catchAll, `${source} must come before the catch-all`);
  }
});

test('every private route also carries X-Robots-Tag: noindex from hosting itself', () => {
  // The shell those routes serve is the same bytes for every route, so it
  // cannot carry a per-route robots meta. Hosting states it in the
  // response header instead, which crawlers read the same way.
  const headers = firebaseJson.hosting.headers || [];
  for (const source of PRIVATE_SOURCES) {
    const entry = headers.find((h) => h.source === source);
    assert.ok(entry, `missing headers entry for ${source}`);
    const tag = entry.headers.find((h) => h.key === 'X-Robots-Tag');
    assert.ok(tag, `missing X-Robots-Tag for ${source}`);
    assert.equal(tag.value, 'noindex');
  }
});

test('both function rewrites name their region in object form, and the deploy patches every one', () => {
  // The bare string form ("function": "routeMeta") silently defaults to
  // us-central1, which routes a non-default-region client at a backend
  // that does not exist there.
  const functionRewrites = firebaseJson.hosting.rewrites.filter((r) => r.function);
  assert.equal(functionRewrites.length, 8);
  for (const rewrite of functionRewrites) {
    assert.equal(typeof rewrite.function, 'object');
    assert.ok(rewrite.function.functionId);
    assert.ok(rewrite.function.region);
  }
  assert.deepEqual(
    functionRewrites.map((r) => r.function.functionId).sort(),
    // emailUnsubscribe answers the signed link in announcement email
    // (issue #490) on the site's own /unsubscribe path. appIcon serves the
    // manifest's app icons from the live square icon slot (#1696). lightView
    // serves the light event view (#578). cancelEventSignup answers the
    // cancel link in event email (#683). calendarFeed answers a calendar app
    // at an attendee's private address (#2273).
    ['appIcon', 'calendarFeed', 'cancelEventSignup', 'confirmEventEmails', 'emailUnsubscribe', 'lightView', 'routeMeta', 'updatesMeta'],
  );

  // Hosting takes the first rewrite that matches, so no wildcard may come
  // before a function's own address.
  hosting: for (const { source } of functionRewrites) {
    if (source === '**') continue;
    for (const rule of firebaseJson.hosting.rewrites) {
      if (rule.source === source) continue hosting;
      const prefix = rule.source.endsWith('**') ? rule.source.slice(0, -2) : null;
      assert.ok(prefix === null || !source.startsWith(prefix), `${rule.source} hides ${source}`);
    }
  }

  const patch = step('Set the function rewrite regions and routes for this project');
  assert.match(patch, /EVENT_FIREBASE_REGION: \$\{\{ vars\.EVENT_FIREBASE_REGION \}\}/);
  assert.match(patch, /EVENT_HTTP_LAYOUT: \$\{\{ vars\.EVENT_HTTP_LAYOUT \}\}/);
  assert.match(patch, /node scripts\/apply-http-layout\.cjs hosting firebase\.json/);
});

test('every function rewrite names a function on the smoke list', () => {
  const { endpoints } = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', '.github', 'smoke-endpoints.json'), 'utf8'),
  );
  for (const rewrite of firebaseJson.hosting.rewrites.filter((r) => r.function)) {
    assert.ok(
      endpoints.includes(rewrite.function.functionId),
      `${rewrite.function.functionId} is rewritten to but not on the smoke list`,
    );
  }
});

test('the functions env passes the Hosting site, so a custom web address targets the deployed site', () => {
  for (const block of envSteps()) assert.match(block, /EVENT_HOSTING_SITE: \$\{\{ vars\.EVENT_HOSTING_SITE \}\}/);
  assert.equal(functionsEnv({ EVENT_FIREBASE_PROJECT_ID: 'client-prod' }, '1').get('EVENT_HOSTING_SITE'), 'client-prod');
  assert.equal(functionsEnv({ EVENT_FIREBASE_PROJECT_ID: 'client-prod', EVENT_HOSTING_SITE: 'site' }, '1').get('EVENT_HOSTING_SITE'), 'site');
});

test('no function is retired by default, and a request runs the functions job even when no function changed', () => {
  const dispatch = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'deploy.yml'), 'utf8');
  for (const source of [dispatch, workflow]) {
    assert.match(source, /retire_functions:\n {8}description: [^\n]+\n {8}type: string\n {8}default: ''\n/);
  }
  assert.match(dispatch, /retire_functions: \$\{\{ inputs\.retire_functions \}\}/);
  assert.equal(jobResults('deploy-client.yml', { skipped: ['functions', 'indexes'], inputs: { retire_functions: 'oldFunction' } }).functions, 'success');
  assert.match(step('Deploy functions'), /if: needs\.changes\.outputs\.functions != 'false' \|\| inputs\.retire_functions != ''/);
  assert.match(workflow, /EVENT_RETIRE_FUNCTIONS: \$\{\{ inputs\.retire_functions \}\}\n {10}EVENT_ALLOW_OLDER_SHA: \$\{\{ inputs\.allow_older_sha \}\}\n {8}run: node scripts\/deploy-functions\.cjs/);
});

'use strict';

/**
 * Decide whether a client deploy must deploy its functions. Skip them only
 * when both are unchanged:
 * - code: nothing under the `functions` surface of .github/deploy-surfaces.json
 *   differs between the commit to deploy and every SHA that may have written the
 *   deployed functions (the live SHA and each newer attempted deploy, from
 *   guard-deploy.cjs);
 * - settings: every active function carries exactly the EVENT_* env this
 *   deploy would write (functions-env.cjs) and the latest version of each
 *   secret it reads. A function keeps the secret version it was deployed with.
 * Anything that cannot be read or verified deploys.
 */

const { spawnSync } = require('node:child_process');
const { appendFileSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { functionsEnv, projectNumber } = require('./functions-env.cjs');
const { isFunctionModulePath } = require('./lib/function-deploy-scope.cjs');

const SHA = /^[0-9a-f]{40}$/;

/** @returns {string} why the code changed, or '' */
function codeChange({ deployedSHAs, runSHA, globs, run = spawnSync, onFiles }) {
  if (!SHA.test(runSHA || '')) throw new Error('invalid run SHA');
  if (deployedSHAs.length === 0) return 'no complete deploy of this environment is on record';
  for (const sha of deployedSHAs) {
    if (!SHA.test(sha)) throw new Error('invalid deployed SHA');
    if (sha === runSHA) continue;
    const result = run('git', ['diff', '--name-only', sha, runSHA, '--', ...globs.map((glob) => `:(glob)${glob}`)], { encoding: 'utf8' });
    if (result.error || result.status !== 0) throw new Error(`cannot compare ${sha} with the run SHA`);
    const files = result.stdout.split('\n').filter(Boolean);
    if (files.length) {
      onFiles?.(files);
      return `${files[0]}${files.length > 1 ? ` and ${files.length - 1} more` : ''} changed since ${sha}`;
    }
  }
  return '';
}

/** @returns {Promise<string>} why the deployed settings differ, or '' */
async function configChange({ projectId, wanted, activeIds, readJson }) {
  const functions = [];
  let pageToken = '';
  do {
    const page = await readJson(`https://cloudfunctions.googleapis.com/v2/projects/${projectId}/locations/-/functions?pageSize=500${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
    if (page.unreachable?.length) throw new Error(`function locations unreachable: ${page.unreachable.join(', ')}`);
    functions.push(...(page.functions || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  if (functions.length === 0) return 'no functions are deployed';

  const latest = new Map();
  const found = new Set();
  for (const fn of functions) {
    const name = String(fn.name).split('/').pop();
    if (activeIds && !activeIds.has(name)) continue;
    found.add(name);
    const config = fn.serviceConfig;
    if (fn.state !== 'ACTIVE' || !config) return `${name} is not active`;
    const deployed = config.environmentVariables || {};
    for (const [key, value] of wanted) {
      if (deployed[key] !== value) return `${key} differs on ${name}`;
    }
    for (const key of Object.keys(deployed)) {
      if (key.startsWith('EVENT_') && !wanted.has(key)) return `${key} is still set on ${name}`;
    }
    for (const secret of config.secretEnvironmentVariables || []) {
      const id = `projects/${secret.projectId}/secrets/${secret.secret}`;
      if (!latest.has(id)) {
        const version = await readJson(`https://secretmanager.googleapis.com/v1/${id}/versions/latest`);
        latest.set(id, String(version.name || '').split('/').pop());
      }
      if (String(secret.version) !== latest.get(id)) return `${name} reads an older version of ${secret.secret}`;
    }
  }
  for (const id of activeIds || []) {
    if (!found.has(id)) return `${id} is missing`;
  }
  return '';
}

function activeFunctionIds(env) {
  if (!env.EVENT_HTTP_LAYOUT) return undefined;
  const ids = JSON.parse(env.FUNCTION_DEPLOY_IDS || 'null');
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(id))) {
    throw new Error('the HTTP layout has no generated function list');
  }
  return new Set(ids);
}

function candidates({ deployedSHAs, runSHA, files, run }) {
  // firebase.json excludes these tests from the Functions source archive.
  const sourceFiles = files?.filter((file) => !(file.startsWith('functions/') && file.endsWith('.test.cjs')));
  if (deployedSHAs.length !== 1 || !sourceFiles?.length || !sourceFiles.every(isFunctionModulePath)) return null;
  // A deleted, added or moved module can change the import graph in a way
  // that the new tree alone cannot explain.
  const diff = run('git', ['diff', '--no-renames', '--name-status', deployedSHAs[0], runSHA, '--', ...sourceFiles], { encoding: 'utf8' });
  if (diff.error || diff.status !== 0) return null;
  const changes = new Set(diff.stdout.trimEnd().split('\n'));
  return changes.size === sourceFiles.length && sourceFiles.every((file) => changes.has(`M\t${file}`)) ? sourceFiles : null;
}

async function main({ env = process.env, run = spawnSync, fetch = globalThis.fetch, writeOutput = appendFileSync, log = console } = {}) {
  let reason;
  let scopedFiles;
  try {
    const globs = JSON.parse(readFileSync(path.join(__dirname, '..', '.github', 'deploy-surfaces.json'), 'utf8')).functions;
    const deployedSHAs = (env.EVENT_DEPLOYED_SHAS || '').split(/\s+/).filter(Boolean);
    let files;
    reason = codeChange({ deployedSHAs, runSHA: env.EVENT_DEPLOY_SHA, globs, run, onFiles: (changed) => { files = changed; } });
    const potentialScope = env.EVENT_HTTP_LAYOUT && candidates({ deployedSHAs, runSHA: env.EVENT_DEPLOY_SHA, files, run });
    if (!reason || potentialScope) {
      const projectId = env.EVENT_FIREBASE_PROJECT_ID;
      const activeIds = activeFunctionIds(env);
      const token = run('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' });
      if (token.error || token.status !== 0 || !token.stdout.trim()) throw new Error('cannot get a Google access token');
      const readJson = async (url) => {
        // Ends only a read that would never return; the deploy then runs.
        const response = await fetch(url, { headers: { Authorization: `Bearer ${token.stdout.trim()}` }, signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).pathname}`);
        return response.json();
      };
      const settings = await configChange({ projectId, wanted: functionsEnv(env, projectNumber(projectId, run)), activeIds, readJson });
      if (settings) reason = settings;
      else scopedFiles = potentialScope;
    }
  } catch (error) {
    reason = `cannot verify (${error.message})`;
  }
  log.log(reason ? `Deploy functions: ${reason}` : 'Skip functions: code and deployed settings are unchanged');
  writeOutput(env.GITHUB_OUTPUT, `functions=${Boolean(reason)}\n`);
  if (scopedFiles) writeOutput(env.GITHUB_OUTPUT, `changed-function-files=${JSON.stringify(scopedFiles)}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { codeChange, configChange, main };

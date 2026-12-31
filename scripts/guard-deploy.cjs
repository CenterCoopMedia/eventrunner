'use strict';

const { spawnSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const { retryHttp } = require('../console/functions/src/retryHttp.cjs');

const SHA = /^[0-9a-f]{40}$/;
const PAGE = 100;
const RUN_PAGES = 3;
const JOB_PAGES = 10;
const CLIENT_WORKFLOW = '.github/workflows/deploy-client.yml';
const CLIENT_RUN_TITLE = /^Deploy ([A-Za-z0-9_-]+)(?: \(bootstrap\))?(?: \[build \d+\])?(?: [0-9a-f]{40})?$/;
const CLIENT_INDEXES_AND_FUNCTIONS = 'Deploy Firestore indexes and functions';

// The deploy workflow's own jobs for one environment. Each maps to the deploy
// step (or steps) whose success changes the running site, or '' when the
// job does not change it.
// guard-deploy.test.cjs checks these names against every job in the deploy
// workflows that uses the environment. A job that only reads an environment's
// settings (email-reconcile.yml) never appears in these runs (issue #1766).
function deployJobs(environment) {
  if (environment === 'console') {
    return {
      workflow: 'deploy-console.yml',
      jobs: new Map([
        ['Deploy the console', ['Deploy Firestore rules and indexes', 'Deploy', 'Deploy hosting']],
        ['Check the report emails end to end', ''],
      ]),
    };
  }
  return {
    workflow: 'deploy.yml',
    jobs: new Map([
      ['Validate deploy-time environment', ''],
      ['Provision Firestore rules/indexes and Storage rules', 'Deploy Firestore rules, Firestore indexes, and Storage rules'],
      ['Deploy Firestore indexes', 'Deploy Firestore indexes'],
      ['Deploy functions', 'Deploy functions'], ['Update the site-publisher Cloud Run job', 'Update the Cloud Run job'],
      ['Build the site-publisher image', ''],
      [CLIENT_INDEXES_AND_FUNCTIONS, ['Deploy Firestore indexes', 'Deploy functions']],
      ['Generate content snapshot', ''], ['Build web app', ''], ['Deploy hosting', 'Deploy hosting'],
      ['Detect functions-affecting changes', ''], ['Post-deploy smoke test', ''],
    ].map(([name, step]) => [`Deploy (${environment}) / ${name}`, step])),
  };
}

const CONCLUSIONS = ['success', 'failure', 'cancelled', 'timed_out', 'action_required', 'neutral', 'stale', 'startup_failure'];
const LIVE_DEPLOY_STEPS = new Set(['Deploy', 'Deploy functions', 'Deploy hosting']);

// A run that deployed a requested commit names it at the end of its title.
// GitHub records the head of main as that run's own commit.
function sourceSHA(run) {
  return String(run.display_title || '').match(/^Deploy .+ ([0-9a-f]{40})$/)?.[1] || run.head_sha;
}

// The deploy steps of a job that wrote production: all of them in a successful job.
function writtenSteps(job) {
  const names = job.deployStep ? [].concat(job.deployStep) : [];
  // The combined job can succeed with either write skipped. Preserve the
  // success evidence of separate jobs from before the two writes shared a runner.
  if (job.conclusion === 'success' && !job.name.endsWith(` / ${CLIENT_INDEXES_AND_FUNCTIONS}`)) return names;
  return names.filter((name) => Array.isArray(job.steps)
    && job.steps.some((step) => step.name === name && step.conclusion === 'success'));
}

function wroteProduction(job) {
  return writtenSteps(job).length > 0;
}

function deployedLiveCode(job) {
  return writtenSteps(job).some((name) => LIVE_DEPLOY_STEPS.has(name));
}

function finishedWithoutWriting(job) {
  if (job.status !== 'completed') return false;
  const names = [].concat(job.deployStep || []).filter(Boolean);
  return names.every((name) => Array.isArray(job.steps) &&
    job.steps.some((step) => step.name === name && step.conclusion === 'skipped'));
}

async function recordsMatchUnwrittenJobs({ records, jobs, repository, read }) {
  if (!Array.isArray(records) || records.length >= PAGE || records.length > jobs.size) return false;
  for (const record of records) {
    if (!Number.isSafeInteger(record?.id) || record.id <= 0 || !SHA.test(record.sha)) return false;
    const statuses = await read(`/repos/${repository}/deployments/${record.id}/statuses?per_page=1`);
    if (!Array.isArray(statuses) || statuses.length !== 1) return false;
    const url = statuses[0]?.log_url;
    if (jobs.get(url) !== record.sha) return false;
    jobs.delete(url);
  }
  return true;
}

// Read the deploy workflow's runs on main and yield this environment's jobs,
// newest first. A completed run's jobs all started before its last update, so a
// job is yielded once no unread run can hold a newer one. Runs beyond the
// window are taken to have started their jobs before the oldest listed run.
async function* environmentJobs({ repository, environment, read, candidateRunId }) {
  const { workflow, jobs: deploySteps } = deployJobs(environment);
  const runs = [];
  const seen = new Set();
  let complete = false;
  let oldest = Infinity;
  for (let page = 1; page <= RUN_PAGES && !complete; page += 1) {
    const body = await read(`/repos/${repository}/actions/workflows/${workflow}/runs?branch=main&per_page=${PAGE}&page=${page}`);
    const rows = body?.workflow_runs;
    if (!Array.isArray(rows) || rows.length > PAGE) throw new Error('Invalid deploy run history');
    for (const run of rows) {
      const created = Date.parse(run.created_at);
      const updated = Date.parse(run.updated_at);
      if (!Number.isSafeInteger(run.id) || run.id <= 0 || seen.has(run.id) || !SHA.test(run.head_sha) ||
          !Number.isFinite(created) || !Number.isFinite(updated) || typeof run.status !== 'string') {
        throw new Error('Cannot verify deploy run identity');
      }
      seen.add(run.id);
      oldest = Math.min(oldest, created);
      // deploy.yml uses the same client input for the run title and the
      // reusable workflow. Older or unfamiliar titles still need job reads.
      const client = workflow === 'deploy.yml' && run.event === 'workflow_dispatch'
        ? CLIENT_RUN_TITLE.exec(run.display_title)?.[1] : null;
      if (client && client.toLowerCase() !== environment.toLowerCase()) continue;
      runs.push({ id: run.id, sha: run.head_sha, source: sourceSHA(run), latest: run.status === 'completed' ? updated : Infinity });
    }
    complete = rows.length < PAGE;
  }
  // A caller proving one deploy can rule it out without reading other jobs.
  if (candidateRunId !== undefined && !seen.has(candidateRunId)) return;
  const floor = complete ? -Infinity : oldest;
  runs.sort((a, b) => b.latest - a.latest || b.id - a.id);

  const pending = [];
  let matched = false;
  let mayHaveWritten = false;
  const writtenSHAs = new Set();
  const unwrittenJobs = new Map();
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    let total = Infinity;
    let count = 0;
    for (let page = 1; count < total; page += 1) {
      if (page > JOB_PAGES) throw new Error('Cannot verify deploy run jobs');
      const body = await read(`/repos/${repository}/actions/runs/${run.id}/jobs?filter=all&per_page=${PAGE}&page=${page}`);
      if (!Number.isSafeInteger(body?.total_count) || !Array.isArray(body.jobs) || body.jobs.length > PAGE ||
          count + body.jobs.length > body.total_count ||
          (body.jobs.length < PAGE && count + body.jobs.length !== body.total_count)) {
        throw new Error('Invalid deploy job response');
      }
      total = body.total_count;
      count += body.jobs.length;
      for (const job of body.jobs) {
        const at = Date.parse(job.started_at || job.created_at);
        if (!Number.isSafeInteger(job.id) || job.id <= 0 || job.run_id !== run.id || job.head_sha !== run.sha ||
            typeof job.name !== 'string' || !Number.isFinite(at)) {
          throw new Error('Cannot verify deployment job identity');
        }
        // A skipped job never reached the environment.
        if (!deploySteps.has(job.name) || job.conclusion === 'skipped') continue;
        if (job.status === 'completed' && !CONCLUSIONS.includes(job.conclusion)) throw new Error('Cannot verify deployment job status');
        const environmentJob = { ...job, head_sha: run.source, at, deployStep: deploySteps.get(job.name) };
        if (wroteProduction(environmentJob)) writtenSHAs.add(job.head_sha);
        if (finishedWithoutWriting(environmentJob)) {
          unwrittenJobs.set(`https://github.com/${repository}/actions/runs/${run.id}/job/${job.id}`, job.head_sha);
        } else {
          mayHaveWritten = true;
        }
        pending.push(environmentJob);
        matched = true;
      }
    }
    pending.sort((a, b) => b.at - a.at || b.id - a.id);
    const frontier = index + 1 < runs.length ? Math.max(runs[index + 1].latest, floor) : floor;
    while (pending.length && pending[0].at > frontier) yield pending.shift();
  }
  yield* pending;
  if (complete || candidateRunId !== undefined) return;
  const window = `${seen.size} ${workflow} runs`;
  const deployments = `/repos/${repository}/deployments?environment=${encodeURIComponent(environment)}`;
  if (!matched) {
    // Production-writing jobs keep their deployment records, so an environment
    // with none was never deployed (a new client).
    const records = await read(`${deployments}&per_page=1`);
    if (!Array.isArray(records) || records.length > 1) throw new Error('Invalid deployment record response');
    if (records.length === 0) return;
    const [record] = records;
    throw new Error(`Cannot verify live SHA: no ${environment} deploy job in the last ${window}, but deployment record ${Number(record.id) || 'unknown'} by ${String(record.creator?.login || 'unknown').replace(/[^\w.[\]-]/g, '')} exists`);
  }
  if (writtenSHAs.size > 0) {
    // An incomplete first deploy has no live SHA. The environment's retained
    // records must account for every possible write outside the run window.
    const records = await read(`${deployments}&per_page=${PAGE}`);
    if (Array.isArray(records) && records.length > 0 && records.length < PAGE &&
        records.every((record) => writtenSHAs.has(record?.sha))) return;
  } else if (!mayHaveWritten) {
    // Each environment record must point to a job that finished before any
    // write. A commit SHA alone can also name an older deployment.
    const records = await read(`${deployments}&per_page=${PAGE}`);
    if (await recordsMatchUnwrittenJobs({ records, jobs: unwrittenJobs, repository, read })) return;
  }
  throw new Error(`Cannot verify live SHA within the last ${window}`);
}

// Group consecutive deploy jobs by SHA. The newest group whose jobs all
// succeeded and that wrote production is live. Also retain successful
// production writes in incomplete groups: a later smoke failure does not undo
// hosting or functions. A rules or auxiliary deploy alone is a partial write.
// Every group newer than the live one is an attempt that may have written part
// of production, so functions-changed.cjs compares the run with each of them.
async function readLiveState({ repository, environment, read }) {
  let sha = '';
  let successful = true;
  let wrote = false;
  let wroteLive = false;
  let noProductionWrites = true;
  const partialSHAs = new Set();
  const attemptedSHAs = new Set();
  const finishGroup = () => {
    if (sha && wrote && !(successful && wroteLive)) partialSHAs.add(sha);
    return sha && successful && wroteLive;
  };
  for await (const job of environmentJobs({ repository, environment, read })) {
    if (job.head_sha !== sha) {
      if (finishGroup()) break;
      sha = job.head_sha;
      attemptedSHAs.add(sha);
      successful = true;
      wrote = false;
      wroteLive = false;
    }
    if (job.status !== 'completed' || job.conclusion !== 'success') successful = false;
    noProductionWrites &&= finishedWithoutWriting(job);
    // A console rollout or a functions migration can fail after firebase deploy.
    if (wroteProduction(job)) {
      wrote = true;
      if (deployedLiveCode(job)) wroteLive = true;
    }
  }
  const liveSHA = finishGroup() ? sha : '';
  if (liveSHA) attemptedSHAs.delete(liveSHA);
  return { liveSHA, partialSHAs, attemptedSHAs, noProductionWrites };
}

/** Whether the site runs this commit, or a deploy of it stopped after its first production write. */
function siteHasSHA({ liveSHA, partialSHAs }, sha) {
  return sha === liveSHA || partialSHAs.has(sha);
}

/** Confirm that the completed deploy checked the served site at its live revision. */
async function readLiveSiteSHA({ repository, environment, read, run }) {
  const source = sourceSHA(run);
  const smokeName = `Deploy (${environment}) / Post-deploy smoke test`;
  let siteChecked = false;
  let liveWrite = false;
  for await (const job of environmentJobs({ repository, environment, read, candidateRunId: run.id })) {
    if (wroteProduction(job)) {
      if (job.head_sha !== source) return '';
      if (deployedLiveCode(job)) liveWrite = true;
    }
    if (job.run_id === run.id && job.name === smokeName && job.conclusion === 'success'
        && (job.run_attempt === undefined || job.run_attempt === run.run_attempt)) siteChecked = true;
    if (siteChecked && liveWrite) return source;
  }
  return '';
}

async function main({ env = process.env, fetch = globalThis.fetch, sleep, runGit = spawnSync, writeSummary = appendFileSync, writeOutput = appendFileSync, log = console } = {}) {
  const repository = env.GITHUB_REPOSITORY;
  const environment = env.EVENT_DEPLOY_ENVIRONMENT;
  const mainSHA = env.GITHUB_SHA;
  const runSHA = env.EVENT_DEPLOY_SHA || mainSHA;
  const runID = env.GITHUB_RUN_ID;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '') ||
      !/^[A-Za-z0-9_-]+$/.test(environment || '') || !SHA.test(mainSHA || '') || !SHA.test(runSHA) || !/^[0-9]+$/.test(runID || '')) {
    log.error('Deploy guard refused: invalid repository, environment, run SHA or run ID');
    return 1;
  }
  let liveSHA = 'unknown';
  const context = () => `environment=${environment} live_sha=${liveSHA || 'none'} run_sha=${runSHA} run_id=${runID}`;
  try {
    // A commit that is not in the full checkout of main gives status 128.
    if (runSHA !== mainSHA && runGit('git', ['merge-base', '--is-ancestor', runSHA, mainSHA], { encoding: 'utf8' }).status !== 0) {
      throw new Error(`The requested commit is not on main; main_sha=${mainSHA}`);
    }
    // The workflow's steps come from the head of main and its scripts from the
    // requested commit. If they do not match, a deploy can stop between its writes.
    if (runSHA !== mainSHA && environment !== 'console') {
      const { status } = runGit('git', ['diff', '--quiet', runSHA, mainSHA, '--', CLIENT_WORKFLOW], { encoding: 'utf8' });
      if (status === 1) throw new Error(`${CLIENT_WORKFLOW} changed on main after the requested commit. Release a newer commit, or revert on main; main_sha=${mainSHA}`);
      if (status !== 0) throw new Error(`Cannot compare ${CLIENT_WORKFLOW} with the requested commit`);
    }
    const allowOlder = env.EVENT_ALLOW_OLDER_SHA === 'true';
    if (!['', 'false', 'true'].includes(env.EVENT_ALLOW_OLDER_SHA || '')) throw new Error('Invalid rollback option');
    const reason = (env.EVENT_ROLLBACK_REASON || '').trim();
    if (allowOlder && (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || !reason || reason.length > 500 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(reason) || !env.GITHUB_STEP_SUMMARY)) {
      throw new Error('Intentional rollback requires workflow_dispatch, a one-line reason (1-500 characters), and a run summary');
    }
    if (!env.GITHUB_TOKEN) throw new Error('GitHub API token is unavailable');
    const read = async (endpoint) => {
      let response;
      try {
        response = await retryHttp(() => fetch(`https://api.github.com${endpoint}`, {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${env.GITHUB_TOKEN}`,
            'X-GitHub-Api-Version': '2022-11-28',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(30_000),
        }), { sleep });
      } catch {
        throw new Error(`GitHub API request failed for ${endpoint.split('?')[0]}`);
      }
      if (!response.ok) throw new Error(`GitHub API returned HTTP ${Number(response.status) || 'unknown'} for ${endpoint.split('?')[0]}`);
      try {
        return await response.json();
      } catch {
        throw new Error(`GitHub API returned invalid JSON for ${endpoint.split('?')[0]}`);
      }
    };
    const live = await readLiveState({ repository, environment, read });
    liveSHA = live.liveSHA;
    if (env.EVENT_SAME_VERSION === 'true' && !siteHasSHA(live, runSHA)) {
      throw new Error('This deploy may not change the version of the site. Release this commit to the site first');
    }
    for (const deployedSHA of new Set([...live.partialSHAs, liveSHA].filter(Boolean))) {
      if (deployedSHA === runSHA) continue;
      const isAncestor = (base, head) => {
        const result = runGit('git', ['merge-base', '--is-ancestor', base, head], { encoding: 'utf8' });
        if (result.error || ![0, 1].includes(result.status)) throw new Error('Cannot verify Git ancestry');
        return result.status === 0;
      };
      if (isAncestor(runSHA, deployedSHA)) {
        if (!allowOlder) {
          log.error(`Deploy guard refused: a newer descendant is already live or has successful production writes; deployment_sha=${deployedSHA} ${context()}`);
          return 1;
        }
      } else if (!isAncestor(deployedSHA, runSHA)) {
        throw new Error('Live and run SHAs have diverged');
      }
    }
    if (allowOlder) {
      writeSummary(env.GITHUB_STEP_SUMMARY, `Intentional rollback enabled: ${context()}\n\nReason: ${JSON.stringify(reason)}\n`);
      log.log(`Intentional rollback enabled; reason=${JSON.stringify(reason)}; ${context()}`);
    }
    // With no complete deploy on record (a new or partly built environment),
    // no SHA proves the deployed functions are whole, so none is passed on.
    const deployed = liveSHA ? [liveSHA, ...live.attemptedSHAs] : [];
    if (env.GITHUB_OUTPUT) {
      writeOutput(env.GITHUB_OUTPUT, `deployed-shas=${deployed.join(' ')}\n`);
      if (live.noProductionWrites) writeOutput(env.GITHUB_OUTPUT, 'no-production-writes=true\n');
    }
    log.log(`Deploy guard passed; ${context()}`);
    return 0;
  } catch (error) {
    log.error(`Deploy guard refused: ${error.message}; ${context()}`);
    return 1;
  }
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}

module.exports = { deployJobs, main, readLiveSiteSHA, readLiveState, siteHasSHA, sourceSHA };

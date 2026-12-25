#!/usr/bin/env node
'use strict';

/**
 * Holds a client deploy until the rehearsal deploy of the same commit ends
 * (the `after_run` input of deploy.yml, issue #1532). A release sends all its
 * deploys at once, so every run has the released commit, and a merge to main
 * during the rehearsal changes nothing.
 *
 * It passes only when that run is the rehearsal site's deploy of the commit
 * that this run deploys, and it succeeded. Everything else fails this run before any write.
 * The run's own result ends the wait. The guard job's time limit is a backstop.
 */

const { setTimeout: delay } = require('node:timers/promises');
const { retryHttp } = require('../console/functions/src/retryHttp.cjs');
const { sourceSHA } = require('./guard-deploy.cjs');

const REHEARSAL = 'rehearsal-nov4';
const WORKFLOW = '.github/workflows/deploy.yml';
const POLL_MS = 20_000;
const UNFINISHED = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];

async function main({ env = process.env, fetch = globalThis.fetch, sleep = delay, log = console } = {}) {
  const { GITHUB_REPOSITORY: repository, EVENT_DEPLOY_SHA: sha, GITHUB_TOKEN: token, EVENT_AFTER_RUN: id, EVENT_DEPLOY_ENVIRONMENT: client } = env;
  const refuse = (reason) => {
    log.error(`Rehearsal wait refused: ${reason}; client=${client} after_run=${/^\d+$/.test(id || '') ? id : 'invalid'} run_sha=${sha}`);
    return 1;
  };
  if (!/^[1-9]\d{0,15}$/.test(id || '')) return refuse('after_run must be a workflow run ID');
  if (client === REHEARSAL) return refuse('the rehearsal site waits for no other run');
  if (!token || !repository || !/^[0-9a-f]{40}$/.test(sha || '')) return refuse('the GitHub run settings are missing');

  for (let told = false; ; told = true) {
    let run;
    try {
      const response = await retryHttp(() => fetch(`https://api.github.com/repos/${repository}/actions/runs/${id}`, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      }), { attempts: 5, sleep });
      if (!response.ok) return refuse(`GitHub answered HTTP ${response.status} for that run`);
      run = await response.json();
    } catch {
      return refuse('GitHub did not answer for that run');
    }
    const source = run ? sourceSHA(run) : '';
    // A bootstrap or site-builder deploy has a longer title and does not count.
    if (run?.id !== Number(id) || run.path !== WORKFLOW || run.event !== 'workflow_dispatch' || run.head_branch !== 'main'
      || ![`Deploy ${REHEARSAL}`, `Deploy ${REHEARSAL} ${source}`].includes(run.display_title)) return refuse(`that run is not a deploy of ${REHEARSAL} from main`);
    if (source !== sha) return refuse(`the rehearsal deployed ${/^[0-9a-f]{40}$/.test(source) ? source : 'an unknown commit'}, not this commit`);
    if (run.status === 'completed') {
      if (run.conclusion !== 'success') return refuse('the rehearsal deploy did not succeed');
      log.log(`The rehearsal deploy succeeded at this commit; client=${client} after_run=${id} run_sha=${sha}`);
      return 0;
    }
    if (!UNFINISHED.includes(run.status)) return refuse('that run has an unknown status');
    if (!told) log.log(`Waiting for the rehearsal deploy: https://github.com/${repository}/actions/runs/${id}`);
    await sleep(POLL_MS);
  }
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}

module.exports = { main };

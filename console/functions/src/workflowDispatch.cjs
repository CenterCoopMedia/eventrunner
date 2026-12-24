'use strict';

/**
 * Starts the frequent repository workflows from Cloud Scheduler. GitHub's own
 * `schedule:` trigger dropped most of their runs: email-reconcile.yml had no
 * run at all in its first day, and the provision-client.yml team sync ran about
 * three times a day instead of every 15 minutes. Neither workflow has a
 * `schedule:` trigger, so this job is their only timed start; each workflow
 * serializes itself with `concurrency`.
 *
 * It uses the console's GitHub App (buildDispatch.cjs) with a token cut down
 * to `actions: write` on CONSOLE_GITHUB_REPOSITORY, and dispatches on main
 * only. A failed dispatch throws, so the scheduled function fails and Cloud
 * Logging records it.
 */
const { GITHUB_HEADERS, githubFetch, installationToken } = require('./buildDispatch.cjs');

const REPOSITORY_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * The workflows the console may start here, with the inputs each run gets.
 * connectStripe is not on a schedule: finishSiteStripe starts it for one
 * application, and the workflow gets only that id.
 */
const WORKFLOWS = Object.freeze({
  emailReconcile: Object.freeze({ workflow: 'email-reconcile.yml', inputs: Object.freeze({}) }),
  teamSync: Object.freeze({ workflow: 'provision-client.yml', inputs: Object.freeze({ team_sync: 'true' }) }),
  connectStripe: Object.freeze({ workflow: 'provision-client.yml', inputs: Object.freeze({ connect_stripe: 'true' }), application: true }),
});

/**
 * @param {{ env: Record<string, string|undefined>, privateKey: string,
 *           fetch: typeof globalThis.fetch, now?: () => number }} input
 * @returns {(name: keyof WORKFLOWS, applicationId?: string) => Promise<void>} throws when it did not dispatch
 */
function createWorkflowDispatcher({ env, privateKey, fetch, now = Date.now }) {
  return async function dispatchWorkflow(name, applicationId) {
    const target = WORKFLOWS[name];
    if (!target) throw new Error(`workflow dispatch: unknown workflow ${name}`);
    if (target.application && !applicationId) throw new Error(`workflow dispatch: ${name} needs an application`);
    const appId = (env.CONSOLE_GITHUB_APP_ID || '').trim();
    const installationId = (env.CONSOLE_GITHUB_INSTALLATION_ID || '').trim();
    const repository = (env.CONSOLE_GITHUB_REPOSITORY || '').trim();
    if (!appId || !installationId || !REPOSITORY_RE.test(repository) || !privateKey) {
      throw new Error('workflow dispatch: the GitHub App is not set up');
    }
    const token = await installationToken({
      appId, installationId, privateKey, repository, permissions: { actions: 'write' }, fetch, now,
    });
    await githubFetch(fetch, `dispatch ${target.workflow}`, `/repos/${repository}/actions/workflows/${target.workflow}/dispatches`, {
      method: 'POST',
      headers: { ...GITHUB_HEADERS, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ref: 'main', inputs: { ...target.inputs, ...(target.application ? { application_id: applicationId } : {}) } }),
    });
  };
}

/** A scheduled job that starts one workflow. */
const dispatchJob = (name) => async ({ dispatchWorkflow }) => dispatchWorkflow(name);

module.exports = { WORKFLOWS, createWorkflowDispatcher, dispatchJob };

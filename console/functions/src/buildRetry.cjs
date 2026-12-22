'use strict';

/**
 * The build record and the retry (ADR 0007). The record's shape and the
 * gate are in buildState.cjs.
 *
 * Without a retry a failed build is a dead end. The steps are safe to run
 * again, so a retry starts the same workflow.
 */

const { requestTitle } = require('./answers.cjs');
const { ConsoleError } = require('./http.cjs');
const { randomUUID } = require('node:crypto');
const { isOperator, readMember, toIso } = require('./access.cjs');
const { BUILD_COLLECTION, RETRY_STATUSES, buildWentSilent, canRetryBuild, readBuild } = require('./buildState.cjs');
const { notifyOperators } = require('./applicationStatus.cjs');
const { connectionProblem } = require('./connectionState.cjs');
const { takeSlotIn } = require('./rateLimit.cjs');
const { applicationRef, readApplication, requireAppId, reviewedAnswers, siteNameOf, NOT_FOUND } = require('./reviewAccess.cjs');
const { provisionRunTitle, runStartBuild } = require('./buildDispatch.cjs');

const DAY_MS = 24 * 60 * 60 * 1000;
const OWNER_RETRIES_PER_DAY = 5;

function readableBuild(build) {
  if (!build) return null;
  return {
    state: build.state,
    runUrl: build.runUrl || null,
    testMode: build.testMode === true,
    startedAt: toIso(build.startedAt),
    updatedAt: toIso(build.updatedAt),
    finishedAt: toIso(build.finishedAt),
    failedStep: build.failedStep || null,
    error: build.error || null,
    ...(build.capacityPreflight ? { capacityPreflight: {
      checkedAt: toIso(build.capacityPreflight.checkedAt), checks: build.capacityPreflight.checks,
    } } : {}),
    steps: (Array.isArray(build.steps) ? build.steps : []).map((step) => ({
      id: step.id,
      label: step.label,
      state: step.state,
      at: toIso(step.at),
      detail: step.detail || null,
    })),
  };
}

/** Operators, and the request's Owners. A stranger reads the same as for a missing request. */
async function requireRetrier(db, app, user) {
  if (await isOperator(db, user.email)) return { operator: true };
  const member = typeof app.orgId === 'string' ? await readMember(db, app.orgId, user.uid) : null;
  if (!member) throw new ConsoleError(404, 'not-found', NOT_FOUND);
  if (member.role !== 'owner') throw new ConsoleError(403, 'forbidden', 'Only an Owner can retry the build.');
  return { operator: false };
}

/** @throws {ConsoleError} 409 when this request cannot be built again now */
function refuseRetry(app, build, at, testMode) {
  if (!canRetryBuild(app, build, at)) {
    throw new ConsoleError(409, 'not-retryable', 'This build has not failed. Reload the page to see it.');
  }
  // A run on this connection can only fail again: the account is gone, in test mode, or being changed.
  const problem = connectionProblem(reviewedAnswers(app)?.tickets?.choice, app.connections, { testMode });
  if (problem) throw new ConsoleError(409, 'connection-needed', `${problem.message} Then retry the build.`);
}

/**
 * One transaction claims the next attempt. A second click while a build is
 * starting or running returns its current state. The record stays
 * `queued` until the run writes over it. The slot is in that transaction, so a
 * refused retry does not use one of an Owner's daily slots.
 *
 * @returns {Promise<{ body: { started: boolean, stillBuilding?: boolean, needsHelp?: boolean } }>} `started` is false when
 *   the dispatch failed, which runStartBuild records and tells operators
 */
async function retryBuild(deps, { body, user }) {
  const { db, now = Date.now, consoleTestMode: testMode = false } = deps;
  const appId = requireAppId(body.appId);
  const first = await readApplication(db, appId);
  const { operator } = await requireRetrier(db, first, user);
  const ref = applicationRef(db, appId);
  const buildRef = db.collection(BUILD_COLLECTION).doc(appId);
  const attemptId = randomUUID();
  const result = await db.runTransaction(async (tx) => {
    const [snap, buildSnap] = await Promise.all([tx.get(ref), tx.get(buildRef)]);
    if (!snap.exists) throw new ConsoleError(404, 'not-found', NOT_FOUND);
    const data = snap.data();
    const build = buildSnap.data();
    if (RETRY_STATUSES.includes(data.status)) {
      if (!canRetryBuild(data, build, now()) && (build?.state === 'running' || ['pending', 'started'].includes(data.buildStart?.state))) {
        return { body: { started: false, stillBuilding: true } };
      }
      if (!operator && data.buildStart?.needsHelp) return { body: { started: false, needsHelp: true } };
    }
    refuseRetry(data, build, now(), testMode);
    if (!operator) {
      await takeSlotIn(tx, db, {
        key: `retry-build-${user.uid}`,
        max: OWNER_RETRIES_PER_DAY,
        windowMs: DAY_MS,
        now,
        message: 'You have retried the build too many times today. Try again tomorrow.',
      });
    }
    const at = new Date(now());
    tx.update(ref, { buildStart: { state: 'pending', at, attemptId } });
    if (buildSnap.exists) tx.update(buildRef, { state: 'queued', updatedAt: at });
    tx.create(db.collection('console_audit').doc(), { action: 'build-retried', appId, by: user.uid, at });
    return { app: data };
  });
  if (result.body) return result;
  const { app } = result;
  const started = await runStartBuild(
    { log: console, now, ...deps },
    { orgId: app.orgId, appId, eventName: requestTitle(reviewedAnswers(app)), by: user.uid, attemptId },
  );
  const needsHelp = !started && (await ref.get()).data()?.buildStart?.needsHelp === true;
  return { body: { started, ...(needsHelp ? { needsHelp } : {}) } };
}

/** Flag one silent request in a transaction, so two runs of the job tell people once. @returns {Promise<boolean>} whether this call flagged it */
function runIdentity(app, build) {
  return build?.state === 'running' ? build.runUrl?.match(/\/actions\/runs\/(\d+)$/)?.[1] : app.buildStart?.runId;
}

async function flagSilentBuild(db, appId, at, observed) {
  const ref = applicationRef(db, appId);
  const buildRef = db.collection(BUILD_COLLECTION).doc(appId);
  return db.runTransaction(async (tx) => {
    const [snap, buildSnap] = await Promise.all([tx.get(ref), tx.get(buildRef)]);
    const app = snap.data();
    const build = buildSnap.data();
    if (!app || !RETRY_STATUSES.includes(app.status) || app.buildStart?.state === 'failed'
      || ['failed', 'waiting', 'done'].includes(build?.state)) return false;
    if (!observed.attemptId && !buildWentSilent(app, build, at)) return false;
    if (app.buildStart?.attemptId !== observed.attemptId || runIdentity(app, build) !== observed.runId) return false;
    const when = new Date(at);
    tx.update(ref, { buildStart: { ...app.buildStart, state: 'failed', at: when } });
    if (build?.state === 'running') tx.update(buildRef, { state: 'failed', finishedAt: when, updatedAt: when });
    tx.create(db.collection('console_audit').doc(), { action: 'build-went-silent', appId, by: 'build-watch', at: when });
    return true;
  });
}

/**
 * The scheduled job for runs that cannot report: one that fails before it signs
 * in to Google Cloud writes nothing, and a lost runner stays `running`.
 * Flag the request and alert the hosting team once per attempt.
 *
 * @returns {Promise<{ flagged: string[], failed: string[] }>}
 */
async function reportSilentBuilds(deps) {
  const { db, provisionRuns, now = Date.now, log = console } = deps;
  const at = now();
  const flagged = [];
  const failed = [];
  for (const status of RETRY_STATUSES) {
    const snap = await db.collection('applications').where('status', '==', status).get();
    for (const doc of snap.docs) {
      try {
        const app = doc.data();
        const build = await readBuild((r) => r.get(), db, doc.id);
        const attemptId = app.buildStart?.attemptId;
        const runId = runIdentity(app, build);
        let observedRunUrl;
        const notice = { orgId: app.orgId, appId: doc.id, eventName: requestTitle(reviewedAnswers(app)) };
        if (attemptId && !runId && ['pending', 'started'].includes(app.buildStart.state) && (!build || build.state === 'queued')) {
          const runs = await provisionRuns.findProvisionRuns(provisionRunTitle(doc.id, attemptId), toIso(app.buildStart.at));
          if (runs.length === 0) {
            await runStartBuild({ log, now, ...deps }, { ...notice, attemptId, by: 'build-watch' });
            continue;
          }
          if (runs.some((run) => run.status !== 'completed')) continue;
          observedRunUrl = runs[0].html_url;
        } else {
          if (!buildWentSilent(app, build, at)) continue;
          if (attemptId) {
            if (!runId) continue;
            const run = await provisionRuns.get(runId);
            if (run.status !== 'completed' || run.path !== '.github/workflows/provision-client.yml'
              || run.display_title !== provisionRunTitle(doc.id, attemptId) || run.head_branch !== 'main') continue;
            observedRunUrl = run.html_url;
          }
        }
        if (!(await flagSilentBuild(db, doc.id, at, { attemptId, runId }))) continue;
        flagged.push(doc.id);
        await notifyOperators({ log, ...deps }, { ...notice, site: siteNameOf(app), kind: 'build-run-failed',
          failedStep: build?.state === 'running' ? build.steps?.at(-1)?.id : 'dispatch',
          runUrl: observedRunUrl || (build?.state === 'running' ? build.runUrl : null),
          problem: 'The run stopped without reporting. Read the run log.' });
      } catch (err) {
        failed.push(doc.id);
        log.error('console could not report a silent build', doc.id, err);
      }
    }
  }
  return { flagged, failed };
}

module.exports = { BUILD_COLLECTION, canRetryBuild, readBuild, readableBuild, reportSilentBuilds, retryBuild };

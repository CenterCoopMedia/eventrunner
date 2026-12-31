'use strict';

/**
 * Whether a build can be tried again. Pure, and apart from buildRetry.cjs, so
 * the request and connection modules can ask without an import cycle.
 *
 * `console_builds/{appId}` is the record scripts/provision-client.cjs writes:
 * { state, runUrl, testMode, startedAt, updatedAt, finishedAt, failedStep,
 *   error, steps: [{ id, label, state, at, detail }] }
 * The browser cannot read it (console/firestore.rules). An operator reads it
 * through getApplicationForReview; a client gets only buildForClient.
 */

const { toMillis } = require('./access.cjs');
const { connectionProblem } = require('./connectionState.cjs');
const { reviewedAnswers } = require('./reviewAccess.cjs');

const BUILD_COLLECTION = 'console_builds';
const { CONSOLE_REQUEST_GROUPS, CONSOLE_BUILD_PHASES } = require('shared/consoleRequest');
const RETRY_STATUSES = CONSOLE_REQUEST_GROUPS.building;
const BUILD_IDS = CONSOLE_BUILD_PHASES.flatMap((phase) => phase.steps);
// The step of scripts/provision-client.cjs that tests the client's ticket account.
const TICKETS_STEP = 'tickets';

/** @returns {Promise<object|null>} the stored record, read with `get` (a transaction's or the database's) */
async function readBuild(get, db, appId) {
  const snap = await get(db.collection(BUILD_COLLECTION).doc(appId));
  return snap.exists ? snap.data() : null;
}

function currentBuildRunId(app, build, repository) {
  const start = app.buildStart;
  const prefix = `https://github.com/${repository}/actions/runs/`;
  const claimedRun = build?.state !== 'queued' && build?.attemptId === start?.attemptId && build?.runUrl?.startsWith(prefix)
    ? build.runUrl.slice(prefix.length) : null;
  return [start?.runId, claimedRun].find((id) => typeof id === 'string' && /^[1-9]\d*$/.test(id));
}

function canRetryBuild(app, build) {
  const start = app.buildStart;
  return RETRY_STATUSES.includes(app.status)
    && build?.state !== 'running'
    && ((build?.attemptId === start?.attemptId && ['failed', 'waiting'].includes(build?.state))
      || (start?.state === 'failed' && (start.rejected === true || Boolean(start.runId) || !start.attemptId)));
}

/** Safe, factual progress. Queued retries cannot reuse the previous run's completed rows. */
function clientProgress(app, build, at) {
  const hasProgress = ['running', 'waiting'].includes(build?.state);
  const rows = hasProgress && Array.isArray(build.steps) ? build.steps : [];
  const last = rows.at(-1);
  const index = BUILD_IDS.indexOf(last?.id);
  const current = index >= 0 ? last.id : null;
  const phase = CONSOLE_BUILD_PHASES.find((item) => item.steps.includes(current));
  const done = new Set(rows.filter((row) => row.state === 'done' && BUILD_IDS.includes(row.id)).map((row) => row.id)).size;
  const startedAt = toMillis(hasProgress ? build.startedAt : app.buildStart?.at);
  const elapsedMinutes = Number.isFinite(startedAt) ? Math.max(0, Math.floor((at - startedAt) / 60_000)) : null;
  const retrying = last?.state === 'running' && last.retrying === true;
  return {
    current,
    done,
    total: BUILD_IDS.length,
    step: index + 1,
    phrase: phase?.label || 'Starting the build',
    startedAt: elapsedMinutes === null ? null : new Date(startedAt).toISOString(),
    ...(elapsedMinutes !== null ? { elapsedMinutes } : {}),
    ...(retrying ? { retrying: true } : {}),
    delayed: elapsedMinutes >= 60 && build?.state !== 'waiting',
  };
}

/** What a client may know: never the error text, the run address or the step detail. */
function buildForClient(app, build, at, { testMode = false } = {}) {
  const retryable = canRetryBuild(app, build);
  const waiting = retryable && build?.state === 'waiting';
  const failed = retryable && !waiting;
  const choice = reviewedAnswers(app)?.tickets?.choice;
  // A retry whose dispatch failed leaves the record `queued`, with the previous ticket action still on it.
  const ticketsFailed = build?.failedStep === TICKETS_STEP && build.needsReconnect === true;
  const retryNeedsAccount = retryable && Boolean(connectionProblem(choice, app.connections, { testMode }));
  // An account connected after the failed run finished is a new one. The page then
  // stops calling it the account we could not use; reconnecting stays open until the retry.
  const reconnected = retryable && ticketsFailed && toMillis(app.connections?.[choice]?.connectedAt) > toMillis(build.finishedAt);
  const needsHelp = failed && (app.buildStart?.needsHelp === true || !ticketsFailed);
  const needsReconnect = retryable && (retryNeedsAccount || (ticketsFailed && !(needsHelp && reconnected)));
  return {
    failed, needsReconnect,
    ...(needsHelp ? { needsHelp: true } : {}),
    ...(needsReconnect && reconnected ? { reconnected: true } : {}),
    ...(waiting ? { waiting: true } : {}),
    ...(!failed && RETRY_STATUSES.includes(app.status) ? clientProgress(app, build, at) : {}),
  };
}

module.exports = { BUILD_COLLECTION, RETRY_STATUSES, buildForClient, canRetryBuild, currentBuildRunId, readBuild };

'use strict';

/**
 * firebase-debug.log text for a failed functions deploy, written by the pinned
 * firebase-tools logger with its own error classes, the way
 * deploy/functions/release (index.js and fabricator.js) logs it.
 *
 * Messages come from the Dec. 10, 2026 deploy audit (#1807) failure tails:
 * - quota: run 41946032124 (rehearsal-nov4 bootstrap), the 429 on
 *   'Per project mutation requests';
 * - eventarc: run 48598903937 (localnewsday bootstrap) ended in "Failed to
 *   create function" for 9 triggers. Its tail cut the cause; the message is
 *   Google's, as firebase-tools gcp/cloudfunctionsv2.js matches it.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { logger, useFileLogger } = require('firebase-tools/lib/logger.js');
const { FirebaseError } = require('firebase-tools/lib/error.js');
const { responseToError } = require('firebase-tools/lib/responseToError.js');
const { DeploymentError, AbortedDeploymentError } = require('firebase-tools/lib/deploy/functions/release/reporter.js');

const PROJECT = 'demo-project';
const REGION = 'us-central1';
// Endpoint JSON in the log carries environment values; output must never show this one.
const ENV_PROBE = 'env-value-never-printed';

const MESSAGES = {
  quota: "Quota exceeded for quota metric 'Per project mutation requests' and limit 'Per project mutation requests "
    + "per minute per region' of service 'cloudfunctions.googleapis.com' for consumer 'project_number:000000000000'.",
  eventarc: 'Invalid resource state for "": Permission denied while using the Eventarc Service Agent. If you recently '
    + 'started to use Eventarc, it may take a few minutes before all necessary permissions are propagated to the '
    + 'Service Agent. Otherwise, verify that it has Eventarc Service Agent role.',
  permission: "Permission 'cloudfunctions.functions.update' denied on 'projects/demo-project/locations/us-central1/functions'",
  build: 'Build failed with status: FAILURE. Could not build the function due to a syntax error in the source.',
};

const endpoint = (id) => ({ id, region: REGION, platform: 'gcfv2', environmentVariables: { EVENT_PROBE: ENV_PROBE } });
const functionName = (id) => `projects/${PROJECT}/locations/${REGION}/functions/${id}`;

/** An HTTP refusal of the create or update call (gcp/cloudfunctionsv2.js functionsOpLogReject). */
function httpFailure(id, op, statusCode, state, message) {
  const api = responseToError({ statusCode }, { error: { code: statusCode, message, status: state } },
    `https://cloudfunctions.googleapis.com/v2/projects/${PROJECT}/locations/${REGION}/functions?functionId=${id}`);
  return new DeploymentError(endpoint(id), op, new FirebaseError(`Failed to ${op} function ${functionName(id)}`, {
    original: api, status: statusCode, context: { function: id },
  }));
}

/** A failed long-running operation (operation-poller.js wraps op.error). */
function operationFailure(id, op, code, message) {
  return new DeploymentError(endpoint(id), op, new FirebaseError(message, { status: code, original: { code, message } }));
}

const failures = {
  quota: (id, op = 'create') => httpFailure(id, op, 429, 'RESOURCE_EXHAUSTED', MESSAGES.quota),
  cpuQuota: (id) => operationFailure(id, 'create', 13, 'Container Healthcheck failed. Quota exceeded for total allowable CPU per project per region.'),
  eventarc: (id) => operationFailure(id, 'create', 9, MESSAGES.eventarc),
  permission: (id, op = 'create') => httpFailure(id, op, 403, 'PERMISSION_DENIED', MESSAGES.permission),
  build: (id) => operationFailure(id, 'create', 3, MESSAGES.build),
  aborted: (id) => new AbortedDeploymentError(endpoint(id)),
};

/** Write the log through firebase-tools' own file transport and return its text. */
async function firebaseDebugLog(errors) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'firebase-debug-'));
  const file = path.join(directory, 'firebase-debug.log');
  try {
    useFileLogger(file);
    const transport = logger.transports.find((entry) => entry.dirname === directory);
    // Wait for each entry to reach the file, so a long log never stalls on stream backpressure.
    const write = (level, message) => new Promise((resolve) => {
      transport.once('logged', resolve);
      logger[level](message);
    });
    for (const error of errors) await write('error', error.original.message);
    if (errors.length) {
      await write('debug', 'Functions deploy failed.');
      for (const error of errors) await write('debug', JSON.stringify(error, null, 2));
    }
    await new Promise((resolve) => {
      transport.on('finish', resolve);
      logger.remove(transport);
      transport.end();
    });
    return fs.readFileSync(file, 'utf8');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { MESSAGES, ENV_PROBE, failures, firebaseDebugLog };

#!/usr/bin/env node
'use strict';

/**
 * Every `firebase deploy` in this repository builds its arguments here:
 * scripts/deploy-functions.cjs, and the workflow steps through this file's CLI.
 *
 * --non-interactive is always present: a CI deploy must stop on a prompt,
 * never wait on stdin.
 *
 * --force is present only when a caller passes force: true. firebase-tools
 * reads that one flag as consent to accept a new retry (failure) policy, set a
 * cleanup policy, delete deployed functions missing from source, delete
 * Firestore indexes missing from the file and accept unsafe trigger changes.
 * A blanket --force would let any deploy delete production functions or
 * indexes without a prompt. Only deploy-functions.cjs passes it, for selectors
 * it has proven reach only new functions or retry upgrades of unchanged
 * triggers.
 *
 * CLI: node scripts/firebase-deploy.cjs --project <id> [--only <targets>]
 * runs the deploy through the paced CLI entrypoint and, when it fails, prints
 * the failed functions and error lines from firebase-debug.log. firebase-tools
 * prints a function's cause long before its last line, so without this summary
 * the job log tail ends at "There was an error deploying functions".
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const DEBUG_LOG = 'firebase-debug.log';
// One deploy's error blocks hold every failed endpoint; 100 failed creates are about 400 KB.
const MAX_DEBUG_LOG_BYTES = 4 * 1024 * 1024;
const MAX_MESSAGE_CHARS = 500;
const MAX_ERROR_LINES = 10;

function firebaseDeployArgs({ projectId, only, force = false }) {
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(projectId)) {
    throw new Error('firebase deploy needs a valid project id');
  }
  if (only !== undefined && (typeof only !== 'string' || !/^[A-Za-z0-9:_,.-]+$/.test(only))) {
    throw new Error('firebase deploy --only needs a comma-separated target list');
  }
  return [
    'deploy',
    ...(only ? ['--only', only] : []),
    '--project', projectId,
    '--non-interactive',
    ...(force ? ['--force'] : []),
  ];
}

function debugLogSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/** The CLI appends to an existing log, so read only what this child wrote. */
function readDebugLogSince(file, offset) {
  let descriptor;
  try {
    descriptor = fs.openSync(file, 'r');
    const size = fs.fstatSync(descriptor).size;
    const start = Math.max(offset, size - MAX_DEBUG_LOG_BYTES);
    const buffer = Buffer.alloc(size - start);
    fs.readSync(descriptor, buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

/** Run one firebase-tools child; a failed child carries the log text it wrote. */
function runFirebase(args, {
  spawn = spawnSync,
  cwd = process.cwd(),
  stdio = 'inherit',
  env,
} = {}) {
  const debugLogFile = path.join(cwd, DEBUG_LOG);
  const offset = debugLogSize(debugLogFile);
  const result = spawn(process.execPath, [path.join(__dirname, 'firebase-functions-cli.cjs'), ...args], {
    cwd, stdio, ...(env ? { env } : {}),
  });
  if (!result.error && result.status === 0) return result;
  return { ...result, debugLog: readDebugLogSince(debugLogFile, offset) };
}

// Each log entry starts with its level; JSON from logger.debug(JSON.stringify(x, null, 2)) continues on unprefixed lines.
const ENTRY_START = /^\[(?:debug|info|warn|error)\] /;
const DEBUG_PREFIX = /^\[debug\] \[[^\]]*\] /;

function logEntries(text) {
  const entries = [];
  for (const line of text.split('\n')) {
    if (ENTRY_START.test(line) || entries.length === 0) entries.push(line);
    else entries[entries.length - 1] += `\n${line}`;
  }
  return entries;
}

function cleanMessage(value) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}...` : text;
}

/** Walk a serialized error's original chain; firebase-tools nests API and operation errors there. */
function errorChain(error) {
  const chain = [];
  for (let current = error, depth = 0; current && typeof current === 'object' && depth < 6; depth += 1) {
    const body = current.context?.body?.error;
    chain.push({
      message: cleanMessage(current.message),
      codes: [current.status, current.code, current.context?.response?.statusCode, body?.code]
        .filter((value) => Number.isInteger(value)),
      states: [current.status, body?.status].filter((value) => typeof value === 'string'),
    });
    current = current.original;
  }
  return chain;
}

/**
 * firebase-tools release/index.js logs "Functions deploy failed." and then each
 * DeploymentError as JSON: { endpoint, op, original }. Only the endpoint id and
 * region and the error chain are read; endpoint JSON also holds environment
 * values, which are never printed.
 */
function failedFunctions(text) {
  const entries = logEntries(text);
  const start = entries.findLastIndex((entry) => entry.replace(DEBUG_PREFIX, '').trim() === 'Functions deploy failed.');
  if (start === -1) return [];
  const failures = [];
  for (const entry of entries.slice(start + 1)) {
    const body = entry.replace(DEBUG_PREFIX, '');
    if (!DEBUG_PREFIX.test(entry) || !body.startsWith('{')) break;
    let error;
    try {
      error = JSON.parse(body);
    } catch {
      break;
    }
    const id = error?.endpoint?.id;
    const region = error?.endpoint?.region;
    if (typeof id !== 'string' || typeof region !== 'string' || typeof error.op !== 'string') continue;
    failures.push({ id, region, op: error.op, chain: errorChain(error.original) });
  }
  return failures;
}

function errorLines(text) {
  const lines = [];
  for (const entry of logEntries(text)) {
    if (!entry.startsWith('[error] ')) continue;
    const line = cleanMessage(entry.slice('[error] '.length).split('\n')[0]);
    if (line && !lines.includes(line)) lines.push(line);
  }
  return lines.slice(-MAX_ERROR_LINES);
}

// Messages are matched as firebase-tools and Google return them; see the tests for each source run.
const QUOTA = /Quota exceeded|RESOURCE_EXHAUSTED/;
const EVENTARC_PROPAGATION = /If you recently started to use Eventarc, it may take a few minutes/;

/**
 * quota: Google's per-project write quota (HTTP 429, gRPC 8 RESOURCE_EXHAUSTED).
 * propagation: a new project's permissions or service agents are not ready yet
 * (HTTP 403 or gRPC 7 PERMISSION_DENIED, gRPC 9 FAILED_PRECONDITION, the Eventarc
 * agent message). A permission error on a function that already existed is a
 * real configuration fault, so propagation applies only to new functions.
 */
function failureKind(failure, isNew) {
  const codes = failure.chain.flatMap((link) => link.codes);
  const states = failure.chain.flatMap((link) => link.states);
  const messages = failure.chain.map((link) => link.message).join('\n');
  if (codes.includes(429) || codes.includes(8) || states.includes('RESOURCE_EXHAUSTED') || QUOTA.test(messages)) return 'quota';
  if (!isNew) return null;
  // Operation errors carry gRPC codes (7 PERMISSION_DENIED, 9 FAILED_PRECONDITION); HTTP codes are 100 or more.
  if (codes.some((code) => [403, 7, 9].includes(code))
      || states.includes('PERMISSION_DENIED') || states.includes('FAILED_PRECONDITION')
      || EVENTARC_PROPAGATION.test(messages)) return 'propagation';
  return null;
}

function causeMessage(failure) {
  const link = [...failure.chain].reverse().find((entry) => entry.message && !/^Failed to \S+ function /.test(entry.message));
  return link?.message || failure.chain[0]?.message || 'no message';
}

/**
 * Describe a failed CLI child from the log text it wrote. `isNew(id, region)`
 * says whether the function was absent before the deploy. The run is
 * recoverable only when every failed function has a known transient kind.
 */
function describeFailure(debugLog, { isNew = () => false } = {}) {
  const text = typeof debugLog === 'string' ? debugLog : '';
  // reporter.js AbortedDeploymentError: a delete skipped after another failure. Its
  // original is a bare Error("aborted"), which serializes as {}.
  const aborted = (failure) => failure.op === 'delete' && failure.chain.every((link) => !link.message && link.codes.length === 0);
  const failures = failedFunctions(text).filter((failure) => !aborted(failure))
    .map((failure) => ({ ...failure, kind: failureKind(failure, isNew(failure.id, failure.region)) }));
  const lines = failures.map((failure) => `${failure.op} ${failure.id}(${failure.region}): ${causeMessage(failure)}`);
  if (failures.length === 0) lines.push(...errorLines(text));
  const recoverable = failures.length > 0 && failures.every((failure) => failure.kind);
  return {
    lines,
    failures,
    recovery: recoverable
      ? { kind: failures.some((failure) => failure.kind === 'quota') ? 'quota' : 'propagation', ids: [...new Set(failures.map((f) => f.id))] }
      : null,
  };
}

function printFailure(log, label, result, detail) {
  log.error(`${label} (exit ${result.status ?? 'unknown'})${result.error ? `: ${result.error.message}` : ''}`);
  if (detail.lines.length === 0) {
    log.error(`${label}: firebase-debug.log has no error lines for this run`);
    return;
  }
  for (const line of detail.lines) log.error(`${label}: ${line}`);
}

function parseCliArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const [flag, value] = [argv[index], argv[index + 1]];
    if (!['--project', '--only'].includes(flag) || value === undefined || flag.slice(2) in options) {
      throw new Error('usage: firebase-deploy.cjs --project <id> [--only <targets>]');
    }
    options[flag.slice(2)] = value;
  }
  if (!options.project) throw new Error('usage: firebase-deploy.cjs --project <id> [--only <targets>]');
  return firebaseDeployArgs({ projectId: options.project, only: options.only });
}

function cli(argv, { run = runFirebase, log = console } = {}) {
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    log.error(`firebase-deploy: ${error.message}`);
    return 64;
  }
  const result = run(args);
  if (!result.error && result.status === 0) return 0;
  printFailure(log, 'firebase-deploy: firebase deploy failed', result, describeFailure(result.debugLog));
  return Number.isInteger(result.status) && result.status > 0 ? result.status : 1;
}

if (require.main === module) {
  process.exitCode = cli(process.argv.slice(2));
}

module.exports = {
  firebaseDeployArgs,
  runFirebase,
  describeFailure,
  printFailure,
  cli,
};

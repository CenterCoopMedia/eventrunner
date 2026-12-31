// The sender for client-error capture (lib/errorReporting.js): the benign
// filter, the session throttle and the POST to logClientError. It loads with
// the first report, so it stays out of the public first paint.
import { IS_DEMO } from './demoMode.js';
import { chunkRecoveryFailureMessage, isChunkLoadError, recoverChunk } from './chunkReload.js';
import { resolveFunctionsOrigin } from './errorReporting.js';

const SAFELINKS_RE = /safelinks\.protection\.outlook\.com/i;
const STALE_BUNDLE_RE = new RegExp(
  [
    'ChunkLoadError',
    'Loading chunk \\d+ failed',
    'Failed to fetch dynamically imported module',
    'error loading dynamically imported module',
    'Importing a module script failed',
    'Unable to preload CSS',
  ].join('|'),
  'i',
);
const BROWSER_EXTENSION_RE = new RegExp(
  [
    'chrome-extension://',
    'moz-extension://',
    'safari-extension://',
    'safari-web-extension://',
    'extension context invalidated',
  ].join('|'),
  'i',
);

// Microsoft's link scanners reject with exactly this text from their own
// injected script (issue #1581). Only the whole message matches, so our own
// non-Error rejections still report.
const LINK_SCANNER_REJECTION_RE = /^Object Not Found Matching Id:\d+, MethodName:\w+, ParamCount:\d+$/;

/** @param {{message?: string, stack?: string, url?: string, userAgent?: string}} report */
export function isBenignClientError(report = {}) {
  if (typeof report.message === 'string' && LINK_SCANNER_REJECTION_RE.test(report.message)) return true;
  const haystacks = [report.message, report.stack, report.url, report.userAgent]
    .filter((value) => typeof value === 'string' && value.length > 0);
  return haystacks.some(
    (value) => SAFELINKS_RE.test(value) || STALE_BUNDLE_RE.test(value) || BROWSER_EXTENSION_RE.test(value),
  );
}

export const MAX_REPORTS_PER_SESSION = 20;
export const DEDUPE_WINDOW_MS = 30_000;

let sentCount = 0;
/** @type {Map<string, number>} report key -> last-sent ms */
const recentReports = new Map();

/** Test hook: drop in-memory throttle/dedupe state between test cases. */
export function resetErrorReportingStateForTest() {
  sentCount = 0;
  recentReports.clear();
}

function shouldThrottle(key, nowMs) {
  if (sentCount >= MAX_REPORTS_PER_SESSION) return true;
  const last = recentReports.get(key);
  if (last !== undefined && nowMs - last < DEDUPE_WINDOW_MS) return true;
  return false;
}

/**
 * Queue one report to logClientError, applying the benign filter and the
 * session throttle. Returns null when the report is not sent (the demo, a
 * benign or empty report, no endpoint, or the throttle), and otherwise the
 * request's outcome: a promise that resolves true only when logClientError
 * accepted the report. Never throws, and the promise never rejects.
 * @param {{message: string, stack?: string|null, url?: string|null,
 *           userAgent?: string|null, context?: object|null}} report
 * @param {{ env?: object, fetchImpl?: typeof fetch, now?: () => number }} [deps]
 * @returns {Promise<boolean> | null}
 */
export function queueClientError(report, deps = {}) {
  const { env, fetchImpl = typeof fetch === 'function' ? fetch : null, now = Date.now } = deps;
  try {
    // Backstop for any direct caller: initErrorReporting already declines to
    // install its listeners in the demo, but the sender itself must never be
    // the thing that reaches the network there.
    if (IS_DEMO) return null;
    if (!report || typeof report.message !== 'string' || report.message.length === 0) return null;
    if (isBenignClientError(report)) return null;
    if (!fetchImpl) return null;

    const origin = resolveFunctionsOrigin(env, 'logClientError');
    if (!origin) return null;

    const nowMs = now();
    const key = `${report.message}|${report.url || ''}`;
    if (shouldThrottle(key, nowMs)) return null;
    recentReports.set(key, nowMs);
    sentCount += 1;

    return Promise.resolve(fetchImpl(`${origin}/logClientError`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // keepalive lets the request survive a page unload triggered by the
      // same error (e.g. a crash during navigation).
      keepalive: true,
      body: JSON.stringify(report),
    })).then((response) => Boolean(response?.ok), () => false);
  } catch {
    // Reporting must never become a second uncaught error.
    return null;
  }
}

/**
 * Send one report (queueClientError). Resolves true only when logClientError
 * accepted the report, so a caller can try again later. Never throws.
 * @param {Parameters<typeof queueClientError>[0]} report
 * @param {Parameters<typeof queueClientError>[1]} [deps]
 * @returns {Promise<boolean>}
 */
export async function reportClientError(report, deps = {}) {
  return (await queueClientError(report, deps)) ?? false;
}

/**
 * @param {ErrorEvent} event
 * @param {Parameters<typeof reportClientError>[1]} [deps] forwarded to reportClientError
 */
export function reportFromWindowErrorEvent(event, deps) {
  const error = event?.error;
  return reportClientError({
    message: (error && error.message) || event?.message || 'Unknown error',
    stack: error && typeof error.stack === 'string' ? error.stack : null,
    url: typeof window !== 'undefined' ? window.location.href : null,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
    context: { source: 'window-error', filename: event?.filename || null, lineno: event?.lineno ?? null, colno: event?.colno ?? null },
  }, deps);
}

/**
 * @param {PromiseRejectionEvent} event
 * @param {Parameters<typeof reportClientError>[1]} [deps] forwarded to reportClientError
 */
export async function reportFromRejectionEvent(event, deps) {
  const reason = event?.reason;
  // A page that closes ends its reads, and the Firebase SDK does not catch all
  // of its own. A caught abort never comes here: its caller shows the failure.
  // Only the name tells it apart, and a sent report has no name to filter by.
  if (reason?.name === 'AbortError') return null;
  const chunk = isChunkLoadError(reason);
  if (chunk && await recoverChunk()) return null;
  const recoveryFailure = chunk ? chunkRecoveryFailureMessage(reason) : null;
  const message = reason instanceof Error
    ? reason.message
    : typeof reason === 'string'
      ? reason
      : 'Unhandled promise rejection';
  return reportClientError({
    message: recoveryFailure || message,
    stack: !recoveryFailure && reason instanceof Error && typeof reason.stack === 'string' ? reason.stack : null,
    url: typeof window !== 'undefined' ? window.location.href : null,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
    context: { source: 'unhandled-rejection' },
  }, deps);
}

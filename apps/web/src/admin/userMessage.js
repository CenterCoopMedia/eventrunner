// One mapping from an admin error to the words an organizer reads
// (docs/COPY_STYLE.md, Errors the admin shows). communicationsError,
// contentError and plannerMessage all delegate here.
//
// The words claim only what the code knows. "Was not saved" and "nothing
// changed" need a refusal: the server answered and said no. A lost answer,
// a timeout, or a 5xx with no reason may have stored the change, so those
// say "We could not tell" and how to check. A system error is reported
// quietly; no message says the team was told, since that is not known when
// the words appear.
import { CHECK_IN_NEW_TAB, UNCONFIRMED_MESSAGE, isUnconfirmedError, isUnconfirmedFirestoreError } from '../lib/authedWrite.js';
import { isClientErrorReportingEnabled } from '../lib/errorReporting.js';
import { queueClientError } from '../lib/clientErrorReport.js';

/** The server's reason in one `fieldErrors` segment, without the field name adminApi puts first. */
export const reasonOf = ({ field, message }) => (field ? message.slice(message.indexOf(': ') + 2) : message);

/** A read that got no answer. A read changes nothing. */
export const UNREACHABLE_MESSAGE =
  'We could not connect to Event Runner. Check your internet connection, then try again in a minute.';

/** The server refused and gave no reason. */
export const REFUSED_MESSAGE =
  'This did not finish, and nothing changed. Try again in a minute. If it fails again, press Report a problem.';

/** No answer we can read, and no idea whether anything changed. */
export const UNKNOWN_MESSAGE =
  'This did not finish. Try again in a minute. If it fails again, press Report a problem.';

export const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Sign in again.';
export const NO_ACCESS_MESSAGE = 'You do not have access to make this change. Ask an event admin for access.';
const DEMO_MESSAGE = 'This demo cannot send emails or save changes. Open an editable event to continue.';
const PREVIEW_STALE_MESSAGE = 'The message or recipients changed. Preview the email again before sending.';
const PUBLISH_RUNNING_MESSAGE = 'This publish is already running. Check Recent publishes to see when it finishes.';

// Server text with these words is a diagnostic, not a reason an organizer
// can act on: the fix is ours.
const SYSTEM_TERMS = /firebase|firestore|(?:cmsSchedule|cmsOrganizations|session_materials|speaker_logistics)\/|\b(?:schemaVersion|permission-denied|failed-precondition)\b/i;

// Firestore SDK codes that are a refusal: the write was not stored.
const FIRESTORE_REFUSALS = new Set([
  'permission-denied', 'invalid-argument', 'failed-precondition', 'not-found',
  'already-exists', 'resource-exhausted', 'aborted', 'out-of-range', 'unauthenticated',
]);

const reportedTexts = new Set();

/** For tests: forget which system errors this session already reported. */
export function resetUserMessageReportsForTest() {
  reportedTexts.clear();
}

function errorCode(error) {
  return typeof error?.code === 'string' ? error.code.replace(/^firestore\//, '') : '';
}

/** True when the server answered and said no, so nothing was stored. */
function isRefusal(error) {
  // Only a 4xx answer says the server refused before changing anything; a 5xx
  // can come after a write, so it never claims that nothing changed.
  if (typeof error?.status === 'number') return error.status >= 400 && error.status < 500 && !isUnconfirmedError(error);
  return FIRESTORE_REFUSALS.has(errorCode(error));
}

/**
 * Report a system error once per distinct text per session. A text is held
 * while its report is in flight or delivered, and released if it was not
 * delivered, so a later occurrence reports again.
 */
function reportSystemError(text, code) {
  if (!isClientErrorReportingEnabled() || reportedTexts.has(text)) return;
  const queued = queueClientError({
    message: 'An admin action failed with a system error.',
    url: globalThis.location?.pathname ?? null,
    context: { source: 'planner-system-error', code: code || null, detail: text.slice(0, 300) },
  });
  if (!queued) return;
  reportedTexts.add(text);
  void queued.then((delivered) => { if (!delivered) reportedTexts.delete(text); });
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The organizer's words for an error, and whether the fix is ours (show a
 * Report a problem button).
 *
 * @param {unknown} error an AdminApiError, a Firestore error, any Error, or a message string
 * @param {{ action?: string, what?: string, fallback?: string, serverText?: boolean }} [options]
 *   action: past participle of the attempt ("saved", "sent", "deleted").
 *   what: what was attempted ("the session"). Without both, the words are generic.
 *   fallback: the screen's own sentence for a refusal with no usable reason.
 *   serverText: false hides the server's own message (content and email screens).
 * @returns {{ message: string, report: boolean }}
 */
export function describeError(error, { action, what, fallback, serverText = true } = {}) {
  const err = typeof error === 'string' ? { message: error } : (error ?? {});
  const text = typeof err.message === 'string' ? err.message.trim() : '';
  const code = errorCode(err);
  const named = Boolean(action && what);

  if (!serverText && /historical demo/i.test(text)) return { message: DEMO_MESSAGE, report: false };
  // Firestore SDK codes overlap the servers' own codes (`internal`, `unknown`);
  // an HTTP answer has a status, so only an error without one is read as the SDK's.
  const sdkUnconfirmed = typeof err.status !== 'number' && isUnconfirmedFirestoreError(err);
  if (isUnconfirmedError(err) || sdkUnconfirmed) {
    if (named) {
      return {
        message: `We did not hear back, so we could not tell if ${what} was ${action}. ${CHECK_IN_NEW_TAB}`,
        report: false,
      };
    }
    // A module's own unconfirmed sentence names what to check; keep it.
    return { message: serverText && isUnconfirmedError(err) && text ? text : UNCONFIRMED_MESSAGE, report: false };
  }
  // The email screens hide server text, so their stale-preview refusal is named here;
  // other screens keep the server's own sentence (an import says what to preview again).
  if (code === 'preview-stale' || (!serverText && /changed after the preview/i.test(text))) {
    return { message: PREVIEW_STALE_MESSAGE, report: false };
  }
  // Says what is on the site already, so every screen shows it as written.
  if (code === 'already-posted' && text) return { message: text, report: false };
  if (code === 'request-id-in-use') return { message: PUBLISH_RUNNING_MESSAGE, report: false };

  if (serverText && text) {
    if (SYSTEM_TERMS.test(text)) {
      const lead = isRefusal(err) ? 'This did not finish, and nothing changed.' : 'This did not finish.';
      // The report goes out quietly; the words do not claim it arrived.
      reportSystemError(text, code);
      return { message: `${lead} Press Report a problem so that we can fix it.`, report: true };
    }
    // The server's own validation or refusal text, unchanged.
    return { message: text, report: text === REFUSED_MESSAGE || text === UNKNOWN_MESSAGE };
  }

  if (err.status === 401 || code === 'unauthenticated') return { message: SESSION_EXPIRED_MESSAGE, report: false };
  if (err.status === 403 || code === 'permission-denied' || code === 'forbidden') return { message: NO_ACCESS_MESSAGE, report: false };
  if (fallback) return { message: fallback, report: false };
  if (code === 'unreachable') return { message: UNREACHABLE_MESSAGE, report: false };
  if (isRefusal(err)) {
    return {
      message: named ? `${capitalize(what)} was not ${action}. Try again in a minute.` : REFUSED_MESSAGE,
      report: !named,
    };
  }
  if (named) {
    return {
      message: `We could not tell if ${what} was ${action}. ${CHECK_IN_NEW_TAB}`,
      report: false,
    };
  }
  return { message: UNKNOWN_MESSAGE, report: true };
}

/** {@link describeError}'s words only. */
export function userMessage(error, options) {
  return describeError(error, options).message;
}

/**
 * Why the server refused a publish, or null when it gave no reason a person
 * can act on. A 400 answer comes before anything is published.
 */
export function publishRefusal(error) {
  if (error?.status !== 400 || error.code !== 'bad-request') return null;
  const reasons = error.fieldErrors?.map(reasonOf).join('; ') || error.message;
  const { message, report } = describeError({ status: error.status, code: error.code, message: reasons });
  return report ? null : `Not published yet. ${capitalize(message)}${/[.!?]$/.test(message) ? '' : '.'}`;
}

// A save that already ran, its answer lost (#1790): the form stays.
export const ALREADY_SAVED_MESSAGE = 'This was already saved. Reload to see the latest version before publishing.';

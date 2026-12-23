// The outcome of a write to an authenticated endpoint (#1525).
//
// A write has three outcomes, not two:
//   confirmed    the server answered 2xx: the change is stored.
//   refused      the server answered and said why it did not store it.
//   unconfirmed  no answer came back, or the answer does not say: the
//                connection dropped after the request left, a gateway timed
//                out, or the handler failed in its catch-all (core/errors.cjs
//                `internal`) after a commit may have landed.
// An unconfirmed write may be stored and even public. A form re-reads the
// stored state where it can and reports what it finds; where it cannot, it
// says the change could not be confirmed and how to check, never that it
// was not saved.
//
// A 5xx with its own error code (for example `delivery-unknown`, or a
// part-way publish with a queueId) is the server's own account of what
// happened, so it is a refusal whose message is kept intact.

import { IDEMPOTENCY_HEADER, newKey, runIntent } from 'shared/requestIntent';
import { reloadPage } from '@/lib/pageReload.js';
import { withTimeLimit } from '@/lib/timeLimit.js';

export const CONFIRMED = 'confirmed';
export const REFUSED = 'refused';
export const UNCONFIRMED = 'unconfirmed';

/** The heading for an unconfirmed change. */
export const UNCONFIRMED_TITLE = 'This could not be confirmed';

/**
 * The generic sentence for an unconfirmed change that cannot be re-read. It
 * sends the reader to a new tab: reloading this one would throw away the
 * edits still on screen. A new tab that cannot reach the server shows cached
 * data, so CHECK_IN_NEW_TAB, which every unconfirmed message ends with, also
 * says how to tell (lib/serverReads.js, #1821).
 */
/** What a page says once its reads lose the server (lib/serverReads.js). */
export const NOT_FROM_SERVER =
  'This page lost its connection to the server. What you see may be out of date, so do not use it to check a change.';

export const CHECK_IN_NEW_TAB =
  'Open this page in a new tab to check before you try again. If a page says it lost its connection to the server, wait for that notice to clear.';

export const UNCONFIRMED_MESSAGE = `We did not hear back, so this may or may not have gone through. ${CHECK_IN_NEW_TAB}`;

/**
 * Classify an HTTP answer.
 *
 * @param {number} status
 * @param {any} body the parsed JSON body, or null when it was not JSON
 * @returns {'confirmed'|'refused'|'unconfirmed'}
 */
export function responseOutcome(status, body) {
  if (status >= 200 && status < 300) return CONFIRMED;
  if (status === 408) return UNCONFIRMED;
  if (status >= 500) {
    const code = body?.error?.code;
    if (typeof code !== 'string' || code === '' || code === 'internal') return UNCONFIRMED;
  }
  return REFUSED;
}

// A write whose result this page cannot confirm; the caller's lost-answer
// recovery (#1525) reads it back.
const lostAnswer = (answer) => ({ outcome: UNCONFIRMED, status: answer.status, body: null });

/**
 * POST a JSON body with a Bearer token and classify the answer. Never throws
 * for a network failure: a request that left and got no answer is
 * `unconfirmed`.
 *
 * A write carries one idempotency key per intent (shared/requestIntent) and
 * is retried with that key while no answer arrives or the server reports
 * the first try still running. A repeat of a try that already ran is told so
 * (the server keeps no answers, #1790). `alreadyDone` picks what happens
 * then: `reload` (the default) reloads the page to show the result;
 * `resend` sends once more with a new key, for an endpoint that answers a
 * repeat with its first success; `report` returns the already-done answer
 * so the caller reads the result back and goes on; `unconfirmed` answers as
 * a lost answer, for a caller whose own recovery (#1525) reads it back and
 * keeps the rest of its form. `idempotent: false` is
 * for a call that only reads.
 *
 * @param {string} url
 * @param {{ token: string, body?: object, fetchImpl?: typeof fetch,
 *           headers?: Record<string, string>, signal?: AbortSignal,
 *           idempotent?: boolean, alreadyDone?: 'reload'|'resend'|'report'|'unconfirmed',
 *           intent?: object }} options `intent`
 *           passes delays or sleep to runIntent
 * @returns {Promise<{ outcome: 'confirmed'|'refused'|'unconfirmed',
 *   status: number, body: any }>} status is 0 when no answer came back
 */
export async function postAuthed(url, { token, body, fetchImpl, headers = {}, signal, idempotent = true, alreadyDone = 'reload', intent = {} } = {}) {
  const send = (extra) => postOnce(url, { token, body, fetchImpl, headers: { ...headers, ...extra }, signal });
  if (!idempotent) return send({});
  const recover = {
    resend: () => send({ [IDEMPOTENCY_HEADER]: newKey() }),
    report: (answer) => answer,
    unconfirmed: lostAnswer,
  }[alreadyDone];
  return runIntent({
    onAlreadyDone: reloadPage,
    unconfirmed: lostAnswer,
    recover,
    scope: token ?? '',
    ...intent,
    url,
    body,
    signal,
    attempt: async (key) => {
      const answer = await send({ [IDEMPOTENCY_HEADER]: key });
      // Retry only when no answer arrived. A coded failure (`internal`
      // included) is the server's answer, and it released the key, so a
      // retry would run the action again.
      const noAnswer = answer.outcome === UNCONFIRMED && (answer.status === 0 || answer.status === 408 || answer.body === null);
      // request-in-progress and already-done are handled by runIntent.
      return { result: answer, retry: noAnswer, code: answer.body?.error?.code };
    },
  });
}

async function postOnce(url, { token, body, fetchImpl, headers, signal }) {
  const send = fetchImpl ?? fetch;
  let response;
  try {
    response = await send(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: JSON.stringify(body ?? {}),
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { outcome: UNCONFIRMED, status: 0, body: null };
  }
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    // The time limit can end the reading of a body whose status already came.
    if (signal?.aborted) return { outcome: UNCONFIRMED, status: 0, body: null };
    parsed = null;
  }
  // A Response always has a status; `ok` covers a minimal stand-in.
  const status = typeof response.status === 'number' ? response.status : (response.ok ? 200 : 0);
  return { outcome: responseOutcome(status, parsed), status, body: parsed };
}

// Firestore client SDK codes that leave a write's commit state unknown. A
// refusal (permission-denied, invalid-argument, failed-precondition,
// aborted contention) is a confirmed answer.
const UNKNOWN_COMMIT_CODES = new Set(['unavailable', 'deadline-exceeded', 'unknown', 'internal', 'cancelled']);

/**
 * True when a Firestore SDK write rejected without saying whether it was
 * stored.
 *
 * @param {unknown} error
 */
export function isUnconfirmedFirestoreError(error) {
  const code = typeof error?.code === 'string' ? error.code.replace(/^firestore\//, '') : '';
  return UNKNOWN_COMMIT_CODES.has(code);
}

/**
 * True for an error that reports an unconfirmed write: `unconfirmed` from a
 * helper on this module, or `network` from a module that has not moved to
 * it (no answer came back).
 *
 * @param {unknown} error
 */
export function isUnconfirmedError(error) {
  return error?.code === UNCONFIRMED || error?.code === 'network';
}

// [English, Spanish]
const NO_CONNECTION = [
  'You have no connection, so nothing was sent. Try again when the signal is back.',
  'No tienes conexión, así que no se envió nada. Inténtalo de nuevo cuando vuelva la señal.',
];

/**
 * The words for a write that never left this device, or null. Firebase's own
 * code is the same case: the sign-in token was too old to use, and no signal
 * brought a new one.
 *
 * @param {unknown} error
 * @returns {[string, string]|null} [English, Spanish]
 */
export function noConnection(error) {
  return error?.code === 'offline' || error?.code === 'auth/network-request-failed' ? NO_CONNECTION : null;
}

/**
 * {@link postAuthed} for a module with its own error class: returns the
 * confirmed answer's body, or throws `toError({ code, status, message })`.
 * An unconfirmed write throws code `unconfirmed` with `unconfirmed` as its
 * message; a refusal keeps the server's code and message, or `refusal`
 * when the answer carries none. A person at an event waits for this answer
 * on a phone, so with no connection it says so at once (`offline`), and with
 * no answer it ends after the time limit, its retries included.
 *
 * @param {string} url
 * @param {{ token: string|null, body?: object, fetchImpl?: typeof fetch,
 *           headers?: Record<string, string>,
 *           toError: (fields: { code: string, status: number, message: string, error: object }) => Error,
 *           refusal: string, unconfirmed?: string,
 *           alreadyDone?: 'reload'|'resend'|'report'|'unconfirmed' }} options
 * @returns {Promise<any>}
 */
export async function postAuthedOrThrow(url, { token, body, fetchImpl, headers, toError, refusal, unconfirmed = UNCONFIRMED_MESSAGE, alreadyDone, intent }) {
  if (globalThis.navigator?.onLine === false) throw toError({ code: 'offline', status: 0, message: NO_CONNECTION[0], error: {} });
  const { outcome, status, body: answer } = await withTimeLimit((signal) => postAuthed(url, { token, body, fetchImpl, headers, signal, alreadyDone, intent }));
  if (outcome === CONFIRMED) return answer;
  if (outcome === UNCONFIRMED) throw toError({ code: UNCONFIRMED, status, message: unconfirmed, error: {} });
  const error = answer?.error ?? {};
  throw toError({
    code: typeof error.code === 'string' ? error.code : 'unknown',
    status,
    message: typeof error.message === 'string' && error.message ? error.message : refusal,
    error,
  });
}

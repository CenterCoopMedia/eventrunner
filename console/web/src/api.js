// The console's only server door: one POST per action to /api/<name>,
// with the signed-in user's ID token. console/firebase.json rewrites each
// path to the function of the same name. VITE_CONSOLE_API_BASE points a
// local dev server at the functions emulator instead.
import { CONSOLE_READ_ACTIONS, IDEMPOTENCY_HEADER, runIntent } from 'shared/requestIntent';
import { auth } from './firebase.js';
import { reloadPage } from './pageReload.js';

const BASE = (import.meta.env.VITE_CONSOLE_API_BASE || '').replace(/\/+$/, '');

// Only known reads may time out: a write can still commit after the browser
// stops waiting. Unknown actions stay untimed until their contract is known.
const READ_ACTIONS = CONSOLE_READ_ACTIONS;
// The one read for a visitor with no Console sign-in (pages/SiteConnectReturn.jsx).
// It never uses a session that is there: one that expired must not stop the visitor.
const PUBLIC_READ = 'siteStripeReturn';
const READ_TIMEOUT_MS = 30000;

export class ApiError extends Error {
  /** `fields` maps a field path to a message, for a form; {} when there are none. */
  constructor(status, code, message, fields = {}, field = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
    // The input a refusal is about, when the server names one.
    this.field = field;
  }
}

/**
 * @param {string} name the function name, for example 'getTeam'
 * @param {object} body
 * @param {{ keepalive?: boolean, freshToken?: boolean, alreadyDone?: 'reload'|'report' }} [options]
 *   `alreadyDone: 'report'` throws ApiError code `already-done` for a write
 *   that already ran with its answer lost, rather than reloading the page
 * @returns {Promise<object>} the response body
 * @throws {ApiError} with a message that is safe to show
 */
export async function callApi(name, body = {}, { keepalive = false, freshToken = false, alreadyDone } = {}) {
  const user = name === PUBLIC_READ ? null : auth.currentUser;
  if (!user && name !== PUBLIC_READ) throw new ApiError(401, 'unauthorized', 'Sign in to continue.');
  if (!READ_ACTIONS.has(name) && name !== PUBLIC_READ) return postWrite(user, name, body, keepalive, alreadyDone);

  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new ApiError(0, 'timeout', 'We could not finish loading. Try again.');
      reject(error);
      controller.abort(error);
    }, READ_TIMEOUT_MS);
  });
  try {
    // The deadline also settles when token lookup or body reading ignores
    // cancellation. A late token must not start an abandoned request.
    return await Promise.race([postApi(user, name, body, keepalive, controller.signal, freshToken), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// A write carries one key per intent and is retried with it while no answer
// arrives. The server keeps no answers: a repeat of a try that already ran
// is told so, and the page reloads to show the result (#1790,
// shared/requestIntent and shared/idempotency).
async function postWrite(user, name, body, keepalive, alreadyDone) {
  const outcome = await runIntent({
    url: `/api/${name}`,
    body,
    scope: user?.uid ?? '',
    onAlreadyDone: reloadPage,
    // A write this page cannot confirm is reported as an answer that did not
    // arrive, which every caller already treats as possibly saved.
    unconfirmed: () => ({ error: Object.assign(new ApiError(0, 'network', 'We could not confirm the change was saved. Reload the page to check.'), { noAnswer: true }) }),
    ...(alreadyDone === 'report' ? { recover: (result) => result } : {}),
    attempt: async (key) => {
      try {
        return { result: { ok: await postApi(user, name, body, keepalive, undefined, false, key) }, retry: false };
      } catch (error) {
        // Retry only when no answer arrived: no response, or a gateway
        // status with no JSON body. request-in-progress and already-done
        // are handled by runIntent.
        const lost = error instanceof ApiError && (error.code === 'network' || error.noAnswer === true);
        return { result: { error }, retry: lost, code: error.code };
      }
    },
  });
  if (outcome.error) throw outcome.error;
  return outcome.ok;
}

async function postApi(user, name, body, keepalive, signal, freshToken, key) {
  let token;
  try {
    token = freshToken ? await user.getIdToken(true) : await user?.getIdToken();
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error?.code === 'auth/network-request-failed') {
      throw new ApiError(0, 'network', 'We could not reach the server. Check your connection and try again.');
    }
    throw new ApiError(401, 'unauthorized', 'We could not confirm your sign-in. Sign out, then sign in again.');
  }
  if (signal?.aborted) throw signal.reason;
  const serialized = JSON.stringify(body);
  // Fetch keepalive has a shared 64 KiB body budget. The lifecycle handler
  // has already kept the answer; large answers use the ordinary save too.
  const canKeepAlive = keepalive && new TextEncoder().encode(serialized).byteLength <= 64 * 1024;
  let response;
  try {
    response = await fetch(`${BASE}/api/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(key ? { [IDEMPOTENCY_HEADER]: key } : {}) },
      body: serialized,
      ...(canKeepAlive ? { keepalive: true } : {}),
      ...(signal ? { signal } : {}),
    });
  } catch {
    if (signal?.aborted) throw signal.reason;
    throw new ApiError(0, 'network', 'We could not reach the server. Check your connection and try again.');
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    if (signal?.aborted) throw signal.reason;
    payload = null;
  }
  if (signal?.aborted) throw signal.reason;
  if (!response.ok) {
    const error = payload?.error;
    const code = error?.code || 'internal';
    // ConsoleError messages are safe to show at any status.
    const message = code !== 'internal' && typeof error?.message === 'string' && error.message.trim()
      ? error.message : 'We could not complete this action. Try again.';
    const failure = new ApiError(
      response.status,
      code,
      message,
      error?.fields && typeof error.fields === 'object' ? error.fields : {},
      typeof error?.field === 'string' ? error.field : null,
    );
    // A gateway answer with no body is not the server's: the write may
    // still have run, so its key is kept for a retry.
    if (payload === null && (response.status === 408 || response.status >= 500)) failure.noAnswer = true;
    throw failure;
  }
  return payload;
}

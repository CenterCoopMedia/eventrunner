// Public feedback submission (issue #28) — the
// browser side of submitFeedback. Unauthenticated by design (spec: any
// visitor can report a bug or leave feedback), so this never throws: a
// network failure or a non-2xx response comes back as `{ ok: false, error }`
// for the modal to show inline, the same fail-soft contract as
// lib/errorReporting.js's reportClientError.
import { resolveFunctionsOrigin } from './errorReporting.js';
import { IS_DEMO } from './demoMode.js';
import { DEPLOYMENT_ENV } from './deploymentEnv.js';
import { appCheckHeaders } from './firebaseLoader.js';

/** Bound the entire request, including reading the response body. */
export const FEEDBACK_REQUEST_TIMEOUT_MS = 20_000;

const UNCONFIRMED_RECEIPT =
  'We could not confirm your feedback was received. Check your connection and try again. Your message is still here.';

/**
 * @param {{ message: string, email?: string, category?: string,
 *           honeypot: string, startedAt: number, submissionKey: string }} payload
 *   `submissionKey` is a per-form-session id the caller generates once and
 *   resends unchanged on a retry (FeedbackModal.jsx) — the server uses it as
 *   the feedback doc id, so a retry after a dropped response is idempotent
 *   instead of creating a duplicate row and a duplicate confirmation email.
 * @param {{ env?: object, fetchImpl?: typeof fetch, signal?: AbortSignal }} [deps]
 * @returns {Promise<{ ok: true, id?: string } | { ok: false, error: string, code?: string }>}
 */
export function submitFeedback(payload, deps = {}) {
  return postPublicForm('submitFeedback', payload, {
    demo: 'Feedback is disabled in this read-only demo.',
    noFetch: 'This browser cannot send feedback right now.',
    noOrigin: 'Feedback could not be sent. Try again later.',
    unconfirmed: UNCONFIRMED_RECEIPT,
  }, deps);
}

/**
 * POST one public form to a functions endpoint. Never throws: a network
 * failure or a non-2xx answer comes back as `{ ok: false, error, code? }`,
 * where `code` is the server's error code when it sent one. `attest` adds the
 * App Check header, for an endpoint that asks for it.
 *
 * @param {string} endpoint the function name, e.g. 'submitFeedback'
 * @param {object} payload
 * @param {{ demo: string, noFetch: string, noOrigin: string, unconfirmed: string }} messages
 * @param {{ env?: object, fetchImpl?: typeof fetch, signal?: AbortSignal, attest?: boolean }} [deps]
 */
export async function postPublicForm(endpoint, payload, messages, deps = {}) {
  const {
    env = DEPLOYMENT_ENV,
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    signal,
    attest = false,
  } = deps;
  // Static demo build (lib/demoMode.js): public forms are unauthenticated by
  // design, so nothing else gates this. Compile-time `false` in a normal
  // client build.
  if (IS_DEMO) return { ok: false, error: messages.demo };
  if (!fetchImpl) return { ok: false, error: messages.noFetch };
  const origin = resolveFunctionsOrigin(env, endpoint);
  if (!origin) return { ok: false, error: messages.noOrigin };

  const unconfirmed = { ok: false, error: messages.unconfirmed };
  if (signal?.aborted) return unconfirmed;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timeout;
  let stop;
  const deadline = new Promise((resolve) => {
    stop = () => {
      // Resolve independently of abort: a transport or response reader may
      // ignore AbortSignal. A late result cannot replace this settled one.
      resolve(unconfirmed);
      controller?.abort();
    };
    timeout = setTimeout(stop, FEEDBACK_REQUEST_TIMEOUT_MS);
  });
  signal?.addEventListener('abort', stop, { once: true });

  async function request() {
    try {
      const response = await fetchImpl(`${origin}/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(attest ? await appCheckHeaders() : {}) },
        body: JSON.stringify(payload),
        ...(controller || signal ? { signal: controller?.signal ?? signal } : {}),
      });
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (!response.ok) {
        const message = typeof body?.error?.message === 'string' ? body.error.message : null;
        const code = typeof body?.error?.code === 'string' ? { code: body.error.code } : {};
        return { ok: false, error: message || messages.unconfirmed, ...code };
      }
      return {
        ok: true,
        id: typeof body?.id === 'string' ? body.id : undefined,
        ...(typeof body?.emailed === 'boolean' ? { emailed: body.emailed } : {}),
      };
    } catch {
      // A lost response does not tell us whether the server committed the
      // submission. The form keeps the draft and its idempotency key.
      return unconfirmed;
    }
  }

  try {
    return await Promise.race([request(), deadline]);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', stop);
  }
}

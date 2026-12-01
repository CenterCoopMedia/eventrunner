// The attendee's custom badge report call (ADR 0011 section 6; server:
// functions/src/admin/customBadgeReports.cjs). AttendeeProfile loads this
// module only when someone sends a report.
//
// The body is the attendee's uid and the badge text, nothing else. The
// server answers 202 { reported: true } for every accepted report,
// including a repeat, so a retry after a dropped response is safe. This
// module retries a network failure or a server error a bounded number of
// times with the same body, never a refusal (4xx). It never throws.
import { functionsOrigin } from './firebaseSettings.js';
import { IS_DEMO } from './demoMode.js';

/** Waits before the second and third attempts. */
export const RETRY_DELAYS_MS = Object.freeze([600, 1800]);

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * @param {{ user: { getIdToken: () => Promise<string> }|null, uid: string, badge: string,
 *           fetchImpl?: typeof fetch, delays?: readonly number[], sleep?: (ms: number) => Promise<void> }} args
 * @returns {Promise<{ ok: true } | { ok: false, error: string }>}
 */
export async function reportCustomBadge({
  user, uid, badge, fetchImpl, delays = RETRY_DELAYS_MS, sleep = wait,
}) {
  if (IS_DEMO) return { ok: false, error: 'Reports are off in this read-only demo.' };
  if (!user || typeof user.getIdToken !== 'function') {
    return { ok: false, error: 'Sign in to report a badge.' };
  }
  const send = fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  if (!send) return { ok: false, error: 'Reports are not available right now. Try again later.' };
  const body = JSON.stringify({ uid, badge });
  let lastError = 'The report could not be sent. Try again.';
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    if (attempt > 0) await sleep(delays[attempt - 1]);
    let token;
    try {
      token = await user.getIdToken();
    } catch {
      return { ok: false, error: 'Your session has expired. Sign in again.' };
    }
    let response;
    try {
      response = await send(`${functionsOrigin()}/reportCustomBadge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
      });
    } catch {
      lastError = 'We could not reach the server. Check your connection and try again.';
      continue;
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (response.ok && payload?.reported === true) return { ok: true };
    const message = typeof payload?.error?.message === 'string' && payload.error.message
      ? payload.error.message
      : 'The report could not be sent. Try again.';
    if (response.status < 500) return { ok: false, error: message };
    lastError = message;
  }
  return { ok: false, error: lastError };
}

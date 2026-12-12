// Admin HTTP client — the one seam between the admin UI and the deployed
// onRequest endpoints (functions/src/cms/*, functions/src/admin/config.cjs).
//
// Every admin endpoint is `POST <functionsOrigin>/<name>` with an
// `Authorization: Bearer <Firebase ID token>` header; the server's
// requireAdmin (core/auth.cjs) is the enforcement boundary — the client-side
// gate (AdminGate in AdminApp.jsx) is convenience only.
//
// Failures normalize to AdminApiError carrying the server's `error.message`
// verbatim. `fieldErrors` splits that message into the per-field segments the
// server joined with '; ': each keeps its field key in `field`, so a form can
// mark the input, and its readable sentence, without the key, in `message`.
// Screens show the segments, never the raw `field: reason` text.
//
// A request that got no answer, or an answer that does not say whether the
// change was stored, throws AdminApiError('unconfirmed') with a sentence
// that says so (lib/authedWrite.js, #1525). Forms never call it "not saved".
import { isSiteReadCall } from 'shared/siteReadCalls';
import { noteAdminWrite } from './adminWriteClock.js';
import { useCallback, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext.jsx';
import { functionsOrigin } from '../lib/firebaseSettings.js';
import { CONFIRMED, UNCONFIRMED, UNCONFIRMED_MESSAGE, postAuthed } from '../lib/authedWrite.js';
import { ALREADY_SAVED_MESSAGE, REFUSED_MESSAGE, UNREACHABLE_MESSAGE } from './userMessage.js';

/** Leading context the server prepends before the joined field errors. */
const MESSAGE_PREFIX_RE = /^[^:]*Invalid [a-z]+:\s*/i;
const FIELD_SEGMENT_RE = /^([A-Za-z0-9_$[\].]+):\s*(.+)$/;

export class AdminApiError extends Error {
  constructor({ code, message, status, queueId = null, usage = null, conflict = null }) {
    super(message);
    this.name = 'AdminApiError';
    this.code = code;
    this.status = status;
    // cmsPublish reports a part-way failure as an error body PLUS a
    // top-level queueId, and resuming with { queueId } is what makes the
    // re-run skip the chunks that already committed (functions/src/cms/
    // publish.cjs). Dropping it here would turn every retry into a fresh
    // publish that re-publishes committed docs and double-bumps revisions,
    // so it is carried on the error rather than normalized away.
    this.queueId = queueId;
    // mediaDelete refuses an in-use asset with 409 plus the list of
    // documents that reference it (functions/src/media/upload.cjs). The
    // list IS the warning the delete flow exists to show, so it rides on
    // the error rather than being normalized away — same reasoning as
    // queueId above.
    this.usage = usage;
    // A 409 edit-conflict names the fields another editor changed and the
    // last save of the record (functions/src/core/confirmation.cjs).
    this.conflict = conflict;
    this.fieldErrors = fieldErrorsOf(message);
  }
}

/**
 * A readable name for a server field key: its last part, in words.
 * `registration.externalUrl` -> "External url", `milestones[0].date` -> "Date".
 *
 * @param {string} key
 */
export function fieldLabel(key) {
  const last = String(key).split('.').pop().replace(/\[\d+\]/g, '');
  const words = last.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_$]/g, ' ').trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'This field';
}

/**
 * Split a server validation message into `{ field, message }` segments.
 * Segments that do not start with `field:` are returned with field null, so
 * nothing is ever silently dropped.
 *
 * @param {string} message
 * @returns {Array<{ field: string|null, message: string }>}
 */
export function fieldErrorsOf(message) {
  if (typeof message !== 'string' || message.length === 0) return [];
  return message
    .replace(MESSAGE_PREFIX_RE, '')
    .split('; ')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => {
      const match = segment.match(FIELD_SEGMENT_RE);
      // The field key stays in `field` for the form; people read only the
      // sentence, so the key leaves the message.
      return match
        ? { field: match[1], message: `${fieldLabel(match[1])}: ${match[2]}` }
        : { field: null, message: segment };
    });
}

// Calls that only read (shared/siteReadCalls isSiteReadCall). Their lost
// answer is a load failure, not an unconfirmed change (#1525), and they carry
// no idempotency key.
const isReadCall = isSiteReadCall;

/**
 * POST one admin endpoint with the caller's ID token.
 *
 * @param {string} name Deployed function name, e.g. 'cmsSavePage'.
 * @param {object} body JSON body.
 * @param {() => Promise<string>} getIdToken
 * @param {{ alreadyDone?: 'reload'|'resend'|'report'|'unconfirmed' }} [options] what a
 *   repeat of a write that already ran does (lib/authedWrite postAuthed);
 *   with `report` it throws code `already-done`
 * @returns {Promise<object>} the parsed JSON response
 */
export async function callAdminEndpoint(name, body, getIdToken, { alreadyDone } = {}) {
  let token;
  try {
    token = await getIdToken();
  } catch {
    throw new AdminApiError({
      code: 'unauthenticated',
      status: 401,
      message: 'Your session has expired. Sign in again.',
    });
  }

  const { outcome, status, body: payload } = await postAuthed(`${functionsOrigin()}/${name}`, {
    token,
    body,
    idempotent: !isReadCall(name, body),
    alreadyDone,
  });
  if (outcome === UNCONFIRMED && status === 0 && isReadCall(name, body)) {
    // A read changes nothing, so a lost answer is only a load failure.
    throw new AdminApiError({ code: 'unreachable', status, message: UNREACHABLE_MESSAGE });
  }
  if (outcome === UNCONFIRMED && !isReadCall(name, body)) {
    // No answer, or an answer that does not say (#1525): the change may be
    // stored, so it is never reported as not saved.
    throw new AdminApiError({
      code: 'unconfirmed',
      status,
      message: UNCONFIRMED_MESSAGE,
      queueId: typeof payload?.queueId === 'string' ? payload.queueId : null,
    });
  }
  if (outcome !== CONFIRMED) {
    const error = payload?.error ?? {};
    throw new AdminApiError({
      code: typeof error.code === 'string' ? error.code : 'unknown',
      status,
      // A save that already ran had its answer lost; the form stays, and
      // the editor never adopts a revision it did not get (#1790).
      message: error.code === 'already-done'
        ? ALREADY_SAVED_MESSAGE
        : typeof error.message === 'string' && error.message
          ? error.message
          : REFUSED_MESSAGE,
      queueId: typeof payload?.queueId === 'string' ? payload.queueId : null,
      usage: Array.isArray(payload?.usage) ? payload.usage : null,
      conflict: error.code === 'edit-conflict' ? conflictOf(error) : null,
    });
  }
  // A confirmed write: every list now waits for a server read after it.
  if (!isReadCall(name, body)) noteAdminWrite();
  return payload ?? {};
}

function conflictOf(error) {
  return {
    fields: Array.isArray(error.fields) ? error.fields.filter((field) => typeof field === 'string') : [],
    updatedBy: typeof error.updatedBy === 'string' ? error.updatedBy : null,
    updatedAt: typeof error.updatedAt === 'string' ? error.updatedAt : null,
    ...(error.deleted === true ? { deleted: true } : {}),
  };
}

/**
 * Ask each named endpoint to start now (core/onRequest.cjs warm-up). Every
 * endpoint is its own service and an idle one stops, so the first write to
 * one waited about 3 s for a cold start (#1749). A beacon carries no token
 * and no data, needs no preflight, and its answer is not read.
 *
 * @param {string[]} names deployed function names
 */
export function warmAdminEndpoints(names, sendBeacon = globalThis.navigator?.sendBeacon?.bind(globalThis.navigator)) {
  if (typeof sendBeacon !== 'function') return;
  for (const name of names) {
    try {
      sendBeacon(`${functionsOrigin()}/${name}?warmup=1`);
    } catch {
      // A warm-up that cannot be sent leaves only the cold start.
    }
  }
}

/**
 * `call(name, body)` bound to the signed-in user's ID token. Throws
 * AdminApiError('unauthenticated') when there is no user rather than
 * fetching without credentials.
 *
 * `warm` names the writes this screen can make; they are warmed when it
 * opens, so the first save or delete does not wait for a cold start.
 *
 * @param {{ warm?: string[] }} [options]
 */
export function useAdminApi({ warm = [] } = {}) {
  const { user } = useAuth();
  const warmKey = warm.join(' ');
  useEffect(() => {
    if (warmKey) warmAdminEndpoints(warmKey.split(' '));
  }, [warmKey]);
  return useCallback(
    (name, body, { freshToken = false, alreadyDone } = {}) =>
      callAdminEndpoint(name, body, () => {
        if (!user || typeof user.getIdToken !== 'function') {
          return Promise.reject(new Error('not signed in'));
        }
        return freshToken ? user.getIdToken(true) : user.getIdToken();
      }, { alreadyDone }),
    [user],
  );
}

// Optional calendar sync. Tokens stay in memory; only the dedicated
// calendar id is saved locally, scoped to the Firebase account and project.
import { GoogleAuthProvider, linkWithPopup, reauthenticateWithPopup } from 'firebase/auth';
import { responseOutcome, UNCONFIRMED } from './authedWrite.js';
import { sessionCancelled, sessionPlainTitle } from 'shared/sessionCancelled';
import { sessionRoom } from 'shared/venue';
import { resolveSessionInstants } from './sessionTime.js';

const SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
const SESSION_PROPERTY = 'eventrunner/sessionId';
const OWNER_PROPERTY = 'eventrunner/owner';
const OWNER = 'saved-session';
const DISCOVERY = 'https://www.googleapis.com/calendar/v3';
const REVOKE = 'https://oauth2.googleapis.com/revoke';

export class CalendarScopeRefusedError extends Error {
  constructor(message = 'Calendar access was not granted.') {
    super(message);
    this.name = 'CalendarScopeRefusedError';
  }
}

// Keep only a classification and status, never provider messages, URLs,
// credentials, or raw responses. Unknown 403s do not prove missing setup.
export class CalendarAccessError extends Error {
  constructor(kind, status) {
    super(`Calendar request failed${status ? ` (${status})` : ''}.`);
    this.name = 'CalendarAccessError';
    this.kind = kind;
    this.status = status;
  }
}

function providerErrorKind(status, payload) {
  const errors = Array.isArray(payload?.error?.errors) ? payload.error.errors : [];
  const details = Array.isArray(payload?.error?.details) ? payload.error.details : [];
  const reasons = [
    ...errors.map((entry) => entry?.reason),
    ...details.filter((entry) => entry?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo')
      .map((entry) => entry.reason),
  ];
  if (status === 401) return 'expired';
  if (reasons.some((reason) => ['accessNotConfigured', 'SERVICE_DISABLED', 'API_DISABLED'].includes(reason))) return 'setup';
  if (reasons.some((reason) => ['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'].includes(reason))) return 'scope';
  return 'request';
}

export async function requestCalendarAccess(user) {
  const provider = new GoogleAuthProvider();
  provider.addScope(SCOPE);
  try {
    const linked = user.providerData?.some((entry) => entry.providerId === 'google.com');
    const result = await (linked ? reauthenticateWithPopup : linkWithPopup)(user, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) throw new CalendarScopeRefusedError();
    return credential.accessToken;
  } catch (error) {
    if (error instanceof CalendarScopeRefusedError) throw error;
    if (['auth/operation-not-allowed', 'auth/unauthorized-domain', 'auth/invalid-oauth-client-id'].includes(error.code)) {
      throw new CalendarAccessError('setup');
    }
    if (['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled',
      'auth/credential-already-in-use', 'auth/account-exists-with-different-credential'].includes(error.code)) {
      throw new CalendarScopeRefusedError();
    }
    throw new CalendarAccessError(error.code === 'auth/popup-blocked' ? 'popup' : 'request');
  }
}

function calendarStorageKey(user) {
  const googleId = user.providerData?.find((entry) => entry.providerId === 'google.com')?.uid;
  return `eventrunner.calendar:${user.auth.app.options.projectId}:${user.uid}:${googleId ?? ''}`;
}

export function readCalendarId(user) {
  try {
    return localStorage.getItem(calendarStorageKey(user));
  } catch {
    return null;
  }
}

export function saveCalendarId(user, calendarId) {
  try {
    localStorage.setItem(calendarStorageKey(user), calendarId);
  } catch {
    // Persistence is optional. The mounted sync control keeps this id in memory.
  }
}

export function clearCalendarId(user) {
  try {
    localStorage.removeItem(calendarStorageKey(user));
  } catch {
    // An unavailable store is already equivalent to having no saved id.
  }
}

async function call(doFetch, token, method, path, body, signal) {
  const write = method !== 'GET';
  signal?.throwIfAborted();
  let response;
  try {
    response = await doFetch(`${DISCOVERY}${path}`, {
      method,
      signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    if (write) throw new CalendarAccessError(UNCONFIRMED);
    throw error;
  }
  if (!response.ok) {
    if (write && responseOutcome(response.status) === UNCONFIRMED) {
      throw new CalendarAccessError(UNCONFIRMED, response.status);
    }
    let payload;
    try { payload = await response.json(); } catch { /* A non-JSON refusal is unclassified. */ }
    throw new CalendarAccessError(providerErrorKind(response.status, payload), response.status);
  }
  try {
    return response.status === 204 ? null : await response.json();
  } catch (error) {
    if (write) throw new CalendarAccessError(UNCONFIRMED, response.status);
    throw error;
  }
}

export function calendarEventBody(session, { eventConfig }) {
  const { start, end } = resolveSessionInstants(eventConfig, session);
  if (!start || !end || end <= start) return null;
  return {
    // Google hides an event whose status is cancelled, so a cancelled session
    // (#2274) keeps its event, says so in the title and leaves the time free.
    summary: sessionPlainTitle(session, { title: session.title ?? 'Untitled session' }),
    ...(sessionCancelled(session) ? { transparency: 'transparent' } : {}),
    description: session.description ?? '',
    location: sessionRoom(eventConfig, session),
    start: { dateTime: start.toISOString(), timeZone: eventConfig.timezone },
    end: { dateTime: end.toISOString(), timeZone: eventConfig.timezone },
    extendedProperties: { private: { [OWNER_PROPERTY]: OWNER, [SESSION_PROPERTY]: session.id } },
  };
}

function eventsPath(calendarId) {
  return `/calendars/${encodeURIComponent(calendarId)}/events`;
}

function listPath(path, pageToken, filtered = true) {
  const params = new URLSearchParams({ maxResults: '2500', showDeleted: 'false' });
  if (filtered) params.set('privateExtendedProperty', `${OWNER_PROPERTY}=${OWNER}`);
  if (pageToken) params.set('pageToken', pageToken);
  return `${path}?${params}`;
}

function ownedSession(item) {
  const properties = item.extendedProperties?.private;
  return properties?.[OWNER_PROPERTY] === OWNER ? properties[SESSION_PROPERTY] : null;
}

// Hex is a subset of Google's base32hex alphabet. A stable ID coordinates
// inserts across tabs without tokens, locks, or a stored event map.
async function eventId(seed) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  return `er${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Read the current remote state on every pass, including every page. An
 * earlier failed update or delete must remain eligible for the next pass.
 * Untagged events, including user additions to this calendar, are untouched.
 * A remembered calendar deleted at Google is replaced, unless `replaceMissing`
 * is false; then there is nothing to reconcile and the answer is null.
 */
export async function syncBookmarksToCalendar({
  token, sessions, eventConfig, previous = null, fetchImpl,
  onCalendarCreated = () => {}, onCalendarMissing = () => {}, replaceMissing = true, signal,
} = {}) {
  const doFetch = fetchImpl ?? fetch;
  const request = (method, path, body) => call(doFetch, token, method, path, body, signal);
  const createCalendar = async () => {
    const calendar = await request('POST', '/calendars', {
      summary: eventConfig.name ? `${eventConfig.name} — my sessions` : 'My event sessions',
    });
    if (typeof calendar?.id !== 'string' || !calendar.id) throw new CalendarAccessError(UNCONFIRMED);
    // Save before any event write: a partial failure must not create a
    // second calendar on the next attempt.
    onCalendarCreated(calendar.id);
    return calendar.id;
  };
  const listPage = (path, pageToken, filtered) => request('GET', listPath(path, pageToken, filtered));

  let calendarId = previous?.calendarId ?? null;
  const rememberedCalendarId = calendarId;
  if (!calendarId) {
    calendarId = await createCalendar();
  }
  let path = eventsPath(calendarId);
  // Old versions wrote only the session property. On the first use of a
  // remembered calendar in this page, finish that migration before using
  // the ownership filter. Never persist migration state or any event IDs.
  let migrate = Boolean(rememberedCalendarId && !previous?.ownershipMigrated);
  let listed;
  try {
    listed = await listPage(path, null, !migrate);
  } catch (error) {
    const missingRememberedCalendar = rememberedCalendarId &&
      (error.status === 404 || error.status === 410) && !signal?.aborted;
    if (!missingRememberedCalendar) throw error;
    if (!replaceMissing) return null;
    onCalendarMissing(rememberedCalendarId);
    calendarId = await createCalendar();
    path = eventsPath(calendarId);
    migrate = false;
    // This fresh calendar gets one list attempt. A second missing response
    // is an API failure, not permission to create calendars in a loop.
    listed = await listPage(path);
  }

  if (migrate) {
    const oldEvents = [];
    while (listed) {
      oldEvents.push(...(listed.items ?? []));
      listed = listed.nextPageToken ? await listPage(path, listed.nextPageToken, false) : null;
    }
    for (const item of oldEvents) {
      const properties = item.extendedProperties?.private;
      if (!properties?.[SESSION_PROPERTY] || properties[OWNER_PROPERTY] || item.status === 'cancelled') continue;
      try {
        await request('PATCH', `${path}/${encodeURIComponent(item.id)}`, {
          extendedProperties: { private: { ...properties, [OWNER_PROPERTY]: OWNER } },
        });
      } catch (error) {
        // A concurrent removal needs no migration. Any other failure stops
        // here: hiding an unmigrated event could create a replacement copy.
        if (![404, 410].includes(error.status) || signal?.aborted) throw error;
      }
    }
    listed = await listPage(path);
  }

  const known = new Map();
  while (listed) {
    for (const item of listed.items ?? []) {
      const sessionId = ownedSession(item);
      if (!sessionId || item.status === 'cancelled') continue;
      const ids = known.get(sessionId) ?? new Set();
      ids.add(item.id);
      known.set(sessionId, ids);
    }
    listed = listed.nextPageToken ? await listPage(path, listed.nextPageToken) : null;
  }

  const applied = { calendarId, ownershipMigrated: true, created: 0, updated: 0, deleted: 0, failed: 0, unconfirmed: 0 };
  const fatal = (error) => signal?.aborted || ['setup', 'scope', 'expired'].includes(error.kind);
  const recordError = (error) => {
    if (fatal(error)) throw error;
    if (error.kind === UNCONFIRMED) applied.unconfirmed += 1;
    else applied.failed += 1;
  };
  const remove = async (remoteId) => {
    try {
      await request('DELETE', `${path}/${encodeURIComponent(remoteId)}`);
      applied.deleted += 1;
    } catch (error) {
      if (fatal(error) || ![404, 410].includes(error.status)) recordError(error);
    }
  };

  const createOrRecover = async (sessionId, body) => {
    let id = await eventId(`eventrunner/session:${sessionId}`);
    for (;;) {
      signal?.throwIfAborted();
      try {
        await request('POST', path, { ...body, id });
        applied.created += 1;
        return id;
      } catch (error) {
        if (error.status !== 409) throw error;
      }
      // A conflict may be another tab's successful insert, an unrelated
      // event, or a tombstone. Only update a live event with our ownership.
      let existing;
      try {
        existing = await request('GET', `${path}/${encodeURIComponent(id)}`);
      } catch (error) {
        if (error.status !== 410) throw error;
        id = await eventId(id);
        continue;
      }
      if (existing.status === 'cancelled') {
        // Deleted IDs cannot be reused. All tabs walk the same deterministic
        // successor chain, so re-saving a removed bookmark is retry safe.
        id = await eventId(id);
        continue;
      }
      if (ownedSession(existing) !== sessionId) throw new CalendarAccessError('request', 409);
      await request('PUT', `${path}/${encodeURIComponent(id)}`, body);
      applied.updated += 1;
      return id;
    }
  };

  const wanted = new Map(sessions.map((session) => [session.id, session]));
  for (const [sessionId, remoteIds] of known) {
    if (wanted.has(sessionId)) continue;
    for (const id of remoteIds) await remove(id);
  }
  for (const [sessionId, session] of wanted) {
    const [remoteId, ...duplicates] = [...(known.get(sessionId) ?? [])].sort();
    const body = calendarEventBody(session, { eventConfig });
    if (!body) { applied.failed += 1; continue; }
    try {
      let keptId = remoteId;
      if (remoteId) {
        try {
          await request('PUT', `${path}/${encodeURIComponent(remoteId)}`, body);
          applied.updated += 1;
        } catch (error) {
          if (![404, 410].includes(error.status)) throw error;
          keptId = await createOrRecover(sessionId, body);
        }
      } else {
        keptId = await createOrRecover(sessionId, body);
      }
      for (const id of duplicates) {
        if (id !== keptId) await remove(id);
      }
    } catch (error) {
      recordError(error);
    }
  }
  return applied;
}

/**
 * How many sessions this app has in the calendar now, by its own marker. An
 * unmigrated calendar may hold events that carry only the session property.
 */
export async function countSyncedSessions({ token, previous, fetchImpl, signal }) {
  if (!previous?.calendarId) return 0;
  const found = new Set();
  let pageToken;
  do {
    let page;
    try {
      page = await call(fetchImpl ?? fetch, token, 'GET',
        listPath(eventsPath(previous.calendarId), pageToken, previous.ownershipMigrated === true), null, signal);
    } catch (error) {
      if ([404, 410].includes(error.status)) return 0; // The attendee deleted the calendar at Google.
      throw error;
    }
    for (const item of page.items ?? []) {
      const sessionId = item.extendedProperties?.private?.[SESSION_PROPERTY];
      if (sessionId && item.status !== 'cancelled') found.add(sessionId);
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return found.size;
}

/**
 * Remove every event this app wrote, then ask Google to end the grant. The
 * calendar and the attendee's own events in it stay. Resolves the number of
 * events that could not be removed. Above 0 the grant is kept, because
 * without access nobody could retry the removal.
 *
 * Google's revocation endpoint has no CORS, so the browser sends the request
 * and cannot read the answer. Revoking ends every scope this project holds,
 * the Google sign-in consent included.
 */
export async function disconnectCalendar({ token, eventConfig, previous, fetchImpl, signal }) {
  // Another open tab may add a session after a pass has listed the calendar,
  // so passes repeat until one finds nothing to remove.
  let current = previous?.calendarId ? previous : null;
  while (current) {
    const pass = await syncBookmarksToCalendar({
      token, sessions: [], eventConfig, previous: current, fetchImpl, signal, replaceMissing: false,
    });
    const left = pass ? pass.failed + pass.unconfirmed : 0;
    if (left > 0) return left;
    current = pass?.deleted > 0 ? pass : null;
  }
  signal?.throwIfAborted();
  await (fetchImpl ?? fetch)(REVOKE, {
    method: 'POST', mode: 'no-cors', signal, body: new URLSearchParams({ token }),
  });
  return 0;
}

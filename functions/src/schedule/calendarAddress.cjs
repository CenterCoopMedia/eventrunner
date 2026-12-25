'use strict';

/**
 * The private calendar address (issue #2273, ADR 0003).
 *
 *   calendarAddress  POST by a signed-in attendee: make, replace or stop the
 *                    one address of the caller's saved sessions.
 *   calendarFeed     GET at that address, by a calendar app with no sign-in.
 *
 * THE CODE IN THE ADDRESS IS THE ONLY CREDENTIAL. It is 256 random bits, it
 * names nobody, and calendar_addresses/{uid} keeps it so its owner can see
 * the address again on another device. No client can read that record
 * (firestore.rules), and no log line here may hold the code or the path.
 *
 * EVERY REQUEST READS THE RECORD, so an address that was replaced or stopped
 * ends at once. The account is read too, so lost attendee access ends it.
 * Only the program is kept in memory, for PROGRAM_TTL_MS.
 *
 * A SAVED SESSION THAT THE TICKET DOES NOT INCLUDE STAYS AND SAYS SO (#557),
 * as in the personal PDF: the person saved it, and the program is public.
 *
 * AN UNKNOWN ADDRESS GETS THE SAME 404 AS A STOPPED ONE, and a failed read
 * gets a 503. It never gets an empty calendar, because a calendar app would
 * then remove every session it holds.
 */

const { randomBytes } = require('node:crypto');
const { icsDocument, sessionIcsLines, escapeIcsText } = require('shared/ics');
const { resolveContentVariant } = require('shared/contentLanguages');
const { hasAttendeeAccess } = require('shared/registration');
const { joinEventPath } = require('shared/config/publicPath');
const { loadBootstrap, requireAttendeeAccess, resolveAdminTier, verifyAuthToken } = require('../core/auth.cjs');
const { badRequest, internal, methodNotAllowed, notFound, sendError } = require('../core/errors.cjs');
const { decideSessionGrant, readGrantContext } = require('../ticketing/resourceAccess.cjs');
const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
const { syncScheduleShare } = require('./share.cjs').internals;

const ADDRESSES = 'calendar_addresses';
const FEED_PATH = /(?:^|\/)calendar\/([A-Za-z0-9_-]{43})\.ics$/;
const ACTIONS = Object.freeze(['create', 'replace', 'stop']);

const PROGRAM_TTL_MS = 5 * 60 * 1000;
const MAX_SESSIONS = 1000;

// An app asks about once an hour. This leaves room for one person's several
// apps. The count is per server copy, so FEED_OPTIONS.maxInstances bounds
// the total, and a refused request reads nothing from the database.
const REQUEST_WINDOW_MS = 10 * 60 * 1000;
const REQUESTS_PER_WINDOW = 20;
const MAX_TRACKED_CODES = 5000;
const FEED_OPTIONS = Object.freeze({ maxInstances: 5, concurrency: 40, memory: '256MiB', timeoutSeconds: 30 });

const calendarOn = (features) =>
  features?.icsExport === true && features?.schedule === true && features?.sessionBookmarks === true;

const addressOf = (publicBase, code) => joinEventPath(publicBase, `/calendar/${code}.ics`);

/** The account the caller was admitted through is gone (deleted mid-request). */
class AccountGoneError extends Error {}

/**
 * Make, replace or stop the caller's address. Returns the address that works
 * now, or null.
 *
 * Every action names the state it wants, so a repeat or a second tab is
 * safe: `create` returns the address that exists, and `replace` changes only
 * the address the caller saw. A replace of an address that was already
 * replaced returns the current one, and one that was stopped stays stopped.
 */
async function changeCalendarAddress({ db, uid, action, replaces, publicBase, requireAccount, now, newCode }) {
  const ref = db.collection(ADDRESSES).doc(uid);
  const code = await db.runTransaction(async (tx) => {
    // An account delete removes this record with users/{uid} in one
    // transaction (users/records.cjs). Reading the account here means that no
    // address can land after it.
    const [stored, account] = await Promise.all([tx.get(ref), tx.get(db.collection('users').doc(uid))]);
    const current = stored.exists ? stored.data().code : null;
    if (action === 'stop') {
      if (stored.exists) tx.delete(ref);
      return null;
    }
    if (requireAccount && !account.exists) throw new AccountGoneError();
    // The code decides, because the site's web address can change while a
    // page stays open.
    if (action === 'create' ? current : !current || FEED_PATH.exec(replaces)?.[1] !== current) return current;
    const next = newCode();
    tx.set(ref, { code: next, createdAt: new Date(now()) });
    return next;
  });
  return code ? addressOf(publicBase, code) : null;
}

/**
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           getPublicBase: () => string|null, now?: () => number,
 *           newCode?: () => string, log?: Pick<Console, 'error'> }} deps
 */
function createCalendarAddressHandler({
  db, auth, getConfig, getPublicBase, now = Date.now, log = console,
  newCode = () => randomBytes(32).toString('base64url'),
}) {
  return async function calendarAddress(req, res) {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const { action, replaces } = req.body || {};
    if (!ACTIONS.includes(action)) return badRequest(res, 'action: must be one of create, replace, stop');
    if (action === 'replace' && (typeof replaces !== 'string' || !replaces)) {
      return badRequest(res, 'replaces: must be the address to replace');
    }

    try {
      const identity = await verifyAuthToken({ auth }, req);
      if (!identity?.uid) return sendError(res, 401, 'unauthorized', 'Authentication required.');
      let requireAccount = false;
      // Turning the address off must stay possible after access is lost or
      // the feature is switched off.
      if (action !== 'stop') {
        if (!calendarOn((await getConfig())?.features)) {
          return notFound(res, 'Calendar export is not enabled for this event.');
        }
        const gate = await requireAttendeeAccess({ auth, db, getConfig }, req);
        if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
        requireAccount = gate.viaAccount;
      }
      const publicBase = getPublicBase();
      if (!publicBase && action !== 'stop') {
        return sendError(res, 503, 'no-site-address', 'This site has no public address yet, so it cannot make a calendar address.');
      }
      // The feed reads the saved sessions from this projection, which an
      // account that saved nothing since it was introduced may not have.
      if (action === 'create') await syncScheduleShare({ db, uid: identity.uid });
      const address = await changeCalendarAddress({
        db, uid: identity.uid, action, replaces, publicBase, requireAccount, now, newCode,
      });
      res.status(200).json({ address });
    } catch (err) {
      if (err instanceof AccountGoneError) return sendError(res, 403, 'forbidden', 'Attendee access required.');
      log.error('calendarAddress failed', err);
      internal(res, 'The calendar address could not be changed. Try again.');
    }
  };
}

/** A per-code request budget in this server copy's memory. Returns the seconds to wait, or 0. */
function createRequestLimit({ now }) {
  const windows = new Map();
  return (code) => {
    const at = now();
    const entry = windows.get(code);
    if (entry && at < entry.endsAt) {
      entry.count += 1;
      return entry.count > REQUESTS_PER_WINDOW ? Math.ceil((entry.endsAt - at) / 1000) : 0;
    }
    // Map keeps insertion order, so the first key has the oldest window.
    windows.delete(code);
    if (windows.size >= MAX_TRACKED_CODES) windows.delete(windows.keys().next().value);
    windows.set(code, { count: 1, endsAt: at + REQUEST_WINDOW_MS });
    return 0;
  };
}

/** The sessions visitors can see, by id, read at most once in PROGRAM_TTL_MS. */
function createProgram({ db, now }) {
  let cached = null;
  let loading = null;
  return async () => {
    if (cached && now() < cached.expiresAt) return cached.sessions;
    loading ||= (async () => {
      const snap = await db.collection('cmsSchedule').where('visible', '==', true).limit(MAX_SESSIONS + 1).get();
      if (snap.docs.length > MAX_SESSIONS) throw new Error('The calendar session budget is exceeded.');
      // The document id wins over a stale id stored in the body.
      const sessions = new Map(snap.docs.map((doc) => [doc.id, { ...doc.data(), id: doc.id }]));
      cached = { sessions, expiresAt: now() + PROGRAM_TTL_MS };
      return sessions;
    })().finally(() => { loading = null; });
    return loading;
  };
}

/**
 * The calendar text. An entry's UID comes from the session's record id and
 * `siteId`, neither of which an organizer can edit, so a changed title, time,
 * room, event name or web address moves the entry and never adds a second.
 */
function renderCalendar({ event, sessions, uncovered, language, publicBase, siteId, now }) {
  const name = event?.name || event?.shortName || 'Event schedule';
  return icsDocument(name, sessions.flatMap((session) => {
    const { value, language: publicLanguage } = resolveContentVariant(session, 'session', language, event);
    const ticketNote = !uncovered.has(session.id) ? '' : publicLanguage === 'es' ? 'No incluida con tu entrada.' : 'Not included with your ticket.';
    const description = [ticketNote, value.description].filter(Boolean).join('\n\n');
    return sessionIcsLines(event, { ...value, description, id: session.id, publicLanguage }, {
      now,
      uid: `${escapeIcsText(session.id)}@${siteId}.eventrunner`,
      url: joinEventPath(publicBase, `/schedule/${encodeURIComponent(session.id)}`),
    }) ?? [];
  }), [
    `X-WR-CALNAME:${escapeIcsText(name)}`,
    // How often to look again. An app may ignore it.
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ]);
}

/**
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           getPublicBase: () => string|null, siteId: string,
 *           now?: () => number, log?: Pick<Console, 'error'> }} deps
 */
function createCalendarFeedHandler({ db, auth, getConfig, getPublicBase, siteId, now = Date.now, log = console }) {
  const waitFor = createRequestLimit({ now });
  const readProgram = createProgram({ db, now });

  /**
   * Site staff are attendees by their address on config/bootstrap, as in
   * requireAttendeeAccess. That document is read now, not from the config
   * cache, so an ended grant stops the address at once.
   */
  async function isStaff(uid) {
    const user = await auth.getUser(uid).catch((err) => {
      if (err?.code === 'auth/user-not-found') return null;
      throw err;
    });
    return user?.emailVerified === true && user.disabled !== true
      && resolveAdminTier(await loadBootstrap({ db }), user.email, now()) !== null;
  }

  /** The saved sessions that the owner's ticket does not include. Staff keep every session. */
  async function uncoveredIds(uid, sessions) {
    const access = await db.runTransaction((tx) => readGrantContext({ db, tx, uid }), { readOnly: true });
    const ids = sessions.filter((session) =>
      decideSessionGrant({ ...access, session, sessionId: session.id }).code === 'ticket-resource').map((session) => session.id);
    return new Set(ids.length > 0 && await isStaff(uid) ? [] : ids);
  }

  return async function calendarFeed(req, res) {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex');
    if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed(res, ['GET', 'HEAD']);
    const code = FEED_PATH.exec(req.path ?? '')?.[1];
    if (!code) return notFound(res);
    const wait = waitFor(code);
    if (wait) {
      res.set('Retry-After', String(wait));
      return sendError(res, 429, 'resource-exhausted', 'Too many requests. Try again later.');
    }

    try {
      const config = await getConfig();
      if (!calendarOn(config?.features)) return notFound(res);
      const match = await db.collection(ADDRESSES).where('code', '==', code).limit(1).get();
      if (match.docs.length === 0) return notFound(res);
      const uid = match.docs[0].id;
      const [account, share] = await Promise.all([
        db.collection('users').doc(uid).get(),
        db.collection('schedule_shares').doc(uid).get(),
      ]);
      if (!account.exists) return notFound(res);
      if (!hasAttendeeAccess(account.data()) && !await isStaff(uid)) return notFound(res);

      const publicBase = getPublicBase();
      if (!publicBase) throw new Error('A public URL is required.');
      const program = await readProgram();
      const saved = share.exists && Array.isArray(share.data().sessionIds) ? share.data().sessionIds : [];
      const sessions = saved.map((id) => program.get(id)).filter(Boolean);
      const text = renderCalendar({
        event: config.event,
        sessions,
        uncovered: await uncoveredIds(uid, sessions),
        language: attendeeLanguage(account.data(), config.event),
        publicBase,
        siteId,
        now: new Date(now()),
      });
      res.status(200);
      res.set('Content-Type', 'text/calendar; charset=utf-8');
      res.set('Content-Disposition', 'inline; filename="my-schedule.ics"');
      res.send(text);
    } catch (err) {
      log.error('calendarFeed failed', err);
      res.set('Retry-After', '600');
      sendError(res, 503, 'unavailable', 'The calendar is not available now. Try again later.');
    }
  };
}

/** Deployable exports: calendarAddress (owner POST), calendarFeed (GET at the private address). */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withEventCors } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { eventPublicAddress, getEventConfig, getTierA } = require('../core/config.cjs');
    const db = getDb();
    const { projectId, publicUrl } = getTierA();
    return {
      db,
      auth: getAuth(),
      getConfig: () => getEventConfig({ db }),
      getPublicBase: () => eventPublicAddress(publicUrl).publicBase,
      siteId: projectId || process.env.GCLOUD_PROJECT,
    };
  };

  // One handler for the life of the server copy: it holds the program and
  // the request counts.
  let feed;
  return {
    calendarAddress: onRequest({ region }, withEventCors(async (req, res) => {
      await createCalendarAddressHandler(buildDeps())(req, res);
    })),
    // withEventCors answers the OPTIONS request of the deploy's smoke test.
    calendarFeed: onRequest({ region, ...FEED_OPTIONS }, withEventCors(async (req, res) => {
      feed ||= createCalendarFeedHandler(buildDeps());
      await feed(req, res);
    }, ['GET', 'HEAD'])),
  };
}

module.exports = {
  createCalendarAddressHandler,
  createCalendarFeedHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { ADDRESSES, PROGRAM_TTL_MS, REQUEST_WINDOW_MS, REQUESTS_PER_WINDOW, MAX_SESSIONS },
};

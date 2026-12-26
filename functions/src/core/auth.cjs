'use strict';

/**
 * Token verification and the admin gate for onRequest handlers
 * (ADR 0001, decision 4).
 *
 * Admin identity is the server-only `config/bootstrap` document — never a
 * client-writable doc and never a custom claim, so revoking an admin is a
 * config edit, not a token round-trip. `requireAdmin` returns a verdict
 * object instead of writing to `res`, so handlers own their error shape
 * via core/errors and tests never need an Express fake.
 *
 * TWO TIERS (issue #186). `config/bootstrap` carries two lists:
 *
 *   adminEmails  — operators. Branding, feature flags, access control,
 *                  deployment settings, system errors. The name predates
 *                  the split and is kept so every existing deployment keeps
 *                  full access with no migration: an address on this list
 *                  has always meant "can do everything", and still does.
 *   staffEmails  — staff. Content, schedule, speakers, attendees, media,
 *                  materials, feedback, live updates, ticketing operations.
 *
 * An address on either list is an admin; an address on `adminEmails` is
 * an operator. `resolveAdminTier` is the ONE predicate, and it is shared
 * with every place that used to scan `adminEmails` by hand (speakers/
 * profile.cjs, media/upload.cjs, `requireAttendeeAccess` below) so the two
 * lists cannot be read two ways. firestore.rules carries the same split
 * as isOperator() / isStaff() / isAdmin().
 *
 * EXPIRING STAFF ACCESS (issue #331). A staff grant may carry an end time:
 * `staffExpiry` on the same document maps a lowercased address to a
 * Firestore Timestamp. The grant works while the time of the check is
 * before that instant, and stops at it. The check runs on every request
 * against the current time, so the refusal does not wait for the
 * once-a-minute sweep (admin/access.cjs endExpiredStaffAccess), and an ID token issued before the end carries nothing past it (admin
 * access is never a custom claim). Operators never expire: an end time is
 * read for the staff list only, so the last operator cannot lose access
 * this way. A temporary grant whose end time is missing or not a
 * timestamp is refused, and a `staffExpiry` field that is not a map
 * refuses every staff grant: when the end times cannot be read, nobody on
 * the staff list is assumed to be permanent. An address with no key in
 * the map is a permanent grant, which is every grant made before #331.
 * firestore.rules isStaff() reads the same map the same way.
 *
 * Neither function throws on a bad token: an unverifiable token is the
 * same as no token. Only infrastructure failures (Firestore down inside
 * getConfig) propagate.
 */

const { normalizeEmail } = require('shared/email');
const { hasAttendeeAccess } = require('shared/registration');

const BEARER_RE = /^Bearer\s+(\S+)$/i;
const APP_CHECK_HEADER = 'X-Firebase-AppCheck';

/**
 * The two admin tiers, strictest first. `requireAdmin` defaults to the
 * strictest, so an endpoint that forgets to state its tier is closed to
 * staff rather than open to them.
 */
const ADMIN_TIERS = Object.freeze(['operator', 'staff']);

/** @param {unknown} list @param {string} email lowercased @returns {boolean} */
function listHasEmail(list, email) {
  return Array.isArray(list)
    && list.some((entry) => typeof entry === 'string' && entry.trim().toLowerCase() === email);
}

/** The field on `config/bootstrap` that holds staff end times (issue #331). */
const STAFF_EXPIRY_FIELD = 'staffExpiry';

/** A plain Firestore map: not null, not an array, not a class instance such as a Timestamp. */
function isPlainMap(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Milliseconds since the epoch for a stored end time, or null when the
 * value is not a timestamp. A Firestore Timestamp is what the Admin SDK
 * reads back; a Date is what the in-memory test fake keeps. Anything else
 * — a string, a number, a map shaped like a Timestamp — is not an end
 * time, because the rules' `is timestamp` would refuse it too.
 *
 * @param {unknown} value
 * @returns {number|null}
 */
function expiryMillis(value) {
  let ms = null;
  if (value instanceof Date) {
    ms = value.getTime();
  } else if (
    value !== null
    && typeof value === 'object'
    && !isPlainMap(value)
    && typeof value.toMillis === 'function'
    && typeof value.seconds === 'number'
    && typeof value.nanoseconds === 'number'
  ) {
    ms = value.toMillis();
  }
  return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
}

/**
 * What `config/bootstrap` says about the end of one staff grant.
 *
 *   { temporary: false }                      — no end time: a permanent grant
 *   { temporary: true, expiresAtMs: number }  — ends at that instant
 *   { temporary: true, expiresAtMs: null }    — an end time that cannot be read
 *
 * The address must already be lowercased; the map is read by that exact
 * key, as the rules read it.
 *
 * @param {object|null|undefined} bootstrap
 * @param {string} email lowercased
 * @returns {{ temporary: false } | { temporary: true, expiresAtMs: number|null }}
 */
function staffExpiryOf(bootstrap, email) {
  const map = bootstrap?.[STAFF_EXPIRY_FIELD];
  if (map === undefined) return { temporary: false };
  if (!isPlainMap(map)) return { temporary: true, expiresAtMs: null };
  if (!Object.prototype.hasOwnProperty.call(map, email)) return { temporary: false };
  return { temporary: true, expiresAtMs: expiryMillis(map[email]) };
}

/**
 * Whether a listed staff grant works at `nowMs`. Fails closed on an end
 * time that cannot be read and on a clock value that is not a number.
 *
 * @param {object|null|undefined} bootstrap
 * @param {string} email lowercased
 * @param {number} nowMs
 * @returns {boolean}
 */
function staffGrantActive(bootstrap, email, nowMs) {
  const expiry = staffExpiryOf(bootstrap, email);
  if (!expiry.temporary) return true;
  return expiry.expiresAtMs !== null && Number.isFinite(nowMs) && nowMs < expiry.expiresAtMs;
}

/**
 * The tier an address is LISTED at on `config/bootstrap`, end times
 * ignored. For a guard that must treat any listed address as an admin
 * address (users/records.cjs: an attendee delete never removes an account
 * an operator granted, even one whose staff grant has ended). An access
 * decision uses resolveAdminTier, never this.
 *
 * @param {{ adminEmails?: unknown, staffEmails?: unknown }|null|undefined} bootstrap
 * @param {string|null|undefined} email
 * @returns {'operator'|'staff'|null}
 */
function listedAdminTier(bootstrap, email) {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalized) return null;
  if (listHasEmail(bootstrap?.adminEmails, normalized)) return 'operator';
  if (listHasEmail(bootstrap?.staffEmails, normalized)) return 'staff';
  return null;
}

/**
 * The tier an address holds on `config/bootstrap` at `nowMs`, or null for
 * no admin access at all. Case-insensitive on both lists. An address on
 * both lists is an operator: the wider grant wins, the same way the rules'
 * `isOperator() || isStaff()` reads it. A staff grant whose end time has
 * come, or cannot be read, is no access (see EXPIRING STAFF ACCESS above).
 * A missing document, a missing list, or a malformed list is "not an
 * admin", never a throw.
 *
 * `nowMs` defaults to the time of the call, so a caller that holds a
 * cached copy of the document still meets the end time on time.
 *
 * @param {{ adminEmails?: unknown, staffEmails?: unknown, staffExpiry?: unknown }|null|undefined} bootstrap
 * @param {string|null|undefined} email
 * @param {number} [nowMs]
 * @returns {'operator'|'staff'|null}
 */
function resolveAdminTier(bootstrap, email, nowMs = Date.now()) {
  const listed = listedAdminTier(bootstrap, email);
  if (listed !== 'staff') return listed;
  return staffGrantActive(bootstrap, email.trim().toLowerCase(), nowMs) ? 'staff' : null;
}

/**
 * Whether `held` satisfies `required`. Operator satisfies everything;
 * staff satisfies staff only.
 *
 * @param {'operator'|'staff'|null} held
 * @param {'operator'|'staff'} required
 * @returns {boolean}
 */
function tierSatisfies(held, required) {
  if (held === 'operator') return true;
  return held === 'staff' && required === 'staff';
}

/**
 * The field on `config/bootstrap` that holds the door volunteers (issue
 * #2700): a map from a lowercased address to its end time, or to null for no
 * end time. It is not an admin tier and is on neither admin list, so the
 * rules, resolveAdminTier and every requireAdmin call refuse a volunteer
 * unless the call says `door: true`. Only the check-in call says it.
 */
const DOOR_ACCESS_FIELD = 'doorAccess';

/**
 * The field on `config/bootstrap` that holds the viewers: people who may read
 * the admin pages and change nothing. The map has the shape of `doorAccess`
 * and, like it, is not an admin tier: resolveAdminTier does not know it, and
 * requireAdmin refuses a viewer unless the call says `view: true`. Only a
 * call that reads may say it. core/viewAccess.test.cjs calls every HTTP
 * function as a viewer and names the ones that answer. firestore.rules
 * isViewer() reads the same map the same way.
 */
const VIEW_ACCESS_FIELD = 'viewAccess';

/** Whether a map of addresses to end times admits the address at `nowMs`. An end time that cannot be read is no access. */
function mapAccessActive(map, email, nowMs) {
  if (!isPlainMap(map) || !Object.prototype.hasOwnProperty.call(map, email)) return false;
  if (map[email] === null) return true;
  const endsAt = expiryMillis(map[email]);
  return endsAt !== null && Number.isFinite(nowMs) && nowMs < endsAt;
}

const doorAccessActive = (bootstrap, email, nowMs) => mapAccessActive(bootstrap?.[DOOR_ACCESS_FIELD], email, nowMs);
const viewAccessActive = (bootstrap, email, nowMs) => mapAccessActive(bootstrap?.[VIEW_ACCESS_FIELD], email, nowMs);

/** The addresses in the viewer map, end times ignored. */
function listedViewers(bootstrap) {
  const map = bootstrap?.[VIEW_ACCESS_FIELD];
  return isPlainMap(map) ? Object.keys(map) : [];
}

/**
 * Whether the address belongs to the people who run the site: on an admin
 * list or a viewer, end times ignored. It keeps them out of the attendee
 * list, figures and attendee mail, and it grants nothing.
 */
function listedOnTeam(bootstrap, email) {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  return listedAdminTier(bootstrap, normalized) !== null || listedViewers(bootstrap).includes(normalized);
}

/** The live read of config/bootstrap failed. requireAdmin answers 500. */
class BootstrapUnavailableError extends Error {
  constructor(cause) {
    super('config/bootstrap could not be read');
    this.name = 'BootstrapUnavailableError';
    this.cause = cause;
  }
}

const BOOTSTRAP_UNAVAILABLE = Object.freeze({
  ok: false,
  status: 500,
  code: 'internal',
  message: 'Admin access could not be checked. Try again.',
});

/**
 * The bootstrap document as it is NOW, for an admin decision.
 *
 * core/config.cjs caches config per container for five minutes, and every
 * function runs in its own container, so a grant or a revocation made
 * through setAdminAccess would otherwise reach the other endpoints only
 * when their copies expired: a newly granted staff member refused for
 * minutes, a revoked account admitted for minutes. An admin decision reads
 * the document live instead — one small document read per admin request,
 * and admin requests are people clicking.
 *
 * With a `db` the answer is the document and nothing else, and it FAILS
 * CLOSED: a read that throws is a BootstrapUnavailableError (the caller
 * answers 500 and admits nobody), and an absent document is "no admins".
 * The cached copy is never consulted on that path — it can still list an
 * address revoked a moment ago, which is exactly the caller a revocation
 * is meant to stop. Only a caller that passes no `db` reads the cached
 * copy (requireAttendeeAccess, on purpose — see its doc).
 *
 * @param {{ db?: { collection: Function }, getConfig?: () => Promise<{ bootstrap?: object|null }> }} deps
 * @returns {Promise<object|null>}
 * @throws {BootstrapUnavailableError} when the live read fails
 */
async function loadBootstrap({ db, getConfig }) {
  if (db && typeof db.collection === 'function') {
    let snap;
    try {
      snap = await db.collection('config').doc('bootstrap').get();
    } catch (err) {
      throw new BootstrapUnavailableError(err);
    }
    return snap?.exists ? (snap.data() ?? null) : null;
  }
  if (typeof getConfig !== 'function') return null;
  const config = await getConfig();
  return config?.bootstrap ?? null;
}

/**
 * Pull the raw ID token out of `Authorization: Bearer <idToken>`.
 * Tolerates both Express (`req.get`) and bare `{ headers }` fakes.
 *
 * @param {{ get?: (name: string) => string|undefined,
 *           headers?: Record<string, string|undefined> }} req
 * @returns {string|null}
 */
function extractBearerToken(req) {
  const raw = typeof req?.get === 'function'
    ? req.get('Authorization')
    : req?.headers?.authorization;
  if (typeof raw !== 'string') return null;
  const match = raw.match(BEARER_RE);
  return match ? match[1] : null;
}

/**
 * Verify the request's Firebase ID token. Returns the decoded token, or
 * null for a missing, malformed, expired, revoked, or otherwise
 * unverifiable token — it never throws to the caller, so handlers can
 * treat "not signed in" as one condition instead of two.
 *
 * `checkRevoked` is required. A deleted or disabled account keeps a valid
 * ID token until it expires, and Firebase Auth reports that only when the
 * caller asks. Security rules do not perform this check. That ask is a
 * remote lookup, so one request asks once per Auth instance: the replay
 * scope in core/onRequest.cjs and the endpoint's own gate share the answer
 * (#1749). A copied request is a new object and is checked on its own.
 *
 * @param {{ auth: { verifyIdToken: (t: string, checkRevoked?: boolean) => Promise<object> } }} deps
 * @param {object} req
 * @returns {Promise<object|null>} decoded token or null
 */
async function verifyAuthToken({ auth }, req) {
  const token = extractBearerToken(req);
  if (!token) return null;
  try {
    return (await checkIdToken(auth, req, token)) ?? null;
  } catch {
    return null;
  }
}

/**
 * The enabled account that holds `email` as its VERIFIED address, or null.
 * The automatic ticket and speaker links use it when nobody is signed in.
 * A lookup that fails throws, so a trigger retries.
 *
 * @param {{ auth: object, email: unknown }} args
 * @returns {Promise<{ uid: string, email: string }|null>}
 */
async function verifiedAccountForEmail({ auth, email }) {
  const address = normalizeEmail(email);
  if (!address) return null;
  let account;
  try {
    account = await auth.getUserByEmail(address);
  } catch (err) {
    if (err?.code === 'auth/user-not-found') return null;
    throw err;
  }
  if (account?.emailVerified !== true || account.disabled || normalizeEmail(account.email) !== address) return null;
  return { uid: account.uid, email: address };
}

const checksByRequest = new WeakMap();

/**
 * `auth.verifyIdToken(token, true)`, asked once per request and Auth
 * instance. Returns the check itself, so a caller can still tell a token
 * Firebase Auth refuses from a check that failed.
 */
function checkIdToken(auth, req, token) {
  if (!req || typeof req !== 'object') return auth.verifyIdToken(token, true);
  let checks = checksByRequest.get(req);
  if (!checks) {
    checks = new Map();
    checksByRequest.set(req, checks);
  }
  if (!checks.has(auth)) checks.set(auth, auth.verifyIdToken(token, true));
  return checks.get(auth);
}

/**
 * Admin gate for every CMS/admin mutation endpoint.
 *
 * Checks, in order: a verifiable ID token (else 401); a verified email on
 * the token (else 403 — an unverified address must never confer admin,
 * §1.3); membership in `config/bootstrap`, compared case-insensitively
 * (else 403); and that the tier held satisfies the tier the endpoint
 * asks for (else 403). The 403 message never reveals whether the
 * bootstrap doc exists or which addresses are on either list.
 *
 * `options.tier` is the endpoint's own classification and the ONE place
 * it states it: `'staff'` admits both tiers, `'operator'` admits operators
 * only. It defaults to `'operator'`, so an endpoint that does not say
 * refuses staff rather than admitting them. The verdict carries the tier
 * the caller holds, for a handler that gates one field more tightly than
 * the rest (admin/config.cjs's sender block).
 *
 * `db` makes the decision current: with it, `config/bootstrap` is read
 * live (see loadBootstrap); without it, the injected `getConfig`
 * (core/config.cjs getEventConfig) supplies the cached copy. Either way a
 * staff end time is compared with `now()` (default Date.now) at the moment
 * of the decision.
 *
 * @param {{ auth: { verifyIdToken: (t: string) => Promise<object> },
 *           getConfig: () => Promise<{ bootstrap: { adminEmails?: string[], staffEmails?: string[] } | null }>,
 *           db?: object, now?: () => number }} deps
 * @param {object} req
 * @param {{ tier?: 'operator'|'staff', door?: boolean, view?: boolean }} [options] `door` also admits a door volunteer, as tier 'door';
 *   `view` also admits a viewer, as tier 'view', and only a call that reads may say it
 * @returns {Promise<{ ok: true, uid: string, email: string, tier: 'operator'|'staff'|'door'|'view' } |
 *                    { ok: false, status: 401|403|500, code: string, message: string }>}
 */
async function requireAdmin({ auth, db, getConfig, now = Date.now }, req, { tier = 'operator', door = false, view = false } = {}) {
  if (!ADMIN_TIERS.includes(tier)) {
    throw new TypeError(`requireAdmin: unknown tier "${tier}" (expected ${ADMIN_TIERS.join(' or ')})`);
  }
  const decoded = await verifyAuthToken({ auth }, req);
  if (!decoded) {
    return { ok: false, status: 401, code: 'unauthorized', message: 'Authentication required.' };
  }
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  if (!email || decoded.email_verified !== true) {
    return { ok: false, status: 403, code: 'forbidden', message: 'Admin access required.' };
  }
  let bootstrap;
  try {
    bootstrap = await loadBootstrap({ db, getConfig });
  } catch (err) {
    if (err instanceof BootstrapUnavailableError) return { ...BOOTSTRAP_UNAVAILABLE };
    throw err;
  }
  // The clock is read after the document, so the end time is compared
  // with the moment of the decision. A clock that answers a Date is read as
  // its instant; anything that is not a number fails closed for a
  // temporary grant (resolveAdminTier).
  const clock = now();
  const nowMs = clock instanceof Date ? clock.getTime() : typeof clock === 'number' ? clock : Number.NaN;
  const held = resolveAdminTier(bootstrap, email, nowMs);
  if (tierSatisfies(held, tier)) return { ok: true, uid: decoded.uid, email, tier: held };
  if (held === null && door === true && doorAccessActive(bootstrap, email, nowMs)) return { ok: true, uid: decoded.uid, email, tier: 'door' };
  if (view === true && viewAccessActive(bootstrap, email, nowMs)) return { ok: true, uid: decoded.uid, email, tier: 'view' };
  return { ok: false, status: 403, code: 'forbidden', message: held === null ? 'Admin access required.' : 'Operator access required.' };
}

/**
 * Attendee-access gate for named endpoints (bookmarks
 * today; materials/reactions land on the same helper as they're built) —
 * "the predicate is not an authorization boundary, the rules are", but a
 * server handler still needs SOME check before it writes, and every such
 * handler must use the SAME one so a future tightening only has one call
 * site to change.
 *
 * `users/{uid}` is seeded by the auth onCreate trigger (issue #17,
 * functions/src/users/lifecycle.cjs — every account starts `pending`,
 * `speakerId: null`) and updated by the
 * invite/approval transactions and the profile-setup self-update path, so
 * this reads a real, populated document for every signed-in caller. The
 * read-a-missing-doc case still fails closed rather than throwing (a
 * retried trigger delivery, a very recent sign-in the trigger hasn't
 * caught up with yet, or a hand-seeded test fixture) —
 * `hasAttendeeAccess` on an empty profile is false by construction
 * (packages/shared/src/registration.cjs). This is the same
 * `registrationStatus === 'approved' || speakerId != null ||
 * removedSpeakerId != null` predicate the
 * rules' `requesterIsApprovedAttendee()` (firestore.rules) enforces for
 * direct client reads of `users_public` — one vocabulary, two enforcement
 * points that cannot drift apart.
 *
 * Bootstrap admins (either tier on `config/bootstrap`) start `pending`
 * like anyone else; their stored `role` is 'site_team', which only keeps
 * them out of the attendee list and figures and grants nothing. The
 * client-side counterpart (ProfileContext.jsx) papers over this by
 * overriding `role` to `'admin'` when its own `isAdmin` probe succeeds,
 * so the UI shows a working bookmark pill for an admin who isn't also an
 * approved attendee — but this server gate, reading only the stored
 * document, would 403 that same admin's click. Resolving bootstrap-admin
 * identity the same way `requireAdmin` does (verified email through
 * `resolveAdminTier`) keeps the UI's promise and the server's enforcement
 * in agreement, the same "one predicate, two checkpoints" discipline the
 * module doc above describes. Staff count here too: attendee access is
 * the floor under every admin, not an operator privilege.
 *
 * This gate reads the CACHED bootstrap, not the live document: it runs on
 * every bookmark and reaction at attendee volume, the admin branch only
 * widens what an approved attendee already has, and a five-minute lag on
 * an admin's bookmark pill costs nobody anything. The one exception is a
 * caller the cached copy admits as STAFF: a staff grant can gain an end
 * time after the copy was cached (issue #331), so that decision re-reads
 * the document live, and a failed read answers 500 and admits nobody. An
 * end time already in the cached copy is met on time either way:
 * resolveAdminTier compares it with the clock at the call.
 *
 * @param {{ auth: { verifyIdToken: (t: string) => Promise<object> },
 *           db: FirebaseFirestore.Firestore,
 *           getConfig: () => Promise<{ bootstrap: { adminEmails?: string[], staffEmails?: string[] } | null }> }} deps
 * @param {object} req
 * @returns {Promise<{ ok: true, uid: string, email: string|null } |
 *                    { ok: false, status: 401|403|500, code: string, message: string }>}
 */
async function requireAttendeeAccess({ auth, db, getConfig }, req) {
  const decoded = await verifyAuthToken({ auth }, req);
  if (!decoded?.uid) {
    return { ok: false, status: 401, code: 'unauthorized', message: 'Authentication required.' };
  }

  let isBootstrapAdmin = false;
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  if (email && decoded.email_verified === true && typeof getConfig === 'function') {
    const config = await getConfig();
    let tier = resolveAdminTier(config?.bootstrap, email);
    // A staff grant may have gained an end time since this container cached
    // the document (issue #331), so a decision that rests on the staff tier
    // is made from the live document. Operators never expire, and a caller
    // on no list gains nothing from a live read, so both keep the cache.
    if (tier === 'staff' && db && typeof db.collection === 'function') {
      try {
        tier = resolveAdminTier(await loadBootstrap({ db }), email);
      } catch (err) {
        if (err instanceof BootstrapUnavailableError) return { ...BOOTSTRAP_UNAVAILABLE };
        throw err;
      }
    }
    isBootstrapAdmin = tier !== null;
  }

  const snap = await db.collection('users').doc(decoded.uid).get();
  const data = snap.exists ? snap.data() : null;
  const profile = {
    registrationStatus: data?.registrationStatus,
    speakerId: data?.speakerId ?? null,
    removedSpeakerId: data?.removedSpeakerId ?? null,
    role: isBootstrapAdmin ? 'admin' : data?.role,
  };
  if (!hasAttendeeAccess(profile)) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden',
      message: 'Attendee access required.',
    };
  }
  // viaAccount: admitted through users/{uid} rather than the bootstrap list.
  // A write that must not outlive the account (a bookmark, which an account
  // delete sweeps) re-reads that document inside its own transaction.
  return {
    ok: true,
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email : null,
    viaAccount: !isBootstrapAdmin,
  };
}

/**
 * Pull the App Check attestation out of `X-Firebase-AppCheck`.
 * Tolerates both Express (`req.get`) and bare `{ headers }` fakes; bare
 * fakes carry Node's lowercased header names.
 *
 * @param {{ get?: (name: string) => string|undefined,
 *           headers?: Record<string, string|undefined> }} req
 * @returns {string|null}
 */
function extractAppCheckToken(req) {
  const raw = typeof req?.get === 'function'
    ? req.get(APP_CHECK_HEADER)
    : req?.headers?.[APP_CHECK_HEADER.toLowerCase()];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * App Check gate for the unauthenticated public endpoints (issue #45).
 *
 * NOT a substitute for the v2 `enforceAppCheck` option: that option lives on
 * `CallableOptions` only — firebase-functions declares
 * `HttpsOptions extends Omit<GlobalOptions, 'region' | 'enforceAppCheck'>`
 * and `onRequest` never reads it, so only `onCall` installs the platform
 * middleware. Our endpoints are plain `onRequest` (the client speaks fetch,
 * not the callable protocol), so the verification has to happen here.
 *
 * Fails CLOSED once enforcement is on: a missing header, an unverifiable
 * token, and an unavailable App Check service are all the same refusal. An
 * enforcement flag that quietly stops enforcing because the SDK failed to
 * load is worse than no flag at all.
 *
 * One verdict for every rejection, so the response cannot say WHY the
 * attestation failed. This gate runs before the request body is even read,
 * so it can leak nothing about addresses, accounts, or challenges.
 *
 * @param {{ appCheck: { verifyToken: (t: string) => Promise<object> }|null,
 *           enforced?: boolean }} deps
 * @param {object} req
 * @returns {Promise<{ ok: true, enforced: boolean } | { ok: false, reason: string }>}
 *   `reason` is for server-side logs only — never for the response body.
 */
async function requireAppCheck({ appCheck, enforced = false }, req) {
  if (!enforced) return { ok: true, enforced: false };
  if (!appCheck || typeof appCheck.verifyToken !== 'function') {
    return { ok: false, reason: 'app-check-unavailable' };
  }
  const token = extractAppCheckToken(req);
  if (!token) return { ok: false, reason: 'app-check-missing' };
  try {
    await appCheck.verifyToken(token);
    return { ok: true, enforced: true };
  } catch {
    return { ok: false, reason: 'app-check-invalid' };
  }
}

module.exports = {
  ADMIN_TIERS,
  DOOR_ACCESS_FIELD,
  VIEW_ACCESS_FIELD,
  doorAccessActive,
  viewAccessActive,
  listedViewers,
  listedOnTeam,
  BOOTSTRAP_UNAVAILABLE,
  BootstrapUnavailableError,
  STAFF_EXPIRY_FIELD,
  resolveAdminTier,
  listedAdminTier,
  staffExpiryOf,
  loadBootstrap,
  verifyAuthToken,
  checkIdToken,
  verifiedAccountForEmail,
  requireAdmin,
  requireAttendeeAccess,
  requireAppCheck,
  internals: { extractBearerToken, extractAppCheckToken, tierSatisfies, expiryMillis, staffGrantActive, APP_CHECK_HEADER },
};

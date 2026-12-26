'use strict';

/**
 * listEvents (public GET): the organizer's events, upcoming and past.
 *
 * Whether an event is upcoming or past is decided here, on each read, from
 * its stored end time. Nothing runs at the end time and nothing is stored
 * about it, so an event moves by itself with no deploy.
 *
 * The answer is `{ organizer, logoSize, flagship, upcoming, nextUpcoming, past, nextPast }`.
 * `organizer` is the public profile, `config/organizer`, or null when none is stored.
 * `logoSize` is the width and height of its logo, so the page can draw the
 * logo's box before the file arrives, or null when no size is known.
 * `upcoming` holds one page of the events that have not ended, soonest end
 * first, and `past` one page of the others, latest end first. The end time
 * orders both, because an order by start would need a composite index on
 * every site. `nextUpcoming` and `nextPast` are the `?upcoming=` or `?past=`
 * value of the page after, or null. A request with either gets that list only
 * and null for the rest.
 *
 * `flagship` is the marked event that ends soonest, or null when none is
 * marked or the last one has ended. It keeps its place in `upcoming` too.
 *
 * `full` is true for an event ahead whose places are all taken. It says no
 * more than getEventSignupStatus does: the numbers stay on the server.
 *
 * While the coming-soon page shows, only the site team gets an answer, with
 * their sign-in: they see the real site before visitors do.
 *
 * An event with a page elsewhere, such as a conference on its own site, has
 * `linkUrl` and a null `path`. The answer says nothing about layout.
 */

const { SMALL_EVENTS_COLLECTION, EVENTS_PATH, smallEventSlugError, smallEventSignupState } = require('shared/smallEvent');
const { badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { requireAdmin } = require('../core/auth.cjs');
const { readComingSoon } = require('../cms/launch.cjs');
const { loadImageSize } = require('../media/imageManifest.cjs');
const { TOTALS } = require('./noticeChoice.cjs');

const PAGE_SIZE = 24;
/** How long a copy may be reused, so staff see a publish within a minute. */
const MAX_AGE_SECONDS = 60;

const CARD_FIELDS = Object.freeze([
  'title', 'subtitle', 'image', 'alt', 'startsAt', 'endsAt', 'timezone', 'format', 'venueName',
  'eventType', 'linkUrl', 'color',
]);

const isListed = (doc) => doc.visible === true && doc.cancelled !== true;

function eventItem(id, doc, full) {
  const card = Object.fromEntries(CARD_FIELDS.map((key) => [key, doc[key] ?? null]));
  // A card shows the Spanish title, subtitle and type; the description stays on the event page.
  const spanish = doc.translations?.es && typeof doc.translations.es === 'object' ? doc.translations.es : {};
  const translations = { es: Object.fromEntries(['title', 'subtitle', 'eventType']
    .filter((key) => typeof spanish[key] === 'string' && spanish[key]).map((key) => [key, spanish[key]])) };
  return { id, ...card, translations, flagship: doc.flagship === true, path: card.linkUrl ? null : `${EVENTS_PATH}/${id}`, full };
}

/** The ids of the events that are full. Only one with a number of places costs a read. */
async function readFull(db, docs, time) {
  const limited = [...new Map(docs.map((doc) => [doc.id, doc])).values()]
    .filter((doc) => Number.isInteger(doc.data().capacity) && smallEventSignupState(doc.data(), 0, time) !== null);
  if (limited.length === 0) return new Set();
  const totals = await db.getAll(...limited.map((doc) => db.collection(TOTALS).doc(doc.id)));
  return new Set(limited
    .filter((doc, index) => smallEventSignupState(doc.data(), totals[index].data()?.registered ?? 0, time) === 'full')
    .map((doc) => doc.id));
}

/** The last event of the page before, from the query. Null when it is not one this endpoint gave. */
function readCursor(value) {
  const [endsAt, id, ...rest] = typeof value === 'string' ? value.split('~') : [];
  const time = Date.parse(endsAt ?? '');
  if (rest.length > 0 || !Number.isFinite(time) || new Date(time).toISOString() !== endsAt) return null;
  return smallEventSlugError(id) ? null : { endsAt, id };
}

/** The organizer's public profile with the size of its logo. */
async function readOrganizer({ db, getBucket }) {
  const organizer = (await db.collection('config').doc('organizer').get()).data() ?? null;
  return { organizer, logoSize: await loadImageSize(organizer?.logo, getBucket) };
}

/**
 * One page of one list. Hidden and cancelled events are skipped here and not
 * in the query, which would need a composite index on every site.
 */
async function readPage({ db, at, after, past }) {
  const [side, direction] = past ? ['<=', 'desc'] : ['>', 'asc'];
  const listed = [];
  // Every event up to an upcoming cursor may have ended since the page before.
  let last = after && (past || after.endsAt > at) ? after : null;
  for (;;) {
    let query = db.collection(SMALL_EVENTS_COLLECTION)
      .where('endsAt', side, at).orderBy('endsAt', direction).orderBy('__name__', direction);
    if (last) query = query.startAfter(last.endsAt, last.id);
    // One more than a page holds tells whether a page follows.
    const { docs } = await query.limit(PAGE_SIZE + 1).get();
    listed.push(...docs.filter((doc) => isListed(doc.data())));
    if (docs.length <= PAGE_SIZE || listed.length > PAGE_SIZE) break;
    last = { endsAt: docs.at(-1).data().endsAt, id: docs.at(-1).id };
  }
  const page = listed.slice(0, PAGE_SIZE);
  return { page, next: listed.length > PAGE_SIZE ? `${page.at(-1).data().endsAt}~${page.at(-1).id}` : null };
}

async function readFlagship({ db, at }) {
  const { docs } = await db.collection(SMALL_EVENTS_COLLECTION).where('flagship', '==', true).get();
  return docs.filter((doc) => isListed(doc.data()) && doc.data().endsAt > at)
    .reduce((first, doc) => (first && first.data().endsAt <= doc.data().endsAt ? first : doc), null);
}

/** Seconds a copy stays right: it must not outlive the next event to end. */
function maxAge(upcoming, now) {
  const next = upcoming?.[0] ? Math.floor((Date.parse(upcoming[0].data().endsAt) - now) / 1000) : MAX_AGE_SECONDS;
  return Math.min(MAX_AGE_SECONDS, next);
}

/**
 * The settings are read here and not through core/config.cjs, whose copy can
 * be five minutes old: a switch turned off would show late.
 *
 * @param {{ db: FirebaseFirestore.Firestore, auth: object, getConfig: () => Promise<object>, getBucket: () => object, now?: () => number, log?: Pick<Console, 'error'> }} deps
 */
function createListEventsHandler({ db, auth, getConfig, getBucket, now = Date.now, log = console }) {
  return async function listEvents(req, res) {
    if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);
    try {
      const features = await db.collection('config').doc('features').get();
      const comingSoon = await readComingSoon(db);
      if (features.data()?.events !== true
        || (comingSoon && !(await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view: true })).ok)) {
        return notFound(res, 'This site has no event list.');
      }
      const asked = ['upcoming', 'past'].filter((key) => req.query?.[key] !== undefined);
      if (asked.length > 1) return badRequest(res, 'Ask for upcoming or past, not both.');
      const [only] = asked;
      const after = only ? readCursor(req.query[only]) : null;
      if (only && !after) return badRequest(res, `${only}: use the next value of the page before.`);
      const time = now();
      const at = new Date(time).toISOString();
      const [profile, flagship, upcoming, past] = await Promise.all([
        only ? null : readOrganizer({ db, getBucket }),
        only ? null : readFlagship({ db, at }),
        only === 'past' ? null : readPage({ db, at, after, past: false }),
        only === 'upcoming' ? null : readPage({ db, at, after, past: true }),
      ]);
      const full = await readFull(db, [...(flagship ? [flagship] : []), ...(upcoming?.page ?? [])], time);
      const card = (doc) => eventItem(doc.id, doc.data(), full.has(doc.id));
      res.set('Cache-Control', comingSoon ? 'private, no-store' : `public, max-age=${maxAge(upcoming?.page, time)}`);
      return res.status(200).json({
        organizer: profile?.organizer ?? null,
        logoSize: profile?.logoSize ?? null,
        flagship: flagship && card(flagship),
        upcoming: upcoming?.page.map(card) ?? null,
        nextUpcoming: upcoming?.next ?? null,
        past: past?.page.map(card) ?? null,
        nextPast: past?.next ?? null,
      });
    } catch (err) {
      log.error('listEvents failed', err);
      return internal(res, 'The events could not be loaded. Try again.');
    }
  };
}

function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withEventCors } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  return {
    listEvents: onRequest({ region, maxInstances: 10 }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const { getEventConfig } = require('../core/config.cjs');
      const { getBucket } = require('../core/storage.cjs');
      const db = getDb();
      await createListEventsHandler({ db, auth: getAuth(), getConfig: () => getEventConfig({ db }), getBucket })(req, res);
    }, ['GET'])),
  };
}

module.exports = {
  createListEventsHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { PAGE_SIZE },
};

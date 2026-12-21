'use strict';

/**
 * listEvents (public GET): the organizer's events, upcoming and past.
 *
 * Whether an event is upcoming or past is decided here, on each read, from
 * its stored end time. Nothing runs at the end time and nothing is stored
 * about it, so an event moves by itself with no deploy.
 *
 * The answer is `{ upcoming, past, nextPast }`. `upcoming` holds every event
 * that has not ended, soonest start first. `past` holds one page, latest end
 * first, and `nextPast` is the `?past=` value of the page after it, or null.
 * With `?past=`, `upcoming` is null, because the first page gave it.
 *
 * An item is one of three kinds, told apart by its fields:
 *   - a small event with a page here: `path` is /events/<id>
 *   - an event hosted elsewhere: `linkUrl` is its link and `path` is null
 *   - this site's own conference: `id` is CONFERENCE_EVENT_ID, `path` is '/'
 * `flagship` comes from the event, or for the conference from config/organizer.
 * Several events may carry it. The answer says nothing about layout.
 */

const { SMALL_EVENTS_COLLECTION, EVENTS_PATH, smallEventSlugError } = require('shared/smallEvent');
const { CONFERENCE_EVENT_ID } = require('shared/organizer');
const { resolveEventDateTime } = require('shared/eventDateTime');
const { badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { readComingSoon } = require('../cms/launch.cjs');
const { internals: { buildEventLocation, sortedEventDays } } = require('../public/og.cjs');

const PAST_PAGE_SIZE = 24;
/** How long a copy may be reused, so staff see a publish within a minute. */
const MAX_AGE_SECONDS = 60;

const CARD_FIELDS = Object.freeze([
  'title', 'subtitle', 'image', 'alt', 'startsAt', 'endsAt', 'timezone', 'format', 'venueName',
  'eventType', 'linkUrl',
]);

const isListed = (doc) => doc.visible === true && doc.cancelled !== true;

function smallEventItem(id, doc) {
  const card = Object.fromEntries(CARD_FIELDS.map((key) => [key, doc[key] ?? null]));
  return { id, ...card, flagship: doc.flagship === true, path: card.linkUrl ? null : `${EVENTS_PATH}/${id}` };
}

/** One end of the conference as an instant. A time the clocks skip reads as the time just after the change. */
function conferenceInstant(date, time, timezone, pick) {
  const found = resolveEventDateTime(date, time, timezone);
  if (found.status === 'ok') return found.instant.toISOString();
  if (found.status === 'overlap') return found.candidates.at(pick).instant.toISOString();
  if (found.status === 'gap') {
    return new Date(Date.parse(`${date}T${time}:00.000Z`) - found.offsetBefore * 60_000).toISOString();
  }
  return null;
}

/** This site's conference, read from its own settings, or null when it has no usable days. */
function conferenceItem(event, flagship = false) {
  const days = sortedEventDays(event);
  if (days.length === 0 || typeof event.name !== 'string' || !event.name.trim()) return null;
  const last = days.reduce((a, b) => (`${b.date}T${b.endTime}` > `${a.date}T${a.endTime}` ? b : a));
  const startsAt = conferenceInstant(days[0].date, days[0].startTime || '00:00', event.timezone, 0);
  const endsAt = conferenceInstant(last.date, last.endTime || '23:59', event.timezone, -1);
  if (!startsAt || !endsAt) return null;
  const mode = buildEventLocation(event)?.eventAttendanceMode ?? '';
  const format = { Offline: 'in_person', Online: 'online', Mixed: 'hybrid' }[/\/(Offline|Online|Mixed)Event/.exec(mode)?.[1]] ?? null;
  return {
    id: CONFERENCE_EVENT_ID,
    title: event.name.trim(),
    subtitle: event.tagline || null,
    image: null,
    alt: null,
    startsAt,
    endsAt,
    timezone: event.timezone,
    format,
    venueName: event.venue?.name || null,
    eventType: null,
    linkUrl: null,
    flagship,
    path: '/',
  };
}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Latest end first, then by id: the order of the past query, so pages never overlap. */
const byLatestEnd = (a, b) => compareText(b.endsAt, a.endsAt) || compareText(b.id, a.id);
const bySoonestStart = (a, b) => compareText(a.startsAt, b.startsAt) || compareText(a.id, b.id);

const pastCursor = ({ endsAt, id }) => `${endsAt}~${id}`;

/** The last event of the page before, from `?past=`. Null when it is not one this endpoint gave. */
function readPastCursor(value) {
  const [endsAt, id, ...rest] = typeof value === 'string' ? value.split('~') : [];
  const time = Date.parse(endsAt ?? '');
  if (rest.length > 0 || !Number.isFinite(time) || new Date(time).toISOString() !== endsAt) return null;
  return id === CONFERENCE_EVENT_ID || !smallEventSlugError(id) ? { endsAt, id } : null;
}

/** Every one of them, with no limit: a cut list would hide an event and not say so. */
async function readUpcoming({ db, at }) {
  const snap = await db.collection(SMALL_EVENTS_COLLECTION)
    .where('endsAt', '>', at).orderBy('endsAt').get();
  return snap.docs.filter((doc) => isListed(doc.data())).map((doc) => smallEventItem(doc.id, doc.data()));
}

/**
 * One more past event than a page holds, which tells whether a page follows.
 * Hidden and cancelled events are skipped here and not in the query, which
 * would need a composite index on every site.
 */
async function readPast({ db, at, after }) {
  const items = [];
  let last = after;
  for (;;) {
    let query = db.collection(SMALL_EVENTS_COLLECTION)
      .where('endsAt', '<=', at).orderBy('endsAt', 'desc').orderBy('__name__', 'desc');
    if (last) query = query.startAfter(last.endsAt, last.id);
    const { docs } = await query.limit(PAST_PAGE_SIZE + 1).get();
    for (const doc of docs) if (isListed(doc.data())) items.push(smallEventItem(doc.id, doc.data()));
    if (docs.length <= PAST_PAGE_SIZE || items.length > PAST_PAGE_SIZE) return items;
    last = { endsAt: docs.at(-1).data().endsAt, id: docs.at(-1).id };
  }
}

/**
 * @param {{ db: FirebaseFirestore.Firestore, now: number, after?: { endsAt: string, id: string }|null }} args
 */
async function readEventList({ db, now, after = null }) {
  const at = new Date(now).toISOString();
  const [event, organizer, past, upcoming] = await Promise.all([
    db.collection('config').doc('event').get(),
    db.collection('config').doc('organizer').get(),
    readPast({ db, at, after }),
    after ? null : readUpcoming({ db, at }),
  ]);
  const conference = conferenceItem(event.data(), organizer.data()?.conferenceFlagship === true);
  if (conference && conference.endsAt > at) upcoming?.push(conference);
  else if (conference && (!after || byLatestEnd(after, conference) < 0)) past.push(conference);

  past.sort(byLatestEnd);
  const page = past.slice(0, PAST_PAGE_SIZE);
  return {
    upcoming: upcoming && upcoming.sort(bySoonestStart),
    past: page,
    nextPast: past.length > page.length ? pastCursor(page.at(-1)) : null,
  };
}

/** Seconds a copy stays right: it must not outlive the next event to end. */
function maxAge(upcoming, now) {
  const ends = (upcoming ?? []).map((item) => Math.floor((Date.parse(item.endsAt) - now) / 1000));
  return Math.max(0, Math.min(MAX_AGE_SECONDS, ...ends));
}

/**
 * The settings are read here and not through core/config.cjs, whose copy can
 * be five minutes old: a new conference date or a switch turned off would
 * show late.
 *
 * @param {{ db: FirebaseFirestore.Firestore, now?: () => number, log?: Pick<Console, 'error'> }} deps
 */
function createListEventsHandler({ db, now = Date.now, log = console }) {
  return async function listEvents(req, res) {
    if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);
    try {
      const features = await db.collection('config').doc('features').get();
      // While the coming-soon page shows, the site publishes nothing else.
      if (features.data()?.events !== true || await readComingSoon(db)) {
        return notFound(res, 'This site has no event list.');
      }
      const past = req.query?.past;
      const after = past === undefined ? null : readPastCursor(past);
      if (past !== undefined && !after) return badRequest(res, 'past: use the nextPast value of the page before.');
      const at = now();
      const list = await readEventList({ db, now: at, after });
      res.set('Cache-Control', `public, max-age=${maxAge(list.upcoming, at)}`);
      return res.status(200).json(list);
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
      await createListEventsHandler({ db: getDb() })(req, res);
    }, ['GET'])),
  };
}

module.exports = {
  createListEventsHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { conferenceItem, PAST_PAGE_SIZE },
};

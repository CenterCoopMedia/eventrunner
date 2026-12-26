'use strict';

/**
 * The event's figures for the admin overview (issue #178). One staff-tier
 * POST endpoint:
 *
 *   getEventStats {} → { readAt, registrations, tickets, speakers, content, funnel }
 *
 * The browser receives counts and a timestamp. Firestore aggregates supply
 * the collection totals. The unclaimed ticket counts (#1776) join admission,
 * payment and account records on the server through the staff read, so they
 * count the same tickets the attendee page and its CSV list.
 *
 * The thirty-seven counts each use a whole collection or `==` filters only,
 * so the single-field indexes Firestore keeps by default serve every one
 * and firestore.indexes.json does not change:
 *
 *   users          total, one per REGISTRATION_STATUSES, profileComplete == true,
 *                  each again with role == 'site_team' to subtract              12
 *   tickets        total, one per TICKET_STATUSES                                  5
 *   speakers       total, one per SPEAKER_STATUSES                                 6
 *   content        per PUBLISHABLE_COLLECTIONS: live `visible == true` (what the
 *                  rules serve publicly) and draft `status == 'dirty'` (the
 *                  predicate cms/store.cjs listDirty uses)                         14
 *
 * The status keys come from the shared constants, so a status added there is
 * counted here with no second list to keep in step. A total is the whole
 * collection, so a record whose status is missing or unknown still counts in
 * it: the parts need not add up to the total, and the page never says they do.
 *
 * THE SITE TEAM (issue #1850). An Owner's or an Editor's account has role
 * 'site_team' (users/lifecycle.cjs). They run the site and do not attend,
 * so each account figure is its count less the site team's share of it.
 *
 * THE FUNNEL (issue #181) is summed here from those counts, so the page
 * prints it and adds nothing: accounts plus the unclaimed tickets that match
 * no account, then accounts (every account, revoked included), then ticketed or approved, then approved. The stages nest because an
 * admin can approve a pending account directly (shared/registration
 * TRANSITIONS), so "ticketed" alone would not contain "approved".
 *
 * ALL OR NOTHING. A failed aggregate is logged and the call answers 500 with
 * no figures. A page that showed 28 figures beside a zero nobody measured
 * would state something false.
 *
 * STAFF TIER (issue #186). The overview is staff visible (parity plan, M9
 * item 9), so the gate asks for staff, which admits both tiers. Site errors
 * are the Event Runner team's work and are not counted here; the team reads
 * them through listSystemErrors.
 *
 * No admin_logs row: this is a read of counts, like listSystemErrors and
 * ticketingListTickets. No cache and no paging: the page calls on mount and
 * on Refresh only, so one press costs thirty-nine aggregates.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { sendError, methodNotAllowed, internal } = require('../core/errors.cjs');
const { PUBLISHABLE_COLLECTIONS, draftCollectionFor } = require('../cms/blockTypes.cjs');
const { internals: { TICKETS, TICKET_STATUSES } } = require('../ticketing/index.cjs');
const { REGISTRATION_STATUSES, isWaitingRequest } = require('shared/registration');
const { SPEAKER_STATUSES } = require('shared/speaker');
const { readUnclaimedTickets } = require('../users/staffRegistration.cjs');
const { SITE_TEAM } = require('../users/lifecycle.cjs');

const STATS_UNAVAILABLE = 'The event figures are not available right now. Try again.';

/**
 * Every aggregate the answer needs, each with the key path its count lands
 * on. The order here is the key order of the answer.
 *
 * @param {FirebaseFirestore.Firestore} db
 * @returns {Array<{ path: string[], query: { count: () => { get: () => Promise<object> } }, subtract?: true }>}
 */
function aggregatePlan(db) {
  const plan = [];
  const add = (path, query) => plan.push({ path, query });

  const users = db.collection('users');
  const addAccounts = (path, query) => {
    add(path, query);
    plan.push({ path, query: query.where('role', '==', SITE_TEAM), subtract: true });
  };
  addAccounts(['registrations', 'total'], users);
  for (const status of REGISTRATION_STATUSES) {
    addAccounts(['registrations', 'byStatus', status], users.where('registrationStatus', '==', status));
  }
  // shared/registration isWaitingRequest, as a query. readEventStats takes off
  // the removed speakers. The page shows it only where a new account is a
  // request to attend.
  addAccounts(['registrations', 'waiting'], users.where('registrationStatus', '==', 'pending').where('speakerId', '==', null));
  addAccounts(['registrations', 'profileComplete'], users.where('profileComplete', '==', true));

  const tickets = db.collection(TICKETS);
  add(['tickets', 'total'], tickets);
  for (const status of TICKET_STATUSES) {
    add(['tickets', 'byStatus', status], tickets.where('status', '==', status));
  }

  const speakers = db.collection('speakers');
  add(['speakers', 'total'], speakers);
  for (const status of SPEAKER_STATUSES) {
    add(['speakers', 'byStatus', status], speakers.where('status', '==', status));
  }

  for (const name of PUBLISHABLE_COLLECTIONS) {
    add(['content', name, 'published'], db.collection(name).where('visible', '==', true));
    add(['content', name, 'drafts'], db.collection(draftCollectionFor(name)).where('status', '==', 'dirty'));
  }
  return plan;
}

/** A count from an aggregate snapshot. Anything but a whole number is a failure. */
function countOf(snapshot) {
  const value = snapshot?.data?.()?.count;
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`count() answered ${JSON.stringify(value)}`);
  }
  return value;
}

function setPath(target, path, value) {
  let node = target;
  for (const key of path.slice(0, -1)) {
    node[key] ??= {};
    node = node[key];
  }
  node[path.at(-1)] = value;
}

/**
 * Run every aggregate and shape the answer. Throws when any aggregate fails;
 * the handler turns that into a 500 with no figures.
 *
 * @param {{ db: FirebaseFirestore.Firestore, now?: () => number }} args
 * @returns {Promise<object>}
 */
async function readEventStats({ db, now = Date.now }) {
  const plan = aggregatePlan(db);
  // One read-only transaction, so every count reads the same moment.
  // Separate queries could each see a different one: an account moving from
  // ticketed to approved between two counts was counted twice, and a funnel
  // stage could exceed its total (connector review of PR 272). A read-only
  // transaction takes no locks and never retries for contention.
  const [snapshots, unclaimed, removedSpeakers] = await db.runTransaction(
    (tx) => Promise.all([
      Promise.all(plan.map(({ query }) => tx.get(query.count()))),
      readUnclaimedTickets({ db, tx }),
      // The few removed speakers are read, not counted: a count of them by
      // status would need a composite index.
      tx.get(db.collection('users').where('removedSpeakerId', '!=', null)),
    ]),
    { readOnly: true },
  );
  const stats = { readAt: new Date(now()).toISOString() };
  // A subtracted count follows the count it comes off.
  plan.forEach(({ path, subtract }, index) => {
    const count = countOf(snapshots[index]);
    setPath(stats, path, subtract ? path.reduce((node, key) => node[key], stats) - count : count);
  });
  stats.registrations.waiting -= removedSpeakers.docs.map((doc) => doc.data())
    .filter((account) => account.role !== SITE_TEAM && account.speakerId === null
      && isWaitingRequest({ ...account, removedSpeakerId: null })).length;
  const accounts = (tickets) => new Set(tickets.filter(({ uid }) => uid).map(({ uid }) => uid)).size;
  stats.registrations.pendingClaim = accounts(unclaimed);
  stats.registrations.pendingPaidClaim = accounts(unclaimed.filter(({ paid }) => paid));
  stats.tickets.unclaimed = unclaimed.length;
  stats.tickets.unclaimedNoAccount = unclaimed.filter(({ uid }) => !uid).length;
  stats.funnel = funnelOf(stats.registrations, stats.tickets.unclaimedNoAccount);
  return stats;
}

/**
 * The registration funnel, four nested stages: the accounts and the tickets
 * whose holder has no account yet, then three stages from the account counts.
 *
 * @param {{ total: number, byStatus: Record<string, number> }} registrations
 * @param {number} holders unclaimed tickets that match no account
 * @returns {Array<{ id: string, count: number }>}
 */
function funnelOf(registrations, holders) {
  const { ticketed, approved } = registrations.byStatus;
  return [
    { id: 'people', count: registrations.total + holders },
    { id: 'accounts', count: registrations.total },
    { id: 'ticketed-or-approved', count: ticketed + approved },
    { id: 'approved', count: approved },
  ];
}

/**
 * @param {{ db: FirebaseFirestore.Firestore, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createGetEventStatsHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function getEventStats(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    // The gate runs before any aggregate: a refused caller costs one read of
    // config/bootstrap and nothing else.
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view: true });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    let stats;
    try {
      stats = await readEventStats({ db, now });
    } catch (err) {
      log.error('getEventStats aggregate failed', err);
      return internal(res, STATS_UNAVAILABLE);
    }
    res.status(200).json(stats);
  };
}

/** Deployable export: getEventStats. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }) };
  };

  const { withEventCors } = require('../core/http.cjs');

  return {
    getEventStats: onRequest({ region }, withEventCors(async (req, res) => {
      await createGetEventStatsHandler(buildDeps())(req, res);
    })),
  };
}

module.exports = {
  createGetEventStatsHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { aggregatePlan, readEventStats, countOf, funnelOf, STATS_UNAVAILABLE },
};

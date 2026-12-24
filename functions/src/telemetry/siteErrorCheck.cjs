'use strict';

/**
 * `siteErrorCheck` (issue #1658): how many errors are open on this site, for
 * the Event Runner team's page in the Console.
 *
 *   POST { resolve?: [{ route, through, from? }] }
 *     → { open, newInLastDay, rows: [{ kind, route, firstSeenAt, lastSeenAt }], resolved: [{ count, done, next? }] }
 *
 * `resolve` closes page errors (RESOLVABLE_KIND) the team asked to resolve in
 * the Console, before the counts are read: every open one with that page
 * pattern, last seen at `through` or earlier. A later one stays open, so an
 * error that happens again is never closed by a request made before it.
 * `resolved` answers each request in order. `done: false` means older errors
 * are left to look at: the next call sends the time in `next` as `from` and
 * goes on there, so each call gets further. The Console keeps who asked.
 *
 * Only the email-reconcile workflow on main may call it, with a token made for
 * this check (GitHub OIDC); the order check's token is refused. A workflow
 * is not a signed-in operator, so it closes no other error, and nothing a visitor typed or that names a
 * person leaves here: no message, address, browser, resolver or record id.
 * `route` is the page's shape (systemErrorsAdmin.cjs routeOf).
 * `rows` holds the newest ROW_LIMIT open errors; `open` counts all of them.
 */

const { ActionsTokenError, verifyActionsToken } = require('shared/githubActionsToken');
const { logAdminAction } = require('../cms/store.cjs');
const { internals: { resolveOne, toSummary } } = require('./systemErrorsAdmin.cjs');

const AUDIENCE = 'eventrunner-site-errors';
const WORKFLOW = '.github/workflows/email-reconcile.yml';
const ROW_LIMIT = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
// Every other kind names one thing a person must act on, such as a payment or
// a deletion that waits, and its message is not in this answer.
const RESOLVABLE_KIND = 'client-error';
const RESOLVE_PAGE = 200;
const RESOLVE_AT_ONCE = 20;
const MAX_REQUESTS = 50;
// The Console waits 20 seconds for the whole answer.
const RESOLVE_BUDGET_MS = 8000;
const ACTOR = Object.freeze({ uid: 'console', email: 'Event Runner team' });

/** Both counts and the rows come from one snapshot, so they cannot disagree. */
async function readOpenErrors({ db, now }) {
  // The descending order matches the (resolved, createdAt DESC) index.
  const source = db.collection('system_errors').where('resolved', '==', false).orderBy('createdAt', 'desc');
  return db.runTransaction(async (tx) => {
    const open = await tx.get(source.count());
    const recent = await tx.get(source.where('createdAt', '>=', new Date(now() - DAY_MS)).count());
    const page = await tx.get(source.limit(ROW_LIMIT));
    return {
      open: open.data().count,
      newInLastDay: recent.data().count,
      rows: page.docs.map((doc) => {
        const { kind, route, firstSeenAt, lastSeenAt } = toSummary(doc);
        return { kind, route, firstSeenAt, lastSeenAt };
      }),
    };
  }, { readOnly: true });
}

/** The well-formed requests, or null when any is not. */
function readRequests(resolve) {
  if (resolve === undefined) return [];
  const valid = Array.isArray(resolve) && resolve.length <= MAX_REQUESTS && resolve.every((request) => (
    (request?.route === null || (typeof request?.route === 'string' && request.route.length <= 200))
    && Number.isFinite(request.through) && (request.from === undefined || Number.isFinite(request.from))));
  return valid ? resolve.map(({ route, through, from = through }) => ({ route, through, from })) : null;
}

/**
 * Close the errors each request names, newest first.
 * @returns {Promise<Array<{ count: number, done: boolean, next?: number }>>}
 */
async function resolveErrors({ db, now, log }, requests) {
  if (!requests.length) return [];
  const started = now();
  const counts = requests.map(() => 0);
  // Every error created after this time was looked at, for the requests that start there or later.
  let reached = Math.max(...requests.map(({ from }) => from));
  let done = false;
  try {
    // An error is created before it is last seen, so none of a request is newer than its `through`.
    const source = db.collection('system_errors').where('resolved', '==', false).where('createdAt', '<', new Date(reached + 1))
      .orderBy('createdAt', 'desc').orderBy('__name__', 'desc');
    for (let last; !done && now() - started < RESOLVE_BUDGET_MS;) {
      const { docs } = await (last ? source.startAfter(last.data().createdAt, last.id) : source).limit(RESOLVE_PAGE).get();
      const matches = docs.flatMap((doc) => {
        const { kind, route, lastSeenAt } = toSummary(doc);
        const index = kind !== RESOLVABLE_KIND ? -1 : requests.findIndex((request) => request.route === route && lastSeenAt <= request.through);
        return index < 0 ? [] : [{ id: doc.id, index }];
      });
      for (let i = 0; i < matches.length; i += RESOLVE_AT_ONCE) {
        // Each write that started must end before the counts go to the admin log.
        const writes = await Promise.allSettled(matches.slice(i, i + RESOLVE_AT_ONCE).map(async ({ id, index }) => {
          const result = await resolveOne({ db, id, actor: ACTOR, now });
          if (result.resolved && !result.alreadyResolved) counts[index] += 1;
        }));
        const refused = writes.find(({ status }) => status === 'rejected');
        if (refused) throw refused.reason;
      }
      done = docs.length < RESOLVE_PAGE;
      last = docs.at(-1);
      if (last) reached = toSummary(last).firstSeenAt;
    }
  } catch (err) {
    log.error('siteErrorCheck resolve failed', { code: err?.code ?? null });
  }
  for (const [index, { route }] of requests.entries()) {
    if (counts[index]) {
      await logAdminAction({
        db, action: 'resolveSystemErrors', docPath: `system_errors:kind:${RESOLVABLE_KIND}`, actor: ACTOR, now, log,
        details: { route, count: counts[index] },
      });
    }
  }
  return counts.map((count, i) => ({ count, done, ...(done ? {} : { next: Math.min(reached, requests[i].from) }) }));
}

/** @param {{ db: () => FirebaseFirestore.Firestore, env?: object, fetch?: typeof globalThis.fetch, now?: () => number, log?: Console }} deps */
function siteErrorCheckHandler({ db, env = process.env, fetch = globalThis.fetch, now = Date.now, log = console }) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'POST only.' } });
      return;
    }
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization || '')?.[1];
    const repository = (env.EVENT_GITHUB_REPOSITORY || '').trim();
    try {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('EVENT_GITHUB_REPOSITORY is not set');
      await verifyActionsToken({ token, repository, fetch, now, audience: AUDIENCE, workflow: WORKFLOW, events: ['workflow_dispatch'] });
    } catch (err) {
      if (err instanceof ActionsTokenError) {
        log.warn('siteErrorCheck: refused a token', err.message);
        res.status(401).json({ error: { code: 'unauthenticated', message: 'This call needs the email-reconcile workflow token.' } });
        return;
      }
      log.error('siteErrorCheck failed', err.message);
      res.status(503).json({ error: { code: 'unavailable', message: 'Try again later.' } });
      return;
    }
    const requests = readRequests(req.body?.resolve);
    if (!requests) {
      res.status(400).json({ error: { code: 'bad-request', message: 'resolve must be a list of { route, through, from? }.' } });
      return;
    }
    let body;
    try {
      const store = db();
      const resolved = await resolveErrors({ db: store, now, log }, requests);
      body = { ...await readOpenErrors({ db: store, now }), resolved };
    } catch (err) {
      log.error('siteErrorCheck read failed', { code: err?.code ?? null });
      res.status(503).json({ error: { code: 'unavailable', message: 'Try again later.' } });
      return;
    }
    res.status(200).json(body);
  };
}

function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  return {
    siteErrorCheck: onRequest({ region }, (req, res) => siteErrorCheckHandler({
      db: () => require('../core/firestore.cjs').getDb(),
    })(req, res)),
  };
}

module.exports = {
  readOpenErrors, resolveErrors, siteErrorCheckHandler,
  get handlers() { return buildHandlers(); },
};

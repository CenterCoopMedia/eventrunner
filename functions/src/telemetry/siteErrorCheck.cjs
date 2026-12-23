'use strict';

/**
 * `siteErrorCheck` (issue #1658): how many errors are open on this site, for
 * the Event Runner team's page in the Console.
 *
 *   POST {} → { open, newInLastDay, rows: [{ kind, route, firstSeenAt, lastSeenAt }] }
 *
 * Only the email-reconcile workflow on main may call it, with a token made for
 * this check (GitHub OIDC); the order check's token is refused. A workflow
 * is not a signed-in operator, so nothing a visitor typed or that names a
 * person leaves here: no message, address, browser, resolver or record id.
 * `route` is the page's shape (systemErrorsAdmin.cjs routeOf).
 * `rows` holds the newest ROW_LIMIT open errors; `open` counts all of them.
 */

const { ActionsTokenError, verifyActionsToken } = require('shared/githubActionsToken');
const { internals: { toSummary } } = require('./systemErrorsAdmin.cjs');

const AUDIENCE = 'eventrunner-site-errors';
const WORKFLOW = '.github/workflows/email-reconcile.yml';
const ROW_LIMIT = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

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
    let body;
    try {
      body = await readOpenErrors({ db: db(), now });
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
  readOpenErrors, siteErrorCheckHandler,
  get handlers() { return buildHandlers(); },
};

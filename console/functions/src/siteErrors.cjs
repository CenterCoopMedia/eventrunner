'use strict';

/**
 * How many errors are open on each client site, for the hosting team (issue
 * #1658).
 *
 * The email-reconcile workflow calls `siteErrors` every 10 minutes with its
 * GitHub OIDC token and `siteErrorToken`, a second token for the client sites.
 * The Console asks `siteErrorCheck` on each site whose last read is
 * READ_EVERY_MS old, or older than the last "Check now", and keeps the answer
 * in `site_error_checks/<project>`: counts, error kinds and page patterns.
 *
 * A read that fails never clears a count: the last good numbers stay, with the
 * time they were read, beside the state of the failed read.
 *
 * The workflow's log is public, so the answer to it is only `attention` and a
 * time. Which site it is, and how many errors, is on the Console page.
 */

const { ActionsTokenError, verifyActionsToken } = require('shared/githubActionsToken');
const { toIso, toMillis } = require('./access.cjs');
const { requestTitle } = require('./answers.cjs');
const { ConsoleError } = require('./http.cjs');
const { clientSites } = require('./problemReports.cjs');
const { requireOperator, reviewedAnswers, siteNameOf } = require('./reviewAccess.cjs');

const AUDIENCE = 'eventrunner-site-errors-read';
const WORKFLOW = '.github/workflows/email-reconcile.yml';
const CHECKS = 'site_error_checks';
const REQUEST = ['site_error_state', 'request'];
// The workflow runs every 10 minutes, give or take; 25 makes every third run read.
const READ_EVERY_MS = 25 * 60 * 1000;
const REQUEST_AGAIN_MS = 2 * 60 * 1000;
const SITE_TIMEOUT_MS = 20 * 1000;
const KIND_RE = /^[a-z0-9-]{1,80}$/;
const ROUTE_RE = /^\/[a-z*-]*(?:\/[a-z*-]+){0,3}$/;

const count = (value) => Number.isSafeInteger(value) && value >= 0;
const time = (value) => (Number.isFinite(value) ? value : null);
const timeOr = (value, missing) => time(toMillis(value)) ?? missing;

/** The site's newest errors, one group per kind and page pattern, largest first. */
function groupRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    const kind = KIND_RE.test(row?.kind || '') ? row.kind : 'unknown';
    const route = ROUTE_RE.test(row?.route || '') ? row.route : null;
    const key = `${kind} ${route}`;
    const group = groups.get(key) || { kind, route, count: 0, lastSeenAt: null };
    group.count += 1;
    if (time(row?.lastSeenAt) !== null) group.lastSeenAt = Math.max(group.lastSeenAt ?? 0, row.lastSeenAt);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0));
}

/** One site's answer: its counts, or only the state of a read that failed. */
async function askSite({ fetch }, { projectId, region }, token) {
  try {
    const response = await fetch(`https://${region}-${projectId}.cloudfunctions.net/siteErrorCheck`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
    });
    // A site deployed before the check existed has no such function.
    if (response.status === 404) return { state: 'too-old' };
    if (!response.ok) return { state: 'no-answer' };
    const { open, newInLastDay, rows } = await response.json();
    if (!count(open) || !count(newInLastDay) || !Array.isArray(rows)) return { state: 'no-answer' };
    return { state: 'ok', open, newInLastDay, listed: rows.length, groups: groupRows(rows) };
  } catch {
    return { state: 'no-answer' };
  }
}

/**
 * A new error in the last day, a site that does not answer, or one that lost
 * the check. A site from before the check stays quiet: it only needs a deploy.
 */
const needsAttention = (check) => check.newInLastDay > 0 || check.state === 'no-answer' || (check.state === 'too-old' && Boolean(check.checkedAt));

/** Read each site that is due. @returns {Promise<{ attention: boolean, checkedAt: string }>} */
async function readSiteErrors(deps, siteErrorToken) {
  const { db, now } = deps;
  const at = now();
  const [sites, stored, request] = await Promise.all([
    clientSites(deps), db.collection(CHECKS).get(), db.collection(REQUEST[0]).doc(REQUEST[1]).get(),
  ]);
  const checks = new Map(stored.docs.map((doc) => [doc.id, doc.data()]));
  const requestedAt = timeOr(request.data()?.requestedAt, -Infinity);
  const known = new Set(sites.map((site) => site.projectId));
  await Promise.all([...checks.keys()].filter((id) => !known.has(id)).map((id) => db.collection(CHECKS).doc(id).delete()));
  const current = await Promise.all(sites.map(async (site) => {
    const before = checks.get(site.projectId);
    const triedAt = timeOr(before?.triedAt, -Infinity);
    if (at - triedAt < READ_EVERY_MS && triedAt >= requestedAt) return before;
    const answer = await askSite(deps, site, siteErrorToken);
    const check = {
      ...before, ...answer, appId: site.appId, triedAt: new Date(at), ...(answer.state === 'ok' ? { checkedAt: new Date(at) } : {}),
    };
    await db.collection(CHECKS).doc(site.projectId).set(check);
    return check;
  }));
  // The oldest try, so the time in the log is true for every site.
  const oldest = Math.min(at, ...current.map((check) => toMillis(check.triedAt)));
  return { attention: current.some(needsAttention), checkedAt: new Date(oldest).toISOString() };
}

/** The `siteErrors` HTTP function. Only the email-reconcile workflow on main may call it. */
function siteErrorsHandler(deps) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'POST only.' } });
      return;
    }
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization || '')?.[1];
    try {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(deps.repository || '')) throw new Error('CONSOLE_GITHUB_REPOSITORY is not set');
      await verifyActionsToken({
        token, repository: deps.repository, fetch: deps.fetch, now: deps.now,
        audience: AUDIENCE, workflow: WORKFLOW, events: ['workflow_dispatch'],
      });
    } catch (err) {
      if (err instanceof ActionsTokenError) {
        deps.log.warn('siteErrors: refused a token', err.message);
        res.status(401).json({ error: { code: 'unauthenticated', message: 'This call needs the email-reconcile workflow token.' } });
        return;
      }
      deps.log.error('siteErrors failed', err.message);
      res.status(503).json({ error: { code: 'unavailable', message: 'Try again later.' } });
      return;
    }
    const siteErrorToken = req.body?.siteErrorToken;
    if (typeof siteErrorToken !== 'string' || !siteErrorToken) {
      res.status(400).json({ error: { code: 'bad-request', message: 'The site token is missing.' } });
      return;
    }
    try {
      res.status(200).json(await readSiteErrors(deps, siteErrorToken));
    } catch (err) {
      deps.log.error('siteErrors read failed', err?.message);
      res.status(503).json({ error: { code: 'unavailable', message: 'Try again later.' } });
    }
  };
}

/** The Console page: every checked site, most new errors first, then most open. */
async function listSiteErrors({ db, now = Date.now }, { user }) {
  await requireOperator(db, user);
  const [stored, request] = await Promise.all([
    db.collection(CHECKS).get(), db.collection(REQUEST[0]).doc(REQUEST[1]).get(),
  ]);
  const checks = stored.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const withApp = checks.filter((check) => check.appId);
  const apps = withApp.length ? await db.getAll(...withApp.map((check) => db.collection('applications').doc(check.appId))) : [];
  const names = new Map(apps.filter((doc) => doc.exists).map((doc) => {
    const app = doc.data();
    return [doc.id, requestTitle(reviewedAnswers(app)) || siteNameOf(app)];
  }));
  const at = now();
  const requestedAt = timeOr(request.data()?.requestedAt, -Infinity);
  const sites = checks.map((check) => ({
    id: check.id,
    appId: names.has(check.appId) ? check.appId : null,
    name: names.get(check.appId) || check.id,
    state: check.state,
    triedAt: toIso(check.triedAt),
    checkedAt: toIso(check.checkedAt),
    // Two missed reads in a row: the check itself has stopped.
    late: at - toMillis(check.triedAt) > 3 * READ_EVERY_MS,
    ...(check.checkedAt ? {
      open: check.open, newInLastDay: check.newInLastDay, listed: check.listed,
      groups: check.groups.map((group) => ({ ...group, lastSeenAt: group.lastSeenAt === null ? null : new Date(group.lastSeenAt).toISOString() })),
    } : {}),
  })).sort((a, b) => (b.newInLastDay ?? 0) - (a.newInLastDay ?? 0) || (b.open ?? 0) - (a.open ?? 0) || a.name.localeCompare(b.name));
  const waiting = checks.some((check) => toMillis(check.triedAt) < requestedAt);
  return { body: { sites, waiting } };
}

/** "Check now": mark every site as due and start the workflow. A second press within two minutes starts nothing. */
async function checkSiteErrors({ db, now = Date.now, log, dispatchWorkflow }, { user }) {
  await requireOperator(db, user);
  const ref = db.collection(REQUEST[0]).doc(REQUEST[1]);
  const at = now();
  const fresh = await db.runTransaction(async (tx) => {
    if (at - timeOr((await tx.get(ref)).data()?.requestedAt, -Infinity) < REQUEST_AGAIN_MS) return false;
    tx.set(ref, { requestedAt: new Date(at) });
    return true;
  });
  if (fresh) {
    try {
      await dispatchWorkflow('emailReconcile');
    } catch (err) {
      // The sites stay marked as due, so the next scheduled run reads them.
      log.error('site errors: the check did not start', err?.message);
      throw new ConsoleError(503, 'check-not-started', 'The check did not start now. The next one runs within 10 minutes.');
    }
  }
  return { body: { requested: true } };
}

module.exports = { AUDIENCE, checkSiteErrors, listSiteErrors, readSiteErrors, siteErrorsHandler };

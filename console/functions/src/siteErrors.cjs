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
 * An operator can resolve a site's page errors from the Console. The request
 * waits in `site_error_resolves` until the workflow's next call to that site,
 * because only the workflow's token opens the site. It covers what the page
 * showed (`through`, the time of that read), so an error that came later stays
 * open and the page says that it is new.
 *
 * The workflow's log is public, so the answer to it is only `attention` and a
 * time. Which site it is, and how many errors, is on the Console page.
 */

const crypto = require('node:crypto');
const { ActionsTokenError, verifyActionsToken } = require('shared/githubActionsToken');
const { toIso, toMillis } = require('./access.cjs');
const { requestTitle } = require('./answers.cjs');
const { startEmailReconcile } = require('./emailReconcile.cjs');
const { ConsoleError } = require('./http.cjs');
const { clientSites } = require('./problemReports.cjs');
const { requireOperator, reviewedAnswers, siteNameOf } = require('./reviewAccess.cjs');

const AUDIENCE = 'eventrunner-site-errors-read';
const WORKFLOW = '.github/workflows/email-reconcile.yml';
const CHECKS = 'site_error_checks';
const RESOLVES = 'site_error_resolves';
const RESOLVABLE_KIND = 'client-error';
// The site takes this many in one call (functions/src/telemetry/siteErrorCheck.cjs).
const RESOLVES_PER_CALL = 50;
const REQUEST = ['site_error_state', 'request'];
// The workflow runs every 10 minutes, give or take; 25 makes every third run read.
const READ_EVERY_MS = 25 * 60 * 1000;
const REQUEST_AGAIN_MS = 2 * 60 * 1000;
const SITE_TIMEOUT_MS = 20 * 1000;
const KIND_RE = /^[a-z0-9-]{1,80}$/;
const PROJECT_RE = /^[a-z][a-z0-9-]{4,29}$/;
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

/** One site's answer: its counts and what it resolved, or only the state of a read that failed. */
async function askSite({ fetch }, { projectId, region }, token, resolves) {
  try {
    const response = await fetch(`https://${region}-${projectId}.cloudfunctions.net/siteErrorCheck`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
      body: JSON.stringify({ resolve: resolves.map(({ route, through, from }) => ({ route, through: toMillis(through), ...(from ? { from } : {}) })) }),
    });
    // A site deployed before the check existed has no such function.
    if (response.status === 404) return { check: { state: 'too-old' } };
    if (!response.ok) return { check: { state: 'no-answer' } };
    const { open, newInLastDay, rows, resolved } = await response.json();
    if (!count(open) || !count(newInLastDay) || !Array.isArray(rows)) return { check: { state: 'no-answer' } };
    return { check: { state: 'ok', open, newInLastDay, listed: rows.length, groups: groupRows(rows) }, resolved: Array.isArray(resolved) ? resolved : [] };
  } catch {
    return { check: { state: 'no-answer' } };
  }
}

/**
 * A new error in the last day, a site that does not answer, or one that lost
 * the check. A site from before the check stays quiet: it only needs a deploy.
 */
const needsAttention = (check) => check.newInLastDay > 0 || check.state === 'no-answer' || (check.state === 'too-old' && Boolean(check.checkedAt));

/** Keep what a site answered to one resolve request, unless a newer one took its place meanwhile. */
async function recordResolve({ db }, { ref, through }, answer, at) {
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    if (current?.state !== 'waiting' || toMillis(current.through) !== toMillis(through)) return;
    // A site from before Resolve answers with counts only. Nothing changed there, and asking again would not help.
    if (!count(answer?.count)) tx.update(ref, { state: 'refused' });
    else {
      // A site with many errors stops after a few seconds and says where the next call goes on.
      const next = answer.done === true ? { state: 'done', resolvedAt: new Date(at) } : { from: time(answer.next) };
      tx.update(ref, { count: current.count + answer.count, ...next });
    }
  });
}

/** Read each site that is due. @returns {Promise<{ attention: boolean, checkedAt: string }>} */
async function readSiteErrors(deps, siteErrorToken) {
  const { db, now } = deps;
  const at = now();
  const [sites, stored, request, asked] = await Promise.all([
    clientSites(deps), db.collection(CHECKS).get(), db.collection(REQUEST[0]).doc(REQUEST[1]).get(), db.collection(RESOLVES).get(),
  ]);
  const checks = new Map(stored.docs.map((doc) => [doc.id, doc.data()]));
  const requestedAt = timeOr(request.data()?.requestedAt, -Infinity);
  const known = new Set(sites.map((site) => site.projectId));
  await Promise.all([
    ...stored.docs.filter((doc) => !known.has(doc.id)), ...asked.docs.filter((doc) => !known.has(doc.data().project)),
  ].map((doc) => doc.ref.delete()));
  const current = await Promise.all(sites.map(async (site) => {
    const before = checks.get(site.projectId);
    const triedAt = timeOr(before?.triedAt, -Infinity);
    const resolves = asked.docs.map((doc) => ({ ...doc.data(), ref: doc.ref }))
      .filter((resolve) => resolve.project === site.projectId && resolve.state === 'waiting').slice(0, RESOLVES_PER_CALL);
    if (at - triedAt < READ_EVERY_MS && triedAt >= requestedAt && !resolves.length) return before;
    const { check: answer, resolved } = await askSite(deps, site, siteErrorToken, resolves);
    // A site that did not answer is asked again by the next run.
    if (resolved) await Promise.all(resolves.map((resolve, i) => recordResolve(deps, resolve, resolved[i], at)));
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

/** One request for each page of a site, so two people who press at once make one. */
const resolveId = (project, route) => `${project}__${crypto.createHash('sha256').update(JSON.stringify(route)).digest('hex').slice(0, 32)}`;

/** What the page says beside a group: `state` is `open`, `waiting` or `refused`. */
function resolveState(resolve, group) {
  if (!resolve) return { state: 'open' };
  if (resolve.state !== 'done') return { state: resolve.state };
  return { state: 'open', ...(group.lastSeenAt > toMillis(resolve.through) ? { cameBackAfter: toIso(resolve.through) } : {}) };
}

/** The Console page: every checked site, most new errors first, then most open. */
async function listSiteErrors({ db, now = Date.now }, { user }) {
  const { viewOnly } = await requireOperator(db, user, { view: true });
  const [stored, request, asked] = await Promise.all([
    db.collection(CHECKS).get(), db.collection(REQUEST[0]).doc(REQUEST[1]).get(), db.collection(RESOLVES).get(),
  ]);
  const resolves = new Map(asked.docs.map((doc) => [doc.id, doc.data()]));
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
      groups: check.groups.map((group) => ({
        ...group, lastSeenAt: group.lastSeenAt === null ? null : new Date(group.lastSeenAt).toISOString(),
        ...(group.kind === RESOLVABLE_KIND ? { resolve: resolveState(resolves.get(resolveId(check.id, group.route)), group) } : {}),
      })),
    } : {}),
  })).sort((a, b) => (b.newInLastDay ?? 0) - (a.newInLastDay ?? 0) || (b.open ?? 0) - (a.open ?? 0) || a.name.localeCompare(b.name));
  const waiting = checks.some((check) => toMillis(check.triedAt) < requestedAt) || [...resolves.values()].some((resolve) => resolve.state === 'waiting');
  return { body: { sites, waiting, viewOnly } };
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
      await startEmailReconcile({ db, now, dispatchWorkflow });
    } catch (err) {
      // The sites stay marked as due, so the next scheduled run reads them.
      log.error('site errors: the check did not start', err?.message);
      throw new ConsoleError(503, 'check-not-started', 'The check did not start now. The next one runs within 10 minutes.');
    }
  }
  return { body: { requested: true } };
}

/**
 * "Resolve" for one site's errors on one page. `seenAt` is the check time the
 * operator's page showed, so an old tab covers only what it showed.
 */
async function resolveSiteErrors({ db, now = Date.now, log, dispatchWorkflow }, { body, user }) {
  await requireOperator(db, user);
  const { site, route } = body;
  const through = Date.parse(body.seenAt);
  if (typeof site !== 'string' || !PROJECT_RE.test(site) || !(route === null || (typeof route === 'string' && ROUTE_RE.test(route))) || !Number.isFinite(through)) {
    throw new ConsoleError(400, 'bad-request', 'Choose the errors to resolve.');
  }
  const ref = db.collection(RESOLVES).doc(resolveId(site, route));
  const at = new Date(now());
  const added = await db.runTransaction(async (tx) => {
    const check = (await tx.get(db.collection(CHECKS).doc(site))).data();
    const current = (await tx.get(ref)).data();
    if (!check?.checkedAt || through > toMillis(check.checkedAt) || !check.groups.some((group) => group.kind === RESOLVABLE_KIND && group.route === route)) {
      throw new ConsoleError(409, 'errors-changed', 'These errors are no longer on the list. Reload the page to see what is open now.');
    }
    // The same request again, or one from an older tab.
    if (current && current.state !== 'refused' && toMillis(current.through) >= through) return false;
    tx.set(ref, { project: site, route, through: new Date(through), state: 'waiting', count: 0, by: user.uid, at });
    tx.create(db.collection('console_audit').doc(), { action: 'resolve-site-errors', project: site, route, by: user.uid, at });
    return true;
  });
  if (added) {
    // The request is stored, so when this start fails the next scheduled run carries it.
    await startEmailReconcile({ db, now, dispatchWorkflow }).catch((err) => log.error('site errors: the resolve run did not start', err?.message));
  }
  return { body: { requested: true } };
}

module.exports = { AUDIENCE, checkSiteErrors, listSiteErrors, readSiteErrors, resolveSiteErrors, siteErrorsHandler };

'use strict';

/**
 * Proves from end to end that each problem report email went out, after
 * the fact (issue #1543). The `email-reconcile.yml` workflow calls
 * `emailReconcile` every 10 minutes with its GitHub OIDC token and the
 * report issues closed since `closesSince`, the end of the last run that left
 * nothing owed. Once a day it sends every close of the last 30 days
 * (startEmailReconcile). The token must come from that workflow on `main` in
 * CONSOLE_GITHUB_REPOSITORY.
 *
 * A miss is a record older than 10 minutes whose email was not accepted:
 *   - a receipt without a sent "received" email;
 *   - a closed report issue whose receipt has no sent outcome email for
 *     that close. A receipt that expired or never existed cannot be
 *     emailed, so it is listed under `skipped`, not as a miss.
 * The workflow also sends `orderCheckToken`, an OIDC token for the
 * client sites. With it the Console asks `orderEmailCheck` on every client
 * project it knows (the projects it built and CONSOLE_REPORT_PROJECTS, the
 * same set whose reports it accepts) for paid orders without a sent
 * confirmation. Each such order is a miss, and so is a site that could not
 * be checked, so every alert takes the same route. A project listed in
 * `console_config/alerts` `skipOrderCheck` is not asked: a site that is never
 * deployed to again cannot have the check. Its problem reports still count.
 * Each miss has a stable `errorId`. Each recipient (the `agentEmails` in
 * `console_config/alerts`, or every Console operator when none is set) gets
 * one alert that names the record and the errorId. `email_reconcile_alerts/<errorId>`
 * keeps the miss and each recipient's alert MessageID. Until every recipient
 * has one it stays `pending`, and later runs retry the recipients still owed
 * an alert, even after the record leaves the two-day window. The answer
 * lists every miss, the ones alerted now and the ones still owed an alert;
 * the workflow fails on either of the last two.
 *
 * `email_reconcile_state/cursor` keeps `checkedThrough`, the end of the last
 * run that left nothing owed, and `allClosesAt`, when the last such run with
 * every close ran. Each run checks back to the earlier of `checkedThrough` and
 * two days ago, so runs GitHub never started are covered by the next one.
 * Without a cursor a run is a dry run over every receipt still kept
 * (RECEIPT_TTL_MS), so no trigger can alert before an operator has read one.
 * A run with `startFrom` (an ISO time) and no cursor creates the cursor at
 * that time and runs live from it. A wider window never repeats an alert: a
 * miss already alerted to every recipient is skipped by its errorId.
 *
 * `dryRun` finds the same misses and reports which would alert, and changes
 * nothing in the console: no alert, no alert record, no cursor. The client
 * sites' own check still runs as usual; its cursor moves only past orders
 * whose confirmation was accepted.
 */

const { ActionsTokenError, verifyActionsToken } = require('shared/githubActionsToken');
const { agentAlertEmails } = require('./applicationStatus.cjs');
const { toMillis } = require('./access.cjs');
const { clientSites } = require('./problemReports.cjs');

const AUDIENCE = 'eventrunner-email-reconcile';
const WORKFLOW = '.github/workflows/email-reconcile.yml';
const RECEIPTS = 'problem_report_receipts';
const ALERTS = 'email_reconcile_alerts';
const CURSOR = ['email_reconcile_state', 'cursor'];
const GRACE_MS = 10 * 60 * 1000;
const WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
const RECEIPT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ALL_CLOSES_EVERY_MS = 24 * 60 * 60 * 1000;
// One deadline from the start of each run, for discovery and alerts together:
// half of the function's 120 seconds, so the run always answers the workflow.
const RUN_BUDGET_MS = 60 * 1000;
const MARKER_RE = /^<!-- eventrunner-report:er_([a-f0-9]{32}) -->/;
const OUTCOMES = Object.freeze({ completed: 'fixed', not_planned: 'closed', duplicate: 'closed' });

/** Closed issues as the workflow sends them, keeping only well-formed report closes. */
function reportCloses(issues) {
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue) => {
    const id = typeof issue?.body === 'string' ? MARKER_RE.exec(issue.body)?.[1] : null;
    const outcome = OUTCOMES[issue?.reason];
    const closedAt = Date.parse(issue?.closedAt);
    if (!id || !outcome || !Number.isSafeInteger(issue.issue) || !Number.isFinite(closedAt)) return [];
    return [{ id, outcome, issue: issue.issue, closedAt }];
  });
}

/** A "change made" and a "not changing now" email are separate emails, with separate alerts. */
function outcomeErrorId(id, outcome, issue) {
  return `report-outcome:${id}:${outcome}:${issue}`;
}

/** A miss for each outcome email on this receipt attempted from `floor` to over 10 minutes ago and not sent. */
function outcomeAttempts(doc, { floor, until }, misses) {
  for (const outcome of ['fixed', 'closed']) {
    const update = doc.data().reporterUpdates?.[outcome];
    if (!update || update.state === 'sent' || !(toMillis(update.at) <= until) || toMillis(update.at) < floor) continue;
    misses.push({
      errorId: outcomeErrorId(doc.id, outcome, update.issue), email: `report outcome (${outcome})`,
      record: `${RECEIPTS}/${doc.id}`, issue: update.issue, state: update.state,
    });
  }
}

const ORDER_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SITE_TIMEOUT_MS = 20000;

/**
 * Paid orders without a sent confirmation on every known client site, and a
 * miss for each site that did not answer the check. A site that answers
 * again clears its earlier unanswered-check alert once every recipient has
 * it, so a later outage alerts again.
 */
async function orderMisses({ db, fetch, extraProjects }, orderCheckToken, dryRun = false) {
  const sites = await clientSites({ db, extraProjects });
  const recipients = await agentAlertEmails(db);
  const answers = await Promise.all(sites.map(async ({ projectId: project, region }) => {
    try {
      if (typeof orderCheckToken !== 'string' || !orderCheckToken) throw new Error('the workflow sent no order check token');
      const response = await fetch(`https://${region}-${project}.cloudfunctions.net/orderEmailCheck`, {
        method: 'POST', headers: { Authorization: `Bearer ${orderCheckToken}` }, signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { misses } = await response.json();
      if (!Array.isArray(misses)) throw new Error('the answer has no misses list');
      // An alert still owed to a recipient stays until it is delivered.
      const outage = db.collection(ALERTS).doc(`order-check:${project}`);
      const stored = (await outage.get()).data();
      const owed = stored?.pending && (!recipients.length || recipients.some((address) => !stored.sentTo?.[address]));
      if (stored && !owed && !dryRun) await outage.delete();
      return misses.filter((miss) => ORDER_RE.test(miss?.orderId || '')).map((miss) => ({
        errorId: `order-confirmation:${project}:${miss.orderId}`, email: 'ticket order confirmation',
        record: `${project}/ticket_orders/${miss.orderId}`, state: typeof miss.state === 'string' ? miss.state.slice(0, 100) : 'not sent',
      }));
    } catch (err) {
      return [{
        errorId: `order-check:${project}`, email: 'ticket order confirmation check', record: `${project}/orderEmailCheck`,
        state: `the site did not answer (${String(err?.message).slice(0, 100)})`,
      }];
    }
  }));
  return answers.flat();
}

/** The misses and skips for the receipts and closes created or closed from `since` to `until`. */
async function findMisses({ db }, closedIssues, { since, until, floor }) {
  const misses = [];
  const skipped = [];
  const recent = await db.collection(RECEIPTS)
    .where('createdAt', '>=', new Date(since)).where('createdAt', '<=', new Date(until)).get();
  for (const doc of recent.docs) {
    const received = doc.data().reporterUpdates?.received;
    if (received?.state !== 'sent') {
      misses.push({
        errorId: `report-received:${doc.id}`, email: 'report received', record: `${RECEIPTS}/${doc.id}`,
        state: received?.state || 'never attempted',
      });
    }
  }
  // An outcome email attempted and not sent is a miss even when its issue has
  // since been reopened and is no longer in the workflow's closed list.
  // Every receipt still kept: they last RECEIPT_TTL_MS. expiresAt is the TTL
  // field and has no query index (console/firestore.indexes.json).
  const kept = await db.collection(RECEIPTS).where('createdAt', '>=', new Date(until + GRACE_MS - RECEIPT_TTL_MS)).get();
  for (const doc of kept.docs) outcomeAttempts(doc, { floor, until }, misses);
  const closes = reportCloses(closedIssues).filter((close) => close.closedAt <= until && close.closedAt >= since);
  // One batched read for every close, however many the workflow sends.
  const receipts = closes.length ? await db.getAll(...closes.map((close) => db.collection(RECEIPTS).doc(close.id))) : [];
  for (const [i, close] of closes.entries()) {
    const data = receipts[i].data();
    if (!data?.reporterEmail || !(toMillis(data.expiresAt) > close.closedAt)) {
      skipped.push({ issue: close.issue, reason: 'no receipt to email' });
      continue;
    }
    const update = data.reporterUpdates?.[close.outcome];
    // A reopened issue closed again with the same outcome is covered by the first email.
    const errorId = outcomeErrorId(close.id, close.outcome, close.issue);
    if (update?.state !== 'sent' && !misses.some((miss) => miss.errorId === errorId)) {
      misses.push({
        errorId, email: `report outcome (${close.outcome})`,
        record: `${RECEIPTS}/${close.id}`, issue: close.issue, state: update?.state || 'never attempted',
      });
    }
  }
  return { misses, skipped };
}

const DIGEST_ROWS = 50;
// Firestore allows 500 writes per batch; a digest covers at most one batch of misses.
const WRITE_BATCH = 400;

/** One email listing owed misses by errorId and counts, with no reporter details. */
function missDigest(owed, later, now) {
  const counts = new Map();
  for (const { miss } of owed) counts.set(miss.email, (counts.get(miss.email) || 0) + 1);
  const fields = Object.fromEntries(owed.slice(0, DIGEST_ROWS).map(({ miss }) => [miss.errorId, `${miss.email} (${miss.state})`]));
  if (owed.length > DIGEST_ROWS) fields.more = `${owed.length - DIGEST_ROWS} more; the email-reconcile run lists every errorId`;
  return {
    kind: 'email-miss',
    title: owed.length === 1 ? '1 email did not go out' : `${owed.length} emails did not go out`,
    summary: `No accepted email ${GRACE_MS / 60000} minutes after the record: ${[...counts].map(([email, n]) => `${n} ${email}`).join(', ')}.`
      + (later ? ` ${later} more owed misses go in the next digest.` : ''),
    fields,
    deployment: 'console',
    timestamp: new Date(now()).toISOString(),
  };
}

/**
 * Sends each recipient one digest of every miss still owed to them: new
 * misses and pending misses from earlier runs, least recently tried first.
 * Every new miss is stored as pending before any digest is sent. Work stops
 * RUN_BUDGET_MS after `started`, the start of the run: a miss not yet
 * stored, or a recipient not yet sent a digest, is reported as owed, so the
 * run fails, and the next run sends it. Returns every miss, the errorIds
 * alerted now and the errorIds still owed an alert.
 */
async function alertMisses({ db, mailer, now, log }, found, started) {
  const late = () => now() - started > RUN_BUDGET_MS;
  const alerted = [];
  const unsent = [];
  const records = new Map();
  for (const doc of (await db.collection(ALERTS).where('pending', '==', true).get()).docs) records.set(doc.id, doc.data());
  const misses = new Map([...records].map(([id, record]) => [id, record.miss]));
  for (const miss of found) {
    misses.set(miss.errorId, miss);
    if (records.has(miss.errorId)) continue;
    if (late()) {
      unsent.push(miss.errorId);
      continue;
    }
    const ref = db.collection(ALERTS).doc(miss.errorId);
    const stored = (await ref.get()).data();
    if (stored && !stored.pending) continue;
    const record = { errorId: miss.errorId, miss, sentTo: {}, pending: true, triedAt: null, at: new Date(now()) };
    if (!stored) await ref.set(record);
    records.set(miss.errorId, stored || record);
  }
  const recipients = await agentAlertEmails(db);
  const order = [...records.values()].sort((a, b) => (toMillis(a.triedAt) || 0) - (toMillis(b.triedAt) || 0));
  const sentTo = new Map(order.map((record) => [record.miss.errorId, { ...record.sentTo }]));
  const sentNow = new Set();
  // One digest per recipient for what is owed to them, at most one write batch of misses per run;
  // the rest stay pending and go in the next run's digest.
  for (const to of recipients) {
    const owedAll = order.filter((item) => !sentTo.get(item.miss.errorId)[to]);
    const owed = owedAll.slice(0, WRITE_BATCH);
    if (!owed.length) continue;
    // The budget holds between recipients; the rest stays pending for the next run.
    if (late()) break;
    let messageId;
    try {
      ({ messageId } = await mailer.sendSubmissionAlert({ to, message: missDigest(owed, owedAll.length - owed.length, now) }));
    } catch (err) {
      log.error('email reconcile digest failed', owed.length, String(err?.message).replace(/\S+@\S+/g, '[address]'));
    }
    if (!messageId) continue;
    // At least once, by decision: if this write fails after Postmark accepted the digest, the run
    // fails and the next run sends the same digest again. A duplicate digest is harmless;
    // a lost alert is the harm (coordinator, Dec. 3, 2026; #1629).
    const batch = db.batch();
    for (const item of owed) {
      const id = item.miss.errorId;
      sentTo.get(id)[to] = messageId;
      sentNow.add(id);
      const pending = recipients.some((address) => !sentTo.get(id)[address]);
      batch.set(db.collection(ALERTS).doc(id), { ...item, sentTo: sentTo.get(id), pending, triedAt: new Date(now()) });
    }
    await batch.commit();
  }
  for (const record of order) {
    const id = record.miss.errorId;
    if (sentNow.has(id)) alerted.push(id);
    // No recipient at all is an alert that did not go out.
    if (recipients.length === 0 || recipients.some((address) => !sentTo.get(id)[address])) unsent.push(id);
    // The recipient list changed and everyone on it already has this alert: nothing is owed.
    else if (!sentNow.has(id)) await db.collection(ALERTS).doc(id).set({ pending: false }, { merge: true });
  }
  return { misses: [...misses.values()], alerted, unsent };
}

/**
 * The cursor: `checkedThrough` and `from`, the start an operator chose,
 * before which no run looks. Undefined before an operator has set one.
 */
async function readCursor(db) {
  const data = (await db.collection(CURSOR[0]).doc(CURSOR[1]).get()).data();
  const checkedThrough = toMillis(data?.checkedThrough);
  if (!Number.isFinite(checkedThrough)) return undefined;
  const from = toMillis(data.from);
  return { checkedThrough, from: Number.isFinite(from) ? from : -Infinity };
}

/** The start of this run's window: the earlier of the cursor and two days ago, never before `from` or the receipt TTL. */
function windowStart(cursor, started) {
  return Math.max(started - RECEIPT_TTL_MS, cursor?.from ?? -Infinity, Math.min(cursor?.checkedThrough ?? -Infinity, started - WINDOW_MS));
}

/** A `startFrom` the run can use: an ISO time within the receipt TTL and not after `until`. */
function parseStartFrom(value, started, until) {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at >= started - RECEIPT_TTL_MS && at <= until ? at : undefined;
}

/**
 * What a normal run would alert, by reading only: every miss found now that
 * is not yet alerted to every recipient, and every alert still pending from an
 * earlier run, which alertMisses retries even when the miss is no longer found.
 */
async function wouldAlert(db, found) {
  const pending = (await db.collection(ALERTS).where('pending', '==', true).get()).docs.map((doc) => doc.data().miss);
  const stored = found.length ? await db.getAll(...found.map((miss) => db.collection(ALERTS).doc(miss.errorId))) : [];
  const fresh = found.filter((miss, i) => !stored[i].exists);
  // Found now wins over a pending record's older details, as in a normal run.
  const misses = new Map([...pending, ...found].map((miss) => [miss.errorId, miss]));
  return { misses: [...misses.values()], wouldAlert: [...new Set([...pending, ...fresh].map((miss) => miss.errorId))] };
}

/** Starts the workflow. It reads every close when no run did so without a miss owed in the last day. */
async function startEmailReconcile({ db, now = Date.now, dispatchWorkflow }) {
  const { checkedThrough, allClosesAt } = (await db.collection(CURSOR[0]).doc(CURSOR[1]).get()).data() || {};
  const recent = now() - toMillis(allClosesAt) < ALL_CLOSES_EVERY_MS;
  await dispatchWorkflow('emailReconcile', recent ? new Date(toMillis(checkedThrough)).toISOString() : undefined);
}

async function reconcileEmails(deps, { closedIssues, closesSince, orderCheckToken, dryRun = false, startFrom }) {
  const started = deps.now();
  const until = started - GRACE_MS;
  let cursor = await readCursor(deps.db);
  const start = cursor === undefined && !dryRun ? parseStartFrom(startFrom, started, until) : undefined;
  if (start !== undefined) {
    await deps.db.collection(CURSOR[0]).doc(CURSOR[1]).set({ checkedThrough: new Date(start), from: new Date(start) });
    cursor = { checkedThrough: start, from: start };
  }
  const noCursor = cursor === undefined;
  const since = windowStart(cursor, started);
  const found = await findMisses(deps, closedIssues, { since, until, floor: cursor?.from ?? -Infinity });
  const all = [...found.misses, ...await orderMisses(deps, orderCheckToken, dryRun || noCursor)];
  if (dryRun || noCursor) {
    return {
      dryRun: true, ...(noCursor ? { noCursor: true } : {}), since: new Date(since).toISOString(),
      skipped: found.skipped, ...await wouldAlert(deps.db, all),
    };
  }
  const { misses, alerted, unsent } = await alertMisses(deps, all, started);
  // A miss not yet stored is owed and in unsent, so the cursor waits for it.
  if (!unsent.length) {
    await deps.db.collection(CURSOR[0]).doc(CURSOR[1])
      .set({ checkedThrough: new Date(until), ...(closesSince ? {} : { allClosesAt: new Date(started) }) }, { merge: true });
  }
  return { misses, skipped: found.skipped, alerted, unsent };
}

/** The `emailReconcile` HTTP function. Only the email-reconcile workflow may call it. */
function emailReconcileHandler(deps) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'POST only.' } });
      return;
    }
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization || '')?.[1];
    try {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(deps.repository || '')) {
        throw new Error('email reconcile: CONSOLE_GITHUB_REPOSITORY is not set');
      }
      await verifyActionsToken({
        token, repository: deps.repository, fetch: deps.fetch, now: deps.now,
        audience: AUDIENCE, workflow: WORKFLOW, events: ['schedule', 'workflow_dispatch'],
      });
    } catch (err) {
      if (err instanceof ActionsTokenError) {
        deps.log.warn('emailReconcile: refused a token', err.message);
        res.status(401).json({ error: { code: 'unauthenticated', message: 'This call needs the email-reconcile workflow token.' } });
        return;
      }
      deps.log.error('emailReconcile failed', err.message);
      res.status(503).json({ error: { code: 'unavailable', message: 'Try again later.' } });
      return;
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    res.status(200).json(await reconcileEmails(deps, {
      closedIssues: body.closedIssues, closesSince: body.closesSince, orderCheckToken: body.orderCheckToken, dryRun: body.dryRun === true, startFrom: body.startFrom,
    }));
  };
}

module.exports = { AUDIENCE, emailReconcileHandler, reconcileEmails, startEmailReconcile };

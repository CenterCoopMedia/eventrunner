'use strict';

/**
 * Proves from end to end that each problem report email went out, after
 * the fact (issue #1543). The `email-reconcile.yml` workflow calls
 * `emailReconcile` every 10 minutes with its GitHub OIDC token and the
 * report issues closed in the last two days. The token must come from that
 * workflow on `main` in CONSOLE_GITHUB_REPOSITORY.
 *
 * A miss is a record older than 10 minutes whose email was not accepted:
 *   - a receipt without a sent "received" email;
 *   - a closed report issue whose receipt has no sent outcome email for
 *     that close. A receipt that expired or never existed cannot be
 *     emailed, so it is listed under `skipped`, not as a miss.
 * Each miss has a stable `errorId`. The first time it is seen, one operator
 * alert names the record and the errorId; `email_reconcile_alerts/<errorId>`
 * records the alert's MessageID so later runs do not repeat it. The answer
 * lists every miss and which ones are new; the workflow fails when any is
 * new, or when an alert did not go out (it is tried again on the next run).
 */

const { ActionsTokenError, verifyActionsToken } = require('./githubActionsToken.cjs');
const { operatorEmails } = require('./applicationStatus.cjs');
const { toMillis } = require('./access.cjs');

const AUDIENCE = 'eventrunner-email-reconcile';
const WORKFLOW = '.github/workflows/email-reconcile.yml';
const RECEIPTS = 'problem_report_receipts';
const ALERTS = 'email_reconcile_alerts';
const GRACE_MS = 10 * 60 * 1000;
const WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
const MAX_ISSUES = 200;
const MARKER_RE = /^<!-- eventrunner-report:er_([a-f0-9]{32}) -->/;
const OUTCOMES = Object.freeze({ completed: 'fixed', not_planned: 'closed', duplicate: 'closed' });

/** Closed issues as the workflow sends them, keeping only well-formed report closes. */
function reportCloses(issues) {
  if (!Array.isArray(issues)) return [];
  return issues.slice(0, MAX_ISSUES).flatMap((issue) => {
    const id = typeof issue?.body === 'string' ? MARKER_RE.exec(issue.body)?.[1] : null;
    const outcome = OUTCOMES[issue?.reason];
    const closedAt = Date.parse(issue?.closedAt);
    if (!id || !outcome || !Number.isSafeInteger(issue.issue) || !Number.isFinite(closedAt)) return [];
    return [{ id, outcome, issue: issue.issue, closedAt }];
  });
}

/** The misses and skips for the receipts and closes in the window. */
async function findMisses({ db, now }, closedIssues) {
  const until = now() - GRACE_MS;
  const since = now() - WINDOW_MS;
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
  for (const close of reportCloses(closedIssues)) {
    if (close.closedAt > until || close.closedAt < since) continue;
    const data = (await db.collection(RECEIPTS).doc(close.id).get()).data();
    if (!data?.reporterEmail || !(toMillis(data.expiresAt) > close.closedAt)) {
      skipped.push({ issue: close.issue, reason: 'no receipt to email' });
      continue;
    }
    const update = data.reporterUpdates?.[close.outcome];
    // A reopened issue closed again with the same outcome is covered by the first email.
    if (update?.state !== 'sent') {
      misses.push({
        errorId: `report-outcome:${close.id}:${close.issue}`, email: `report outcome (${close.outcome})`,
        record: `${RECEIPTS}/${close.id}`, issue: close.issue, state: update?.state || 'never attempted',
      });
    }
  }
  return { misses, skipped };
}

/**
 * One operator alert per miss, the first time it is seen. Returns the
 * errorIds alerted now and those whose alert did not go out.
 */
async function alertNewMisses({ db, mailer, now, log, publicUrl }, misses) {
  const alerted = [];
  const unsent = [];
  const operators = await operatorEmails(db);
  for (const miss of misses) {
    const ref = db.collection(ALERTS).doc(miss.errorId);
    if ((await ref.get()).data()?.messageIds?.length) continue;
    if (operators.length === 0) {
      unsent.push(miss.errorId);
      continue;
    }
    const message = {
      kind: 'email-miss',
      title: `A ${miss.email} email did not go out`,
      summary: `No accepted ${miss.email} email ${GRACE_MS / 60000} minutes after the record. State: ${miss.state}.`,
      fields: { record: miss.record, ...(miss.issue ? { issue: miss.issue } : {}) },
      url: publicUrl ? `${publicUrl}/review/problem-reports?id=${encodeURIComponent(miss.record.split('/')[1])}` : undefined,
      errorId: miss.errorId,
      deployment: 'console',
      timestamp: new Date(now()).toISOString(),
    };
    const messageIds = [];
    for (const to of operators) {
      try {
        const { messageId } = await mailer.sendSubmissionAlert({ to, message });
        if (messageId) messageIds.push(messageId);
      } catch (err) {
        log.error('email reconcile alert failed', miss.errorId, String(err?.message).replace(/\S+@\S+/g, '[address]'));
      }
    }
    if (messageIds.length === 0) {
      unsent.push(miss.errorId);
      continue;
    }
    await ref.set({ errorId: miss.errorId, record: miss.record, messageIds, at: new Date(now()) });
    alerted.push(miss.errorId);
  }
  return { alerted, unsent };
}

async function reconcileEmails(deps, { closedIssues }) {
  const { misses, skipped } = await findMisses(deps, closedIssues);
  const { alerted, unsent } = await alertNewMisses(deps, misses);
  return { misses, skipped, alerted, unsent };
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
    res.status(200).json(await reconcileEmails(deps, { closedIssues: body.closedIssues }));
  };
}

module.exports = { AUDIENCE, emailReconcileHandler, reconcileEmails };

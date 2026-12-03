'use strict';

/**
 * The post-deploy end-to-end check of the problem report emails (issue
 * #1543). After each Console deploy, the `report-check` job in
 * deploy-console.yml signs in as the synthetic reporter on the rehearsal
 * site and sends a report through the public reportProblem endpoint with
 * the site's Origin, as a browser would. reportProblem keeps the receipt
 * (marked `synthetic`) and skips the triage service, and the receipt
 * trigger sends the real "received" email. The job then calls this
 * `reportCheck` function with its GitHub OIDC token, which must come from
 * deploy-console.yml on main:
 *   - `{ action: 'status', id }` answers each reporter email's state and
 *     Postmark MessageID on the receipt, and the operator alert's state;
 *   - `{ action: 'close', id }` sends the "change made" outcome email
 *     through the same send a closed issue uses (sendOutcomeEmail);
 *   - `{ action: 'operators' }` counts the operator addresses, all alert
 *     addresses (operators and `agentEmails`), and how many of those are on
 *     Postmark's suppression list. The synthetic alert goes to the
 *     discard address, so this is what proves a real alert can reach each
 *     operator. It answers counts only, never an address.
 * Only a receipt marked `synthetic` is answered, so the job can never read
 * or email a real reporter.
 */

const { ActionsTokenError, verifyActionsToken } = require('shared/githubActionsToken');
const { agentEmails, operatorEmails } = require('./applicationStatus.cjs');
const { HTTP_STATUS, sendOutcomeEmail } = require('./problemReportOutcome.cjs');

const AUDIENCE = 'eventrunner-report-check';
const WORKFLOW = '.github/workflows/deploy-console.yml';
const RECEIPTS = 'problem_report_receipts';
const ID_RE = /^[a-f0-9]{32}$/;

function emailState(update) {
  return update ? { state: update.state, ...(update.messageId ? { messageId: update.messageId } : {}) } : null;
}

/** The `reportCheck` HTTP function. Only deploy-console.yml on main may call it. */
function reportCheckHandler(deps) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'POST only.' } });
      return;
    }
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization || '')?.[1];
    try {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(deps.repository || '')) {
        throw new Error('report check: CONSOLE_GITHUB_REPOSITORY is not set');
      }
      await verifyActionsToken({
        token, repository: deps.repository, fetch: deps.fetch, now: deps.now,
        audience: AUDIENCE, workflow: WORKFLOW, events: ['push', 'workflow_dispatch'],
      });
    } catch (err) {
      if (err instanceof ActionsTokenError) {
        deps.log.warn('reportCheck: refused a token', err.message);
        res.status(401).json({ error: { code: 'unauthenticated', message: 'This call needs the deploy-console workflow token.' } });
        return;
      }
      deps.log.error('reportCheck failed', err.message);
      res.status(503).json({ error: { code: 'unavailable', message: 'Try again later.' } });
      return;
    }
    const { action, id } = req.body && typeof req.body === 'object' ? req.body : {};
    if (action === 'operators') {
      const operators = await operatorEmails(deps.db);
      const addresses = [...new Set([...operators, ...await agentEmails(deps.db)])];
      let suppressed = 0;
      try {
        // In parallel, so the whole answer takes one lookup's time limit (10 s), inside report-check's 20 s.
        suppressed = (await Promise.all(addresses.map((address) => deps.mailer.isSuppressed(address)))).filter(Boolean).length;
      } catch (err) {
        deps.log.error('reportCheck: the suppression lookup failed', err.message);
        res.status(503).json({ error: { code: 'unavailable', message: 'Try again later.' } });
        return;
      }
      res.status(200).json({ operators: operators.length, addresses: addresses.length, suppressed });
      return;
    }
    const receipt = typeof id === 'string' && ID_RE.test(id) ? (await deps.db.collection(RECEIPTS).doc(id).get()).data() : null;
    if (!receipt?.synthetic) {
      res.status(404).json({ error: { code: 'not-found', message: 'No synthetic receipt has this ID.' } });
      return;
    }
    if (action === 'status') {
      const updates = receipt.reporterUpdates || {};
      res.status(200).json({
        received: emailState(updates.received),
        fixed: emailState(updates.fixed),
        operatorAlert: receipt.operatorAlert ? { state: receipt.operatorAlert.state } : null,
      });
      return;
    }
    if (action === 'close') {
      const result = await sendOutcomeEmail(deps, id, { issue: 0, reason: 'completed', comment: '' });
      res.status(HTTP_STATUS[result.status]).json(result);
      return;
    }
    res.status(400).json({ error: { code: 'bad-request', message: 'The action must be status, close or operators.' } });
  };
}

module.exports = { AUDIENCE, reportCheckHandler };

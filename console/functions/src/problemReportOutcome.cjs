'use strict';

/**
 * Tells a reporter what happened to their problem report when the GitHub
 * issue filed from it closes (issue #1478).
 *
 * The triage service files the issue with the first line
 * `<!-- eventrunner-report:er_<receipt id> -->` and no reporter address.
 * The `report-outcome.yml` workflow runs on `issues: closed` and posts the
 * close here with a GitHub Actions OIDC token. The token, not the network,
 * decides who may call: it must come from that workflow on `main` in
 * CONSOLE_GITHUB_REPOSITORY, for an `issues` event. Anyone can open an
 * issue in a public repository and copy a marker, so only an issue opened
 * by an owner, member or collaborator counts.
 *
 * The receipt holds the reporter's verified address for 30 days. An expired
 * or missing receipt sends nothing. Each receipt sends at most one email per
 * outcome ('fixed' for completed, 'closed' for not planned or duplicate):
 * `reporterUpdates.<outcome>` is claimed in a transaction before the send
 * and then records `sent` or `failed`, which operators read on the receipt.
 * The close has already happened, so a failed send blocks nothing.
 *
 * The closer can add one line for the reporter in a closing comment that
 * starts `Note for the reporter:`. Nothing else from the issue reaches the
 * email.
 */

const crypto = require('node:crypto');
const { toMillis } = require('./access.cjs');

const ISSUER = 'https://token.actions.githubusercontent.com';
const JWKS_URL = `${ISSUER}/.well-known/jwks`;
const AUDIENCE = 'eventrunner-report-outcome';
const WORKFLOW = '.github/workflows/report-outcome.yml';
const RECEIPTS = 'problem_report_receipts';
const MARKER_RE = /^<!-- eventrunner-report:er_([a-f0-9]{32}) -->/;
const NOTE_RE = /^Note for the reporter:[ \t]*(.+)$/m;
const MAX_NOTE = 500;
const TRUSTED_AUTHORS = Object.freeze(['OWNER', 'MEMBER', 'COLLABORATOR']);
const OUTCOMES = Object.freeze({ completed: 'fixed', not_planned: 'closed', duplicate: 'closed' });
const SKEW_SECONDS = 60;
const TIMEOUT_MS = 10000;

class OutcomeAuthError extends Error {}

function decodePart(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * The claims of a GitHub Actions OIDC token from the report-outcome
 * workflow on main in `repository`; throws OutcomeAuthError otherwise.
 */
async function verifyActionsToken({ token, repository, fetch, now }) {
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3) throw new OutcomeAuthError('not a token');
  let header;
  let claims;
  try {
    header = decodePart(parts[0]);
    claims = decodePart(parts[1]);
  } catch {
    throw new OutcomeAuthError('unreadable token');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new OutcomeAuthError('wrong algorithm');
  let keys;
  try {
    const response = await fetch(JWKS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    ({ keys } = await response.json());
  } catch (err) {
    throw new Error(`report outcome: GitHub signing keys unavailable (${err.message})`);
  }
  const jwk = Array.isArray(keys) && keys.find((key) => key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) throw new OutcomeAuthError('unknown signing key');
  const signed = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`),
    crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  if (!signed) throw new OutcomeAuthError('bad signature');
  const seconds = Math.floor(now() / 1000);
  const expected = {
    iss: ISSUER,
    aud: AUDIENCE,
    repository,
    event_name: 'issues',
    ref: 'refs/heads/main',
    workflow_ref: `${repository}/${WORKFLOW}@refs/heads/main`,
  };
  for (const [name, value] of Object.entries(expected)) {
    if (claims[name] !== value) throw new OutcomeAuthError(`wrong ${name}`);
  }
  if (!(claims.exp > seconds - SKEW_SECONDS) || !(claims.nbf <= seconds + SKEW_SECONDS)) {
    throw new OutcomeAuthError('token out of date');
  }
  return claims;
}

/** The single line for the reporter in a closing comment, or ''. */
function reporterNote(comment) {
  const match = typeof comment === 'string' ? NOTE_RE.exec(comment) : null;
  // eslint-disable-next-line no-control-regex
  const line = match ? match[1].replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  return line.length > MAX_NOTE ? `${line.slice(0, MAX_NOTE - 1)}…` : line;
}

/**
 * Sends the outcome email for one closed issue at most once per receipt and
 * outcome. Returns `{ status }`: 'sent', 'failed', 'already', 'no-receipt'
 * or 'ignored'.
 */
async function sendReportOutcome({ db, mailer, now, log }, close) {
  const outcome = OUTCOMES[close.reason];
  const id = typeof close.body === 'string' ? MARKER_RE.exec(close.body)?.[1] : null;
  if (!outcome || !id || !TRUSTED_AUTHORS.includes(close.author) || !Number.isSafeInteger(close.issue)) {
    return { status: 'ignored' };
  }
  const ref = db.collection(RECEIPTS).doc(id);
  // The whole map is written, so one outcome's record never touches the other's.
  const record = (tx, data, update) => tx.update(ref, {
    reporterUpdates: { ...data.reporterUpdates, [outcome]: { ...data.reporterUpdates?.[outcome], ...update, at: new Date(now()) } },
  });
  const receipt = await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!data?.reporterEmail || !(toMillis(data.expiresAt) > now())) return { missing: true };
    if (data.reporterUpdates?.[outcome]) return { already: true };
    record(tx, data, { issue: close.issue, reason: close.reason, state: 'sending' });
    return data;
  });
  if (receipt.missing) return { status: 'no-receipt' };
  if (receipt.already) return { status: 'already' };
  let state = 'sent';
  try {
    await mailer.sendReportOutcome({
      to: receipt.reporterEmail,
      outcome,
      category: receipt.category,
      url: receipt.url,
      description: receipt.description,
      duplicate: close.reason === 'duplicate',
      note: reporterNote(close.comment),
    });
  } catch (err) {
    state = 'failed';
    log.error('reportOutcome: the email was not sent', id, err.message);
  }
  await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (data) record(tx, data, { state });
  });
  return { status: state };
}

/** The `reportOutcome` HTTP function. Only the report-outcome workflow may call it. */
function reportOutcomeHandler(deps) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'POST only.' } });
      return;
    }
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization || '')?.[1];
    try {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(deps.repository || '')) {
        throw new Error('report outcome: CONSOLE_GITHUB_REPOSITORY is not set');
      }
      await verifyActionsToken({ token, repository: deps.repository, fetch: deps.fetch, now: deps.now });
    } catch (err) {
      if (err instanceof OutcomeAuthError) {
        deps.log.warn('reportOutcome: refused a token', err.message);
        res.status(401).json({ error: { code: 'unauthenticated', message: 'This call needs the report-outcome workflow token.' } });
        return;
      }
      deps.log.error('reportOutcome failed', err.message);
      res.status(503).json({ error: { code: 'unavailable', message: 'Try again later.' } });
      return;
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await sendReportOutcome(deps, {
      issue: body.issue, reason: body.reason, author: body.author, body: body.body, comment: body.comment,
    });
    res.status(result.status === 'failed' ? 502 : 200).json(result);
  };
}

module.exports = { AUDIENCE, reporterNote, reportOutcomeHandler, sendReportOutcome, verifyActionsToken };

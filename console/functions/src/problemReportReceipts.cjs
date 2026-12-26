'use strict';

const { SCREENSHOT_ID_RE, screenshotRef, validScreenshotIndex, writeScreenshots } = require('shared/screenshots');
const { ConsoleError } = require('./http.cjs');
const { requireOperator } = require('./reviewAccess.cjs');
const { toIso, toMillis } = require('./access.cjs');

const RECEIPTS = 'problem_report_receipts';
const RECEIPT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISSING = 'This report or screenshot is no longer available.';

async function storeProblemReportReceipt({ db, now }, id, report, reporter, render) {
  const createdAt = new Date(now());
  const expiresAt = new Date(createdAt.getTime() + RECEIPT_TTL_MS);
  const ref = db.collection(RECEIPTS).doc(id);
  let rendering;
  return db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return false;
    rendering ??= render();
    const images = await rendering;
    tx.create(ref, {
      category: report.category,
      description: report.description,
      url: report.url,
      project: reporter.project,
      reporterEmail: reporter.email,
      createdAt,
      expiresAt,
      screenshotCount: images.length,
      ...(reporter.synthetic ? { synthetic: true } : {}),
    });
    writeScreenshots(db, tx, RECEIPTS, id, images, { expiresAt });
    return true;
  });
}

function available(data, now) {
  return data && toMillis(data.expiresAt) > now();
}

function receiptView(doc) {
  const { category, description, project, createdAt, expiresAt, url, screenshotCount } = doc.data();
  return { id: doc.id, category, description, project, createdAt: toIso(createdAt), expiresAt: toIso(expiresAt), url, screenshotCount };
}

async function getProblemReportReceipts({ db, now }, { user, body }) {
  const { viewOnly } = await requireOperator(db, user, { view: true });
  if (body.id !== undefined) {
    if (typeof body.id !== 'string' || !SCREENSHOT_ID_RE.test(body.id)) throw new ConsoleError(404, 'not-found', MISSING);
    const doc = await db.collection(RECEIPTS).doc(body.id).get();
    if (!available(doc.data(), now)) throw new ConsoleError(404, 'not-found', MISSING);
    const { reporterEmail = null, reporterUpdates = {} } = doc.data();
    const updates = Object.fromEntries(Object.entries(reporterUpdates).map(([outcome, u]) => [outcome, { ...u, at: toIso(u.at) }]));
    return { body: { receipt: { ...receiptView(doc), reporterEmail, reporterUpdates: updates }, viewOnly } };
  }
  const list = await db.collection(RECEIPTS).orderBy('createdAt', 'desc').limit(30).get();
  const receipts = list.docs.filter((doc) => available(doc.data(), now)).map(receiptView);
  return { body: { receipts, viewOnly } };
}

async function readProblemReportScreenshot({ db, now }, { user, body }) {
  await requireOperator(db, user, { view: true });
  const { id, index } = body;
  if (typeof id !== 'string' || !SCREENSHOT_ID_RE.test(id) || !validScreenshotIndex(index)) {
    throw new ConsoleError(404, 'not-found', MISSING);
  }
  const image = await db.runTransaction(async (tx) => {
    const receipt = (await tx.get(db.collection(RECEIPTS).doc(id))).data();
    if (!available(receipt, now) || !validScreenshotIndex(index, receipt.screenshotCount)) return null;
    const stored = (await tx.get(screenshotRef(db, RECEIPTS, id, index))).data();
    return available(stored, now) ? stored.image : null;
  }, { readOnly: true });
  if (!image) throw new ConsoleError(404, 'not-found', MISSING);
  return { body: { image: Buffer.from(image).toString('base64') } };
}

/**
 * Sends one email to the reporter at most once per receipt and `key`
 * ('received', 'fixed', 'closed'). `reporterUpdates.<key>` is claimed in a
 * transaction before the send and then records `sent` or `failed`, which
 * operators read on the receipt. `fields` are stored with the claim.
 * `send(receipt)` sends the email and resolves to the mailer's
 * `{ messageId }`; 'sent' also stores that ID, and a send without one is
 * 'failed'. A failed send records its `error`, is logged, and is never
 * thrown. Returns `{ status }`: 'sent' or 'already' (with `messageId`),
 * 'failed' (with `reason`, also for an earlier attempt that is not 'sent')
 * or 'no-receipt'. Only 'sent' and 'already' mean the reporter has the
 * email; callers surface any other status as a failure.
 */
async function sendReporterUpdate({ db, now, log }, id, key, fields, send) {
  const ref = db.collection(RECEIPTS).doc(id);
  // The whole map is written, so one email's record never touches another's.
  const record = (tx, data, update) => tx.update(ref, {
    reporterUpdates: { ...data.reporterUpdates, [key]: { ...data.reporterUpdates?.[key], ...update, at: new Date(now()) } },
  });
  const receipt = await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!data?.reporterEmail || !(toMillis(data.expiresAt) > now())) return { missing: true };
    if (data.reporterUpdates?.[key]) return { earlier: data.reporterUpdates[key] };
    record(tx, data, { ...fields, state: 'sending' });
    return data;
  });
  if (receipt.missing) return { status: 'no-receipt' };
  // An earlier attempt is never repeated: a lost provider answer could mean
  // it went out. Only an accepted one counts as 'already'.
  if (receipt.earlier) {
    return receipt.earlier.state === 'sent'
      ? { status: 'already', messageId: receipt.earlier.messageId }
      : { status: 'failed', reason: `an earlier attempt was not accepted (${receipt.earlier.state})` };
  }
  let result;
  try {
    const { messageId } = (await send(receipt)) || {};
    if (typeof messageId !== 'string' || !messageId) throw new Error('the mailer returned no message ID');
    result = { state: 'sent', messageId };
  } catch (err) {
    // The receipt is shown to operators; a provider error can name the address.
    const error = String(err?.message).replace(/\S+@\S+/g, '[address]').slice(0, 300);
    result = { state: 'failed', error };
    log.error(`reporter ${key} email was not sent`, id, error);
  }
  await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (data) record(tx, data, result);
  });
  return result.state === 'sent' ? { status: 'sent', messageId: result.messageId } : { status: 'failed', reason: result.error };
}

module.exports = { storeProblemReportReceipt, getProblemReportReceipts, readProblemReportScreenshot, sendReporterUpdate };

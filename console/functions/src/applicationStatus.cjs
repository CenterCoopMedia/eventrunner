'use strict';

const { requireConfirmation } = require('./confirmation.cjs');

/**
 * The client's status changes (ADR 0007): withdraw a draft
 * (withdrawApplication, Owners only), and the parts acceptAgreement shares.
 *
 * Each change appends to `history` and emails the client's Owners. The email
 * goes after the change is saved, and a failed email does not undo it: the
 * failure is logged for the operator, and the status page shows the state.
 */

const { ConsoleError } = require('./http.cjs');
const { requireOwner, validOrgId } = require('./access.cjs');
const { applicableAnswers, requestTitle } = require('./answers.cjs');
const { checkAnswers } = require('./checks.cjs');
const { takeSlotIn } = require('./rateLimit.cjs');
const { COLLECTION: SITE_NAMES, TAKEN, heldNames, releaseNames } = require('./siteNames.cjs');
const { ARCHIVED_MESSAGE, CLOSED, WITHDRAWABLE, historyEntry, readApplication } = require('./applications.cjs');
const { buildSubmissionAlert } = require('shared/operatorAlert');

const DAY_MS = 24 * 60 * 60 * 1000;
const SUBMITS_PER_DAY = 5;

function statusLink(publicUrl, orgId, appId) {
  return publicUrl ? `${publicUrl}/organizations/${orgId}/applications/${appId}` : '';
}

function reviewLink(publicUrl, appId) {
  return publicUrl ? `${publicUrl}/review/${appId}` : '';
}

async function ownerEmails(db, orgId) {
  const snap = await db.collection('organizations').doc(orgId).collection('members').where('role', '==', 'owner').get();
  return [...new Set(snap.docs.map((doc) => doc.data().email).filter(Boolean))];
}

/** A list of lowercase strings in a `console_config` document; empty when unset. */
async function configList(db, docId, field) {
  const list = (await db.collection('console_config').doc(docId).get()).data()?.[field];
  return Array.isArray(list)
    ? [...new Set(list.filter((e) => typeof e === 'string').map((e) => e.trim().toLowerCase()).filter(Boolean))] : [];
}

const operatorEmails = (db) => configList(db, 'operators', 'emails');
/** The mailboxes that take the alerts agents act on. They give no Console sign-in. */
const agentEmails = (db) => configList(db, 'alerts', 'agentEmails');

/** Who gets an alert that agents act on: the agent mailboxes, or every operator when none is set. */
async function agentAlertEmails(db) {
  const agents = await agentEmails(db);
  return agents.length ? agents : operatorEmails(db);
}

/** Send each message; log a failure and carry on. @returns {Promise<boolean>} true when all went */
async function sendAll(log, sends) {
  let allSent = true;
  for (const send of sends) {
    try {
      await send();
    } catch (err) {
      allSent = false;
      // The builder's log is public, and a mail service's error can name the recipient.
      log.error('console status email failed', String(err?.message).replace(/\S+@\S+/g, '[address]'));
    }
  }
  return allSent;
}

/** Email the Owners that the status changed. `onSent` hears each address whose email went out. */
async function notifyOwners({ db, mailer, log, publicUrl }, { orgId, appId, status, eventName, note = null, adminLink = null, onSent }) {
  const organizationName = (await db.collection('organizations').doc(orgId).get()).data().name;
  const link = statusLink(publicUrl, orgId, appId);
  const owners = await ownerEmails(db, orgId);
  return sendAll(log, owners.map((to) => async () => {
    await mailer.sendStatusChange({ to, organizationName, eventName, status, link, note, ...(adminLink ? { adminLink } : {}) });
    onSent?.(to);
  }));
}

/**
 * Started builds and confirmed billing limits go to every operator.
 * Build faults and unknown capacity go to the agent mailboxes when they are set.
 */
async function notifyOperators({ db, mailer, log, publicUrl }, {
  orgId, appId, eventName, kind = 'started', problem, site, failedStep, attempt, attempts, runUrl, skip = [], onSent,
}) {
  const org = validOrgId(orgId) ? await db.collection('organizations').doc(orgId).get() : null;
  const organizationName = org?.exists ? org.data().name : '';
  const billingNotice = kind.startsWith('billing-capacity-');
  const confirmedBillingNotice = kind === 'billing-capacity-full' || kind === 'billing-capacity-low';
  const deploymentsNotice = kind.startsWith('build-') || kind === 'site-unavailable';
  const link = billingNotice || deploymentsNotice
    ? (publicUrl ? `${publicUrl}/review/${billingNotice ? 'settings' : 'deployments'}` : '') : reviewLink(publicUrl, appId);
  const recipients = await (kind === 'started' || confirmedBillingNotice ? operatorEmails(db) : agentAlertEmails(db));
  return sendAll(log, recipients.filter((to) => !skip.includes(to)).map((to) => async () => {
    await mailer.sendOperatorNotice({
      to, organizationName, eventName, link, kind, appId, site, failedStep, attempt, attempts, runUrl, ...(problem ? { problem } : {}),
    });
    if (onSent) await onSent(to);
  }));
}

const POSTMARK_DISCARD_ADDRESS = 'test@blackhole.postmarkapp.com';

async function notifyProblemReport({ db, mailer, log, publicUrl, now = Date.now }, { id, screenshotCount, project, synthetic = false }) {
  const alert = buildSubmissionAlert({
    kind: 'problem-report', site: project, id, screenshotCount,
    link: `${publicUrl}/review/problem-reports?id=${encodeURIComponent(id)}`,
  });
  if (!alert) {
    log.error('The problem report alert is missing a valid Console address or receipt ID.');
    return false;
  }
  // The post-deploy check's own alert goes to Postmark's discard address, which
  // accepts and never delivers, so each deploy still proves the send without
  // mailing an operator. reportCheck's `operators` action checks that the
  // provider still accepts each operator address.
  const recipients = synthetic ? [POSTMARK_DISCARD_ADDRESS] : await operatorEmails(db);
  if (recipients.length === 0) {
    log.error('The problem report alert has no Console operator to go to.');
    return false;
  }
  const message = {
    ...alert,
    // The post-deploy report check's own report: the alert path is checked too, and says so.
    ...(synthetic ? { fields: { ...alert.fields, check: 'synthetic post-deploy report, no action needed' } } : {}),
    deployment: project,
    timestamp: new Date(now()).toISOString(),
  };
  return sendAll(log, recipients.map((to) => () => mailer.sendSubmissionAlert({ to, message })));
}

const INCOMPLETE = 'Some answers need attention before you continue.';

/** @throws {ConsoleError} 400 incomplete, listing the fields */
function refuseIncomplete(errors) {
  if (Object.keys(errors).length === 0) return;
  const err = new ConsoleError(400, 'incomplete', INCOMPLETE);
  err.fields = errors;
  throw err;
}

/**
 * Inside a transaction: the answers to freeze. They are checked again on
 * this copy, in case a teammate saved since, and the request must still
 * hold its web-address name.
 */
async function answersToFreeze(tx, db, appId, data, { testMode = false } = {}) {
  const answers = applicableAnswers(data.answers);
  const again = checkAnswers(answers, data.connections, { testMode });
  const siteName = answers.webAddress.name;
  const held = siteName ? await tx.get(db.collection(SITE_NAMES).doc(siteName)) : null;
  if (!again['webAddress.name'] && (!held?.exists || held.data().appId !== appId)) {
    again['webAddress.name'] = TAKEN.message;
  }
  refuseIncomplete(again);
  return answers;
}

/**
 * The limit on accepting, inside the acceptance's own transaction, so a
 * refused acceptance does not use a slot. Call it after the last read and
 * before the first write: Firestore wants every read first.
 */
function takeSubmitSlot(tx, db, user, now) {
  return takeSlotIn(tx, db, {
    key: `submit-app-${user.uid}`,
    max: SUBMITS_PER_DAY,
    windowMs: DAY_MS,
    now,
    message: 'You have sent too many requests today. Try again tomorrow.',
  });
}

async function withdrawApplication(deps, { body, user }) {
  const { db, now = Date.now, log = console } = deps;
  const { orgId, appId } = body;
  await requireOwner(db, orgId, user, 'Only an Owner can withdraw the request.');
  const refuseStatus = (status) => {
    if (CLOSED.includes(status)) throw new ConsoleError(409, 'locked', 'This request is already closed.');
    if (status === 'archived') throw new ConsoleError(409, 'locked', ARCHIVED_MESSAGE);
    if (!WITHDRAWABLE.includes(status)) {
      throw new ConsoleError(409, 'locked', 'Your site is being built, so you cannot withdraw it here.');
    }
  };
  const first = await readApplication((r) => r.get(), db, orgId, appId);
  refuseStatus(first.data.status);
  const at = new Date(now());
  const eventName = await db.runTransaction(async (tx) => {
    const { ref, data, snap } = await readApplication((r) => tx.get(r), db, orgId, appId);
    refuseStatus(data.status);
    requireConfirmation(body.expectedVersion, snap);
    const held = await heldNames(tx, db, appId);
    releaseNames(tx, db, held);
    tx.update(ref, {
      status: 'withdrawn',
      ...(data.eventMountConsent ? { eventMountConsent: null } : {}),
      updatedAt: at,
      updatedBy: user.uid,
      history: [...(Array.isArray(data.history) ? data.history : []), historyEntry('withdrawn', at, user.uid)],
    });
    return requestTitle(data.answers);
  });
  const emailed = await notifyOwners({ ...deps, log }, { orgId, appId, status: 'withdrawn', eventName });
  return { body: { status: 'withdrawn', emailed } };
}

module.exports = {
  answersToFreeze,
  notifyOperators,
  notifyProblemReport,
  agentAlertEmails,
  agentEmails,
  configList,
  operatorEmails,
  notifyOwners,
  refuseIncomplete,
  statusLink,
  takeSubmitSlot,
  withdrawApplication,
};

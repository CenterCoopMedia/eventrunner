'use strict';

/**
 * The agreement step (ADR 0007).
 *
 * `agreement_acceptances/{id}` is the signed record: { kind, version, sha256,
 * typedName, email, uid, orgId, appId, at }. It is only ever created, the
 * rules give the browser no access, and it outlives the request. The
 * request's `agreementAcceptance` is a pointer to it. Accepting starts the
 * build: no operator approves it and nothing holds it.
 *
 * `kind` is the site kind whose text was accepted (consoleSettings.cjs); a
 * record without one is a conference acceptance. No request goes back to
 * draft, so the kind cannot change once accepted. A change before that makes
 * the page's kind wrong, and the acceptance is refused until the right text
 * has been read.
 */

const { isDeepStrictEqual } = require('node:util');
const { ConsoleError } = require('./http.cjs');
const { requireMemberOrOperator, requireOwner, toIso } = require('./access.cjs');
const { requestTitle } = require('./answers.cjs');
const { addMailErrors, checkAnswers, mailAddresses } = require('./checks.cjs');
const { runStartBuild } = require('./buildDispatch.cjs');
const { historyEntry, readApplication } = require('./applications.cjs');
const { agreementKind, projectIdFor, readAgreementVersion, readSignupTerms, signupsClosed } = require('./consoleSettings.cjs');
const { answersToFreeze, notifyOperators, notifyOwners, refuseIncomplete, statusLink, takeSubmitSlot } = require('./applicationStatus.cjs');
const { capacityNoticeRef } = require('./billingCapacity.cjs');

const COLLECTION = 'agreement_acceptances';
const NAME_MIN = 2;
const NAME_MAX = 200;

/**
 * getAgreement: the text a member reads. Once accepted, the accepted
 * version, even when a newer one exists. `agreement` is null when none is
 * set, and the step then says the site is not taking sign-ups.
 */
async function getAgreement({ db }, { body, user }) {
  const { orgId, appId } = body;
  await requireMemberOrOperator(db, orgId, user);
  const { data } = await readApplication((r) => r.get(), db, orgId, appId);
  const accepted = data.agreementAcceptance || null;
  const kind = accepted ? accepted.kind || 'conference' : agreementKind(data.answers);
  const agreement = accepted
    ? await readAgreementVersion((r) => r.get(), db, accepted.version, kind)
    : (await readSignupTerms((r) => r.get(), db, kind)).agreement;
  return {
    body: {
      kind,
      agreement,
      accepted: accepted ? { version: accepted.version, name: accepted.name, legalName: accepted.legalName || null, title: accepted.title || null, email: accepted.email, at: toIso(accepted.at) } : null,
    },
  };
}

function refuseStatus(status) {
  if (status === 'draft') return;
  throw new ConsoleError(409, 'locked', 'This request already moved past the agreement.');
}

/** The signer's typed fields, in the order the form shows them. */
const SIGNER_FIELDS = Object.freeze([
  ['legalName', "Type your organization's legal name to accept the agreement."],
  ['title', 'Type your job title to accept the agreement.'],
  ['name', 'Type your full name to accept the agreement.'],
]);

/** Every missing signer field at once, so one press shows them all. */
function signer(body) {
  const typed = {};
  const fields = {};
  for (const [field, message] of SIGNER_FIELDS) {
    const text = typeof body[field] === 'string' ? body[field].trim().replace(/\s+/g, ' ') : '';
    if (text.length < NAME_MIN || text.length > NAME_MAX) fields[field] = message;
    else typed[field] = text;
  }
  const [first] = Object.keys(fields);
  if (first) {
    const err = new ConsoleError(400, `${first}-required`, fields[first]);
    err.fields = fields;
    err.field = first;
    throw err;
  }
  return typed;
}

/** Email the signer a copy. A failed email is logged and does not undo the acceptance. */
async function sendCopy({ db, mailer, log, publicUrl }, { user, orgId, appId, eventName, agreement, name, legalName, title, at }) {
  try {
    const organizationName = (await db.collection('organizations').doc(orgId).get()).data().name;
    await mailer.sendAgreementCopy({
      to: user.email,
      organizationName,
      eventName,
      title: agreement.title,
      version: agreement.version,
      body: agreement.body,
      sha256: agreement.sha256,
      typedName: name,
      legalName,
      signerTitle: title,
      acceptedAt: at.toISOString(),
      link: statusLink(publicUrl, orgId, appId),
    });
    return true;
  } catch (err) {
    log.error('console agreement copy failed', err);
    return false;
  }
}

/** One step after the commit. A failure is logged, and the next step still runs. */
async function isolated(log, what, step) {
  try {
    return await step();
  } catch (err) {
    log.error(`console acceptance: ${what} failed`, err);
    return false;
  }
}

/**
 * acceptAgreement: an Owner accepts the version the page showed. Freezes the
 * answers, writes the record and sets `approved` in one transaction, so there
 * is no state with one and not the others. The build starts first after that,
 * so a slow email can never lose it. A failed start is not an error to the
 * client: the status page shows it, and the Owners' email says it did not
 * finish rather than promise another email that would never come.
 */
async function acceptAgreement(deps, { body, user }) {
  const { db, now = Date.now, log = console, consoleTestMode: testMode = false, mailProblem } = deps;
  const { orgId, appId } = body;
  await requireOwner(db, orgId, user, 'Only an Owner can accept the agreement.');
  const first = await readApplication((r) => r.get(), db, orgId, appId);
  refuseStatus(first.data.status);
  if (body.accept !== true) throw new ConsoleError(400, 'accept-required', 'Select Accept the agreement to continue.');
  const { name, legalName, title } = signer(body);
  const firstTerms = await readSignupTerms((r) => r.get(), db, agreementKind(first.data.answers));
  if (!firstTerms.open) throw signupsClosed();
  const checked = checkAnswers(first.data.answers, first.data.connections, { testMode });
  refuseIncomplete(await addMailErrors(checked, first.data.answers, mailProblem));

  let capacity;
  let billingReadFailed = false;
  if (firstTerms.billingProjectLimit) {
    try {
      capacity = await deps.billingCapacity?.({
        billingAccount: firstTerms.billingAccount,
        billingProjectLimit: firstTerms.billingProjectLimit,
        projectId: projectIdFor(first.data.answers.webAddress.name, appId),
      });
    } catch {
      billingReadFailed = true;
      log.error('Cloud Billing project usage is unavailable. Agreement acceptance can continue.');
    }
  }

  const at = new Date(now());
  const recordRef = db.collection(COLLECTION).doc();
  const billingNoticeRef = capacityNoticeRef(db, appId);
  const { eventName, agreement, billingNotice, billingRefusal } = await db.runTransaction(async (tx) => {
    const { ref, data } = await readApplication((r) => tx.get(r), db, orgId, appId);
    refuseStatus(data.status);
    // DNS was asked about the first read, and a teammate can save another address since.
    if (!isDeepStrictEqual(mailAddresses(data.answers), mailAddresses(first.data.answers))) {
      throw new ConsoleError(409, 'answers-changed', 'A teammate changed an email address just now. Read the answers again, then accept.');
    }
    if (typeof data.signupLinkId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(data.signupLinkId) || data.legacyQuarantined === true) {
      throw new ConsoleError(409, 'signup-link-required', 'This request needs a paid signup link. Contact us to continue.');
    }
    const linkSnap = await tx.get(db.collection('signup_links').doc(data.signupLinkId));
    const link = linkSnap.exists ? linkSnap.data() : null;
    if (link?.status !== 'used' || link.appId !== appId || link.orgId !== orgId || link.usedBy !== data.createdBy) {
      throw new ConsoleError(409, 'signup-link-required', 'This request needs a paid signup link. Contact us to continue.');
    }
    const kind = agreementKind(data.answers);
    const terms = await readSignupTerms((r) => tx.get(r), db, kind);
    if (!terms.open) throw signupsClosed();
    // Each kind counts its own versions, so the same number can be another text.
    // A page from before the second text sends no kind and showed the conference one.
    if ((body.kind ?? 'conference') !== kind || terms.agreement.version !== body.version) {
      throw new ConsoleError(409, 'agreement-changed', 'The agreement changed. Read the new version, then accept it.');
    }
    const answers = await answersToFreeze(tx, db, appId, data, { testMode });
    // A check for the previous hosting settings cannot block this request.
    const sameBillingSettings = terms.billingAccount === firstTerms.billingAccount
      && terms.billingProjectLimit === firstTerms.billingProjectLimit;
    const billing = capacity?.needed && sameBillingSettings ? capacity : null;
    const remaining = billing ? billing.limit - billing.used : Infinity;
    if (terms.billingProjectLimit && remaining <= 0) {
      // Repeated submissions can retry the agreement without sending the same alert.
      const billingRefusal = `${terms.billingAccount}/${billing.limit}`;
      const alreadyNotified = (await tx.get(billingNoticeRef)).data()?.billingRefusal === billingRefusal;
      if (!alreadyNotified) tx.set(billingNoticeRef, { billingRefusal }, { merge: true });
      return { eventName: requestTitle(answers), billingRefusal, billingNotice: alreadyNotified ? null : 'billing-capacity-full' };
    }
    // Last read, first write: every refusal above has charged nothing.
    await takeSubmitSlot(tx, db, user, now);
    if (billingReadFailed && sameBillingSettings) {
      tx.set(billingNoticeRef, { agreementBillingReadFailed: true }, { merge: true });
    }
    const { version, sha256 } = terms.agreement;
    tx.create(recordRef, { kind, version, sha256, typedName: name, legalName, title, email: user.email, uid: user.uid, orgId, appId, at });
    tx.update(ref, {
      status: 'approved',
      frozen: answers,
      submittedAt: at,
      submittedBy: user.uid,
      agreementAcceptance: { id: recordRef.id, kind, version, sha256, name, legalName, title, email: user.email, at },
      buildStart: { state: 'pending', at, attemptId: recordRef.id, testMode },
      updatedAt: at,
      updatedBy: user.uid,
      history: [...(Array.isArray(data.history) ? data.history : []), historyEntry('approved', at, user.uid)],
    });
    const billingNotice = remaining <= 1 ? 'billing-capacity-low' : null;
    return { eventName: requestTitle(answers), agreement: terms.agreement, billingNotice };
  });

  const after = { ...deps, now, log };
  const sendBillingNotice = (onSent) => isolated(log, 'the billing capacity email', () => notifyOperators(after, {
    orgId, appId, eventName, kind: billingNotice, onSent,
    problem: `Cloud Billing lists ${capacity.used} linked projects. The configured limit is ${capacity.limit}.`,
  }));
  if (billingRefusal) {
    if (billingNotice) {
      let delivered = false;
      await sendBillingNotice(() => { delivered = true; });
      if (!delivered) {
        await isolated(log, 'the failed billing notice reset', () => db.runTransaction(async (tx) => {
          const marker = (await tx.get(billingNoticeRef)).data();
          if (marker?.billingRefusal === billingRefusal) tx.update(billingNoticeRef, { billingRefusal: null });
        }));
      }
    }
    throw new ConsoleError(409, 'billing-capacity', 'We saved your answers. Site setup is temporarily unavailable. Try again later.');
  }
  const buildStart = await isolated(log, 'the build start', () => runStartBuild(after, { orgId, appId, eventName, by: user.uid, attemptId: recordRef.id, testMode }));
  const buildStarted = buildStart === true;
  if (billingNotice) await sendBillingNotice();
  const told = [];
  const emailed = buildStart !== false && await isolated(log, 'the Owners email', () => notifyOwners(after, {
    orgId, appId, status: 'approved', eventName, onSent: (to) => told.push(to.trim().toLowerCase()),
  }));
  const copySent = await isolated(log, 'the copy', () => sendCopy(after, { user, orgId, appId, eventName, agreement, name, legalName, title, at }));
  // An operator who is also an Owner has just read the same news. The operator list is in lower case.
  if (buildStarted) await isolated(log, 'the operators email', () => notifyOperators(after, { orgId, appId, eventName, kind: 'started', skip: told }));
  return { body: { status: 'approved', acceptanceId: recordRef.id, copySent, emailed, buildStarted } };
}

module.exports = { COLLECTION, acceptAgreement, getAgreement };

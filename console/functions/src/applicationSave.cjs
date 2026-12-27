'use strict';

/**
 * saveApplicationStep (ADR 0007): one step's answers, saved as the
 * client types. A member saves while the request is a draft.
 *
 * Every step but the web address saves what it gets, even when a check
 * fails, so a half-typed answer is not lost; the reply carries the step's
 * errors by field. The web-address step saves only a name the request can
 * hold: it reserves `site_names/{name}` and releases the request's old
 * name in the same transaction, so two requests never hold one name.
 */

const { ConsoleError } = require('./http.cjs');
const { clientHostRef } = require('./clientHostRecords.cjs');
const { ANSWER_STEPS, MAX_DAYS, cleanStep, withDefaults } = require('./answers.cjs');
const { addMailErrors, checkAnswers, stepErrors } = require('./checks.cjs');
const { COLLECTION: SITE_NAMES, TAKEN, heldNames, releaseNames, siteAddress, siteNameProblem } = require('./siteNames.cjs');
const { readApplication, requireMember } = require('./applications.cjs');
const { agreementKind, readSignupTerms } = require('./consoleSettings.cjs');

const LOCKED = 'You accepted the agreement or closed this request, so you cannot change it now.';
const TOO_MANY_DAYS = `Add ${MAX_DAYS} days or fewer.`;

/** More days than the limit are refused, not cut short, so no day is lost without a word. */
function refuseTooManyDays(step, raw) {
  const days = raw && typeof raw === 'object' ? raw.days : null;
  if (step !== 'event' || !Array.isArray(days) || days.length <= MAX_DAYS) return;
  const err = new ConsoleError(400, 'bad-request', TOO_MANY_DAYS);
  err.fields = { 'event.days': TOO_MANY_DAYS };
  throw err;
}

/**
 * Inside the transaction: the web-address reads and writes.
 * @returns {Promise<Record<string, string>|null>} a field error, or null when the name is saved
 */
async function reserveSiteName(tx, db, { appId, orgId, name, at }) {
  const held = await heldNames(tx, db, appId);
  if (!name) {
    releaseNames(tx, db, held);
    return null;
  }
  const problem = siteNameProblem(name);
  if (problem) return { 'webAddress.name': problem.message };
  const ref = db.collection(SITE_NAMES).doc(name);
  const snap = await tx.get(ref);
  if (snap.exists && snap.data().appId !== appId) return { 'webAddress.name': TAKEN.message };
  if (!snap.exists) {
    if ((await tx.get(clientHostRef(db, siteAddress(name)))).exists) return { 'webAddress.name': TAKEN.message };
    tx.create(ref, { appId, orgId, reservedAt: at });
  }
  releaseNames(tx, db, held.filter((other) => other !== name));
  return null;
}

async function saveApplicationStep({ db, now = Date.now, consoleTestMode: testMode, mailProblem }, { body, user }) {
  const { orgId, appId, step } = body;
  if (!ANSWER_STEPS.includes(step)) throw new ConsoleError(400, 'bad-request', 'Choose a step.');
  await requireMember(db, orgId, user);
  refuseTooManyDays(step, body.answers);
  const clean = cleanStep(step, body.answers);
  const at = new Date(now());

  const outcome = await db.runTransaction(async (tx) => {
    const { ref, data } = await readApplication((r) => tx.get(r), db, orgId, appId);
    if (data.status !== 'draft') throw new ConsoleError(409, 'locked', LOCKED);
    if (step === 'webAddress') {
      const refusal = await reserveSiteName(tx, db, { appId, orgId, name: clean.name, at });
      if (refusal) return { saved: false, errors: refusal };
    }
    const answers = { ...withDefaults(data.answers), [step]: clean };
    // Each kind of site has its own agreement, so a change to it can open or close sign-ups.
    const signups = step === 'site' ? { open: (await readSignupTerms((r) => tx.get(r), db, agreementKind(answers))).open } : null;
    tx.update(ref, { answers, updatedAt: at, updatedBy: user.uid });
    const errors = checkAnswers(answers, data.connections, { testMode });
    return { saved: true, signups, errors, answers };
  });
  let { errors } = outcome;
  if (outcome.saved) {
    // Only these steps show an address. The kind of site decides which of the
    // other answers count, so a change to it returns every error.
    if (['site', 'organizer', 'email'].includes(step)) errors = await addMailErrors(errors, outcome.answers, mailProblem);
    if (step !== 'site') errors = stepErrors(errors, step);
  }

  return {
    body: {
      step,
      saved: outcome.saved,
      answers: clean,
      errors,
      ...(outcome.signups ? { signups: outcome.signups } : {}),
      updatedAt: outcome.saved ? at.toISOString() : null,
    },
  };
}

module.exports = { saveApplicationStep, LOCKED };

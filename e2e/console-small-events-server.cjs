'use strict';

// The Console's own functions on one draft, with a fake database under them.
// console-small-events.spec.js serves them to the real pages, and
// scripts/ci/e2e-code-in-process.test.cjs calls each one without a browser, so
// a function that needs something new fails on the pull request.
const { getApplication } = require('../console/functions/src/applications.cjs');
const { saveApplicationStep } = require('../console/functions/src/applicationSave.cjs');
const { getAgreement } = require('../console/functions/src/agreementAcceptance.cjs');
const { getTeam } = require('../console/functions/src/organizations.cjs');
const { emptyAnswers } = require('../console/functions/src/answers.cjs');
const { deps } = require('../console/functions/src/fakeReview.cjs');
const { ana, applicationDoc, seededDb, signupTerms } = require('../console/functions/src/testData.cjs');

const HANDLERS = { getApplication, saveApplicationStep, getAgreement, getTeam };

function smallEventsServer() {
  const db = seededDb({ ...signupTerms(),
    'applications/a1': applicationDoc({ connections: null, answers: emptyAnswers({ organizationName: 'NC Local', timezone: 'America/New_York' }) }) });
  const answer = async (action, body) => (
    await HANDLERS[action](deps(db, { connectionsAvailable: { stripe: true, eventbrite: true } }), { body, user: ana })
  ).body;
  return { db, answer };
}

module.exports = { HANDLERS, smallEventsServer };

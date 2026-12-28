'use strict';

// The browser tests run in the merge queue, not on each pull request (#2739).
// On December 27, 2026 the queue removed two pull requests for faults that need
// no browser to find (#2885). These tests find them on the pull request.

const test = require('node:test');
const assert = require('node:assert/strict');

const { smallEventsServer, HANDLERS } = require('../../e2e/console-small-events-server.cjs');
const { scheduledJobs } = require('../../e2e/scheduled-jobs.cjs');
const counts = require('../../e2e/read-counts.json');
const { ANSWER_STEPS } = require('../../console/functions/src/answers.cjs');
const { answers } = require('../../console/functions/src/fakeReview.cjs');

// firebase-functions reads the project of a function that listens to sign-ins.
process.env.GCLOUD_PROJECT ||= 'demo-e2e-code';

for (const [codebase, group] of [['functions', 'idle site job'], ['console', 'idle Console job']]) {
  test(`e2e/read-counts.json has a count for each scheduled function of ${codebase}`, () => {
    // "job, setting" is a second count of the same job.
    const counted = [...new Set(Object.keys(counts[group]).map((name) => name.split(',')[0]))];
    assert.deepEqual(counted.sort(), scheduledJobs(codebase).sort(),
      'Write the counts with: UPDATE_READ_COUNTS=1 npm run test:e2e -- read-counts');
  });
}

test('the Console functions that console-small-events.spec.js serves answer every step', async () => {
  const { answer } = smallEventsServer();
  const filled = answers({
    site: { kind: 'smallEvents' },
    organizer: { summary: 'Training for local newsrooms.', timezone: 'America/New_York', contactEmail: 'hello@nclocal.example' },
  });
  for (const step of ANSWER_STEPS) {
    const reply = await answer('saveApplicationStep', { orgId: 'o1', appId: 'a1', step, answers: filled[step] });
    assert.equal(reply.saved, true, step);
  }
  for (const action of Object.keys(HANDLERS).filter((name) => name !== 'saveApplicationStep')) {
    assert.ok(await answer(action, { orgId: 'o1', appId: 'a1' }), action);
  }
});

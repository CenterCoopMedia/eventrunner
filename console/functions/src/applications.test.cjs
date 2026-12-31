'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { CONSOLE_BUILD_PHASES } = require('shared/consoleRequest');
const { getApplication, listApplications, newApplicationData } = require('./applications.cjs');
const { NOW, ana, applicationDoc, ben, cy, ops, seededDb, signupTerms, smallEventsAnswers, zed } = require('./testData.cjs');

const deps = (db) => ({ db, now: () => NOW, mailProblem: async () => null });
const buildStepCount = CONSOLE_BUILD_PHASES.flatMap(({ steps }) => steps).length;

test('a new draft has the organization name and the browser time zone preset', () => {
  const at = new Date(NOW);
  const stored = newApplicationData({ orgId: 'o1', organizationName: 'NC Local', timezone: ' America/New_York ', uid: 'ana', at });
  assert.equal(stored.orgId, 'o1');
  assert.equal(stored.status, 'draft');
  assert.equal(stored.frozen, null);
  assert.equal(stored.review, null);
  assert.equal(stored.createdBy, 'ana');
  assert.equal(stored.updatedBy, 'ana');
  assert.equal(stored.submittedAt, null);
  assert.equal(stored.submittedBy, null);
  assert.deepEqual(stored.createdAt, at);
  assert.equal(stored.answers.organization.name, 'NC Local');
  assert.equal(stored.answers.event.timezone, 'America/New_York');
  assert.deepEqual(stored.answers.tickets, { choice: null });
  assert.deepEqual(stored.history, [{ status: 'draft', at, by: 'ana', note: null }]);
  assert.equal(newApplicationData({ orgId: 'o1', organizationName: 'NC Local', uid: 'ana', at }).answers.event.timezone, '');
});

test('a member and an operator read a request; a stranger and another organization cannot', async () => {
  const db = seededDb({ 'applications/a1': applicationDoc() });
  const forAna = (await getApplication(deps(db), { body: { orgId: 'o1', appId: 'a1' }, user: ana })).body.application;
  assert.equal(forAna.id, 'a1');
  assert.equal(forAna.status, 'draft');
  assert.equal(forAna.address, 'nclocal.eventrunner.org');
  assert.deepEqual(forAna.errors, {});
  assert.equal(forAna.ownersNeeded, 1, 'still shown, for launch');
  assert.equal(forAna.progress.team, true, 'a second Owner does not hold the setup');
  assert.equal(forAna.progress.event, true);
  assert.equal(forAna.progress.review, true);
  assert.equal(forAna.progress.agreement, false);
  assert.deepEqual(forAna.signups, { open: false }, 'nothing set: closed');
  assert.deepEqual(forAna.build, { failed: false, needsReconnect: false });
  assert.equal(forAna.canEdit, true);
  assert.equal(forAna.canAccept, true);
  assert.equal(forAna.canWithdraw, true);
  assert.equal(forAna.frozen, undefined, 'a client does not get the operator fields');
  assert.equal(forAna.review, undefined);
  assert.equal(forAna.history[0].by, undefined);

  const forBen = (await getApplication(deps(db), { body: { orgId: 'o1', appId: 'a1' }, user: ben })).body.application;
  assert.equal(forBen.canEdit, true);
  assert.equal(forBen.canAccept, false);
  assert.equal(forBen.canWithdraw, false);

  const forOps = (await getApplication(deps(db), { body: { orgId: 'o1', appId: 'a1' }, user: ops })).body.application;
  assert.equal(forOps.operator, true);
  assert.equal(forOps.canEdit, false);
  assert.equal(forOps.frozen, null);
  assert.equal(forOps.history[0].by, 'ana');

  await assert.rejects(getApplication(deps(db), { body: { orgId: 'o1', appId: 'a1' }, user: zed }), { status: 404 });
  await assert.rejects(getApplication(deps(db), { body: { orgId: 'o2', appId: 'a1' }, user: cy }), { status: 404 });
  await assert.rejects(getApplication(deps(db), { body: { orgId: 'o1', appId: 'nope' }, user: ana }), { status: 404 });
  await assert.rejects(getApplication(deps(db), { body: { orgId: 'o1', appId: 'a/b' }, user: ana }), { status: 400 });
});

test('an accepted request is locked, and tells the client who accepted', async () => {
  const db = seededDb({
    ...signupTerms(),
    'applications/a1': applicationDoc({
      status: 'approved',
      agreementAcceptance: { id: 'r1', version: 1, sha256: 'x', name: 'Ana Owner', email: 'ana@example.org', at: new Date(NOW) },
    }),
  });
  const forAna = (await getApplication(deps(db), { body: { orgId: 'o1', appId: 'a1' }, user: ana })).body.application;
  assert.equal(forAna.canEdit, false);
  assert.equal(forAna.canAccept, false);
  assert.equal(forAna.canWithdraw, false);
  assert.equal(forAna.progress.agreement, true);
  assert.deepEqual(forAna.signups, { open: true });
  assert.deepEqual(forAna.acceptance, { version: 1, name: 'Ana Owner', at: new Date(NOW).toISOString() });
});

test('a declined request shows its note, from the history or the review', async () => {
  const at = new Date(NOW);
  const db = seededDb({
    'applications/a1': applicationDoc({
      status: 'declined',
      history: [
        { status: 'draft', at, by: 'ana', note: null },
        { status: 'declined', at, by: 'ops@ccm.example', note: 'Not an event.' },
      ],
    }),
    'applications/a2': applicationDoc({
      status: 'declined',
      review: { note: 'A duplicate.', by: 'ops@ccm.example', at, settings: null },
    }),
  });
  const a1 = (await getApplication(deps(db), { body: { orgId: 'o1', appId: 'a1' }, user: ana })).body.application;
  assert.equal(a1.note, 'Not an event.');
  const a2 = (await getApplication(deps(db), { body: { orgId: 'o1', appId: 'a2' }, user: ana })).body.application;
  assert.equal(a2.note, 'A duplicate.');
});

test('a failed build says only that: never the error, the run or the step detail', async () => {
  const at = new Date(NOW);
  const failed = (failedStep) => seededDb({
    'applications/a1': applicationDoc({ status: 'building', buildStart: { state: 'started', at } }),
    'console_builds/a1': {
      state: 'failed', failedStep, needsReconnect: failedStep === 'tickets', error: 'secret-error-text', runUrl: 'https://github.example/run/1',
      steps: [{ id: failedStep, state: 'failed', detail: 'secret-step-detail' }],
    },
  });
  const read = async (db) => (await getApplication(deps(db), { body: { orgId: 'o1', appId: 'a1' }, user: ana })).body.application;

  const tickets = await read(failed('tickets'));
  assert.deepEqual(tickets.build, { failed: true, needsReconnect: true });
  assert.equal(tickets.connections.canChange, true, 'an Owner can reconnect');
  assert.equal(tickets.connections.canDisconnect, false);
  const text = JSON.stringify(tickets);
  for (const hidden of ['secret-error-text', 'secret-step-detail', 'github.example']) assert.ok(!text.includes(hidden), hidden);

  const other = await read(failed('web-address'));
  assert.deepEqual(other.build, { failed: true, needsReconnect: false, needsHelp: true });

  const forBen = (await getApplication(deps(failed('tickets')), { body: { orgId: 'o1', appId: 'a1' }, user: ben })).body.application;
  assert.equal(forBen.connections.canChange, false, 'an Editor cannot');

  const running = seededDb({
    'applications/a1': applicationDoc({ status: 'building', buildStart: { state: 'started', at } }),
    'console_builds/a1': { state: 'running' },
  });
  const quiet = await read(running);
  assert.deepEqual(quiet.build, { failed: false, needsReconnect: false, current: null, done: 0, total: buildStepCount, step: 0,
    phrase: 'Starting the build', startedAt: null, delayed: false });
  assert.equal(quiet.connections.canChange, false);
});

test('the organization list leaves platform failures with the hosting team', async () => {
  const db = seededDb({
    'applications/a1': applicationDoc({ status: 'approved', buildStart: { state: 'started', at: new Date(NOW) } }),
    'console_builds/a1': { state: 'failed', error: 'secret detail' },
  });
  const { body } = await listApplications(deps(db), { body: { orgId: 'o1' }, user: ben });
  assert.equal(body.applications[0].buildFailed, false);
  assert.ok(!JSON.stringify(body).includes('secret detail'));
});

test('a running build exposes factual client progress without operator metadata for every role', async () => {
  const startedAt = new Date(NOW - 60_000);
  const db = seededDb({
    'applications/a1': applicationDoc({ status: 'building', buildStart: { state: 'started', at: startedAt } }),
    'console_builds/a1': {
      state: 'running', startedAt, error: 'operator-only failure', runUrl: 'https://github.example/private-run',
      steps: ['project', 'firebase', 'web-address'].map((id, index) => ({
        id, label: 'operator-only label', detail: 'operator-only detail', state: index < 2 ? 'done' : 'running', at: startedAt,
      })),
    },
  });
  for (const user of [ana, ben, ops]) {
    const app = (await getApplication(deps(db), { body: { orgId: 'o1', appId: 'a1' }, user })).body.application;
    assert.deepEqual(app.build, {
      failed: false, needsReconnect: false, current: 'web-address', done: 2, total: buildStepCount, step: 3,
      phrase: 'Setting up your web address', startedAt: startedAt.toISOString(), elapsedMinutes: 1, delayed: false,
    });
    const text = JSON.stringify(app);
    for (const hidden of ['operator-only failure', 'operator-only label', 'operator-only detail', 'private-run']) assert.ok(!text.includes(hidden));
  }
});

test('listApplications lists the organization\'s own requests, newest first', async () => {
  const db = seededDb({
    'applications/a1': applicationDoc({ createdAt: new Date(NOW - 5000) }),
    'applications/a2': applicationDoc({ createdAt: new Date(NOW - 1000), status: 'withdrawn', answers: {} }),
    'applications/b1': applicationDoc({ orgId: 'o2' }),
  });
  const result = await listApplications(deps(db), { body: { orgId: 'o1' }, user: ben });
  assert.deepEqual(result.body.applications.map((a) => a.id), ['a2', 'a1']);
  assert.equal(result.body.applications[1].eventName, 'NC Local News Summit');
  assert.equal(result.body.applications[1].address, 'nclocal.eventrunner.org');
  assert.equal(result.body.applications[0].address, null);
  assert.equal(result.body.applications[1].buildFailed, false);
  const forOps = await listApplications(deps(db), { body: { orgId: 'o1' }, user: ops });
  assert.equal(forOps.body.applications.length, 2);
  await assert.rejects(listApplications(deps(db), { body: { orgId: 'o1' }, user: zed }), { status: 404 });
});

test('sign-ups for a small events request follow its own agreement', async () => {
  const terms = signupTerms();
  const { 'console_config/agreementSmallEvents': _unsaved, ...conferenceOnly } = terms;
  const request = { 'applications/a1': applicationDoc({ answers: smallEventsAnswers() }) };
  const read = async (db) => (await getApplication(deps(db), { body: { orgId: 'o1', appId: 'a1' }, user: ana })).body.application.signups;
  assert.deepEqual(await read(seededDb({ ...terms, ...request })), { open: true });
  assert.deepEqual(await read(seededDb({ ...conferenceOnly, ...request })), { open: false });
});

test('a draft shows an address that cannot receive mail; a later request asks DNS nothing', async () => {
  const read = async (status) => {
    const asked = [];
    const d = { ...deps(seededDb({ 'applications/a1': applicationDoc({ status }) })), mailProblem: async (address) => { asked.push(address); return 'cannot arrive'; } };
    const { application } = (await getApplication(d, { body: { orgId: 'o1', appId: 'a1' }, user: ana })).body;
    return { asked, application };
  };
  const draft = await read('draft');
  assert.equal(draft.application.errors['email.replyTo'], 'cannot arrive');
  assert.equal(draft.application.progress.email, false);
  assert.deepEqual((await read('launched')).asked, []);
});

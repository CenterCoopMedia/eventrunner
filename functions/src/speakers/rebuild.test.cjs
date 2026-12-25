'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createOnSpeakerWritten } = require('./projection.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const NOW = new Date('2026-12-20T12:00:00Z');
const ENV = { EVENT_SITE_PUBLISHER_JOB: 'site-publisher', EVENT_FIREBASE_PROJECT_ID: 'demo-event' };
const speaker = (more) => ({ firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', status: 'approved', ...more });

function world({ env = ENV, seed = {}, requestPublish } = {}) {
  const db = makeFakeDb({ 'speakers/rae': speaker(), 'speakers/lee': speaker({ firstName: 'Lee', slug: 'lee' }), ...seed });
  const asked = [];
  const errors = [];
  let time = NOW;
  const run = createOnSpeakerWritten({
    db, auth: {}, getBucket: () => ({ getFiles: async () => [[]] }), env, now: () => time, log: { error: (...args) => errors.push(args) },
    requestPublish: requestPublish ?? (async ({ queueId }) => { asked.push(queueId); }),
  });
  return { db, asked, errors, run: (speakerId, change) => run({ speakerId, ...change }), later: (ms) => { time = new Date(NOW.getTime() + ms); } };
}

test('a public speaker change asks the publisher for one rebuild; no public change asks for none', async () => {
  const { db, asked, run } = world();
  await run('rae');
  assert.equal(asked.length, 1);
  const row = (await db.collection('cmsPublishQueue').doc(asked[0]).get()).data();
  assert.equal(row.status, 'done');
  assert.equal(row.speakers, true);
  assert.deepEqual(row.finishedAt, NOW);
  await run('rae');
  assert.equal(asked.length, 1);
});

test('removing a public speaker asks for a rebuild', async () => {
  const { asked, run } = world({ seed: { 'speakers/rae': speaker({ status: 'removed' }), 'speakers_public/rae': { displayName: 'Rae' } } });
  await run('rae');
  assert.equal(asked.length, 1);
});

test('a hard delete, which takes the public document itself, asks for a rebuild', async () => {
  const { db, asked, run } = world();
  await db.collection('speakers').doc('rae').delete();
  await run('rae', { before: speaker(), after: null });
  assert.equal(asked.length, 1);
  assert.equal((await db.collection('cmsPublishQueue').doc(asked[0]).get()).data().speakers, true);

  // Never public, so no visitor saw it.
  await run('rae', { before: speaker({ status: 'invited' }), after: null });
  assert.equal(asked.length, 1);
});

test('a retry for a hard delete asks for no second rebuild, and a later delete does', async () => {
  const { db, asked, run, later } = world();
  await db.collection('speakers').doc('rae').delete();
  const deleted = { before: speaker(), after: null, changedAt: NOW.getTime() - 500 };
  await run('rae', deleted);
  await db.collection('cmsPublishQueue').doc(asked[0]).set({ publisher: { status: 'running' } }, { merge: true });
  later(60 * 1000);
  await run('rae', deleted);
  assert.equal(asked.length, 1);

  await db.collection('speakers').doc('lee').delete();
  await run('lee', { before: speaker(), after: null, changedAt: NOW.getTime() + 30 * 1000 });
  assert.equal(asked.length, 2);
});

test('edits in a burst share a rebuild that has not started, and never one that has', async () => {
  const { db, asked, run, later } = world();
  await run('rae');
  await run('lee');
  assert.equal(asked.length, 1);

  await db.collection('cmsPublishQueue').doc(asked[0]).set({ publisher: { status: 'running' } }, { merge: true });
  await db.collection('speakers').doc('lee').set({ bio: 'New.' }, { merge: true });
  await run('lee');
  assert.equal(asked.length, 2);

  // The second request never started: it failed, then a third grew too old.
  await db.collection('cmsPublishQueue').doc(asked[1]).set({ publisher: { invoke: { status: 'failed' } } }, { merge: true });
  later(1000);
  await db.collection('speakers').doc('lee').set({ bio: 'Newer.' }, { merge: true });
  await run('lee');
  assert.equal(asked.length, 3);
  later(11 * 60 * 1000);
  await db.collection('speakers').doc('lee').set({ bio: 'Newest.' }, { merge: true });
  await run('lee');
  assert.equal(asked.length, 4);
});

test('a site without the publisher gets no row', async () => {
  const { db, asked, run } = world({ env: {} });
  assert.deepEqual(await run('rae'), { action: 'written' });
  assert.equal(asked.length, 0);
  assert.equal((await db.collection('cmsPublishQueue').get()).docs.length, 0);
});

test('a removed speaker marks the copy on a site without the publisher, each time', async () => {
  const { db, asked, run, later } = world({
    env: {},
    seed: {
      'speakers/rae': speaker({ status: 'removed' }), 'speakers_public/rae': { displayName: 'Rae' },
      'speakers/lee': speaker({ status: 'removed' }), 'speakers_public/lee': { displayName: 'Lee' },
    },
  });
  await run('rae');
  later(1000);
  await run('lee');
  assert.equal(asked.length, 0);
  assert.equal((await db.collection('cmsPublishQueue').get()).docs.length, 2);
});

test('a rebuild that cannot be requested keeps the published speaker', async () => {
  const { db, errors, run } = world({ requestPublish: async () => { throw new Error('refused'); } });
  assert.deepEqual(await run('rae'), { action: 'written' });
  assert.equal((await db.collection('speakers_public').doc('rae').get()).exists, true);
  assert.equal(errors.length, 1);
});

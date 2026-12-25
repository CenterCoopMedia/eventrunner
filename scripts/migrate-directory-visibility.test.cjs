'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../console/functions/src/fakes.cjs');
const { migrateDirectoryVisibility } = require('./migrate-directory-visibility.cjs');

const seed = (features) => ({
  ...(features ? { 'config/features': features } : {}),
  'users/ada': { profileVisibility: 'public' },
  'users_public/ada': { displayName: 'Ada', profileVisibility: 'public' },
  'users_public/ben': { displayName: 'Ben', profileVisibility: 'private' },
  'users_public/cy': { displayName: 'Cy', profileVisibility: 'attendees_only' },
});

test('closes the public copies once while the feature is off, and keeps the person\'s own choice', async () => {
  for (const features of [null, { publicAttendeeProfiles: false }]) {
    const db = makeFakeDb(seed(features));
    assert.deepEqual(await migrateDirectoryVisibility({ db }), { profilesRewritten: 1 });
    assert.deepEqual(db.read('users_public/ada'), { displayName: 'Ada', profileVisibility: 'attendees_only' });
    assert.equal(db.read('users_public/ben').profileVisibility, 'private');
    assert.equal(db.read('users_public/cy').profileVisibility, 'attendees_only');
    assert.equal(db.read('users/ada').profileVisibility, 'public');
    assert.deepEqual(db.read('data_migrations/directory-visibility-2026-12-24').totals, { profilesRewritten: 1 });
    assert.deepEqual(await migrateDirectoryVisibility({ db }), { skipped: true });
  }
});

test('leaves public copies alone while the feature is on', async () => {
  const db = makeFakeDb(seed({ publicAttendeeProfiles: true }));
  assert.deepEqual(await migrateDirectoryVisibility({ db }), { profilesRewritten: 0 });
  assert.equal(db.read('users_public/ada').profileVisibility, 'public');
});

test('a dry run counts and writes nothing, marker included', async () => {
  const db = makeFakeDb(seed(null));
  assert.deepEqual(await migrateDirectoryVisibility({ db, dryRun: true }), { profilesRewritten: 1, dryRun: true });
  assert.deepEqual(db.writes, []);
});

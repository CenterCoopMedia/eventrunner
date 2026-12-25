'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('./fakes.cjs');
const { markTeamChange, readChange, recordTeamSync, startOwedTeamSync } = require('./teamSync.cjs');

const NOW = Date.UTC(2026, 11, 25, 12);
const HOUR = 3600000;

function setup() {
  const db = makeFakeDb({});
  const clock = { at: NOW };
  const started = [];
  const github = { down: false };
  const dispatchWorkflow = async (name) => {
    if (github.down) throw new Error('HTTP 503');
    started.push(name);
  };
  return {
    db, clock, started, github,
    tick: () => startOwedTeamSync({ db, now: () => clock.at, dispatchWorkflow }),
    change: () => db.runTransaction(async (tx) => markTeamChange(db, tx)),
    sync: async () => recordTeamSync(db, await readChange(db), new Date(clock.at)),
  };
}

test('a day without a team change starts one sync, not one for each check', async () => {
  const kit = setup();
  await kit.tick();
  assert.deepEqual(kit.started, ['teamSync'], 'the first check, with no record of a sync');
  await kit.sync();
  for (let i = 1; i < 96; i += 1) {
    kit.clock.at = NOW + i * HOUR / 4;
    await kit.tick();
  }
  assert.equal(kit.started.length, 1);
  kit.clock.at = NOW + 24 * HOUR;
  await kit.tick();
  assert.equal(kit.started.length, 2);
});

test('a change stays owed through a failed start and a failed run', async () => {
  const kit = setup();
  await kit.sync();
  await kit.change();
  kit.github.down = true;
  await assert.rejects(kit.tick(), /HTTP 503/);
  kit.github.down = false;
  await kit.tick();
  await kit.tick();
  assert.equal(kit.started.length, 2, 'the run that the first start gave did not record a sync');
  await kit.sync();
  await kit.tick();
  assert.equal(kit.started.length, 2);
});

test('a change saved while a sync runs is still owed after it', async () => {
  const kit = setup();
  await kit.change();
  const read = await readChange(kit.db);
  await kit.change();
  await recordTeamSync(kit.db, read, new Date(NOW));
  await kit.tick();
  assert.equal(kit.started.length, 1);
});

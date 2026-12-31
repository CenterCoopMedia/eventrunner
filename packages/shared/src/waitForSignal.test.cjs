'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { waitForSignal } = require('./waitForSignal.cjs');

function clock() {
  let at = 0;
  return { now: () => at, sleep: async (ms) => { at += ms; } };
}
const limitError = () => new Error('the site did not answer');

test('the wait returns the first answer, and pauses only between checks', async () => {
  const time = clock();
  const answers = [null, false, { id: 7 }];
  const answer = await waitForSignal(() => answers.shift(), { everyMs: 10, limitMs: 100, limitError, ...time });
  assert.deepEqual(answer, { id: 7 });
  assert.equal(time.now(), 20);
});

test('the last check runs at the limit', async () => {
  const time = clock();
  const answer = await waitForSignal(() => time.now() >= 25 && 'ready', { everyMs: 10, limitMs: 25, limitError, ...time });
  assert.equal(answer, 'ready');
  assert.equal(time.now(), 25);
});

test('the limit is an error, for a signal that never answers and for a check that hangs', async () => {
  await assert.rejects(waitForSignal(() => false, { everyMs: 10, limitMs: 100, limitError, ...clock() }), /did not answer/);
  let ended;
  await assert.rejects(waitForSignal((signal) => {
    ended = signal;
    return new Promise(() => {});
  }, { everyMs: 1, limitMs: 5, limitError }), /did not answer/);
  assert.equal(ended.aborted, true);
});

test('a failed check ends the wait, and a wait without a check is refused', async () => {
  await assert.rejects(waitForSignal(() => { throw new Error('denied'); }, { everyMs: 10, limitMs: 100, limitError, ...clock() }), /denied/);
  await assert.rejects(waitForSignal(undefined, { everyMs: 10, limitMs: 100, limitError }), TypeError);
});

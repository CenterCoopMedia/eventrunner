'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkConsoleVersion } = require('./check-console-version.cjs');

const COMMIT = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

function check(answers) {
  let at = 0;
  const reads = [];
  const fetch = async (url) => {
    reads.push(String(url));
    return answers.length > 1 ? answers.shift()() : answers[0]();
  };
  const run = checkConsoleVersion({
    publicUrl: 'https://console.example.org', commit: COMMIT, fetch, sleep: async (ms) => { at += ms; }, now: () => at,
  });
  return { run, reads };
}

test('the check waits for the new release to replace the old one', async () => {
  const { run, reads } = check([() => Response.json({ commit: OLD }), () => Response.json({ commit: COMMIT })]);
  await run;
  assert.deepEqual(reads, Array(2).fill('https://console.example.org/version.json'));
});

test('another commit, the HTML page or no answer fails with what the last read gave', async () => {
  const cases = [
    [() => Response.json({ commit: OLD }), new RegExp(`does not name ${COMMIT}. The last read gave: ${OLD}`)],
    [() => new Response('<!doctype html>'), /is not valid JSON/],
    [() => new Response('', { status: 503 }), /HTTP 503/],
    [() => { throw new TypeError('fetch failed'); }, /fetch failed/],
  ];
  for (const [answer, message] of cases) await assert.rejects(check([answer]).run, message);
});

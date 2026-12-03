'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../console/functions/src/fakes.cjs');
const { setConsoleAlerts } = require('./set-console-alerts.cjs');

test('only the fields that are set are written, and the answer holds counts', async () => {
  const db = makeFakeDb({ 'console_config/alerts': { skipOrderCheck: ['er-kept'] } });
  assert.deepEqual(await setConsoleAlerts({ db, env: { CONSOLE_AGENT_ALERT_EMAILS: '', CONSOLE_SKIP_ORDER_CHECK: ' , ' } }), {});
  assert.equal(db.writes.length, 0, 'unset values write nothing');
  const counts = await setConsoleAlerts({ db, env: { CONSOLE_AGENT_ALERT_EMAILS: 'a@example.org, b@example.org' } });
  assert.deepEqual(counts, { agentEmails: 2 });
  assert.deepEqual(db.read('console_config/alerts'), { skipOrderCheck: ['er-kept'], agentEmails: ['a@example.org', 'b@example.org'] });
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../console/functions/src/fakes.cjs');
const { setConsoleAlerts } = require('./set-console-alerts.cjs');

test('the agent addresses are written only when the secret is set', async () => {
  const db = makeFakeDb();
  assert.equal(await setConsoleAlerts({ db, env: { CONSOLE_AGENT_ALERT_EMAILS: ' , ' } }), 0);
  assert.equal(db.writes.length, 0, 'an unset value writes nothing');
  assert.equal(await setConsoleAlerts({ db, env: { CONSOLE_AGENT_ALERT_EMAILS: 'a@example.org, b@example.org' } }), 2);
  assert.deepEqual(db.read('console_config/alerts'), { agentEmails: ['a@example.org', 'b@example.org'] });
});

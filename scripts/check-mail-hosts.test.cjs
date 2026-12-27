'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { makeFakeDb } = require('../functions/src/cms/firestoreFake.cjs');
const { checkMailHosts } = require('./check-mail-hosts.cjs');

const ADDRESS = /@/;

function run({ sites, receives = async (address) => (address.endsWith('@web-only.example') ? 'no' : 'yes') }) {
  const lines = [];
  const seed = {};
  for (const [appId, { status = 'ready', projectId = `p-${appId}` }] of Object.entries(sites)) {
    seed[`applications/${appId}`] = { status };
    seed[`console_builds/${appId}`] = { resources: { projectId } };
  }
  const log = { log: (line) => lines.push(line), error: (line) => lines.push(line) };
  const clientDb = (projectId) => {
    const site = sites[projectId.slice(2)];
    if (site.fails) throw Object.assign(new Error('refused hello@secret.example'), { code: 7 });
    return makeFakeDb(site.docs);
  };
  return checkMailHosts({ db: makeFakeDb(seed), clientDb, receives, log }).then((code) => ({ code, lines }));
}

test('each set address of each built site is listed by name with yes or NO, never the address', async () => {
  const { code, lines } = await run({ sites: {
    a1: { docs: {
      'config/event': { sender: { email: 'hello@web-only.example', replyTo: 'x@web-only.example' }, legal: { supportEmail: 'x@example.org', conductEmail: null } },
      'config/organizer': { contactEmail: 'x@web-only.example' },
    } },
    a2: { status: 'draft', docs: { 'config/event': { sender: { replyTo: 'x@web-only.example' } } } },
  } });
  assert.equal(code, 1);
  assert.deepEqual(lines, [
    'a1 event.sender.replyTo: receives mail: NO',
    'a1 event.legal.supportEmail: receives mail: yes',
    'a1 organizer.contactEmail: receives mail: NO',
  ]);
  assert.doesNotMatch(lines.join('\n'), ADDRESS);
});

test('a site that cannot be read fails the run without its error text, and the others are still listed', async () => {
  const { code, lines } = await run({ sites: {
    a1: { fails: true },
    a2: { status: 'launched', docs: { 'config/event': { sender: { replyTo: 'x@example.org' } } } },
  } });
  assert.equal(code, 1);
  assert.deepEqual(lines, ['a1 could not be read: 7', 'a2 event.sender.replyTo: receives mail: yes']);
});

test('no DNS answer is reported as unknown and is not a problem', async () => {
  const { code, lines } = await run({ receives: async () => 'unknown', sites: { a1: { docs: { 'config/event': { sender: { replyTo: 'x@example.org' } } } } } });
  assert.equal(code, 0);
  assert.deepEqual(lines, ['a1 event.sender.replyTo: receives mail: unknown (DNS did not answer)']);
});

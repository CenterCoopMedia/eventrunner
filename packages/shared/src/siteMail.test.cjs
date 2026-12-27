'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_MAIL_RECIPIENTS, onSiteHost, validateSiteMail } = require('./siteMail.cjs');

test('an empty list is valid, because it means the Owners', () => {
  assert.deepEqual(validateSiteMail({ recipients: [] }), { ok: true, errors: [] });
});

test('people\'s own addresses are valid, up to the limit', () => {
  const people = Array.from({ length: MAX_MAIL_RECIPIENTS }, (_, n) => `person${n}@example.org`);
  assert.equal(validateSiteMail({ recipients: people }).ok, true);
  assert.match(validateSiteMail({ recipients: [...people, 'more@example.org'] }).errors.join(), /at most 10/);
});

test('a site address, a repeat, a wrong address and an unknown field are refused', () => {
  for (const [mail, reason] of [
    [{ recipients: ['Hello@Summit.EventRunner.org'] }, /address of a site/],
    [{ recipients: ['ana@example.org', 'ANA@example.org'] }, /twice/],
    [{ recipients: ['Ana <ana@example.org>'] }, /not an email address/],
    [{ recipients: [7] }, /not an email address/],
    [{ recipients: 'ana@example.org' }, /must be a list/],
    [{ recipients: [], copy: true }, /copy: unknown/],
    [null, /must be an object/],
  ]) assert.match(validateSiteMail(mail).errors.join(), reason);
});

test('only a host below the site domain is a site host', () => {
  assert.equal(onSiteHost('hello@summit.eventrunner.org'), true);
  assert.equal(onSiteHost('info@eventrunner.org'), false);
  assert.equal(onSiteHost('a@noteventrunner.org'), false);
  assert.equal(onSiteHost(undefined), false);
});

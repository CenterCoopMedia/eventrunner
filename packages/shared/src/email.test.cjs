'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinearTime } = require('../../../scripts/lib/linear-time.cjs');
const { EMAIL_ADDRESS_RE, isEmailAddress } = require('./email.cjs');

// The spelling every validator used before this module. It accepts the right
// strings but backtracks over every dot in a domain that fails to match.
const PREVIOUS_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

test('isEmailAddress accepts the usual address shapes', () => {
  for (const value of ['ada@example.org', 'a.b+tag@mail.example.co', 'x@y.z', '.@..a', 'a@b..c']) {
    assert.equal(isEmailAddress(value), true, value);
  }
});

test('isEmailAddress refuses the shapes the form checks refuse', () => {
  for (const value of ['', 'ada', 'ada@', '@example.org', 'ada@example', 'ada@.org', 'ada@example.', 'a b@example.org', 'ada@exa mple.org', 'a@b@example.org', ' ada@example.org', 'ada@example.org\n', null, undefined, 42]) {
    assert.equal(isEmailAddress(value), false, String(value));
  }
});

test('the linear spelling accepts exactly what the previous spelling accepted', () => {
  // Every string up to length 7 over the characters that decide a match.
  const alphabet = ['a', '.', '@', ' '];
  let checked = 0;
  const visit = (prefix) => {
    assert.equal(EMAIL_ADDRESS_RE.test(prefix), PREVIOUS_EMAIL_RE.test(prefix), JSON.stringify(prefix));
    checked += 1;
    if (prefix.length === 7) return;
    for (const char of alphabet) visit(prefix + char);
  };
  visit('');
  assert.ok(checked > 20000);
});

test('a long hostile value is refused in linear time', async () => {
  // The previous spelling took seconds on this input: every dot in the
  // domain was tried against every later position before the final space
  // made the match fail, which grows far faster than the input.
  for (const [make, size] of [
    [(n) => `!@!.${'!.'.repeat(n)} `, 10000],
    [(n) => `a@${'.'.repeat(n)} `, 20000],
    [(n) => `${'a'.repeat(n)}@`, 20000],
    [(n) => `a@b${'.a'.repeat(n)}@`, 10000],
  ]) {
    await assertLinearTime(make(1), make, (value) => assert.equal(isEmailAddress(value), false), size);
  }
});

test('isBareEmailAddress takes one plain address and nothing that could name another or add a header', () => {
  const { isBareEmailAddress } = require('./email.cjs');
  for (const value of ['ada@example.org', 'a.b+tag@mail.example.co']) {
    assert.equal(isBareEmailAddress(value), true, value);
  }
  for (const value of ['Ada <ada@example.org>', 'a<b@example.org', 'ada@example.org>', '"a"@example.org', 'a(b)@example.org',
    'a;b@example.org', 'a:b@example.org', 'a\\b@example.org', 'a,b@example.org', 'ada@example.org\r\nBcc: x@example.org', 'ada@example', 42]) {
    assert.equal(isBareEmailAddress(value), false, String(value));
  }
});

test('mailing addresses require visible text and refuse the setup placeholder', () => {
  const { hasMailingAddress } = require('./email.cjs');
  const decimalNbsp = `&#${160};`;
  for (const address of [null, undefined, '', ' \n ', '<p><br></p>', `<p>&nbsp;${decimalNbsp}&#xA0;</p>`, '[Replace with mailing address]', '<p>[replace address]</p>']) {
    assert.equal(hasMailingAddress(address), false, String(address));
  }
  for (const address of ['Example Org\n1 Main Street', '<p>Example Org<br>1 Main Street</p>']) {
    assert.equal(hasMailingAddress(address), true);
  }
});

test('mailing-address scanning stays linear with many unmatched opening brackets', async () => {
  const { hasMailingAddress } = require('./email.cjs');
  // Opening brackets must not cause repeated suffix scans.
  await assertLinearTime('unmatched openings', (n) => '<'.repeat(n), (openings) => {
    assert.equal(hasMailingAddress(openings), true);
    assert.equal(hasMailingAddress(`<p>${openings}</p>`), false);
  }, 20000);
});

test('normalizeEmail gives the one comparable form of an address', () => {
  const { normalizeEmail } = require('./email.cjs');
  assert.equal(normalizeEmail('  Ada.Lovelace@Example.COM \n'), 'ada.lovelace@example.com');
  for (const value of [null, undefined, 42, {}]) assert.equal(normalizeEmail(value), '');
});

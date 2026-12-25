'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { findHold, holdNumbers, isEventTime, maySendAnyway } = require('./mailHold.cjs');

const NOW = Date.parse('2026-12-25T02:00:00Z');
const asked = [];
const providerWith = (counts) => ({ async getDeliveryCounts({ fromDate }) { asked.push(fromDate); return counts; } });
const holds = async (sent, bounced, complaints) => (await findHold({
  provider: providerWith({ sent, bounced, complaints }), config: {}, now: () => NOW,
})) !== null;

test('a site is held at the limits of the email service: 10% bounced or 0.1% reported as spam', async () => {
  assert.equal(await holds(1000, 99, 0), false);
  assert.equal(await holds(1000, 100, 0), true);
  assert.equal(await holds(3001, 0, 3), false);
  assert.equal(await holds(3000, 0, 3), true);
  assert.equal(await holds(0, 0, 0), false);
});

test('a few bad addresses or one spam report do not hold a small event', async () => {
  assert.equal(await holds(8, 1, 0), false, '12.5% bounced, one address');
  assert.equal(await holds(20, 9, 0), false);
  assert.equal(await holds(20, 10, 0), true);
  assert.equal(await holds(300, 0, 1), false, '0.33% reported, one person');
  assert.equal(await holds(300, 0, 2), false);
});

test('the numbers cover 30 days, and an operator can start them later but never earlier', async () => {
  const from = async (holdCountsFrom) => {
    asked.length = 0;
    await findHold({
      provider: providerWith({ sent: 0, bounced: 0, complaints: 0 }), now: () => NOW, config: { providers: { email: { holdCountsFrom } } },
    });
    return asked[0];
  };
  assert.equal(await from(undefined), '2026-11-25');
  assert.equal(await from('2026-12-20'), '2026-12-20');
  assert.equal(await from('2026-01-01'), '2026-11-25');
  assert.equal(await from('December 20'), '2026-11-25');
  assert.equal(await from('2027-06-01'), '2026-11-25', 'a mistyped year does not turn the check off');
  // The service counts whole days, so tomorrow's date is what lifts a hold that today's mail caused.
  assert.equal(await from('2026-12-25'), '2026-12-25');
  assert.equal(await from('2026-12-26'), undefined, 'nothing is asked, so nothing is held');
});

test('no answer from the email service holds nothing, and says so in the log', async () => {
  const warnings = [];
  const provider = { async getDeliveryCounts() { throw new Error('offline'); } };
  assert.equal(await findHold({ provider, config: {}, now: () => NOW, log: { warn: (text) => warnings.push(text) } }), null);
  assert.equal(warnings.length, 1);
  assert.equal(await findHold({ provider: { name: 'console' }, config: {} }), null);
});

test('the numbers read as one sentence', () => {
  assert.equal(holdNumbers({ sent: 615, bounced: 64, complaints: 1, fromDate: '2026-11-25' }),
    'Since Nov 25, 2026, this site sent 615 emails: 64 bounced and 1 was reported as spam.');
});

test('sending anyway is for an Owner, from the day before the event through its last day on the event clock', () => {
  const event = { timezone: 'America/New_York', days: [{ date: '2027-05-14' }, { date: '2027-05-13' }] };
  assert.equal(isEventTime(event, Date.parse('2027-05-12T03:59:00Z')), false, '11:59 PM two days before');
  assert.equal(isEventTime(event, Date.parse('2027-05-12T04:00:00Z')), true);
  assert.equal(isEventTime(event, Date.parse('2027-05-15T03:59:00Z')), true);
  assert.equal(isEventTime(event, Date.parse('2027-05-15T04:00:00Z')), false);
  for (const other of [undefined, {}, { ...event, days: [] }, { ...event, timezone: 'Nowhere/Town' }]) {
    assert.equal(isEventTime(other, Date.parse('2027-05-13T14:00:00Z')), false);
  }
  const nowMs = Date.parse('2027-05-13T14:00:00Z');
  assert.equal(maySendAnyway({ tier: 'operator', config: { event }, nowMs }), true);
  assert.equal(maySendAnyway({ tier: 'staff', config: { event }, nowMs }), false);
});

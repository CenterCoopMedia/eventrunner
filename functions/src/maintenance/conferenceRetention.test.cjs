'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { countConference, formatConference } = require('./conferenceRetention.cjs');

const SITE = {
  'config/bootstrap': { adminEmails: ['owner@example.test'], staffEmails: ['Desk@example.test'] },
  'users/a': { email: 'ada@example.test', displayName: 'Ada Lin' },
  'users/b': { email: 'bo@example.test', displayName: 'Bo Reyes', speakerId: '' },
  'users/s': { email: 'cy@example.test', displayName: 'Cy Park', speakerId: 'cy-park' },
  'users/o': { email: 'Owner@example.test', displayName: 'Dee Osei' },
  'users/d': { email: 'desk@example.test', displayName: 'Eli Novak' },
  'ticket_orders/paid': { status: 'paid', purchaserEmail: 'ada@example.test', refunds: [], disputes: [{ status: 'lost' }] },
  'ticket_orders/refunding': { status: 'paid', purchaserEmail: 'bo@example.test', refunds: [{ status: 'pending' }] },
  'ticket_orders/disputed': { status: 'paid', purchaserEmail: 'cy@example.test', disputes: [{ status: 'under_review' }] },
  'ticket_orders/done': { status: 'paid', namesDeletedAt: '2027-10-21T00:00:00.000Z' },
  'tickets/1': { ticketClass: 'Student', status: 'valid', quantity: 1, firstName: 'Ada', lastName: 'Lin', email: 'ada@example.test' },
  'tickets/2': { ticketClass: 'General', status: 'valid', quantity: 3, firstName: 'Bo', email: 'bo@example.test' },
  'tickets/3': { ticketClass: 'General', status: 'refunded', quantity: 1, email: 'cy@example.test' },
  'tickets/4': { ticketClass: null, status: 'valid', quantity: 1, email: 'dee@example.test' },
};

test('the count says what goes, what stays and what waits, and changes nothing', async () => {
  const db = makeFakeDb(SITE);
  const counts = await countConference({ db });
  assert.deepEqual(counts, {
    accounts: { go: 2, staff: 2, speakers: 1 },
    orders: { go: 1, wait: 2, done: 1 },
    admissions: [
      { type: 'General', status: 'refunded', count: 1 },
      { type: 'General', status: 'valid', count: 3 },
      { type: 'No ticket type', status: 'valid', count: 1 },
      { type: 'Student', status: 'valid', count: 1 },
    ],
  });
  assert.deepEqual(db.writes, []);
});

test('the printed count holds no name and no address', async () => {
  const text = formatConference(await countConference({ db: makeFakeDb(SITE) })).join('\n');
  assert.match(text, /Accounts: 2 would go\. 2 would stay for people who run the site, and 1 for speakers\./);
  assert.match(text, /goes by the address on each profile/);
  assert.match(text, /Admissions: 6 would go/);
  assert.doesNotMatch(text, /@|Ada|Lin|Reyes|Park|Osei|Novak/);
});

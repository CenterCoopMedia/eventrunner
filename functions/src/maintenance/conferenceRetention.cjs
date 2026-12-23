'use strict';

/**
 * Attendee and order data of a conference, a year after its last day (issue
 * #675). This is the count only: it writes nothing, and nothing here deletes.
 * scripts/retention-dry-run.cjs prints it.
 *
 * It asks Firestore for the fields that decide and for no name. The account
 * address is read to tell staff from attendees, and never leaves here. It is
 * the profile's address: the sign-in address, which also protects staff from
 * the deletion, is in Firebase Authentication, and this command has only
 * Firestore.
 */

const { refusalFor } = require('../users/records.cjs');
const { isOrderSettled, SETTLED_BY } = require('../ticketing/orderNames.cjs');

/**
 * @param {{ db: object }} args
 * @returns {Promise<{ accounts: { go: number, staff: number, speakers: number },
 *   orders: { go: number, wait: number, done: number },
 *   admissions: Array<{ type: string, status: string, count: number }> }>}
 */
async function countConference({ db }) {
  const read = async (name, ...fields) => (await db.collection(name).select(...fields).get()).docs.map((doc) => doc.data());
  const [bootstrap, users, orders, tickets] = await Promise.all([
    db.collection('config').doc('bootstrap').get().then((snap) => snap.data() ?? null),
    read('users', 'email', 'speakerId'),
    read('ticket_orders', 'namesDeletedAt', ...SETTLED_BY),
    read('tickets', 'ticketClass', 'status', 'quantity'),
  ]);
  const accounts = { go: 0, staff: 0, speakers: 0 };
  for (const user of users) {
    const code = refusalFor({ bootstrap, user })?.code;
    accounts[{ 'admin-account': 'staff', 'speaker-linked': 'speakers' }[code] ?? 'go'] += 1;
  }
  const money = { go: 0, wait: 0, done: 0 };
  for (const order of orders) money[order.namesDeletedAt ? 'done' : isOrderSettled(order) ? 'go' : 'wait'] += 1;
  const admissions = new Map();
  for (const { ticketClass, status, quantity } of tickets) {
    const key = JSON.stringify([ticketClass ?? 'No ticket type', status]);
    admissions.set(key, (admissions.get(key) ?? 0) + (quantity ?? 1));
  }
  return {
    accounts,
    orders: money,
    admissions: [...admissions].map(([key, count]) => {
      const [type, status] = JSON.parse(key);
      return { type, status, count };
    }).sort((a, b) => a.type.localeCompare(b.type) || a.status.localeCompare(b.status)),
  };
}

/** The counts as lines an operator reads. */
function formatConference({ accounts, orders, admissions }) {
  return [
    '',
    'A deletion after this conference would do this with the records of today:',
    `  Accounts: ${accounts.go} would go. ${accounts.staff} would stay for people who run the site, and ${accounts.speakers} for speakers.`,
    '    This goes by the address on each profile. A person who signs in with an address on the team list stays too, whatever the profile says.',
    `  Orders: ${orders.go} would lose their names. ${orders.wait} would wait until a payment, refund or dispute is settled. ${orders.done} have no names already.`,
    `  Admissions: ${admissions.reduce((sum, { count }) => sum + count, 0)} would go, and these numbers would stay:`,
    ...admissions.map(({ type, status, count }) => `    ${type}, ${status}: ${count}`),
  ];
}

module.exports = { countConference, formatConference };

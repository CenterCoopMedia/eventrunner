'use strict';

/**
 * Who an announcement email goes to (issue #202), resolved on the server
 * from private records, never from the public directory projection and
 * never from a list the browser sends. Every bulk attendee or speaker
 * mailing resolves here: announcements, the scheduled attendee reminders
 * and their next-run counts.
 *
 * Each audience is a rule over records the server owns (#1777):
 *
 *   registered  everyone registered for this event: accounts with
 *               registrationStatus 'approved' or 'ticketed', and every
 *               valid ticket, claimed or not, with or without an account.
 *   approved    accounts with registrationStatus 'approved' only.
 *   speakers    accounts linked to a speaker record (speakerId set), and
 *               every speaker record that is published ('approved') or
 *               linked ('accepted'), with or without an account.
 *   subscribers the event email list (#2212, events/subscribers.cjs): people
 *               who confirmed. Only while the site has the list turned on.
 *   day:<id>    every valid ticket for that event day only (#2454), claimed
 *               or not. A ticket for the whole event is not in it. Listed
 *               once a day ticket is sold.
 *
 * A claimed ticket and a linked speaker record go to their account's
 * address, so one person gets one copy when the ticket or the record names
 * another address. Addresses are compared trimmed and lowercased, and each
 * address gets one copy, however many accounts, tickets and speaker records
 * share it.
 *
 * An Owner's or an Editor's account (role 'site_team', issue #1850) runs
 * the site and is not an attendee, so it is in neither attendee audience,
 * the same rule the event figures and the Attendees page apply (#2000),
 * and a ticket at its address does not add it. A site team account linked
 * to a speaker record is still in `speakers`, and one that joined the event
 * email list is still in `subscribers`.
 *
 * A revoked account is never in an audience, nor is its address through a
 * ticket or a speaker record. An entry with no usable address is left out
 * and counted. Every address with a suppression record (an unsubscribe) is
 * left out and counted, wherever the address came from, so the count the
 * composer confirms is the count that is sent. Account creation alone is
 * not in any audience: a pending account has not registered.
 *
 * Language: the account's saved language, else the language the ticket's
 * order was placed in or the list was joined in, else the language of the
 * account's first sign-in, else the event default.
 */

const { SUBSCRIBERS, normalizeEmail, suppressionIdFor, readSuppressedIds, internals: suppressionInternals } = require('./suppression.cjs');
const { ticketDayNames } = require('shared/ticketDays');
const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
const { SITE_TEAM } = require('../users/lifecycle.cjs');

const { EMAIL_RE } = suppressionInternals;

const TICKETS = 'tickets';
const ORDERS = 'ticket_orders';
const SPEAKERS = 'speakers';
/** Speaker records in the audience: published, or linked to an account. */
const SPEAKER_STATUSES = Object.freeze(['approved', 'accepted']);

/** The most recipients one send may freeze on its record. */
const MAX_AUDIENCE = 5000;

const AUDIENCES = Object.freeze({
  registered: Object.freeze({
    label: 'Registered attendees',
    description: 'Approved attendees and every valid ticket holder, with or without an account. Owner and Editor accounts are left out.',
    empty: 'Nobody is approved or holds a valid ticket yet. Approve people on the Attendees page, or choose another audience.',
    statuses: Object.freeze(['approved', 'ticketed']),
    tickets: true,
  }),
  approved: Object.freeze({
    label: 'Approved attendees',
    description: 'Accounts with approved attendee access. Owner and Editor accounts are left out.',
    empty: 'Nobody is approved yet. Approve people on the Attendees page, or choose another audience.',
    statuses: Object.freeze(['approved']),
  }),
  speakers: Object.freeze({
    label: 'Speakers',
    description: 'Published speakers and speakers linked to an account.',
    empty: 'No speaker is published or linked to an account yet. Add speakers on the Speakers page, or choose another audience.',
    speakers: true,
  }),
  subscribers: Object.freeze({
    label: 'Event email list',
    description: 'People who asked for event emails on your site and confirmed their address.',
    empty: 'Nobody has confirmed their address for event emails yet. Choose another audience.',
    subscribers: true,
  }),
});

/** A site with small events has the event email list, while its switch is on, and no attendees or speakers. */
const isOffered = (rule, features) => (features?.events === true ? Boolean(rule.subscribers) && features.eventEmails === true : !rule.subscribers);

/** The live switches, not the copy that getEventConfig keeps for some minutes, so turning the list off stops it at once. */
const readFeatures = async (db) => (await db.collection('config').doc('features').get()).data();

/** Refuse the event email list on a site where it is off. */
async function requireListOn({ db, audience }) {
  const rule = await audienceRule(db, audience);
  if (rule.subscribers && !isOffered(rule, await readFeatures(db))) {
    throw new AudienceError('audience-off', 'audience: Event emails is off in Features on this site');
  }
}

const DAY = 'day:';

/** The event days as saved now, so an email about a moved day names the new date at once. */
const readDays = async (db) => {
  const days = (await db.collection('config').doc('event').get()).data()?.days;
  return Array.isArray(days) ? days : [];
};

const dayRule = (day, days) => ({
  label: `Day tickets: ${ticketDayNames([day.id], days)[0]}`,
  description: 'Everybody with a valid ticket for this day, with or without an account. Tickets for the whole event are not included. Owner and Editor accounts are left out.',
  empty: 'Nobody holds a valid ticket for this day now. Choose another audience.',
  statuses: [],
  tickets: true,
  dayId: day.id,
});

/** The tickets that name this event day, whatever their status. */
const dayTickets = (db, dayId) => db.collection(TICKETS).where('dayIds', 'array-contains', dayId);

/** The rule of an audience id. @throws {AudienceError} when the site has no such audience */
async function audienceRule(db, id) {
  if (isAudience(id) && !id.startsWith(DAY)) return AUDIENCES[id];
  const days = isAudience(id) ? await readDays(db) : [];
  const day = days.find((candidate) => `${DAY}${candidate.id}` === id);
  if (!day) throw new AudienceError('unknown-audience', 'audience: must be one of the listed audiences');
  return dayRule(day, days);
}

/** The audiences as the composer lists them. */
async function listAudiences(db) {
  const features = await readFeatures(db);
  const days = features?.events === true ? [] : await readDays(db);
  const sold = await Promise.all(days.map((day) => dayTickets(db, day.id).limit(1).get()));
  return [
    ...Object.entries(AUDIENCES).filter(([, rule]) => isOffered(rule, features)),
    ...days.filter((_, index) => !sold[index].empty).map((day) => [`${DAY}${day.id}`, dayRule(day, days)]),
  ].map(([id, { label, description }]) => ({ id, label, description }));
}

/** Whether an id has the shape of an audience. audienceRule says whether the site has it. */
function isAudience(id) {
  return typeof id === 'string' && (Object.hasOwn(AUDIENCES, id) || id.startsWith(DAY));
}

class AudienceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AudienceError';
    this.code = code;
  }
}

function usableEmail(value) {
  const email = normalizeEmail(value);
  return email && email.length <= 320 && EMAIL_RE.test(email) ? email : null;
}

/** Every order language a ticket names, read only when the send needs it. */
async function orderLanguages(db, orderIds) {
  const unique = [...new Set(orderIds.filter((id) => typeof id === 'string' && id !== ''))];
  const languages = new Map();
  for (let start = 0; start < unique.length; start += 100) {
    const refs = unique.slice(start, start + 100).map((id) => db.collection(ORDERS).doc(id));
    for (const doc of await db.getAll(...refs)) {
      const language = doc.exists ? doc.data()?.registrationLanguage : null;
      if (language === 'en' || language === 'es') languages.set(doc.id, language);
    }
  }
  return languages;
}

/**
 * Resolve an audience to its recipients.
 *
 * @param {{ db: FirebaseFirestore.Firestore, audience: string, event?: object, withLanguage?: boolean }} args
 * @returns {Promise<{ recipients: Array<{ uid: string|null, email: string, language?: 'es' }>,
 *   suppressed: number, unusable: number }>} recipients sorted by address
 * @throws {AudienceError} unknown audience, an event email list that is off, or more than MAX_AUDIENCE
 */
async function resolveAudience({ db, audience, event, withLanguage = false }) {
  const rule = await audienceRule(db, audience);
  await requireListOn({ db, audience });
  const fields = ['email', 'registrationStatus', 'speakerId', 'role'];
  if (withLanguage) fields.push('registrationLanguage', 'signInLanguage');
  const [userSnap, ticketSnap, speakerSnap, subscriberSnap] = await Promise.all([
    db.collection('users').select(...fields).get(),
    rule.tickets ? (rule.dayId ? dayTickets(db, rule.dayId) : db.collection(TICKETS).where('status', '==', 'valid')).select('status', 'email', 'claimedByUid', 'orderId').get() : null,
    rule.speakers ? db.collection(SPEAKERS).where('status', 'in', [...SPEAKER_STATUSES]).select('email', 'uid').get() : null,
    rule.subscribers ? db.collection(SUBSCRIBERS).select('email', 'language').get() : null,
  ]);

  // Every account, by id and by address: a ticket or a speaker record at an
  // account's address is that person, and a revoked or site team account
  // keeps them out of the audiences it is kept out of.
  const accounts = new Map();
  const accountByEmail = new Map();
  const barred = new Set();
  for (const doc of userSnap.docs) {
    const data = doc.data() || {};
    const email = usableEmail(data.email);
    const account = { uid: doc.id, data, email };
    accounts.set(doc.id, account);
    if (!email) continue;
    if (!accountByEmail.has(email)) accountByEmail.set(email, account);
    if (data.registrationStatus === 'revoked' || (rule.statuses && data.role === SITE_TEAM)) barred.add(email);
  }

  // Each address once. Its language is chosen after every source is read,
  // so a ticket's order language reaches an account with no saved language.
  const byEmail = new Map();
  // An entry with no usable address, counted once per account or record.
  const unusableKeys = new Set();
  const add = (email, account, key, fallbackLanguage) => {
    if (!email) {
      unusableKeys.add(account ? `users/${account.uid}` : key);
      return;
    }
    if (barred.has(email)) return;
    const entry = byEmail.get(email);
    if (entry) {
      entry.fallback ??= fallbackLanguage;
      return;
    }
    byEmail.set(email, { email, holder: account ?? accountByEmail.get(email), fallback: fallbackLanguage });
  };

  for (const account of accounts.values()) {
    const { data } = account;
    if (data.registrationStatus === 'revoked') continue;
    const member = rule.speakers
      ? typeof data.speakerId === 'string' && data.speakerId !== ''
      : rule.statuses?.includes(data.registrationStatus) && data.role !== SITE_TEAM;
    if (member) add(account.email, account, null);
  }

  if (ticketSnap) {
    const tickets = ticketSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) })).filter((ticket) => ticket.status === 'valid');
    const languages = withLanguage ? await orderLanguages(db, tickets.map((t) => t.orderId)) : new Map();
    for (const ticket of tickets) {
      // A claimed ticket is its account's: that account's address and standing.
      const claimer = typeof ticket.claimedByUid === 'string' ? accounts.get(ticket.claimedByUid) : undefined;
      if (claimer && (claimer.data.registrationStatus === 'revoked' || claimer.data.role === SITE_TEAM)) continue;
      const email = claimer ? claimer.email : usableEmail(ticket.email);
      add(email, claimer, `tickets/${ticket.id}`, languages.get(ticket.orderId));
    }
  }

  if (speakerSnap) {
    for (const doc of speakerSnap.docs) {
      const record = doc.data() || {};
      // A linked record is its account's; the account rule above decides it.
      const linked = typeof record.uid === 'string' ? accounts.get(record.uid) : undefined;
      if (linked?.data.registrationStatus === 'revoked') continue;
      add(linked ? linked.email : usableEmail(record.email), linked, `speakers/${doc.id}`, null);
    }
  }

  for (const doc of subscriberSnap?.docs ?? []) {
    const { email, language } = doc.data() || {};
    add(usableEmail(email), undefined, `${SUBSCRIBERS}/${doc.id}`, language);
  }

  const unusable = unusableKeys.size;
  const candidates = [...byEmail.values()].map(({ email, holder, fallback }) => {
    const language = holder?.data.registrationLanguage;
    const saved = language === 'en' || language === 'es' ? holder.data : { registrationLanguage: fallback, signInLanguage: holder?.data.signInLanguage };
    const spanish = withLanguage && attendeeLanguage(saved, event) === 'es';
    return { uid: holder?.uid ?? null, email, ...(spanish ? { language: 'es' } : {}) };
  }).sort((a, b) => a.email.localeCompare(b.email));
  const suppressedIds = await readSuppressedIds(db, candidates.map((r) => suppressionIdFor(r.email)));
  const recipients = candidates.filter((r) => !suppressedIds.has(suppressionIdFor(r.email)));
  if (recipients.length > MAX_AUDIENCE) {
    throw new AudienceError(
      'audience-too-large',
      // One sentence with no "; ", so the composer marks the Audience field with it (#2616).
      `audience: This audience holds ${recipients.length} addresses, and one send may reach at most ${MAX_AUDIENCE}. Choose a smaller audience.`,
    );
  }
  return { recipients, suppressed: candidates.length - recipients.length, unusable };
}

module.exports = {
  AUDIENCES,
  MAX_AUDIENCE,
  AudienceError,
  listAudiences,
  requireListOn,
  isAudience,
  audienceRule,
  resolveAudience,
};

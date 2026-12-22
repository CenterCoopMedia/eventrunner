'use strict';

/**
 * What a data retention window would cover (issue #675). A dry run: it reads
 * config/event, when each small event ended, the collection names and count
 * aggregates, and it holds no delete, no write and no schedule.
 * scripts/retention-dry-run.cjs prints it.
 *
 * COLLECTIONS names every Firestore collection of a site and what the window
 * does with it. In a subcollection's path, `*` stands for any parent id.
 * The four uses:
 *
 *   covered   the whole record is personal data the window would remove.
 *   partly    the window would remove the personal data and keep `keeps`.
 *   stays     it holds personal data the window leaves alone, for `reason`.
 *   none      it holds no personal data.
 *
 * A collection missing from the list would be personal data nobody counts.
 * retention.test.cjs fails when firestore.rules or the server code names one
 * that is not here, and a dry run reports one that a live site holds.
 */

const { isCalendarDate, isKnownTimeZone, splitEventDateTime } = require('shared/eventDateTime');

const covered = (group, holds) => ({ use: 'covered', group, holds });
const partly = (group, holds, keeps) => ({ use: 'partly', group, holds, keeps });
const stays = (reason) => ({ use: 'stays', reason });
const none = (reason) => ({ use: 'none', reason });

const SITE_CONTENT = 'Site content. It names the staff who edited it and the people it is about.';
const STAFF_ONLY = 'Settings. They name only the staff who changed them.';
const SPEAKER = 'Speaker records belong to the program, which stays online.';

const COLLECTIONS = Object.freeze({
  // Attendee accounts and what each account made.
  users: covered('attendee', 'Accounts and profiles. Deleting an attendee is refused for an account linked to a speaker or on the admin lists, so those need a decision.'),
  'users/*/bookmarks': covered('attendee', 'Saved sessions.'),
  'users/*/sessionNotes': covered('attendee', 'Private notes.'),
  'users/*/notifications': covered('attendee', 'Reply notices.'),
  users_public: covered('attendee', 'Directory profiles.'),
  schedule_shares: covered('attendee', 'Shared schedules, with a name.'),
  calendar_addresses: covered('attendee', 'Private calendar addresses, by account.'),
  'sessionReactions/*/users': covered('attendee', 'Each account\'s reaction to a session.'),
  social_posts: covered('attendee', 'Attendee feed posts.'),
  social_reports: covered('attendee', 'Reports of feed posts.'),
  custom_badge_blocks: covered('attendee', 'Badge removals, by account.'),
  custom_badge_decisions: covered('attendee', 'Badge removal decisions, by account.'),
  custom_badge_reports: covered('attendee', 'Badge reports, by account.'),
  organization_representatives: covered('attendee', 'Accounts that may edit an organization, with an address.'),
  profile_photo_uploads: covered('attendee', 'Photo upload records, by account.'),
  request_replays: covered('attendee', 'Repeat-request claims, by account.'),
  auth_challenges: covered('attendee', 'Sign-in codes, with an address. A daily sweep removes old ones.'),
  auth_rate_limits: covered('attendee', 'Sign-in limits, by hashed address. A daily sweep removes old ones.'),
  change_request_rate_limits: covered('attendee', 'Limits, by account.'),
  custom_badge_report_rate_limits: covered('attendee', 'Limits, by account.'),
  session_pitch_rate_limits: covered('attendee', 'Limits, by hashed account.'),
  social_post_rate_limits: covered('attendee', 'Limits, by account.'),
  ticketLookupBudgets: covered('attendee', 'Limits, by hashed account.'),

  // Registration: admissions and the answers given with them.
  tickets: covered('registration', 'Admissions, with a name and address, from every ticketing source.'),
  ticket_answers: covered('registration', 'Registration answers, with diet and access needs.'),
  ticket_answer_holds: covered('registration', 'Imported or staff-entered answers waiting for a claim.'),
  ticket_access_grants: covered('registration', 'What each account\'s ticket opens.'),
  record_imports: partly('registration', 'Digests of imported registrations.', 'keys for imported sessions, speakers and organizations'),

  // Sign-ups for small events. Each event has a date of its own, and
  // signupRetention.cjs deletes them on a site where it is turned on.
  event_signups: covered('event sign-up', 'Names and addresses, counted from the end of each event.'),
  event_signup_rate_limits: covered('event sign-up', 'Limits, by hashed network address or email address.'),

  // Orders. The payment facts stay for refunds, disputes and tax records.
  ticket_orders: partly(
    'order',
    'Purchaser and seat names, addresses and answers.',
    'amounts, currency, refunds, disputes, and the Stripe account, session, payment, charge, refund and dispute ids',
  ),
  ticket_payment_attempts: partly(
    'order',
    'Purchaser account and address.',
    'line item amounts, and the Stripe account and session ids',
  ),
  ticket_inventory: partly('order', 'Purchase limits, by hashed purchaser.', 'the stock counts'),

  // What people sent through the site's forms.
  session_pitches: covered('submission', 'Session pitches, with presenter names, addresses and access needs.'),
  change_requests: covered('submission', 'Change requests, with an address.'),
  request_screenshots: covered('submission', 'Screenshots sent with a request or feedback.'),
  organization_edit_requests: covered('submission', 'Proposed organization edits, with the sender\'s address.'),
  feedback: covered('submission', 'Feedback, with an address when given.'),
  contact_messages: covered('submission', 'Contact form messages, with an address.'),
  feedback_rate_limits: covered('submission', 'Limits, by hashed network address.'),
  contact_rate_limits: covered('submission', 'Limits, by hashed network address.'),

  // Mail the site sent.
  sent_emails: covered('mail', 'Sent mail, with addresses. A sweep removes each row 90 days after sending.'),
  email_claims: covered('mail', 'Send-once claims, which can name an account.'),
  announcement_sends: partly('mail', 'Recipient addresses. A sweep removes them 90 days after sending.', 'the key that makes old unsubscribe links work'),
  event_email_requests: covered('mail', 'Requests to join the event email list, with an address. A sweep removes each one after 7 days.'),
  event_email_rate_limits: covered('mail', 'Limits, by hashed network address or email address. A sweep removes old ones.'),
  unsubscribe_rate_limits: covered('mail', 'Limits, by hashed network address.'),

  // Personal data the window leaves alone.
  email_suppressions: stays('Unsubscribe choices, by hashed address. Without them the site could mail someone who opted out.'),
  event_email_subscribers: stays('The event email list. Each person confirmed their address, and stays until they unsubscribe or staff delete them.'),
  admin_logs: stays('The audit log. It names staff, and an entry can name an attendee or purchaser.'),
  invoices: stays('Billing records for sponsors and partners, with a billing contact.'),
  invoice_settings: stays('The organizer\'s own billing details.'),
  config: stays('Site settings, with the admin lists.'),
  speakers: stays(SPEAKER),
  speakers_public: stays(SPEAKER),
  speaker_slugs: stays(SPEAKER),
  speaker_logistics: stays(`${SPEAKER} These hold travel and access needs, so they need their own decision.`),
  speaker_invites: stays(SPEAKER),
  speaker_reminders: stays(SPEAKER),
  speaker_photo_upload_budgets: stays(SPEAKER),
  reminder_ledger: stays(SPEAKER),
  session_confirmations: stays(SPEAKER),
  session_materials: stays(SPEAKER),
  session_materials_public: stays(SPEAKER),
  system_errors: stays('Error records, with a hashed network address and browser name.'),
  system_error_counts: stays('Error counts, with hashed network addresses.'),
  client_error_rate_limits: stays('Limits, by hashed network address. A daily sweep removes old ones.'),
  cmsContent: stays(SITE_CONTENT),
  cmsContent_drafts: stays(SITE_CONTENT),
  cmsSchedule: stays(SITE_CONTENT),
  cmsSchedule_drafts: stays(SITE_CONTENT),
  cmsOrganizations: stays(SITE_CONTENT),
  cmsOrganizations_drafts: stays(SITE_CONTENT),
  cmsTimeline: stays(SITE_CONTENT),
  cmsTimeline_drafts: stays(SITE_CONTENT),
  cmsEvents: stays(SITE_CONTENT),
  cmsEvents_drafts: stays(SITE_CONTENT),
  cmsUpdates: stays(SITE_CONTENT),
  cmsUpdates_drafts: stays(SITE_CONTENT),
  cmsUpdates_deleted: stays(SITE_CONTENT),
  cmsPages: stays(SITE_CONTENT),
  cmsPages_drafts: stays(SITE_CONTENT),
  cmsVersionHistory: stays(SITE_CONTENT),
  cmsPublishQueue: stays(SITE_CONTENT),
  announcements: stays(SITE_CONTENT),
  announcements_public: stays(SITE_CONTENT),
  announcement_messages: stays(SITE_CONTENT),
  live_updates: stays(SITE_CONTENT),
  media_assets: stays(SITE_CONTENT),
  media_captions: stays(SITE_CONTENT),
  edit_holds: stays('Who is editing a record. Staff only.'),
  admin_mail_limits: stays('Limits on access mail, by hashed staff account and address.'),
  email_templates: stays(STAFF_ONLY),
  change_request_settings: stays(STAFF_ONLY),
  session_pitch_settings: stays(STAFF_ONLY),
  reminder_schedules: stays(STAFF_ONLY),
  event_private: stays('Meeting links and joining notes for small events. Staff only.'),
  ticket_catalog: stays(STAFF_ONLY),
  ticket_promo_codes: stays(STAFF_ONLY),

  // No personal data.
  event_signup_totals: none('Counts by event.'),
  retention_notices: none('When Owners were told about a deletion, by event.'),
  auth_send_ceiling: none('One count for the site.'),
  sessionBookmarks: none('Counts by session.'),
  sessionReactions: none('Counts by session.'),
  cmsMeta: none('Counts and section switches.'),
  cmsContentSectionLocks: none('Write locks.'),
  web_vitals_daily: none('Daily speed histograms.'),
  web_address: none('The custom web address.'),
  invoice_counters: none('The next invoice number.'),
  reminder_schedule_runs: none('When each schedule last ran.'),
  ticket_access_policies: none('What each ticket type opens.'),
  ticket_sync_queue: none('Order ids waiting for a sync.'),
  ticket_webhook_deliveries: none('Delivery and order ids.'),
  email_checks: none('How far the order email check has read.'),
  security_migrations: none('Migration markers.'),
  data_migrations: none('Migration markers.'),
});

/**
 * The last event day on the site, and the day the window is reached: `days`
 * whole days later. Dates are the event's own calendar dates. An
 * organization site has no event days, so it has no such window: null.
 *
 * @param {object|null} event config/event
 * @param {number} days
 * @param {Date} now
 * @returns {{ lastDay: string, reachedOn: string, reached: boolean, timeZone: string }|null}
 */
function retentionWindow(event, days, now) {
  if (!Number.isSafeInteger(days) || days < 1) throw new Error('days must be a whole number of 1 or more');
  if (!isKnownTimeZone(event?.timezone)) throw new Error('config/event has no usable timezone');
  if (Array.isArray(event.days) && event.days.length === 0) return null;
  const dates = Array.isArray(event.days) ? event.days.map((day) => day?.date) : [];
  // One unreadable date could be the last one, so none is skipped.
  if (dates.length === 0 || !dates.every(isCalendarDate)) {
    throw new Error('config/event has no event days, or a day without a usable date');
  }
  const lastDay = [...dates].sort().at(-1);
  const end = new Date(`${lastDay}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + days);
  const reachedOn = end.toISOString().slice(0, 10);
  const today = splitEventDateTime(now.toISOString(), event.timezone).date;
  return { lastDay, reachedOn, reached: today >= reachedOn, timeZone: event.timezone };
}

const countOf = async (query) => (await query.count().get()).data().count;

/** Documents in one listed collection. Counts only: no document is read. */
async function countCollection(db, path) {
  const name = path.split('/').at(-1);
  if (name === path) return countOf(db.collection(name));
  // A collection group also matches a root collection of the same name
  // (`users`, for sessionReactions/*/users).
  const all = await countOf(db.collectionGroup(name));
  return Object.hasOwn(COLLECTIONS, name) ? all - await countOf(db.collection(name)) : all;
}

/** Each small event that ended and still has sign-ups, with its own date. */
async function endedEvents({ db, days, now }) {
  const ended = await db.collection('cmsEvents').where('endsAt', '<=', now.toISOString()).orderBy('endsAt').select('endsAt', 'timezone').get();
  const events = await Promise.all(ended.docs.map(async (doc) => ({
    id: doc.id,
    // The date the Owners read in their email (signupRetention.cjs).
    reachedOn: splitEventDateTime(new Date(Date.parse(doc.data().endsAt) + days * 86_400_000).toISOString(), doc.data().timezone).date,
    count: await countOf(db.collection('event_signups').where('eventId', '==', doc.id)),
  })));
  return events.filter(({ count }) => count > 0);
}

/**
 * @param {{ db: object, days: number, now: Date }} args
 * @returns {Promise<{ days: number, window: object|null, unlisted: string[],
 *   events: Array<{ id: string, reachedOn: string, count: number }>, rows: Array<{ path: string, count: number, use: string }> }>}
 *   `unlisted` names root collections the site holds and COLLECTIONS does not.
 */
async function planRetention({ db, days, now }) {
  const event = (await db.collection('config').doc('event').get()).data() ?? null;
  const window = retentionWindow(event, days, now);
  const unlisted = (await db.listCollections()).map((ref) => ref.id)
    .filter((id) => !Object.hasOwn(COLLECTIONS, id)).sort();
  const rows = await Promise.all(Object.entries(COLLECTIONS).map(async ([path, entry]) => (
    { path, ...entry, count: await countCollection(db, path) }
  )));
  return { days, window, unlisted, events: await endedEvents({ db, days, now }), rows };
}

/** The plan as lines an operator reads: collection names and counts, no record. */
function formatPlan({ days, window, events, rows }) {
  const of = (use) => rows.filter((row) => row.use === use);
  const line = (row, text) => `  ${row.path}: ${row.count}. ${text}`;
  const countsOf = (list) => list.map((row) => `${row.path}: ${row.count}`).join(', ');
  const groups = [...new Set(rows.map((row) => row.group).filter(Boolean))];
  return [
    'Dry run. Nothing is deleted or changed.',
    window
      ? `The last event day is ${window.lastDay} (${window.timeZone}). A window of ${days} days ${window.reached ? 'was reached' : 'would be reached'} on ${window.reachedOn}.`
      : 'This site has no event days, so only its small events have a date.',
    ...events.map(({ id, reachedOn, count }) => `The small event ${id} has ${count} sign-up records. ${days} days after its end is ${reachedOn}.`),
    'Each count is every record the site holds now.',
    ...groups.flatMap((group) => [
      '',
      `The window would remove these ${group} records:`,
      ...of('covered').filter((row) => row.group === group).map((row) => line(row, row.holds)),
      ...of('partly').filter((row) => row.group === group).map((row) => line(row, `${row.holds} Must stay: ${row.keeps}.`)),
    ]),
    '',
    'These hold personal data and the window would leave them:',
    ...[...new Set(of('stays').map((row) => row.reason))].map((reason) => (
      `  ${countsOf(of('stays').filter((row) => row.reason === reason))}. ${reason}`
    )),
    '',
    `No personal data: ${countsOf(of('none'))}.`,
    '',
    'Not counted here: sign-in accounts in Firebase Authentication, files in Storage (profile and speaker photos, session materials), backups and downloaded exports, and records at Stripe or Eventbrite.',
  ];
}

module.exports = {
  planRetention,
  formatPlan,
  internals: { COLLECTIONS, retentionWindow },
};

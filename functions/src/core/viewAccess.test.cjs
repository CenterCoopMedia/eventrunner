'use strict';

/**
 * Every exported HTTP function, called as a viewer (`viewAccess` on
 * config/bootstrap, core/auth.cjs). A viewer may read what the admin pages
 * show and may change nothing.
 *
 * A new function that checks for an admin and does not say `view` refuses a
 * viewer and needs no entry here. This test fails for a new function that
 * answers a viewer, and for one that makes no admin check, until it is named.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const VIEWER = { uid: 'uid-viewer', email: 'Viewer@example.org', email_verified: true, iat: Math.floor(Date.now() / 1000) };
const BOOTSTRAP = { adminEmails: ['op@example.org'], staffEmails: ['staff@example.org'], viewAccess: { 'viewer@example.org': null } };

// Functions that only read, for every body.
const READS = [
  'cmsEnsurePendingCounts', 'cmsGetPublishQueue', 'cmsGetVersionHistory', 'countFailedEmails', 'getAnnouncementSend', 'getAttendeeRegistration',
  'getConferenceDeletion', 'getEventEmailList', 'getEventSignups', 'getEventStats', 'getSentEmail', 'getSystemError',
  'getTicketAccess', 'getTicketingStatus', 'listAdminAccess', 'listAllSessionMaterials', 'listAnnouncementSends', 'listEvents',
  'listSentEmails', 'listSpeakerInvites', 'listSystemErrors', 'readRequestScreenshot', 'scanMediaUsage', 'ticketingListTickets',
  'webMcpCheckEventReadiness', 'webMcpCheckMediaUsage', 'webMcpCheckTicketingHealth', 'webMcpInspectPublishQueue',
  'webMcpInspectSystemErrors', 'webMcpValidateCurrentPageDraft',
];

// Functions with several actions, and the ones that only read. `null` is a body that names no action.
const READ_ACTIONS = {
  announcementMessages: ['list', 'load'],
  emailDesignSample: ['list', 'preview'],
  invoiceAdmin: [null, 'get', 'list', 'previewSend', 'reviewCount', 'settings'],
  reminderSchedules: ['get', 'preview'],
  speakerMailTemplates: ['preview', 'templates'],
  speakerReminders: ['list', 'preview', 'template'],
  ticketingCheckIn: ['findAtDoor', 'today'],
  ticketingCommerceAdmin: [
    null, 'catalog', 'dayTickets', 'importedTicket', 'order', 'orders', 'promoCodes', 'promoRedemptions', 'stripeStart', 'tickets',
  ],
  webAddress: ['status'],
};

// Functions that never call requireAdmin: public ones, webhooks, and ones where a person acts on their own account.
// The few that also let staff act for a person ask resolveAdminTier, which does not know a viewer.
const NO_ADMIN_CHECK = [
  'acceptSpeakerInvite', 'appIcon', 'bookmarkSession', 'buildMySchedulePdf', 'buildSchedulePdf', 'calendarAddress', 'calendarFeed',
  'cancelEventSignup', 'checkSessionAccess', 'confirmEventEmails', 'createSocialPost', 'emailDeliveryWebhook', 'emailUnsubscribe',
  'getEventSignupStatus', 'getOwnSpeakerProfile', 'getSpeakerDiscussionPoints', 'lightView', 'listMyChangeRequests',
  'logClientError', 'logWebVitals', 'markSocialNotificationRead', 'orderEmailCheck', 'ownOrganizationProfile', 'profilePhotoUpload', 'receiveSiteMail',
  'reactToSession', 'reportCustomBadge', 'reportSocialPost', 'requestEventEmails', 'routeMeta', 'saveOwnCustomBadges',
  'saveOwnSpeakerLogistics', 'saveSpeakerDiscussionPoints', 'saveTicketAnswers', 'sendOtpCode', 'setScheduleVisibility',
  'siteErrorCheck', 'speakerPhotoDelete', 'speakerPhotoUpload', 'submitChangeRequest', 'submitContactMessage', 'submitEventSignup',
  'submitFeedback', 'submitOwnSpeakerProfile', 'submitSessionPitch', 'ticketingCatalog', 'ticketingCheckout',
  'ticketingClaimOwnTickets', 'ticketingMyTickets', 'ticketingOrderStatus', 'ticketingPromoPreview', 'ticketingVerifyOrder',
  'ticketingWebhook', 'updateOwnSpeakerProfile', 'updatesMeta', 'validateSpeakerInvite', 'verifyOtpCode',
];

// Every action word any function takes, and one that none does.
const ACTIONS = [...new Set([
  ...Object.values(READ_ACTIONS).flat().filter(Boolean),
  'add', 'allocateRefund', 'apply', 'approve', 'cancelImportedTicket', 'cancelTickets', 'check', 'checkIn', 'createPayLink',
  'deleteDraft', 'deletePromoCode', 'disable', 'discard', 'duplicate', 'export', 'finishStripe', 'grant', 'issue', 'issueComp',
  'issueCompCsv', 'markPaid', 'pauseSales', 'reconcile', 'releaseHold', 'remove', 'rename', 'reopen', 'resend', 'resendNotice',
  'resetTemplate', 'resolvePaymentReview', 'revoke', 'save', 'saveCatalog', 'saveDraft', 'savePromoCode', 'saveSettings',
  'saveTemplate', 'send', 'startStripe', 'test', 'undo', 'updateAttendee', 'void', 'not-an-action',
])];

const BODIES = [{}, { id: 'abcdefghij0123456789' }, { preview: true }, { dryRun: true }, { comingSoon: false }, ...ACTIONS.map((action) => ({ action }))];

// What a call names, where it must name something. The database below holds each one.
const SHOWN = {
  cmsGetVersionHistory: { docPath: 'cmsPages/home' },
  getAnnouncementSend: { id: 'send-0001' },
  getEventSignups: { eventId: 'small-event' },
  getSentEmail: { id: 'mail-0001' },
  getSystemError: { id: 'abcdefghij0123456789' },
  readRequestScreenshot: { source: 'feedback', id: 'request-0001', index: 0 },
  scanMediaUsage: { paths: ['media/a.png'] },
  webMcpValidateCurrentPageDraft: { pageId: 'home' },
};

/** Replace a module's exports before the functions load it. */
function stub(request, patch) {
  const file = require.resolve(request);
  const real = require(file);
  require.cache[file].exports = new Proxy(real, { get: (target, key) => (Object.hasOwn(patch, key) ? patch[key] : target[key]) });
}

/** Load every function on one in-memory database and note each admin check. */
function loadFunctions() {
  Object.assign(process.env, {
    GCLOUD_PROJECT: 'demo-view-access', EVENT_FIREBASE_PROJECT_ID: 'demo-view-access', EVENT_PUBLIC_URL: 'https://event.example.org',
    EVENT_STORAGE_BUCKET: 'demo-view-access.appspot.com', EVENT_TICKETING_PROVIDER: 'manual', EVENT_EMAIL_PROVIDER: 'console',
    FIREBASE_CONFIG: JSON.stringify({ projectId: 'demo-view-access', storageBucket: 'demo-view-access.appspot.com' }),
  });
  delete process.env.FUNCTION_TARGET;
  const { makeFakeDb } = require('../cms/firestoreFake.cjs');
  const db = makeFakeDb({
    'config/bootstrap': BOOTSTRAP,
    // Coming soon, so listEvents asks for an admin.
    'config/features': { events: true },
    'config/launch': { comingSoon: true },
    'config/event': { name: 'Example event', timezone: 'America/New_York' },
    'announcement_sends/send-0001': { createdAt: new Date(), subject: 'News', message: 'Doors open at nine.' },
    'sent_emails/mail-0001': { sentAt: new Date(), to: 'a@example.org', subject: 'News', status: 'sent' },
    'system_errors/abcdefghij0123456789': { kind: 'client', message: 'Example', createdAt: new Date(), resolved: false },
    'cmsPages_drafts/home': { title: 'Home' },
    'feedback/request-0001': { screenshotDigests: ['digest'] },
    'request_screenshots/feedback-request-0001-0': { image: 'image', expiresAt: { toMillis: () => Date.now() + 60_000 } },
  });
  const auth = { verifyIdToken: async () => VIEWER, getUser: async () => VIEWER };
  stub('./firestore.cjs', { getDb: () => db });
  stub('firebase-admin/auth', { getAuth: () => auth });
  const checks = [];
  const run = { on: false };
  const { requireAdmin } = require('./auth.cjs');
  stub('./auth.cjs', {
    async requireAdmin(...args) {
      const verdict = await requireAdmin(...args);
      checks.push(verdict);
      // The answer to the check is the result. An admitted call goes on only to show what it writes.
      if (verdict.ok && !run.on) throw new Error('admitted');
      return verdict;
    },
  });
  return { functions: require('../../index.js'), checks, run, db };
}

function call(handler, body, method) {
  return new Promise((resolve, reject) => {
    const req = {
      method, body, query: {}, path: '/', url: '/', originalUrl: '/', ip: '192.0.2.1', socket: {}, rawBody: Buffer.from(JSON.stringify(body)),
      headers: { authorization: 'Bearer viewer', 'content-type': 'application/json' },
      get(name) { return this.headers[name.toLowerCase()]; },
      on() { return this; }, once() { return this; }, pipe() { return this; }, unpipe() { return this; }, resume() { return this; },
    };
    let status = 200;
    const done = () => { resolve(status); return res; };
    const res = {
      headersSent: false, statusCode: 200, locals: {},
      set() { return res; }, setHeader() { return res; }, getHeader() {}, vary() { return res; }, type() { return res; }, on() { return res; }, once() { return res; },
      status(code) { status = code; return res; }, json: done, send: done, end: done, redirect: done, sendStatus: done, write() { return true; },
    };
    Promise.resolve(handler(req, res)).then(resolve, (error) => (error?.message === 'admitted' ? resolve() : reject(error)));
  });
}

test('a viewer is answered by the named reads and refused by every other admin function', async (t) => {
  for (const name of ['log', 'info', 'warn', 'error']) t.mock.method(console, name, () => {});
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('no network in this test'); });
  const { functions, checks, run, db } = loadFunctions();
  const { endpoints } = require(path.join(__dirname, '../../../.github/smoke-endpoints.json'));

  const answered = {};
  const unchecked = [];
  for (const name of endpoints) {
    let asked = 0;
    const admitted = [];
    for (const body of BODIES) {
      for (const method of ['POST', 'GET']) {
        checks.length = 0;
        await call(functions[name], body, method).catch(() => {});
        asked += checks.length;
        if (checks.some((verdict) => verdict.ok)) admitted.push(body);
      }
    }
    if (admitted.length > 0) answered[name] = [...new Set(admitted)];
    if (asked === 0) unchecked.push(name);
  }

  const bodiesOf = (actions) => BODIES.filter((body) => (body.action ? actions.includes(body.action) : actions.includes(null)));
  assert.deepEqual(Object.keys(answered).sort(), [...READS, ...Object.keys(READ_ACTIONS)].sort());
  for (const [name, actions] of Object.entries(READ_ACTIONS)) assert.deepEqual(answered[name], bodiesOf(actions), name);
  assert.deepEqual(unchecked.sort(), [...NO_ADMIN_CHECK].sort(), 'name a function that makes no admin check');

  // What a viewer may call writes nothing, except the row that says who opened a stored message.
  run.on = true;
  const writes = [];
  for (const [name, bodies] of Object.entries(answered)) {
    for (const body of READS.includes(name) ? [SHOWN[name] ?? {}] : bodies) {
      const before = db.writes.length;
      const status = await call(functions[name], body, name === 'listEvents' ? 'GET' : 'POST');
      if (READS.includes(name)) assert.equal(status, 200, name);
      for (const { path: written } of db.writes.slice(before)) writes.push(`${name} ${written.split('/')[0]}`);
    }
  }
  assert.deepEqual(writes.sort(), ['getAnnouncementSend admin_logs', 'getSentEmail admin_logs']);
});

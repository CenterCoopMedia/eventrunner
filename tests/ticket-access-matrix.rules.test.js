// Every reader of a ticket grant against one table of accounts (#557, #1008):
// the HTTP handlers, the Firestore rules and the Storage rules, on the real
// emulators. The table states by hand what each account opens
// (functions/src/ticketing/__fixtures__/ticket-access-accounts.json), and one
// site goes through its whole life here: no limits, published limits, a later
// revision on its way, and back to no limits. Only Auth and the file bucket
// are fakes; synthetic data only.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { PassThrough, Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collection, doc, getDoc, getDocs, limit, orderBy, query, setDoc, where } from 'firebase/firestore';
import { getBytes, ref } from 'firebase/storage';

const require = createRequire(import.meta.url);
const table = require('../functions/src/ticketing/__fixtures__/ticketAccessAccounts.cjs');
const { publishTicketAccessPolicy } = require('../functions/src/ticketing/resourceGrants.cjs');
const { returnToLegacy } = require('../scripts/ticket-grants.cjs');
const { createBookmarkSessionHandler, createCheckSessionAccessHandler } = require('../functions/src/schedule/bookmarks.cjs');
const { createReactToSessionHandler, REACTION_KINDS } = require('../functions/src/schedule/reactions.cjs');
const { createBuildMySchedulePdfHandler } = require('../functions/src/schedule/pdf.cjs');
const { createCalendarFeedHandler } = require('../functions/src/schedule/calendarAddress.cjs');
const { createCreateSocialPostHandler } = require('../functions/src/social/feed.cjs');
const { createDownloadSessionMaterialHandler } = require('../functions/src/materials/download.cjs');

const PROJECT = 'demo-ticket-access-matrix';
const SESSIONS = Object.keys(table.sessions);
const EVERYTHING = [...SESSIONS, 'directory', 'attendeeUpdates', 'interactions'];
const QUIET = { error() {}, warn() {}, info() {} };
const FEATURES = { sessionBookmarks: true, sessionReactions: true, schedulePdf: true, icsExport: true, schedule: true,
  socialFeed: true, attendeeDirectory: true, autoApproveTicketHolders: true };
// Friday is over and Saturday is far away, so the keynote's slides are out and the workshop's are not.
const EVENT = { name: 'Synthetic event', timezone: 'America/New_York',
  days: [{ id: 'friday', label: 'Friday', date: '2026-01-09' }, { id: 'saturday', label: 'Saturday', date: '2099-01-10' }] };
const auth = {
  verifyIdToken: async (token) => ({ uid: token, email: `${token}@example.test`, email_verified: true }),
  getUser: async (uid) => ({ email: `${uid}@example.test`, emailVerified: true }),
};
const getConfig = async () => ({ features: FEATURES, event: EVENT, theme: null, bootstrap: { adminEmails: [], staffEmails: [] } });
const calendarCode = (uid) => uid.padEnd(43, 'x');

let testEnv;
let app;
let db;
let calendarFeed;

function response() {
  const res = new PassThrough();
  Object.assign(res, { statusCode: 200, payload: null, set() { return res; }, attachment() {}, removeHeader() {},
    status(code) { res.statusCode = code; return res; },
    json(value) { res.payload = value; return res; }, send(value) { res.payload = value; return res; } });
  return res;
}
async function call(factory, uid, body, deps = {}) {
  const res = response();
  await factory({ db, auth, getConfig, log: QUIET, ...deps })(
    { method: 'POST', headers: { authorization: `Bearer ${uid}` }, body }, res);
  return res;
}
const refused = (error) => {
  // Storage words its own refusal. Any other failure is a broken test, not a closed door.
  if (['permission-denied', 'storage/unauthorized'].includes(error.code)) return false;
  throw error;
};
const opened = (read) => read.then(() => true, refused);

const bucket = { file: () => ({ exists: async () => [true], getMetadata: async () => [{ size: '6', contentType: 'application/pdf' }],
  createReadStream: () => Readable.from(['slides']) }) };

/** What one signed-in account can use, asked at every boundary. */
async function use({ uid }, step) {
  const context = testEnv.authenticatedContext(uid, { email: `${uid}@example.test`, email_verified: true });
  const store = context.firestore();
  const codes = new Set();
  const ok = (res) => {
    if (res.statusCode < 400) return true;
    codes.add(res.payload.error.code);
    return false;
  };
  const which = async (check) => {
    const open = [];
    for (const id of SESSIONS) if (await check(id)) open.push(id);
    return open;
  };
  const feed = response();
  await calendarFeed({ method: 'GET', headers: {}, path: `/calendar/${calendarCode(uid)}.ics` }, feed);
  const entries = feed.statusCode === 200 ? feed.payload.replaceAll('\r\n ', '').split('BEGIN:VEVENT').slice(1) : null;
  return {
    bookmark: await which(async (sessionId) => ok(await call(createBookmarkSessionHandler, uid, { sessionId, bookmarked: true }))),
    checkedForBookmark: await which(async (sessionId) => ok(await call(createCheckSessionAccessHandler, uid, { sessionId, interactions: false }))),
    checkedForReaction: await which(async (sessionId) => ok(await call(createCheckSessionAccessHandler, uid, { sessionId, interactions: true }))),
    reaction: await which(async (sessionId) => ok(await call(createReactToSessionHandler, uid, { sessionId, emoji: REACTION_KINDS[0] }))),
    note: await which((id) => opened(setDoc(doc(store, `users/${uid}/sessionNotes/${id}`), { text: 'Synthetic note' }))),
    post: ok(await call(createCreateSocialPostHandler, uid, { text: 'Synthetic post.', submissionKey: `matrix_${step}_1` })),
    feedRead: await opened(getDocs(query(collection(store, 'social_posts'),
      where('state', '==', 'active'), where('parentPostId', '==', null), orderBy('createdAt', 'desc'), limit(5)))),
    notice: await opened(getDoc(doc(store, `users/${uid}/notifications/notice`))),
    profile: await opened(getDoc(doc(store, 'users_public/listed'))),
    sharedSchedule: await opened(getDoc(doc(store, 'schedule_shares/listed'))),
    update: await opened(getDoc(doc(store, 'live_updates/for-attendees'))),
    pdf: (await call(createBuildMySchedulePdfHandler, uid, {})).statusCode,
    calendar: entries && { sessions: entries.length, notIncluded: entries.filter((entry) => entry.includes('Not included with your ticket')).length },
    // These stay as they are for everybody, whatever the ticket.
    slidesOfPastSession: (await call(createDownloadSessionMaterialHandler, uid, { materialId: 'keynote-slides' }, { bucket })).statusCode,
    slidesOfLaterSession: (await call(createDownloadSessionMaterialHandler, uid, { materialId: 'workshop-slides' }, { bucket })).statusCode,
    slidesInStorage: await opened(getBytes(ref(context.storage(), 'session-materials/keynote/slides.pdf'))),
    publicProfile: await opened(getDoc(doc(store, 'users_public/open'))),
    publicUpdate: await opened(getDoc(doc(store, 'live_updates/for-everyone'))),
    savedHistory: await opened(getDocs(collection(store, `users/${uid}/bookmarks`))),
    refusals: [...codes],
  };
}

/** The same answers, worked out from the table alone. */
function expected({ admitted, tickets }, opens, refusal) {
  const has = (id) => opens.includes(id);
  const sessions = SESSIONS.filter(has);
  const reactions = has('interactions') ? sessions : [];
  const all = sessions.length === SESSIONS.length && has('interactions');
  expect(Array.isArray(tickets)).toBe(true);
  return {
    bookmark: sessions, checkedForBookmark: sessions, note: sessions, reaction: reactions, checkedForReaction: reactions,
    post: has('interactions'), feedRead: has('interactions'), notice: has('interactions'),
    profile: has('directory'), sharedSchedule: has('directory'), update: has('attendeeUpdates'),
    pdf: admitted ? 200 : 403,
    calendar: admitted ? { sessions: SESSIONS.length, notIncluded: refusal === 'access-updating' ? 0 : SESSIONS.length - sessions.length } : null,
    slidesOfPastSession: 200, slidesOfLaterSession: 403, slidesInStorage: false,
    publicProfile: true, publicUpdate: true, savedHistory: true,
    refusals: all ? [] : [admitted ? refusal : 'forbidden'],
  };
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT,
    firestore: { rules: readFileSync('firestore.rules', 'utf8') }, storage: { rules: readFileSync('storage.rules', 'utf8') } });
  app = initializeApp({ projectId: PROJECT }, `ticket-access-matrix-${process.pid}`);
  db = getFirestore(app);
  await testEnv.clearFirestore();
  const at = new Date('2026-01-08T12:00:00Z');
  const documents = Object.entries(table.accessDocuments()).filter(([path]) => !path.startsWith('ticket_access_policies/'));
  const batch = db.batch();
  const set = (path, data) => batch.set(db.doc(path), data, { merge: true });
  for (const [path, data] of documents) set(path, data);
  for (const id of SESSIONS) set(`cmsSchedule/${id}`, { startTime: '10:00', endTime: '11:00' });
  set('config/event', EVENT);
  set('config/features', FEATURES);
  set('config/bootstrap', { adminEmails: [], staffEmails: [] });
  for (const id of ['keynote', 'workshop']) {
    set(`session_materials/${id}-slides`, { sessionId: id, type: 'file', reviewStatus: 'approved', filename: 'slides.pdf',
      storagePath: `session-materials/${id}/slides.pdf` });
  }
  for (const [id, level] of [['listed', 'attendees_only'], ['open', 'public']]) {
    set(`users_public/${id}`, { displayName: id, profileVisibility: level });
    set(`schedule_shares/${id}`, { scheduleVisibility: level, sessionIds: [] });
  }
  set('live_updates/for-attendees', { audience: 'attendees', postedAt: at });
  set('live_updates/for-everyone', { audience: 'everyone', postedAt: at });
  for (const { uid } of table.accounts) {
    set(`schedule_shares/${uid}`, { scheduleVisibility: 'private', sessionIds: SESSIONS });
    set(`calendar_addresses/${uid}`, { code: calendarCode(uid), createdAt: at });
    set(`users/${uid}/notifications/notice`, { kind: 'post_reply', rootPostId: 'root', replyPostId: 'reply', createdAt: at, readAt: null });
  }
  await batch.commit();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.storage().ref('session-materials/keynote/slides.pdf').putString('slides');
  });
  calendarFeed = createCalendarFeedHandler({ db, auth, getConfig, getPublicBase: () => 'https://event.example.test/', siteId: PROJECT, log: QUIET });
});

afterAll(async () => {
  await testEnv?.cleanup();
  if (app) await deleteApp(app);
});

const isExempt = ({ account }) => account.speakerId != null || (account.registrationStatus === 'approved' && account.approvalSource === 'admin');

describe('a site without ticket limits: every admitted account opens everything', () => {
  it.each(table.accounts)('$name', async (entry) => {
    expect(await use(entry, 'before')).toEqual(expected(entry, entry.admitted ? EVERYTHING : []));
  });
});

describe('published limits: each account opens what the table says', () => {
  beforeAll(async () => {
    await expect(publishTicketAccessPolicy({ db, policy: structuredClone(table.policy), expectedRevision: 0, env: table.ENV }))
      .resolves.toMatchObject({ complete: true, processed: table.accounts.length });
  });

  it('publication changes no registration', async () => {
    for (const { uid, account } of table.accounts) {
      expect((await db.doc(`users/${uid}`).get()).data()).toMatchObject(account);
    }
  });

  it.each(table.accounts)('$name', async (entry) => {
    expect(await use(entry, 'limited')).toEqual(expected(entry, entry.opens, 'ticket-resource'));
  });
});

describe('a later revision on its way: limited accounts wait and nobody else does', () => {
  beforeAll(() => db.doc('ticket_access_policies/current').set({ candidateRevision: table.policy.revision + 1 }, { merge: true }));

  it.each(table.accounts)('$name', async (entry) => {
    expect(await use(entry, 'sweep')).toEqual(expected(entry, entry.admitted && isExempt(entry) ? EVERYTHING : [], 'access-updating'));
  });
});

describe('limits taken back: every admitted account opens everything again', () => {
  beforeAll(async () => {
    await expect(returnToLegacy({ db, apply: true })).resolves.toMatchObject({ legacy: true });
  });

  it.each(table.accounts)('$name', async (entry) => {
    expect(await use(entry, 'after')).toEqual(expected(entry, entry.admitted ? EVERYTHING : []));
  });
});

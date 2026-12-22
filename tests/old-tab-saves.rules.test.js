// Actions pressed from an old tab, by two people at once and twice (#2265),
// against real Firestore transactions. Authentication, Stripe and email are
// the only fakes; no provider, payment or live project.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const require = createRequire(import.meta.url);
const { createTicketingCommerceAdminHandler } = require('../functions/src/ticketing/commerceAdmin.cjs');
const { createSetAdminAccessHandler } = require('../functions/src/admin/access.cjs');
const { createApproveUserHandler, createRevokeUserHandler } = require('../functions/src/users/approval.cjs');
const { createSetSiteLaunchHandler } = require('../functions/src/cms/launch.cjs');
const { setMaterialReviewStatus } = require('../functions/src/materials/review.cjs');

const PROJECT = 'demo-old-tab-saves';
const OPERATOR = 'operator@example.test';
const SECOND = 'second@example.test';
const DESK = 'desk@example.test';
const QUIET = { error() {}, warn() {}, info() {} };
const STALE = /^Someone changed this since you opened it, so nothing was changed\. /;
const CATALOG = {
  schemaVersion: 1, revision: 1, published: true, salesPaused: true, commercialTermsConfirmed: true, currency: 'usd',
  capacity: 20, maxPerOrder: 20, refundPolicy: 'Contact the organizer before the event.', taxTreatment: 'not_collected',
  ticketTypes: [{ id: 'general', name: 'Full event pass', unitAmount: 5000, capacity: 20, active: true, visibility: 'public' }],
};

let testEnv;
let app;
let db;
let deps;

const auth = { async verifyIdToken(token) { return { uid: token, email: `${token}@example.test`, email_verified: true }; } };
const provider = { name: 'stripe', externalEventId: 'synthetic-event', stripeAccountId: 'acct_synthetic', livemode: false };

async function press(handler, body, token = 'operator') {
  const res = {
    statusCode: 0, body: null,
    set() { return res; }, status(code) { res.statusCode = code; return res; }, json(value) { res.body = value; return res; },
  };
  await handler({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body }, res);
  return res;
}
const read = async (path) => (await db.doc(path).get()).data();
const logs = async () => (await db.collection('admin_logs').get()).size;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
  app = initializeApp({ projectId: PROJECT }, `old-tab-saves-${process.pid}`);
  db = getFirestore(app);
});
beforeEach(async () => {
  await testEnv.clearFirestore();
  await db.doc('config/bootstrap').set({ adminEmails: [OPERATOR, SECOND], staffEmails: [DESK] });
  await db.doc('config/event').set({ historicalDemo: false, timezone: 'America/New_York' });
  deps = {
    db, auth, log: QUIET, provider,
    getConfig: async () => ({ bootstrap: await read('config/bootstrap'), event: await read('config/event') }),
  };
});
afterAll(async () => {
  await testEnv?.cleanup();
  if (app) await deleteApp(app);
});

/** One of two presses made at the same moment wins; the other is refused. */
function expectOneWinner(results) {
  expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409]);
  expect(results.find((result) => result.statusCode === 409).body.error.message).toMatch(STALE);
}

describe('ticket sales', () => {
  const sales = (paused, expectedRevision, token) => press(
    createTicketingCommerceAdminHandler(deps),
    { action: 'pauseSales', paused, expectedRevision, reason: 'Synthetic reason.' }, token,
  );
  beforeEach(() => db.doc('ticket_catalog/current').set(CATALOG));

  it('stay paused when an old tab reopens them after someone paused them again', async () => {
    expect((await sales(false, 1)).statusCode).toBe(200);
    expect((await sales(true, 2, 'second')).statusCode).toBe(200);
    const old = await sales(false, 1);
    expect(old.statusCode).toBe(409);
    expect(old.body.error.message).toMatch(STALE);
    expect(old.body.error.message).toContain('Ticket sales are paused now.');
    expect((await sales(false, undefined)).statusCode).toBe(409);
    expect(await read('ticket_catalog/current')).toMatchObject({ salesPaused: true, revision: 3 });
  });

  it('change once when the button is pressed twice or by two people', async () => {
    const results = await Promise.all([sales(false, 1), sales(false, 1), sales(false, 1, 'second')]);
    expect(results.map((result) => result.statusCode)).toEqual([200, 200, 200]);
    expect(await read('ticket_catalog/current')).toMatchObject({ salesPaused: false, revision: 2 });
    expect(await logs()).toBe(1);
  });

  it('issue no complimentary ticket against an older ticket setup', async () => {
    await db.doc('ticket_catalog/current').update({ revision: 2 });
    const comp = (expectedRevision) => press(createTicketingCommerceAdminHandler(deps), {
      action: 'issueComp', expectedRevision, ticketTypeId: 'general', requestId: 'synthetic-comp-request-1', reason: 'Speaker invitation.',
      attendees: [{ firstName: 'Guest', lastName: 'One', email: 'guest@example.test' }], confirmed: true,
    });
    const old = await comp(1);
    expect(old.statusCode).toBe(409);
    expect(old.body.error.message).toMatch(STALE);
    expect((await db.collection('tickets').get()).size).toBe(0);
    const [first, second] = await Promise.all([comp(2), comp(2)]);
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect((await db.collection('tickets').get()).size).toBe(1);
  });
});

describe('admin access', () => {
  const access = (body, token) => press(createSetAdminAccessHandler(deps), { email: DESK, ...body }, token);
  const staff = { tier: 'staff', expiresAt: null };

  it('is not given back by an old tab after someone removed it', async () => {
    expect((await access({ tier: 'none', expected: staff }, 'second')).statusCode).toBe(200);
    const old = await access({ tier: 'operator', expected: staff });
    expect(old.statusCode).toBe(409);
    expect(old.body.error.message).toMatch(STALE);
    expect(old.body.error.message).toContain(`${DESK} has no access now.`);
    expect((await access({ tier: 'operator' })).statusCode).toBe(409);
    expect(await read('config/bootstrap')).toMatchObject({ adminEmails: [OPERATOR, SECOND], staffEmails: [] });
  });

  it('takes one of two different changes made at once, and a double press once', async () => {
    expectOneWinner(await Promise.all([
      access({ tier: 'operator', expected: staff }), access({ tier: 'none', expected: staff }, 'second'),
    ]));
    expect(await logs()).toBe(1);
    const grant = { email: 'new@example.test', tier: 'staff', expected: { tier: null, expiresAt: null } };
    const twice = await Promise.all([access(grant), access(grant)]);
    expect(twice.map((result) => result.body.changed).sort()).toEqual([false, true]);
  });
});

describe('attendee approval', () => {
  const PENDING = { registrationStatus: 'pending', approvalSource: null };
  const APPROVED = { registrationStatus: 'approved', approvalSource: 'admin' };
  beforeEach(() => db.doc('users/ada').set({ uid: 'ada', email: null, ...PENDING }));
  const approve = (expected, token) => press(createApproveUserHandler(deps), { uid: 'ada', expected }, token);
  const revoke = (expected, token) => press(createRevokeUserHandler(deps), { uid: 'ada', expected }, token);

  it('keeps the newer decision when an old list presses the other one', async () => {
    expect((await approve(PENDING)).statusCode).toBe(200);
    expect((await revoke(APPROVED, 'second')).statusCode).toBe(200);
    const old = await approve(PENDING);
    expect(old.statusCode).toBe(409);
    expect(old.body.error.message).toContain('This person’s access is revoked now.');
    expect((await approve(undefined)).statusCode).toBe(409);
    expect((await read('users/ada')).registrationStatus).toBe('revoked');
  });

  it('answers a double press with the same success', async () => {
    const twice = await Promise.all([approve(PENDING), approve(PENDING)]);
    expect(twice.map((result) => [result.statusCode, result.body.changed]).sort()).toEqual([[200, false], [200, true]]);
  });
});

describe('site opening', () => {
  it('refuses an old tab, and opens once for a double press', async () => {
    const T0 = new Date('2026-10-01T12:00:00Z');
    await db.doc('config/launch').set({ comingSoon: true, updatedAt: T0 });
    const handler = createSetSiteLaunchHandler({ ...deps, env: {} });
    const open = (expectedUpdatedAt) => press(handler, { comingSoon: false, expectedUpdatedAt });
    const old = await open(T0.getTime() - 60_000);
    expect(old.statusCode).toBe(409);
    expect(old.body.error.message).toContain('Visitors see the coming-soon page now.');
    expect((await open(undefined)).statusCode).toBe(409);
    expect((await read('config/launch')).comingSoon).toBe(true);
    const twice = await Promise.all([open(T0.getTime()), open(T0.getTime())]);
    expect(twice.map((result) => [result.statusCode, result.body.changed]).sort()).toEqual([[200, false], [200, true]]);
    expect((await db.collection('cmsPublishQueue').get()).size).toBe(1);
  });
});

describe('material review', () => {
  it('approves only the link the reviewer saw', async () => {
    const seen = { filename: 'Deck', url: 'https://example.org/old', reviewStatus: 'pending' };
    await db.doc('session_materials/m1').set({ type: 'link', ...seen, url: 'https://example.org/new' });
    const approve = (url) => setMaterialReviewStatus({ db, materialId: 'm1', reviewStatus: 'approved', seen: { ...seen, url }, log: QUIET });
    await expect(approve('https://example.org/old')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(STALE) });
    expect((await read('session_materials/m1')).reviewStatus).toBe('pending');
    await Promise.all([approve('https://example.org/new'), approve('https://example.org/new')]);
    expect((await read('session_materials/m1')).reviewStatus).toBe('approved');
  });
});

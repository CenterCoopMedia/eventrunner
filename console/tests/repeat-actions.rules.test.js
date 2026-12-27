// Console actions that send mail, publish or delete, pressed twice, by two
// people at once and again afterwards (#1790), on real Firestore
// transactions. The mailer, the build start and GitHub are the only fakes.
import { createRequire } from 'node:module';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { acceptAgreement } = require('../functions/src/agreementAcceptance.cjs');
const { withdrawApplication } = require('../functions/src/applicationStatus.cjs');
const { deleteSpamApplication } = require('../functions/src/cleanup.cjs');
const { confirmationVersion } = require('../functions/src/confirmation.cjs');
const { redeploySite } = require('../functions/src/deployments.cjs');
const { makeFakeSecrets } = require('../functions/src/fakes.cjs');
const { deleteOrganization } = require('../functions/src/organizationDelete.cjs');
const { acceptInvite, hashToken, inviteMember, withdrawInvite } = require('../functions/src/invites.cjs');
const { removeMember } = require('../functions/src/members.cjs');
const { closeApplication, declineApplication, launchApplication } = require('../functions/src/reviewDecisions.cjs');
const { checkSiteErrors, listSiteErrors, readSiteErrors, resolveSiteErrors } = require('../functions/src/siteErrors.cjs');
const { createSignupLink, revokeSignupLink } = require('../functions/src/signupLinks.cjs');
const { saveAgreement, saveConsoleSettings } = require('../functions/src/consoleSettings.cjs');
const { NOW, ana, applicationDoc, fakeMailer, ops, quietLog, seededDb, signupTerms, validAnswers } = require('../functions/src/testData.cjs');

const PROJECT_ID = 'demo-console-repeat-actions';
const two = { uid: 'two', email: 'two@ccm.example' };
const ID = 'a'.repeat(32);
let environment;
let admin;
let db;
let mailer;
let started;
let dispatched;

const deps = () => ({
  db, mailProblem: async () => null, mailer, secrets: makeFakeSecrets(), log: quietLog(), now: () => NOW, publicUrl: 'https://console.example',
  startBuild: async (build) => { started.push(build.appId); },
  deployments: { repository: 'owner/repo', redeploy: async (environmentName) => { dispatched.push(environmentName); } },
});
const press = (action, body, user = ops) => action(deps(), { body, user });
const version = async (path) => confirmationVersion(await db.doc(path).get());
const exists = async (path) => (await db.doc(path).get()).exists;
const audit = async () => (await db.collection('console_audit').get()).docs.map((doc) => doc.data().action);
const mailTo = (status) => mailer.sent.filter((m) => m.status === status).map((m) => m.to);

/** The shared unit-test seed, written to the emulator. */
async function seed(extra = {}) {
  const fake = seededDb({ ...signupTerms(), ...extra });
  const batch = db.batch();
  for (const path of fake.paths()) batch.set(db.doc(path), fake.read(path));
  await batch.commit();
}

/**
 * Two people press at the same time and one of them presses again. One press
 * does the work; every other one is refused with a message and does nothing.
 */
async function expectOneRuns(run, codes) {
  const both = await Promise.allSettled([run(0), run(1)]);
  const again = await Promise.allSettled([run(0)]);
  const refused = [...both, ...again].filter((result) => result.status === 'rejected').map((result) => result.reason);
  expect(both.filter((result) => result.status === 'fulfilled'), String(refused[0]?.stack)).toHaveLength(1);
  expect(refused).toHaveLength(2);
  for (const error of refused) {
    expect(codes, error.message).toContain(error.code);
    expect(error.message).toMatch(/\.$/);
  }
}

beforeAll(async () => {
  // This suite must fail rather than fall through to a real project.
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
  environment = await initializeTestEnvironment({ projectId: PROJECT_ID });
  admin = initializeApp({ projectId: PROJECT_ID }, PROJECT_ID);
  db = getFirestore(admin);
});
beforeEach(async () => {
  await environment.clearFirestore();
  mailer = { ...fakeMailer(), async sendSignupLink(m) { this.sent.push({ kind: 'signup', ...m }); return { messageId: 'm1' }; } };
  started = [];
  dispatched = [];
});
afterAll(async () => {
  await db?.terminate();
  if (admin) await deleteApp(admin);
  await environment?.cleanup();
});

describe('a signup link', () => {
  const body = { organizationName: 'Example Press', recipientEmail: 'client@example.org', createId: ID };

  it('is made and emailed once under one form id', async () => {
    await seed();
    await expectOneRuns(() => press(createSignupLink, body), ['already-created']);
    expect((await db.collection('signup_links').get()).docs.map((doc) => doc.id)).toEqual([ID]);
    expect(mailer.sent).toHaveLength(1);
    expect(await audit()).toEqual(['create-signup-link']);
  });

  it('is made and emailed once for one address and organization, whatever form presses', async () => {
    await seed();
    // After a reload, or from a second operator, the form has another id.
    await expectOneRuns((n) => press(createSignupLink, { ...body, createId: `${'b'.repeat(31)}${n}` }, [ops, two][n]), ['link-open', 'already-created']);
    expect((await db.collection('signup_links').get()).size).toBe(1);
    expect((await db.collection('signup_link_keys').get()).size).toBe(1);
    expect(mailer.sent).toHaveLength(1);
    expect(await audit()).toEqual(['create-signup-link']);
  });

  it('is not made under an id the form did not make', async () => {
    await seed();
    for (const createId of ['short', '../x', 7, null]) {
      await expect(press(createSignupLink, { ...body, createId })).rejects.toMatchObject({ status: 400 });
    }
    expect((await db.collection('signup_links').get()).empty).toBe(true);
    expect(mailer.sent).toEqual([]);
  });

  it('is revoked once', async () => {
    await seed({ 'signup_links/l1': { organizationName: 'Example Press', status: 'open' } });
    const expectedVersion = await version('signup_links/l1');
    await expectOneRuns((n) => press(revokeSignupLink, { linkId: 'l1', expectedVersion }, [ops, two][n]), ['link-not-open']);
    expect(await audit()).toEqual(['revoke-signup-link']);
  });
});

describe('the console settings', () => {
  const settings = (region) => ({ gcpFolder: 'folders/123456789012', billingAccount: '012345-6789AB-CDEF01', region });

  it('are saved once by two pages opened together; the other page is told to reload', async () => {
    await seed();
    await expectOneRuns((n) => press(saveConsoleSettings, { settings: settings(['us-east1', 'us-west1'][n]), expectedRevision: 0 }, [ops, two][n]), ['stale-settings']);
    expect((await db.doc('console_config/settings').get()).data().revision).toBe(1);
    expect(await audit()).toEqual(['save-settings']);
  });

  it('keep one agreement text when two pages save different texts together', async () => {
    await seed();
    const current = (await db.doc('console_config/agreement').get()).data();
    const texts = ['The first new text.', 'The second new text.'];
    const both = await Promise.allSettled(texts.map((body, n) => press(saveAgreement, { agreement: { title: current.title, body }, expectedAgreementVersion: current.version }, [ops, two][n])));
    expect(both.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(both.find((result) => result.status === 'rejected').reason.code).toBe('stale-agreement');
    const versions = (await db.collection('console_config/agreement/versions').get()).docs.map((doc) => doc.data());
    expect(versions.map((version) => version.version).sort()).toEqual([current.version, current.version + 1]);
    expect(versions.find((version) => version.version === current.version).body).toBe(current.body);
    expect(texts).toContain((await db.doc('console_config/agreement').get()).data().body);
  });
});

describe('a request', () => {
  const NAME = { 'site_names/nclocal': { appId: 'a1', orgId: 'o1' } };
  const draft = () => seed({
    'applications/a1': applicationDoc(), ...NAME,
    'signup_links/paid-o1': { status: 'used', appId: 'a1', orgId: 'o1', usedBy: 'ana' },
  });

  it('is accepted once: one record, one build and one copy of the agreement', async () => {
    await draft();
    const body = { orgId: 'o1', appId: 'a1', accept: true, name: 'Ana Owner', legalName: 'NC Local Inc.', title: 'Director', version: 1 };
    await expectOneRuns(() => press(acceptAgreement, body, ana), ['locked']);
    expect((await db.collection('agreement_acceptances').get()).size).toBe(1);
    expect(started).toEqual(['a1']);
    expect(mailer.sent.filter((m) => m.kind === 'agreement')).toHaveLength(1);
    expect(mailTo('approved')).toEqual(['ana@example.org']);
  });

  it('is withdrawn once, with one email', async () => {
    await draft();
    const body = { orgId: 'o1', appId: 'a1', expectedVersion: await version('applications/a1') };
    await expectOneRuns(() => press(withdrawApplication, body, ana), ['locked']);
    expect(mailTo('withdrawn')).toEqual(['ana@example.org']);
    expect((await db.doc('applications/a1').get()).data().history).toHaveLength(2);
    expect(await exists('site_names/nclocal')).toBe(false);
  });

  it.each([
    ['declined', declineApplication, 'draft', {}],
    ['launched', launchApplication, 'ready', {}],
    ['declined', closeApplication, 'approved', { buildStart: { state: 'failed', at: new Date(NOW - 1000) } }],
  ])('is %s once by two operators, with one email', async (status, action, from, extra) => {
    await seed({ 'applications/a1': applicationDoc({ status: from, frozen: validAnswers(), ...extra }), ...NAME });
    const body = { appId: 'a1', revision: 1, note: 'A note.', expectedVersion: await version('applications/a1') };
    await expectOneRuns((n) => press(action, body, [ops, two][n]), ['status-changed']);
    expect(mailTo(status)).toEqual(['ana@example.org']);
    const stored = (await db.doc('applications/a1').get()).data();
    expect([stored.status, stored.history.length]).toEqual([status, 2]);
  });

  it('is deleted as spam once', async () => {
    await draft();
    const body = { appId: 'a1', confirm: true, expectedVersion: await version('applications/a1') };
    const both = await Promise.allSettled([press(deleteSpamApplication, body), press(deleteSpamApplication, body, two)]);
    expect(both.some((result) => result.status === 'fulfilled')).toBe(true);
    await expect(press(deleteSpamApplication, body)).rejects.toMatchObject({ status: 404 });
    expect(await exists('applications/a1')).toBe(false);
    expect(await audit()).toEqual(['delete-spam']);
  });
});

describe('an organization', () => {
  it('is deleted once', async () => {
    await seed();
    const { body: preview } = await press(deleteOrganization, { orgId: 'o2', preview: true });
    const body = { orgId: 'o2', confirm: true, expectedVersion: preview.confirmationVersion };
    await expectOneRuns((n) => press(deleteOrganization, body, [ops, two][n]), ['not-found']);
    expect([await exists('organizations/o1'), await exists('organizations/o2')]).toEqual([true, false]);
    expect(await audit()).toEqual(['delete-organization']);
  });

  it('loses a member once', async () => {
    await seed();
    const body = { orgId: 'o1', uid: 'ben', expectedVersion: await version('organizations/o1/members/ben') };
    await expectOneRuns(() => press(removeMember, body, ana), ['not-found']);
    expect((await db.collection('organizations/o1/members').get()).docs.map((doc) => doc.id)).toEqual(['ana']);
  });

  it('keeps one Owner when its two Owners remove each other at the same time', async () => {
    await seed({ 'organizations/o1/members/ben': { uid: 'ben', email: 'ben@example.org', role: 'owner' } });
    const [anaSeen, benSeen] = [await version('organizations/o1/members/ana'), await version('organizations/o1/members/ben')];
    const both = await Promise.allSettled([
      press(removeMember, { orgId: 'o1', uid: 'ben', expectedVersion: benSeen }, ana),
      press(removeMember, { orgId: 'o1', uid: 'ana', expectedVersion: anaSeen }, { uid: 'ben', email: 'ben@example.org' }),
    ]);
    expect(both.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect((await db.collection('organizations/o1/members').get()).size).toBe(1);
  });
});

describe('a teammate invite', () => {
  const sam = { uid: 'sam', email: 'sam@example.org' };
  const token = 't'.repeat(43);
  const withInvite = () => seed({
    'invites/i1': { orgId: 'o1', email: sam.email, role: 'editor', tokenHash: hashToken(token), status: 'pending', createdAt: new Date(NOW - 1000), expiresAt: new Date(NOW + 1000) },
  });

  it('is withdrawn once', async () => {
    await withInvite();
    await expectOneRuns(() => press(withdrawInvite, { orgId: 'o1', inviteId: 'i1' }, ana), ['invite-not-open']);
    expect((await db.doc('invites/i1').get()).data()).toMatchObject({ status: 'withdrawn', withdrawnBy: 'ana' });
  });

  it('is accepted or withdrawn, never both, when the two meet', async () => {
    // Each side goes first once.
    for (const order of [[0, 1], [1, 0]]) {
      await environment.clearFirestore();
      await withInvite();
      const runs = [
        () => press(withdrawInvite, { orgId: 'o1', inviteId: 'i1' }, ana),
        () => press(acceptInvite, { inviteId: 'i1', token }, sam),
      ];
      const both = [];
      await Promise.all(order.map(async (n) => { [both[n]] = await Promise.allSettled([runs[n]()]); }));
      const [withdrawn, accepted] = both.map((result) => result.status === 'fulfilled');
      expect(withdrawn, String(both.map((result) => result.reason))).toBe(!accepted);
      expect((await db.doc('invites/i1').get()).data().status).toBe(accepted ? 'accepted' : 'withdrawn');
      expect(await exists('organizations/o1/members/sam')).toBe(accepted);
      expect(both.find((result) => result.reason).reason.code).toBe(accepted ? 'invite-used' : 'invite-invalid');
    }
  });

  it.each([
    ['withdrawn', () => press(withdrawInvite, { orgId: 'o1', inviteId: 'i1' }, ana)],
    ['accepted', () => press(acceptInvite, { inviteId: 'i1', token }, sam)],
  ])('stays %s when a new link to the same address finishes at the same time', async (status, meet) => {
    await withInvite();
    // The other action comes in after the new link has read the open invites, and gets time to finish first.
    let met;
    const pause = async () => {
      if (!mailer.sent.length) return;
      met ??= Promise.allSettled([meet()]);
      await Promise.race([met, new Promise((resolve) => { setTimeout(resolve, 500); })]);
    };
    const slow = new Proxy(db, {
      get(target, key) {
        if (key === 'batch') {
          return () => {
            const batch = target.batch();
            const commit = batch.commit.bind(batch);
            batch.commit = async () => { await pause(); return commit(); };
            return batch;
          };
        }
        if (key === 'runTransaction') {
          return (body) => target.runTransaction(async (tx) => {
            const result = await body(tx);
            await pause();
            return result;
          });
        }
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    await inviteMember({ ...deps(), db: slow }, { body: { orgId: 'o1', email: sam.email, role: 'editor', replaces: 'i1' }, user: ana });
    const [result] = await met;
    expect((await db.doc('invites/i1').get()).data().status).toBe(result.status === 'fulfilled' ? status : 'replaced');
  });
});

describe('a deploy', () => {
  it('starts once for two operators', async () => {
    await seed({
      'applications/a1': applicationDoc({ status: 'launched' }),
      'console_builds/a1': { state: 'done', resources: { environment: 'nclocal' } },
    });
    const body = { appId: 'a1', environment: 'nclocal', confirm: true, expectedVersion: await version('applications/a1') };
    const both = await Promise.allSettled([press(redeploySite, body), press(redeploySite, body, two)]);
    expect(both.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    await expect(press(redeploySite, body)).rejects.toMatchObject({ status: 409 });
    expect(dispatched).toEqual(['nclocal']);
    expect(await audit()).toEqual(['site-redeploy-requested']);
  });
});

it('Check now pressed by two people starts one run, and each site is read once more', async () => {
  await seed({ 'applications/site1': { status: 'launched' }, 'console_builds/site1': { state: 'done', resources: { projectId: 'event-one', region: 'us-central1' } } });
  const asked = [];
  const fetch = async (url) => { asked.push(url); return { ok: true, status: 200, json: async () => ({ open: 2, newInLastDay: 1, rows: [] }) }; };
  const runs = [];
  const check = (user, at) => checkSiteErrors({ ...deps(), now: () => at, dispatchWorkflow: async (name) => { runs.push(name); } }, { user });
  const read = (at) => readSiteErrors({ ...deps(), fetch, now: () => at }, 'site-token');
  const first = await read(NOW);
  expect(first).toEqual({ attention: true, checkedAt: new Date(NOW).toISOString() });
  const sites = asked.length;
  await Promise.all([check(ops, NOW + 1000), check(two, NOW + 1000)]);
  await check(ops, NOW + 2000);
  expect(runs).toEqual(['emailReconcile']);
  await read(NOW + 60_000);
  await read(NOW + 120_000);
  expect(asked).toHaveLength(sites * 2);
  const { body } = await listSiteErrors({ ...deps(), now: () => NOW + 120_000 }, { user: ops });
  expect(body.waiting).toBe(false);
  expect(body.sites.find((site) => site.id === 'event-one')).toMatchObject({ open: 2, newInLastDay: 1, state: 'ok', late: false });
});

it('Resolve pressed by two people on two tabs asks the site once, up to the newest time shown', async () => {
  await seed({ 'applications/site1': { status: 'launched' }, 'console_builds/site1': { state: 'done', resources: { projectId: 'event-one', region: 'us-central1' } } });
  const rows = [{ kind: 'client-error', route: '/schedule', firstSeenAt: NOW - 5000, lastSeenAt: NOW - 5000 }];
  const sent = [];
  let answer = { open: 1, newInLastDay: 1, rows, resolved: [] };
  const fetch = async (url, options) => {
    if (url.includes('event-one')) sent.push(...JSON.parse(options.body).resolve);
    return { ok: true, status: 200, json: async () => answer };
  };
  const runs = [];
  const read = (at) => readSiteErrors({ ...deps(), fetch, now: () => at }, 'site-token');
  const resolve = (user, seenAt) => resolveSiteErrors(
    { ...deps(), now: () => NOW + 1000, dispatchWorkflow: async (name) => { runs.push(name); } },
    { user, body: { site: 'event-one', route: '/schedule', seenAt: new Date(seenAt).toISOString() } },
  );
  await read(NOW);
  await Promise.all([resolve(ops, NOW), resolve(two, NOW)]);
  await resolve(two, NOW - 60_000);
  expect(runs).toEqual(['emailReconcile']);
  expect((await audit()).filter((action) => action === 'resolve-site-errors')).toHaveLength(1);
  answer = { open: 0, newInLastDay: 0, rows: [], resolved: [{ count: 1, done: true }] };
  await read(NOW + 60_000);
  await read(NOW + 120_000);
  expect(sent).toEqual([{ route: '/schedule', through: NOW }]);
  const { body } = await listSiteErrors({ ...deps(), now: () => NOW + 120_000 }, { user: ops });
  expect(body.waiting).toBe(false);
});

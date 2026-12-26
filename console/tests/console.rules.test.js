// console/firestore.rules on the real Firestore emulator (ADR 0007).
//
// The console's functions own every write. A client may read only its own
// organization and its members; an operator (console_config/operators) may
// read every organization; nobody writes members, invites, operators or
// rate limits from the browser. The suite runs under its own demo project
// id, so the client rules suites on the same emulator are not affected.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where,
} from 'firebase/firestore';
import enrollment from '../functions/src/clientHostEnrollment.cjs';

const PROJECT_ID = 'demo-eventrunner-console';

let testEnv;

/** A signed-in browser client. */
function client(uid, email, verified = true) {
  return testEnv.authenticatedContext(uid, { email, email_verified: verified }).firestore();
}

const ana = () => client('ana', 'ana@example.org');
const ben = () => client('ben', 'ben@example.org');
const stranger = () => client('zed', 'zed@example.org');
const operator = () => client('ops', 'Ops@CCM.example');

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync('console/firestore.rules', 'utf8') },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'console_config/operators'), { emails: ['ops@ccm.example'] });
    await setDoc(doc(db, 'organizations/o1'), { name: 'Org one', createdBy: 'ana' });
    await setDoc(doc(db, 'organizations/o1/members/ana'), { uid: 'ana', email: 'ana@example.org', role: 'owner' });
    await setDoc(doc(db, 'organizations/o1/members/ben'), { uid: 'ben', email: 'ben@example.org', role: 'editor' });
    await setDoc(doc(db, 'organizations/o2'), { name: 'Org two', createdBy: 'cy' });
    await setDoc(doc(db, 'organizations/o2/members/cy'), { uid: 'cy', email: 'cy@example.org', role: 'owner' });
    await setDoc(doc(db, 'invites/i1'), { orgId: 'o1', email: 'dee@example.org', role: 'editor', tokenHash: 'h', status: 'pending' });
    await setDoc(doc(db, 'console_rate_limits/invite-org-o1'), { count: 1 });
    await setDoc(doc(db, 'site_error_checks/event-demo'), { open: 1 });
    await setDoc(doc(db, 'site_error_resolves/event-demo'), { open: 1 });
    await setDoc(doc(db, 'applications/a1'), { orgId: 'o1', status: 'draft', answers: {} });
    await setDoc(doc(db, 'applications/a2'), { orgId: 'o2', status: 'approved', answers: {} });
    await setDoc(doc(db, 'site_names/nclocal'), { appId: 'a1', orgId: 'o1' });
    await setDoc(doc(db, 'console_connections/a1'), { stripe: { accountId: 'acct_client1', connectedBy: 'ana' } });
    await setDoc(doc(db, 'console_builds/a1'), { state: 'failed' });
    await setDoc(doc(db, 'console_stripe_routes/acct_client1'), { appId: 'a1', projectId: 'er-show', region: 'us-central1' });
    await setDoc(doc(db, 'console_connection_states/h1'), { uid: 'ana', appId: 'a1', provider: 'stripe' });
    await setDoc(doc(db, 'console_token_deletions/a1'), { connected: [] });
    await setDoc(doc(db, 'console_config/settings'), { gcpFolder: 'folders/123456789012', billingAccount: '012345-6789AB-CDEF01', region: 'us-central1' });
    await setDoc(doc(db, 'console_audit/e1'), { action: 'delete-spam', appId: 'a9', by: 'ops' });
    await setDoc(doc(db, 'console_config/agreement'), { version: 1, title: 'Test agreement', body: 'Test text.', sha256: 'h' });
    await setDoc(doc(db, 'console_config/agreement/versions/1'), { version: 1, title: 'Test agreement', body: 'Test text.', sha256: 'h' });
    await setDoc(doc(db, 'console_config/agreementSmallEvents'), { version: 1, title: 'Test agreement', body: 'Test text.', sha256: 'h' });
    await setDoc(doc(db, 'console_config/agreementSmallEvents/versions/1'), { version: 1, title: 'Test agreement', body: 'Test text.', sha256: 'h' });
    await setDoc(doc(db, 'agreement_acceptances/r1'), { version: 1, sha256: 'h', typedName: 'Ana Owner', email: 'ana@example.org', uid: 'ana', orgId: 'o1', appId: 'a1' });
    await setDoc(doc(db, 'signup_links/l1'), { organizationName: 'NC Local', tokenHash: 'h', status: 'open', createdBy: 'ops' });
    await setDoc(doc(db, 'signup_link_keys/k1'), { linkId: 'l1' });
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

describe('connected accounts', () => {
  it('nobody reads or writes the account ids or the half-finished connections from the browser, operators included', async () => {
    for (const db of [ana(), ben(), stranger(), operator()]) {
      await assertFails(getDoc(doc(db, 'console_connections/a1')));
      await assertFails(getDocs(collection(db, 'console_connections')));
      await assertFails(setDoc(doc(db, 'console_connections/a1'), { stripe: { accountId: 'acct_other' } }));
      await assertFails(deleteDoc(doc(db, 'console_connections/a1')));
      await assertFails(getDoc(doc(db, 'console_builds/a1')));
      await assertFails(getDoc(doc(db, 'console_stripe_routes/acct_client1')));
      await assertFails(getDocs(collection(db, 'console_stripe_routes')));
      await assertFails(setDoc(doc(db, 'console_stripe_routes/acct_other'), { appId: 'a1' }));
      await assertFails(deleteDoc(doc(db, 'console_stripe_routes/acct_client1')));
      await assertFails(getDocs(collection(db, 'console_builds')));
      await assertFails(setDoc(doc(db, 'console_builds/a1'), { state: 'done' }));
      await assertFails(getDoc(doc(db, 'console_connection_states/h1')));
      await assertFails(getDoc(doc(db, 'console_token_deletions/a1')));
      await assertFails(getDocs(collection(db, 'console_connection_states')));
      await assertFails(setDoc(doc(db, 'console_connection_states/h2'), { uid: 'zed' }));
    }
  });
});

describe('event mount reservations', () => {
  it('keeps host approvals and routes private even for browser operators', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'console_client_hosts/client.example.test'), { revision: 1 });
      await setDoc(doc(db, 'console_event_mounts/a1'), { state: 'enrolled' });
    });
    for (const db of [ana(), operator()]) {
      for (const path of ['console_client_hosts/client.example.test', 'console_event_mounts/a1']) {
        await assertFails(getDoc(doc(db, path)));
        await assertFails(setDoc(doc(db, path), { state: 'published' }));
      }
    }
  });

  it('lets just one concurrent reservation claim overlapping routes on an approved host', async () => {
    const admin = initializeApp({ projectId: PROJECT_ID }, 'mount-reservation-test');
    try {
      const db = getFirestore(admin);
      const host = 'client.example.test';
      const fixtures = [
        { appId: 'a1', orgId: 'o1', user: { uid: 'ana' }, path: 'events' },
        { appId: 'a2', orgId: 'o2', user: { uid: 'cy' }, path: 'events/summit' },
      ];
      const batch = db.batch();
      batch.set(db.doc(`console_client_hosts/${host}`), { host, revision: 1, authority: { reference: 'fixture' } });
      for (const { appId, orgId } of fixtures) {
        batch.set(db.doc(`applications/${appId}`), { orgId, status: 'ready' });
        batch.set(db.doc(`console_builds/${appId}`), { resources: { projectId: `event-project-${appId}`, site: `event-site-${appId}` } });
      }
      await batch.commit();
      await Promise.all(fixtures.map(({ appId, orgId, user, path }) => enrollment.consentEventMount({ db }, {
        body: { orgId, appId, publicBase: `https://${host}/${path}/`, confirm: true }, user,
      })));
      const results = await Promise.allSettled(fixtures.map(({ appId, path }) => enrollment.manageEventMount({ db }, {
        body: { appId, action: 'enroll', publicBase: `https://${host}/${path}/` },
        user: { uid: 'ops', email: 'ops@ccm.example' },
      })));
      expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(results.find(({ status }) => status === 'rejected')?.reason).toMatchObject({ code: 'mount-conflict' });
      expect((await db.collection('console_event_mounts').where('host', '==', host).get()).size).toBe(1);
    } finally {
      await deleteApp(admin);
    }
  });
});

describe('members read their own organization', () => {
  it('an Owner and an Editor read the organization and its members', async () => {
    for (const db of [ana(), ben()]) {
      await assertSucceeds(getDoc(doc(db, 'organizations/o1')));
      await assertSucceeds(getDocs(collection(db, 'organizations/o1/members')));
      await assertSucceeds(getDoc(doc(db, 'organizations/o1/members/ana')));
    }
  });

  it('a member cannot read another organization or its members', async () => {
    await assertFails(getDoc(doc(ana(), 'organizations/o2')));
    await assertFails(getDocs(collection(ana(), 'organizations/o2/members')));
    await assertFails(getDoc(doc(ana(), 'organizations/o2/members/cy')));
  });

  it('a member cannot list every organization or query members across organizations', async () => {
    await assertFails(getDocs(collection(ana(), 'organizations')));
    await assertFails(getDocs(query(collectionGroup(ana(), 'members'), where('uid', '==', 'ana'))));
  });

  it('a stranger, a signed-out visitor and an unverified member read nothing', async () => {
    await assertFails(getDoc(doc(stranger(), 'organizations/o1')));
    await assertFails(getDocs(collection(stranger(), 'organizations/o1/members')));
    const signedOut = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(signedOut, 'organizations/o1')));
    const unverified = client('ana', 'ana@example.org', false);
    await assertFails(getDoc(doc(unverified, 'organizations/o1')));
    await assertFails(getDocs(collection(unverified, 'organizations/o1/members')));
  });
});

describe('operators read every organization', () => {
  it('an operator reads and lists every organization and member, with any letter case in the email', async () => {
    const db = operator();
    await assertSucceeds(getDoc(doc(db, 'organizations/o2')));
    await assertSucceeds(getDocs(collection(db, 'organizations')));
    await assertSucceeds(getDocs(collection(db, 'organizations/o2/members')));
    await assertSucceeds(getDocs(collectionGroup(db, 'members')));
  });

  it('an operator with an unverified email is not an operator', async () => {
    const db = client('ops', 'ops@ccm.example', false);
    await assertFails(getDoc(doc(db, 'organizations/o2')));
    await assertFails(getDocs(collection(db, 'organizations')));
  });

  it('nobody reads the allowlist, invites or rate limits from the browser', async () => {
    for (const db of [ana(), operator()]) {
      await assertFails(getDoc(doc(db, 'console_config/operators')));
      await assertFails(getDoc(doc(db, 'invites/i1')));
      await assertFails(getDocs(collection(db, 'invites')));
      await assertFails(getDoc(doc(db, 'console_rate_limits/invite-org-o1')));
      await assertFails(getDoc(doc(db, 'site_error_checks/event-demo')));
      await assertFails(getDoc(doc(db, 'site_error_resolves/event-demo')));
    }
  });
});

describe('a view-only person reads what an operator reads', () => {
  const viewer = () => client('vi', 'Vi@CCM.example');
  const lists = (data) => testEnv.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'console_config/operators'), data));

  it('reads every organization, member, request and audit record, and writes none', async () => {
    await assertFails(getDoc(doc(viewer(), 'organizations/o2')));
    await lists({ emails: ['ops@ccm.example'], viewers: ['vi@ccm.example'] });
    const db = viewer();
    await assertSucceeds(getDocs(collection(db, 'organizations')));
    await assertSucceeds(getDocs(collectionGroup(db, 'members')));
    await assertSucceeds(getDocs(collection(db, 'applications')));
    await assertSucceeds(getDocs(collection(db, 'console_audit')));
    await assertFails(getDoc(doc(db, 'console_config/operators')));
    await assertFails(setDoc(doc(db, 'console_config/operators'), { emails: ['vi@ccm.example'] }));
    await assertFails(updateDoc(doc(db, 'organizations/o2'), { name: 'Renamed' }));
    await assertFails(updateDoc(doc(db, 'applications/a1'), { status: 'approved' }));
    await assertFails(deleteDoc(doc(db, 'console_audit/e1')));
    await assertFails(getDocs(collection(client('vi', 'vi@ccm.example', false), 'organizations')));
  });

  it('one malformed or missing list does not change the other', async () => {
    for (const viewers of [null, 'vi@ccm.example', 7]) {
      await lists({ emails: ['ops@ccm.example'], viewers });
      await assertSucceeds(getDocs(collection(operator(), 'organizations')));
      await assertFails(getDocs(collection(viewer(), 'organizations')));
    }
    await lists({ viewers: ['vi@ccm.example'] });
    await assertSucceeds(getDocs(collection(viewer(), 'organizations')));
    await assertFails(getDocs(collection(operator(), 'organizations')));
  });
});

describe('no client writes', () => {
  it('an Owner cannot change the organization, add or change members, or remove one', async () => {
    const db = ana();
    await assertFails(updateDoc(doc(db, 'organizations/o1'), { name: 'Renamed' }));
    await assertFails(setDoc(doc(db, 'organizations/o3'), { name: 'New', createdBy: 'ana' }));
    await assertFails(setDoc(doc(db, 'organizations/o1/members/zed'), { uid: 'zed', email: 'zed@example.org', role: 'owner' }));
    await assertFails(updateDoc(doc(db, 'organizations/o1/members/ben'), { role: 'owner' }));
    await assertFails(deleteDoc(doc(db, 'organizations/o1/members/ben')));
  });

  it('a stranger cannot add themselves to an organization', async () => {
    await assertFails(setDoc(doc(stranger(), 'organizations/o1/members/zed'), { uid: 'zed', email: 'zed@example.org', role: 'owner' }));
  });

  it('nobody writes invites, the allowlist or rate limits, operators included', async () => {
    for (const db of [ana(), operator(), stranger()]) {
      await assertFails(setDoc(doc(db, 'invites/i2'), { orgId: 'o1', email: 'x@example.org', role: 'owner', status: 'pending' }));
      await assertFails(updateDoc(doc(db, 'invites/i1'), { status: 'accepted' }));
      await assertFails(setDoc(doc(db, 'console_config/operators'), { emails: ['zed@example.org'] }));
      await assertFails(setDoc(doc(db, 'console_rate_limits/invite-org-o1'), { count: 0 }));
      await assertFails(setDoc(doc(db, 'site_error_checks/event-demo'), { open: 0 }));
      await assertFails(setDoc(doc(db, 'site_error_resolves/event-demo'), { open: 0 }));
    }
  });

  it('an operator cannot change a client team either', async () => {
    const db = operator();
    await assertFails(updateDoc(doc(db, 'organizations/o2/members/cy'), { role: 'editor' }));
    await assertFails(updateDoc(doc(db, 'organizations/o2'), { name: 'Renamed' }));
  });
});

describe('guided-setup requests', () => {
  it('an Owner and an Editor read and list their own organization\'s requests', async () => {
    for (const db of [ana(), ben()]) {
      await assertSucceeds(getDoc(doc(db, 'applications/a1')));
      await assertSucceeds(getDocs(query(collection(db, 'applications'), where('orgId', '==', 'o1'))));
    }
  });

  it('a member cannot read or list another organization\'s requests, or list them all', async () => {
    await assertFails(getDoc(doc(ana(), 'applications/a2')));
    await assertFails(getDocs(query(collection(ana(), 'applications'), where('orgId', '==', 'o2'))));
    await assertFails(getDocs(collection(ana(), 'applications')));
  });

  it('a stranger, a signed-out visitor and an unverified member read no request', async () => {
    await assertFails(getDoc(doc(stranger(), 'applications/a1')));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'applications/a1')));
    await assertFails(getDoc(doc(client('ana', 'ana@example.org', false), 'applications/a1')));
  });

  it('an operator reads and lists every request', async () => {
    await assertSucceeds(getDoc(doc(operator(), 'applications/a2')));
    await assertSucceeds(getDocs(collection(operator(), 'applications')));
  });

  it('nobody reads web-address names from the browser', async () => {
    for (const db of [ana(), operator(), stranger()]) {
      await assertFails(getDoc(doc(db, 'site_names/nclocal')));
      await assertFails(getDocs(collection(db, 'site_names')));
    }
  });

  it('nobody writes a request or a web-address name, operators included', async () => {
    for (const db of [ana(), ben(), operator(), stranger()]) {
      await assertFails(setDoc(doc(db, 'applications/a3'), { orgId: 'o1', status: 'draft' }));
      await assertFails(updateDoc(doc(db, 'applications/a1'), { status: 'approved' }));
      await assertFails(deleteDoc(doc(db, 'applications/a1')));
      await assertFails(setDoc(doc(db, 'site_names/mine'), { appId: 'a1', orgId: 'o1' }));
      await assertFails(deleteDoc(doc(db, 'site_names/nclocal')));
    }
  });
});

describe('operator review (P7)', () => {
  it('an operator reads every application and the audit log', async () => {
    const db = operator();
    await assertSucceeds(getDoc(doc(db, 'applications/a1')));
    await assertSucceeds(getDocs(query(collection(db, 'applications'), where('status', '==', 'approved'))));
    await assertSucceeds(getDoc(doc(db, 'console_audit/e1')));
    await assertSucceeds(getDocs(collection(db, 'console_audit')));
  });

  it('a client, a stranger and an unverified operator read no audit record and get no new read of applications', async () => {
    const unverifiedOperator = client('ops', 'ops@ccm.example', false);
    for (const db of [ana(), ben(), stranger(), unverifiedOperator]) {
      await assertFails(getDocs(collection(db, 'applications')));
      await assertFails(getDoc(doc(db, 'console_audit/e1')));
      await assertFails(getDocs(collection(db, 'console_audit')));
    }
    await assertFails(getDoc(doc(stranger(), 'applications/a1')));
  });

  it('nobody reads the console settings from the browser', async () => {
    for (const db of [ana(), operator()]) {
      await assertFails(getDoc(doc(db, 'console_config/settings')));
    }
  });

  it('nobody writes applications, the audit log or the settings from the browser, operators included', async () => {
    for (const db of [ana(), operator(), stranger()]) {
      await assertFails(updateDoc(doc(db, 'applications/a1'), { status: 'approved' }));
      await assertFails(setDoc(doc(db, 'applications/a2'), { orgId: 'o1', status: 'approved' }));
      await assertFails(deleteDoc(doc(db, 'applications/a1')));
      await assertFails(setDoc(doc(db, 'console_audit/e2'), { action: 'delete-spam', appId: 'a1', by: 'ops' }));
      await assertFails(deleteDoc(doc(db, 'console_audit/e1')));
      await assertFails(setDoc(doc(db, 'console_config/settings'), { gcpFolder: 'folders/1', billingAccount: 'x', region: 'x' }));
    }
  });
});

describe('the agreement and the signup links', () => {
  const PATHS = [
    'console_config/agreement',
    'console_config/agreement/versions/1',
    'console_config/agreementSmallEvents',
    'console_config/agreementSmallEvents/versions/1',
    'agreement_acceptances/r1',
    'signup_links/l1',
    'signup_link_keys/k1',
  ];

  it('nobody reads the agreement, an acceptance record or a signup link from the browser, operators included', async () => {
    for (const db of [ana(), ben(), stranger(), operator()]) {
      for (const path of PATHS) await assertFails(getDoc(doc(db, path)));
      await assertFails(getDocs(collection(db, 'agreement_acceptances')));
      await assertFails(getDocs(collection(db, 'signup_links')));
      await assertFails(getDocs(collection(db, 'signup_link_keys')));
    }
  });

  it('nobody writes, changes or deletes them from the browser, operators included', async () => {
    for (const db of [ana(), stranger(), operator()]) {
      for (const path of PATHS) {
        await assertFails(setDoc(doc(db, path), { version: 9 }));
        await assertFails(updateDoc(doc(db, path), { version: 9 }));
        await assertFails(deleteDoc(doc(db, path)));
      }
      await assertFails(setDoc(doc(db, 'agreement_acceptances/forged'), { version: 1, typedName: 'Forged', uid: 'ana' }));
      await assertFails(setDoc(doc(db, 'console_config/agreement/versions/2'), { version: 2, body: 'Forged.' }));
      await assertFails(setDoc(doc(db, 'signup_links/forged'), { organizationName: 'Forged', status: 'open' }));
    }
  });

  it('nobody starts a build from the browser', async () => {
    await assertFails(updateDoc(doc(ana(), 'applications/a1'), { status: 'approved' }));
    await assertFails(updateDoc(doc(operator(), 'applications/a1'), { agreementAcceptance: null }));
  });
});

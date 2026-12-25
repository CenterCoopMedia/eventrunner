'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { decideSeedWrite, decideConfigWrite, mergeAdminEmails, mergeConfigDoc } = require('./idempotency.cjs');

test('an absent doc is created', () => {
  assert.equal(decideSeedWrite(null).action, 'create');
  assert.equal(decideSeedWrite(undefined).action, 'create');
});

test('a still-seeded doc is refreshed', () => {
  assert.equal(decideSeedWrite({ seeded: true, value: '[Replace] x' }).action, 'overwrite');
});

test('a client-edited doc is never overwritten — not even under --force', () => {
  const edited = { seeded: false, value: 'Our real copy' };
  assert.equal(decideSeedWrite(edited).action, 'skip');
  assert.equal(decideSeedWrite(edited, { force: true }).action, 'skip');
  // A doc that never carried the flag at all (client-authored) is the same case.
  assert.equal(decideSeedWrite({ value: 'Client page' }, { force: true }).action, 'skip');
});

test('config docs are left alone on re-run unless --force is passed', () => {
  const existing = { name: 'Client edited' };
  const next = { name: 'Seeded' };
  assert.equal(decideConfigWrite({ docId: 'event', existing, next }).action, 'skip');
  assert.equal(decideConfigWrite({ docId: 'event', existing, next, force: true }).action, 'overwrite');
});

test('refreshing an existing site keeps its ticket approval choices', () => {
  const next = { autoApproveTicketHolders: true, autoApproveFreeTickets: false, schedule: true };
  for (const existing of [{ autoApproveTicketHolders: false, autoApproveFreeTickets: true }, { autoApproveTicketHolders: false }, {}]) {
    const { value } = decideConfigWrite({ docId: 'features', existing, next, force: true });
    assert.deepEqual(value, { ...existing, schedule: true });
  }
  assert.deepEqual(decideConfigWrite({ docId: 'features', existing: null, next }).value, next);
});

test('refreshing an existing site keeps its phone header, home look, schedule layout and Attendees page, also when it never chose', () => {
  const next = { mode: 'light', phoneHeader: 'auto', homeLook: 'centered', scheduleLayout: 'cards', attendeesPage: 'people-first' };
  for (const existing of [
    { phoneHeader: 'language', homeLook: 'plain', scheduleLayout: 'list', attendeesPage: 'feed-first' },
    { homeLook: 'centered' },
    {},
  ]) {
    const { value } = decideConfigWrite({ docId: 'theme', existing, next, force: true });
    assert.deepEqual(value, { ...existing, mode: 'light' });
  }
  assert.deepEqual(decideConfigWrite({ docId: 'theme', existing: null, next }).value, next);
});

test('refreshing an existing site keeps where people register, also when it never chose (issue 2721)', () => {
  const next = { name: 'Summit', registration: { externalUrl: null, registerAt: 'site' } };
  const refreshed = (registration, seed = next) => decideConfigWrite({
    docId: 'event', existing: { name: 'Summit', registration }, next: seed, force: true,
  }).value.registration.registerAt;
  assert.equal(refreshed({ externalUrl: null }), null);
  assert.equal(refreshed(undefined), null);
  assert.equal(refreshed({ registerAt: 'none' }), 'none');
  assert.equal(refreshed({ registerAt: 'site' }), 'site');
  const url = 'https://register.example.org/';
  assert.equal(refreshed({ registerAt: 'link', externalUrl: url }, { registration: { externalUrl: url, registerAt: null } }), 'link');
  assert.equal(refreshed({ registerAt: 'link', externalUrl: url }), null, 'a link place needs a link');
  assert.equal(decideConfigWrite({ docId: 'event', existing: null, next }).value.registration.registerAt, 'site');

  // The Owners of a site that exists get no new email about requests until they turn it on.
  const emails = (registration) => decideConfigWrite({
    docId: 'event', existing: registration && { name: 'Summit', registration }, next: { name: 'Summit', registration: { requestEmails: true } }, force: true,
  }).value.registration.requestEmails;
  assert.equal(emails(null), true);
  assert.equal(emails({ registerAt: 'site' }), undefined);
  assert.equal(emails({ registerAt: 'site', requestEmails: false }), false);
});

test('a --force refresh never takes back what another writer owns', () => {
  const existing = {
    name: 'Client edited',
    sender: {
      email: 'a@example.org',
      domainVerified: true,
      domainVerifiedAt: '2027-01-01',
      domainVerifiedBy: 'dns',
      domainVerifiedDomain: 'example.org',
    },
    legal: { reviewRequired: false },
    announcedAt: '2027-02-01T00:00:00',
    archivedAt: null,
    auth: { googleProviderEnabled: true, authorizedDomainsConfigured: true },
  };
  const next = {
    name: 'Seeded',
    sender: { email: 'a@example.org', domainVerified: false, domainVerifiedAt: null, domainVerifiedBy: null, domainVerifiedDomain: null },
    legal: { reviewRequired: true },
    announcedAt: null,
    archivedAt: null,
    auth: { googleProviderEnabled: false, authorizedDomainsConfigured: false },
  };
  const { value } = decideConfigWrite({ docId: 'event', existing, next, force: true });
  assert.equal(value.name, 'Seeded', 'seeded fields do refresh');
  assert.equal(value.sender.domainVerified, true, 'verify-sender-domain.cjs owns this');
  assert.equal(value.sender.domainVerifiedAt, '2027-01-01');
  assert.equal(value.sender.domainVerifiedBy, 'dns', 'the whole verification record is one writer’s');
  assert.equal(value.sender.domainVerifiedDomain, 'example.org');
  assert.equal(value.legal.reviewRequired, false, 'admin Settings owns this');
  assert.equal(value.announcedAt, '2027-02-01T00:00:00', 'the lifecycle stamp is editorial');
  assert.equal(value.auth.googleProviderEnabled, true, 'the operator attestation stands');
});

test('mergeConfigDoc does not mutate its inputs', () => {
  const existing = { legal: { reviewRequired: false } };
  const next = { legal: { reviewRequired: true }, name: 'x' };
  mergeConfigDoc(existing, next);
  assert.equal(next.legal.reviewRequired, true);
});

test('admin emails are additive, lowercased, and de-duplicated', () => {
  const merged = mergeAdminEmails(
    { adminEmails: ['granted-in-ui@example.org'] },
    { adminEmails: ['Ops@Example.org', 'granted-in-ui@example.org'] },
  );
  assert.deepEqual(merged.adminEmails, ['granted-in-ui@example.org', 'ops@example.org']);
});

test('a mis-normalized stored admin list is rewritten, not skipped on a matching count', () => {
  // firestore.rules compares against request.auth.token.email.lower(), so a
  // stored "Ops@Example.org" is an admin who can never authenticate. A
  // length-only comparison would call that list unchanged and leave it.
  const decision = decideConfigWrite({
    docId: 'bootstrap',
    existing: { adminEmails: ['Ops@Example.org'] },
    next: { adminEmails: ['ops@example.org'] },
  });
  assert.equal(decision.action, 'overwrite');
  assert.deepEqual(decision.value.adminEmails, ['ops@example.org']);
});

test('an unpublished editor draft protects a document whose live copy still looks seeded', () => {
  const liveSeeded = { seeded: true, value: '[Replace] x' };
  const editorDraft = { seeded: false, status: 'dirty', value: 'Unpublished rewrite' };
  assert.equal(decideSeedWrite(liveSeeded, { draft: editorDraft }).action, 'skip');
  assert.equal(decideSeedWrite(liveSeeded, { draft: editorDraft, force: true }).action, 'skip');
  // A draft that is still the seeded one is not an edit.
  assert.equal(decideSeedWrite(liveSeeded, { draft: { seeded: true } }).action, 'overwrite');
  // A draft-only document (never published) is protected the same way.
  assert.equal(decideSeedWrite(null, { draft: editorDraft }).action, 'skip');
  assert.equal(decideSeedWrite(null, { draft: null }).action, 'create');
});

test('bootstrap re-runs report skip when the admin list is unchanged', () => {
  const existing = { adminEmails: ['ops@example.org'] };
  const same = decideConfigWrite({ docId: 'bootstrap', existing, next: { adminEmails: ['ops@example.org'] } });
  assert.equal(same.action, 'skip');
  const added = decideConfigWrite({ docId: 'bootstrap', existing, next: { adminEmails: ['new@example.org'] } });
  assert.equal(added.action, 'overwrite');
  assert.deepEqual(added.value.adminEmails, ['ops@example.org', 'new@example.org']);
});

// ------------------------------------------------------- the two tiers (#186)

test('staff emails merge additively too, and an address promoted to operator leaves the staff list', () => {
  const merged = mergeAdminEmails(
    { adminEmails: ['ops@example.org'], staffEmails: ['granted-in-ui@example.org'] },
    { adminEmails: ['granted-in-ui@example.org'], staffEmails: ['Desk@Example.org'] },
  );
  assert.deepEqual(merged.adminEmails, ['ops@example.org', 'granted-in-ui@example.org']);
  assert.deepEqual(merged.staffEmails, ['desk@example.org']);
});

test('a bootstrap re-run keeps the staff a client granted through the UI, and reports skip when nothing moved', () => {
  const existing = { adminEmails: ['ops@example.org'], staffEmails: ['desk@example.org'], createdAt: 'x' };
  const same = decideConfigWrite({
    docId: 'bootstrap',
    existing,
    next: { adminEmails: ['ops@example.org'], staffEmails: [], createdAt: 'y' },
  });
  assert.equal(same.action, 'skip');
  assert.deepEqual(same.value.staffEmails, ['desk@example.org']);

  const added = decideConfigWrite({
    docId: 'bootstrap',
    existing,
    next: { adminEmails: ['ops@example.org'], staffEmails: ['new-desk@example.org'] },
  });
  assert.equal(added.action, 'overwrite');
  assert.deepEqual(added.value.staffEmails, ['desk@example.org', 'new-desk@example.org']);
  assert.equal(added.value.createdAt, 'x');
});

test('a bootstrap document from before the split (no staffEmails) merges to an empty staff list', () => {
  const decision = decideConfigWrite({
    docId: 'bootstrap',
    existing: { adminEmails: ['ops@example.org'] },
    next: { adminEmails: ['ops@example.org'], staffEmails: [] },
  });
  assert.equal(decision.action, 'skip');
  assert.deepEqual(decision.value.staffEmails, []);
});

test('a flagged doc another actor published or drafted is the client’s', () => {
  // Deployments from before the CMS cleared the flag on edit (adversarial
  // review, 2026-09-24) hold edited documents that still say seeded: true.
  // Who wrote the revision decides: the seed's own actor, or nobody
  // recorded, keeps it the seed's; anyone else makes it the client's.
  assert.equal(decideSeedWrite({ seeded: true, publishedBy: 'admin-uid' }).action, 'skip');
  assert.equal(decideSeedWrite({ seeded: true, publishedBy: 'admin-uid' }, { force: true }).action, 'skip');
  assert.equal(decideSeedWrite({ seeded: true, publishedBy: 'init-event-script' }).action, 'overwrite');
  assert.equal(
    decideSeedWrite({ seeded: true }, { draft: { seeded: true, updatedBy: 'editor@example.org', status: 'clean' } }).action,
    'skip',
  );
  assert.equal(
    decideSeedWrite({ seeded: true }, { draft: { seeded: true, updatedBy: 'init-event-script', status: 'clean' } }).action,
    'overwrite',
  );
});

test('finished words are the seed’s only when every recorded writer is the seed', () => {
  const written = { seeded: false, updatedBy: 'init-event-script' };
  assert.equal(decideSeedWrite(null, { draft: written }).action, 'create');
  assert.equal(decideSeedWrite({ seeded: false, publishedBy: 'init-event-script' }, { draft: written }).action, 'overwrite');
  assert.equal(decideSeedWrite({ seeded: false, publishedBy: 'admin-uid' }, { draft: written }).action, 'skip');
  assert.equal(decideSeedWrite({ seeded: false, publishedBy: 'init-event-script' }, { draft: { ...written, updatedBy: 'editor@example.org' } }).action, 'skip');
});

test('a build that runs again keeps the organizer profile that staff edited', () => {
  const existing = { name: 'Example Press Club', summary: 'Edited by staff.' };
  const next = { name: 'Example Press Club', summary: 'From signup.' };
  assert.deepEqual(decideConfigWrite({ docId: 'organizer', existing, next, force: true }).value, existing);
  assert.equal(decideConfigWrite({ docId: 'organizer', existing: null, next }).action, 'create');
});

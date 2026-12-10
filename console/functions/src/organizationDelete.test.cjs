'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { deleteOrganization } = require('./organizationDelete.cjs');
const { makeFakeDb, makeFakeSecrets } = require('./fakes.cjs');

const NOW = Date.parse('2026-11-13T12:00:00Z');
const ops = { uid: 'ops', email: 'ops@ccm.example' };

function seeded() {
  return makeFakeDb({
    'console_config/operators': { emails: [ops.email] },
    'organizations/unused': { name: 'Unused organization' },
    'organizations/unused/members/owner': { uid: 'owner', email: 'owner@example.org', role: 'owner' },
    'applications/draft': { orgId: 'unused', status: 'draft', history: [{ status: 'draft' }] },
    'site_names/reserved': { orgId: 'unused', appId: 'draft' },
  });
}

const deps = (db) => ({ db, secrets: makeFakeSecrets(), now: () => NOW, log: { error() {} } });

async function previewVersion(db) {
  const { body } = await deleteOrganization(deps(db), { body: { orgId: 'unused', preview: true }, user: ops });
  return body.confirmationVersion;
}

test('a delete without the version the preview read is refused and writes nothing', async () => {
  const db = seeded();
  const before = db.writes.length;
  await assert.rejects(
    deleteOrganization(deps(db), { body: { orgId: 'unused', confirm: true }, user: ops }),
    { status: 409, code: 'stale-confirmation' },
  );
  assert.equal(db.writes.length, before);
  for (const path of ['organizations/unused', 'organizations/unused/members/owner', 'applications/draft', 'site_names/reserved']) {
    assert.ok(db.read(path), path);
  }
  assert.deepEqual(db.paths('console_audit/'), []);
});

test('a delete confirmed before the organization changed is refused, and the fresh preview deletes it', async () => {
  const db = seeded();
  const stale = await previewVersion(db);
  await db.doc('organizations/unused/members/editor').set({ uid: 'editor', email: 'editor@example.org', role: 'editor' });
  await assert.rejects(
    deleteOrganization(deps(db), { body: { orgId: 'unused', confirm: true, expectedVersion: stale }, user: ops }),
    { status: 409, code: 'stale-confirmation' },
  );
  assert.ok(db.read('organizations/unused/members/editor'));
  const result = await deleteOrganization(deps(db), {
    body: { orgId: 'unused', confirm: true, expectedVersion: await previewVersion(db) }, user: ops,
  });
  assert.deepEqual(result.body, { orgId: 'unused', deleted: true });
  assert.equal(db.read('organizations/unused'), undefined);
  assert.equal(db.read('applications/draft'), undefined);
  assert.equal(db.read('site_names/reserved'), undefined);
});

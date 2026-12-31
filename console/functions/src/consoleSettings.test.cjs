'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  approvalDefaults, checkSettings, environmentFor, getConsoleSettings, normalizeBilling, normalizeFolder,
  normalizeProjectId, projectIdFor, readSignupTerms, saveAgreement, saveConsoleSettings, APPROVAL_FIELDS,
} = require('./consoleSettings.cjs');
const { siteNameProblem } = require('./siteNames.cjs');
const { NOW, ana, ops, seeded } = require('./fakeReview.cjs');

const PROJECT_ID_RULE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

test('project IDs bind the application to a valid name and remain stable for retries', () => {
  // SHA-256's standard "abc" vector supplies the expected suffix.
  assert.equal(projectIdFor('nclocal', 'abc'), 'er-nclocal-ba7816bf8f01cfea');
  assert.notEqual(projectIdFor('nclocal', 'a1'), projectIdFor('nclocal', 'a2'));
  assert.equal(environmentFor('nclocal'), 'nclocal');
  for (const name of ['a', 'ab', 'nc', 'x'.repeat(40), 'abc-def-ghi-jkl-mno-pqr-stu-vwx', 'a-b-c-d-e-f-g-h-i-j-k-l-m-n-o-', 'NCLocal']) {
    const id = projectIdFor(name, 'abc');
    assert.match(id, PROJECT_ID_RULE, `${name} -> ${id}`);
    assert.ok(id.length >= 6 && id.length <= 30, id);
    assert.ok(!id.endsWith('-'), id);
  }
  assert.equal(projectIdFor('ab', 'abc'), 'er-ab-ba7816bf8f01cfea');
  const longest = 'a'.repeat(27);
  assert.equal(siteNameProblem(longest), null);
  assert.equal(projectIdFor(longest, 'abc'), `er-${'a'.repeat(10)}-ba7816bf8f01cfea`);
  assert.throws(() => projectIdFor('nclocal'), /application id is required/);
});

test('normalizeProjectId follows the GCP rules', () => {
  for (const good of ['er-nclocal', 'abcdef', `a${'b'.repeat(29)}`]) assert.equal(normalizeProjectId(good), good, good);
  for (const bad of ['abcde', `a${'b'.repeat(30)}`, '1abcdef', 'Er-nclocal', 'er-nclocal-', 'er_nclocal', '', null]) {
    assert.equal(normalizeProjectId(bad), null, String(bad));
  }
});

test('the folder and billing account accept the forms people paste, and store one form', () => {
  assert.equal(normalizeFolder('123456789012'), 'folders/123456789012');
  assert.equal(normalizeFolder(' folders/123456789012 '), 'folders/123456789012');
  assert.equal(normalizeFolder('folders/abc'), null);
  assert.equal(normalizeBilling('billingAccounts/012345-6789ab-cdef01'), '012345-6789AB-CDEF01');
  assert.equal(normalizeBilling('012345-6789AB'), null);
});

test('checkSettings uses the default, lets the operator change it, and names a bad field', () => {
  const defaults = approvalDefaults({ gcpFolder: 'folders/123456789012', billingAccount: '012345-6789AB-CDEF01', region: 'us-central1' }, 'nclocal', 'abc');
  assert.deepEqual(checkSettings(APPROVAL_FIELDS, defaults), {
    gcpFolder: 'folders/123456789012',
    billingAccount: '012345-6789AB-CDEF01',
    region: 'us-central1',
    projectId: 'er-nclocal-ba7816bf8f01cfea',
    environment: 'nclocal',
  });
  assert.equal(checkSettings(APPROVAL_FIELDS, defaults, { region: 'europe-west1' }).region, 'europe-west1');
  assert.throws(() => checkSettings(APPROVAL_FIELDS, defaults, { projectId: 'er-' }), { status: 400, code: 'invalid-setting', field: 'projectId' });
  assert.throws(() => checkSettings(APPROVAL_FIELDS, defaults, { environment: 'Bad Name' }), { field: 'environment' });
  assert.throws(() => checkSettings(APPROVAL_FIELDS, { ...defaults, gcpFolder: '' }), { field: 'gcpFolder' });
});

test('getConsoleSettings returns the settings to an operator, and empty values when none are saved', async () => {
  const result = await getConsoleSettings({ db: seeded() }, { body: {}, user: ops });
  assert.deepEqual(result.body.settings, { gcpFolder: 'folders/123456789012', billingAccount: '012345-6789AB-CDEF01', region: 'us-central1' });
  const empty = seeded({ 'console_config/settings': {} });
  assert.deepEqual((await getConsoleSettings({ db: empty }, { body: {}, user: ops })).body.settings, { gcpFolder: '', billingAccount: '', region: '' });
});

test('only an operator reads or saves the settings', async () => {
  const db = seeded();
  await assert.rejects(getConsoleSettings({ db }, { body: {}, user: ana }), { status: 403, code: 'not-operator' });
  await assert.rejects(
    saveConsoleSettings({ db }, { body: { settings: { gcpFolder: '1234567', billingAccount: '012345-6789AB-CDEF01', region: 'us-east1' } }, user: ana }),
    { status: 403 },
  );
  assert.equal(db.read('console_config/settings').region, 'us-central1');
});

test('saveConsoleSettings checks each value, stores only the three fields, and audits the change', async () => {
  const db = seeded();
  const result = await saveConsoleSettings({ db, now: () => NOW }, {
    body: { settings: { gcpFolder: '987654321', billingAccount: 'aaaaaa-bbbbbb-cccccc', region: 'US-EAST1', extra: 'x' }, expectedRevision: 0 },
    user: ops,
  });
  const stored = { gcpFolder: 'folders/987654321', billingAccount: 'AAAAAA-BBBBBB-CCCCCC', region: 'us-east1' };
  assert.deepEqual(result.body, { settings: stored, settingsRevision: 1, changed: true });
  assert.deepEqual(db.read('console_config/settings'), { ...stored, revision: 1 });
  const audit = db.paths('console_audit/').map((p) => db.read(p));
  assert.deepEqual(audit, [{ action: 'save-settings', appId: null, by: 'ops', at: new Date(NOW) }]);

  await assert.rejects(
    saveConsoleSettings({ db }, { body: { settings: { gcpFolder: '987654321', billingAccount: 'nope', region: 'us-east1' }, expectedRevision: 1 }, user: ops }),
    { status: 400, field: 'billingAccount' },
  );
  assert.deepEqual(db.read('console_config/settings'), { ...stored, revision: 1 });
});

test('the Postmark server limit accepts a positive count or unlimited and can be cleared', async () => {
  const db = seeded();
  const settings = db.read('console_config/settings');
  const save = async (postmarkServerLimit) => saveConsoleSettings({ db }, {
    body: { settings: { ...settings, postmarkServerLimit }, expectedRevision: (await getConsoleSettings({ db }, { user: ops })).body.settingsRevision }, user: ops,
  });
  await save('5');
  assert.equal(db.read('console_config/settings').postmarkServerLimit, 5);
  await save('Unlimited');
  assert.equal((await getConsoleSettings({ db }, { user: ops })).body.settings.postmarkServerLimit, 'unlimited');
  await assert.rejects(save('2.5'), { status: 400, field: 'postmarkServerLimit' });
  await save('');
  assert.equal((await getConsoleSettings({ db }, { user: ops })).body.settings.postmarkServerLimit, undefined);
});

const AGREEMENT = { title: 'Test agreement', body: 'First test paragraph.\n\nSecond test paragraph.' };
const dep = (db) => ({ db, now: () => NOW });
const audits = (db) => db.paths('console_audit/').map((path) => db.read(path));

test('each saved agreement is a new version, and an old version never changes', async () => {
  const db = seeded();
  const first = await saveAgreement(dep(db), { body: { agreement: AGREEMENT, expectedAgreementVersion: 0 }, user: ops });
  assert.equal(first.body.created, true);
  assert.equal(first.body.agreement.version, 1);
  const kept = db.read('console_config/agreement/versions/1');
  assert.equal(kept.body, AGREEMENT.body);

  const second = await saveAgreement(dep(db), { body: { agreement: { ...AGREEMENT, body: 'A changed test paragraph.' }, expectedAgreementVersion: 1 }, user: ops });
  assert.equal(second.body.agreement.version, 2);
  assert.deepEqual(db.read('console_config/agreement/versions/1'), kept, 'version 1 is unchanged');
  assert.equal(db.read('console_config/agreement/versions/2').body, 'A changed test paragraph.');
  assert.equal(db.read('console_config/agreement').version, 2);
  assert.deepEqual(audits(db).map((a) => [a.action, a.version]).sort(), [['save-agreement', 1], ['save-agreement', 2]]);
});

test('the same text saves nothing, and line endings do not make a new version', async () => {
  const db = seeded();
  await saveAgreement(dep(db), { body: { agreement: AGREEMENT, expectedAgreementVersion: 0 }, user: ops });
  const again = await saveAgreement(dep(db), {
    body: { agreement: { title: ` ${AGREEMENT.title} `, body: `${AGREEMENT.body.replace('\n\n', '\r\n\r\n')}\n` } }, user: ops,
  });
  assert.equal(again.body.created, false);
  assert.equal(again.body.agreement.version, 1);
  assert.deepEqual(db.paths('console_config/agreement/versions/'), ['console_config/agreement/versions/1']);
  assert.equal(audits(db).length, 1);
});

test('an agreement needs a title and a text, and only an operator saves one', async () => {
  const db = seeded();
  await assert.rejects(saveAgreement(dep(db), { body: { agreement: { title: '', body: 'x' } }, user: ops }), { field: 'agreementTitle' });
  await assert.rejects(saveAgreement(dep(db), { body: { agreement: { title: 't', body: ' ' } }, user: ops }), { field: 'agreementBody' });
  await assert.rejects(saveAgreement(dep(db), { body: { agreement: AGREEMENT }, user: ana }), { status: 403 });
  assert.equal(db.read('console_config/agreement'), undefined);
});

test('sign-ups open only with every build setting and an agreement that matches its hash', async () => {
  const get = (r) => r.get();
  const db = seeded();
  assert.deepEqual(await readSignupTerms(get, db), {
    open: false, agreement: null, missing: ['the agreement'],
    billingAccount: '012345-6789AB-CDEF01', billingProjectLimit: undefined,
  });
  await saveAgreement(dep(db), { body: { agreement: AGREEMENT, expectedAgreementVersion: 0 }, user: ops });
  const open = await readSignupTerms(get, db);
  assert.equal(open.open, true);
  assert.deepEqual(open.missing, []);
  await db.collection('console_config').doc('settings').update({ billingAccount: '', region: 'mars' });
  const unset = await readSignupTerms(get, db);
  assert.equal(unset.open, false);
  assert.deepEqual(unset.missing, ['the billing account', 'the region']);
  assert.ok(unset.agreement, 'the agreement is still read');
  await db.collection('console_config').doc('settings').update({ billingAccount: '012345-6789AB-CDEF01', region: 'us-central1' });
  await db.collection('console_config').doc('agreement').update({ body: 'Changed outside the console.' });
  const closed = await readSignupTerms(get, db);
  assert.equal(closed.open, false);
  assert.equal(closed.agreement, null);
});

test('the small events agreement has its own text and versions, and the conference one stays as it is', async () => {
  const get = (r) => r.get();
  const db = seeded();
  const save = (body, user = ops) => saveAgreement(dep(db), { body, user });
  await save({ agreement: AGREEMENT, expectedAgreementVersion: 0 });
  const conference = db.read('console_config/agreement');
  assert.deepEqual(await readSignupTerms(get, db, 'smallEvents'), {
    open: false, agreement: null, missing: ['the agreement for small events'],
    billingAccount: '012345-6789AB-CDEF01', billingProjectLimit: undefined,
  });
  assert.equal((await readSignupTerms(get, db)).open, true);

  const small = { title: 'Small events', body: 'Small events text.' };
  assert.equal((await save({ kind: 'smallEvents', agreement: small, expectedAgreementVersion: 0 })).body.agreement.version, 1);
  await assert.rejects(save({ kind: 'smallEvents', agreement: AGREEMENT, expectedAgreementVersion: 0 }), { code: 'stale-agreement' });
  assert.equal((await readSignupTerms(get, db, 'smallEvents')).agreement.body, 'Small events text.');
  assert.deepEqual(db.read('console_config/agreement'), conference);
  assert.deepEqual(db.paths('console_config/agreement/versions/'), ['console_config/agreement/versions/1']);
  assert.deepEqual(audits(db).map((a) => a.kind).sort(), ['conference', 'smallEvents']);
  const { body } = await getConsoleSettings(dep(db), { user: ops });
  assert.deepEqual([body.agreement.title, body.smallEventsAgreement.title], ['Test agreement', 'Small events']);

  for (const kind of ['other', null, 'constructor', ['smallEvents']]) {
    await assert.rejects(save({ kind, agreement: small, expectedAgreementVersion: 0 }), { status: 400, code: 'bad-request' });
  }
});

test('the console settings answer carries no fee', async () => {
  const { body } = await getConsoleSettings(dep(seeded()), { body: {}, user: ops });
  assert.deepEqual(Object.keys(body).sort(), ['agreement', 'settings', 'settingsRevision', 'smallEventsAgreement', 'viewOnly']);
});

const SETTINGS = { gcpFolder: 'folders/987654321', billingAccount: 'AAAAAA-BBBBBB-CCCCCC', region: 'us-east1' };

test('a settings save from a page opened before another save is refused, and the other save stays', async () => {
  const db = seeded();
  const opened = (await getConsoleSettings({ db }, { user: ops })).body.settingsRevision;
  await saveConsoleSettings(dep(db), { body: { settings: SETTINGS, expectedRevision: opened }, user: ops });
  for (const expectedRevision of [opened, undefined, '1', 2]) {
    await assert.rejects(
      saveConsoleSettings(dep(db), { body: { settings: { ...SETTINGS, region: 'us-west1' }, expectedRevision }, user: ops }),
      { status: 409, code: 'stale-settings', message: /^Someone saved the hosting settings after you opened this page\. Reload the page to see them\. Your values are still here\.$/ },
    );
  }
  assert.deepEqual(db.read('console_config/settings'), { ...SETTINGS, revision: 1 });
  assert.equal(audits(db).length, 1);
});

test('the settings and their revision come from one read', async () => {
  const db = seeded();
  await saveConsoleSettings(dep(db), { body: { settings: SETTINGS, expectedRevision: 0 }, user: ops });
  // A save that lands between two reads would pair new values with an old revision.
  const ref = db.collection('console_config').doc('settings');
  const reads = [];
  const original = ref.get.bind(ref);
  const counting = { ...db, collection: (name) => (name === 'console_config' ? { doc: (id) => (id === 'settings' ? { get: async () => { reads.push(id); return original(); } } : db.collection(name).doc(id)) } : db.collection(name)) };
  const { body } = await getConsoleSettings({ db: counting }, { user: ops });
  assert.deepEqual(reads, ['settings']);
  assert.deepEqual([body.settings.region, body.settingsRevision], ['us-east1', 1]);
});

test('saving the same settings again changes nothing and makes no audit row', async () => {
  const db = seeded();
  await saveConsoleSettings(dep(db), { body: { settings: SETTINGS, expectedRevision: 0 }, user: ops });
  const again = await saveConsoleSettings(dep(db), { body: { settings: { ...SETTINGS, region: 'US-EAST1' }, expectedRevision: 1 }, user: ops });
  assert.deepEqual(again.body, { settings: SETTINGS, settingsRevision: 1, changed: false });
  assert.deepEqual(db.read('console_config/settings'), { ...SETTINGS, revision: 1 });
  assert.equal(audits(db).length, 1);
});

test('an agreement save from a page opened before another save is refused, and no version changes', async () => {
  const db = seeded();
  await saveAgreement(dep(db), { body: { agreement: AGREEMENT, expectedAgreementVersion: 0 }, user: ops });
  await saveAgreement(dep(db), { body: { agreement: { ...AGREEMENT, body: 'The new text.' }, expectedAgreementVersion: 1 }, user: ops });
  const versions = db.paths('console_config/agreement/versions/').map((path) => db.read(path));
  // The older page still shows version 1 and its text, and saves it again.
  for (const expectedAgreementVersion of [1, undefined, 0, '2']) {
    await assert.rejects(
      saveAgreement(dep(db), { body: { agreement: AGREEMENT, expectedAgreementVersion }, user: ops }),
      { status: 409, code: 'stale-agreement', message: /^Someone saved a different agreement after you opened this page\. Reload the page to see it\. Your text is still here\.$/ },
    );
  }
  assert.equal(db.read('console_config/agreement').body, 'The new text.');
  assert.deepEqual(db.paths('console_config/agreement/versions/').map((path) => db.read(path)), versions);
  // The text that is current already saves nothing, from any page.
  const same = await saveAgreement(dep(db), { body: { agreement: { ...AGREEMENT, body: 'The new text.' }, expectedAgreementVersion: 1 }, user: ops });
  assert.equal(same.body.created, false);
  assert.equal(audits(db).length, 2);
});

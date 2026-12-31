'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { acceptAgreement, getAgreement } = require('./agreementAcceptance.cjs');
const { readBillingCapacity } = require('./billingCapacity.cjs');
const { agreementHash, saveAgreement } = require('./consoleSettings.cjs');
const { createPostmarkMailer } = require('./mailer.cjs');
const { NOW, ana, applicationDoc, ben, fakeMailer, ops, quietLog, seededDb, signupTerms, smallEventsAnswers, stripeConnection, validAnswers, zed } = require('./testData.cjs');

const NAME_HELD = { 'site_names/nclocal': { appId: 'a1', orgId: 'o1', reservedAt: new Date(NOW) } };
const ACCEPT = { orgId: 'o1', appId: 'a1', accept: true, name: 'Ana Owner', legalName: 'NC Local Inc.', title: 'Director', version: 1 };
const IDS = { orgId: 'o1', appId: 'a1' };

function ready(extra = {}) {
  return seededDb({ 'applications/a1': applicationDoc(), 'signup_links/paid-o1': { status: 'used', appId: 'a1', orgId: 'o1', usedBy: 'ana' }, ...NAME_HELD, ...signupTerms(), ...extra });
}

function deps(db, more = {}) {
  return { db, mailer: fakeMailer(), log: quietLog(), now: () => NOW, publicUrl: 'https://console.example', startBuild: async () => {}, mailProblem: async () => null, ...more };
}

const accept = (d, body = ACCEPT, user = ana) => acceptAgreement(d, { body, user });
const records = (db) => db.paths('agreement_acceptances/').map((path) => ({ id: path.split('/')[1], ...db.read(path) }));

test('an Owner accepts: the answers freeze, the record is written and the build starts', async () => {
  const db = ready();
  const mailer = fakeMailer();
  const result = await accept(deps(db, { mailer }));
  assert.equal(result.body.status, 'approved');
  assert.equal(result.body.copySent, true);
  assert.equal(result.body.emailed, true);
  assert.equal(result.body.buildStarted, true);

  const [record] = records(db);
  const { title, body } = { title: 'Test agreement', body: 'First test paragraph.\n\nSecond test paragraph.' };
  assert.deepEqual(record, {
    id: result.body.acceptanceId,
    kind: 'conference',
    version: 1,
    sha256: agreementHash(title, body),
    typedName: 'Ana Owner',
    legalName: 'NC Local Inc.',
    title: 'Director',
    email: 'ana@example.org',
    uid: 'ana',
    orgId: 'o1',
    appId: 'a1',
    at: new Date(NOW),
  });

  const stored = db.read('applications/a1');
  assert.equal(stored.status, 'approved');
  assert.deepEqual(stored.frozen, validAnswers());
  assert.deepEqual(stored.buildStart, { state: 'started', at: new Date(NOW), attemptId: result.body.acceptanceId, testMode: false });
  assert.deepEqual(stored.submittedAt, new Date(NOW));
  assert.equal(stored.submittedBy, 'ana');
  assert.deepEqual(stored.agreementAcceptance, {
    id: record.id, kind: 'conference', version: 1, sha256: record.sha256, name: 'Ana Owner', legalName: 'NC Local Inc.', title: 'Director', email: 'ana@example.org', at: new Date(NOW),
  });
  assert.deepEqual(stored.history.at(-1), { status: 'approved', at: new Date(NOW), by: 'ana', note: null });

  const copy = mailer.sent.find((m) => m.kind === 'agreement');
  assert.equal(copy.to, 'ana@example.org');
  assert.equal(copy.body, body);
  assert.equal(copy.version, 1);
  assert.equal(copy.sha256, record.sha256);
  assert.equal(copy.typedName, 'Ana Owner');
  assert.ok(mailer.sent.some((m) => m.kind === 'status' && m.status === 'approved'));
  const notice = mailer.sent.find((m) => m.kind === 'operator');
  assert.equal(notice.noticeKind, 'started');
  assert.equal(notice.organizationName, 'NC Local');
  assert.equal(notice.eventName, 'NC Local News Summit');
});

test('a full billing account leaves the request in draft and alerts the operators', async () => {
  const db = ready();
  await db.collection('console_config').doc('settings').update({ billingProjectLimit: 5 });
  const mailer = fakeMailer();
  const reads = [];
  let dispatched = false;
  const billingCapacity = (settings) => readBillingCapacity({
    getAccessToken: async () => ({ access_token: 'fixture-token' }),
    fetch: async (url) => {
      const page = new URL(url).searchParams.get('pageToken');
      reads.push(page);
      const projectBillingInfo = (page ? ['d', 'e'] : ['a', 'b', 'c']).map((projectId) => ({ projectId }));
      return Response.json({ projectBillingInfo, ...(page ? {} : { nextPageToken: 'second' }) });
    },
  }, settings);
  const attempt = deps(db, {
    mailer,
    billingCapacity,
    startBuild: async () => { dispatched = true; },
  });
  await assert.rejects(accept(attempt), { status: 409, code: 'billing-capacity' });
  await assert.rejects(accept(attempt), { status: 409, code: 'billing-capacity' });
  assert.deepEqual(reads, [null, 'second', null, 'second']);
  assert.equal(db.read('applications/a1').status, 'draft');
  assert.equal(db.read('applications/a1').billingCapacityNotice, undefined);
  assert.equal(db.read('console_rate_limits/billing-capacity-a1').billingRefusal, '012345-6789AB-CDEF01/5');
  assert.deepEqual(records(db), []);
  assert.equal(db.read('console_rate_limits/submit-app-ana'), undefined);
  assert.equal(dispatched, false);
  assert.deepEqual(mailer.sent.map(({ to }) => to), ['ops@ccm.example', 'two@ccm.example']);
  assert.ok(mailer.sent.every((mail) => mail.noticeKind === 'billing-capacity-full'
    && /5 linked projects.*limit is 5/.test(mail.problem)));
});

test('a successful billing notice remains recorded when another recipient fails', async () => {
  const db = ready();
  await db.collection('console_config').doc('settings').update({ billingProjectLimit: 5 });
  const mailer = fakeMailer();
  const send = mailer.sendOperatorNotice.bind(mailer);
  mailer.sendOperatorNotice = async (notice) => {
    if (notice.to === 'two@ccm.example') throw new Error('recipient unavailable');
    await send(notice);
  };
  const attempt = deps(db, { mailer, billingCapacity: async () => ({ used: 5, limit: 5, needed: 1 }) });
  await assert.rejects(accept(attempt), { code: 'billing-capacity' });
  await assert.rejects(accept(attempt), { code: 'billing-capacity' });
  assert.deepEqual(mailer.sent.map(({ to }) => to), ['ops@ccm.example']);
});

test('warn after dispatch about a confirmed last slot and leave unknowns to the preflight', async () => {
  for (const [used, limit, notice] of [
    [6, 7, 'billing-capacity-low'],
    [5, undefined, null],
    [null, 7, null],
  ]) {
    const db = ready();
    if (limit !== undefined) await db.collection('console_config').doc('settings').update({ billingProjectLimit: limit });
    const mailer = fakeMailer();
    let reads = 0;
    const result = await accept(deps(db, {
      mailer,
      billingCapacity: async ({ billingProjectLimit }) => {
        reads += 1;
        assert.equal(billingProjectLimit, limit);
        if (used === null) throw new Error('billing list unavailable');
        return { used, limit: billingProjectLimit ?? 5, needed: 1 };
      },
      startBuild: async () => assert.equal(mailer.sent.length, 0),
    }));
    assert.equal(result.body.buildStarted, true);
    assert.equal(records(db).length, 1);
    assert.equal(reads, limit === undefined ? 0 : 1);
    assert.equal(db.read('console_rate_limits/billing-capacity-a1')?.agreementBillingReadFailed ?? false, used === null);
    const billingNotices = mailer.sent.filter((mail) => mail.noticeKind?.startsWith('billing-capacity'));
    assert.deepEqual(billingNotices.map(({ to }) => to), notice ? ['ops@ccm.example', 'two@ccm.example'] : []);
    assert.ok(billingNotices.every(({ noticeKind }) => noticeKind === notice));
  }
});

test('the email on the record comes from the sign-in, not the request', async () => {
  const db = ready();
  await accept(deps(db), { ...ACCEPT, email: 'forged@example.org', uid: 'forged', sha256: 'forged' });
  const [record] = records(db);
  assert.equal(record.email, 'ana@example.org');
  assert.equal(record.uid, 'ana');
  assert.notEqual(record.sha256, 'forged');
});

test('one Owner is enough to move on', async () => {
  const db = ready();
  assert.equal(db.paths('organizations/o1/members/').filter((p) => db.read(p).role === 'owner').length, 1);
  await accept(deps(db));
  assert.equal(db.read('applications/a1').status, 'approved');
});

test('fail closed: with no agreement or a setting missing, the request stays and nothing is written', async () => {
  const terms = signupTerms();
  const missing = [
    { 'console_config/settings': { gcpFolder: 'folders/1' }, 'console_config/agreement': terms['console_config/agreement'] },
    { 'console_config/settings': terms['console_config/settings'] },
    { 'console_config/settings': terms['console_config/settings'], 'console_config/agreement': { ...terms['console_config/agreement'], body: 'Changed outside the console.' } },
  ];
  for (const extra of missing) {
    const db = seededDb({ 'applications/a1': applicationDoc(), ...NAME_HELD, ...extra });
    const mailer = fakeMailer();
    await assert.rejects(accept(deps(db, { mailer })), (err) => {
      assert.equal(err.status, 409);
      assert.equal(err.code, 'signups-closed');
      assert.match(err.message, /not taking sign-ups right now/);
      return true;
    });
    assert.equal(db.read('applications/a1').status, 'draft');
    assert.deepEqual(records(db), []);
    assert.equal(db.read('console_rate_limits/submit-app-ana'), undefined);
    assert.equal(mailer.sent.length, 0);
  }
});

test('a page showing an older version is told to read the new one', async () => {
  const db = ready();
  await saveAgreement({ db, now: () => NOW }, { body: { agreement: { title: 'Test agreement', body: 'A changed test paragraph.' }, expectedAgreementVersion: 1 }, user: ops });
  await assert.rejects(accept(deps(db)), { status: 409, code: 'agreement-changed' });
  assert.equal(db.read('applications/a1').status, 'draft');
  assert.deepEqual(records(db), []);
  await accept(deps(db), { ...ACCEPT, version: 2 });
  assert.equal(records(db)[0].version, 2);
});

test('a typed name and an explicit accept are required', async () => {
  const db = ready();
  await assert.rejects(accept(deps(db), { ...ACCEPT, name: ' ' }), { status: 400, code: 'name-required', field: 'name' });
  await assert.rejects(accept(deps(db), { ...ACCEPT, name: undefined }), { code: 'name-required' });
  await assert.rejects(accept(deps(db), { ...ACCEPT, legalName: ' ' }), { status: 400, code: 'legalName-required', field: 'legalName' });
  await assert.rejects(accept(deps(db), { ...ACCEPT, title: undefined }), { status: 400, code: 'title-required', field: 'title' });
  await assert.rejects(accept(deps(db), { ...ACCEPT, accept: 'yes' }), { status: 400, code: 'accept-required' });
  await assert.rejects(accept(deps(db), { ...ACCEPT, name: '', legalName: '', title: '' }), (err) => {
    assert.equal(err.code, 'legalName-required', 'the first field of the form leads');
    assert.equal(err.field, 'legalName');
    assert.deepEqual(Object.keys(err.fields), ['legalName', 'title', 'name'], 'one press names every missing field');
    return true;
  });
  assert.equal(db.read('applications/a1').status, 'draft');
});

test('only an Owner accepts', async () => {
  const db = ready();
  await assert.rejects(accept(deps(db), ACCEPT, ben), { status: 403, message: 'Only an Owner can accept the agreement.' });
  await assert.rejects(accept(deps(db), ACCEPT, ops), { status: 404 });
  await assert.rejects(accept(deps(db), ACCEPT, zed), { status: 404 });
  assert.deepEqual(records(db), []);
});

test('the existing answer checks and rate limit still apply', async () => {
  const answers = validAnswers();
  answers.event.days = [];
  const incomplete = ready({ 'applications/a1': applicationDoc({ answers }) });
  await assert.rejects(accept(deps(incomplete)), (err) => {
    assert.equal(err.code, 'incomplete');
    assert.ok(err.fields['event.days']);
    return true;
  });
  const nameGone = ready({ 'site_names/nclocal': { appId: 'other', orgId: 'o2', reservedAt: new Date(NOW) } });
  await assert.rejects(accept(deps(nameGone)), (err) => {
    assert.match(err.fields['webAddress.name'], /Another event already uses this name/);
    return true;
  });
  const limited = ready({ 'console_rate_limits/submit-app-ana': { count: 5, windowStart: new Date(NOW - 1000) } });
  await assert.rejects(accept(deps(limited)), { status: 429, code: 'rate-limited' });
  for (const db of [incomplete, nameGone, limited]) assert.deepEqual(records(db), []);
});

/** Firestore refuses a read after a write in one transaction; the fake does not, so this wrapper does. */
function readsBeforeWrites(db) {
  const run = db.runTransaction.bind(db);
  db.runTransaction = (fn) => run((tx) => {
    let wrote = false;
    const guarded = { ...tx };
    for (const key of ['get', 'getAll']) {
      guarded[key] = (...args) => {
        if (wrote) throw new Error('read after write in a transaction');
        return tx[key](...args);
      };
    }
    for (const key of ['set', 'create', 'update', 'delete']) {
      guarded[key] = (...args) => {
        wrote = true;
        return tx[key](...args);
      };
    }
    return fn(guarded);
  });
  return db;
}

test('a refusal inside the transaction does not use a daily slot', async () => {
  const changed = ready();
  await saveAgreement({ db: changed, now: () => NOW }, { body: { agreement: { title: 'Test agreement', body: 'A changed test paragraph.' }, expectedAgreementVersion: 1 }, user: ops });
  const nameGone = ready({ 'site_names/nclocal': { appId: 'other', orgId: 'o2', reservedAt: new Date(NOW) } });
  const noLink = ready({ 'signup_links/paid-o1': { status: 'used', appId: 'other', orgId: 'o1', usedBy: 'ana' } });
  const cases = [[changed, 'agreement-changed'], [nameGone, 'incomplete'], [noLink, 'signup-link-required']];
  for (const [db, code] of cases) {
    await assert.rejects(accept(deps(readsBeforeWrites(db))), { code }, code);
    assert.equal(db.read('console_rate_limits/submit-app-ana'), undefined, code);
  }
});

test('an acceptance uses one slot, in the same transaction as the record', async () => {
  const db = readsBeforeWrites(ready());
  await accept(deps(db));
  assert.deepEqual(db.read('console_rate_limits/submit-app-ana'), { count: 1, windowStart: new Date(NOW) });
  assert.equal(records(db).length, 1);
});

test('only a draft can accept', async () => {
  for (const status of ['approved', 'building', 'withdrawn', 'declined']) {
    const db = ready({ 'applications/a1': applicationDoc({ status }) });
    await assert.rejects(accept(deps(db)), { status: 409, code: 'locked' }, status);
    assert.deepEqual(records(db), []);
  }
});

test('a failed email does not undo the acceptance or lose the build; it is logged', async () => {
  const db = ready();
  const log = quietLog();
  const started = [];
  const result = await accept(deps(db, { mailer: fakeMailer({ fail: true }), log, startBuild: async ({ orgId, appId, attemptId }) => started.push({ orgId, appId, attemptId }) }));
  assert.equal(result.body.copySent, false);
  assert.equal(result.body.emailed, false);
  assert.equal(result.body.buildStarted, true);
  assert.deepEqual(started, [{ orgId: 'o1', appId: 'a1', attemptId: result.body.acceptanceId }]);
  assert.equal(db.read('applications/a1').status, 'approved');
  assert.equal(records(db).length, 1);
  assert.ok(log.errors.length >= 2);
});

test('the build starts before any email goes out', async () => {
  const db = ready();
  const mailer = fakeMailer();
  let sentAtStart = null;
  await accept(deps(db, { mailer, startBuild: async () => { sentAtStart = mailer.sent.length; } }));
  assert.equal(sentAtStart, 0);
});

test('a transient copy failure retries the accepted version without another acceptance or build', async () => {
  const db = ready();
  const mailer = fakeMailer();
  const requests = [];
  const starts = [];
  const waits = [];
  const transport = createPostmarkMailer({
    token: 'pm-token', from: 'a@b.example', sleep: async (ms) => waits.push(ms),
    fetch: async (url, request) => {
      requests.push({ url, ...request });
      if (requests.length === 1) {
        await saveAgreement({ db, now: () => NOW + 60_000 }, {
          body: { agreement: { title: 'Next agreement', body: 'A changed test paragraph.' }, expectedAgreementVersion: 1 }, user: ops,
        });
        return { ok: false, status: 503, json: async () => ({ ErrorCode: 100 }) };
      }
      return { ok: true, status: 200, json: async () => ({ MessageID: 'pm-1' }) };
    },
  });
  mailer.sendAgreementCopy = transport.sendAgreementCopy;
  const result = await accept(deps(db, { mailer, startBuild: async ({ orgId, appId, attemptId }) => starts.push({ orgId, appId, attemptId }) }));
  assert.equal(result.body.copySent, true);
  assert.equal(result.body.buildStarted, true);
  assert.equal(result.body.status, 'approved');
  assert.deepEqual(starts, [{ orgId: 'o1', appId: 'a1', attemptId: result.body.acceptanceId }]);
  assert.equal(records(db).length, 1);
  assert.equal(records(db)[0].version, 1);
  assert.deepEqual(records(db)[0].at, new Date(NOW));
  assert.equal(db.read('console_config/agreement').version, 2);
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(requests.length, 2);
  assert.deepEqual(waits, [1000]);
  const sent = JSON.parse(requests[1].body);
  assert.match(sent.TextBody, /Version: 1/);
  assert.match(sent.TextBody, /November 4, 2026 at 10:00 AM EST/);
  assert.equal(sent.Attachments[0].Name, 'Event Runner agreement, version 1.pdf');
  assert.equal(mailer.sent.filter((mail) => mail.kind === 'status').length, 1);
  assert.equal(mailer.sent.filter((mail) => mail.kind === 'operator').length, 2);
});

test('an operator who is an Owner of the site gets one email when the build starts', async () => {
  const db = ready({ 'console_config/operators': { emails: ['Ana@Example.org', 'ops@ccm.example'] } });
  const mailer = fakeMailer();
  await accept(deps(db, { mailer }));
  assert.ok(mailer.sent.some((m) => m.kind === 'status' && m.to === 'ana@example.org'));
  assert.deepEqual(mailer.sent.filter((m) => m.noticeKind === 'started').map((m) => m.to), ['ops@ccm.example']);
});

test('an operator whose Owners email failed still gets the operators email', async () => {
  const db = ready({ 'console_config/operators': { emails: ['ana@example.org', 'ops@ccm.example'] } });
  const mailer = fakeMailer();
  mailer.sendStatusChange = async () => { throw new Error('provider down'); };
  await accept(deps(db, { mailer }));
  assert.deepEqual(mailer.sent.filter((m) => m.noticeKind === 'started').map((m) => m.to), ['ana@example.org', 'ops@ccm.example']);
});

test('a failed start still accepts: the client is told through the status, not an error', async () => {
  const db = ready();
  const mailer = fakeMailer();
  const result = await accept(deps(db, { mailer, startBuild: async () => { throw new Error('dispatch down'); } }));
  assert.equal(result.body.status, 'approved');
  assert.equal(result.body.buildStarted, false);
  assert.equal(result.body.copySent, true);
  const stored = db.read('applications/a1');
  assert.equal(stored.status, 'approved');
  assert.equal(stored.buildStart.state, 'failed');
  assert.equal(records(db).length, 1);
  assert.equal(result.body.emailed, false);
  assert.ok(!mailer.sent.some((m) => m.kind === 'status'));
  assert.ok(mailer.sent.some((m) => m.noticeKind === 'build-failed' && m.failedStep === 'dispatch'));
  assert.ok(!mailer.sent.some((m) => m.noticeKind === 'started'));
});

test('a lost build reply still sends the owner the agreement confirmation', async () => {
  const db = ready();
  const mailer = fakeMailer();
  const result = await accept(deps(db, { mailer, startBuild: async () => null }));
  assert.equal(result.body.status, 'approved');
  assert.equal(result.body.buildStarted, false);
  assert.equal(result.body.emailed, true);
  assert.equal(db.read('applications/a1').buildStart.state, 'unresolved');
  assert.ok(mailer.sent.some((m) => m.kind === 'status' && m.status === 'approved'));
  assert.ok(!mailer.sent.some((m) => m.noticeKind === 'started'));
});

test('a throw from one step after the commit does not skip the next', async () => {
  const db = ready();
  const mailer = fakeMailer();
  mailer.sendAgreementCopy = async () => { throw new Error('provider down'); };
  const result = await accept(deps(db, { mailer }));
  assert.equal(result.body.copySent, false);
  assert.ok(mailer.sent.some((m) => m.kind === 'status'));
  assert.ok(mailer.sent.some((m) => m.kind === 'operator'));
});

test('a connection dropped since the first check refuses inside the transaction', async () => {
  const db = ready();
  const realTransaction = db.runTransaction.bind(db);
  db.runTransaction = async (work) => {
    db.runTransaction = realTransaction;
    await db.collection('applications').doc('a1').update({ connections: {} });
    return realTransaction(work);
  };
  await assert.rejects(accept(deps(db)), (err) => {
    assert.ok(err.fields['tickets.connection']);
    return true;
  });
  assert.equal(db.read('applications/a1').status, 'draft');
  assert.deepEqual(records(db), []);
});

test('a test-mode ticket account cannot accept on a live console, and can on a rehearsal one', async () => {
  const testAccount = { connections: { stripe: stripeConnection({ livemode: false }) } };
  const live = ready({ 'applications/a1': applicationDoc(testAccount) });
  const started = [];
  await assert.rejects(accept(deps(live, { startBuild: async (input) => started.push(input) })), (err) => {
    assert.match(err.fields['tickets.connection'], /test mode/);
    return true;
  });
  assert.equal(live.read('applications/a1').status, 'draft');
  assert.deepEqual(started, []);

  const rehearsal = ready({ 'applications/a1': applicationDoc(testAccount) });
  await accept(deps(rehearsal, { consoleTestMode: true }));
  assert.equal(rehearsal.read('applications/a1').status, 'approved');
});

test('a member reads the current text, and after accepting the accepted version', async () => {
  const db = ready();
  const before = (await getAgreement({ db }, { body: IDS, user: ben })).body;
  assert.equal(before.agreement.version, 1);
  assert.equal(before.agreement.title, 'Test agreement');
  assert.equal(before.accepted, null);

  await accept(deps(db));
  await saveAgreement({ db, now: () => NOW }, { body: { agreement: { title: 'Test agreement', body: 'A changed test paragraph.' }, expectedAgreementVersion: 1 }, user: ops });
  const after = (await getAgreement({ db }, { body: IDS, user: ben })).body;
  assert.equal(after.agreement.version, 1);
  assert.match(after.agreement.body, /First test paragraph/);
  assert.equal(after.accepted.name, 'Ana Owner');

  await assert.rejects(getAgreement({ db }, { body: IDS, user: zed }), { status: 404 });
});

const SMALL = { ...ACCEPT, kind: 'smallEvents' };
const smallReady = () => ready({ 'applications/a1': applicationDoc({ answers: smallEventsAnswers() }) });

test('a small events site shows its own text, and the record, the pointer and the copy name it', async () => {
  const db = smallReady();
  const mailer = fakeMailer();
  const shown = (await getAgreement({ db }, { body: IDS, user: ana })).body;
  assert.equal(shown.kind, 'smallEvents');
  assert.equal(shown.agreement.body, 'Small events test paragraph.');
  await accept(deps(db, { mailer }), SMALL);
  const [record] = records(db);
  assert.deepEqual([record.kind, record.version, record.sha256], ['smallEvents', 1, agreementHash('Test small events agreement', 'Small events test paragraph.')]);
  assert.equal(db.read('applications/a1').agreementAcceptance.kind, 'smallEvents');
  assert.equal(mailer.sent.find((m) => m.kind === 'agreement').body, 'Small events test paragraph.');

  await saveAgreement({ db, now: () => NOW }, { body: { kind: 'smallEvents', agreement: { title: 'New', body: 'New text.' }, expectedAgreementVersion: 1 }, user: ops });
  assert.equal((await getAgreement({ db }, { body: IDS, user: ana })).body.agreement.body, 'Small events test paragraph.', 'the accepted version stays');
});

test('a site kind changed after the page opened asks for the other text, at the same version number', async () => {
  const cases = [
    [smallEventsAnswers(), { ...ACCEPT, kind: 'conference' }, 'smallEvents'],
    [smallEventsAnswers(), ACCEPT, 'smallEvents'],
    [validAnswers(), SMALL, 'conference'],
  ];
  for (const [answers, body, right] of cases) {
    const db = ready({ 'applications/a1': applicationDoc({ answers }) });
    await assert.rejects(accept(deps(db), body), { status: 409, code: 'agreement-changed' });
    assert.deepEqual(records(db), []);
    assert.equal(db.read('applications/a1').status, 'draft');
    await accept(deps(db), { ...ACCEPT, kind: right });
    assert.equal(records(db)[0].kind, right);
  }
});

test('with no small events text saved, a small events site cannot accept the conference text', async () => {
  const { 'console_config/agreementSmallEvents': _unsaved, ...terms } = signupTerms();
  const db = seededDb({ 'applications/a1': applicationDoc({ answers: smallEventsAnswers() }), ...NAME_HELD, ...terms });
  assert.equal((await getAgreement({ db }, { body: IDS, user: ana })).body.agreement, null);
  for (const body of [ACCEPT, SMALL]) await assert.rejects(accept(deps(db), body), { status: 409, code: 'signups-closed' });
  assert.deepEqual(records(db), []);
});

test('an acceptance from before the second text still reads the conference version, for either kind of site', async () => {
  for (const answers of [validAnswers(), smallEventsAnswers()]) {
    const db = ready({ 'applications/a1': applicationDoc({
      status: 'approved', answers, frozen: answers,
      agreementAcceptance: { id: 'r1', version: 1, sha256: 'x', name: 'Ana Owner', email: 'ana@example.org', at: new Date(NOW) },
    }) });
    const { body } = await getAgreement({ db }, { body: IDS, user: ana });
    assert.equal(body.kind, 'conference');
    assert.match(body.agreement.body, /First test paragraph/);
  }
});

test('with no agreement set, the read says so', async () => {
  const db = seededDb({ 'applications/a1': applicationDoc(), ...NAME_HELD });
  assert.equal((await getAgreement({ db }, { body: IDS, user: ana })).body.agreement, null);
});

test('legacy, quarantined, forged and mismatched signup provenance cannot approve or dispatch', async () => {
  for (const extra of [
    { 'applications/a1': applicationDoc({ signupLinkId: null }) },
    { 'applications/a1': applicationDoc({ legacyQuarantined: true }) },
    { 'applications/a1': applicationDoc({ signupLinkId: 'missing' }) },
    ...[
      { status: 'open' }, { orgId: 'other' }, { appId: 'other' }, { usedBy: 'other' },
    ].map((patch) => ({ 'signup_links/paid-o1': { status: 'used', orgId: 'o1', appId: 'a1', usedBy: 'ana', ...patch } })),
  ]) {
    const db = ready(extra);
    let dispatched = false;
    await assert.rejects(accept(deps(db, { startBuild: async () => { dispatched = true; } })), { code: 'signup-link-required' });
    assert.equal(dispatched, false);
    assert.equal(db.read('applications/a1').status, 'draft');
    assert.deepEqual(records(db), []);
  }
});

test('an Owner cannot accept while the reply address cannot receive mail', async () => {
  const db = ready();
  await assert.rejects(accept(deps(db, { mailProblem: async () => 'cannot arrive' })), (err) => {
    assert.equal(err.code, 'incomplete');
    assert.deepEqual(err.fields, { 'email.replyTo': 'cannot arrive' });
    return true;
  });
  assert.equal(db.read('applications/a1').status, 'draft');
});

test('an address that a teammate saves while the first one is checked is not accepted unchecked', async () => {
  const db = ready();
  const mailProblem = async () => {
    await db.doc('applications/a1').update({ answers: { ...validAnswers(), email: { senderName: 'NC Local', replyTo: 'ana@web-only.example' } } });
    return null;
  };
  await assert.rejects(accept(deps(db, { mailProblem })), { status: 409, code: 'answers-changed' });
  assert.equal(db.read('applications/a1').status, 'draft');
});

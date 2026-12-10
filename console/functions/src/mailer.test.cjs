'use strict';

const assert = require('node:assert/strict');
const { PDFDict, PDFDocument, PDFName } = require('pdf-lib');
const { agreementPdf, internals: { drawable, embedFaces } } = require('./agreementPdf.cjs');
const { test } = require('node:test');
const {
  STATUS_WORDS, agreementCopyMessage, createPostmarkMailer, inviteMessage, operatorNoticeMessage, statusChangeMessage,
} = require('./mailer.cjs');

test('no status email uses hosting jargon', () => {
  for (const status of Object.keys(STATUS_WORDS)) {
    const { text } = statusChangeMessage({ organizationName: 'NC Local', eventName: 'Summit', status, note: 'n', link: '' });
    assert.ok(!/firebase|project|tenant|environment|webhook|secret|stripe|checkout/i.test(text), text);
  }
});

const invite = {
  to: 'sam@example.org',
  organizationName: 'Local <News> & Co',
  inviterEmail: 'ana@example.org',
  role: 'owner',
  link: 'https://console.eventrunner.org/invite/i1#token=abc',
  expiresInDays: 7,
};

test('inviteMessage names the organization, the role, the link and the expiry in plain words', () => {
  const message = inviteMessage(invite);
  assert.equal(message.subject, 'Join Local <News> & Co on Event Runner');
  assert.match(message.text, /ana@example\.org invited you to join Local <News> & Co as an Owner\./);
  assert.match(message.text, /https:\/\/console\.eventrunner\.org\/invite\/i1#token=abc/);
  assert.match(message.text, /works once and expires in 7 days/);
  assert.ok(!/firebase|project|tenant/i.test(message.text));
  assert.match(inviteMessage({ ...invite, role: 'editor' }).text, /as an Editor\./);
});

test('inviteMessage escapes the HTML body', () => {
  const { html } = inviteMessage(invite);
  assert.ok(html.includes('Local &lt;News&gt; &amp; Co'));
  assert.ok(!html.includes('<News>'));
  assert.ok(html.includes('href="https://console.eventrunner.org/invite/i1#token=abc"'));
});

test('the Postmark mailer posts one message with the server token', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ MessageID: 'm1' }) };
  };
  const mailer = createPostmarkMailer({ token: 'pm-token', from: 'Event Runner <hello@console.example>', fetch });
  await mailer.sendInvite(invite);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.postmarkapp.com/email');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['X-Postmark-Server-Token'], 'pm-token');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.To, 'sam@example.org');
  assert.equal(body.From, 'Event Runner <hello@console.example>');
  assert.equal(body.MessageStream, 'outbound');
  assert.equal(body.TrackLinks, 'None');
  assert.equal(body.TrackOpens, false);
  assert.equal(body.Subject, 'Join Local <News> & Co on Event Runner');
  assert.ok(body.TextBody && body.HtmlBody);
});

test('the Postmark mailer resolves to the MessageID and treats an answer without one as not accepted', async () => {
  const answer = (json) => createPostmarkMailer({ token: 't', from: 'a@b.example', fetch: async () => ({ ok: true, status: 200, json }) });
  assert.deepEqual(await answer(async () => ({ MessageID: 'pm-7', ErrorCode: 0 })).sendInvite(invite), { messageId: 'pm-7' });
  for (const json of [async () => ({}), async () => ({ MessageID: '' }), async () => { throw new SyntaxError('not JSON'); }]) {
    await assert.rejects(answer(json).sendReportReceived({ to: 'pat@example.org', category: 'bug', url: 'https://x.example/p', description: 'x', reference: 'er_1' }),
      /Postmark answered the report received email with HTTP 200 and no MessageID/);
  }
});

test('the signup email keeps the single-use URL intact with tracking off', async () => {
  const sent = [];
  const mailer = createPostmarkMailer({ token: 'pm-token', from: 'a@b.example', fetch: async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ MessageID: 'signup-message' }) };
  } });
  const link = 'https://console.example/start/test#token=fixture';
  const result = await mailer.sendSignupLink({ to: 'recipient@example.org', organizationName: 'Example Press', link, expiresInDays: 30 });
  assert.deepEqual(result, { messageId: 'signup-message' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].To, 'recipient@example.org');
  assert.equal(sent[0].TrackLinks, 'None');
  assert.equal(sent[0].TrackOpens, false);
  assert.ok(sent[0].TextBody.includes(link));
  assert.ok(sent[0].HtmlBody.includes(`href="${link}"`));
});

test('the Postmark mailer throws on a refused send and never logs the token', async () => {
  const fetch = async () => ({ ok: false, status: 422, json: async () => ({ ErrorCode: 300, Message: 'Invalid' }) });
  const mailer = createPostmarkMailer({ token: 'pm-token', from: 'a@b.example', fetch });
  await assert.rejects(mailer.sendInvite(invite), (err) => {
    assert.match(err.message, /422/);
    assert.ok(!err.message.includes('pm-token'));
    return true;
  });
});

test('the suppression lookup asks the outbound stream about one address with the server token', async () => {
  const calls = [];
  const lookup = (status, json) => createPostmarkMailer({
    token: 'pm-token', from: 'a@b.example',
    fetch: async (url, init) => { calls.push({ url, init }); return { ok: status === 200, status, json }; },
  });
  assert.equal(await lookup(200, async () => ({ Suppressions: [{ EmailAddress: 'Ops@Example.org', SuppressionReason: 'HardBounce' }] })).isSuppressed('ops@example.org'), true);
  assert.equal(calls[0].url, 'https://api.postmarkapp.com/message-streams/outbound/suppressions/dump?EmailAddress=ops%40example.org');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers['X-Postmark-Server-Token'], 'pm-token');
  assert.equal(await lookup(200, async () => ({ Suppressions: [] })).isSuppressed('ops@example.org'), false);
  await assert.rejects(lookup(401, async () => ({})).isSuppressed('ops@example.org'), /suppression lookup with HTTP 401/);
  await assert.rejects(lookup(200, async () => ({})).isSuppressed('ops@example.org'), /without a list/);
});

const change = {
  to: 'ana@example.org',
  organizationName: 'NC Local',
  eventName: 'Summit <2027>',
  status: 'declined',
  link: 'https://console.eventrunner.org/organizations/o1/applications/a1',
  note: 'This is not an event.',
};

test('statusChangeMessage says the status in plain words, with the note and the link', () => {
  const message = statusChangeMessage(change);
  assert.equal(message.subject, 'We cannot build this site: Summit <2027>');
  assert.match(message.text, /We cannot build this site\./);
  assert.match(message.text, /Note from the hosting team:\nThis is not an event\./);
  assert.match(message.text, /Open your request:\nhttps:\/\/console\.eventrunner\.org\/organizations\/o1\/applications\/a1/);
  assert.ok(message.html.includes('Summit &lt;2027&gt;'));
  assert.ok(!/firebase|project|tenant/i.test(message.text));
});

test('statusChangeMessage has words for every status after draft and refuses an unknown one', () => {
  assert.deepEqual(Object.keys(STATUS_WORDS).sort(), [
    'approved', 'build-reconnect', 'build-waiting', 'declined', 'launched', 'ready', 'withdrawn',
  ]);
  for (const status of Object.keys(STATUS_WORDS)) {
    assert.ok(statusChangeMessage({ ...change, status, note: null }).text.length > 0, status);
  }
  const accepted = statusChangeMessage({ ...change, status: 'approved', note: null }).text;
  assert.match(accepted, /accepted the agreement/);
  assert.match(accepted, /building your site/);
  assert.match(accepted, /email you when it is ready/);
  const reconnect = statusChangeMessage({ ...change, status: 'build-reconnect', note: null });
  assert.match(reconnect.subject, /^Reconnect your ticket account:/);
  assert.match(reconnect.text, /select Reconnect.*select Retry/);
  const waiting = statusChangeMessage({ ...change, status: 'build-waiting', note: null });
  assert.match(waiting.subject, /^Your web address needs more time:/);
  assert.match(waiting.text, /Setup is paused/);
  assert.match(waiting.text, /select Check again to resume setup/);
  assert.match(waiting.text, /must check again before setup can continue/);
  assert.match(waiting.html, /select Check again/);
  assert.doesNotMatch(waiting.text.split('\n')[0], /failed|did not finish/);
  assert.ok(!statusChangeMessage({ ...change, link: '' }).text.includes('Open your request'));
  assert.throws(() => statusChangeMessage({ ...change, status: 'lost' }), TypeError);
});

test('operatorNoticeMessage names the organization and the event', () => {
  const message = operatorNoticeMessage({ organizationName: 'NC Local', eventName: 'Summit', link: 'https://x.example/a', kind: 'started' });
  assert.equal(message.subject, 'Build started: Summit from NC Local');
  assert.match(message.text, /NC Local accepted the agreement for Summit\./);
});

test('operatorNoticeMessage says what happened to a build, and nothing about a payment', () => {
  const notice = { organizationName: 'NC Local', eventName: 'Summit', link: 'https://x.example/a', site: 'test-site', appId: 'test-app-record', failedStep: 'first-deploy', attempt: 3, attempts: 3, runUrl: 'https://github.com/example/repo/actions/runs/42' };
  const notStarted = operatorNoticeMessage({ ...notice, kind: 'build-failed' });
  assert.equal(notStarted.subject, '[test-site] BUILD_NEEDS_AGENT: The build did not start');
  const failed = operatorNoticeMessage({ ...notice, kind: 'build-run-failed', problem: 'Web address: no certificate.' });
  assert.equal(failed.subject, '[test-site] BUILD_NEEDS_AGENT: The build stopped');
  assert.match(failed.html, /Event Runner operator alert/);
  assert.match(failed.text, /record: test-app-record\nfailed step: first-deploy\nattempt: 3 of 3/);
  assert.match(failed.text, /url: https:\/\/github\.com\/example\/repo\/actions\/runs\/42/);
  assert.match(failed.text, /Web address: no certificate\./);
  assert.match(failed.text, /Retry the build/);
  const waiting = operatorNoticeMessage({ ...notice, kind: 'build-waiting' });
  assert.equal(waiting.subject, '[test-site] BUILD_NEEDS_AGENT: Waiting for the web address');
  assert.match(waiting.text, /Setup is paused/);
  assert.match(waiting.text, /open Deployments and select Retry the build to resume setup/);
  assert.match(waiting.text, /An Owner can also check again on the request status page/);
  assert.match(waiting.html, /select Retry the build/);
  assert.doesNotMatch(waiting.text.split('\n')[0], /failed|did not finish/);
  for (const text of [notStarted.text, failed.text, waiting.text]) assert.ok(!/pay/i.test(text), text);
});

const COPY = Object.freeze({
  to: 'ana@example.org',
  organizationName: 'NC Local',
  eventName: 'Summit',
  title: 'Test agreement',
  version: 3,
  body: 'First <b>test</b> paragraph.\nIts second line.\n\nSecond test paragraph.',
  sha256: 'abc123',
  typedName: 'Ana <Owner>',
  legalName: 'NC Local Inc.',
  signerTitle: 'Director',
  acceptedAt: '2026-11-04T15:00:00.000Z',
  link: 'https://x.example/a',
});

test('agreement delivery retries temporary failures with the same dated PDF and message', async () => {
  for (const first of [429, 500, 503, 'network', 'aborted']) {
    const requests = [];
    const waits = [];
    const mailer = createPostmarkMailer({
      token: 'pm-token', from: 'a@b.example', sleep: async (ms) => waits.push(ms),
      fetch: async (url, request) => {
        requests.push({ url, ...request });
        if (requests.length === 1) {
          if (first === 'network') throw new TypeError('network unavailable');
          if (first === 'aborted') throw Object.assign(new Error('request aborted'), { name: 'AbortError' });
          return { ok: false, status: first, json: async () => ({ ErrorCode: 100 }) };
        }
        return { ok: true, status: 200, json: async () => ({ MessageID: 'm2' }) };
      },
    });
    await mailer.sendAgreementCopy(COPY);
    assert.equal(requests.length, 2, first);
    assert.deepEqual(requests[1], requests[0], first);
    assert.deepEqual(waits, [1000], first);
    const sent = JSON.parse(requests[1].body);
    assert.equal(sent.To, 'ana@example.org');
    assert.match(sent.TextBody, /Version: 3/);
    assert.match(sent.TextBody, /November 4, 2026 at 10:00 AM EST/);
    const pdf = await PDFDocument.load(Buffer.from(sent.Attachments[0].Content, 'base64'));
    assert.equal(pdf.getTitle(), 'Test agreement, version 3');
  }
});

test('agreement retries stop after three attempts and leave permanent refusals alone', async () => {
  for (const status of [401, 404, 413, 415, 422, 429, 503]) {
    let calls = 0;
    const waits = [];
    const mailer = createPostmarkMailer({
      token: 'pm-token', from: 'a@b.example', sleep: async (ms) => waits.push(ms),
      fetch: async () => { calls += 1; return { ok: false, status, json: async () => ({ ErrorCode: 300 }) }; },
    });
    await assert.rejects(mailer.sendAgreementCopy(COPY), (err) => {
      assert.match(err.message, new RegExp(`HTTP ${status}`));
      assert.ok(!err.message.includes('pm-token'));
      return true;
    });
    const temporary = status === 429 || status === 503;
    assert.equal(calls, temporary ? 3 : 1, status);
    assert.deepEqual(waits, temporary ? [1000, 2000] : [], status);
  }
});

test('the copy retry does not repeat other mail or unknown programming errors', async () => {
  let calls = 0;
  const waits = [];
  const mailer = createPostmarkMailer({
    token: 'pm-token', from: 'a@b.example', sleep: async (ms) => waits.push(ms),
    fetch: async () => { calls += 1; return { ok: false, status: 503, json: async () => ({ ErrorCode: 100 }) }; },
  });
  await assert.rejects(mailer.sendInvite(invite), /HTTP 503/);
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
  const broken = createPostmarkMailer({
    token: 'pm-token', from: 'a@b.example', sleep: async (ms) => waits.push(ms),
    fetch: async () => { calls += 1; throw new Error('unexpected adapter error'); },
  });
  await assert.rejects(broken.sendAgreementCopy(COPY), /unexpected adapter error/);
  assert.equal(calls, 2);
  assert.deepEqual(waits, []);
});

test('the agreement note says who accepted, when and which version, with escaped HTML and no text or hash', () => {
  const message = agreementCopyMessage(COPY);
  assert.equal(message.subject, 'Your copy of the agreement: Summit');
  for (const part of ['Agreement accepted', 'on behalf of NC Local Inc. for Summit.', 'Version: 3', 'Ana <Owner>, Director', 'November 4, 2026 at 10:00 AM EST', 'attached as a PDF', 'https://x.example/a']) {
    assert.ok(message.text.includes(part), part);
  }
  assert.ok(message.html.includes('Ana &lt;Owner&gt;, Director'));
  assert.ok(!message.html.includes('<Owner>'));
  assert.ok(message.html.includes('Event Runner'));
  for (const body of [message.text, message.html]) {
    assert.ok(!body.includes('abc123'));
    assert.ok(!body.includes('test</b> paragraph'));
    assert.ok(!body.includes('test&lt;/b&gt; paragraph'));
  }
  assert.ok(!agreementCopyMessage({ ...COPY, link: '' }).text.includes('Open your request'));
});

test('the Postmark mailer attaches the agreement as a PDF of its text and record', async () => {
  const bodies = [];
  const fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ MessageID: 'm1' }) };
  };
  await createPostmarkMailer({ token: 't', from: 'a@b.example', fetch }).sendAgreementCopy(COPY);
  const [sent] = bodies;
  assert.equal(sent.Tag, 'console-agreement');
  assert.equal(sent.Attachments.length, 1);
  const [file] = sent.Attachments;
  assert.equal(file.ContentType, 'application/pdf');
  assert.equal(file.Name, 'Event Runner agreement, version 3.pdf');
  const pdf = await PDFDocument.load(Buffer.from(file.Content, 'base64'));
  assert.equal(pdf.getTitle(), 'Test agreement, version 3');
  assert.equal(pdf.getPageCount(), 1);
});

test('the agreement PDF runs to more pages for a long text and draws text outside its font', async () => {
  const body = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} of the test text, long enough to wrap onto a second line on the page. Nguyễn Văn 東京.`).join('\n\n');
  const pdf = await PDFDocument.load(await agreementPdf({ ...COPY, body, typedName: 'Nguyễn' }));
  assert.ok(pdf.getPageCount() >= 3);
});

test('the agreement PDF draws text as stored and writes a character no font has as its code point, never "?"', async () => {
  const doc = await PDFDocument.create();
  const sample = 'Liability ≤ € — Łódź 李明';
  const { regular, bold } = await embedFaces(doc, [sample]);
  for (const face of [regular, bold]) assert.equal(drawable(face, sample), 'Liability ≤ € — Łódź [U+674E U+660E]');
  // Controls, joiners, the soft hyphen, separators and the U+FFFF sentinel have no glyph of their own.
  assert.equal(drawable(regular, 'a\u0007b 😀 Jo\u200Dse co\u00ADop A\u2028B Ana\uFFFF'), 'a[U+0007]b [U+1F600] Jo[U+200D]se co[U+00AD]op A[U+2028]B Ana[U+FFFF]');

  // The symbol font is embedded only when the text needs it.
  const fonts = async (copy) => {
    const pdf = await PDFDocument.load(await agreementPdf(copy));
    return pdf.context.enumerateIndirectObjects()
      .filter(([, o]) => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Font') && o.get(PDFName.of('Subtype')) !== PDFName.of('CIDFontType2'))
      .map(([, o]) => String(o.get(PDFName.of('BaseFont'))).replace(/-\d+$/, ''));
  };
  assert.deepEqual((await fonts(COPY)).sort(), ['/Courier', '/NotoSans-Bold', '/NotoSans-Regular']);
  assert.ok((await fonts({ ...COPY, body: sample, typedName: '李明' })).includes('/DejaVuSans'));
});

test('the Postmark mailer sends status and operator email with their own tags', async () => {
  const bodies = [];
  const fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ MessageID: 'm1' }) };
  };
  const mailer = createPostmarkMailer({ token: 't', from: 'a@b.example', fetch });
  await mailer.sendStatusChange(change);
  await mailer.sendOperatorNotice({ to: 'ops@ccm.example', organizationName: 'NC Local', eventName: 'Summit', link: '' });
  assert.deepEqual(bodies.map((b) => [b.To, b.Tag]), [['ana@example.org', 'console-status'], ['ops@ccm.example', 'console-operator']]);
});

test('every console email is in the Event Runner frame with its link as a button', () => {
  const messages = [
    inviteMessage({ organizationName: 'NC Local', inviterEmail: 'a@b.example', role: 'owner', link: 'https://x.example/i', expiresInDays: 7 }),
    ...Object.keys(STATUS_WORDS).map((status) => statusChangeMessage({ ...change, status, note: 'Use the new logo.' })),
    ...['started', 'build-waiting', 'build-failed', 'build-run-failed', 'site-unavailable'].map((kind) => operatorNoticeMessage({ organizationName: 'NC Local', eventName: 'Summit', link: 'https://x.example/a', kind, problem: 'No certificate.' })),
    agreementCopyMessage(COPY),
  ];
  for (const { subject, html } of messages) {
    assert.match(html, /^<!doctype html>/, subject);
    assert.match(html, />Event Runner</, subject);
    assert.match(html, /<h1 /, subject);
    assert.match(html, /<a href="https:\/\/[^"]+" style="display:inline-block;/, subject);
  }
});

test('the Postmark mailer needs a token and a sender', () => {
  assert.throws(() => createPostmarkMailer({ token: '', from: 'a@b.example', fetch() {} }), TypeError);
  assert.throws(() => createPostmarkMailer({ token: 't', from: '', fetch() {} }), TypeError);
});

test('a Postmark request that does not answer stops at the time limit', async () => {
  const mailer = createPostmarkMailer({
    token: 'pm-token', from: 'a@b.example', timeoutMs: 20,
    fetch: (url, request) => new Promise((resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason));
    }),
  });
  // AbortSignal.timeout does not hold the event loop open; a running function does.
  const hold = setInterval(() => {}, 1000);
  try {
    await assert.rejects(
      mailer.sendReportReceived({ to: 'pat@example.org', category: 'bug', url: 'https://x.example/p', description: 'The save button does nothing.', reference: 'er_1' }),
      { name: 'TimeoutError' },
    );
  } finally {
    clearInterval(hold);
  }
});

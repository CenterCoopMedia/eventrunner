'use strict';

const { rgbToHex } = require('shared/theme');

// The shipped speaker.reminder template, rendered through the same path
// the endpoint uses (renderReminder → render → withLegalFooter), plus the
// request checks and the CSV cell rule. The handler's auth, dedupe and
// demo guard run against the real Firestore emulator in
// tests/speaker-reminders.rules.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');

const { getDefaultTemplate, validateOverridePayload } = require('../email/templates.cjs');
const { speakerReadiness } = require('shared/speakerReadiness');
const {
  internals: { renderReminder, readSelection, csvForRows, reminderTokenValues, MAX_RECIPIENTS },
} = require('./reminders.cjs');

const CONFIG = {
  event: {
    name: 'Example Event',
    sender: { email: 'events@example.test', name: 'Example Event' },
    legal: { postalAddressHtml: 'Example Org<br>1 Main St', supportEmail: 'help@example.test' },
    days: [{ id: 'day-1', date: '2027-05-13' }],
    social: { handles: [] },
  },
  theme: { colors: { primary: rgbToHex([29, 78, 122]), ink: rgbToHex([26, 26, 46]) } },
  tierA: { publicUrl: 'https://site.example.test/events/conference/' },
};
const ACTOR = { uid: 'staff-1', email: 'staff@example.test' };
const HOSTILE = '<script>alert(1)</script> & "quotes"';
const DASHBOARD = 'https://site.example.test/events/conference/speaker/dashboard';

// Whole URLs in a message, so a check compares the full link, not a substring.
function linksIn(text) {
  return text.match(/https?:\/\/[^\s"'<>]+/g) ?? [];
}

function hrefsIn(html) {
  return [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
}

function hostileRecipient(overrides = {}) {
  const speaker = { firstName: HOSTILE, lastName: '', email: ' speaker@example.test ', bio: '', headshotPath: '' };
  const sessions = [{ id: 's1', title: `Panel ${HOSTILE}`, description: '', visible: true, speakerIds: ['sp1'] }];
  const readiness = speakerReadiness({ speaker, sessions, materialsBySession: {} });
  return { speaker, readiness, items: readiness.missing, ...overrides };
}

function renderShipped(recipient, override = null) {
  return renderReminder({
    template: getDefaultTemplate('speaker.reminder'),
    override,
    config: CONFIG,
    actor: ACTOR,
    ...recipient,
  });
}

test('the shipped reminder escapes names and session titles in html and keeps them plain in text', () => {
  const out = renderShipped(hostileRecipient());
  const { html, text, subject } = out.delivered;
  assert.equal(subject, 'Items we still need for Example Event');
  assert.ok(!html.includes('<script>'), 'no raw script tag reaches the html body');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;'));
  assert.ok(html.includes(`Send us a description for: Panel &lt;script&gt;`));
  assert.ok(text.includes(`Hi ${HOSTILE}`));
  assert.ok(text.includes(`- Send your slides or other materials for: Panel ${HOSTILE}.`));
  assert.ok(text.includes('- Add a short biography to your speaker profile.'));
  assert.ok(text.includes('- Add a headshot to your speaker profile.'));
  assert.deepEqual(hrefsIn(html), [DASHBOARD, 'mailto:staff@example.test', 'mailto:help@example.test']);
  assert.deepEqual(linksIn(text), [DASHBOARD]);
  assert.ok(text.includes('write to staff@example.test'));
  // The footer the provider gets is in the preview, once.
  assert.equal(text.split('Example Org').length - 1, 1);
  assert.equal(out.message.to, 'speaker@example.test');
  assert.equal(out.message.tag, 'speaker.reminder');
  assert.equal(out.message.storeRendered, true);
});

test('a speaker with no account gets the sign-in step, whatever items staff chose', () => {
  const recipient = hostileRecipient({ items: ['materials'] });
  const line = 'Sign in once as speaker@example.test, with Google or with a code we email you.';
  const out = renderShipped(recipient);
  assert.ok(out.delivered.text.includes(`- ${line}`));
  assert.ok(out.delivered.html.includes(`<li>${line}`));

  // Wording staff saved before the step existed still carries it.
  const { parseSpeakerWording } = require('../email/templates/speakerWordingFields.cjs');
  const fields = { ...parseSpeakerWording('speaker.reminder', getDefaultTemplate('speaker.reminder')), introduction: 'Our own words.' };
  const saved = renderShipped(recipient, { fields });
  assert.equal(saved.usedFallback, false);
  assert.ok(saved.delivered.text.includes('Our own words.'));
  assert.ok(saved.delivered.text.includes(`- ${line}`));

  const linked = { ...recipient, readiness: { ...recipient.readiness, account: false } };
  assert.ok(!renderShipped(linked).delivered.text.includes('Sign in once'));
});

test('a reminder names only the chosen items the speaker is missing', () => {
  const recipient = hostileRecipient();
  const out = renderShipped({ ...recipient, items: ['materials'] });
  assert.ok(!out.delivered.text.includes('biography'));
  assert.ok(!out.delivered.text.includes('headshot'));
  assert.ok(!out.delivered.text.includes('description for'));
  assert.ok(out.delivered.text.includes('materials for: Panel'));
  assert.ok(!out.delivered.html.includes('biography'));

  const values = reminderTokenValues({
    config: CONFIG,
    speaker: recipient.speaker,
    readiness: { ...recipient.readiness, bio: false },
    items: ['bio'],
    actor: ACTOR,
  });
  assert.equal(values.needs_bio, '', 'a chosen item the speaker has done is left out');
});

test('a reminder is refused when the event has no public site address', () => {
  assert.throws(
    () => renderReminder({
      template: getDefaultTemplate('speaker.reminder'),
      override: null,
      config: { ...CONFIG, tierA: {} },
      actor: ACTOR,
      ...hostileRecipient(),
    }),
    (err) => err.status === 409 && /public site address/.test(err.message),
  );
});

test('wording that hides the dashboard link inside an {{#if}} block never reaches a speaker', () => {
  // A link only inside another item's block is refused at save, and a stored
  // copy of it falls back to the shipped wording, so the only "no link"
  // refusal left is a missing site address.
  const override = {
    text: 'Dear {{speaker_name}}.{{#if needs_bio}} Add a biography at {{dashboard_url}}.{{/if}}',
  };
  const check = validateOverridePayload('speaker.reminder', override);
  assert.equal(check.ok, false);
  assert.match(check.errors.join(';'), /missing required token \{\{dashboard_url\}\}/);
  const recipient = hostileRecipient();
  const items = recipient.readiness.missing.filter((item) => item !== 'bio');
  const out = renderShipped({ ...recipient, items }, override);
  assert.equal(out.usedFallback, true);
  assert.deepEqual(linksIn(out.delivered.text), [DASHBOARD]);
});

test('saved wording is used, and wording with an unknown token or no dashboard link is refused', () => {
  const override = {
    subject: 'Reminder from {{event_name}}',
    text: 'Dear {{speaker_name}}, open {{dashboard_url}}{{#if materials_sessions}} for {{materials_sessions}}{{/if}}.',
  };
  assert.deepEqual(validateOverridePayload('speaker.reminder', override), { ok: true, errors: [] });
  const out = renderShipped(hostileRecipient(), override);
  assert.equal(out.delivered.subject, 'Reminder from Example Event');
  assert.ok(out.delivered.text.startsWith(`Dear ${HOSTILE}, open ${DASHBOARD} for Panel`));
  assert.equal(out.usedFallback, false);

  const unknown = validateOverridePayload('speaker.reminder', { text: '{{dashboard_url}} {{deadline}}' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.errors.join(';'), /unknown token \{\{deadline\}\}/);

  const noLink = validateOverridePayload('speaker.reminder', { text: 'Hi {{speaker_name}}.' });
  assert.equal(noLink.ok, false);
  assert.match(noLink.errors.join(';'), /missing required token \{\{dashboard_url\}\}/);

  // A stored override that fails the check falls back to the shipped copy.
  const fallback = renderShipped(hostileRecipient(), { text: 'Hi {{nope}}' });
  assert.equal(fallback.usedFallback, true);
  assert.ok(fallback.delivered.text.includes('We still need these items'));
});

test('a selection needs one to MAX_RECIPIENTS speaker ids and known topics', () => {
  assert.throws(() => readSelection({}), /Choose at least one speaker/);
  assert.throws(() => readSelection({ speakerIds: ['a/b'] }), /speaker id/);
  assert.throws(
    () => readSelection({ speakerIds: Array.from({ length: MAX_RECIPIENTS + 1 }, (_, i) => `s${i}`) }),
    /at most/,
  );
  assert.throws(() => readSelection({ speakerIds: ['a'], topics: ['other'] }), /topics/);
  assert.deepEqual(readSelection({ speakerIds: ['a', 'a', 'b'], topics: ['materials'] }), {
    speakerIds: ['a', 'b'],
    topics: ['materials'],
  });
  assert.deepEqual(readSelection({ speakerIds: ['a'] }).topics, ['account', 'bio', 'headshot', 'description', 'materials']);
});

test('the readiness CSV has one row per speaker and escapes formula cells', () => {
  const stores = { speakers: new Map([['sp1', { email: '=cmd@example.test' }]]) };
  const csv = csvForRows([{
    id: 'sp1',
    name: '+Sum',
    status: 'accepted',
    readiness: {
      missing: ['bio', 'materials'],
      descriptionSessions: [],
      materialsSessions: [{ id: 's1', title: '@Panel' }, { id: 's2', title: 'Two' }],
      pendingMaterialsSessions: [{ id: 's3', title: '-Pending' }],
    },
    // 9:30 PM on October 18 in New York.
    lastRemindedAt: '2026-10-19T01:30:00.000Z',
  }], stores, { timezone: 'America/New_York' });
  const [header, row, end] = csv.split('\r\n');
  assert.equal(header, '"Name","Email","Status","Missing","Sessions without a description","Sessions without materials","Sessions with materials waiting for review","Last reminded (America/New_York)"');
  assert.equal(row, `"'+Sum","'=cmd@example.test","accepted","Biography; Materials","","'@Panel; Two","'-Pending","2026-10-18 21:30:00"`);
  assert.equal(end, '');
});

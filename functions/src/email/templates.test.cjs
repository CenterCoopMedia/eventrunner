'use strict';

const { rgbToHex } = require('shared/theme');

const test = require('node:test');
const assert = require('node:assert/strict');

const { render, validateTemplateBody, internals: renderInternals } = require('./render.cjs');
const {
  getDefaultTemplate,
  listTemplateIds,
  loadTemplate,
  validateOverridePayload,
  resetTemplateCacheForTest,
  internals,
} = require('./templates.cjs');
const { renderAttendeeTemplate } = require('./attendeeTemplates.cjs');
const { wrap, LAYOUT_TOKENS } = require('./templates/layout.cjs');

const CONFIG = {
  event: {
    name: 'Example Summit 2027',
    shortName: 'EX27',
    sender: { email: 'summit@example.org', name: 'Example Summit' },
    legal: {
      operatorName: 'Example Org',
      postalAddressHtml: 'Example Org<br>1 Main St<br>Springfield',
      supportEmail: 'help@example.org',
    },
    days: [{ id: 'day-1', date: '2027-05-13' }],
    venue: { name: 'Hall', addressLine1: '1 Main St', city: 'Springfield' },
    social: { handles: [] },
  },
  // Non-hex sentinels: the renderer copies any string through the token,
  // and hex literals stay banned outside email/templates/ (ADR 0001, decision 10).
  theme: { colors: { primary: rgbToHex([29, 78, 122]), ink: rgbToHex([26, 26, 46]) } },
  tierA: { publicUrl: 'https://summit.example.org' },
};

/**
 * The href of the link whose whole text is `label`, or null. A test that
 * only finds the address somewhere in the body would also pass when it sat
 * in a query string or behind another host.
 */
function linkHref(html, label) {
  for (const match of html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)) {
    if (match[2] === label) return match[1];
  }
  return null;
}

/** Minimal fake Firestore over a doc map, counting reads per doc id. */
function makeFakeDb(docs = {}) {
  const reads = {};
  return {
    reads,
    setDoc(id, data) {
      docs[id] = data;
    },
    collection(name) {
      assert.equal(name, 'email_templates');
      return {
        doc(id) {
          return {
            async get() {
              reads[id] = (reads[id] || 0) + 1;
              const data = docs[id];
              return { exists: data !== undefined, data: () => data };
            },
          };
        },
      };
    },
  };
}

test.beforeEach(() => resetTemplateCacheForTest());

// --- registry -------------------------------------------------------------

test('listTemplateIds includes account, speaker, claim, and native ticket confirmations', () => {
  assert.deepEqual(listTemplateIds().sort(), [
    'account.welcome',
    'admin.access_granted',
    'admin.conference_deletion',
    'admin.signup_deletion',
    // ADR 0008 §5: an organizer approved an attendee.
    'attendee.approved',
    'auth.otp',
    // Issue #330: change request notices, fixed wording.
    'changeRequest.declined',
    'changeRequest.done',
    'changeRequest.received',
    // Issue #683: sign-up for a small event, fixed wording.
    'event.cancelled',
    'event.changed',
    'event.email_confirmation',
    'event.reminder',
    'event.signup_confirmation',
    'feedback.confirmation',
    // Issue #208 part 4: an issued invoice, emailed by staff with its PDF.
    'invoice.send',
    // Issue #324: session pitch receipt and decision emails.
    'pitch.accepted',
    'pitch.declined',
    'pitch.receipt',
    // §6.3 phase 3: tokenized WITH the invite/wizard pipeline, not after
    // it — a non-CJS deployment cannot exercise the pipeline otherwise
    // (issue #21, issue #22).
    'speaker.accepted',
    'speaker.confirmation',
    'speaker.discussion_points',
    'speaker.invite',
    // ADR 0008 §3: a submitted speaker profile.
    'speaker.profile_received',
    // Staff reminders to accepted speakers (speakers/reminders.cjs).
    'speaker.reminder',
    // §6.3 phase 4: could not be finished before the provider that
    // parameterizes them existed (issue #33).
    'ticket.attendee_confirmation',
    // Issue #1051: a ticket that admitted its holder was canceled or refunded.
    'ticket.cancelled',
    'ticket.claim_prompt',
    'ticket.get_ticket',
    'ticket.order_confirmation',
    // Bank payments that settle later (ticketing/commerceEmail.cjs).
    'ticket.payment_failed',
    'ticket.payment_processing',
  ]);
});

test('getDefaultTemplate returns modules for known ids, null otherwise', () => {
  assert.equal(getDefaultTemplate('auth.otp').id, 'auth.otp');
  assert.equal(getDefaultTemplate('account.welcome').id, 'account.welcome');
  assert.equal(getDefaultTemplate('nope'), null);
});

test('storeRendered flags match the spec', () => {
  assert.equal(getDefaultTemplate('auth.otp').storeRendered, false);
  assert.equal(getDefaultTemplate('account.welcome').storeRendered, true);
  // The invitation body carries a bearer token, so it gets auth.otp's
  // treatment rather than account.welcome's (§3.1: never persist rendered
  // content for auth mail). The acceptance confirmation carries none.
  assert.equal(getDefaultTemplate('speaker.invite').storeRendered, false);
  assert.equal(getDefaultTemplate('speaker.accepted').storeRendered, true);
  assert.equal(getDefaultTemplate('speaker.confirmation').storeRendered, true);
  assert.equal(getDefaultTemplate('speaker.discussion_points').storeRendered, false);
  // A reminder carries no credential, so the email log keeps its body.
  assert.equal(getDefaultTemplate('speaker.reminder').storeRendered, true);
  // The approval email carries links, never a credential.
  assert.equal(getDefaultTemplate('attendee.approved').storeRendered, true);
  // Neither ticket.* mail carries a bearer credential.
  assert.equal(getDefaultTemplate('ticket.get_ticket').storeRendered, true);
  assert.equal(getDefaultTemplate('ticket.claim_prompt').storeRendered, true);
});

test('required tokens match the spec', () => {
  assert.deepEqual(getDefaultTemplate('auth.otp').requiredTokens, ['code']);
  assert.deepEqual(getDefaultTemplate('account.welcome').requiredTokens, ['login_url']);
  assert.deepEqual(getDefaultTemplate('speaker.invite').requiredTokens, ['invite_url']);
  assert.deepEqual(getDefaultTemplate('speaker.accepted').requiredTokens, ['profile_wizard_url']);
  assert.deepEqual(getDefaultTemplate('speaker.confirmation').requiredTokens, ['session_title']);
  assert.deepEqual(getDefaultTemplate('speaker.discussion_points').requiredTokens, [
    'speaker_name', 'discussion_points', 'submission_revision', 'submitted_at',
  ]);
  assert.deepEqual(getDefaultTemplate('speaker.reminder').requiredTokens, ['dashboard_url']);
  assert.deepEqual(getDefaultTemplate('speaker.profile_received').requiredTokens, ['profile_url']);
  // registration_url is optional: empty when the form asks no questions.
  assert.deepEqual(getDefaultTemplate('attendee.approved').requiredTokens, ['dashboard_url']);
  // Every provider-parameterized field on the ticket.* pair can legitimately
  // be absent (§3.5 `action: 'await_approval'` sends no CTA at all), so
  // neither template requires one.
  assert.deepEqual(getDefaultTemplate('ticket.get_ticket').requiredTokens, []);
  assert.deepEqual(getDefaultTemplate('ticket.claim_prompt').requiredTokens, []);
});

// --- ticket.* CTA conditional (§6.2: "omits the button block entirely when
// cta_url is null") ----------------------------------------------------

test('ticket.get_ticket renders the CTA button when cta_url is set', () => {
  const out = render({
    template: getDefaultTemplate('ticket.get_ticket'),
    tokenValues: {
      first_name: 'Ada',
      cta_label: 'Get your ticket',
      cta_url: 'https://tickets.example.org/buy',
      provider_note: '',
      registration_closes: '',
    },
    config: CONFIG,
  });
  assert.equal(linkHref(out.html, 'Get your ticket'), 'https://tickets.example.org/buy');
  assert.match(out.text, /^Get your ticket:\nhttps:\/\/tickets\.example\.org\/buy$/m);
});

test('ticket.get_ticket omits the CTA button entirely when cta_url is null', () => {
  const out = render({
    template: getDefaultTemplate('ticket.get_ticket'),
    tokenValues: {
      first_name: 'Ada',
      cta_label: '',
      cta_url: '',
      provider_note: 'An organizer will confirm your registration.',
      registration_closes: '',
    },
    config: CONFIG,
  });
  // The CTA button carries this inline style; nothing else in the mail does.
  assert.ok(!out.html.includes('display:inline-block'));
  assert.ok(!out.text.includes('undefined'));
  assert.ok(out.html.includes('An organizer will confirm your registration.'));
  // No warnings: the conditional resolves before token substitution, so a
  // dropped block's own tokens (cta_label here) are never evaluated.
  assert.deepEqual(out.warnings, []);
});

test('ticket.claim_prompt renders the CTA button when cta_url is set, and the ticket class', () => {
  const out = render({
    template: getDefaultTemplate('ticket.claim_prompt'),
    tokenValues: {
      first_name: 'Ada',
      ticket_class: 'General admission',
      cta_label: 'Claim your ticket',
      cta_url: 'https://example.org/claim',
      provider_note: '',
    },
    config: CONFIG,
  });
  assert.equal(linkHref(out.html, 'Claim your ticket'), 'https://example.org/claim');
  assert.ok(out.html.includes('General admission'));
});

test('ticket.claim_prompt omits the CTA button and the ticket class when absent', () => {
  const out = render({
    template: getDefaultTemplate('ticket.claim_prompt'),
    tokenValues: {
      first_name: 'Ada',
      ticket_class: '',
      cta_label: '',
      cta_url: '',
      provider_note: '',
    },
    config: CONFIG,
  });
  assert.ok(!out.html.includes('display:inline-block'));
  assert.ok(!out.html.includes('General admission'));
  assert.deepEqual(out.warnings, []);
});

test('an override that drops the invite link is refused at save time', () => {
  const { validateOverridePayload } = require('./templates.cjs');
  const check = validateOverridePayload('speaker.invite', {
    html: '<p>Come and speak at {{event_name}}.</p>',
    text: 'Come and speak at {{event_name}}.',
  });
  assert.equal(check.ok, false);
  assert.equal(check.errors.some((e) => e.includes('{{invite_url}}')), true);
});

// --- shipped defaults are self-consistent ----------------------------------

test('every shipped default passes validateTemplateBody against itself', () => {
  for (const id of listTemplateIds()) {
    const t = getDefaultTemplate(id);
    const check = validateTemplateBody(t, { subject: t.subject, html: t.html, text: t.text });
    assert.deepEqual(check.errors, [], `${id}: ${check.errors.join('; ')}`);
    assert.equal(check.ok, true);
  }
});

test('no default references a token missing from its tokens list (incl. layout)', () => {
  const { referencedTokens } = renderInternals;
  for (const id of listTemplateIds()) {
    const t = getDefaultTemplate(id);
    const declared = new Set(t.tokens);
    for (const body of [t.subject, t.html, t.text]) {
      for (const name of referencedTokens(body)) {
        assert.ok(declared.has(name), `${id}: {{${name}}} not declared`);
      }
    }
  }
});

test('layout wrapper references exactly its declared LAYOUT_TOKENS', () => {
  const { referencedTokens } = renderInternals;
  assert.deepEqual([...referencedTokens(wrap(''))].sort(), [...LAYOUT_TOKENS].sort());
});

test('every _html token in a shipped default has a resolver', () => {
  for (const id of listTemplateIds()) {
    for (const token of getDefaultTemplate(id).tokens) {
      if (token.endsWith('_html')) {
        assert.ok(renderInternals.HTML_TOKEN_RESOLVERS[token], `${id}: no resolver for ${token}`);
      }
    }
  }
});

// --- render integration ----------------------------------------------------

test('auth.otp renders the code into both html and text', () => {
  const out = render({
    template: getDefaultTemplate('auth.otp'),
    tokenValues: { code: '482913', expiry_minutes: '10' },
    config: CONFIG,
  });
  // The code leads the subject and stands alone in its own element and line,
  // so mail apps detect it and one selection copies all of it.
  assert.equal(out.subject, '482913 is your sign-in code for Example Summit 2027');
  assert.match(out.html, /user-select:all;">482913<\/div>/);
  assert.match(out.text, /\n482913\n/);
  assert.ok(out.text.includes('10 minutes'));
  // {{brand_primary}} substituted into the header band:
  assert.ok(out.html.includes(rgbToHex([29, 78, 122])));
  assert.ok(out.html.includes('help@example.org'));
  assert.equal(out.usedFallback, false);
  assert.deepEqual(out.warnings, []);
});

test('account.welcome renders login_url in both bodies and next_steps_html from config', () => {
  for (const base of ['https://summit.example.org/', 'https://summit.example.org/events/conference/']) {
    const out = render({
      template: getDefaultTemplate('account.welcome'),
      tokenValues: { first_name: 'Ada', profile_url: `${base}profile` },
      config: { ...CONFIG, tierA: { ...CONFIG.tierA, publicUrl: base } },
    });
    assert.equal(linkHref(out.html, 'Sign in'), `${base}signin`);
    assert.ok(out.text.split('\n').includes(`Sign in: ${base}signin`));
    assert.ok(out.html.includes('<ul>')); // next_steps_html raw in html
    assert.ok(!out.text.includes('<ul>')); // stripped in text
    assert.deepEqual(out.warnings, []);
  }
});

// --- the event's social accounts in the footer (#231) ----------------------

const WITH_ACCOUNTS = {
  ...CONFIG,
  event: {
    ...CONFIG.event,
    social: {
      handles: [
        { platform: 'Mastodon', handle: '@eventname', url: 'https://example.org/@eventname' },
        { platform: 'Video', url: 'https://example.org/channel' },
      ],
    },
  },
};

/** A stand-in value for every token a template requires, so each renders. */
function requiredValues(template) {
  return Object.fromEntries(template.requiredTokens.map((token) => [token, 'x']));
}

test('account.welcome lists the event social accounts in both footers', () => {
  const out = render({
    template: getDefaultTemplate('account.welcome'),
    tokenValues: { first_name: 'Ada', profile_url: 'https://summit.example.org/profile' },
    config: WITH_ACCOUNTS,
  });
  assert.ok(out.html.includes('<a href="https://example.org/@eventname">Mastodon</a>'));
  assert.ok(out.html.includes('<a href="https://example.org/channel">Video</a>'));
  // Plain text keeps the address, one account per line, after the postal block.
  assert.ok(
    out.text.endsWith(
      'Example Org\n1 Main St\nSpringfield\n\n'
        + 'Mastodon: https://example.org/@eventname\nVideo: https://example.org/channel',
    ),
    out.text,
  );
  assert.deepEqual(out.warnings, []);
});

test('every shipped template carries the social accounts in html and text', () => {
  for (const id of listTemplateIds()) {
    const template = getDefaultTemplate(id);
    const out = render({ template, tokenValues: requiredValues(template), config: WITH_ACCOUNTS });
    assert.ok(out.html.includes('<a href="https://example.org/@eventname">Mastodon</a>'), id);
    assert.ok(out.text.includes('Mastodon: https://example.org/@eventname'), id);
    assert.ok(out.text.includes('Video: https://example.org/channel'), id);
  }
});

// A config/event written before the schema refused long or repeated
// accounts is still read by the mail path. It must list what the site footer
// lists: each name cut to the shared cap, and one account listed once.
test('a stored account list the schema would refuse is capped and de-duplicated in both footers', () => {
  const long = 'L'.repeat(60);
  const config = {
    ...CONFIG,
    event: {
      ...CONFIG.event,
      social: {
        handles: [
          { platform: 'Mastodon', url: 'https://example.org/@eventname' },
          { platform: ' Mastodon ', url: 'https://EXAMPLE.org/@eventname' },
          { platform: long, url: 'https://example.org/long' },
        ],
      },
    },
  };
  const out = render({
    template: getDefaultTemplate('account.welcome'),
    tokenValues: { first_name: 'Ada', profile_url: 'https://summit.example.org/profile' },
    config,
  });
  assert.equal(out.text.match(/Mastodon: /g).length, 1, out.text);
  assert.equal(out.html.match(/>Mastodon</g).length, 1);
  assert.ok(out.text.includes(`${'L'.repeat(40)}: https://example.org/long`), out.text);
  assert.ok(!out.text.includes('L'.repeat(41)));
  assert.ok(!out.html.includes('L'.repeat(41)));
});

test('an event with no usable social account adds nothing to either footer', () => {
  const template = getDefaultTemplate('account.welcome');
  const tokenValues = { first_name: 'Ada', profile_url: 'https://summit.example.org/profile' };
  const none = render({ template, tokenValues, config: CONFIG });
  // Option B adds event details; an absent social list still adds no footer row.
  assert.ok(none.text.includes('Hosted by Example Org\n'), none.text);
  assert.ok(none.html.includes('Hosted by Example Org'), none.html);
  assert.ok(none.text.endsWith(CONFIG.event.legal.postalAddressHtml.replaceAll('<br>', '\n')), none.text);
  assert.doesNotMatch(none.html, /<p[^>]*>\s*<\/p>/);
  const footerStart = none.html.indexOf(CONFIG.event.legal.postalAddressHtml);
  assert.notEqual(footerStart, -1);
  const footer = none.html.slice(footerStart);
  assert.ok(!footer.includes('&middot;'));
  assert.deepEqual(none.warnings, []);
  // Absent, and holding only a link the shared check refuses, read the same.
  for (const social of [undefined, { handles: [{ platform: 'Script', url: 'javascript:alert(1)' }] }]) {
    const out = render({
      template,
      tokenValues,
      config: { ...CONFIG, event: { ...CONFIG.event, social } },
    });
    assert.equal(out.html, none.html);
    assert.equal(out.text, none.text);
  }
});

// --- loader caching ---------------------------------------------------------

test('loadTemplate reads once within the TTL and re-reads after', async () => {
  const db = makeFakeDb({ 'auth.otp': { subject: 'Custom {{event_name}} code' } });
  let clock = 1_000_000;
  const now = () => clock;

  const first = await loadTemplate({ db, id: 'auth.otp', now });
  assert.equal(first.template.id, 'auth.otp');
  assert.equal(first.override.subject, 'Custom {{event_name}} code');
  assert.equal(db.reads['auth.otp'], 1);

  clock += internals.CACHE_TTL_MS - 1;
  await loadTemplate({ db, id: 'auth.otp', now });
  assert.equal(db.reads['auth.otp'], 1);

  clock += 2;
  await loadTemplate({ db, id: 'auth.otp', now });
  assert.equal(db.reads['auth.otp'], 2);
});

test('loadTemplate with fresh reads past the cache and refills it', async () => {
  const db = makeFakeDb({ 'speaker.reminder': { subject: 'First {{event_name}}' } });
  const now = () => 5_000;
  await loadTemplate({ db, id: 'speaker.reminder', now });
  const fresh = await loadTemplate({ db, id: 'speaker.reminder', now, fresh: true });
  assert.equal(db.reads['speaker.reminder'], 2);
  assert.equal(fresh.override.subject, 'First {{event_name}}');
  await loadTemplate({ db, id: 'speaker.reminder', now });
  assert.equal(db.reads['speaker.reminder'], 2);
});

test('loadTemplate caches an absent override as null', async () => {
  const db = makeFakeDb({});
  const now = () => 5_000;
  const first = await loadTemplate({ db, id: 'account.welcome', now });
  assert.equal(first.override, null);
  await loadTemplate({ db, id: 'account.welcome', now });
  assert.equal(db.reads['account.welcome'], 1);
});

test('loadTemplate caches per id, not globally', async () => {
  const db = makeFakeDb({});
  const now = () => 5_000;
  await loadTemplate({ db, id: 'auth.otp', now });
  await loadTemplate({ db, id: 'account.welcome', now });
  assert.equal(db.reads['auth.otp'], 1);
  assert.equal(db.reads['account.welcome'], 1);
});

for (const [id, requiredToken, defaultSubject, storeRendered] of [
  ['speaker.invite', 'invite_url', 'You are invited to speak at Example Summit 2027', false],
  ['speaker.accepted', 'profile_wizard_url', 'You are confirmed for Example Summit 2027', true],
]) {
  test(`${id} uses current saved copy on the next render without waiting for the cache`, async () => {
    const db = makeFakeDb({});
    const now = () => 5_000;
    const tokenValues = {
      speaker_name: 'Sample speaker',
      [requiredToken]: 'https://example.test/next-step',
    };
    async function renderCurrent() {
      const loaded = await loadTemplate({ db, id, now });
      return render({ ...loaded, tokenValues, config: CONFIG });
    }

    assert.equal((await renderCurrent()).subject, defaultSubject);
    for (const wording of ['Saved', 'Updated']) {
      const override = {
        subject: `${wording} {{event_name}}`,
        html: `<p>${wording} {{speaker_name}}: {{${requiredToken}}}</p>`,
        text: `${wording} {{speaker_name}}: {{${requiredToken}}}`,
      };
      assert.equal(validateOverridePayload(id, override).ok, true);
      db.setDoc(id, override);
      const out = await renderCurrent();
      assert.equal(out.subject, `${wording} Example Summit 2027`);
      assert.equal(out.html, `<p>${wording} Sample speaker: https://example.test/next-step</p>`);
      assert.equal(out.text, `${wording} Sample speaker: https://example.test/next-step`);
      assert.equal(out.usedFallback, false);
      assert.equal(out.storeRendered, storeRendered);
    }

    db.setDoc(id, { subject: '{{unknown_token}}' });
    const invalid = await renderCurrent();
    assert.equal(invalid.usedFallback, true);
    assert.equal(invalid.subject, defaultSubject);

    db.setDoc(id, undefined);
    const reset = await renderCurrent();
    assert.equal(reset.subject, defaultSubject);
    assert.equal(reset.usedFallback, false);
  });
}

test('speaker.confirmation keeps its saved copy until the ordinary cache expires', async () => {
  const id = 'speaker.confirmation';
  const db = makeFakeDb({ [id]: { subject: 'Original confirmation' } });
  let clock = 5_000;
  const now = () => clock;
  assert.equal((await loadTemplate({ db, id, now })).override.subject, 'Original confirmation');

  db.setDoc(id, { subject: 'Updated confirmation' });
  clock += internals.CACHE_TTL_MS - 1;
  assert.equal((await loadTemplate({ db, id, now })).override.subject, 'Original confirmation');
  clock += 1;
  assert.equal((await loadTemplate({ db, id, now })).override.subject, 'Updated confirmation');
});

test('loadTemplate throws for an unknown id without touching the db', async () => {
  const db = makeFakeDb({});
  await assert.rejects(loadTemplate({ db, id: 'nope' }), /unknown template id/);
  assert.deepEqual(db.reads, {});
});

// --- validateOverridePayload -------------------------------------------------

test('accepts a valid partial override', () => {
  const res = validateOverridePayload('auth.otp', {
    subject: 'Code for {{event_name}}',
    text: 'Your code: {{code}} ({{expiry_minutes}} min). Help: {{support_email}}',
  });
  assert.deepEqual(res.errors, []);
  assert.equal(res.ok, true);
});

test('rejects protected keys by name and unknown keys', () => {
  const res = validateOverridePayload('auth.otp', {
    subject: 'ok {{code}}',
    tokens: ['code'],
    requiredTokens: [],
    storeRendered: true,
    banana: 'x',
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.includes('tokens may not be overridden'));
  assert.ok(res.errors.includes('requiredTokens may not be overridden'));
  assert.ok(res.errors.includes('storeRendered may not be overridden'));
  assert.ok(res.errors.includes('unknown key: banana'));
});

test('rejects non-string and empty values', () => {
  const res = validateOverridePayload('auth.otp', { subject: 42, html: '   ' });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('subject must be a non-empty string')));
  assert.ok(res.errors.some((e) => e.includes('html must be a non-empty string')));
});

test('rejects unknown tokens in the override body', () => {
  const res = validateOverridePayload('auth.otp', { subject: 'Hi {{surprise}}' });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('unknown token {{surprise}}')));
});

test('rejects an override that drops a required token', () => {
  const res = validateOverridePayload('auth.otp', { text: 'Sign in soon!' });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('missing required token {{code}}')));
});

test('rejects unknown template ids and non-object payloads', () => {
  assert.equal(validateOverridePayload('nope', {}).ok, false);
  assert.equal(validateOverridePayload('auth.otp', null).ok, false);
  assert.equal(validateOverridePayload('auth.otp', ['x']).ok, false);
});

test('a valid override merges over defaults through render', () => {
  const template = getDefaultTemplate('auth.otp');
  const override = { subject: 'Custom: {{code}}' };
  assert.equal(validateOverridePayload('auth.otp', override).ok, true);
  const out = render({ template, override, tokenValues: { code: '9', expiry_minutes: '5' }, config: CONFIG });
  assert.equal(out.subject, 'Custom: 9');
  assert.equal(out.usedFallback, false);
});

test('the welcome email has no schedule link in either language when the site has no schedule', () => {
  const config = {
    tierA: { publicUrl: 'https://club.example.org/' }, features: { schedule: false }, event: { name: 'Example Press Club', days: [] },
  };
  const template = getDefaultTemplate('account.welcome');
  const tokenValues = { first_name: 'Ada', profile_url: 'https://club.example.org/profile' };
  const mails = [render({ template, tokenValues, config }), renderAttendeeTemplate({ template, tokenValues, config, language: 'es' })];
  for (const mail of mails) {
    assert.ok(!/schedule|programa/i.test(`${mail.html}${mail.text}`), mail.text);
    assert.match(mail.html, /Example Press Club/);
  }
});

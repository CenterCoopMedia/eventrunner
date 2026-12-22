'use strict';

const { rgbToHex } = require('shared/theme');

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinearTime } = require('../../../scripts/lib/linear-time.cjs');

const { render, validateTemplateBody, buildGlobalTokens, internals } = require('./render.cjs');
const { getDefaultTemplate } = require('./templates.cjs');

const TEMPLATE = {
  id: 'test.sample',
  subject: '{{event_short_name}}: hello {{first_name}}',
  html: '<p>Hi {{first_name}}, code {{code}}.</p>{{postal_address_html}}',
  text: 'Hi {{first_name}}, code {{code}}.\n{{postal_address_html}}',
  tokens: ['event_short_name', 'first_name', 'code', 'postal_address_html'],
  requiredTokens: ['code'],
  storeRendered: true,
};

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
    days: [
      { id: 'day-1', date: '2027-05-13' },
      { id: 'day-2', date: '2027-05-14' },
    ],
    venue: { name: 'Hall', addressLine1: '1 Main St', city: 'Springfield', region: 'IL', postalCode: '11111', country: 'USA' },
    social: { handles: [{ platform: 'Mastodon', url: 'https://example.social/@ex' }] },
  },
  theme: { colors: { primary: '#336699', ink: '#111111' } }, // eslint-disable-line no-restricted-syntax
  tierA: { publicUrl: 'https://summit.example.org/' },
};

test('render substitutes globals and per-send tokens', () => {
  const out = render({ template: TEMPLATE, tokenValues: { first_name: 'Ada', code: '123456' }, config: CONFIG });
  assert.equal(out.subject, 'EX27: hello Ada');
  assert.ok(out.html.includes('code 123456'));
  assert.ok(out.text.includes('code 123456'));
  assert.equal(out.usedFallback, false);
});

test('plain tokens are HTML-escaped in html, raw in text', () => {
  const out = render({
    template: TEMPLATE,
    tokenValues: { first_name: '<b>Ada & Co</b>', code: '1' },
    config: CONFIG,
  });
  assert.ok(out.html.includes('&lt;b&gt;Ada &amp; Co&lt;/b&gt;'));
  assert.ok(out.text.includes('<b>Ada & Co</b>'));
});

test('_html tokens substitute raw into html, stripped into text', () => {
  const out = render({ template: TEMPLATE, tokenValues: { first_name: 'A', code: '1' }, config: CONFIG });
  assert.ok(out.html.includes('Example Org<br>1 Main St<br>Springfield'));
  assert.ok(out.text.includes('Example Org\n1 Main St\nSpringfield'));
});

test('an _html token decodes each entity once in the text body', () => {
  // The address an operator wrote shows the text "&lt;" literally. Decoding
  // "&amp;" first turned "&amp;lt;" into "<" in the text body.
  const config = {
    ...CONFIG,
    event: {
      ...CONFIG.event,
      legal: { ...CONFIG.event.legal, postalAddressHtml: 'R&amp;D &amp;lt;Lab&amp;gt;<br>&quot;Hall&quot; &#39;B&#39; &lt;2&gt;' },
    },
  };
  const out = render({ template: TEMPLATE, tokenValues: { first_name: 'A', code: '1' }, config });
  assert.ok(out.text.endsWith('R&D &lt;Lab&gt;\n"Hall" \'B\' <2>'), out.text);
});

test('an _html token leaves no tag in the text body, however it is nested', () => {
  const config = {
    ...CONFIG,
    event: {
      ...CONFIG.event,
      legal: { ...CONFIG.event.legal, postalAddressHtml: 'A<scr<script>ipt>x</script><<b>>B<>C<p' },
    },
  };
  const out = render({ template: TEMPLATE, tokenValues: { first_name: 'A', code: '1' }, config });
  const footer = out.text.slice(out.text.indexOf('code 1.') + 'code 1.'.length + 1);
  assert.equal(footer, 'Aipt>x>B<>C<p');
});

test('stripHtmlToText is linear on unclosed and nested brackets', async () => {
  // The earlier tag pattern took seconds on unclosed brackets at a quarter of
  // the larger size.
  for (const [unit, size] of [['<', 20000], ['<a', 10000], ['<>', 10000], ['&amp;', 4000]]) {
    await assertLinearTime(unit, (n) => unit.repeat(n), internals.stripHtmlToText, size);
  }
});

test('per-send values can never populate an _html token', () => {
  const out = render({
    template: TEMPLATE,
    tokenValues: { first_name: 'A', code: '1', postal_address_html: '<script>evil()</script>' },
    config: CONFIG,
  });
  assert.ok(!out.html.includes('evil()'));
  assert.ok(out.warnings.some((w) => w.includes('postal_address_html')));
});

test('every _html token in shipped templates resolves through the resolver map', () => {
  // The §6.1 invariant test: templates may only reference _html tokens the
  // fixed resolver map knows about.
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(__dirname, 'templates');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.cjs') && !f.endsWith('.test.cjs') && f !== 'layout.cjs') : [];
  for (const file of files) {
    const tpl = require(path.join(dir, file));
    for (const body of [tpl.subject, tpl.html, tpl.text]) {
      for (const name of internals.referencedTokens(body || '')) {
        if (name.endsWith('_html')) {
          assert.ok(
            name in internals.HTML_TOKEN_RESOLVERS,
            `${file}: {{${name}}} has no resolver`,
          );
        }
      }
    }
  }
});

test('missing plain value renders empty and warns, never throws', () => {
  const out = render({ template: TEMPLATE, tokenValues: { code: '1' }, config: CONFIG });
  assert.ok(out.subject.endsWith('hello '));
  assert.ok(out.warnings.some((w) => w.includes('first_name')));
});

test('override with unknown token falls back to the code default', () => {
  const override = { html: '<p>{{code}} {{code}} {{not_declared}}</p>', text: '{{code}}' };
  const out = render({ template: TEMPLATE, override, tokenValues: { first_name: 'A', code: '9' }, config: CONFIG });
  assert.equal(out.usedFallback, true);
  assert.ok(out.overrideErrors.some((e) => e.includes('not_declared')));
  assert.ok(out.html.includes('Hi A, code 9.'));
});

test('override omitting a required token falls back (the auth.otp lockout case)', () => {
  const override = { html: '<p>Welcome!</p>', text: 'Welcome!' };
  const out = render({ template: TEMPLATE, override, tokenValues: { first_name: 'A', code: '7' }, config: CONFIG });
  assert.equal(out.usedFallback, true);
  assert.ok(out.html.includes('code 7'));
});

test('valid override is used', () => {
  const override = { subject: 'Yo {{first_name}}', html: '<p>c={{code}}</p>', text: 'c={{code}}' };
  const out = render({ template: TEMPLATE, override, tokenValues: { first_name: 'A', code: '5' }, config: CONFIG });
  assert.equal(out.usedFallback, false);
  assert.equal(out.subject, 'Yo A');
  assert.equal(out.text, 'c=5');
});

test('footer flags derive from the effective bodies, not the shipped default', () => {
  // The shipped fixture references postal_address_html in both bodies.
  const base = render({ template: TEMPLATE, tokenValues: { first_name: 'A', code: '1' }, config: CONFIG });
  assert.equal(base.hasLegalFooterHtml, true);
  assert.equal(base.hasLegalFooterText, true);
  // A VALID override that drops the token must report the footer missing
  // so the send core appends it (issue #44).
  const override = { html: '<p>c={{code}}</p>', text: 'c={{code}}' };
  const out = render({ template: TEMPLATE, override, tokenValues: { first_name: 'A', code: '1' }, config: CONFIG });
  assert.equal(out.usedFallback, false);
  assert.equal(out.hasLegalFooterHtml, false);
  assert.equal(out.hasLegalFooterText, false);
});

test('render carries the template storage policy for send() composition', () => {
  const out = render({ template: TEMPLATE, tokenValues: { first_name: 'A', code: '1' }, config: CONFIG });
  assert.equal(out.storeRendered, true);
  const suppressed = render({
    template: { ...TEMPLATE, storeRendered: false },
    tokenValues: { first_name: 'A', code: '1' },
    config: CONFIG,
  });
  assert.equal(suppressed.storeRendered, false);
});

test('validateTemplateBody reports both check types at save time', () => {
  const bad = validateTemplateBody(TEMPLATE, { subject: '{{nope}}', html: 'x', text: 'y' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('unknown token')));
  assert.ok(bad.errors.some((e) => e.includes('missing required token')));
});

test('validateTemplateBody rejects malformed placeholders the token grammar skips', () => {
  const bad = validateTemplateBody(TEMPLATE, {
    subject: 'ok',
    html: '{{code}} {{support-email}}',
    text: '{{code}} {{profile.url}}',
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('malformed placeholder {{support-email}}')));
  assert.ok(bad.errors.some((e) => e.includes('malformed placeholder {{profile.url}}')));
});

// --- {{#if token}}...{{/if}} conditionals (the ticket.* CTA
// button block must be omitted entirely, not rendered with an empty href) --

const CONDITIONAL_TEMPLATE = {
  id: 'test.conditional',
  subject: 'Hello {{first_name}}',
  html: '<p>Hi {{first_name}}.</p>{{#if cta_url}}<a href="{{cta_url}}">{{cta_label}}</a>{{/if}}',
  text: 'Hi {{first_name}}.{{#if cta_url}} {{cta_label}}: {{cta_url}}{{/if}}',
  tokens: ['first_name', 'cta_label', 'cta_url'],
  requiredTokens: [],
  storeRendered: true,
};

test('a conditional block renders when its token is truthy', () => {
  const out = render({
    template: CONDITIONAL_TEMPLATE,
    tokenValues: { first_name: 'Ada', cta_label: 'Go', cta_url: 'https://example.org' },
    config: CONFIG,
  });
  assert.ok(out.html.includes('<a href="https://example.org">Go</a>'));
  assert.ok(out.text.includes('Go: https://example.org'));
});

test('a conditional block is omitted entirely when its token is empty, with no warnings', () => {
  const out = render({
    template: CONDITIONAL_TEMPLATE,
    tokenValues: { first_name: 'Ada', cta_label: '', cta_url: '' },
    config: CONFIG,
  });
  assert.ok(!out.html.includes('<a href'));
  assert.ok(!out.text.includes('Go'));
  // The dropped block's own tokens (cta_label) are never evaluated, so
  // there is no "missing value" warning for them.
  assert.deepEqual(out.warnings, []);
});

test('a conditional block is omitted when its token is simply absent from tokenValues', () => {
  const out = render({
    template: CONDITIONAL_TEMPLATE,
    tokenValues: { first_name: 'Ada' },
    config: CONFIG,
  });
  assert.ok(!out.html.includes('<a href'));
  assert.deepEqual(out.warnings, []);
});

test('validateTemplateBody accepts a well-formed {{#if}}/{{/if}} pair and treats the guard as referenced', () => {
  const check = validateTemplateBody(CONDITIONAL_TEMPLATE, {
    subject: CONDITIONAL_TEMPLATE.subject,
    html: CONDITIONAL_TEMPLATE.html,
    text: CONDITIONAL_TEMPLATE.text,
  });
  assert.deepEqual(check.errors, []);
  assert.equal(check.ok, true);
});

test('validateTemplateBody does not accept an empty conditional as a required token', () => {
  const check = validateTemplateBody(TEMPLATE, {
    subject: 'Your code',
    html: '{{#if code}}{{/if}}',
    text: '{{#if code}}{{/if}}',
  });
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((e) => e === 'html: missing required token {{code}}'));
  assert.ok(check.errors.some((e) => e === 'text: missing required token {{code}}'));
});

test('validateTemplateBody accepts a required token substituted inside a conditional', () => {
  const check = validateTemplateBody(TEMPLATE, {
    subject: 'Your code',
    html: '{{#if code}}{{code}}{{/if}}',
    text: '{{#if code}}{{code}}{{/if}}',
  });
  assert.deepEqual(check.errors, []);
});

test('validateTemplateBody rejects a required token that only sits inside an unrelated conditional', () => {
  const check = validateTemplateBody(TEMPLATE, {
    subject: 'Your code',
    html: '{{#if first_name}}{{code}}{{/if}}',
    text: '{{#if first_name}}{{code}}{{/if}}',
  });
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((e) => e === 'html: missing required token {{code}}'));
  assert.ok(check.errors.some((e) => e === 'text: missing required token {{code}}'));
});

test('validateTemplateBody accepts a required token that also appears outside an unrelated conditional', () => {
  const check = validateTemplateBody(TEMPLATE, {
    subject: 'Your code',
    html: '{{code}}{{#if first_name}}{{code}}{{/if}}',
    text: '{{#if first_name}}{{code}}{{/if}} {{code}}',
  });
  assert.deepEqual(check.errors, []);
});

test('validateTemplateBody rejects an unbalanced {{#if}}/{{/if}}', () => {
  const check = validateTemplateBody(CONDITIONAL_TEMPLATE, {
    subject: 'ok',
    html: '{{#if cta_url}}<a href="{{cta_url}}">go</a>',
    text: 'fine',
  });
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((e) => e.includes('unbalanced {{#if}}/{{/if}}')));
});

test('validateTemplateBody rejects an {{#if}} guarding an undeclared token', () => {
  const check = validateTemplateBody(CONDITIONAL_TEMPLATE, {
    subject: 'ok',
    html: '{{#if surprise}}x{{/if}}',
    text: 'fine',
  });
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((e) => e.includes('unknown token {{surprise}}')));
});

test('buildGlobalTokens derives urls, dates, and year', () => {
  const tokens = buildGlobalTokens(CONFIG, { now: () => new Date('2027-01-01T00:00:00Z') });
  assert.equal(tokens.site_url, 'https://summit.example.org');
  assert.equal(tokens.login_url, 'https://summit.example.org/signin');
  assert.equal(tokens.event_dates, 'May 13, 2027 to May 14, 2027');
  assert.equal(tokens.event_details, 'May 13, 2027 to May 14, 2027 · Hall');
  assert.equal(tokens.current_year, '2027');
  assert.equal(tokens.venue_address, '1 Main St, Springfield, IL, 11111, USA');
});

test('event details omit the separator when dates or venue are absent', () => {
  for (const [days, venue, expected] of [
    [[], undefined, ''],
    [[], { name: 'Online' }, 'Online'],
    [[{ date: '2027-03-12' }], undefined, 'March 12, 2027'],
  ]) {
    assert.equal(buildGlobalTokens({ event: { days, venue } }).event_details, expected);
  }
});

test('event dates keep their calendar day and render readable single days and ranges', (t) => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'Pacific/Honolulu';
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  for (const [days, expected] of [
    [[{ date: '2027-03-12' }], 'March 12, 2027'],
    [[{ date: '2027-05-13' }, { date: '2027-05-14' }], 'May 13, 2027 to May 14, 2027'],
    [[{ date: '2027-12-31' }, { date: '2028-01-01' }], 'December 31, 2027 to January 1, 2028'],
    [[{ date: '2028-02-29' }], 'February 29, 2028'],
    [[{ date: '2027-03-12' }, {}], 'March 12, 2027'],
    [[{ date: '2027-02-30' }], ''],
    [[], ''],
  ]) {
    assert.equal(internals.formatEventDates({ days }), expected);
  }
  assert.equal(internals.formatEventDates({}), '');
});

test('the event_dates token is readable in the email subject and both bodies', () => {
  const template = { ...TEMPLATE, subject: '{{event_dates}}', html: '<p>{{event_dates}}</p>',
    text: '{{event_dates}}', tokens: ['event_dates'], requiredTokens: [] };
  const out = render({ template, config: CONFIG });
  assert.equal(out.subject, 'May 13, 2027 to May 14, 2027');
  assert.equal(out.html, '<p>May 13, 2027 to May 14, 2027</p>');
  assert.equal(out.text, 'May 13, 2027 to May 14, 2027');
});

test('buildGlobalTokens reads the palette and heading face the site resolves', () => {
  // A preset document: the preset palette and tokens.light, never the stored
  // colors map, which keeps whatever the last save wrote.
  const lnd = buildGlobalTokens({
    ...CONFIG,
    theme: {
      preset: 'sketchbook',
      fonts: { heading: 'young-serif' },
      colors: { primary: rgbToHex([208, 28, 31]) },
      tokens: { light: { primary: rgbToHex([47, 90, 67]), ink: rgbToHex([20, 39, 28]), surface: rgbToHex([244, 228, 201]) } },
    },
  });
  assert.equal(lnd.brand_primary, rgbToHex([47, 90, 67]));
  assert.equal(lnd.brand_ink, rgbToHex([20, 39, 28]));
  assert.equal(lnd.brand_canvas, rgbToHex([244, 228, 201]));
  assert.equal(lnd.brand_heading_font, "'Young Serif', Georgia, serif");

  // A dark-only site: its light palette's brand becomes the accent, its dark
  // ground the body ink, and its light ink the canvas around the white card.
  const dark = buildGlobalTokens({
    ...CONFIG,
    theme: {
      preset: 'sketchbook',
      mode: 'dark',
      tokens: {
        light: { primary: rgbToHex([47, 90, 67]) },
        dark: { primary: rgbToHex([156, 196, 173]), ink: rgbToHex([239, 232, 218]), surface: rgbToHex([16, 32, 26]) },
      },
    },
  });
  assert.equal(dark.brand_primary, rgbToHex([47, 90, 67]));
  assert.equal(dark.brand_ink, rgbToHex([16, 32, 26]));
  assert.equal(dark.brand_canvas, rgbToHex([239, 232, 218]));

  // A pre-preset document in the seed spelling: the canonical key wins, a
  // primary too light for white text falls back to ink, and a mid-grey surface
  // leaves the neutral canvas.
  const legacy = buildGlobalTokens({
    ...CONFIG,
    theme: { colors: { primary: rgbToHex([171, 205, 239]), brandPrimary: rgbToHex([18, 52, 86]), brandInk: rgbToHex([52, 86, 120]), surface: rgbToHex([153, 153, 153]) } },
  });
  assert.equal(legacy.brand_primary, rgbToHex([52, 86, 120]));
  assert.equal(legacy.brand_ink, rgbToHex([52, 86, 120]));
  assert.equal(legacy.brand_canvas, rgbToHex([244, 244, 244]));
  assert.match(legacy.brand_heading_font, /^'Merriweather'/);
});

// current_year must come from UTC, not the machine's local clock (issue
// #102): otherwise the same email renders a different year depending on
// where it is sent from. Pick a `now` where the local date and the UTC
// date fall on opposite sides of a year boundary, so a `getFullYear()`
// bug and a `getUTCFullYear()` fix disagree.
test('buildGlobalTokens computes current_year from UTC, not the local timezone', () => {
  const originalTZ = process.env.TZ;
  try {
    // UTC+14: this local clock is already Jan 1 of the next year while
    // UTC is still Dec 31 of the prior one.
    process.env.TZ = 'Pacific/Kiritimati';
    const now = () => new Date('2026-12-31T20:00:00Z');
    assert.equal(now().getFullYear(), 2027, 'test setup: local time must land in the next year');
    const tokens = buildGlobalTokens(CONFIG, { now });
    assert.equal(tokens.current_year, '2026');
  } finally {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  }
});

test('stripHtmlToText converts breaks and strips tags', () => {
  assert.equal(
    internals.stripHtmlToText('<p>a<br>b</p><ul><li>c</li></ul>'),
    'a\nb\nc',
  );
});

// The mail footer lists the same accounts the site footer does (#231): the
// shared schema refuses a malformed one at save, and a document written
// before that rule is filtered here with the same shared URL check.
test('the social links footer lists safe accounts and drops the rest', () => {
  const html = internals.buildSocialLinksHtml({
    handles: [
      { platform: 'Mastodon', handle: '@ex', url: 'https://EXAMPLE.org/@ex' },
      { platform: 'Script', url: 'javascript:alert(1)' },
      { platform: 'Relative', url: 'https:example.org/@ex' },
      { platform: '  ', url: 'https://example.org/blank' },
      { platform: 'Video <live>', url: 'http://example.org/channel' },
      null,
    ],
  });
  assert.equal(
    html,
    '<a href="https://example.org/@ex">Mastodon</a> &middot; '
      + '<a href="http://example.org/channel">Video &lt;live&gt;</a>',
  );
  assert.equal(internals.buildSocialLinksHtml(undefined), '');
  assert.equal(internals.buildSocialLinksHtml({ handles: 'nope' }), '');
});

test('the email header uses the email copy that config load found, and nothing else', () => {
  const url = (config) => buildGlobalTokens(config).logo_url;
  const emailLogo = { path: 'branding/abc123/_sizes/7/email.png', width: 112, height: 112 };
  assert.equal(url({ emailLogo, tierA: { storageBucket: 'er-x.appspot.com' } }),
    'https://firebasestorage.googleapis.com/v0/b/er-x.appspot.com/o/branding%2Fabc123%2F_sizes%2F7%2Femail.png?alt=media');
  // No copy, even with an uploaded original, means no logo.
  assert.equal(url({ theme: { logos: { primary: 'branding/abc123/logo.png' } }, tierA: { storageBucket: 'er-x.appspot.com' } }), '');
  assert.equal(url({ emailLogo, tierA: {} }), '');
});

test('the logo box keeps the copy proportions inside 56px high and 240px wide', () => {
  const size = (width, height) => {
    const tokens = buildGlobalTokens({ emailLogo: { path: 'branding/a1/_sizes/1/email.png', width, height } });
    return [tokens.logo_width, tokens.logo_height];
  };
  assert.deepEqual(size(112, 112), ['56', '56']);
  assert.deepEqual(size(280, 112), ['140', '56']);
  // A wide wordmark meets the width cap and shrinks in height with it.
  assert.deepEqual(size(896, 112), ['240', '30']);
  assert.deepEqual(buildGlobalTokens({}).logo_width, '');
});

test('the layout shows the logo above the event name only when there is one', () => {
  const template = getDefaultTemplate('account.welcome');
  const withLogo = render({ template, tokenValues: { first_name: 'Ada' },
    config: { ...CONFIG, emailLogo: { path: 'branding/abc123/_sizes/7/email.png', width: 112, height: 112 }, tierA: { ...CONFIG.tierA, storageBucket: 'er-x.appspot.com' } } });
  assert.match(withLogo.html, /<img src="https:\/\/firebasestorage[^"]+" alt="Example Summit 2027" width="56" height="56"/);
  assert.ok(withLogo.html.indexOf('<img') < withLogo.html.indexOf('font-size:22px'));
  // The footer names the host in words; the logo is the event's, not the host's.
  assert.ok(withLogo.html.includes(`Hosted by ${CONFIG.event.legal.operatorName}</p>`));
  const without = render({ template, tokenValues: { first_name: 'Ada' }, config: CONFIG });
  assert.ok(!without.html.includes('<img'));
});

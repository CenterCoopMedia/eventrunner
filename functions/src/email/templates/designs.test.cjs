'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { THEME_FONT_STACKS, contrastRatio, hexToRgb } = require('shared/theme');
const { emailLook, logoStandsOut } = require('../look.cjs');
const { render } = require('../render.cjs');
const { renderAttendeeTemplate, spanishTemplateVariant } = require('../attendeeTemplates.cjs');
const { getDefaultTemplate, listTemplateIds } = require('../templates.cjs');
const { EMAIL_DESIGNS } = require('shared/emailDesign');
const { buildSpeakerWording, defaultSpeakerWordingFields } = require('./speakerWordingFields.cjs');
const { eventTokens } = require('../../events/eventEmail.cjs');

const config = (design, theme = {}) => ({
  ...(design ? { email: { design } } : {}),
  theme,
  tierA: { publicUrl: 'https://events.example.org' },
  event: {
    name: 'Example Press Club', days: [{ date: '2027-03-04' }], venue: { name: 'Main Hall' },
    legal: { postalAddressHtml: '1 Normal Avenue', supportEmail: 'help@example.org' },
  },
});
const PICTURE = { header_image_url: 'https://img.example.org/a.jpg', header_image_alt: 'A full room' };

test('a site with no stored design, or an unknown one, sends the present email', () => {
  for (const id of listTemplateIds()) {
    const template = getDefaultTemplate(id);
    const present = render({ template, config: config(null) });
    assert.equal(render({ template, config: config('poster') }).html, present.html, id);
    assert.match(present.html, /border-top:18px solid/, id);
    assert.match(present.html, /<body style="word-break:break-word/, id);
  }
});

test('every template takes every design in both languages, with its footer and its own words', () => {
  for (const id of listTemplateIds()) {
    const template = getDefaultTemplate(id);
    for (const language of spanishTemplateVariant(id) ? ['en', 'es'] : ['en']) {
      for (const design of EMAIL_DESIGNS) {
        const mail = renderAttendeeTemplate({
          template, language, config: config(design),
          tokenValues: { ...PICTURE, ...Object.fromEntries(template.requiredTokens.map((name) => [name, `value-${name}`])) },
        });
        const at = `${id} ${language} ${design}`;
        assert.match(mail.html, /class="side foot"/, at);
        assert.match(mail.html, /<body style="word-break:break-word/, at);
        assert.match(mail.html, new RegExp(`<html lang="${language}">`), at);
        assert.ok(mail.hasLegalFooterHtml && mail.html.includes('1 Normal Avenue'), at);
        assert.doesNotMatch(mail.html, /\{\{|undefined|\[object/, at);
        assert.ok(Buffer.byteLength(mail.html) < 102 * 1024, at);
        for (const name of template.requiredTokens) {
          // A small event email shows the time in parts.
          if (name !== 'event_when' || !template.notice) assert.ok(mail.html.includes(`value-${name}`), `${at} ${name}`);
        }
      }
    }
  }
});

test('the picture design without a picture is the color design', () => {
  const template = getDefaultTemplate('ticket.order_confirmation');
  const html = (design, tokenValues) => render({ template, config: config(design), tokenValues }).html;
  assert.equal(html('picture', {}), html('color', {}));
  assert.match(html('picture', PICTURE), /<img src="https:\/\/img\.example\.org\/a\.jpg" alt="A full room"/);
});

test('a sign-in code email keeps its structure: no title, no picture, no date', () => {
  for (const design of EMAIL_DESIGNS) {
    const { html } = render({ template: getDefaultTemplate('auth.otp'), config: config(design), tokenValues: { ...PICTURE, code: '482913', expiry_minutes: '10' } });
    assert.match(html, />482913</);
    assert.doesNotMatch(html, /<h1|img\.example\.org|Main Hall/);
  }
});

test('saved words keep working in a design: plain fields, a saved html body, and html of another shape', () => {
  const template = getDefaultTemplate('speaker.invite');
  const tokenValues = { invite_url: 'https://events.example.org/i/1' };
  const fields = { ...defaultSpeakerWordingFields('speaker.invite'), subject: 'Come & speak' };
  const saved = render({ template, override: { fields }, config: config('ticket'), tokenValues });
  assert.equal(saved.usedFallback, false);
  assert.match(saved.html, /<h1[^>]*>Come &amp; speak<\/h1>/);
  assert.match(saved.html, /<a href="https:\/\/events\.example\.org\/i\/1" style="display:block/);

  // The frame of September 2026.
  const { html: now } = buildSpeakerWording('speaker.invite', fields);
  const old = now.replace(/<tr><td style="padding:28px 32px 32px 32px;[^"]*">/, '<tr><td style="padding:32px;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#333333;">');
  assert.notEqual(old, now);
  assert.match(render({ template, override: { html: old }, config: config('ticket'), tokenValues }).html, /class="side foot"/);

  const own = '<html><body><p>Hello <a href="{{invite_url}}">here</a></p></body></html>';
  assert.equal(render({ template, override: { html: own }, config: config('ticket'), tokenValues }).html, own.replace('{{invite_url}}', tokenValues.invite_url));
});

test('an event email shows its time as a date block and its link as a button', () => {
  const event = { title: 'Budgets & you', startsAt: '2027-01-07T19:45:00.000Z', endsAt: '2027-01-07T20:45:00.000Z', timezone: 'America/New_York', format: 'online' };
  const mail = (language, design, patch = {}, meeting = { joinUrl: 'https://meet.example.org/1', joinNotes: 'Passcode 1234' }) => renderAttendeeTemplate({
    template: getDefaultTemplate('event.signup_confirmation'), language, config: config(design),
    tokenValues: { event_details: '', ...eventTokens({ config: config(design), eventId: 'b', event: { ...event, ...patch }, meeting, language, nowMs: 0 }), cancel_url: 'https://events.example.org/c' },
  }).html;
  const english = mail('en', 'color');
  assert.match(english, />Jan\.<\/p><p[^>]*>7<\/p>/);
  assert.match(english, /<strong>Thursday, 2:45 to 3:45 PM EST<\/strong><br>Online<br><span[^>]*>Passcode 1234/);
  assert.match(english, /<h1[^>]*>Budgets &amp; you<\/h1>/);
  assert.match(english, /<a href="https:\/\/meet\.example\.org\/1" style="display:block[^>]*>Join online</);
  assert.match(mail('es', 'ticket'), /Tienes tu lugar en<[\s\S]*Jueves, 7 de enero<[\s\S]*Participar en línea<[\s\S]*Cancelar mi inscripción</);
  // Morning to afternoon names both halves; two days keep the whole time.
  assert.match(mail('en', 'color', { startsAt: '2027-01-07T16:00:00.000Z' }), /Thursday, 11:00 AM to 3:45 PM EST/);
  assert.match(mail('en', 'ticket', { endsAt: '2027-01-08T20:45:00.000Z' }), /Thursday, January 7, 2027, 2:45 PM to Friday, January 8, 2027, 3:45 PM EST/);
  assert.match(mail('en', 'color', {}, null), /style="display:block[^>]*>Event page</);
});

test('every email about an event names its co-organizers once, and none leaves the email as it was', () => {
  const event = { title: 'Budgets', startsAt: '2027-01-07T19:45:00.000Z', endsAt: '2027-01-07T20:45:00.000Z', timezone: 'America/New_York', format: 'online' };
  const others = [{ name: 'Example Library' }, { name: 'Books & <Co>' }];
  for (const id of ['event.signup_confirmation', 'event.reminder', 'event.changed', 'event.cancelled']) {
    for (const language of ['en', 'es']) {
      for (const design of [null, ...EMAIL_DESIGNS]) {
        const at = `${id} ${language} ${design}`;
        const mail = (patch, tokens = {}) => renderAttendeeTemplate({
          template: getDefaultTemplate(id), language, config: config(design),
          tokenValues: { ...PICTURE, ...eventTokens({ config: config(design), eventId: 'b', event: { ...event, ...patch }, meeting: null, language, nowMs: 0 }), cancel_url: 'https://events.example.org/c', ...tokens },
        });
        const [one, three] = [others.slice(0, 1), others].map((coOrganizers) => mail({ coOrganizers }));
        const by = language === 'es' ? ['Organizado por', 'y'] : ['Organized by', 'and'];
        const line = `${by[0]} Example Press Club, Example Library ${by[1]} Books `;
        assert.ok(one.text.includes(`${by[0]} Example Press Club ${by[1]} Example Library\n`), at);
        assert.ok(three.text.includes(`${line}& <Co>\n`), at);
        assert.equal(three.html.split(`${line}&amp; &lt;Co&gt;`).length, 2, at);
        const { html, text } = mail({}, { event_organizers: undefined });
        assert.ok(!text.includes(by[0]) && !html.includes(by[0]), at);
        for (const coOrganizers of [undefined, null, []]) assert.deepEqual([mail({ coOrganizers }).html, mail({ coOrganizers }).text], [html, text], at);
      }
    }
  }
});

test('text holds 4.5:1 on its ground for any brand color, light or dark site', () => {
  const colors = ['#ffffff', '#fffde0', '#ffe98a', '#777777', '#767676', '#00ff00', '#ff0000', '#0000ff', '#808000', '#111111', '#000000'];
  const themes = [{}, { preset: 'atlas', mode: 'dark' }, { preset: 'civic', brandColor: '#ffe98a' }];
  for (const primary of colors) {
    for (const accent of colors) {
      for (const [ink, surface] of [['#111111', '#ffffff'], ['#f5f5f5', '#101418'], ['#888888', '#999999']]) themes.push({ colors: { primary, accent, ink, surface } });
    }
  }
  const check = (part, theme) => {
    if (part?.ground) {
      for (const role of ['text', 'link', 'muted', 'lead']) {
        // Dark text sits only on a ground light enough that a forced dark mode darkens it too.
        if (part[role] && contrastRatio(hexToRgb(part.ground), [255, 255, 255]) < 4.5) {
          const [r, g, b] = hexToRgb(part.ground);
          assert.ok((r * 299 + g * 587 + b * 114) / 1000 >= 205, `ground ${JSON.stringify([part, theme])}`);
        }
        if (part[role]) assert.ok(contrastRatio(hexToRgb(part[role]), hexToRgb(part.ground)) >= 4.5, `${role} ${JSON.stringify([part, theme])}`);
      }
    } else if (part && typeof part === 'object') Object.values(part).forEach((next) => check(next, theme));
  };
  for (const theme of themes) check(emailLook(theme), theme);
  // Also with a brand color or a button color that an organizer chose for email only.
  for (const own of colors) {
    for (const theme of themes.slice(0, 40)) {
      check(emailLook(theme, { design: 'color', brandColor: own }), [theme, own]);
      check(emailLook(theme, { design: 'color', buttonColor: own }), [theme, own]);
    }
  }
});

test('a near-black button has an edge that shows on the page of a forced dark mode', () => {
  const page = hexToRgb('#121212');
  for (const primary of ['#0f5c4a', '#101010', '#7a1f1f', '#1b2a6b', '#f2c230']) {
    const look = emailLook({ colors: { primary } });
    for (const design of EMAIL_DESIGNS) {
      const { ground, edge } = look[design].button;
      if (contrastRatio(hexToRgb(ground), page) >= 2) assert.equal(edge, undefined, `${primary} ${design}`);
      else assert.ok(contrastRatio(hexToRgb(edge), page) >= 3, `${primary} ${design} ${edge}`);
      const { html } = render({ template: getDefaultTemplate('ticket.order_confirmation'), config: config(design, { colors: { primary } }), tokenValues: PICTURE });
      assert.equal(html.includes(`background-color:${edge};border-radius:4px;padding:1px;`), Boolean(edge), `${primary} ${design}`);
    }
  }
  assert.equal(emailLook({}, { buttonColor: '#0a0a0a' }).picture.button.edge !== undefined, true);
});

test('the colors and fonts chosen for email replace the ones of the site', () => {
  const theme = { colors: { primary: '#1a4f8b', accent: '#8b1a4f', ink: '#111111', surface: '#ffffff' } };
  const look = emailLook(theme, { design: 'color', brandColor: '#1b5e20', buttonColor: '#4a148c', headingFont: 'cabin', bodyFont: 'merriweather' });
  assert.equal(look.color.head.ground, '#1b5e20');
  assert.deepEqual([look.color, look.picture, look.ticket].map((design) => design.button.ground), Array(3).fill('#4a148c'));
  assert.match(look.heading, /Cabin/);
  assert.match(look.text, /Merriweather/);
  // The rest still follows the site.
  assert.equal(emailLook(theme, { design: 'color', buttonColor: '#4a148c' }).brand, '#1a4f8b');
});

test('the site date goes above the first button, outside a conditional that can drop it', () => {
  const html = (id, tokenValues) => render({ template: getDefaultTemplate(id), config: config('color'), tokenValues }).html;
  const order = html('ticket.order_confirmation', { order_reference: 'A7K2M9', ticket_count: '1', total_amount: '$5.00', cta_url: 'https://events.example.org/o' });
  assert.match(order, /<h1[^>]*>Thank you for your order<\/h1>[\s\S]*A7K2M9[\s\S]*Main Hall[\s\S]*style="display:block;padding[\s\S]*Each attendee/);
  for (const id of ['ticket.get_ticket', 'feedback.confirmation']) assert.match(html(id, { first_name: 'Ada', cta_url: '' }), /Main Hall/, id);
});

test('a logo gets a frame on the band only when it would not stand out there', () => {
  const framed = (tones) => render({
    template: getDefaultTemplate('ticket.order_confirmation'),
    config: { ...config('color', { colors: { primary: '#0f5c4a' } }), emailLogo: { path: 'branding/a/_sizes/1/email.png', width: 112, height: 112, ...(tones ? { tones } : {}) }, tierA: { storageBucket: 'b' } },
  }).html.includes('padding:3px;');
  assert.equal(framed([]), false);
  assert.equal(framed([0.8, 1]), false);
  assert.equal(framed([0.01, 0.05]), true);
  assert.equal(framed([0.01, 1]), true);
  assert.equal(framed(null), true);
  assert.equal(logoStandsOut('#ffffff', [0, 0.2]), true);
});

test('with pictures blocked the name in place of the logo reads on the ground it sits on', () => {
  for (const design of EMAIL_DESIGNS) {
    // The first logo stands out on the band, the second gets a white frame there.
    for (const tones of [[], [0.01, 0.05]]) {
      const { html } = render({
        template: getDefaultTemplate('ticket.order_confirmation'),
        config: { ...config(design, { colors: { primary: '#0f5c4a' } }), emailLogo: { path: 'branding/a/_sizes/1/email.png', width: 200, height: 40, tones }, tierA: { storageBucket: 'b' } },
      });
      const [, ground, color] = html.match(/.*background-color:(#[0-9a-f]{6}).*?<img src="[^"]*email\.png[^>]*;color:(#[0-9a-f]{6})/);
      assert.ok(contrastRatio(hexToRgb(color), hexToRgb(ground)) >= 4.5, `${design} ${color} on ${ground}`);
    }
  }
});

test('Outlook for Windows gets a font that Windows has, for every font of a site', () => {
  for (const font of Object.keys(THEME_FONT_STACKS)) {
    const { html } = render({ template: getDefaultTemplate('ticket.order_confirmation'), config: { ...config('color'), email: { design: 'color', headingFont: font, bodyFont: font } } });
    const [outlook] = html.match(/<!--\[if mso\]><style>[\s\S]*?<\/style><!\[endif\]-->/);
    assert.equal(outlook.match(/font-family:(?:Arial|Georgia|Consolas|'Segoe Script')!important/g)?.length, 2, font);
  }
});

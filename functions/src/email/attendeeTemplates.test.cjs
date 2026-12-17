'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getDefaultTemplate } = require('./templates.cjs');
const { validateTemplateBody } = require('./render.cjs');
const { attendeeLanguage, registrationLanguage } = require('./attendeeLanguage.cjs');
const { renderAttendeeTemplate, spanishTemplateVariant } = require('./attendeeTemplates.cjs');
const announcement = require('./templates/announcement.email.cjs');

test('attendee mail uses saved registration language then the configured event default', () => {
  const event = { contentLanguages: { default: 'es', available: ['en', 'es'] } };
  assert.equal(attendeeLanguage({ registrationLanguage: 'en' }, event), 'en');
  assert.equal(attendeeLanguage(null, event), 'es');
  assert.equal(attendeeLanguage({ registrationLanguage: 'es' }, {}), 'es');
  assert.equal(registrationLanguage(event, 'es'), 'es');
  assert.equal(registrationLanguage({}, 'es'), null);
  assert.equal(registrationLanguage(event, ['es']), null);
});

test('Spanish attendee variants preserve required tokens in each body and English overrides fall back by unit', () => {
  for (const template of [announcement, ...[
    'attendee.approved', 'ticket.order_confirmation', 'ticket.attendee_confirmation',
    'ticket.payment_processing', 'ticket.payment_failed',
    'changeRequest.received', 'changeRequest.done', 'changeRequest.declined',
  ].map(getDefaultTemplate)]) {
    const variant = spanishTemplateVariant(template.id);
    assert.deepEqual(validateTemplateBody(template, variant).errors, [], template.id);
    assert.match(variant.html, /<html lang="es">/);
  }
  const template = getDefaultTemplate('attendee.approved');
  const config = { event: { name: 'Fixture Event' } };
  const tokenValues = { attendee_name: 'Ada', dashboard_url: 'https://example.test/dashboard', registration_url: '' };
  const rendered = renderAttendeeTemplate({ template, override: { subject: 'Registration accepted' }, config, tokenValues, language: 'es' });
  assert.equal(rendered.subject, 'Registration accepted');
  assert.match(rendered.text, /Abre tu panel: https:\/\/example.test\/dashboard/);
  const fallback = renderAttendeeTemplate({ template, override: { html: template.html }, config, tokenValues, language: 'es' });
  assert.match(fallback.html, /<html lang="en">/);
  assert.match(fallback.text, /Open your dashboard/);
  const unnamed = { ...tokenValues, attendee_name: '' };
  const spanish = renderAttendeeTemplate({ template, config, tokenValues: unnamed, language: 'es' });
  assert.match(spanish.text, /^Hola:/);
  assert.match(spanish.html, /<p>Hola:<\/p>/);
  const english = renderAttendeeTemplate({ template, override: { html: template.html }, config, tokenValues: unnamed, language: 'es' });
  assert.match(english.text, /there/);
});

test('ticket confirmations link the attendee profile only when a profile URL is given', () => {
  const config = { event: { name: 'Fixture Event' } };
  const profileUrl = 'https://example.test/profile';
  const base = { first_name: 'Ada', order_reference: 'order-1', ticket_count: '1', total_amount: '$1.00', cta_url: 'https://example.test/claim' };
  for (const id of ['ticket.order_confirmation', 'ticket.attendee_confirmation']) {
    const template = getDefaultTemplate(id);
    for (const language of ['en', 'es']) {
      const linked = renderAttendeeTemplate({ template, config, language, tokenValues: { ...base, profile_url: profileUrl } });
      assert.ok(linked.html.includes(`href="${profileUrl}"`), `${id} ${language}`);
      assert.match(linked.text, /^(Set up your attendee profile|Crea tu perfil de asistente): https:\/\/example\.test\/profile$/m, `${id} ${language}`);
      const bare = renderAttendeeTemplate({ template, config, language, tokenValues: { ...base, profile_url: '' } });
      assert.doesNotMatch(bare.html, /profile|perfil/i, `${id} ${language}`);
      assert.doesNotMatch(bare.text, /profile|perfil/i, `${id} ${language}`);
    }
    // A saved override written before the profile token still renders.
    const body = `Claim at ${template.requiredTokens.map((token) => `{{${token}}}`).join(' ')}`;
    const override = { html: `<p>${body}</p>`, text: body };
    assert.deepEqual(validateTemplateBody(template, override).errors, [], id);
    const custom = renderAttendeeTemplate({ template, override, config, language: 'en', tokenValues: { ...base, profile_url: profileUrl } });
    assert.match(custom.text, /^Claim at order-1 .*https:\/\/example.test\/claim/);
    assert.doesNotMatch(custom.text, /profile/);
  }
});

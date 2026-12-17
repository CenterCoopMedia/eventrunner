'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getDefaultTemplate } = require('./templates.cjs');
const { validateTemplateBody } = require('./render.cjs');
const { attendeeLanguage, registrationLanguage, requestLanguage } = require('./attendeeLanguage.cjs');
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
  assert.equal(requestLanguage(event, 'en'), 'en');
  assert.equal(requestLanguage(event, 'fr'), 'es');
  assert.equal(requestLanguage({}, 'es'), 'en');
});

test('Spanish attendee variants preserve required tokens in each body and English overrides fall back by unit', () => {
  for (const template of [announcement, ...[
    'attendee.approved', 'ticket.order_confirmation', 'ticket.attendee_confirmation',
    'ticket.payment_processing', 'ticket.payment_failed',
    'changeRequest.received', 'changeRequest.done', 'changeRequest.declined',
    'auth.otp', 'account.welcome', 'ticket.get_ticket', 'ticket.claim_prompt', 'feedback.confirmation',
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

test('Spanish bodies get Spanish dates, Spanish site links and Spanish shipped button words', () => {
  const config = {
    event: { name: 'Fixture Event', days: [{ date: '2027-05-01' }, { date: '2027-05-03' }], venue: { name: 'Hall' } },
    tierA: { publicUrl: 'https://example.test/' },
  };
  const template = getDefaultTemplate('ticket.claim_prompt');
  const tokenValues = { first_name: 'Ada', cta_label: 'Claim your ticket', cta_url: 'https://example.test/claim?lang=es' };
  const spanish = renderAttendeeTemplate({ template, config, tokenValues, language: 'es' });
  assert.match(spanish.text, /del 1 de mayo de 2027 al 3 de mayo de 2027/);
  assert.match(spanish.text, /Reclama tu entrada:\nhttps:\/\/example.test\/claim\?lang=es/);
  const custom = renderAttendeeTemplate({ template, config, tokenValues: { ...tokenValues, cta_label: 'Pick up at the desk' }, language: 'es' });
  assert.match(custom.text, /Pick up at the desk:/);
  const english = renderAttendeeTemplate({ template, config, tokenValues, language: 'en' });
  assert.match(english.text, /May 1, 2027 to May 3, 2027/);
  assert.match(english.text, /Claim your ticket:/);
  const welcome = renderAttendeeTemplate({
    template: getDefaultTemplate('account.welcome'), config, language: 'es',
    tokenValues: { first_name: 'Ada', profile_url: 'https://example.test/profile?lang=es' },
  });
  assert.match(welcome.text, /Inicia sesión: https:\/\/example.test\/signin\?lang=es/);
  assert.match(welcome.text, /Consulta el programa: https:\/\/example.test\/schedule\?lang=es/);
  assert.doesNotMatch(welcome.html, /Browse the schedule/);
  // A saved English body keeps English dates beside its English words.
  const kept = renderAttendeeTemplate({ template, override: { text: template.text }, config, tokenValues, language: 'es' });
  assert.match(kept.text, /May 1, 2027 to May 3, 2027/);
});

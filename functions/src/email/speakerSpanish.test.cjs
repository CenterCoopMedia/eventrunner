'use strict';

// The speaker emails in Spanish (#2216): the approved words, Spanish links and
// footer, staff wording kept as written, and English unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');

const { render } = require('./render.cjs');
const { getDefaultTemplate } = require('./templates.cjs');
const { renderSpeakerEmail, renderInvite, speakerEmailLanguage } = require('./templates/speakerSpanish.cjs');

const EVENT = {
  name: 'Example Summit',
  days: [{ date: '2027-05-13' }, { date: '2027-05-14' }],
  legal: { postalAddressHtml: 'Example Org<br>1 Main St', supportEmail: 'help@example.org' },
  social: { handles: [] },
};
const ENGLISH_ONLY = { event: EVENT, tierA: { publicUrl: 'https://summit.example.org' } };
const BILINGUAL = { ...ENGLISH_ONLY, event: { ...EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } } };
const TOKENS = {
  speaker_name: 'Rae', admin_contact_email: 'help@example.org', profile_wizard_url: 'https://summit.example.org/speaker/profile',
  profile_url: 'https://summit.example.org/speaker/profile', dashboard_url: 'https://summit.example.org/speaker/dashboard',
  session_title: 'Mapas', session_time: '2027-05-13 · 10:00–11:00', session_room: 'Sala 1',
  sign_in_email: '', needs_bio: 'yes', needs_headshot: '', description_sessions: '', materials_sessions: 'Mapas', due_date: 'viernes, 7 de mayo de 2027',
};
const LINKS = { 'speaker.accepted': ['profile_wizard_url'], 'speaker.profile_received': ['profile_url'], 'speaker.reminder': ['dashboard_url', 'profile_url'], 'speaker.confirmation': [] };
const spanish = (id, extra = {}) => renderSpeakerEmail({
  render, template: getDefaultTemplate(id), override: null, tokenValues: TOKENS, config: BILINGUAL, language: 'es', links: LINKS[id], ...extra,
});

test('each speaker email reads in the approved Spanish, with a Spanish footer and links that open the site in Spanish', () => {
  const subjects = {
    'speaker.accepted': 'Tu participación en Example Summit está confirmada',
    'speaker.confirmation': 'Tu sesión en Example Summit está confirmada: Mapas',
    'speaker.profile_received': 'Recibimos tu perfil de ponente para Example Summit',
    'speaker.reminder': 'Lo que aún necesitamos para Example Summit',
  };
  for (const [id, subject] of Object.entries(subjects)) {
    const out = spanish(id);
    assert.deepEqual(out.warnings, [], id);
    assert.equal(out.subject, subject);
    assert.match(out.html, /<html lang="es"/, id);
    assert.ok(out.text.startsWith('Hola, Rae:\n\n'), id);
    assert.ok(out.text.includes('?lang=es') || id === 'speaker.confirmation', `${id} links open the site in Spanish`);
    assert.ok(out.text.includes('13 de mayo'), `${id} has the Spanish dates in its footer`);
    for (const name of LINKS[id]) {
      // A link the text does not use (the reminder's profile link) has nothing to check.
      if (out.text.includes(TOKENS[name])) assert.ok(out.text.includes(`${TOKENS[name]}?lang=es`), `${id} ${name}`);
    }
  }
  const reminder = spanish('speaker.reminder').text;
  assert.ok(reminder.includes('- Agrega una biografía breve a tu perfil de ponente.\n- Envía tus diapositivas u otros materiales para: Mapas.\n'));
  assert.ok(!reminder.includes('foto tuya'), 'an item that is not missing stays out');
  assert.ok(reminder.includes('Envíalos a más tardar el viernes, 7 de mayo de 2027.'));
});

test('staff wording, an English speaker and an English-only site get exactly the English email', () => {
  for (const id of Object.keys(LINKS)) {
    const template = getDefaultTemplate(id);
    const english = render({ template, override: null, tokenValues: TOKENS, config: BILINGUAL });
    assert.deepEqual(spanish(id, { language: 'en' }), english, id);
    const override = { subject: 'Staff words', html: template.html, text: template.text };
    assert.equal(spanish(id, { override }).subject, 'Staff words', id);
  }
  assert.equal(speakerEmailLanguage({ emailLanguage: 'es' }, ENGLISH_ONLY.event), 'en');
  assert.equal(speakerEmailLanguage({ emailLanguage: 'es' }, BILINGUAL.event), 'es');
  assert.equal(speakerEmailLanguage({}, BILINGUAL.event), 'en');
});

test('the invitation is English alone on an English-only site and with staff wording', () => {
  const template = getDefaultTemplate('speaker.invite');
  const tokenValues = { speaker_name: 'Rae', invite_url: 'https://summit.example.org/speaker/accept?token=abc', invite_type: 'speaker', admin_contact_email: 'help@example.org' };
  assert.deepEqual(renderInvite({ render, template, override: null, tokenValues, config: ENGLISH_ONLY }),
    render({ template, override: null, tokenValues, config: ENGLISH_ONLY }));
  const override = { subject: 'Come speak', html: template.html, text: template.text };
  assert.equal(renderInvite({ render, template, override, tokenValues, config: BILINGUAL }).subject, 'Come speak');
  const both = renderInvite({ render, template, override: null, tokenValues, config: BILINGUAL });
  assert.deepEqual(both.warnings, []);
  assert.ok(both.text.includes('Te invitamos a dar una charla en Example Summit (del 13 de mayo de 2027 al 14 de mayo de 2027).'), both.text);
  assert.ok(both.text.includes('You are invited to take part in Example Summit (May 13'));
  assert.ok(both.text.includes('https://summit.example.org/speaker/accept?token=abc&lang=en'), both.text);
  assert.ok(both.text.includes('https://summit.example.org/speaker/accept?token=abc&lang=es'), both.text);
});

test('on a Spanish-first site, a design\'s date block is in Spanish and the English half keeps English dates', () => {
  const template = getDefaultTemplate('speaker.invite');
  const tokenValues = { speaker_name: 'Rae', invite_url: 'https://summit.example.org/speaker/accept?token=abc', invite_type: 'speaker', admin_contact_email: 'help@example.org' };
  for (const design of ['color', 'picture', 'ticket']) {
    const config = { ...BILINGUAL, event: { ...BILINGUAL.event, contentLanguages: { default: 'es', available: ['en', 'es'] } }, email: { design }, theme: { colors: {} } };
    const out = renderInvite({ render, template, override: null, tokenValues, config });
    const words = out.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const block = words.indexOf('del 13 de mayo de 2027 al 14 de mayo de 2027');
    assert.ok(block >= 0, design);
    assert.equal(words.indexOf('May 13, 2027 to May 14, 2027'), words.lastIndexOf('May 13, 2027 to May 14, 2027'), `${design}: English dates once, in the English half`);
    assert.ok(words.includes('Example Summit (May 13, 2027 to May 14, 2027) as a speaker'), design);
    assert.deepEqual(out.warnings, [], design);
  }
});

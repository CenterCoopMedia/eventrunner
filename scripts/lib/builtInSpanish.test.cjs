'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveDisplayVariant } = require('shared/builtInSpanish');
const { resolveContentVariant } = require('shared/contentLanguages');
const { dayLabel } = require('shared/dayLabel');
const { pageHeading } = require('shared/page');
const { defaultPages, buildSeedContent } = require('./seed.cjs');

const BILINGUAL = { contentLanguages: { default: 'en', available: ['en', 'es'] } };
const spanish = (record, kind) => resolveDisplayVariant(record, kind, 'es', BILINGUAL);

test('every page and section a new site is set up with has a Spanish name', () => {
  for (const page of defaultPages()) {
    const read = spanish(page, 'page');
    assert.equal(read.language, 'es', `page ${page.id}: "${page.label}" / "${page.title ?? ''}" has no Spanish in packages/shared/src/builtInSpanish.cjs`);
    assert.notEqual(pageHeading(read.value), '');
    for (const section of page.sections) {
      assert.equal(spanish(section, 'section').language, 'es', `section ${section.id}: "${section.label}" has no Spanish in packages/shared/src/builtInSpanish.cjs`);
    }
  }
});

test('an organizer’s own words stay as typed, and their own Spanish comes first', () => {
  const home = defaultPages().find((page) => page.id === 'home');
  const sponsors = home.sections.find((section) => section.id === 'sponsors');
  assert.equal(spanish(sponsors, 'section').value.label, 'Patrocinadores');
  const renamed = { ...sponsors, label: 'Our friends' };
  assert.equal(spanish(renamed, 'section').value, renamed);
  assert.equal(spanish(renamed, 'section').language, 'en');
  const translated = { ...sponsors, translations: { es: { label: 'Aliados', description: 'Una línea.' } } };
  assert.equal(spanish(translated, 'section').value.label, 'Aliados');
  // A page whose title was changed is one unit, in English.
  const faq = defaultPages().find((page) => page.id === 'faq');
  assert.equal(spanish({ ...faq, title: 'Ask us' }, 'page').value.label, 'FAQ');
  // The same word on a page or section the organizer added is their own.
  assert.equal(spanish({ id: 'newsroom-reporting', label: 'Reporting' }, 'section').value.label, 'Reporting');
  assert.equal(spanish({ id: 'attendee-rules', label: 'Guidelines' }, 'page').value.label, 'Guidelines');
  // So is a seeded record's name after a rename to another record's word.
  const travel = defaultPages().find((page) => page.id === 'travel');
  assert.equal(spanish({ ...travel, label: 'Guidelines' }, 'page').value.label, 'Guidelines');
  assert.equal(spanish({ ...travel.sections[1], label: 'Lodging' }, 'section').value.label, 'Lodging');
  for (const es of [{ label: 'Dónde dormir' }, { guidance: 'Para el equipo' }]) {
    const started = { ...travel.sections[1], guidance: 'For staff', translations: { es } };
    assert.equal(spanish(started, 'section').value.label, travel.sections[1].label, 'an unfinished translation reads in English');
  }
  assert.equal(spanish({ blockType: 'link_group', section: 'press-links', group: 'About', label: 'Fact sheet', url: '/f' }, 'block').value.groupLabel, undefined);
});

test('English readers, one-language sites and the approved-Spanish questions see no change', () => {
  const page = defaultPages().find((one) => one.id === 'speakers');
  assert.equal(resolveDisplayVariant(page, 'page', 'en', BILINGUAL).value, page);
  assert.equal(resolveDisplayVariant(page, 'page', 'es', {}).value, page);
  assert.equal(resolveContentVariant(page, 'page', 'es', BILINGUAL).language, 'en');
});

test('the seeded links and facts read in Spanish until they are rewritten', () => {
  const pages = defaultPages();
  const event = { name: 'Harbor Summit', days: [{ id: 'day-1', label: 'Day 1', date: '2027-03-15' }], venue: { name: 'Harbor Hall' }, legal: { supportEmail: 'help@example.org' } };
  const blocks = buildSeedContent({ pages, docs: { event, providers: {}, features: {} } });
  const read = (id) => spanish(blocks.find((block) => block.id === id), 'block').value;
  assert.equal(read('footer__contact_link').label, 'Contactar con la organización');
  assert.equal(read('footer__contact_link').groupLabel, 'Acerca del evento');
  assert.equal(read('footer__contact_link').group, 'About', 'the key stays, so two groups never become one');
  assert.equal(read('contact_channels__support').label, 'Escribir a la organización');
  assert.equal(read('info__where').label, 'Dónde');
  assert.equal(read('info__where').value, 'Harbor Hall');
  // Only the label is marked Spanish: the value is the organizer's.
  const who = spanish({ blockType: 'fact', section: 'info', field: 'who', label: 'Who', value: 'Local newsroom staff' }, 'block');
  assert.deepEqual([who.value.label, who.value.labelLanguage, who.language], ['Para quién', 'es', 'en']);
  // Another link in the group keeps its own words and stays in the group.
  const mine = { blockType: 'link_group', section: 'footer', field: 'press', group: 'About', label: 'Press kit', url: '/press' };
  assert.deepEqual([spanish(mine, 'block').value.groupLabel, spanish(mine, 'block').value.label, spanish(mine, 'block').language], ['Acerca del evento', 'Press kit', 'en']);
});

test('a day set up as "Day 1" reads in Spanish, and a named day stays as typed', () => {
  assert.equal(dayLabel('Day 1', 'es'), 'Día 1');
  assert.equal(dayLabel('Day 1', 'en'), 'Day 1');
  assert.equal(dayLabel('Day 1: Workshops', 'es'), 'Day 1: Workshops');
  assert.equal(dayLabel(undefined, 'es'), '');
});

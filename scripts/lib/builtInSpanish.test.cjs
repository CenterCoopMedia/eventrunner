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
  // The word means journalism on any section but the code of conduct's.
  assert.equal(spanish({ id: 'custom', label: 'Reporting' }, 'section').value.label, 'Reporting');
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
  assert.equal(read('footer__contact_link').group, 'Acerca del evento');
  assert.equal(read('contact_channels__support').label, 'Escribir a la organización');
  assert.equal(read('info__where').label, 'Dónde');
  assert.equal(read('info__where').value, 'Harbor Hall');
  // Another link in the group keeps its own words and stays in the group.
  const mine = { blockType: 'link_group', section: 'footer', field: 'press', group: 'About', label: 'Press kit', url: '/press' };
  assert.deepEqual([spanish(mine, 'block').value.group, spanish(mine, 'block').value.label, spanish(mine, 'block').language], ['Acerca del evento', 'Press kit', 'en']);
});

test('a day set up as "Day 1" reads in Spanish, and a named day stays as typed', () => {
  assert.equal(dayLabel('Day 1', 'es'), 'Día 1');
  assert.equal(dayLabel('Day 1', 'en'), 'Day 1');
  assert.equal(dayLabel('Day 1: Workshops', 'es'), 'Day 1: Workshops');
  assert.equal(dayLabel(undefined, 'es'), '');
});

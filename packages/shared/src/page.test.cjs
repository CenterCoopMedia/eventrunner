'use strict';

/**
 * The cmsPages document readers (shared/page.cjs).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { pageHeading, pageFeatureGate, isPublicPage, offSectionIds } = require('./page.cjs');
const { builtInSectionBlockTypes, sectionBlockTypes, sectionHasRoom, heldBlockTypes } = require('./pageEditing.cjs');

test('pageHeading prefers the page title over the navigation label', () => {
  assert.equal(
    pageHeading({ label: 'FAQ', title: 'Frequently asked questions' }),
    'Frequently asked questions',
  );
});

test('pageHeading falls back to the label when no title is stated', () => {
  assert.equal(pageHeading({ label: 'Contact' }), 'Contact');
  assert.equal(pageHeading({ label: 'Contact', title: null }), 'Contact');
  assert.equal(pageHeading({ label: 'Contact', title: '   ' }), 'Contact');
});

test('pageHeading trims what it returns, so a stray space never reaches a heading', () => {
  assert.equal(pageHeading({ label: '  Recap  ' }), 'Recap');
  assert.equal(pageHeading({ label: 'FAQ', title: '  Frequently asked questions  ' }), 'Frequently asked questions');
});

test('pageHeading leaves a system page named by its label, whatever title it carries', () => {
  // A system page's <h1> is written in its route's code — Schedule.jsx
  // writes "Schedule", the home page draws its hero title — so a stored
  // `title` could only rename the browser tab and the link card and never
  // the heading itself, which is three names for one page. The editor no
  // longer offers the field for these pages; a document written before it
  // stopped, or written straight into Firestore, can still carry one.
  assert.equal(
    pageHeading({ id: 'schedule', label: 'Schedule', title: 'The full programme', systemPage: true }),
    'Schedule',
  );
  assert.equal(
    pageHeading({ id: 'home', label: 'Home', title: 'Welcome', systemPage: true }),
    'Home',
  );
  // A content page is still headed by the title it states.
  assert.equal(
    pageHeading({ id: 'faq', label: 'FAQ', title: 'Frequently asked questions', systemPage: false }),
    'Frequently asked questions',
  );
});

test('pageHeading names nothing for a page that names itself nothing', () => {
  assert.equal(pageHeading(null), '');
  assert.equal(pageHeading(undefined), '');
  assert.equal(pageHeading('travel'), '');
  assert.equal(pageHeading({}), '');
  assert.equal(pageHeading({ label: '   ' }), '');
});

// ------------------------------------------------------------ isPublicPage

const ALL_ON = Object.freeze({
  schedule: true, speakers: true, sponsors: true, attendeeDirectory: true, updates: true,
});

const generic = (over = {}) => ({ id: 'travel', path: '/travel', visible: true, systemPage: false, ...over });
const system = (id, over = {}) => ({ id, path: `/${id}`, visible: true, systemPage: true, ...over });

test('pageFeatureGate names the flag a system route checks, and nothing for the rest', () => {
  assert.equal(pageFeatureGate(system('schedule')), 'schedule');
  assert.equal(pageFeatureGate(system('updates')), 'updates');
  assert.equal(pageFeatureGate(system('attendees')), 'attendeeDirectory');
  // The index route is always mounted: no flag turns the front door off.
  assert.equal(pageFeatureGate(system('home')), null);
  assert.equal(pageFeatureGate(generic()), null);
  assert.equal(pageFeatureGate(null), null);
  assert.equal(pageFeatureGate({}), null);
});

test('isPublicPage publishes a visible page whose route is not gated', () => {
  assert.equal(isPublicPage(generic(), ALL_ON), true);
  assert.equal(isPublicPage(system('home'), {}), true);
});

test('isPublicPage refuses a hidden page whatever its flags say', () => {
  assert.equal(isPublicPage(generic({ visible: false }), ALL_ON), false);
  assert.equal(isPublicPage(system('schedule', { visible: false }), ALL_ON), false);
});

test('isPublicPage reads `visible` strictly, so a document that never stated it is not published', () => {
  // The whole reason the contract is `=== true`: the server side of this
  // runs on the Admin SDK, which bypasses firestore.rules, so a doc with
  // the field absent or half-written has nothing else standing behind it.
  assert.equal(isPublicPage(generic({ visible: undefined }), ALL_ON), false);
  assert.equal(isPublicPage(generic({ visible: 'yes' }), ALL_ON), false);
  assert.equal(isPublicPage(generic({ visible: 1 }), ALL_ON), false);
  const { visible, ...noField } = generic();
  assert.equal(visible, true);
  assert.equal(isPublicPage(noField, ALL_ON), false);
});

test('isPublicPage refuses a visible system page whose feature is off', () => {
  assert.equal(isPublicPage(system('updates'), { ...ALL_ON, updates: false }), false);
  assert.equal(isPublicPage(system('updates'), {}), false);
  assert.equal(isPublicPage(system('updates'), undefined), false);
  // A flag that is merely truthy is not on either — the seed writes booleans.
  assert.equal(isPublicPage(system('updates'), { updates: 'on' }), false);
  assert.equal(isPublicPage(system('updates'), ALL_ON), true);
});

test('isPublicPage leaves a generic page alone when an unrelated feature is off', () => {
  assert.equal(isPublicPage(generic(), { ...ALL_ON, schedule: false }), true);
});

test('isPublicPage refuses anything that is not a page document', () => {
  assert.equal(isPublicPage(null, ALL_ON), false);
  assert.equal(isPublicPage(undefined, ALL_ON), false);
  assert.equal(isPublicPage('travel', ALL_ON), false);
  assert.equal(isPublicPage(42, ALL_ON), false);
});


test('only sections with dedicated Home renderers restrict block types', () => {
  const home = { id: 'home', systemPage: true };
  const all = ['text', 'cta', 'image', 'fact', 'stat', 'list_item', 'link_group', 'richtext'];
  for (const [id, expected] of Object.entries({ hero: ['text', 'cta', 'image'], info: ['fact', 'stat', 'list_item'], sponsors: ['text'], footer: ['link_group', 'richtext', 'image'] })) {
    const section = { id, allowedBlocks: [] };
    assert.deepEqual(builtInSectionBlockTypes(home, section), expected);
    assert.deepEqual(sectionBlockTypes(home, section, all), expected);
  }
  for (const id of ['history', 'details', 'custom', 'toString']) {
    assert.equal(builtInSectionBlockTypes(home, { id }), null);
    assert.deepEqual(sectionBlockTypes(home, { id, allowedBlocks: ['text'] }, all), all);
  }
  assert.deepEqual(sectionBlockTypes({ id: 'other' }, { id: 'hero', allowedBlocks: [] }, all), all);
});

test('offSectionIds: a visible Home keeps its implicit hero unless Home switches it off', () => {
  const other = { id: 'more', visible: true, sections: [{ id: 'hero', visible: false }] };
  assert.equal(offSectionIds([{ id: 'home', visible: true, sections: [] }, other]).has('hero'), false);
  assert.equal(offSectionIds([{ id: 'home', visible: false, sections: [] }, other]).has('hero'), true);
  assert.equal(offSectionIds([{ id: 'home', visible: true, sections: [{ id: 'hero', visible: false }] }]).has('hero'), true);
});

test('sectionHasRoom gives the home hero lead image its own place, and only one', () => {
  const home = { id: 'home', systemPage: true };
  const hero = { id: 'hero', maxBlocks: 2 };
  assert.equal(sectionHasRoom(home, hero, ['text', 'cta'], 'image'), true);
  assert.equal(sectionHasRoom(home, hero, ['text', 'cta'], 'text'), false);
  assert.equal(sectionHasRoom(home, hero, ['text', 'image'], 'cta'), true);
  assert.equal(sectionHasRoom(home, hero, ['text', 'cta', 'image'], 'image'), false);
  assert.equal(sectionHasRoom(home, hero, ['text', 'image'], 'image'), false);
  assert.equal(sectionHasRoom(home, { ...hero, maxBlocks: undefined }, ['image'], 'image'), false);
  assert.equal(sectionHasRoom(home, hero, ['text', 'cta']), false);
});

test('sectionHasRoom counts every block outside the built-in home hero', () => {
  const section = { id: 'hero', maxBlocks: 2 };
  assert.equal(sectionHasRoom({ id: 'about' }, section, ['text', 'text'], 'image'), false);
  assert.equal(sectionHasRoom({ id: 'home', systemPage: true }, { id: 'info', maxBlocks: 1 }, ['fact'], 'image'), false);
  assert.equal(sectionHasRoom({ id: 'about' }, { id: 'body' }, ['text', 'text', 'text'], 'text'), true);
});

test('heldBlockTypes keeps a published image in the picture place until its type change is published', () => {
  const home = { id: 'home', systemPage: true };
  const hero = { id: 'hero', maxBlocks: 2 };
  assert.deepEqual(heldBlockTypes([{ live: { blockType: 'text' }, draft: null }, { live: null, draft: { blockType: 'cta' } }], home, hero), ['text', 'cta']);
  assert.deepEqual(heldBlockTypes([{ live: { blockType: 'image' }, draft: { blockType: 'cta' } }], home, hero), ['cta', 'image']);
  assert.deepEqual(heldBlockTypes([{ live: { blockType: 'image' }, draft: { blockType: 'image' } }], home, hero), ['image']);
  // Outside the home hero a block counts once, so a custom section is not full early.
  const custom = { id: 'custom-1', maxBlocks: 2 };
  const changed = heldBlockTypes([{ live: { blockType: 'image' }, draft: { blockType: 'text' } }], { id: 'about' }, custom);
  assert.deepEqual(changed, ['text']);
  assert.equal(sectionHasRoom({ id: 'about' }, custom, changed, 'text'), true);
});

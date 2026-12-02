'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const {
  validateBadgeSelection,
  validateCustomBadges,
  canStoreCustomBadgeReport,
  checkCustomBadgeLabel,
  foldCustomBadgeLabel,
  DEFAULT_CUSTOM_BADGE_BLOCK_LIST,
  MAX_TOTAL_BADGES,
} = require('./badges.cjs');
const {
  reviewCustomBadgeChange,
  customBadgeProblemMessage,
  CUSTOM_BADGE_PROBLEMS,
} = require('./customBadgeSave.cjs');

const CONFIG = {
  categories: [
    { id: 'craft', maxPicks: 2, badges: [{ id: 'writer' }, { id: 'editor' }, { id: 'coder' }] },
    { id: 'fun', maxPicks: 1, badges: [{ id: 'night-owl' }, { id: 'early-bird-badge' }] },
  ],
};

test('intersection: unknown ids rejected, configured ids kept', () => {
  const result = validateBadgeSelection(['writer', 'made-up', 'night-owl'], CONFIG);
  assert.deepEqual(result, { valid: ['writer', 'night-owl'], rejected: ['made-up'] });
});

test('per-category maxPicks: first N kept in given order, overflow rejected', () => {
  const result = validateBadgeSelection(['writer', 'editor', 'coder', 'night-owl'], CONFIG);
  assert.deepEqual(result.valid, ['writer', 'editor', 'night-owl']);
  assert.deepEqual(result.rejected, ['coder']);
  // caps are per category, not global
  const fun = validateBadgeSelection(['night-owl', 'early-bird-badge'], CONFIG);
  assert.deepEqual(fun, { valid: ['night-owl'], rejected: ['early-bird-badge'] });
});

test('duplicates are rejected, first occurrence wins', () => {
  const result = validateBadgeSelection(['writer', 'writer'], CONFIG);
  assert.deepEqual(result, { valid: ['writer'], rejected: ['writer'] });
});

test('degrades safely on garbage input', () => {
  assert.deepEqual(validateBadgeSelection(null, CONFIG), { valid: [], rejected: [] });
  assert.deepEqual(validateBadgeSelection(['writer'], null), { valid: [], rejected: ['writer'] });
  assert.deepEqual(validateBadgeSelection([42, 'writer'], CONFIG), { valid: ['writer'], rejected: [42] });
});

// firestore.rules cannot `require()` this module, so its badges-array size
// cap is a hand-written literal (validBadgesList()) rather than an import
// of MAX_TOTAL_BADGES. This pins the two numbers equal so a change to one
// without the other fails loudly here instead of surfacing as a config an
// admin can save but an attendee can never fully select (see
// config/schema.cjs's validateBadgesConfig, which enforces the same bound
// on the config side).
test('MAX_TOTAL_BADGES matches the literal cap hand-written into firestore.rules', () => {
  const rulesPath = path.join(__dirname, '..', '..', '..', 'firestore.rules');
  const rulesText = readFileSync(rulesPath, 'utf8');
  const match = rulesText.match(/badges\.size\(\)\s*<=\s*(\d+)/);
  assert.ok(match, 'expected to find badges.size() <= N in firestore.rules');
  assert.equal(Number(match[1]), MAX_TOTAL_BADGES);
});

// --- free-text custom badges (issue #176) -----------------------------------

test('custom badges: trims, collapses whitespace, and keeps good words', () => {
  const result = validateCustomBadges(['  First   Timers  ', 'scholarship']);
  assert.deepEqual(result, { valid: ['First Timers', 'scholarship'], rejected: [], problems: [] });
});

test('custom badges: rejects empties, non-strings, and bad characters', () => {
  const result = validateCustomBadges(['   ', 42, 'a<script>', 'bad😀word']);
  assert.deepEqual(result.valid, []);
  assert.equal(result.rejected.length, 4);
});

test('custom badges: caps length at 24 characters', () => {
  const result = validateCustomBadges(['x'.repeat(24), 'x'.repeat(25)]);
  assert.deepEqual(result.valid, ['x'.repeat(24)]);
  assert.equal(result.rejected.length, 1);
});

test('custom badges: caps the count at three, overflow rejected in order', () => {
  const result = validateCustomBadges(['one', 'two', 'three', 'four']);
  assert.deepEqual(result.valid, ['one', 'two', 'three']);
  assert.deepEqual(result.rejected, ['four']);
});

test('custom badges: duplicates rejected case-insensitively', () => {
  const result = validateCustomBadges(['First Timers', 'first timers']);
  assert.deepEqual(result.valid, ['First Timers']);
  assert.deepEqual(result.rejected, ['first timers']);
});

test('custom badges: the default word list blocks role impersonation', () => {
  const result = validateCustomBadges(['Admin', 'Speaker', 'volunteers']);
  assert.deepEqual(result.valid, []);
  assert.equal(result.rejected.length, 3);
});

test('custom badges: an operator block list extends the defaults, matched in a phrase', () => {
  const result = validateCustomBadges(['crypto Fan', 'first timers'], {
    blockList: ['crypto'],
  });
  assert.deepEqual(result.valid, ['first timers']);
  assert.deepEqual(result.rejected, ['crypto Fan']);
});

test('custom badges: a missing or malformed list validates to nothing', () => {
  assert.deepEqual(validateCustomBadges(null), { valid: [], rejected: [], problems: [] });
  assert.deepEqual(validateCustomBadges('word'), { valid: [], rejected: [], problems: [] });
});

// --- ADR 0011 section 3: the matching rule and its examples table ----------

const NFD_CAFE = 'Café';
const NFD_ZOE = 'Zoë';

// Every row of the ADR's synthetic examples table, run with the same
// configured list the table used (`zzterm`). The "Rule" column is the
// expected value.
const ADR_EXAMPLES = [
  ['Data nerd', true],
  ['Speaker', false],
  ['SPEAKER', false],
  ['Press pass', false],
  ['Admin-ish', false],
  ['Speakers', false],
  ['Impressionist', true],
  ['Staffordshire', true],
  ['Ownership', true],
  ['Vipassana', true],
  ['ad min', false],
  ['Ａdmin', false], // fullwidth A, U+FF21
  ['\u{1D400}dmin', false], // mathematical bold A, U+1D400
  ['admin123', false],
  ['Badminton', true],
  ['Café', true],
  [NFD_CAFE, true],
  [NFD_ZOE, true],
  ['İstanbul', true],
  ['zzterm', false],
  ['zzterms', true],
];

for (const [label, accepted] of ADR_EXAMPLES) {
  test(`ADR 0011 example: ${JSON.stringify(label)} is ${accepted ? 'accepted' : 'rejected'}`, () => {
    const verdict = checkCustomBadgeLabel(label, { blockList: ['zzterm'] });
    assert.equal(verdict.ok, accepted, JSON.stringify(verdict));
    if (!accepted) assert.equal(verdict.reason, 'blocked');
  });
}

test('NFD labels are accepted and stored in NFC', () => {
  const result = validateCustomBadges([NFD_CAFE, NFD_ZOE]);
  assert.deepEqual(result.valid, ['Café', 'Zoë']);
  assert.equal(result.valid[0], NFD_CAFE.normalize('NFC'));
  assert.equal(result.valid[1].length, 3);
});

test('NFC and NFD spellings of one label are duplicates', () => {
  const result = validateCustomBadges(['Café', NFD_CAFE]);
  assert.deepEqual(result.valid, ['Café']);
  assert.deepEqual(result.problems, [{ index: 1, reason: 'duplicate' }]);
});

test('compatibility forms keep their NFC spelling in storage and fold only for matching', () => {
  const fullwidth = 'Ｂook club'; // fullwidth B
  const result = validateCustomBadges([fullwidth]);
  assert.deepEqual(result.valid, [fullwidth]);
  assert.equal(foldCustomBadgeLabel(fullwidth), 'book club');
});

test('role words with digits or symbols removed are still role words', () => {
  for (const label of ['admin123', '123admin', '4dmin admin9', 'Speaker2026', 'Owner.']) {
    assert.equal(checkCustomBadgeLabel(label).ok, false, label);
  }
  // A configured term is matched as a whole word only, not with digits removed.
  assert.equal(checkCustomBadgeLabel('zzterm1', { blockList: ['zzterm'] }).ok, true);
});

test('the default list blocks role plurals; staff and press have no role plural', () => {
  for (const plural of ['Admins', 'Organizers', 'Organisers', 'Sponsors', 'Volunteers', 'VIPs', 'Moderators', 'Owners', 'Administrators']) {
    assert.equal(checkCustomBadgeLabel(plural).ok, false, plural);
  }
  assert.ok(DEFAULT_CUSTOM_BADGE_BLOCK_LIST.includes('speakers'));
  assert.ok(!DEFAULT_CUSTOM_BADGE_BLOCK_LIST.includes('staffs'));
});

test('multi-word configured terms match a run of consecutive words', () => {
  const policy = { blockList: ['Bad Word'] };
  assert.equal(checkCustomBadgeLabel('a bad word here', policy).ok, false);
  assert.equal(checkCustomBadgeLabel('bad-word', policy).ok, false);
  assert.equal(checkCustomBadgeLabel('badword', policy).ok, false);
  assert.equal(checkCustomBadgeLabel('bad words', policy).ok, true);
  assert.equal(checkCustomBadgeLabel('word bad', policy).ok, true);
});

test('words split at the curly apostrophe U+2019 as well as the straight one', () => {
  // A role word after a curly apostrophe is still its own word.
  assert.equal(checkCustomBadgeLabel('I’m staff').ok, false);
  assert.equal(checkCustomBadgeLabel('Rae’admin').ok, false);
  assert.equal(checkCustomBadgeLabel("Rae'admin").ok, false);
  // A contraction with U+2019 is a legitimate label.
  assert.equal(checkCustomBadgeLabel('Don’t panic').ok, true);
  assert.equal(checkCustomBadgeLabel('Rock ’n’ roll').ok, true);
});

test('the rule keeps diacritics and rejects no script', () => {
  assert.equal(foldCustomBadgeLabel('Café') === foldCustomBadgeLabel('Cafe'), false);
  for (const label of ['नमस्ते', '新聞', 'مرحبا', 'Слава']) {
    assert.equal(checkCustomBadgeLabel(label).ok, true, label);
  }
});

test('length is counted on the NFC form', () => {
  assert.equal(checkCustomBadgeLabel('é'.repeat(24)).ok, true);
  assert.equal(checkCustomBadgeLabel('x'.repeat(25)).reason, 'too-long');
});

test('a removal decision blocks the folded label in every spelling', () => {
  const removed = [foldCustomBadgeLabel('News Nerd')];
  const result = validateCustomBadges(['NEWS  nerd', 'Ｎews nerd', 'Reader'], { removed });
  assert.deepEqual(result.valid, ['Reader']);
  assert.deepEqual(result.problems.map((p) => p.reason), ['removed', 'removed']);
});

// --- reviewCustomBadgeChange: the save decision ----------------------------

test('a removal or reorder of stored labels is never refused', () => {
  const stored = ['Speaker', 'Reader', 'Ghost'];
  const review = reviewCustomBadgeChange({
    stored, requested: ['Ghost', 'Speaker'], blockList: [], removed: [foldCustomBadgeLabel('Ghost')],
  });
  assert.deepEqual(review, { ok: true, removalOnly: true, customBadges: ['Ghost', 'Speaker'], added: [] });
  assert.deepEqual(reviewCustomBadgeChange({ stored, requested: [] }).customBadges, []);
});

test('a stored label kept as it is is not checked again; an added one is', () => {
  const stored = ['Old term'];
  const kept = reviewCustomBadgeChange({ stored, requested: ['Old term', 'Reader'], blockList: ['old term'] });
  assert.deepEqual(kept, { ok: true, removalOnly: false, customBadges: ['Old term', 'Reader'], added: ['Reader'] });
  const added = reviewCustomBadgeChange({ stored, requested: ['Old term', 'admin1'] });
  assert.deepEqual(added, { ok: false, removalOnly: false, index: 1, reason: 'blocked', label: 'admin1' });
});

test('a changed spelling is a change, checked like an addition', () => {
  const review = reviewCustomBadgeChange({ stored: ['Old term'], requested: ['old term'], blockList: ['old term'] });
  assert.equal(review.ok, false);
  assert.equal(review.reason, 'blocked');
});

test('a label with a removal decision cannot be added back', () => {
  const review = reviewCustomBadgeChange({
    stored: ['Reader'], requested: ['Reader', 'news nerd'], removed: [foldCustomBadgeLabel('News Nerd')],
  });
  assert.equal(review.ok, false);
  assert.equal(review.reason, 'removed');
  assert.equal(review.index, 1);
});

test('duplicates and the count cap apply across kept and added labels', () => {
  const dup = reviewCustomBadgeChange({ stored: ['Reader'], requested: ['Reader', 'READER'] });
  assert.equal(dup.reason, 'duplicate');
  const many = reviewCustomBadgeChange({ stored: ['One', 'Two', 'Three'], requested: ['One', 'Two', 'Three', 'Four'] });
  assert.equal(many.reason, 'too-many');
  assert.equal(many.index, 3);
});

test('every refusal reason has a message that names the next action', () => {
  for (const reason of CUSTOM_BADGE_PROBLEMS) {
    const message = customBadgeProblemMessage(reason, 1);
    assert.match(message, /then save again\.$/, reason);
  }
  assert.match(customBadgeProblemMessage('blocked', 1), /^Custom badge 2 /);
});

test('default-ignorable code points are removed from the matching key, not from storage', () => {
  // U+034F COMBINING GRAPHEME JOINER is a mark; U+200B ZERO WIDTH SPACE is a format character.
  assert.equal(checkCustomBadgeLabel('admin͏').ok, false);
  assert.equal(checkCustomBadgeLabel('ad͏min').ok, false);
  assert.equal(checkCustomBadgeLabel('admin​').ok, false);
  assert.equal(foldCustomBadgeLabel('Ad͏min'), 'admin');
  // A Devanagari word written with ZWJ is accepted and stored with it.
  const word = 'क्‍ष';
  assert.deepEqual(validateCustomBadges([word]).valid, [word]);
  assert.equal(checkCustomBadgeLabel('न्‌य').ok, true);
  // An invisible character does not make a second, distinct label.
  assert.deepEqual(validateCustomBadges(['Reader', 'Rea͏der']).problems, [{ index: 1, reason: 'duplicate' }]);
});

test('the matching key is normalized again after invisible code points are removed', () => {
  // acute, grapheme joiner, dot below: the joiner keeps the marks in typed order; once it is removed they must
  // reorder canonically (dot below first), so this folds to the same key as dot below then acute
  const a = 'e\u0301\u034f\u0323x', b = 'e\u0323\u0301x';
  assert.equal(foldCustomBadgeLabel(a), foldCustomBadgeLabel(b));
});

test('a custom badge report is stored only for a shown profile that is not the reporter’s own', () => {
  const ids = { targetUid: 'u1', reporterUid: 'viewer-1' };
  assert.equal(canStoreCustomBadgeReport({ profileVisibility: 'public' }, ids), true);
  assert.equal(canStoreCustomBadgeReport({ profileVisibility: 'attendees_only' }, ids), true);
  // An account without attendee access is projected as private; staff can read it, but no report is stored.
  assert.equal(canStoreCustomBadgeReport({ profileVisibility: 'private' }, ids), false);
  assert.equal(canStoreCustomBadgeReport({}, ids), false);
  assert.equal(canStoreCustomBadgeReport(null, ids), false);
  assert.equal(canStoreCustomBadgeReport({ profileVisibility: 'public' }, { targetUid: 'u1', reporterUid: 'u1' }), false);
  assert.equal(canStoreCustomBadgeReport({ profileVisibility: 'public' }, { targetUid: 'u1', reporterUid: null }), false);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  checkPitch, readPitchFormOptions, validatePitchFormOptions, presenterList, readPresenters,
  DEFAULT_FORM_OPTIONS, STEP_FIELDS, LIMITS, PITCH_WORDING, WORDING_DEFAULTS, pitchText,
} = require('./pitchForm.cjs');

const OPTIONS = {
  formats: ['Panel', 'Workshop'],
  lengths: [30, 60],
  tracks: ['Revenue', 'Audience'],
  maxCoPresenters: 2,
};

const FULL = {
  title: '  Local news in the library  ',
  summary: 'How libraries host newsrooms.',
  description: 'A full description.',
  organization: 'Example Library',
  format: 'Workshop',
  lengthMinutes: 60,
  track: 'Audience',
  audienceLevel: 'beginner',
  leadName: 'Ada Reporter',
  leadRole: 'Editor',
  presenters: [{ name: 'Bo Writer', email: 'Bo@Example.org', organization: '', role: 'Reporter' }],
  accessNeeds: 'Step-free stage.',
  notes: '',
  consent: true,
};

test('a complete pitch passes and comes back trimmed and normalized', () => {
  const result = checkPitch(FULL, { options: OPTIONS, submitterEmail: 'ada@example.org' });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.pitch.title, 'Local news in the library');
  assert.equal(result.pitch.notes, null);
  assert.deepEqual(result.pitch.presenters, [{ name: 'Bo Writer', email: 'bo@example.org', organization: null, role: 'Reporter' }]);
});

test('the required fields are named with a sentence for a person', () => {
  const result = checkPitch({}, { options: OPTIONS });
  assert.deepEqual(Object.keys(result.errors).sort(), ['consent', 'description', 'leadName', 'title']);
  assert.equal(result.errors.title, 'Enter a session title.');
});

test('a step checks only its own fields', () => {
  const session = checkPitch({ title: 'T' }, { options: OPTIONS, fields: STEP_FIELDS.session });
  assert.deepEqual(Object.keys(session.errors), ['description']);
  const format = checkPitch({ format: 'Keynote' }, { options: OPTIONS, fields: STEP_FIELDS.format });
  assert.deepEqual(format.errors, { format: 'Choose one of the listed formats.' });
});

test('choices must come from the staff lists, and a free-text format works with no list', () => {
  const bad = checkPitch({ ...FULL, lengthMinutes: 45, track: 'Other', audienceLevel: 'expert' }, { options: OPTIONS });
  assert.deepEqual(Object.keys(bad.errors).sort(), ['audienceLevel', 'lengthMinutes', 'track']);
  const free = checkPitch({ ...FULL, format: 'Fishbowl', lengthMinutes: null, track: null }, { options: DEFAULT_FORM_OPTIONS });
  assert.equal(free.ok, true, JSON.stringify(free.errors));
  assert.equal(free.pitch.format, 'Fishbowl');
});

test('co-presenters need a name and a valid, new address, within the call limit', () => {
  const result = checkPitch({
    ...FULL,
    presenters: [
      { name: '', email: 'not-an-address' },
      { name: 'Ada again', email: 'ADA@example.org' },
      { name: 'Three', email: 'three@example.org' },
    ],
  }, { options: OPTIONS, submitterEmail: 'ada@example.org' });
  assert.equal(result.errors.presenters, 'Add at most 2 co-presenters.');
  assert.equal(result.errors['presenters.0.name'], 'Enter the co-presenter’s name.');
  assert.equal(result.errors['presenters.0.email'], 'Enter an email address like name@example.org.');
  assert.equal(result.errors['presenters.1.email'], 'This address is already on the pitch.');
  const none = checkPitch({ ...FULL }, { options: { ...OPTIONS, maxCoPresenters: 0 } });
  assert.equal(none.errors.presenters, 'This call takes one presenter per pitch.');
});

test('lengths over the limit and wrong types are refused, not cut', () => {
  const long = checkPitch({ ...FULL, title: 'x'.repeat(LIMITS.title + 1), notes: 7 }, { options: OPTIONS });
  assert.equal(long.errors.title, `Use at most ${LIMITS.title} characters.`);
  assert.equal(long.errors.notes, 'notes: must be text.');
});

test('stored option lists read safely, and a damaged list reads as none', () => {
  assert.deepEqual(readPitchFormOptions(null), { formats: [], lengths: [], tracks: [], maxCoPresenters: 4, wording: {} });
  const read = readPitchFormOptions({ formOptions: { formats: ['Panel', 'panel', '', 7], lengths: [60, 30, 2, 30.5], tracks: 'x', maxCoPresenters: 9 } });
  assert.deepEqual(read, { formats: ['Panel'], lengths: [30, 60], tracks: [], maxCoPresenters: 4, wording: {} });
});

test('an operator save of option lists is refused by name when wrong', () => {
  assert.deepEqual(validatePitchFormOptions({ formats: [' Panel '], lengths: [60, 30], tracks: [], maxCoPresenters: 1 }), {
    ok: true, options: { formats: ['Panel'], lengths: [30, 60], tracks: [], maxCoPresenters: 1, wording: {} },
  });
  const bad = validatePitchFormOptions({ formats: ['A', 'a'], lengths: [3], extra: true, maxCoPresenters: 5 });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.startsWith('extra:')));
  assert.ok(bad.errors.some((e) => e.includes('listed twice')));
  assert.ok(bad.errors.some((e) => e.startsWith('lengths:')));
  assert.ok(bad.errors.some((e) => e.startsWith('maxCoPresenters:')));
});

test('a site keeps the default wording until it saves its own, and a saved text replaces only its key', () => {
  assert.equal(pitchText(readPitchFormOptions(null), 'accessStep'), 'Accessibility and notes');
  const saved = validatePitchFormOptions({ ...DEFAULT_FORM_OPTIONS, wording: { accessStep: ' Access and notes ', notesHelp: '', titleHelp: 'Ten words or fewer.' } });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  // Empty text is the default, so it is not stored.
  assert.deepEqual(saved.options.wording, { accessStep: 'Access and notes', titleHelp: 'Ten words or fewer.' });
  const read = readPitchFormOptions({ formOptions: { ...saved.options, wording: { ...saved.options.wording, unknownLabel: 'x', notesLabel: 7 } } });
  assert.deepEqual(read.wording, saved.options.wording);
  assert.equal(pitchText(read, 'accessStep'), 'Access and notes');
  assert.equal(pitchText(read, 'notesHelp'), WORDING_DEFAULTS.notesHelp.text);
  assert.equal(pitchText(read, 'titleHelp'), 'Ten words or fewer.');
});

test('a wording save is refused by name for an unknown key, a non-text value or text that is too long', () => {
  const bad = validatePitchFormOptions({ ...DEFAULT_FORM_OPTIONS, wording: { formatLabel: 'Format', notesLabel: 3, accessStep: 'x'.repeat(81) } });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.includes('wording: formatLabel is not a wording of this form.'));
  assert.ok(bad.errors.includes('wording: notesLabel must be text.'));
  assert.ok(bad.errors.includes('wording: accessStep is longer than 80 characters.'));
  assert.deepEqual(validatePitchFormOptions({ ...DEFAULT_FORM_OPTIONS, wording: [] }).errors, ['wording: must be an object.']);
});

test('every step that holds fields has its wording, and each wording field belongs to its step', () => {
  assert.deepEqual(PITCH_WORDING.map((group) => group.step), ['session', 'format', 'presenters', 'access']);
  for (const group of PITCH_WORDING) {
    for (const entry of group.fields) assert.ok(STEP_FIELDS[group.step].includes(entry.field), entry.field);
  }
});

test('the stored presenter list starts with the lead, and an old pitch reads as one lead', () => {
  const { pitch } = checkPitch(FULL, { options: OPTIONS });
  const list = presenterList(pitch, 'ada@example.org');
  assert.deepEqual(list.map((p) => [p.name, p.email, p.lead]), [['Ada Reporter', 'ada@example.org', true], ['Bo Writer', 'bo@example.org', false]]);
  assert.deepEqual(readPresenters({ email: 'old@example.org', organization: 'Org' }), [
    { name: null, email: 'old@example.org', organization: 'Org', role: null, lead: true },
  ]);
});

const { readImportedExtras, PRESENTER_COLUMNS } = require('./pitchForm.cjs');

test('an import with the legacy columns alone carries no stepper fields', () => {
  assert.deepEqual(readImportedExtras({ title: 'T', description: 'D', organization: 'Org', format: 'Panel' }, { email: 'a@example.org' }), { ok: true, extras: {} });
});

test('an import carries the stepper fields it has, with outside choices and a label for the audience', () => {
  const result = readImportedExtras({
    title: 'T', description: 'D', organization: 'Org',
    summary: ' One line. ', lengthMinutes: '45', track: 'Any track', audienceLevel: 'Some experience',
    leadName: 'Ada', presenter_1_name: 'Bo', presenter_1_email: 'BO@example.org', presenter_2_name: '', presenter_2_email: '',
  }, { email: 'ada@example.org' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.extras, {
    summary: 'One line.',
    lengthMinutes: 45,
    track: 'Any track',
    audienceLevel: 'intermediate',
    presenters: [
      { name: 'Ada', email: 'ada@example.org', organization: 'Org', role: null, lead: true },
      { name: 'Bo', email: 'bo@example.org', organization: null, role: null, lead: false },
    ],
  });
  assert.equal(PRESENTER_COLUMNS.length, 16);
});

test('an import with a bad length, audience or co-presenter is refused by field', () => {
  assert.equal(readImportedExtras({ lengthMinutes: 'an hour' }, { email: 'a@example.org' }).field, 'lengthMinutes');
  assert.equal(readImportedExtras({ audienceLevel: 'experts' }, { email: 'a@example.org' }).field, 'audienceLevel');
  const co = readImportedExtras({ presenter_1_name: 'Bo', presenter_1_email: 'nope' }, { email: 'a@example.org' });
  assert.equal(co.ok, false);
  assert.equal(co.field, 'presenters.0.email');
});

const { sameValue } = require('./pitchForm.cjs');

test('sameValue compares by value, whatever the order of keys in a map', () => {
  const written = [{ name: 'Ada', email: 'a@example.org', organization: null, role: null, lead: true }];
  const readBack = [{ email: 'a@example.org', lead: true, name: 'Ada', organization: null, role: null }];
  assert.equal(sameValue(written, readBack), true);
  assert.equal(sameValue(written, [{ ...readBack[0], name: 'Bo' }]), false);
  assert.equal(sameValue(null, undefined), true);
  assert.equal(sameValue([1, 2], [2, 1]), false, 'list order still counts');
});

const { speakerCandidates } = require('./pitchForm.cjs');

test('speaker candidates are the presenters, lead first, with a repeated address kept once', () => {
  const stored = { presenters: [
    { name: 'Ada', email: 'ada@example.org', lead: true },
    { name: 'Bo', email: 'bo@example.org', lead: false },
    { name: 'Bo again', email: 'BO@example.org', lead: false },
  ] };
  assert.deepEqual(speakerCandidates(stored).map((p) => p.name), ['Ada', 'Bo']);
  assert.deepEqual(speakerCandidates({ email: 'old@example.org' }).map((p) => p.email), ['old@example.org']);
});

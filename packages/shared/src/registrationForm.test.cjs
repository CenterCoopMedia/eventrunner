'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinearTime } = require('../../../scripts/lib/linear-time.cjs');
const {
  validateRegistrationForm, readRegistrationForm, activeQuestions, checkAnswers, emptyForm, answeredQuestions, keepAnsweredQuestions, savedAnswerRecord, askedWording, helpTextParts, questionOrder, rewordedConsent, offeredAnswers, registrationAnswered,
  MAX_CUSTOM_QUESTIONS, STANDARD_IDS,
} = require('./registrationForm.cjs');

const SHIRT = { id: 'q_shirt', kind: 'one_choice', label: ' T-shirt size ', choices: ['S', 'M', 'L'], required: true };
const FORM = {
  standard: { organization: { enabled: true, required: true }, dietary: { enabled: true, required: false }, directoryListing: { enabled: true } },
  custom: [SHIRT, { id: 'q_topics', kind: 'many_choices', label: 'Topics', help: 'Pick any.', choices: ['Revenue', 'Audience'] }],
};

test('an operator save is checked whole and comes back trimmed, with off questions never required', () => {
  const result = validateRegistrationForm({ ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: false, required: true } } });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(Object.keys(result.form.standard), STANDARD_IDS);
  assert.deepEqual(result.form.standard.photoConsent, { enabled: false, required: false });
  assert.deepEqual(result.form.standard.jobTitle, { enabled: false, required: false });
  assert.equal(result.form.custom[0].label, 'T-shirt size');
  assert.equal(result.form.custom[1].required, false);
});

test('a bad save is refused by field, with nothing about revision accepted from the client', () => {
  const bad = validateRegistrationForm({
    revision: 3,
    standard: { badges: { enabled: true }, dietary: { enabled: 'yes' } },
    custom: [
      { id: 'shirt', kind: 'dropdown', label: '' },
      { id: 'q_pick', kind: 'one_choice', label: 'Pick', choices: ['A', 'a'] },
      { id: 'q_note', kind: 'short_text', label: 'Note', choices: ['x'] },
    ],
  });
  assert.equal(bad.ok, false);
  for (const field of ['revision:', 'standard.badges:', 'standard.dietary:', 'custom.0.id:', 'custom.0.kind:', 'custom.0.label:', 'custom.1.choices.1:', 'custom.2.choices:']) {
    assert.ok(bad.errors.some((error) => error.startsWith(field)), `${field} in ${JSON.stringify(bad.errors)}`);
  }
  const many = validateRegistrationForm({ custom: Array.from({ length: MAX_CUSTOM_QUESTIONS + 1 }, (_, i) => ({ id: `q_item${i}`, kind: 'yes_no', label: `Q${i}` })) });
  assert.ok(many.errors.includes(`custom: use at most ${MAX_CUSTOM_QUESTIONS} questions`));
  const twice = validateRegistrationForm({ custom: [SHIRT, SHIRT] });
  assert.ok(twice.errors.includes('custom.1.id: is used twice'));
});

test('a stored form reads safely, and a damaged entry reads as off or is dropped', () => {
  assert.deepEqual(readRegistrationForm(null), emptyForm());
  const read = readRegistrationForm({ standard: { organization: { enabled: true, required: 'yes' }, dietary: 'on' }, custom: [SHIRT, { id: 'bad' }, SHIRT], revision: 4 });
  assert.deepEqual(read.standard.organization, { enabled: true, required: false });
  assert.deepEqual(read.standard.dietary, { enabled: false, required: false });
  assert.deepEqual(read.custom.map((q) => q.id), ['q_shirt']);
  assert.equal(read.revision, 4);
  assert.deepEqual(read.standard.phone, { enabled: false, required: false });
});

test('phone is a private built-in question, independent of the custom-question limit', () => {
  const result = validateRegistrationForm({
    standard: { phone: { enabled: true, required: true } },
    custom: Array.from({ length: MAX_CUSTOM_QUESTIONS }, (_, i) => ({ id: `q_item${i}`, kind: 'yes_no', label: `Q${i}` })),
  });
  assert.equal(result.ok, true);
  assert.equal(result.form.custom.length, MAX_CUSTOM_QUESTIONS);
  assert.deepEqual(activeQuestions(result.form)[0], {
    id: 'phone', name: 'Phone number', kind: 'phone', label: 'Phone number',
    help: 'Private to event staff. Include the country code for an international number.',
    required: true, sensitive: true, choices: [], standard: true,
  });
});

test('phone answers preserve entered text, normalize common formats and round-trip through CSV', () => {
  const { answerText, answerFromText } = require('./registrationForm.cjs');
  const form = { standard: { phone: { enabled: true } } };
  const question = activeQuestions(form)[0];
  assert.equal(answerFromText(question, "'+44 20 7946 0958"), '+44 20 7946 0958');
  for (const [entered, normalized] of [
    [' (201) 555-0123 ', '2015550123'],
    ['+1 201.555.0123', '+12015550123'],
    ['+44 (20) 7946 0958', '+442079460958'],
    ['020 7946 0958', '02079460958'],
    ['+49 30 123456 x42', '+4930123456;ext=42'],
    ['201-555-0123 ext. 123', '2015550123;ext=123'],
  ]) {
    const checked = checkAnswers({ phone: entered }, form);
    assert.deepEqual(checked, { ok: true, answers: { phone: { entered, normalized } } });
    assert.deepEqual(checkAnswers({ phone: { entered, normalized: 'untrusted' } }, form), checked);
    assert.equal(answerText(question, checked.answers.phone), entered);
    const imported = checkAnswers({ phone: answerFromText(question, answerText(question, checked.answers.phone)) }, form);
    assert.equal(imported.answers.phone.normalized, normalized);
  }
});

test('phone answers enforce optional and required states and refuse unusable input', () => {
  const optional = { standard: { phone: { enabled: true } } };
  const required = { standard: { phone: { enabled: true, required: true } } };
  for (const phone of [undefined, null, '', '   ', { entered: '' }]) {
    assert.deepEqual(checkAnswers({ phone }, optional), { ok: true, answers: {} });
    assert.deepEqual(checkAnswers({ phone }, required), { ok: false, errors: { phone: 'Answer this question.' } });
  }
  for (const phone of ['call me', '123', '+1+2015550123', '1234567890123456', '2015550123x', '2015550123\n5555555', '1'.repeat(81), 2015550123, {}, { entered: 'bad', normalized: '+12015550123' }]) {
    const checked = checkAnswers({ phone }, optional);
    assert.equal(checked.ok, false, JSON.stringify(phone));
    assert.match(checked.errors.phone, /Enter a phone number/);
  }
  assert.equal(checkAnswers({ phone: '2015550123' }, emptyForm()).ok, false);
});

test('the attendee sees the standard questions that are on, in order, then the custom ones', () => {
  const questions = activeQuestions(validateRegistrationForm(FORM).form);
  assert.deepEqual(questions.map((q) => [q.id, q.required]), [
    ['organization', true], ['dietary', false], ['directoryListing', false], ['q_shirt', true], ['q_topics', false],
  ]);
  assert.equal(questions.find((q) => q.id === 'dietary').sensitive, true);
  assert.deepEqual(questions.map((q) => q.name), ['Organization', 'Dietary needs', 'Attendee directory', 'T-shirt size', 'Topics']);
  assert.ok(questions.find((q) => q.id === 'dietary').choices.includes('Other'));
  // Every standard question has a short name for staff.
  const { STANDARD_QUESTIONS } = require('./registrationForm.cjs');
  for (const question of STANDARD_QUESTIONS) assert.ok(question.name && question.name.length <= 30, question.id);
});

test('answers are checked against the form, trimmed, and an answer to a removed question is refused', () => {
  const form = validateRegistrationForm(FORM).form;
  const ok = checkAnswers({
    organization: ' Example News ', dietary: { choices: ['Other', 'Vegan'], other: ' Low sodium ' }, directoryListing: 'private',
    q_shirt: 'M', q_topics: ['Audience', 'Revenue', 'Audience'],
  }, form);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual(ok.answers, {
    organization: 'Example News', dietary: { choices: ['Vegan', 'Other'], other: 'Low sodium' }, directoryListing: 'private',
    q_shirt: 'M', q_topics: ['Revenue', 'Audience'],
  });
  const bad = checkAnswers({ organization: '', dietary: { choices: ['Other'] }, q_shirt: 'XL', q_gone: 'x', directoryListing: 'everyone' }, form);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errors, {
    q_gone: 'This question is no longer asked.',
    organization: 'Answer this question.',
    dietary: 'Describe your other dietary need.',
    directoryListing: 'Choose how you appear in the directory.',
    q_shirt: 'Choose one of the listed answers.',
  });
  // Optional questions may be left blank, and a blank answer is not stored.
  const blank = checkAnswers({ organization: 'Org', q_shirt: 'S', q_topics: [] }, form);
  assert.deepEqual(blank, { ok: true, answers: { organization: 'Org', q_shirt: 'S' } });
});

const { answerText, summarizeAnswers } = require('./registrationForm.cjs');

test('an answer reads as plain text for staff and the export', () => {
  const questions = activeQuestions(validateRegistrationForm({ ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true } } }).form);
  const byId = Object.fromEntries(questions.map((q) => [q.id, q]));
  assert.equal(answerText(byId.dietary, { choices: ['Vegan', 'Other'], other: 'Low sodium' }), 'Vegan; Other: Low sodium');
  assert.equal(answerText(byId.directoryListing, 'attendees_only'), 'List me only for other attendees');
  assert.equal(answerText(byId.photoConsent, false), 'No');
  assert.equal(answerText(byId.q_topics, ['Revenue', 'Audience']), 'Revenue; Audience');
  assert.equal(answerText(byId.organization, undefined), '');
});

test('the counts summary tallies diet, access and photo answers for planning', () => {
  const form = validateRegistrationForm({ standard: { dietary: { enabled: true }, accessNeeds: { enabled: true }, photoConsent: { enabled: true } } }).form;
  const { askedWording } = require('./registrationForm.cjs');
  const photo = activeQuestions(form).find((question) => question.id === 'photoConsent');
  const summary = summarizeAnswers([
    { answers: { dietary: { choices: ['Vegan'], other: null }, accessNeeds: 'Step-free stage.', photoConsent: true } },
    { answers: { dietary: { choices: ['Vegan', 'Other'], other: 'Low sodium' }, photoConsent: false } },
    { answers: {} },
  ], form);
  assert.deepEqual(summary, {
    total: 3,
    dietary: { answered: 2, choices: { Vegan: 2, Other: 1 }, other: ['Low sodium'] },
    accessNeeds: { answered: 1 },
    // Answers saved without a snapshot were given under words not recorded (#1519).
    photoConsent: { yes: 1, no: 1, byWording: [{ ...askedWording(photo, null, true), yes: 1, no: 1 }] },
  });
  assert.deepEqual(summarizeAnswers([], emptyForm()), { total: 0 });
});

test('photo consent answered under different wording is counted apart', () => {
  const form = validateRegistrationForm({ standard: { photoConsent: { enabled: true, label: 'May we film you?', help: 'For the livestream.' } } }).form;
  const old = { id: 'photoConsent', name: 'Photo consent', label: 'May we photograph you?', help: 'For our website.' };
  const summary = summarizeAnswers([
    { answers: { photoConsent: true }, questions: [old] },
    { answers: { photoConsent: false }, questions: [old] },
    { answers: { photoConsent: true }, questions: [{ ...old, label: 'May we film you?', help: 'For the livestream.' }] },
    { answers: { photoConsent: true } },
  ], form);
  assert.deepEqual(summary.photoConsent, {
    yes: 3,
    no: 1,
    byWording: [
      { label: 'May we photograph you?', help: 'For our website.', labelRecorded: true, helpRecorded: true, yes: 1, no: 1 },
      { label: 'May we film you?', help: 'For the livestream.', labelRecorded: true, helpRecorded: true, yes: 1, no: 0 },
      // No snapshot: the words this attendee agreed to were not recorded (#1519).
      { label: '', help: '', labelRecorded: false, helpRecorded: false, yes: 1, no: 0 },
    ],
  });
});

test('the summary counts only answers on tickets that are still valid, and reads each answer with the question it answered', () => {
  const form = validateRegistrationForm({ standard: { dietary: { enabled: true } } }).form;
  const summary = summarizeAnswers([
    { ticketStatus: 'valid', answers: { dietary: { choices: ['Vegan'] } } },
    { ticketStatus: 'refunded', answers: { dietary: { choices: ['Vegan'] } } },
    { answers: { dietary: { choices: ['Halal'] } } },
  ], form);
  assert.equal(summary.total, 2);
  assert.deepEqual(summary.dietary.choices, { Vegan: 1, Halal: 1 });
  // A yes/no answer stays readable after the question became short text.
  const now = { id: 'q_x', name: 'Bring a guest', kind: 'short_text' };
  const answered = { id: 'q_x', name: 'Bring a guest?', kind: 'yes_no' };
  assert.equal(answerText(now, false, answered), 'No');
  assert.equal(answerText(now, 'Maybe'), 'Maybe');
});

test('answerFromText reads a CSV cell back into the answer answerText writes', () => {
  const { answerFromText, answerText } = require('./registrationForm.cjs');
  const questions = Object.fromEntries(activeQuestions({
    ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true } },
  }).map((question) => [question.id, question]));
  const cases = [
    ['organization', 'Gazette'],
    ['photoConsent', true],
    ['photoConsent', false],
    ['directoryListing', 'attendees_only'],
    ['q_shirt', 'M'],
    ['q_topics', ['Revenue', 'Audience']],
    ['dietary', { choices: ['Vegan', 'Other'], other: 'No mushrooms' }],
  ];
  for (const [id, value] of cases) {
    assert.deepEqual(answerFromText(questions[id], answerText(questions[id], value)), value, id);
  }
  // Loose spellings an export from another platform uses.
  assert.equal(answerFromText(questions.photoConsent, ' YES '), true);
  assert.equal(answerFromText(questions.photoConsent, 'n'), false);
  assert.equal(answerFromText(questions.directoryListing, 'private'), 'private');
  assert.equal(answerFromText(questions.q_shirt, ' m '), 'M');
  assert.deepEqual(answerFromText(questions.q_topics, 'audience;revenue'), ['Audience', 'Revenue']);
  assert.deepEqual(answerFromText(questions.dietary, 'vegetarian; gluten-free'), { choices: ['Vegetarian', 'Gluten-free'], other: '' });
  // Blank is no answer; a value no choice matches is kept as typed so checkAnswers names it.
  assert.equal(answerFromText(questions.organization, '   '), undefined);
  assert.equal(answerFromText(questions.q_shirt, 'XXL'), 'XXL');
  assert.equal(answerFromText(questions.photoConsent, 'maybe'), 'maybe');
  assert.deepEqual(checkAnswers({ q_shirt: 'XXL', organization: 'Gazette' }, FORM).ok, false);
});

test('answerFromText keeps a choice that contains a semicolon, and reads Other without a slow pattern', async () => {
  const { answerFromText, answerText } = require('./registrationForm.cjs');
  const question = { id: 'q_pick', kind: 'many_choices', choices: ['A; B', 'A', 'B'] };
  assert.deepEqual(answerFromText(question, answerText(question, ['A; B'])), ['A; B']);
  assert.deepEqual(answerFromText(question, 'A; B; B'), ['A; B', 'B']);
  assert.deepEqual(answerFromText(question, 'a;b'), ['A; B']);
  const dietary = { id: 'dietary', kind: 'dietary', choices: [] };
  assert.deepEqual(answerFromText(dietary, 'Vegan; Other: no nuts; no shellfish'), { choices: ['Vegan', 'Other'], other: 'no nuts; no shellfish' });
  // A long run of tabs after "other" stays linear (CodeQL: polynomial regex).
  await assertLinearTime('tabs after other', (n) => `other${'\t'.repeat(n)}x`, (text) => answerFromText(dietary, text), 5000);
});

test('choice import parsing bounds work by configured choices even for a delimiter-filled cell', () => {
  const { answerFromText } = require('./registrationForm.cjs');
  const question = { kind: 'many_choices', choices: ['News; local', 'Revenue'] };
  assert.deepEqual(answerFromText(question, ';'.repeat(4990) + 'unknown'), ['unknown']);
  assert.deepEqual(answerFromText(question, 'news ; LOCAL; Revenue'), ['News; local', 'Revenue']);
});

test('the directory answer offers each profile visibility once, in the same order', () => {
  const { DIRECTORY_CHOICES } = require('./registrationForm.cjs');
  const { PROFILE_VISIBILITIES } = require('./profile.cjs');
  assert.deepEqual(DIRECTORY_CHOICES.map((choice) => choice.id), PROFILE_VISIBILITIES);
});

test('staff can reword a standard question without changing its id, staff name or export column', () => {
  const result = validateRegistrationForm({
    standard: { organization: { enabled: true, required: true, label: '  Organization or school ', help: '' }, jobTitle: { enabled: false, label: 'Role' } },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.form.standard.organization, { enabled: true, required: true, label: 'Organization or school' });
  assert.deepEqual(result.form.standard.jobTitle, { enabled: false, required: false, label: 'Role' });
  const [organization] = activeQuestions(result.form);
  assert.equal(organization.id, 'organization');
  assert.equal(organization.name, 'Organization');
  assert.equal(organization.label, 'Organization or school');
  assert.deepEqual(answeredQuestions(result.form, { organization: 'Montclair State' }), [{ id: 'organization', name: 'Organization', label: 'Organization or school', help: '', kind: 'short_text', choices: [], language: 'en' }]);
  // Wording kept on a question that is off returns with it.
  assert.equal(readRegistrationForm(result.form).standard.jobTitle.label, 'Role');

  const bad = validateRegistrationForm({ standard: { organization: { enabled: true, label: 5, help: 'x'.repeat(301), colour: 'red' } } });
  assert.equal(bad.ok, false);
  // A consent question can be reworded too; each answer keeps the words it was given under.
  assert.equal(validateRegistrationForm({ standard: { photoConsent: { enabled: true, label: 'May we film you?' } } }).ok, true);
  for (const field of ['standard.organization.label:', 'standard.organization.help:', 'standard.organization.colour:']) {
    assert.ok(bad.errors.some((error) => error.startsWith(field)), field);
  }
});

test('a save keeps the earlier question for an answer the attendee did not change, selections in any order', () => {
  const earlier = [
    { id: 'q_topics', name: 'Topics', label: 'Topics', help: 'Pick any.', kind: 'many_choices', choices: ['AI', 'Maps'] },
    { id: 'organization', name: 'Organization', label: 'Organization', help: '', kind: 'short_text', choices: [] },
  ];
  const current = [
    { id: 'q_topics', name: 'Subjects', label: 'Subjects', help: 'Pick up to two.', kind: 'many_choices', choices: ['Maps', 'AI'] },
    { id: 'organization', name: 'Organization', label: 'Organization or school', help: '', kind: 'short_text', choices: [] },
  ];
  const previous = { answers: { q_topics: ['AI', 'Maps'], organization: 'Example News' }, questions: earlier };
  const kept = keepAnsweredQuestions(current, previous, { q_topics: ['Maps', 'AI'], organization: 'Example Times' });
  assert.equal(kept[0], earlier[0]);
  assert.equal(kept[1], current[1]);
  assert.deepEqual(keepAnsweredQuestions(current, null, previous.answers), current);
});

test('a saved record keeps answers to removed questions; questions still asked take the new answers (issue 1845)', () => {
  const form = { standard: { organization: { enabled: true } }, custom: [] };
  const previous = {
    answers: { organization: 'Example News', q_gone: 'Yes please', q_unsnapped: 'Old' },
    questions: [{ id: 'q_gone', name: 'Gone', label: 'Gone', help: '', kind: 'short_text', choices: [] }],
  };
  const record = savedAnswerRecord(form, previous, {});
  // Organization is still asked and was left blank, so its old answer goes.
  assert.deepEqual(record.answers, { q_gone: 'Yes please', q_unsnapped: 'Old' });
  // An answer saved without a snapshot keeps having none.
  assert.deepEqual(record.questions, [previous.questions[0]]);
  assert.deepEqual(savedAnswerRecord(form, null, { organization: 'Example Times' }).answers, { organization: 'Example Times' });
});

test('an old snapshot without saved wording reads with the words it had, and says when help was not recorded', () => {
  const photo = activeQuestions({ standard: { photoConsent: { enabled: true } } })[0];
  assert.deepEqual(askedWording(photo, { id: 'photoConsent', name: 'Photo consent', kind: 'yes_no', choices: [] }),
    { label: 'May the organizers photograph you and use the photos?', help: '', labelRecorded: true, helpRecorded: true });
  const custom = { id: 'q_rules', label: 'I accept the new rules', help: 'Version 2.', standard: false };
  assert.deepEqual(askedWording(custom, { id: 'q_rules', name: 'I accept the rules', kind: 'yes_no', choices: [] }),
    { label: 'I accept the rules', help: '', labelRecorded: true, helpRecorded: false });
  assert.deepEqual(askedWording(custom, { id: 'q_rules', name: 'I accept the rules', label: 'I accept the rules', help: '', kind: 'yes_no', choices: [] }),
    { label: 'I accept the rules', help: '', labelRecorded: true, helpRecorded: true });
});

test('an answer saved without a snapshot reads as not recorded, and keeps no snapshot until the attendee changes it (issue 1519)', () => {
  const custom = { id: 'q_rules', label: 'I accept the new rules', help: 'Version 2.', standard: false };
  assert.deepEqual(askedWording(custom, undefined, true), { label: '', help: '', labelRecorded: false, helpRecorded: false });
  assert.deepEqual(askedWording(custom, undefined), { label: 'I accept the new rules', help: 'Version 2.', labelRecorded: true, helpRecorded: true });
  const current = [
    { id: 'q_rules', name: 'Rules', label: 'I accept the new rules', help: 'Version 2.', kind: 'yes_no', choices: [] },
    { id: 'organization', name: 'Organization', label: 'Organization', help: '', kind: 'short_text', choices: [] },
  ];
  const previous = { answers: { q_rules: true, organization: 'Example News' } };
  assert.deepEqual(keepAnsweredQuestions(current, previous, { q_rules: true, organization: 'Example Times' }), [current[1]]);
  assert.deepEqual(keepAnsweredQuestions(current, previous, { q_rules: false, organization: 'Example News' }), [current[0]]);
  assert.deepEqual(keepAnsweredQuestions(current, previous, { q_rules: true, organization: 'Example News' }, ['q_rules']), [current[0]]);
});

test('help text turns [words](https://address) into a link and leaves anything else as written, never blocking a save', () => {
  assert.deepEqual(helpTextParts('Read the [Code of Conduct](https://example.org/coc) first.'), [
    { text: 'Read the ' }, { text: 'Code of Conduct', href: 'https://example.org/coc' }, { text: ' first.' },
  ]);
  assert.deepEqual(helpTextParts('[Rules](javascript:alert(1)) and [x](data:text/html,hi)'), [{ text: '[Rules](javascript:alert(1)) and [x](data:text/html,hi)' }]);
  assert.deepEqual(helpTextParts('No link here.'), [{ text: 'No link here.' }]);
  assert.deepEqual(helpTextParts(''), []);

  assert.deepEqual(helpTextParts('[Policy](https://en.wikipedia.org/wiki/Code_of_conduct_(business)).'), [
    { text: 'Policy', href: 'https://en.wikipedia.org/wiki/Code_of_conduct_(business)' }, { text: '.' },
  ]);
  // A non-web address never blocks a save; it reads as written.
  assert.equal(validateRegistrationForm({ custom: [{ id: 'q_conduct', kind: 'yes_no', label: 'I agree', help: 'Ask [staff](mailto:help@example.org)' }] }).ok, true);
  // A stored question is never dropped for its help text; attendees read it as written.
  assert.equal(readRegistrationForm({ custom: [{ id: 'q_conduct', kind: 'yes_no', label: 'I agree', help: 'See [rules](ftp://example.org)' }] }).custom.length, 1);
});

test('one order mixes standard and custom questions, and the default order stores nothing', () => {
  const conduct = { id: 'q_conduct', kind: 'yes_no', label: 'I agree to the Code of Conduct', required: true };
  const standard = { organization: { enabled: true }, jobTitle: { enabled: true } };
  const result = validateRegistrationForm({ standard, custom: [conduct], order: ['q_conduct', 'jobTitle'] });
  assert.equal(result.ok, true);
  assert.deepEqual(activeQuestions(result.form).map((question) => question.id), ['q_conduct', 'jobTitle', 'organization']);
  assert.deepEqual(result.form.order.slice(0, 3), ['q_conduct', 'jobTitle', 'organization']);

  const unchanged = validateRegistrationForm({ standard, custom: [conduct], order: questionOrder(readRegistrationForm({ standard, custom: [conduct] })) });
  assert.deepEqual(unchanged.form.order, []);
  assert.deepEqual(activeQuestions(unchanged.form).map((question) => question.id), ['organization', 'jobTitle', 'q_conduct']);

  const bad = validateRegistrationForm({ standard, custom: [conduct], order: ['q_gone', 'jobTitle', 'jobTitle'] });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.includes('order: q_gone is not a question on this form'));
  assert.ok(bad.errors.includes('order: jobTitle is listed twice'));

  // An incomplete question in the order gets its own error only (issue 1526).
  const incomplete = validateRegistrationForm({ standard, custom: [{ ...conduct, label: '' }], order: ['q_conduct', 'jobTitle'] });
  assert.equal(incomplete.ok, false);
  assert.deepEqual(incomplete.errors.filter((error) => error.startsWith('order:')), []);
  assert.ok(incomplete.errors.some((error) => error.startsWith('custom.0.label')));

  // A stored order naming a removed question still reads; a new question follows the rest.
  const read = readRegistrationForm({ standard, custom: [conduct], order: ['q_gone', 'jobTitle', 7] });
  assert.deepEqual(activeQuestions(read).map((question) => question.id), ['jobTitle', 'organization', 'q_conduct']);
});

test('a reworded consent question is asked again, and a new answer to it records the new words (issue 1520)', () => {
  const before = validateRegistrationForm({ standard: { photoConsent: { enabled: true }, organization: { enabled: true } } }).form;
  const after = validateRegistrationForm({ standard: { photoConsent: { enabled: true, label: 'May we film you?' }, organization: { enabled: true, label: 'Organization or school' } } }).form;
  const answers = { photoConsent: true, organization: 'Example News' };
  const record = { answers, questions: answeredQuestions(before, answers) };
  // Only the consent question is asked again; a reworded text question is not.
  assert.deepEqual(rewordedConsent(after, record), ['photoConsent']);
  assert.deepEqual(rewordedConsent(before, record), []);
  // A consent answer saved without a snapshot has unknown wording, so it is asked again too (issue 1519).
  assert.deepEqual(rewordedConsent(before, { answers }), ['photoConsent']);
  const current = answeredQuestions(after, answers);
  const kept = keepAnsweredQuestions(current, record, answers);
  assert.equal(kept.find((q) => q.id === 'photoConsent').label, record.questions.find((q) => q.id === 'photoConsent').label);
  const again = keepAnsweredQuestions(current, record, answers, ['photoConsent']);
  assert.equal(again.find((q) => q.id === 'photoConsent').label, 'May we film you?');
  assert.equal(again.find((q) => q.id === 'organization'), record.questions.find((q) => q.id === 'organization'));
});

test('an answer given in Spanish keeps the Spanish words and the language it saw (issue 2216)', () => {
  const form = validateRegistrationForm({ standard: { photoConsent: { enabled: true }, directoryListing: { enabled: true }, jobTitle: { enabled: true, label: 'Role' } } }).form;
  const answers = { photoConsent: true, directoryListing: 'private', jobTitle: 'Editor' };
  const shown = answeredQuestions(form, answers, 'es');
  const byId = Object.fromEntries(shown.map((question) => [question.id, question]));
  assert.equal(byId.photoConsent.label, '¿Autorizas a los organizadores a tomarte fotos y a usarlas?');
  assert.equal(byId.directoryListing.label, 'Directorio de asistentes');
  assert.equal(byId.directoryListing.help, 'Puedes cambiarlo más adelante en tu perfil.');
  assert.deepEqual(byId.directoryListing.choices, ['Sí, quiero aparecer en el directorio público de asistentes', 'Quiero aparecer solo para otros asistentes', 'No quiero aparecer']);
  // Words that staff wrote stay as written.
  assert.equal(byId.jobTitle.label, 'Role');
  assert.ok(shown.every((question) => question.language === 'es'));
  assert.ok(answeredQuestions(form, answers).every((question) => question.language === 'en'));
});

test('reading the form in the other language never asks for a consent again (issue 2216)', () => {
  const form = validateRegistrationForm({ standard: { photoConsent: { enabled: true }, directoryListing: { enabled: true } } }).form;
  const answers = { photoConsent: true, directoryListing: 'attendees_only' };
  const spanish = { answers, questions: answeredQuestions(form, answers, 'es') };
  const english = { answers, questions: answeredQuestions(form, answers, 'en') };
  assert.deepEqual(rewordedConsent(form, spanish), []);
  assert.deepEqual(rewordedConsent(form, english), []);
  // An unchanged answer saved again from a page in the other language keeps the words it was given under.
  const again = savedAnswerRecord(form, spanish, answers, [], 'en');
  assert.deepEqual(again.questions, spanish.questions);
  // A real rewording still asks again, in either language.
  const reworded = validateRegistrationForm({ standard: { photoConsent: { enabled: true, label: 'May we film you?' }, directoryListing: { enabled: true } } }).form;
  assert.deepEqual(rewordedConsent(reworded, spanish), ['photoConsent']);
  assert.deepEqual(rewordedConsent(reworded, english), ['photoConsent']);
});

test('earlier answers keep only the questions and the choices the form still offers', () => {
  const form = validateRegistrationForm({ standard: { organization: { enabled: true } }, custom: [
    { id: 'q_works', kind: 'many_choices', label: 'Workshops', choices: ['Audio', 'Video'] },
    { id: 'q_track', kind: 'one_choice', label: 'Track', choices: ['Data', 'Design'] },
  ] }).form;
  assert.deepEqual(offeredAnswers({ organization: 'Example News', jobTitle: 'Editor', q_works: ['Audio', 'Film'], q_track: 'Maps' }, form), {
    answers: { organization: 'Example News', q_works: ['Audio'] }, withdrawn: ['q_works', 'q_track'],
  });
  const current = { q_works: ['Video'], q_track: 'Data' };
  assert.deepEqual(offeredAnswers(current, form), { answers: current, withdrawn: [] });
  assert.deepEqual(offeredAnswers(null, form), { answers: {}, withdrawn: [] });
});

test('a record answers the form once it passes the check and its holder was asked the photo and directory questions', () => {
  const holder = { uid: 'ada', email: 'Ada@example.test' };
  const form = { standard: { organization: { enabled: true, required: true }, photoConsent: { enabled: true } } };
  const answers = { organization: 'Example News' };
  assert.equal(registrationAnswered(null, form, holder), false);
  assert.equal(registrationAnswered({ answers: { photoConsent: true }, answerRevision: 2 }, form, holder), false);
  assert.equal(registrationAnswered({ answers, answerRevision: 1, updatedBy: 'staff@example.test' }, form, holder), false);
  // The list of what the holder was asked decides, whoever saved last.
  assert.equal(registrationAnswered({ answers, holderAsked: ['photoConsent'], updatedBy: 'staff@example.test' }, form, holder), true);
  assert.equal(registrationAnswered({ answers, holderAsked: [], updatedBy: 'ada@example.test' }, form, holder), false);
  // Without the list, only a last save by the holder shows that they were asked.
  for (const [updatedBy, answered] of [['checkout', false], ['import', false], ['staff@example.test', false], ['ada@example.test', true], ['ada', true]]) {
    assert.equal(registrationAnswered({ answers, updatedBy }, form, holder), answered, updatedBy);
  }
  assert.equal(registrationAnswered({ answers, updatedBy: 'checkout' }, { standard: { organization: { enabled: true } } }, holder), true);
  // Answers to other questions, or a choice that is gone, do not reopen a ticket.
  const custom = [{ id: 'q_works', kind: 'many_choices', label: 'Workshops', choices: ['Audio', 'Video'] }];
  assert.equal(registrationAnswered({ answers: { ...answers, jobTitle: 'Editor', q_works: ['Film'] }, holderAsked: ['photoConsent'] }, { ...form, custom }, holder), true);
});

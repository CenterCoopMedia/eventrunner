'use strict';

const { normalizeEmail } = require('./email.cjs');
const { safeUrlHref } = require('./urlSafety.cjs');

/**
 * The attendee registration questions (ADR 0008 §4). One module, used by
 * the browser, the save endpoint, checkout and the import, so every surface
 * accepts the same form and the same answers.
 *
 * The form lives in `config/registration_form`:
 *
 *   { standard: { [id]: { enabled, required, label?, help? } }, custom: [question], order: [id], revision }
 *
 * STANDARD questions are fixed in shape; an operator turns each one on or
 * off, makes it required or optional, and may reword what attendees read
 * (`label`, `help`). The id and the staff `name` never change, so stored
 * answers and export columns keep their meaning. Each stored answer keeps
 * the words it was given under (`keepAnsweredQuestions`), consent included. CUSTOM questions (at
 * most 10) are written by the operator. Answers are keyed by question id.
 *
 * ORDER lists question ids, standard and custom mixed, in the order
 * attendees see them. A question it leaves out follows in the default
 * order: standard questions first, then custom ones. An empty list is the
 * default order, and a save that matches the default stores an empty list.
 *
 * Every error is `field: reason`, the shape the admin forms split on.
 */

const MAX_CUSTOM_QUESTIONS = 10;
const MAX_CHOICES = 20;
const LIMITS = Object.freeze({ label: 200, help: 300, choice: 100, shortText: 200, longText: 1000, other: 200, phone: 80 });

const DIETARY_CHOICES = Object.freeze([
  'Vegetarian', 'Vegan', 'Halal', 'Kosher', 'Gluten-free', 'Dairy-free', 'Nut allergy', 'Other',
]);

/** The account's directory setting (shared/profile `profileVisibility`), as an answer. */
const DIRECTORY_CHOICES = Object.freeze([
  { id: 'public', label: 'Yes, list me in the public attendee directory' },
  { id: 'attendees_only', label: 'List me only for other attendees' },
  { id: 'private', label: 'Do not list me' },
]);

/**
 * The standard set, in the order an attendee sees it. `name` is the short
 * name staff see in the editor and the export; `label` is the attendee's
 * wording. `sensitive` answers (phone, dietary, access) are shown to staff for
 * planning and never published.
 */
const STANDARD_QUESTIONS = Object.freeze([
  { id: 'organization', name: 'Organization', kind: 'short_text', label: 'Organization' },
  { id: 'jobTitle', name: 'Job title', kind: 'short_text', label: 'Job title' },
  { id: 'phone', name: 'Phone number', kind: 'phone', label: 'Phone number', help: 'Private to event staff. Include the country code for an international number.', sensitive: true },
  { id: 'dietary', name: 'Dietary needs', kind: 'dietary', label: 'Dietary needs', help: 'Choose any that apply. Choose Other to describe something else.', sensitive: true },
  { id: 'accessNeeds', name: 'Access needs', kind: 'long_text', label: 'Access needs', help: 'Anything the organizers should arrange so you can take part.', sensitive: true },
  { id: 'photoConsent', name: 'Photo consent', kind: 'yes_no', label: 'May the organizers photograph you and use the photos?' },
  { id: 'directoryListing', name: 'Attendee directory', kind: 'directory', label: 'Attendee directory', help: 'You can change this later on your profile.' },
]);
const STANDARD_IDS = Object.freeze(STANDARD_QUESTIONS.map((question) => question.id));

/** Only the signed-in ticket holder may answer these: being photographed and being listed are their own consent. */
const HOLDER_QUESTIONS = Object.freeze(['photoConsent', 'directoryListing']);

// The Spanish of each standard question's own words. Wording that staff wrote
// stays as written. The photo and directory words are consents; their Spanish
// was approved for #2216, and an answer keeps the words and language it saw.
const STANDARD_SPANISH = Object.freeze({
  organization: { Organization: 'Organización' },
  jobTitle: { 'Job title': 'Cargo' },
  phone: {
    'Phone number': 'Número de teléfono',
    'Private to event staff. Include the country code for an international number.': 'Solo lo ve el equipo del evento. Incluye el código de país si el número es internacional.',
  },
  dietary: {
    'Dietary needs': 'Necesidades alimentarias',
    'Choose any that apply. Choose Other to describe something else.': 'Elige todas las que correspondan. Elige Otra para describir algo más.',
  },
  accessNeeds: {
    'Access needs': 'Necesidades de accesibilidad',
    'Anything the organizers should arrange so you can take part.': 'Lo que los organizadores deban preparar para que puedas participar.',
  },
  photoConsent: {
    'May the organizers photograph you and use the photos?': '¿Autorizas a los organizadores a tomarte fotos y a usarlas?',
  },
  directoryListing: {
    'Attendee directory': 'Directorio de asistentes',
    'You can change this later on your profile.': 'Puedes cambiarlo más adelante en tu perfil.',
  },
});
const DIRECTORY_CHOICES_SPANISH = Object.freeze({
  public: 'Sí, quiero aparecer en el directorio público de asistentes',
  attendees_only: 'Quiero aparecer solo para otros asistentes',
  private: 'No quiero aparecer',
});

/** A standard question's own words in `language`; any other words stay as written. */
function standardWords(id, words, language) {
  if (language !== 'es' || !Object.hasOwn(STANDARD_SPANISH, id)) return words;
  return Object.hasOwn(STANDARD_SPANISH[id], words) ? STANDARD_SPANISH[id][words] : words;
}

/** A question from activeQuestions as a person reading `language` ('en' or 'es') sees it. */
function questionIn(question, language) {
  if (language !== 'es' || !question?.standard) return question;
  return {
    ...question,
    label: standardWords(question.id, question.label, language),
    help: question.help ? standardWords(question.id, question.help, language) : question.help,
    choices: question.kind === 'directory' ? DIRECTORY_CHOICES.map((choice) => DIRECTORY_CHOICES_SPANISH[choice.id]) : question.choices,
  };
}

const CUSTOM_KINDS = Object.freeze(['short_text', 'long_text', 'one_choice', 'many_choices', 'yes_no']);
const CUSTOM_ID_RE = /^q_[a-z0-9]{4,24}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** A form with every standard question off and no custom questions. */
function emptyForm() {
  return {
    standard: Object.fromEntries(STANDARD_IDS.map((id) => [id, { enabled: false, required: false }])),
    custom: [],
    order: [],
    revision: 0,
  };
}

/** Every question id in attendee order: the stored order, then the rest by default. */
function questionOrder(form) {
  const ids = [...STANDARD_IDS, ...form.custom.map((question) => question.id)];
  return [...new Set([...form.order.filter((id) => ids.includes(id)), ...ids])];
}

/** The order as stored: kept only where it differs from the default. */
function storedOrder(order, customIds) {
  const ids = [...STANDARD_IDS, ...customIds];
  const full = [...new Set([...order.filter((id) => ids.includes(id)), ...ids])];
  return full.every((id, index) => id === ids[index]) ? [] : full;
}

/**
 * The stored form, read safely. A damaged entry reads as off or is
 * dropped, so a bad record never breaks registration.
 */
function readRegistrationForm(stored) {
  const form = emptyForm();
  const source = isPlainObject(stored) ? stored : {};
  if (isPlainObject(source.standard)) {
    for (const id of STANDARD_IDS) {
      const entry = source.standard[id];
      // Wording stays with a question that is off, so turning it on again keeps it.
      if (!isPlainObject(entry)) continue;
      const enabled = entry.enabled === true;
      form.standard[id] = { enabled, required: enabled && entry.required === true, ...readWording(entry) };
    }
  }
  if (Array.isArray(source.custom)) {
    const seen = new Set();
    for (const entry of source.custom.slice(0, MAX_CUSTOM_QUESTIONS)) {
      const checked = checkCustomQuestion(entry, 0);
      if (checked.question && !seen.has(checked.question.id)) {
        seen.add(checked.question.id);
        form.custom.push(checked.question);
      }
    }
  }
  if (Array.isArray(source.order)) {
    form.order = storedOrder(source.order.filter((id) => typeof id === 'string'), form.custom.map((question) => question.id));
  }
  form.revision = Number.isSafeInteger(source.revision) && source.revision >= 0 ? source.revision : 0;
  return form;
}

/**
 * Help text may hold links written as [words](https://address). A link
 * opens in a new tab. Only an http or https address becomes a link; any
 * other text reads as written, in the preview too, so staff see it. The
 * address may hold one level of parentheses, as some wiki addresses do.
 */
const HELP_LINK_RE = /\[([^[\]\n]{1,100})\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;

/** Help text as plain and link parts: `{ text }` or `{ text, href }`. */
function helpTextParts(value) {
  const source = typeof value === 'string' ? value : '';
  const parts = [];
  let at = 0;
  for (const match of source.matchAll(HELP_LINK_RE)) {
    const href = safeUrlHref(match[2]);
    if (!href) continue;
    if (match.index > at) parts.push({ text: source.slice(at, match.index) });
    parts.push({ text: match[1].trim() || href, href });
    at = match.index + match[0].length;
  }
  if (at < source.length) parts.push({ text: source.slice(at) });
  return parts;
}

/** A standard question's own wording, kept only when it is usable text. */
function readWording(entry) {
  const wording = {};
  for (const key of ['label', 'help']) {
    const value = typeof entry[key] === 'string' ? entry[key].trim() : '';
    if (value && value.length <= LIMITS[key]) wording[key] = value;
  }
  return wording;
}

function text(value, max, field, errors, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) errors.push(`${field}: required`);
    return '';
  }
  if (typeof value !== 'string') { errors.push(`${field}: must be text`); return ''; }
  const trimmed = value.trim();
  if (required && !trimmed) errors.push(`${field}: required`);
  if (trimmed.length > max) errors.push(`${field}: use at most ${max} characters`);
  return trimmed;
}

/** One custom question. @returns {{ question: object|null, errors: string[] }} */
function checkCustomQuestion(entry, index) {
  const at = `custom.${index}`;
  const errors = [];
  if (!isPlainObject(entry)) return { question: null, errors: [`${at}: must be a question`] };
  for (const key of Object.keys(entry)) {
    if (!['id', 'kind', 'label', 'help', 'choices', 'required'].includes(key)) errors.push(`${at}.${key}: is not a question field`);
  }
  const id = typeof entry.id === 'string' ? entry.id : '';
  if (!CUSTOM_ID_RE.test(id)) errors.push(`${at}.id: must look like q_ and 4-24 lower-case letters or digits`);
  const kind = CUSTOM_KINDS.includes(entry.kind) ? entry.kind : null;
  if (!kind) errors.push(`${at}.kind: choose one of ${CUSTOM_KINDS.join(', ')}`);
  const label = text(entry.label, LIMITS.label, `${at}.label`, errors, { required: true });
  const help = text(entry.help, LIMITS.help, `${at}.help`, errors);
  let choices = [];
  if (kind === 'one_choice' || kind === 'many_choices') {
    if (!Array.isArray(entry.choices)) {
      errors.push(`${at}.choices: add at least two choices`);
    } else {
      const seen = new Set();
      entry.choices.forEach((choice, n) => {
        const value = text(choice, LIMITS.choice, `${at}.choices.${n}`, errors, { required: true });
        if (!value) return;
        if (seen.has(value.toLowerCase())) errors.push(`${at}.choices.${n}: "${value}" is listed twice`);
        seen.add(value.toLowerCase());
        choices.push(value);
      });
      if (choices.length < 2) errors.push(`${at}.choices: add at least two choices`);
      if (entry.choices.length > MAX_CHOICES) errors.push(`${at}.choices: use at most ${MAX_CHOICES} choices`);
    }
  } else if (entry.choices !== undefined && !(Array.isArray(entry.choices) && entry.choices.length === 0)) {
    errors.push(`${at}.choices: only a choice question has choices`);
  }
  if (entry.required !== undefined && typeof entry.required !== 'boolean') errors.push(`${at}.required: must be true or false`);
  if (errors.length) return { question: null, errors };
  choices = choices.slice(0, MAX_CHOICES);
  return { question: { id, kind, label, help, choices, required: entry.required === true }, errors };
}

/**
 * An operator's save, checked whole. `revision` is set by the server, so a
 * payload may not carry it.
 *
 * @returns {{ ok: true, form: { standard: object, custom: object[] } } | { ok: false, errors: string[] }}
 */
function validateRegistrationForm(payload) {
  if (!isPlainObject(payload)) return { ok: false, errors: ['form: must be an object'] };
  const errors = [];
  for (const key of Object.keys(payload)) {
    if (!['standard', 'custom', 'order'].includes(key)) errors.push(`${key}: is not a form field`);
  }
  const standard = {};
  const sourceStandard = payload.standard === undefined ? {} : payload.standard;
  if (!isPlainObject(sourceStandard)) {
    errors.push('standard: must be an object');
  } else {
    for (const key of Object.keys(sourceStandard)) {
      if (!STANDARD_IDS.includes(key)) errors.push(`standard.${key}: is not a standard question`);
    }
    for (const id of STANDARD_IDS) {
      const entry = sourceStandard[id];
      if (entry === undefined) { standard[id] = { enabled: false, required: false }; continue; }
      if (!isPlainObject(entry) || typeof entry.enabled !== 'boolean' || (entry.required !== undefined && typeof entry.required !== 'boolean')) {
        errors.push(`standard.${id}: set enabled and required to true or false`);
        continue;
      }
      for (const key of Object.keys(entry)) {
        if (!['enabled', 'required', 'label', 'help'].includes(key)) errors.push(`standard.${id}.${key}: is not a question field`);
      }
      // Empty wording means the standard wording; only a change is stored.
      const label = text(entry.label, LIMITS.label, `standard.${id}.label`, errors);
      const help = text(entry.help, LIMITS.help, `standard.${id}.help`, errors);
      // A question that is off cannot be required.
      standard[id] = {
        enabled: entry.enabled,
        required: entry.enabled && entry.required === true,
        ...(label ? { label } : {}),
        ...(help ? { help } : {}),
      };
    }
  }
  const custom = [];
  const sourceCustom = payload.custom === undefined ? [] : payload.custom;
  if (!Array.isArray(sourceCustom)) {
    errors.push('custom: must be a list');
  } else {
    if (sourceCustom.length > MAX_CUSTOM_QUESTIONS) errors.push(`custom: use at most ${MAX_CUSTOM_QUESTIONS} questions`);
    const ids = new Set();
    sourceCustom.forEach((entry, index) => {
      const checked = checkCustomQuestion(entry, index);
      errors.push(...checked.errors);
      if (!checked.question) return;
      if (ids.has(checked.question.id)) errors.push(`custom.${index}.id: is used twice`);
      ids.add(checked.question.id);
      custom.push(checked.question);
    });
  }
  let order = [];
  const sourceOrder = payload.order === undefined ? [] : payload.order;
  if (!Array.isArray(sourceOrder) || sourceOrder.some((id) => typeof id !== 'string')) {
    errors.push('order: must be a list of question ids');
  } else {
    // Every submitted id counts, valid or not: a question with another error
    // already has its own message, so the order check does not add a second.
    const submitted = Array.isArray(sourceCustom) ? sourceCustom.map((entry) => entry?.id).filter((id) => typeof id === 'string') : [];
    const known = [...STANDARD_IDS, ...submitted];
    const seen = new Set();
    for (const id of sourceOrder) {
      if (!known.includes(id)) errors.push(`order: ${id} is not a question on this form`);
      else if (seen.has(id)) errors.push(`order: ${id} is listed twice`);
      seen.add(id);
    }
    order = storedOrder(sourceOrder, custom.map((question) => question.id));
  }
  return errors.length ? { ok: false, errors } : { ok: true, form: { standard, custom, order } };
}

/**
 * The questions an attendee sees, in the form's order (by default the
 * standard ones that are on, then the custom ones). Each has what a form needs to draw it.
 */
function activeQuestions(form) {
  const read = readRegistrationForm(form);
  const standard = STANDARD_QUESTIONS
    .filter((question) => read.standard[question.id].enabled)
    .map((question) => ({
      id: question.id,
      name: question.name,
      kind: question.kind,
      label: read.standard[question.id].label || question.label,
      help: read.standard[question.id].help || question.help || '',
      required: read.standard[question.id].required,
      sensitive: question.sensitive === true,
      choices: question.kind === 'dietary' ? [...DIETARY_CHOICES]
        : question.kind === 'directory' ? DIRECTORY_CHOICES.map((choice) => choice.label) : [],
      standard: true,
    }));
  const custom = read.custom.map((question) => ({ ...question, name: question.label, choices: [...question.choices], sensitive: false, standard: false }));
  const order = questionOrder(read);
  return [...standard, ...custom].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

/** The form as a buyer or staff may answer it for somebody else: without the questions only the holder can answer. */
function formForOthers(form) {
  const read = readRegistrationForm(form);
  const off = HOLDER_QUESTIONS.map((id) => [id, { ...read.standard[id], enabled: false, required: false }]);
  return { ...read, standard: { ...read.standard, ...Object.fromEntries(off) } };
}

function isBlank(value) {
  return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
}

/** Keep entered text and remove formatting, without guessing a country code. */
function checkPhone(value, required) {
  const entered = typeof value === 'string' ? value : (isPlainObject(value) ? value.entered : null);
  const error = 'Enter a phone number with 7 to 15 digits. You can use +, spaces, parentheses, dots and hyphens, and an extension such as x123.';
  if (typeof entered !== 'string' || entered.length > LIMITS.phone) return { error };
  if (!entered.trim()) return required ? { error: 'Answer this question.' } : { value: null };
  const text = entered.trim();
  const extension = /(?:ext\.?|x|#) *([0-9]{1,6})$/i.exec(text);
  const number = (extension ? text.slice(0, extension.index) : text).trim();
  if (!/^\+?[0-9(). \u00a0-]+$/.test(number)) return { error };
  const digits = number.replace(/[^0-9]/g, '');
  if (digits.length < 7 || digits.length > 15) return { error };
  const normalized = `${number.startsWith('+') ? '+' : ''}${digits}${extension ? `;ext=${extension[1]}` : ''}`;
  // Recompute normalized even for a saved answer; never trust a supplied copy.
  return { value: { entered, normalized } };
}

/** One answer against its question. @returns {{ value?: unknown, error?: string }} */

/**
 * The refusal of a dietary answer's "Other" description, or null when the
 * description is fine. A form puts this message at the description field,
 * not at the choices.
 *
 * @param {unknown} value a dietary answer, `{ choices, other }`
 * @returns {string | null}
 */
function dietaryOtherError(value) {
  const picked = Array.isArray(value?.choices) ? value.choices : [];
  const other = typeof value?.other === 'string' ? value.other.trim() : '';
  if (other.length > LIMITS.other) return `Use at most ${LIMITS.other} characters.`;
  if (picked.includes('Other') && !other) return 'Describe your other dietary need.';
  return null;
}
function checkAnswer(question, value) {
  if (isBlank(value) || (question.kind === 'dietary' && isPlainObject(value) && isBlank(value.choices) && isBlank(value.other))) {
    return question.required ? { error: 'Answer this question.' } : { value: null };
  }
  switch (question.kind) {
    case 'phone': return checkPhone(value, question.required);
    case 'short_text':
    case 'long_text': {
      const max = question.kind === 'short_text' ? LIMITS.shortText : LIMITS.longText;
      if (typeof value !== 'string') return { error: 'Enter text.' };
      const trimmed = value.trim();
      if (!trimmed) return question.required ? { error: 'Answer this question.' } : { value: null };
      return trimmed.length > max ? { error: `Use at most ${max} characters.` } : { value: trimmed };
    }
    case 'yes_no':
      return typeof value === 'boolean' ? { value } : { error: 'Choose yes or no.' };
    case 'one_choice':
      return question.choices.includes(value) ? { value } : { error: 'Choose one of the listed answers.' };
    case 'many_choices': {
      if (!Array.isArray(value) || value.some((choice) => !question.choices.includes(choice))) return { error: 'Choose from the listed answers.' };
      const unique = question.choices.filter((choice) => value.includes(choice));
      return unique.length ? { value: unique } : (question.required ? { error: 'Answer this question.' } : { value: null });
    }
    case 'directory': {
      const choice = DIRECTORY_CHOICES.find((entry) => entry.id === value);
      return choice ? { value: choice.id } : { error: 'Choose how you appear in the directory.' };
    }
    case 'dietary': {
      if (!isPlainObject(value)) return { error: 'Choose your dietary needs.' };
      const picked = Array.isArray(value.choices) ? value.choices : [];
      if (picked.some((choice) => !DIETARY_CHOICES.includes(choice))) return { error: 'Choose from the listed answers.' };
      const choices = DIETARY_CHOICES.filter((choice) => picked.includes(choice));
      const other = typeof value.other === 'string' ? value.other.trim() : '';
      const otherError = dietaryOtherError(value);
      if (otherError) return { error: otherError };
      if (!choices.length) return question.required ? { error: 'Answer this question.' } : { value: null };
      return { value: { choices, other: choices.includes('Other') ? other : null } };
    }
    default:
      return { error: 'This question cannot be answered.' };
  }
}

/**
 * An attendee's answers against the form. Unknown keys are refused, so an
 * answer to a removed question is never stored.
 *
 * @returns {{ ok: true, answers: Record<string, unknown> } | { ok: false, errors: Record<string, string> }}
 */
function checkAnswers(source, form) {
  const questions = activeQuestions(form);
  const errors = {};
  const answers = {};
  const given = isPlainObject(source) ? source : {};
  for (const key of Object.keys(given)) {
    if (!questions.some((question) => question.id === key)) errors[key] = 'This question is no longer asked.';
  }
  for (const question of questions) {
    const checked = checkAnswer(question, given[question.id]);
    if (checked.error) errors[question.id] = checked.error;
    else if (checked.value !== null) answers[question.id] = checked.value;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, answers };
}

/**
 * Answers given earlier, as the form can take them now: without the questions
 * it no longer asks and the choices it no longer offers. The page draws no
 * control for such a choice, so nobody could clear it there. `withdrawn`
 * lists the questions that lost a choice.
 *
 * @returns {{ answers: Record<string, unknown>, withdrawn: string[] }}
 */
function offeredAnswers(source, form) {
  const given = isPlainObject(source) ? source : {};
  const answers = {};
  const withdrawn = [];
  for (const question of activeQuestions(form)) {
    const value = given[question.id];
    if (value === undefined) continue;
    const offered = (choice) => question.choices.includes(choice);
    if (question.kind === 'many_choices' && Array.isArray(value)) {
      answers[question.id] = value.filter(offered);
      if (!value.every(offered)) withdrawn.push(question.id);
    } else if (question.kind === 'one_choice' && !isBlank(value) && !offered(value)) {
      withdrawn.push(question.id);
    } else {
      answers[question.id] = value;
    }
  }
  return { answers, withdrawn };
}

/** The questions on this form that only the holder can answer: what a save by the holder stores as `holderAsked`. */
function holderQuestionsOn(form) {
  return activeQuestions(form).map((question) => question.id).filter((id) => HOLDER_QUESTIONS.includes(id));
}

/**
 * The holder questions that were on the form when the holder last saved
 * `record`. A claim, an import or a staff correction asks the holder nothing,
 * so each of those keeps this list as it was. A record from before the list
 * has only `updatedBy`: saved last by the holder, it counts as asked.
 * `holder` is the account that holds the ticket, `{ uid, email }`.
 */
function holderAskedIn(record, holder) {
  if (Array.isArray(record?.holderAsked)) return record.holderAsked;
  const byHolder = [holder?.uid, normalizeEmail(holder?.email)].some((id) => id && id === record?.updatedBy);
  return byHolder ? [...HOLDER_QUESTIONS] : [];
}

/**
 * Whether a stored answer record still answers the form: it passes the check,
 * and each question only the holder can answer has an answer or was asked.
 */
function registrationAnswered(record, form, holder) {
  if (!record) return false;
  const { answers } = offeredAnswers(record.answers, form);
  if (!checkAnswers(answers, form).ok) return false;
  const asked = holderAskedIn(record, holder);
  return holderQuestionsOn(form).every((id) => asked.includes(id) || Object.hasOwn(answers, id));
}

/**
 * One stored answer as plain text, for the attendee record and the export.
 * `answered` is the question as the attendee saw it (the record's own copy,
 * see saveTicketAnswers); its kind reads the value, so an answer stays
 * readable after an operator changes the question.
 */
function answerText(question, value, answered = null) {
  if (value === undefined || value === null) return '';
  switch ((answered ?? question)?.kind) {
    case 'phone': return typeof value === 'string' ? value : (isPlainObject(value) && typeof value.entered === 'string' ? value.entered : '');
    case 'yes_no': return value === true ? 'Yes' : value === false ? 'No' : '';
    case 'directory': return DIRECTORY_CHOICES.find((choice) => choice.id === value)?.label ?? '';
    case 'dietary': {
      if (!isPlainObject(value) || !Array.isArray(value.choices)) return '';
      return value.choices.map((choice) => (choice === 'Other' && value.other ? `Other: ${value.other}` : choice)).join('; ');
    }
    case 'many_choices': return Array.isArray(value) ? value.join('; ') : '';
    default: return typeof value === 'string' ? value : '';
  }
}

/**
 * A CSV cell read back into an answer: the reverse of answerText, for the
 * registration import (ADR 0008 §7). Case and spacing do not matter, and
 * yes/no takes y/n and true/false. Blank is no answer (undefined). A value
 * no choice matches is kept as typed, so checkAnswers names the problem.
 */
function answerFromText(question, text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return undefined;
  const key = (value) => value.trim().toLowerCase();
  const pick = (choices, value) => choices.find((choice) => key(choice) === key(value)) ?? value.trim();
  switch (question?.kind) {
    // The staff export prefixes + numbers with a spreadsheet text marker.
    case 'phone': return raw.startsWith("'") && raw.slice(1).trimStart().startsWith('+') ? raw.slice(1).trimStart() : raw;
    case 'yes_no':
      if (['yes', 'y', 'true'].includes(key(raw))) return true;
      if (['no', 'n', 'false'].includes(key(raw))) return false;
      return raw;
    case 'directory':
      return DIRECTORY_CHOICES.find((choice) => key(choice.id) === key(raw) || key(choice.label) === key(raw))?.id ?? raw;
    case 'one_choice':
      return pick(question.choices, raw);
    case 'many_choices':
      return splitChoices(raw, question.choices);
    case 'dietary': {
      const choices = [];
      let other = '';
      const parts = raw.split(';');
      for (let index = 0; index < parts.length; index += 1) {
        const otherText = afterOther(parts[index]);
        if (otherText !== null) {
          // Other comes last in answerText, so the rest of the cell is its text.
          choices.push('Other');
          other = [otherText, ...parts.slice(index + 1)].join(';').trim();
          break;
        }
        choices.push(...splitChoices(parts[index], DIETARY_CHOICES));
      }
      return { choices, other };
    }
    default:
      return raw;
  }
}

/**
 * A ";" list read back into choices. A choice may itself contain ";", so
 * at each place the longest run of parts that names a choice wins.
 */
function splitChoices(raw, choices) {
  // Case and the spacing around each ";" do not matter.
  const key = (value) => value.split(';').map((part) => part.trim()).join(';').toLowerCase();
  const known = new Map(choices.map((choice) => [key(choice), choice]));
  // Only configured choices can consume multiple components. Work is bounded
  // by input length and the longest configured choice, never the entire tail.
  const maxParts = Math.max(1, ...choices.map((choice) => choice.split(';').length));
  const parts = raw.split(';');
  const picked = [];
  let index = 0;
  while (index < parts.length) {
    let taken = 0;
    for (let end = Math.min(parts.length, index + maxParts); end > index; end -= 1) {
      const joined = key(parts.slice(index, end).join(';'));
      if (known.has(joined)) { picked.push(known.get(joined)); taken = end - index; break; }
    }
    if (!taken) {
      const text = parts[index].trim();
      if (text) picked.push(text);
      taken = 1;
    }
    index += taken;
  }
  return picked;
}

/** The text after "Other:" (any case and spacing), or null. No regular expression: CodeQL. */
function afterOther(part) {
  const text = part.trimStart();
  if (text.slice(0, 5).toLowerCase() !== 'other') return null;
  const rest = text.slice(5).trimStart();
  return rest.startsWith(':') ? rest.slice(1).trim() : null;
}

/**
 * The questions an answer record keeps, as the attendee saw them: enough to
 * read each answer later, whatever the form becomes. `label` and `help` are
 * the words the attendee answered, in `language`, the language the page
 * showed them in; `name` stays the staff name exports use. A snapshot with no
 * `language` was saved in English.
 *
 * A save keeps the earlier snapshot for an answer the attendee did not
 * change (`keepAnsweredQuestions`), so a reworded question never relabels
 * an old answer, and a switch of language is not a new answer.
 */
function answeredQuestions(form, answers, language = 'en') {
  const shown = language === 'es' ? 'es' : 'en';
  return activeQuestions(form)
    .filter((question) => Object.prototype.hasOwnProperty.call(answers || {}, question.id))
    .map((question) => questionIn(question, shown))
    .map(({ id, name, label, help, kind, choices }) => ({ id, name, label, help, kind, choices: [...choices], language: shown }));
}

/**
 * The words an answer was given under, from its snapshot. A snapshot from
 * before wording was saved has none: a standard question then had its
 * standard words, and a custom question's name was its label, while its
 * help text was not recorded (`helpRecorded: false`).
 *
 * An answer with no snapshot at all (`answered` and no `asked`) was saved
 * before snapshots existed, so neither its label nor its help is known
 * (`labelRecorded: false`). With no answer, the current words apply.
 *
 * @returns {{ label: string, help: string, labelRecorded: boolean, helpRecorded: boolean }}
 */
function askedWording(question, asked, answered = false) {
  if (!asked) {
    return answered
      ? { label: '', help: '', labelRecorded: false, helpRecorded: false }
      : { label: question.label, help: question.help || '', labelRecorded: true, helpRecorded: true };
  }
  const standard = STANDARD_QUESTIONS.find((entry) => entry.id === question.id);
  const label = asked.label || (standard ? standard.label : asked.name);
  if (typeof asked.help === 'string') return { label, help: asked.help, labelRecorded: true, helpRecorded: true };
  return { label, help: standard ? standard.help || '' : '', labelRecorded: true, helpRecorded: Boolean(standard) };
}

/** An answer in a form that compares by meaning: selections compare as sets. */
function canonicalAnswer(value) {
  if (Array.isArray(value)) return JSON.stringify(value.map(canonicalAnswer).sort());
  if (isPlainObject(value)) return JSON.stringify(Object.keys(value).sort().map((key) => [key, canonicalAnswer(value[key])]));
  return JSON.stringify(value ?? null);
}

/**
 * The snapshots to store with a save: `current` (from answeredQuestions),
 * except that an answer the attendee did not change keeps the question it
 * was given under in `previous` (the stored record), even if staff have
 * reworded or reordered that question since. An unchanged answer saved
 * before snapshots existed keeps having none, so its wording stays not
 * recorded (#1519). An id in `reanswered` was answered again on its current
 * wording (#1520), so it takes `current`.
 */
function keepAnsweredQuestions(current, previous, answers, reanswered = []) {
  const before = new Map((Array.isArray(previous?.questions) ? previous.questions : []).map((question) => [question?.id, question]));
  const earlierAnswers = isPlainObject(previous?.answers) ? previous.answers : {};
  const again = new Set(Array.isArray(reanswered) ? reanswered : []);
  return current.flatMap((question) => {
    const unchanged = !again.has(question.id)
      && Object.prototype.hasOwnProperty.call(earlierAnswers, question.id)
      && canonicalAnswer(earlierAnswers[question.id]) === canonicalAnswer(answers?.[question.id]);
    if (!unchanged) return [question];
    const earlier = before.get(question.id);
    if (!earlier) return [];
    return [earlier.kind === question.kind ? earlier : question];
  });
}

/**
 * The answers and snapshots a save stores: `answers` (checked against the
 * current form) with their snapshots from keepAnsweredQuestions, plus each
 * answer in `previous` to a question the form no longer asks, with its
 * earlier snapshot. `language` is the language the page showed the questions in. Staff still read those as "No longer on the form", so a
 * save never drops them (#1845).
 */
function savedAnswerRecord(form, previous, answers, reanswered = [], language = 'en') {
  const asked = new Set(activeQuestions(form).map((question) => question.id));
  const earlierAnswers = isPlainObject(previous?.answers) ? previous.answers : {};
  const removed = Object.fromEntries(Object.entries(earlierAnswers).filter(([id]) => !asked.has(id)));
  const earlierQuestions = Array.isArray(previous?.questions) ? previous.questions : [];
  return {
    answers: { ...removed, ...answers },
    questions: [
      ...keepAnsweredQuestions(answeredQuestions(form, answers, language), previous, answers, reanswered),
      ...earlierQuestions.filter((question) => question && Object.prototype.hasOwnProperty.call(removed, question.id)),
    ],
  };
}

// Questions whose answer is a consent: photo consent, directory listing and
// custom yes or no questions.
const CONSENT_KINDS = Object.freeze(['yes_no', 'directory']);

/**
 * The consent questions in `record` (a stored answer record) whose wording
 * staff have changed since the attendee answered (#1520), or whose wording
 * was not recorded (#1519). The edit form asks these again, so agreeing to
 * the current words is a choice the attendee makes. Each answer is compared
 * with the current words in the language it was given in, so reading the
 * form in another language never asks for the consent again.
 */
function rewordedConsent(form, record) {
  const answers = isPlainObject(record?.answers) ? record.answers : {};
  const asked = new Map((Array.isArray(record?.questions) ? record.questions : []).map((question) => [question?.id, question]));
  return activeQuestions(form)
    .filter((question) => CONSENT_KINDS.includes(question.kind) && Object.prototype.hasOwnProperty.call(answers, question.id))
    .filter((question) => {
      const snapshot = asked.get(question.id);
      const wording = askedWording(question, snapshot, true);
      const current = questionIn(question, snapshot?.language);
      // helpRecorded is false with a label only for a snapshot with no help
      // field; every custom snapshot has one since #589.
      return !wording.labelRecorded || wording.label !== current.label || (wording.helpRecorded && wording.help !== (current.help || ''));
    })
    .map((question) => question.id);
}

/**
 * Counts for catering and access planning, from stored answer records
 * (`{ answers }`). Only the questions the form asks are counted. Access
 * needs are counted, never quoted: staff read them one by one on each
 * attendee's record.
 */
function summarizeAnswers(records, form) {
  const read = readRegistrationForm(form);
  // A refunded or cancelled ticket's answers stay on record but are not
  // planned for. A record with no status predates the field and counts.
  const list = (Array.isArray(records) ? records : [])
    .filter((record) => record?.ticketStatus === undefined || record?.ticketStatus === 'valid');
  const summary = { total: list.length };
  const answersOf = (record) => (isPlainObject(record?.answers) ? record.answers : {});
  if (read.standard.dietary.enabled) {
    const dietary = { answered: 0, choices: {}, other: [] };
    for (const record of list) {
      const value = answersOf(record).dietary;
      if (!isPlainObject(value) || !Array.isArray(value.choices) || !value.choices.length) continue;
      dietary.answered += 1;
      for (const choice of value.choices) if (DIETARY_CHOICES.includes(choice)) dietary.choices[choice] = (dietary.choices[choice] ?? 0) + 1;
      if (typeof value.other === 'string' && value.other) dietary.other.push(value.other);
    }
    summary.dietary = dietary;
  }
  if (read.standard.accessNeeds.enabled) {
    summary.accessNeeds = { answered: list.filter((record) => typeof answersOf(record).accessNeeds === 'string' && answersOf(record).accessNeeds).length };
  }
  if (read.standard.photoConsent.enabled) {
    // Counts per wording the attendee answered, so answers given under
    // different terms are never added together as one consent.
    const question = activeQuestions(read).find((entry) => entry.id === 'photoConsent');
    const groups = new Map();
    for (const record of list) {
      const value = answersOf(record).photoConsent;
      if (value !== true && value !== false) continue;
      const asked = Array.isArray(record.questions) ? record.questions.find((entry) => entry?.id === 'photoConsent') : null;
      const wording = askedWording(question, asked, true);
      const key = JSON.stringify([wording.label, wording.help, wording.labelRecorded, wording.helpRecorded]);
      if (!groups.has(key)) groups.set(key, { ...wording, yes: 0, no: 0 });
      groups.get(key)[value ? 'yes' : 'no'] += 1;
    }
    const byWording = [...groups.values()];
    summary.photoConsent = {
      yes: byWording.reduce((sum, group) => sum + group.yes, 0),
      no: byWording.reduce((sum, group) => sum + group.no, 0),
      byWording,
    };
  }
  return summary;
}

module.exports = {
  answerFromText,
  answerText,
  answeredQuestions,
  keepAnsweredQuestions,
  savedAnswerRecord,
  rewordedConsent,
  askedWording,
  summarizeAnswers,
  MAX_CUSTOM_QUESTIONS,
  MAX_CHOICES,
  LIMITS,
  DIETARY_CHOICES,
  DIRECTORY_CHOICES,
  DIRECTORY_CHOICES_SPANISH,
  STANDARD_QUESTIONS,
  standardWords,
  questionIn,
  STANDARD_IDS,
  HOLDER_QUESTIONS,
  CUSTOM_KINDS,
  emptyForm,
  readRegistrationForm,
  validateRegistrationForm,
  activeQuestions,
  questionOrder,
  helpTextParts,
  formForOthers,
  checkAnswers,
  offeredAnswers,
  holderQuestionsOn,
  holderAskedIn,
  registrationAnswered,
  dietaryOtherError,
};

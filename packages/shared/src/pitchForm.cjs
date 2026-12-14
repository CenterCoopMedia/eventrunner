'use strict';

/**
 * The session pitch form (ADR 0008 §2): its field limits, the option lists
 * staff set on the call, and the one check the browser steps and the
 * server both run. A step in the browser shows the same message the server
 * would return, so a pitch that passes every step is a pitch the server
 * stores.
 *
 * Pure. No clock, no Firestore. Messages are plain sentences for a person;
 * each is keyed by the field it belongs to, so a step can show it under that
 * field and the server can return the first one.
 */

const { isEmailAddress } = require('./email.cjs');

const LIMITS = Object.freeze({
  title: 160,
  summary: 300,
  description: 5000,
  organization: 200,
  format: 120,
  track: 120,
  name: 120,
  role: 120,
  email: 254,
  accessNeeds: 2000,
  notes: 2000,
});

const MAX_CO_PRESENTERS = 4;
const MAX_OPTIONS = 20;
const MAX_OPTION_LABEL = 80;
const MIN_LENGTH_MINUTES = 5;
const MAX_LENGTH_MINUTES = 480;

/** Audience levels, in the order the form offers them. */
const AUDIENCE_LEVELS = Object.freeze([
  Object.freeze({ id: 'everyone', label: 'Everyone' }),
  Object.freeze({ id: 'beginner', label: 'New to the topic' }),
  Object.freeze({ id: 'intermediate', label: 'Some experience' }),
  Object.freeze({ id: 'advanced', label: 'Experienced practitioners' }),
]);
const AUDIENCE_LEVEL_IDS = Object.freeze(AUDIENCE_LEVELS.map((level) => level.id));

/**
 * The pitch form's wording, in step order: each step's title and each field's
 * label and help text as the form shows them when a site has saved none
 * (every field but the consent statement).
 * A site's operators can replace any of them (formOptions.wording). The
 * stored wording holds only the replaced text, keyed `<step>Step`,
 * `<field>Label` and `<field>Help`; an empty or missing value shows the
 * default here, so a new default reaches every site that kept it.
 */
const PITCH_WORDING = Object.freeze([
  { step: 'session', title: 'Your session', fields: [
    { field: 'title', label: 'Session title', help: '' },
    { field: 'summary', label: 'One-line summary (optional)', help: 'One sentence the organizers can read at a glance.' },
    { field: 'description', label: 'Session description', help: 'Describe the topic, who it is for, what people will learn, and how you will involve them.' },
  ] },
  { step: 'format', title: 'Format', fields: [
    // With no format list the box is free text: it adds "(optional)" to the
    // label and shows an example until the site sets its own help.
    { field: 'format', label: 'Format', help: '' },
    { field: 'lengthMinutes', label: 'Length', help: '' },
    { field: 'track', label: 'Track', help: '' },
    { field: 'audienceLevel', label: 'Who is it for? (optional)', help: '' },
  ] },
  { step: 'presenters', title: 'Presenters', fields: [
    { field: 'leadName', label: 'Your name', help: '' },
    { field: 'leadRole', label: 'Your role (optional)', help: 'For example, reporter or executive director.' },
    { field: 'organization', label: 'Your organization (optional)', help: '' },
  ] },
  { step: 'access', title: 'Accessibility and notes', fields: [
    { field: 'accessNeeds', label: 'Accessibility needs (optional)', help: 'For example, a step-free stage, captions, or a seat on the panel. Only the organizers see this.' },
    { field: 'notes', label: 'Notes to the organizers (optional)', help: 'Anything else the organizers should know, such as days you cannot attend.' },
  ] },
  // The consent statement stays fixed: it says what the server stores and
  // who reads it, so a site cannot reword it.
  { step: 'review', title: 'Review and submit', fields: [] },
].map((group) => Object.freeze({ ...group, fields: Object.freeze(group.fields.map((entry) => Object.freeze(entry))) })));

/** Each wording key with its default text and its longest allowed length. */
const WORDING_DEFAULTS = Object.freeze(Object.fromEntries(PITCH_WORDING.flatMap((group) => [
  [`${group.step}Step`, { text: group.title, max: 80 }],
  ...group.fields.flatMap((entry) => [
    [`${entry.field}Label`, { text: entry.label, max: 120 }],
    [`${entry.field}Help`, { text: entry.help, max: 300 }],
  ]),
])));

/** The stored wording, made safe: known keys with text only. */
function cleanWording(source) {
  if (!isPlainObject(source)) return {};
  const wording = {};
  for (const [key, { max }] of Object.entries(WORDING_DEFAULTS)) {
    const value = typeof source[key] === 'string' ? source[key].trim() : '';
    if (value && value.length <= max) wording[key] = value;
  }
  return wording;
}

/**
 * The text the form shows for one wording key: the site's own, else the default.
 *
 * @param {{ wording?: object }} options what readPitchFormOptions returns
 * @param {string} key a WORDING_DEFAULTS key, such as `accessStep` or `notesHelp`
 */
function pitchText(options, key) {
  return options?.wording?.[key] || WORDING_DEFAULTS[key].text;
}

const DEFAULT_FORM_OPTIONS = Object.freeze({
  formats: Object.freeze([]),
  lengths: Object.freeze([]),
  tracks: Object.freeze([]),
  maxCoPresenters: MAX_CO_PRESENTERS,
  wording: Object.freeze({}),
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanLabels(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const labels = [];
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    const label = entry.trim();
    const key = label.toLowerCase();
    if (!label || label.length > MAX_OPTION_LABEL || seen.has(key)) continue;
    seen.add(key);
    labels.push(label);
  }
  return labels.slice(0, MAX_OPTIONS);
}

function cleanLengths(list) {
  if (!Array.isArray(list)) return [];
  const lengths = [...new Set(list.filter((value) => Number.isInteger(value)
    && value >= MIN_LENGTH_MINUTES && value <= MAX_LENGTH_MINUTES))];
  return lengths.sort((a, b) => a - b).slice(0, MAX_OPTIONS);
}

/**
 * The option lists a stored config/pitch_call carries, made safe to show.
 * A missing or damaged value reads as no list, so the field is not shown.
 *
 * @param {object|null|undefined} call the config/pitch_call document
 * @returns {{ formats: string[], lengths: number[], tracks: string[], maxCoPresenters: number, wording: Object<string, string> }}
 */
function readPitchFormOptions(call) {
  const source = isPlainObject(call?.formOptions) ? call.formOptions : {};
  const max = source.maxCoPresenters;
  return {
    formats: cleanLabels(source.formats),
    lengths: cleanLengths(source.lengths),
    tracks: cleanLabels(source.tracks),
    maxCoPresenters: Number.isInteger(max) && max >= 0 && max <= MAX_CO_PRESENTERS ? max : MAX_CO_PRESENTERS,
    wording: cleanWording(source.wording),
  };
}

/**
 * Check the option lists an operator saves. Refuses by name rather than
 * dropping, so a typo in an admin form is shown, not lost.
 *
 * @param {unknown} input
 * @returns {{ ok: true, options: object } | { ok: false, errors: string[] }}
 */
function validatePitchFormOptions(input) {
  const errors = [];
  if (!isPlainObject(input)) return { ok: false, errors: ['formOptions: must be an object.'] };
  for (const key of Object.keys(input)) {
    if (!['formats', 'lengths', 'tracks', 'maxCoPresenters', 'wording'].includes(key)) {
      errors.push(`${key}: unknown form option.`);
    }
  }
  for (const key of ['formats', 'tracks']) {
    const list = input[key] ?? [];
    if (!Array.isArray(list)) { errors.push(`${key}: must be a list.`); continue; }
    if (list.length > MAX_OPTIONS) errors.push(`${key}: at most ${MAX_OPTIONS} choices.`);
    const seen = new Set();
    for (const entry of list) {
      const label = typeof entry === 'string' ? entry.trim() : '';
      if (!label) errors.push(`${key}: each choice needs a name.`);
      else if (label.length > MAX_OPTION_LABEL) errors.push(`${key}: "${label.slice(0, 20)}…" is longer than ${MAX_OPTION_LABEL} characters.`);
      else if (seen.has(label.toLowerCase())) errors.push(`${key}: "${label}" is listed twice.`);
      seen.add(label.toLowerCase());
    }
  }
  const lengths = input.lengths ?? [];
  if (!Array.isArray(lengths)) errors.push('lengths: must be a list.');
  else {
    if (lengths.length > MAX_OPTIONS) errors.push(`lengths: at most ${MAX_OPTIONS} choices.`);
    for (const value of lengths) {
      if (!Number.isInteger(value) || value < MIN_LENGTH_MINUTES || value > MAX_LENGTH_MINUTES) {
        errors.push(`lengths: each length is a whole number of minutes from ${MIN_LENGTH_MINUTES} to ${MAX_LENGTH_MINUTES}.`);
        break;
      }
    }
    if (new Set(lengths).size !== lengths.length) errors.push('lengths: a length is listed twice.');
  }
  const max = input.maxCoPresenters ?? MAX_CO_PRESENTERS;
  if (!Number.isInteger(max) || max < 0 || max > MAX_CO_PRESENTERS) {
    errors.push(`maxCoPresenters: a whole number from 0 to ${MAX_CO_PRESENTERS}.`);
  }
  const wording = input.wording ?? {};
  if (!isPlainObject(wording)) errors.push('wording: must be an object.');
  else {
    for (const [key, value] of Object.entries(wording)) {
      const entry = WORDING_DEFAULTS[key];
      if (!entry) errors.push(`wording: ${key} is not a wording of this form.`);
      else if (typeof value !== 'string') errors.push(`wording: ${key} must be text.`);
      else if (value.trim().length > entry.max) errors.push(`wording: ${key} is longer than ${entry.max} characters.`);
    }
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    options: {
      formats: (input.formats ?? []).map((label) => label.trim()),
      lengths: [...lengths].sort((a, b) => a - b),
      tracks: (input.tracks ?? []).map((label) => label.trim()),
      maxCoPresenters: max,
      wording: cleanWording(wording),
    },
  };
}

function text(source, field) {
  const raw = source[field];
  if (raw === undefined || raw === null) return { value: '' };
  if (typeof raw !== 'string') return { error: 'must be text' };
  return { value: raw.trim() };
}

/**
 * The fields of each step, in step order. A step checks only its own.
 */
const STEP_FIELDS = Object.freeze({
  session: Object.freeze(['title', 'summary', 'description']),
  format: Object.freeze(['format', 'lengthMinutes', 'track', 'audienceLevel']),
  presenters: Object.freeze(['leadName', 'organization', 'leadRole', 'presenters']),
  access: Object.freeze(['accessNeeds', 'notes']),
  review: Object.freeze(['consent']),
});

const REQUIRED_MESSAGES = Object.freeze({
  title: 'Enter a session title.',
  description: 'Describe your session idea.',
  leadName: 'Enter your name.',
});

/**
 * Check a pitch, or the part of it one step holds.
 *
 * Title, description, the lead presenter's name and consent are required.
 * Everything else is optional. A choice field must name one of the staff's
 * choices when staff set a list; with no list, `format` stays free text so
 * a call that sets no formats keeps the old behaviour and `lengthMinutes`
 * and `track` stay empty.
 *
 * @param {object} source the answers
 * @param {{ options: object, submitterEmail?: string|null, fields?: string[] }} context
 *   `fields` limits the check to one step's fields.
 * @returns {{ ok: boolean, errors: Record<string, string>, pitch: object }}
 *   `errors` is keyed by field; for a co-presenter, `presenters.<index>.<field>`.
 */
function checkPitch(source, { options, submitterEmail = null, fields = null } = {}) {
  const input = isPlainObject(source) ? source : {};
  const opts = options ?? DEFAULT_FORM_OPTIONS;
  const wanted = (field) => !fields || fields.includes(field);
  const errors = {};
  const pitch = {};

  for (const field of ['title', 'summary', 'description', 'organization', 'accessNeeds', 'notes']) {
    const read = text(input, field);
    if (read.error) { if (wanted(field)) errors[field] = `${field}: ${read.error}.`; continue; }
    pitch[field] = read.value || null;
    if (!wanted(field)) continue;
    if (!read.value && REQUIRED_MESSAGES[field]) errors[field] = REQUIRED_MESSAGES[field];
    else if (read.value.length > LIMITS[field]) errors[field] = `Use at most ${LIMITS[field]} characters.`;
  }

  const leadName = text(input, 'leadName');
  pitch.leadName = leadName.value || null;
  const leadRole = text(input, 'leadRole');
  pitch.leadRole = leadRole.value || null;
  if (wanted('leadName')) {
    if (leadName.error) errors.leadName = `leadName: ${leadName.error}.`;
    else if (!leadName.value) errors.leadName = REQUIRED_MESSAGES.leadName;
    else if (leadName.value.length > LIMITS.name) errors.leadName = `Use at most ${LIMITS.name} characters.`;
  }
  if (wanted('leadRole') && (leadRole.error || leadRole.value.length > LIMITS.role)) {
    errors.leadRole = leadRole.error ? `leadRole: ${leadRole.error}.` : `Use at most ${LIMITS.role} characters.`;
  }

  const format = text(input, 'format');
  pitch.format = format.value || null;
  if (wanted('format')) {
    if (format.error) errors.format = `format: ${format.error}.`;
    else if (format.value && opts.formats.length && !opts.formats.includes(format.value)) errors.format = 'Choose one of the listed formats.';
    else if (format.value.length > LIMITS.format) errors.format = `Use at most ${LIMITS.format} characters.`;
  }

  const track = text(input, 'track');
  pitch.track = track.value || null;
  if (wanted('track') && track.value && !opts.tracks.includes(track.value)) errors.track = 'Choose one of the listed tracks.';

  const length = input.lengthMinutes;
  pitch.lengthMinutes = length === undefined || length === null || length === '' ? null : length;
  if (wanted('lengthMinutes') && pitch.lengthMinutes !== null && !opts.lengths.includes(pitch.lengthMinutes)) {
    errors.lengthMinutes = 'Choose one of the listed lengths.';
  }

  const level = input.audienceLevel;
  pitch.audienceLevel = typeof level === 'string' && level ? level : null;
  if (wanted('audienceLevel') && pitch.audienceLevel && !AUDIENCE_LEVEL_IDS.includes(pitch.audienceLevel)) {
    errors.audienceLevel = 'Choose one of the listed audience levels.';
  }

  const rawPresenters = input.presenters ?? [];
  pitch.presenters = [];
  if (!Array.isArray(rawPresenters)) {
    if (wanted('presenters')) errors.presenters = 'presenters: must be a list.';
  } else {
    if (wanted('presenters') && rawPresenters.length > opts.maxCoPresenters) {
      errors.presenters = opts.maxCoPresenters === 0
        ? 'This call takes one presenter per pitch.'
        : `Add at most ${opts.maxCoPresenters} co-presenters.`;
    }
    const seen = new Set(submitterEmail ? [String(submitterEmail).toLowerCase()] : []);
    rawPresenters.forEach((row, index) => {
      const entry = isPlainObject(row) ? row : {};
      const person = {};
      for (const field of ['name', 'email', 'organization', 'role']) {
        const read = text(entry, field);
        person[field] = read.error ? '' : read.value;
        if (!wanted('presenters')) continue;
        const key = `presenters.${index}.${field}`;
        if (read.error) errors[key] = `${field}: ${read.error}.`;
        else if (read.value.length > LIMITS[field]) errors[key] = `Use at most ${LIMITS[field]} characters.`;
      }
      person.email = person.email.toLowerCase();
      if (wanted('presenters')) {
        if (!person.name) errors[`presenters.${index}.name`] = 'Enter the co-presenter’s name.';
        if (!person.email) errors[`presenters.${index}.email`] = 'Enter the co-presenter’s email address.';
        else if (!isEmailAddress(person.email)) errors[`presenters.${index}.email`] = 'Enter an email address like name@example.org.';
        else if (seen.has(person.email)) errors[`presenters.${index}.email`] = 'This address is already on the pitch.';
      }
      seen.add(person.email);
      pitch.presenters.push({
        name: person.name,
        email: person.email,
        organization: person.organization || null,
        role: person.role || null,
      });
    });
  }

  pitch.consent = input.consent === true;
  if (wanted('consent') && !pitch.consent) errors.consent = 'Agree to organizer review before submitting.';

  return { ok: Object.keys(errors).length === 0, errors, pitch };
}

/**
 * The stored presenter list: the lead first, from the account and the
 * Presenters step, then each co-presenter.
 *
 * @param {object} pitch a checked pitch
 * @param {string} email the submitter's verified email
 */
function presenterList(pitch, email) {
  return [
    {
      name: pitch.leadName,
      email,
      organization: pitch.organization ?? null,
      role: pitch.leadRole ?? null,
      lead: true,
    },
    ...pitch.presenters.map((person) => ({ ...person, lead: false })),
  ];
}

/**
 * A pitch stored before presenters existed reads as one lead presenter, the
 * submitter, so every reader of a pitch can use one shape.
 *
 * @param {object} stored a session_pitches document
 */
function readPresenters(stored) {
  if (Array.isArray(stored?.presenters) && stored.presenters.length) return stored.presenters;
  return [{
    name: null,
    email: typeof stored?.email === 'string' ? stored.email : null,
    organization: stored?.organization ?? null,
    role: null,
    lead: true,
  }];
}

/**
 * The people an accepted pitch becomes speakers for (ADR 0008 §3): the
 * stored presenters, lead first, with a repeated address kept once. The
 * convert dialog and convertSessionPitch both use this, so the names staff
 * confirm line up with the speakers the server makes.
 */
function speakerCandidates(stored) {
  const seen = new Set();
  return readPresenters(stored).filter((presenter) => {
    const email = typeof presenter?.email === 'string' ? presenter.email.toLowerCase() : '';
    if (!email) return true;
    if (seen.has(email)) return false;
    seen.add(email);
    return true;
  });
}

/** The stepper fields an import may carry beside the seven legacy columns. */
const IMPORT_FIELDS = Object.freeze([
  'summary', 'lengthMinutes', 'track', 'audienceLevel', 'leadName', 'leadRole', 'accessNeeds', 'notes',
]);
const PRESENTER_COLUMN_RE = /^presenter_([1-4])_(name|email|organization|role)$/;

/** `presenter_1_name` … `presenter_4_role`, in column order. */
const PRESENTER_COLUMNS = Object.freeze([1, 2, 3, 4].flatMap((n) => ['name', 'email', 'organization', 'role'].map((f) => `presenter_${n}_${f}`)));

function readLevel(value) {
  const text = String(value).trim().toLowerCase();
  if (!text) return null;
  const level = AUDIENCE_LEVELS.find((entry) => entry.id === text || entry.label.toLowerCase() === text);
  return level ? level.id : value;
}

/**
 * The stepper fields of an imported CSV row,
 * ADR 0008 §2. Only the fields the row carries come back, so a file with the
 * legacy columns alone imports exactly as before.
 *
 * An outside form names its own choices, so a format, length or track is
 * not held to the call's lists: a length is any whole number of minutes in
 * range, and a track is any short text. An audience level may be its id or
 * its label. The lead presenter's name is optional here; an imported pitch
 * has no account to take it from.
 *
 * @param {object} source the row, with the legacy fields as well
 * @param {{ email: string }} context the row's (lead) email
 * @returns {{ ok: true, extras: object, presenterMapping?: object } | { ok: false, field: string, message: string }}
 */
function readImportedExtras(source, { email }) {
  const input = isPlainObject(source) ? source : {};
  const present = IMPORT_FIELDS.filter((field) => input[field] !== undefined && input[field] !== null);
  const presenterRows = [];
  for (const [key, value] of Object.entries(input)) {
    const match = key.match(PRESENTER_COLUMN_RE);
    if (!match || value === undefined || value === null) continue;
    const index = Number(match[1]) - 1;
    presenterRows[index] = { ...(presenterRows[index] || {}), [match[2]]: value };
  }
  const coPresenters = presenterRows.filter((row) => row && Object.values(row).some((v) => String(v).trim()));
  if (!present.length && !presenterRows.length) return { ok: true, extras: {} };

  const rawLength = input.lengthMinutes;
  const length = rawLength === undefined || rawLength === null || String(rawLength).trim() === ''
    ? null : (/^\d+$/.test(String(rawLength).trim()) ? Number(String(rawLength).trim()) : Number.NaN);
  if (Number.isNaN(length) || (length !== null && (length < MIN_LENGTH_MINUTES || length > MAX_LENGTH_MINUTES))) {
    return { ok: false, field: 'lengthMinutes', message: `lengthMinutes: a whole number of minutes from ${MIN_LENGTH_MINUTES} to ${MAX_LENGTH_MINUTES}.` };
  }
  const track = typeof input.track === 'string' ? input.track.trim() : input.track;
  if (track !== undefined && track !== null && (typeof track !== 'string' || track.length > LIMITS.track)) {
    return { ok: false, field: 'track', message: `track: at most ${LIMITS.track} characters.` };
  }
  const candidate = {
    ...input,
    title: input.title ?? 'x',
    description: input.description ?? 'x',
    lengthMinutes: length,
    track: track || null,
    audienceLevel: input.audienceLevel === undefined || input.audienceLevel === null ? null : readLevel(input.audienceLevel),
    presenters: coPresenters,
  };
  const options = { formats: [], lengths: length === null ? [] : [length], tracks: track ? [track] : [], maxCoPresenters: MAX_CO_PRESENTERS };
  const fields = ['summary', 'audienceLevel', 'leadRole', 'accessNeeds', 'notes', 'lengthMinutes', 'track', 'presenters'];
  const checked = checkPitch(candidate, { options, submitterEmail: email, fields });
  const leadName = typeof input.leadName === 'string' ? input.leadName.trim() : '';
  if (input.leadName !== undefined && input.leadName !== null && (typeof input.leadName !== 'string' || leadName.length > LIMITS.name)) {
    return { ok: false, field: 'leadName', message: `leadName: at most ${LIMITS.name} characters.` };
  }
  if (!checked.ok) {
    const [field, message] = Object.entries(checked.errors)[0];
    return { ok: false, field, message: `${field}: ${message}` };
  }
  const extras = {};
  for (const field of present) {
    if (field === 'leadName' || field === 'leadRole') continue;
    extras[field] = checked.pitch[field] ?? null;
  }
  const presenterMapping = {
    name: present.includes('leadName'),
    role: present.includes('leadRole'),
    // An empty list means the mapped columns explicitly removed all co-presenters.
    coPresenters: presenterRows.length ? coPresenters.map((row) => ({
      organization: Object.hasOwn(row, 'organization'),
      role: Object.hasOwn(row, 'role'),
    })) : null,
  };
  if (presenterMapping.name || presenterMapping.role || presenterMapping.coPresenters) {
    extras.presenters = presenterList({
      leadName: leadName || null,
      leadRole: checked.pitch.leadRole ?? null,
      organization: typeof input.organization === 'string' && input.organization.trim() ? input.organization.trim() : null,
      presenters: checked.pitch.presenters,
    }, email);
    return { ok: true, extras, presenterMapping };
  }
  return { ok: true, extras };
}

/**
 * Whether two stored values are the same, by value. Firestore does not keep
 * the order in which a map's keys were written, so a replay or a re-import
 * that compared JSON text would see a presenter list read back from the
 * database as changed. Keys are compared sorted; list order still counts.
 * null and undefined are the same (a field that is absent or empty).
 */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value === undefined ? null : value;
}

function sameValue(a, b) {
  return JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));
}

module.exports = {
  speakerCandidates,
  IMPORT_FIELDS,
  PRESENTER_COLUMNS,
  readImportedExtras,
  sameValue,
  LIMITS,
  MAX_CO_PRESENTERS,
  MAX_OPTIONS,
  MAX_OPTION_LABEL,
  MIN_LENGTH_MINUTES,
  MAX_LENGTH_MINUTES,
  AUDIENCE_LEVELS,
  AUDIENCE_LEVEL_IDS,
  DEFAULT_FORM_OPTIONS,
  PITCH_WORDING,
  WORDING_DEFAULTS,
  pitchText,
  STEP_FIELDS,
  readPitchFormOptions,
  validatePitchFormOptions,
  checkPitch,
  presenterList,
  readPresenters,
};

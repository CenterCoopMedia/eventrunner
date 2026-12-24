// The record import page's vocabulary (functions/src/imports/): the four
// record types, the fields a CSV column can be mapped to ("more" marks the
// ones most files do not have), the template each
// type downloads, and the words each preview verdict is set in.
//
// The server owns the field list. recordImport.test.js reads each
// importer's `fields` and holds this file to it, so a field cannot be added
// on one side only.

import { activeQuestions } from 'shared/registrationForm';

/** Each record type the import writes, in the order the page offers them. */
export const RECORD_IMPORT_TYPES = Object.freeze([
  {
    id: 'speakers',
    label: 'Speakers',
    noun: 'speaker',
    plural: 'speakers',
    // Speakers have no draft revision: a change to a published speaker is
    // queued for review (functions/src/imports/speakerImport.cjs).
    previewNote: 'New speakers are saved as drafts. A change to a published speaker waits for review on the Speakers page. Nothing is published and no email is sent.',
    doneNote: 'New speakers are drafts. Invite or approve them on the Speakers page. A change to a published speaker waits there for review.',
    fields: [
      { id: 'externalId', also: ['id'], label: 'Reference', more: true, header: 'external_id', example: 'SPK-001' },
      { id: 'firstName', label: 'First name', header: 'first_name', example: 'Ada' },
      { id: 'lastName', also: ['surname', 'apellido', 'apellidos'], label: 'Last name', header: 'last_name', example: 'Lovelace' },
      { id: 'name', also: ['speaker', 'speaker name', 'presenter', 'presenter name', 'nombre', 'nombre completo'], label: 'Full name', header: 'name', example: '', template: false },
      { id: 'slug', label: 'Page link', more: true, header: 'slug', example: '' },
      { id: 'email', also: ['e-mail address', 'contact email', 'speaker email', 'correo', 'correo electronico'], label: 'Email address', header: 'email', example: 'ada@example.com' },
      { id: 'organization', also: ['org', 'company', 'affiliation', 'employer', 'outlet', 'newsroom', 'organizacion'], label: 'Organization', header: 'organization', example: 'Example Newsroom' },
      { id: 'jobTitle', also: ['title', 'role', 'position', 'job', 'cargo', 'puesto'], label: 'Job title', header: 'job_title', example: 'Data editor' },
      { id: 'bio', also: ['biography', 'short bio', 'speaker bio', 'biografia'], label: 'Bio', header: 'bio', example: 'Ada edits the data desk.' },
    ],
  },
  {
    id: 'sessions',
    label: 'Sessions',
    noun: 'session',
    plural: 'sessions',
    previewNote: 'New sessions are saved as drafts. Changed sessions get a new draft. Nothing is published and no email is sent.',
    doneNote: 'The new and changed sessions are drafts. Check them, then publish them all from Unpublished changes.',
    fields: [
      { id: 'externalId', also: ['id'], label: 'Reference', more: true, header: 'external_id', example: 'SES-001' },
      { id: 'title', also: ['session', 'session title', 'session name', 'talk', 'titulo', 'sesion', 'name'], label: 'Title', required: true, header: 'title', example: 'Opening keynote' },
      { id: 'description', also: ['abstract', 'summary', 'details', 'session description', 'descripcion'], label: 'Description', header: 'description', example: 'The year in local news.' },
      { id: 'day', also: ['date', 'session date', 'dia', 'fecha'], label: 'Event day', header: 'day', example: 'Day one' },
      { id: 'startTime', also: ['time', 'start', 'starts', 'begins', 'times', 'hora', 'inicio'], label: 'Start time', header: 'start_time', example: '09:00' },
      { id: 'endTime', also: ['end', 'ends', 'finish', 'fin'], label: 'End time', header: 'end_time', example: '09:45' },
      { id: 'track', label: 'Track', header: 'track', example: '' },
      { id: 'place', also: ['hall', 'stage', 'venue', 'sala', 'lugar'], label: 'Room', header: 'place', example: '' },
      { id: 'location', more: true, label: 'Public location text', header: 'location', example: '' },
      { id: 'recordingUrl', more: true, label: 'Recording link', header: 'recording_url', example: '' },
      { id: 'materialsNotNeeded', more: true, label: 'Needs no slides or other materials (yes or no)', header: 'materials_not_needed', example: 'no' },
      { id: 'speakers', also: ['speaker', 'presenter', 'presenters', 'panelists', 'speaker names', 'ponentes', 'ponente'], label: 'Speakers', header: 'speakers', example: 'Ada Lovelace' },
      { id: 'slug', label: 'Page link (new sessions only)', more: true, header: 'session_id', example: '' },
    ],
  },
  {
    id: 'organizations',
    label: 'Organizations',
    noun: 'organization',
    plural: 'organizations',
    previewNote: 'New organizations are saved as drafts. Changed organizations get a new draft. Nothing is published and no email is sent.',
    doneNote: 'The new and changed organizations are drafts. Check them, then publish them all from Unpublished changes.',
    fields: [
      { id: 'externalId', also: ['id'], label: 'Reference', more: true, header: 'external_id', example: 'ORG-001' },
      { id: 'name', also: ['organization', 'organisation', 'sponsor', 'sponsor name', 'organization name', 'company', 'partner', 'nombre'], label: 'Name', required: true, header: 'name', example: 'Example Foundation' },
      { id: 'slug', label: 'Page address (new organizations only)', more: true, header: 'slug', example: '' },
      { id: 'tier', also: ['level', 'sponsor level', 'category', 'package', 'nivel'], label: 'Tier', header: 'tier', example: 'Presenting' },
      { id: 'url', also: ['url', 'link', 'web site', 'homepage', 'sitio web'], label: 'Website', header: 'website', example: 'https://foundation.example.org' },
      { id: 'description', also: ['about', 'summary', 'descripcion'], label: 'Description', header: 'description', example: 'Funds local reporting.' },
      { id: 'order', more: true, label: 'Order on the sponsors page', header: 'order', example: '1' },
    ],
  },
  {
    id: 'registrations',
    label: 'Registrations',
    noun: 'registration',
    plural: 'registrations',
    // Registrations make tickets, not drafts (functions/src/imports/registrationImport.cjs).
    asDrafts: false,
    previewNote: 'Each new row makes a valid ticket. Answers wait with the ticket until the attendee claims it, then belong to their account. No email is sent.',
    doneNote: 'The tickets are on the Attendees page. Each attendee claims theirs by signing in with the same email.',
    fields: [
      { id: 'externalId', label: 'Ticket reference', required: true, header: 'ticket_id', example: 'REG-001' },
      { id: 'email', label: 'Email address', required: true, header: 'email', example: 'ada@example.com' },
      { id: 'firstName', label: 'First name', header: 'first_name', example: 'Ada' },
      { id: 'lastName', label: 'Last name', header: 'last_name', example: 'Lovelace' },
      { id: 'ticketClass', label: 'Ticket type', header: 'ticket_type', example: 'Full event pass' },
    ],
  },
]);

/**
 * The registrations type with one field per question the form asks,
 * `answer:<question id>` as the server reads it. Other types, and a form
 * not loaded yet, come back unchanged.
 */
export function withAnswerFields(type, form) {
  if (type.id !== 'registrations' || !form) return type;
  // The directory listing is the attendee's own choice; the server refuses it.
  const answers = activeQuestions(form).filter((question) => question.id !== 'directoryListing').map((question) => ({
    id: `answer:${question.id}`,
    label: `Answer: ${question.name}`,
    // The question ID keeps every header unique, whatever the labels say.
    header: `answer_${question.id}`,
    example: '',
  }));
  return { ...type, fields: [...type.fields, ...answers] };
}

/** The mapping without fields the type no longer has (a question removed from the form). */
export function pruneMapping(mapping, type) {
  const ids = new Set(type.fields.map((field) => field.id));
  return Object.fromEntries(Object.entries(mapping).filter(([field]) => ids.has(field)));
}

export function importTypeById(id) {
  return RECORD_IMPORT_TYPES.find((type) => type.id === id) ?? RECORD_IMPORT_TYPES[0];
}

/** The words each verdict is set in. The tone is the second signal. */
export const VERDICT_WORDS = Object.freeze({
  create: 'New',
  update: 'Update',
  unchanged: 'No change',
  error: 'Error',
});
/** The word for an update that links a row to a record made before the import. */
export const MATCHED_WORD = 'Matches existing';

export const VERDICT_TONES = Object.freeze({
  create: 'ok',
  update: 'info',
  unchanged: 'neutral',
  error: 'error',
});

const squash = (text) => String(text ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Point each field at a header that names it: the template header, the
 * field id or the label, then the words people use for it (`also`), compared
 * without case, accents, spaces or punctuation. A header is used once.
 *
 * @param {string[]} headers
 * @param {{ fields: Array<{ id: string, label: string, header: string, also?: string[] }> }} type
 * @returns {Record<string, string>}
 */
export function guessMapping(headers, type) {
  const mapping = {};
  const used = new Set();
  const match = (field, names) => {
    if (mapping[field.id]) return;
    const hit = names.map(squash).flatMap((name) => headers.filter((header) => !used.has(header) && squash(header) === name))[0];
    if (!hit) return;
    mapping[field.id] = hit;
    used.add(hit);
  };
  for (const field of type.fields) match(field, [field.header, field.id, field.label]);
  // A split name leaves no use for a full name column, and a full name none for a last name.
  for (const field of type.fields) if (!(field.id === 'name' && mapping.firstName && mapping.lastName)) match(field, field.also ?? []);
  // "Name, Surname": beside a last name, the name column is the first name.
  if (/^(name|nombre)$/.test(squash(mapping.name ?? '')) && mapping.lastName && !mapping.firstName) {
    mapping.firstName = mapping.name;
    delete mapping.name;
  } else if (mapping.name && !mapping.firstName) delete mapping.lastName;
  return mapping;
}

/**
 * The first required mapping that is missing, as a sentence, or null.
 * The server checks the same rule and names the field the same way.
 */
export function missingMapping(mapping, type) {
  for (const field of type.fields) {
    if (field.required && !mapping[field.id]) return `Choose the column for ${field.label.toLowerCase()}.`;
  }
  if (type.id === 'speakers' && !mapping.name && !(mapping.firstName && mapping.lastName)) {
    return 'Map the first and last name columns, or a full name column.';
  }
  return null;
}

/**
 * The rows the server needs: only the mapped columns, so an unmapped
 * column (a phone number, a private note) never leaves the browser.
 *
 * @param {Array<Record<string, string>>} rows
 * @param {Record<string, string>} mapping
 * @returns {Array<Record<string, string>>}
 */
export function projectRows(rows, mapping) {
  const columns = [...new Set(Object.values(mapping).filter(Boolean))];
  return rows.map((row) => Object.fromEntries(columns.map((column) => [column, row[column] ?? ''])));
}

/** Quote a CSV cell when it needs it. */
function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * A template file: the header row and one example row.
 *
 * @param {{ fields: Array<{ header: string, example: string, template?: boolean }> }} type
 * @returns {string}
 */
export function templateCsv(type) {
  const fields = type.fields.filter((field) => field.template !== false);
  return `${fields.map((f) => csvCell(f.header)).join(',')}\n${fields.map((f) => csvCell(f.example)).join(',')}\n`;
}

/** "3 new, 1 update, 2 no change, 0 errors" for one result. */
export function summaryWords(summary) {
  const n = (key) => summary?.[key] ?? 0;
  const errors = n('error');
  return `${n('create')} new, ${n('update')} ${n('update') === 1 ? 'update' : 'updates'}, ${n('unchanged')} no change, ${errors} ${errors === 1 ? 'error' : 'errors'}`;
}

'use strict';

const { httpsUrlHref } = require('./config/values.cjs');
const { readClosesAt, isPitchCallOpen } = require('./pitchCall.cjs');

/**
 * A requested pitch call deadline (issue #476): an RFC3339 instant, or an
 * explicit null for a call with no deadline ("Open until I close it").
 * A missing, blank, or malformed value is refused, so a typo or an old
 * client that drops the field never opens a call with no end.
 *
 * @returns {{ ok: true, closesAt: string|null } | { ok: false }}
 */
function readPitchDeadline(value) {
  if (value === null) return { ok: true, closesAt: null };
  const closesAt = readClosesAt(value);
  return closesAt ? { ok: true, closesAt } : { ok: false };
}

const MAX_FORM_URL_LENGTH = 2048;

/**
 * The canonical https address of an external pitch form (for example, an
 * Airtable form), or null. Null means the site's own form takes pitches.
 * The same reader gates the operator's write and the public link, so the
 * page never links to a value the server would refuse.
 */
function readPitchFormUrl(value) {
  const href = httpsUrlHref(value);
  return href && href.length <= MAX_FORM_URL_LENGTH ? href : null;
}

/**
 * The call for sessions as a page's first paint carries it, in the form
 * isPitchCallOpen reads: `enabled`, and `closesAt` as a normalized RFC 3339
 * string or null for no deadline. A deadline the rule cannot read closes the
 * call, as it does live. `externalFormUrl` is the public form link /pitch
 * shows, or null. No other stored field is copied.
 */
function publicPitchCall(call) {
  const externalFormUrl = readPitchFormUrl(call?.externalFormUrl);
  const closed = { enabled: false, closesAt: null, externalFormUrl };
  if (!call || call.enabled !== true) return closed;
  if (call.closesAt === null) return { enabled: true, closesAt: null, externalFormUrl };
  const closesAt = readClosesAt(call.closesAt);
  return closesAt ? { enabled: true, closesAt, externalFormUrl } : closed;
}

/**
 * Pitch emails (issue #324). A receipt goes to a person who pitches through
 * this site's form. An acceptance or a decline goes only when staff send it
 * from the review queue. Operators can edit the subject and the wording of
 * each one. The wording is plain text: a blank line starts a new paragraph,
 * and {{token}} placeholders are filled when the email is sent.
 */
const PITCH_NOTICE_TEMPLATE_IDS = Object.freeze(['pitch.receipt', 'pitch.accepted', 'pitch.declined']);
const DECISION_TEMPLATE_IDS = Object.freeze({ accepted: 'pitch.accepted', declined: 'pitch.declined' });

/**
 * The review status of a pitch (`session_pitches.status`). Sites before
 * November 2026 stored a decline as `rejected`; every reader passes the stored
 * value through `pitchStatusOf`, and every write stores `declined`.
 */
const PITCH_STATUSES = Object.freeze(['new', 'in_review', 'accepted', 'declined']);
const LEGACY_PITCH_STATUSES = Object.freeze({ rejected: 'declined' });

function pitchStatusOf(status) {
  return Object.hasOwn(LEGACY_PITCH_STATUSES, status) ? LEGACY_PITCH_STATUSES[status] : status;
}

/**
 * A pitch's delivery records (`session_pitches.notices`) keyed by today's
 * slot names. The decline email's record was `notices.rejected`; a newer
 * `notices.declined` record wins. Without this a sent decline email would
 * look unsent and could go out twice.
 */
function pitchNoticesOf(notices) {
  const out = {};
  for (const [slot, record] of Object.entries(notices || {})) {
    const name = pitchStatusOf(slot);
    if (name !== slot && Object.hasOwn(notices, name)) continue;
    out[name] = record;
  }
  return out;
}
// automatic: the server sends the receipt after it stores a pitch from this
// site's form. manual: staff send each receipt from the review queue.
const RECEIPT_MODES = Object.freeze(['automatic', 'manual']);
const MAX_NOTICE_SUBJECT_LENGTH = 200;
const MAX_NOTICE_WORDING_LENGTH = 5000;
const MAX_SUBMITTER_FEEDBACK_LENGTH = 2000;

const PITCH_NOTICE_DEFAULTS = Object.freeze({
  'pitch.receipt': Object.freeze({
    subject: 'We received your session pitch for {{event_name}}',
    wording: [
      'Hello,',
      'Thank you for your session pitch for {{event_name}}. We received “{{pitch_title}}”.',
      'The organizers review each pitch. They will contact you at this address.',
    ].join('\n\n'),
  }),
  'pitch.accepted': Object.freeze({
    subject: 'Your session pitch for {{event_name}} is accepted',
    wording: [
      'Hello,',
      'The organizers accepted your session pitch “{{pitch_title}}” for {{event_name}}.',
      'They will contact you at this address about the next steps.',
    ].join('\n\n'),
  }),
  'pitch.declined': Object.freeze({
    subject: 'About your session pitch for {{event_name}}',
    wording: [
      'Hello,',
      'Thank you for your session pitch “{{pitch_title}}” for {{event_name}}.',
      'The organizers reviewed it. They cannot include it in the program.',
    ].join('\n\n'),
  }),
});

/**
 * The effective pitch email settings from the private
 * `session_pitch_settings/notices` document. A missing or malformed document
 * reads as automatic receipts and the shipped wording. A stored value that
 * is not usable text falls back to the shipped value for that field.
 */
function readPitchNoticeSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const receiptMode = RECEIPT_MODES.includes(source.receiptMode) ? source.receiptMode : 'automatic';
  const stored = source.templates && typeof source.templates === 'object' ? source.templates : {};
  const templates = {};
  for (const id of PITCH_NOTICE_TEMPLATE_IDS) {
    const entry = stored[id] && typeof stored[id] === 'object' ? stored[id] : {};
    const usable = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
    const subject = usable(entry.subject, MAX_NOTICE_SUBJECT_LENGTH) ? entry.subject : null;
    const wording = usable(entry.wording, MAX_NOTICE_WORDING_LENGTH) ? entry.wording : null;
    templates[id] = {
      subject: subject ?? PITCH_NOTICE_DEFAULTS[id].subject,
      wording: wording ?? PITCH_NOTICE_DEFAULTS[id].wording,
      custom: Boolean(subject || wording),
    };
  }
  return { receiptMode, templates };
}

// What a person agrees to when they send a pitch, in each language the form
// shows it in. The Spanish was approved for #2216. A stored consent keeps the
// words shown and their language; a later visit in the other language is the
// same consent, so the version names the agreement, not the language.
const PITCH_CONSENT_VERSION = 'session-pitch-review-v1';
const PITCH_CONSENT_WORDS = Object.freeze({
  en: 'I agree that organizers may store my pitch and sign-in email to review this proposal and contact me about it.',
  es: 'Acepto que los organizadores guarden mi propuesta y el correo con el que inicio sesión para revisar esta propuesta y comunicarse conmigo sobre ella.',
});

// The sentence under the consent checkbox. The Spanish was approved for #2216.
const PITCH_CONSENT_NOTE = Object.freeze({
  en: 'Your proposal stays private until staff explicitly create, edit, and publish event content.',
  es: 'Tu propuesta se mantiene privada hasta que el equipo organizador cree, edite y publique de forma expresa contenido del evento.',
});

// The shipped pitch emails in Spanish, approved for #2216. They go to a person
// who sent the pitch from the Spanish form, while staff keep the shipped wording.
const PITCH_NOTICE_SPANISH = Object.freeze({
  'pitch.receipt': Object.freeze({
    subject: 'Recibimos tu propuesta de sesión para {{event_name}}',
    wording: [
      'Hola:',
      'Gracias por tu propuesta de sesión para {{event_name}}. Recibimos “{{pitch_title}}”.',
      'El equipo organizador revisa cada propuesta y se comunicará contigo en esta dirección.',
    ].join('\n\n'),
  }),
  'pitch.accepted': Object.freeze({
    subject: 'Aceptamos tu propuesta de sesión para {{event_name}}',
    wording: [
      'Hola:',
      'El equipo organizador aceptó tu propuesta de sesión “{{pitch_title}}” para {{event_name}}.',
      'Se comunicará contigo en esta dirección para contarte los próximos pasos.',
    ].join('\n\n'),
  }),
  'pitch.declined': Object.freeze({
    subject: 'Sobre tu propuesta de sesión para {{event_name}}',
    wording: [
      'Hola:',
      'Gracias por tu propuesta de sesión “{{pitch_title}}” para {{event_name}}.',
      'El equipo organizador la revisó y no puede incluirla en el programa.',
    ].join('\n\n'),
  }),
});

/** The consent a pitch stores: its version, when, and the words shown in `language`. */
function pitchConsentRecord(language, at) {
  const shown = language === 'es' ? 'es' : 'en';
  return { version: PITCH_CONSENT_VERSION, at, language: shown, words: PITCH_CONSENT_WORDS[shown] };
}

module.exports = {
  readClosesAt,
  readPitchDeadline,
  isPitchCallOpen,
  readPitchFormUrl,
  publicPitchCall,
  MAX_FORM_URL_LENGTH,
  PITCH_NOTICE_TEMPLATE_IDS,
  DECISION_TEMPLATE_IDS,
  PITCH_STATUSES,
  pitchStatusOf,
  pitchNoticesOf,
  RECEIPT_MODES,
  MAX_NOTICE_SUBJECT_LENGTH,
  MAX_NOTICE_WORDING_LENGTH,
  MAX_SUBMITTER_FEEDBACK_LENGTH,
  PITCH_NOTICE_DEFAULTS,
  readPitchNoticeSettings,
  PITCH_CONSENT_VERSION,
  PITCH_CONSENT_WORDS,
  PITCH_CONSENT_NOTE,
  PITCH_NOTICE_SPANISH,
  pitchConsentRecord,
};

'use strict';

const { confirmationVersion, requireConfirmation, mergeOpenedFields } = require('../core/confirmation.cjs');

/**
 * Staff editing of one template's saved wording: the
 * `email_templates/{id}` override (ADR 0001, decision 9). Read, save, reset and
 * render, for any shipped template id. The tokens a template declares and
 * the tokens it requires stay fixed in code; only subject, html and text
 * are saved for raw templates. Speaker field editors save their plain fields;
 * the current template builds the subject and both bodies at render time.
 *
 * Save runs validateOverridePayload (templates.cjs), so an unknown token,
 * a malformed placeholder or a dropped required link is refused before
 * anything is stored. Save and reset refuse on a historical demo
 * (core/demoWrites.cjs) and write an admin_logs row.
 *
 * The speaker mail and reminder endpoints use this service.
 */

const { getDefaultTemplate, loadTemplate, validateOverridePayload } = require('./templates.cjs');
const { validateTemplateBody, resolveTemplateSource } = require('./render.cjs');
const {
  SpeakerWordingFieldsError,
  buildSpeakerWording,
  parseSpeakerWording,
  readSpeakerWordingFields,
} = require('./templates/speakerWordingFields.cjs');

const TEMPLATES = 'email_templates';
const WORDING_FIELDS = Object.freeze(['subject', 'html', 'text']);
/** Longest saved subject, html or text body, in characters. */
const MAX_WORDING_FIELD_LENGTH = 100 * 1024;

class WordingError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new WordingError(status, code, message);
}

function isoOrNull(value) {
  let ms = NaN;
  if (value && typeof value.toMillis === 'function') ms = value.toMillis();
  else if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'string') ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** The wording fields of a stored override, as a candidate payload. */
function storedWording(data) {
  const out = {};
  for (const key of WORDING_FIELDS) if (key in data) out[key] = data[key];
  return out;
}

function wordingEditor(id, source) {
  let fields;
  try {
    fields = parseSpeakerWording(id, source);
  } catch (err) {
    if (err instanceof SpeakerWordingFieldsError) return null;
    throw err;
  }
  if (fields) return { kind: 'plain', fields };
  return {
    kind: 'unsupported',
    reason: 'The saved wording changes the email structure. Use the shipped wording before you edit these fields.',
  };
}

/**
 * The shipped and the saved wording of one template, and its tokens.
 * `savedErrors` lists why saved wording fails its check; the renderer then
 * sends the shipped copy instead (render.cjs).
 */
/** The subject, html and text a stored wording doc sends. */
function wordingView(template, data) {
  const source = Object.hasOwn(data, 'fields') ? resolveTemplateSource(template, data).source : data;
  return {
    subject: typeof source.subject === 'string' ? source.subject : template.subject,
    html: typeof source.html === 'string' ? source.html : template.html,
    text: typeof source.text === 'string' ? source.text : template.text,
  };
}

async function readWording({ db, id }) {
  const { GLOBAL_TOKEN_NAMES } = require('./render.cjs');
  const template = getDefaultTemplate(id);
  const snap = await db.collection(TEMPLATES).doc(id).get();
  const data = snap.exists ? snap.data() : null;
  let saved = null;
  let savedErrors = [];
  if (data) {
    const fieldSource = Object.hasOwn(data, 'fields') ? resolveTemplateSource(template, data) : null;
    saved = {
      ...wordingView(template, data),
      updatedAt: isoOrNull(data.updatedAt),
      updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : null,
    };
    if (fieldSource) savedErrors = fieldSource.overrideErrors;
    else {
      const check = validateOverridePayload(id, storedWording(data));
      if (!check.ok) savedErrors = check.errors;
    }
  }
  return {
    id,
    confirmationVersion: confirmationVersion(snap.ref.path, data),
    shipped: { subject: template.subject, html: template.html, text: template.text },
    saved,
    savedErrors,
    editor: savedErrors.length && typeof template.buildWording === 'function'
      ? { kind: 'unsupported', reason: 'The saved wording is invalid. Use the shipped wording before editing.' }
      : wordingEditor(id, saved ?? template),
    tokens: template.tokens.filter((name) => !GLOBAL_TOKEN_NAMES.includes(name)),
    globalTokens: [...GLOBAL_TOKEN_NAMES],
    requiredTokens: [...template.requiredTokens],
  };
}

/**
 * The wording a request carries, checked as a save would check it.
 * @returns {object|null} the payload, or null when the body names no field
 */
function readDraft(id, body, { required = true } = {}) {
  const hasFields = body?.fields !== undefined;
  const hasSource = WORDING_FIELDS.some((key) => body?.[key] !== undefined);
  if (hasFields && hasSource) fail(400, 'bad-request', 'fields: Send plain fields without raw template source.');
  let payload = {};
  if (hasFields) {
    try {
      const fields = readSpeakerWordingFields(id, body.fields);
      const template = getDefaultTemplate(id);
      const fieldCheck = validateTemplateBody({ tokens: template.tokens, requiredTokens: [] }, fields);
      if (!fieldCheck.ok) fail(400, 'bad-request', fieldCheck.errors.join('; '));
      payload = buildSpeakerWording(id, fields);
    } catch (err) {
      if (err instanceof SpeakerWordingFieldsError) fail(400, 'bad-request', err.message);
      throw err;
    }
  } else {
    for (const key of WORDING_FIELDS) {
      if (body?.[key] !== undefined) payload[key] = body[key];
    }
  }
  if (!required && Object.keys(payload).length === 0) return null;
  for (const key of Object.keys(payload)) {
    if (typeof payload[key] === 'string' && payload[key].length > MAX_WORDING_FIELD_LENGTH) {
      const limit = `${MAX_WORDING_FIELD_LENGTH / 1024} KB`;
      // A form of plain fields has no html box, so its longest field is named.
      const longest = hasFields && Object.keys(body.fields).sort((a, b) => body.fields[b].length - body.fields[a].length)[0];
      fail(400, 'bad-request', longest
        ? `${longest}: Shorten this text. The whole email must be at most ${limit}.`
        : `${key}: Must be at most ${limit}.`);
    }
  }
  const check = validateOverridePayload(id, payload);
  if (!check.ok) fail(400, 'bad-request', check.errors.join('; '));
  return payload;
}

async function requireWritable(db) {
  const { checkDemoWrites } = require('../core/demoWrites.cjs');
  const policy = await checkDemoWrites({ db });
  if (!policy.ok) fail(policy.status, policy.code, policy.message);
}

/** Check, store and log new wording. @returns the readWording result */
async function saveWording({ db, id, body, actor, now = Date.now, log = console }) {
  const { logAdminAction } = require('../cms/store.cjs');
  const payload = readDraft(id, body);
  const template = getDefaultTemplate(id);
  let stored = payload;
  if (typeof template.buildWording === 'function') {
    const fields = body.fields !== undefined
      ? readSpeakerWordingFields(id, body.fields)
      : parseSpeakerWording(id, { subject: template.subject, html: template.html, text: template.text, ...payload });
    if (!fields) fail(400, 'bad-request', 'fields: Save plain wording fields without changing the email structure.');
    stored = { fields };
  }
  // The saved subject, html and text the editor opened (readWording's
  // `saved`, or `shipped` when nothing was saved). Omitted: last save wins.
  const expected = body.expected;
  if (expected !== undefined && (expected === null || typeof expected !== 'object' || Array.isArray(expected))) {
    fail(400, 'bad-request', 'expected: must be the wording as opened');
  }
  await requireWritable(db);
  const ref = db.collection(TEMPLATES).doc(id);
  // A speaker template is edited as plain fields (greeting, invitation and
  // the rest), so it merges by those fields; other templates by subject,
  // html and text.
  const speaker = typeof template.buildWording === 'function';
  const editable = (source) => (speaker
    ? (Object.hasOwn(source, 'fields') ? source.fields : parseSpeakerWording(id, wordingView(template, source)))
    : wordingView(template, source));
  let opened;
  if (expected !== undefined) {
    try {
      opened = speaker && Object.hasOwn(expected, 'fields')
        ? readSpeakerWordingFields(id, expected.fields)
        : editable(Object.fromEntries(WORDING_FIELDS.filter((key) => typeof expected[key] === 'string').map((key) => [key, expected[key]])));
    } catch (err) {
      if (!(err instanceof SpeakerWordingFieldsError)) throw err;
    }
    if (!opened) fail(400, 'bad-request', 'expected: must be the wording as opened');
  }
  // A save that sends only some of subject, html and text leaves the rest as
  // the editor opened them, not as shipped, so they merge as unchanged.
  const sentWording = () => {
    if (body.fields !== undefined) return editable(stored);
    if (!speaker) return editable({ ...opened, ...payload });
    return parseSpeakerWording(id, wordingView(template, { ...buildSpeakerWording(id, opened), ...payload })) ?? editable(stored);
  };
  await db.runTransaction(async (tx) => {
    let written = stored;
    if (opened) {
      const snap = await tx.get(ref);
      const current = snap.exists ? snap.data() : {};
      const merged = mergeOpenedFields({
        sent: sentWording(),
        expected: opened,
        stored: { ...editable(current), updatedBy: current.updatedBy, updatedAt: current.updatedAt },
        replace: true,
        ignore: ['updatedBy', 'updatedAt'],
      });
      written = speaker ? { fields: merged } : merged;
    }
    tx.set(ref, { ...written, updatedAt: new Date(now()), updatedBy: actor.email });
  });
  await logAdminAction({ db, action: 'saveEmailTemplate', docPath: `${TEMPLATES}/${id}`, actor, now, log });
  return readWording({ db, id });
}

/** Delete the saved wording, so the shipped copy applies again. */
async function resetWording({ db, id, actor, now = Date.now, log = console, expectedVersion }) {
  const { logAdminAction } = require('../cms/store.cjs');
  await requireWritable(db);
  const ref = db.collection(TEMPLATES).doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    requireConfirmation(expectedVersion, ref.path, snap.data() ?? null);
    tx.delete(ref);
  });
  await logAdminAction({ db, action: 'resetEmailTemplate', docPath: `${TEMPLATES}/${id}`, actor, now, log });
  return readWording({ db, id });
}

/**
 * Render one message as the provider would get it: the draft when there is
 * one, else the saved wording read fresh, else the shipped copy; the legal
 * footer the email core adds is added here too (send.cjs withLegalFooter).
 *
 * @returns {{ source: 'draft'|'saved'|'shipped', usedFallback: boolean,
 *   overrideErrors: string[], warnings: string[], subject: string,
 *   html: string, text: string }}
 */
/**
 * `renderWith` renders as the send does, when that differs from the plain
 * renderer: the invitation on a site that offers Spanish has both languages.
 */
async function renderWording({ db, id, draft = null, tokenValues, config, now = Date.now, renderWith = null }) {
  const { render } = require('./render.cjs');
  const { withLegalFooter } = require('./send.cjs');
  const template = getDefaultTemplate(id);
  const override = draft ?? (await loadTemplate({ db, id, now, fresh: true })).override;
  const rendered = renderWith
    ? renderWith({ render, template, override, tokenValues, config })
    : render({ template, override, tokenValues, config });
  const delivered = withLegalFooter(rendered, config);
  let source = 'shipped';
  if (override && !rendered.usedFallback) source = draft ? 'draft' : 'saved';
  return {
    source,
    usedFallback: rendered.usedFallback,
    overrideErrors: rendered.overrideErrors,
    warnings: rendered.warnings,
    subject: rendered.subject,
    html: delivered.html,
    text: delivered.text,
  };
}

module.exports = {
  WordingError,
  MAX_WORDING_FIELD_LENGTH,
  readWording,
  readDraft,
  saveWording,
  resetWording,
  renderWording,
};

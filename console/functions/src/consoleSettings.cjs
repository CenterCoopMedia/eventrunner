'use strict';

/**
 * Console settings and the agreement (ADR 0007), and the
 * settings a build uses (§5).
 *
 * `console_config/settings` = { gcpFolder, billingAccount, region, revision },
 * the values for every build. Operators edit them through saveConsoleSettings;
 * the browser never writes them. `revision` counts the saves that changed
 * something, so a save from a page opened before another save is refused (#2414).
 *
 * `console_config/agreement` is the current agreement, and
 * `console_config/agreement/versions/{version}` keeps each version. A save
 * makes a new version and never rewrites an old one. `sha256` is the hash
 * of `title`, two line feeds and `body`.
 *
 * A small events site has its own text, at `console_config/agreementSmallEvents`
 * with the same shape and its own versions. The site kind in a request's answers
 * picks the text (`agreementKind`), and a request with no kind yet reads the
 * conference text. An acceptance stored without a kind is a conference one.
 *
 * A build's settings are { gcpFolder, billingAccount, region, projectId,
 * environment }. The project id includes the web-address name and a digest
 * of the application id. The environment uses the web-address name.
 */

const { createHash } = require('node:crypto');
const { ConsoleError } = require('./http.cjs');
const { toIso } = require('./access.cjs');
const { isSmallEventsSite } = require('./answers.cjs');
const { requireOperator } = require('./reviewAccess.cjs');
const { DEFAULT_BILLING_PROJECT_LIMIT } = require('./billingCapacity.cjs');

const FOLDER_RE = /^(?:folders\/)?(\d{6,20})$/;
const BILLING_RE = /^(?:billingAccounts\/)?([0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6})$/i;
// A Google Cloud region, for example us-central1 or northamerica-northeast1.
const REGION_RE = /^[a-z]+-[a-z]+\d{1,2}$/;
// GCP project id: 6 to 30 characters, lowercase letters, digits and
// hyphens, starts with a letter, does not end with a hyphen.
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
// A GitHub Environment name as the deploy workflows use it.
const ENVIRONMENT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PROJECT_PREFIX = 'er-';
const PROJECT_MAX = 30;

const MESSAGES = Object.freeze({
  gcpFolder: 'Enter the Google Cloud folder number, for example folders/123456789012.',
  billingAccount: 'Enter the billing account, for example 012345-6789AB-CDEF01.',
  region: 'Enter a Google Cloud region, for example us-central1.',
  projectId: 'Enter a project id of 6 to 30 characters: lowercase letters, digits and hyphens. Start with a letter. Do not end with a hyphen.',
  environment: 'Enter an environment name of up to 63 characters: lowercase letters, digits and hyphens.',
});

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** @returns {string|null} `folders/<number>` */
function normalizeFolder(value) {
  const match = text(value).match(FOLDER_RE);
  return match ? `folders/${match[1]}` : null;
}

/** @returns {string|null} the account id in capitals, with no prefix */
function normalizeBilling(value) {
  const match = text(value).match(BILLING_RE);
  return match ? match[1].toUpperCase() : null;
}

function normalizeRegion(value) {
  const region = text(value).toLowerCase();
  return REGION_RE.test(region) ? region : null;
}

function normalizeProjectId(value) {
  const id = text(value);
  return PROJECT_ID_RE.test(id) ? id : null;
}

function normalizeEnvironment(value) {
  const name = text(value);
  return ENVIRONMENT_RE.test(name) ? name : null;
}

/**
 * A request keeps its project id through retries. A later request for the same
 * web address needs a different id because Google never reuses deleted ids.
 */
function projectIdFor(name, appId) {
  if (typeof appId !== 'string' || !appId) throw new Error('An application id is required for a project id.');
  const suffix = createHash('sha256').update(appId, 'utf8').digest('hex').slice(0, 16);
  const safe = String(name || '').toLowerCase().replace(/[^a-z0-9-]/g, '-');
  return `${PROJECT_PREFIX}${safe.slice(0, PROJECT_MAX - PROJECT_PREFIX.length - suffix.length - 1)}-${suffix}`;
}

/** The default environment name for a web-address name. */
function environmentFor(name) {
  const safe = String(name || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+/, '').slice(0, 63);
  return safe || 'site';
}

/** @returns {Promise<{ gcpFolder: string, billingAccount: string, region: string }>} '' for a missing value */
async function readConsoleSettings(db) {
  return settingsValues(await db.collection('console_config').doc('settings').get());
}

/** The settings in one read, so the values and their revision always agree (#2414). */
function settingsValues(snap) {
  const data = snap.exists ? snap.data() : {};
  const limit = data.postmarkServerLimit;
  return { gcpFolder: text(data.gcpFolder), billingAccount: text(data.billingAccount), region: text(data.region),
    ...(Number.isSafeInteger(data.billingProjectLimit) && data.billingProjectLimit > 0 ? { billingProjectLimit: data.billingProjectLimit } : {}),
    ...(limit === 'unlimited' || (Number.isSafeInteger(limit) && limit > 0) ? { postmarkServerLimit: limit } : {}) };
}

/** The build values for a web-address name. */
function approvalDefaults(settings, siteName, appId) {
  return {
    gcpFolder: settings.gcpFolder,
    billingAccount: settings.billingAccount,
    region: settings.region,
    projectId: siteName ? projectIdFor(siteName, appId) : '',
    environment: siteName ? environmentFor(siteName) : '',
  };
}

const NORMALIZERS = Object.freeze({
  gcpFolder: normalizeFolder,
  billingAccount: normalizeBilling,
  region: normalizeRegion,
  projectId: normalizeProjectId,
  environment: normalizeEnvironment,
});

/**
 * Check every named field. An operator value replaces the default.
 * @throws {ConsoleError} 400 invalid-setting, naming the first bad field
 */
function checkSettings(fields, defaults, overrides = {}) {
  const out = {};
  for (const field of fields) {
    const given = overrides && Object.prototype.hasOwnProperty.call(overrides, field) ? overrides[field] : defaults[field];
    const value = NORMALIZERS[field](given);
    if (!value) {
      const err = new ConsoleError(400, 'invalid-setting', MESSAGES[field]);
      err.field = field;
      throw err;
    }
    out[field] = value;
  }
  return out;
}

const CONSOLE_FIELDS = Object.freeze(['gcpFolder', 'billingAccount', 'region']);
const APPROVAL_FIELDS = Object.freeze([...CONSOLE_FIELDS, 'projectId', 'environment']);
const AGREEMENT_TITLE_MAX = 200;
const AGREEMENT_BODY_MAX = 200000;

const STALE_SETTINGS = 'Someone saved the hosting settings after you opened this page. Reload the page to see them. Your values are still here.';
const STALE_AGREEMENT = 'Someone saved a different agreement after you opened this page. Reload the page to see it. Your text is still here.';

/** The revision a settings record is at: 0 before the first counted save. */
function settingsRevision(data) {
  return Number.isSafeInteger(data?.revision) && data.revision > 0 ? data.revision : 0;
}

const SIGNUPS_CLOSED = 'This site is not taking sign-ups right now. We saved your answers. Try again later.';

function signupsClosed() {
  return new ConsoleError(409, 'signups-closed', SIGNUPS_CLOSED);
}

/** One line-ending form, no outer space, so the hash of a text is stable. */
function cleanAgreementText(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

function agreementHash(title, body) {
  return createHash('sha256').update(`${title}\n\n${body}`, 'utf8').digest('hex');
}

/** The stored agreement, or null when any part is missing or the text no longer matches its hash. */
function checkedAgreement(data) {
  if (!data || !Number.isSafeInteger(data.version) || data.version < 1) return null;
  const { version, title, body, sha256 } = data;
  if (typeof title !== 'string' || !title || typeof body !== 'string' || !body) return null;
  if (sha256 !== agreementHash(title, body)) return null;
  return { version, title, body, sha256 };
}

const AGREEMENT_DOCS = Object.freeze({ conference: 'agreement', smallEvents: 'agreementSmallEvents' });
const AGREEMENT_WORDS = Object.freeze({ conference: 'the agreement', smallEvents: 'the agreement for small events' });

/** Which agreement text a request's answers call for. */
function agreementKind(answers) {
  return isSmallEventsSite(answers) ? 'smallEvents' : 'conference';
}

function agreementRef(db, kind = 'conference') {
  if (!Object.hasOwn(AGREEMENT_DOCS, kind)) throw new Error('Unknown agreement kind.');
  return db.collection('console_config').doc(AGREEMENT_DOCS[kind]);
}

const CONSOLE_FIELD_WORDS = Object.freeze({
  gcpFolder: 'the Google Cloud folder',
  billingAccount: 'the billing account',
  region: 'the region',
});

/**
 * What a signup needs, read with `get` (a transaction's or the database's).
 * `open` needs the agreement and every setting a build uses, so nothing starts
 * that cannot build. `missing` names what is not set, for an operator. A small
 * events request never falls back to the conference text.
 *
 */
async function readSignupTerms(get, db, kind = 'conference') {
  const settings = await get(db.collection('console_config').doc('settings'));
  const current = await get(agreementRef(db, kind));
  const values = settings.exists ? settings.data() : {};
  const agreement = current.exists ? checkedAgreement(current.data()) : null;
  const missing = [
    ...CONSOLE_FIELDS.filter((field) => !NORMALIZERS[field](values[field])).map((field) => CONSOLE_FIELD_WORDS[field]),
    ...(agreement ? [] : [AGREEMENT_WORDS[kind]]),
  ];
  const { billingProjectLimit = DEFAULT_BILLING_PROJECT_LIMIT } = settingsValues(settings);
  return { open: missing.length === 0, agreement, missing, billingAccount: normalizeBilling(values.billingAccount), billingProjectLimit };
}

/** One saved version, checked as above, or null. */
async function readAgreementVersion(get, db, version, kind = 'conference') {
  const snap = await get(agreementRef(db, kind).collection('versions').doc(String(version)));
  return snap.exists ? checkedAgreement(snap.data()) : null;
}

function agreementForOperator(snap) {
  if (!snap.exists) return null;
  const { version, title, body, sha256, savedAt } = snap.data();
  return { version, title, body, sha256, savedAt: toIso(savedAt) };
}

async function getConsoleSettings({ db }, { user }) {
  const { viewOnly } = await requireOperator(db, user, { view: true });
  const agreement = agreementForOperator(await agreementRef(db).get());
  const smallEventsAgreement = agreementForOperator(await agreementRef(db, 'smallEvents').get());
  const settings = await db.collection('console_config').doc('settings').get();
  return { body: { settings: settingsValues(settings), settingsRevision: settingsRevision(settings.data()), agreement, smallEventsAgreement, viewOnly } };
}

async function saveConsoleSettings({ db, now = Date.now }, { body, user }) {
  await requireOperator(db, user);
  const input = body.settings && typeof body.settings === 'object' ? body.settings : {};
  const settings = checkSettings(CONSOLE_FIELDS, {}, input);
  if (Object.hasOwn(input, 'billingProjectLimit')) {
    const given = input.billingProjectLimit;
    const value = typeof given === 'number' ? String(given) : text(given);
    if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0) settings.billingProjectLimit = Number(value);
    else if (given === null || (typeof given === 'string' && value === '')) settings.billingProjectLimit = null;
    else throw fieldError('billingProjectLimit', 'Enter a positive whole number or leave the field blank to use 5.');
  }
  if (Object.hasOwn(input, 'postmarkServerLimit')) {
    const given = input.postmarkServerLimit;
    const value = typeof given === 'number' ? String(given) : text(given).toLowerCase();
    if (value === 'unlimited') settings.postmarkServerLimit = value;
    else if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0) settings.postmarkServerLimit = Number(value);
    else if (given === null || (typeof given === 'string' && given.trim() === '')) settings.postmarkServerLimit = null;
    else throw fieldError('postmarkServerLimit', 'Enter a positive whole number or unlimited, or leave the field blank.');
  }
  const ref = db.collection('console_config').doc('settings');
  const auditRef = db.collection('console_audit').doc();
  const saved = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const stored = snap.exists ? snap.data() : {};
    const revision = settingsRevision(stored);
    // A page from before another save would put that save's values back (#2414).
    // A page with no revision is from before this check, so it reloads too.
    if (body.expectedRevision !== revision) throw new ConsoleError(409, 'stale-settings', STALE_SETTINGS);
    // The same values again change nothing and make no audit row.
    if (Object.entries(settings).every(([field, value]) => (stored[field] ?? null) === value)) return { revision, changed: false };
    tx.set(ref, { ...settings, revision: revision + 1 }, { merge: true });
    tx.create(auditRef, { action: 'save-settings', appId: null, by: user.uid, at: new Date(now()) });
    return { revision: revision + 1, changed: true };
  });
  return { body: { settings, settingsRevision: saved.revision, changed: saved.changed } };
}

function fieldError(field, message) {
  const err = new ConsoleError(400, 'invalid-setting', message);
  err.field = field;
  return err;
}

/**
 * Save the agreement as a new version. The same text saves nothing, so a
 * second select does not make a version that clients must accept again.
 * `expectedAgreementVersion` is the version the page showed, 0 for none: a
 * save from a page opened before another save is refused, so an old text never
 * comes back as a new version (#2414). No saved version is ever changed.
 * `kind` is the site kind the text is for, the conference one when left out.
 */
async function saveAgreement({ db, now = Date.now }, { body, user }) {
  await requireOperator(db, user);
  const kind = body.kind === undefined ? 'conference' : body.kind;
  if (typeof kind !== 'string' || !Object.hasOwn(AGREEMENT_DOCS, kind)) throw new ConsoleError(400, 'bad-request', 'Choose which agreement to save.');
  const input = body.agreement && typeof body.agreement === 'object' ? body.agreement : {};
  const title = cleanAgreementText(input.title);
  const content = cleanAgreementText(input.body);
  if (!title || title.length > AGREEMENT_TITLE_MAX) {
    throw fieldError('agreementTitle', `Enter a title of up to ${AGREEMENT_TITLE_MAX} characters.`);
  }
  if (!content || content.length > AGREEMENT_BODY_MAX) {
    throw fieldError('agreementBody', `Enter the agreement text, up to ${AGREEMENT_BODY_MAX.toLocaleString('en-US')} characters.`);
  }
  const sha256 = agreementHash(title, content);
  const at = new Date(now());
  const ref = agreementRef(db, kind);
  const auditRef = db.collection('console_audit').doc();
  const saved = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists ? snap.data() : null;
    if (current?.sha256 === sha256) return { ...current, created: false };
    const currentVersion = Number.isSafeInteger(current?.version) ? current.version : 0;
    if (body.expectedAgreementVersion !== currentVersion) throw new ConsoleError(409, 'stale-agreement', STALE_AGREEMENT);
    const version = currentVersion + 1;
    const record = { version, title, body: content, sha256, savedAt: at, savedBy: user.uid };
    // A create: when the version exists, the save fails and the old text stays.
    tx.create(ref.collection('versions').doc(String(version)), record);
    tx.set(ref, record);
    tx.create(auditRef, { action: 'save-agreement', appId: null, by: user.uid, at, version, kind });
    return { ...record, created: true };
  });
  return {
    body: {
      created: saved.created,
      agreement: { version: saved.version, title: saved.title, body: saved.body, sha256: saved.sha256, savedAt: toIso(saved.savedAt) },
    },
  };
}

module.exports = {
  APPROVAL_FIELDS,
  SIGNUPS_CLOSED,
  agreementHash,
  agreementKind,
  approvalDefaults,
  checkSettings,
  environmentFor,
  getConsoleSettings,
  normalizeBilling,
  normalizeFolder,
  normalizeProjectId,
  projectIdFor,
  readAgreementVersion,
  readConsoleSettings,
  readSignupTerms,
  saveAgreement,
  saveConsoleSettings,
  signupsClosed,
};

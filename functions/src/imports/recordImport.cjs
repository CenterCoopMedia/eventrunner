'use strict';

/**
 * `importRecordsCsv`: the staff CSV import for speakers, sessions,
 * organizations (sponsors) and registrations. It follows the ticket import
 * (ticketing/csvImport.cjs): the browser parses the file and sends
 * `{ type, mapping, rows }`, where `mapping` points this module's fixed
 * field names at the file's own column names, and the server runs one
 * pipeline for the preview and the commit, so the two cannot disagree.
 *
 * STAFF TIER. Staff create and edit speakers, sessions and organizations in
 * the editors one record at a time. The import writes the same records,
 * through the same validators, as drafts only. It gives staff no power the
 * editors do not, so it asks for the same tier.
 *
 * DRAFTS ONLY. A new speaker is `status: 'draft'`, which has no public
 * projection. A new session or organization is a draft in the two-revision
 * model, as one typed in its editor is: a publish shows it. A sheet of 40
 * sessions must not need 40 editors opened to switch each one on. An update never changes a speaker's status
 * or a session's or organization's visibility, and it writes the draft,
 * never the live document. Nothing here sends mail or an invitation.
 *
 * THE EXTERNAL ID IS THE KEY. Each row carries a stable id from the source
 * system. `record_imports/{type}__{sha256(id)}` maps it to the document it
 * created and keeps a digest of each value the last import wrote. It keeps
 * digests, not values: the merge below only needs to know whether two
 * values are equal, and a key must not keep a copy of a person's email or
 * bio after staff delete the record. The external ID itself is not stored
 * either, only its hash in the key's id. The key document is read inside
 * each row's transaction, so two imports of one row serialize.
 *
 * A RECORD THAT ALREADY EXISTS. A row with no key whose slug or session ID
 * belongs to a record no import has linked (typed in an editor, seeded, or
 * made before the import existed) is matched to that record instead of
 * making a second one. The row previews as an update with a note that
 * names the record, and the commit writes the key. The match has no "last
 * import" values, so the merge fills only the record's empty fields and
 * keeps every value it already has.
 *
 * A FILE WITHOUT IDS. Most spreadsheets have none. When no column is mapped
 * to the external ID, what the row says is its key (importer.references,
 * widest first), so the same file still finds its records again. A title can
 * repeat (two lunches), so a session also has a key with its day and one with
 * its day, time and room; a repeated person or organization is an error on
 * the later row. A record keeps every key its row had alone in the file, so
 * a second lunch in a later file does not hide the first; an outdated key gives
 * way to another row's current one. Such a file has no
 * new ID to give a record that staff deleted, so the row makes it again, and
 * the preview says so.
 *
 * RECONCILIATION IS THREE-WAY, per mapped field (reconcileFields):
 *
 *   - The file still says what the last import said: the field is left
 *     alone, whatever staff did to it since. Re-importing a file changes
 *     nothing.
 *   - The file says something new and staff have not touched the field: the
 *     new value is written.
 *   - The file says something new and staff changed the field too: the
 *     staff value is kept and the row reports a conflict.
 *
 * An unmapped field is never read from the file and never written, so a
 * staff edit to it always survives.
 *
 * After a conflict the file's value becomes the "last import" value, so the
 * same file is quiet the next time. If staff later undo their edit, the
 * import does not bring the file's value back until the file changes it
 * again. The admin guide says so.
 *
 * A record staff deleted after an import is not created again. The row
 * reports it as unchanged, with a note.
 *
 * EXPLICIT CONFIRMATION. A dry run answers with a digest of the type, the
 * mapping and the rows. A commit must send that digest back, so the commit
 * writes the rows the person previewed. Preview also returns the versions
 * of the inputs to each row's plan. A commit that returns those versions
 * checks the whole plan before its audit write, then rechecks each row
 * inside its write transaction.
 *
 * One transaction per row: a 500-row import does not fit in one Firestore
 * transaction, and a row that fails must not undo the rows before it. A
 * commit that stops part way is finished by running the same file again,
 * because the import is idempotent.
 */

const { createHash } = require('node:crypto');
const { confirmationVersion, ConfirmationConflict } = require('../core/confirmation.cjs');
const { requireAdmin } = require('../core/auth.cjs');
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const { checkAccountsOpen } = require('../core/demoWrites.cjs');

/** The audit collection (cms/store.cjs logAdminAction writes the same shape). */
const ADMIN_LOGS = 'admin_logs';
/** Server-only: firestore.rules denies every client read and write. */
const RECORD_IMPORTS = 'record_imports';

/** The most rows one request may carry; split a larger file. */
const MAX_IMPORT_ROWS = 500;
/** The longest cell the import reads. A speaker bio is the longest field (4000). */
const MAX_CELL_LENGTH = 5000;
/** The most columns one row may carry. */
const MAX_COLUMNS = 60;
/** The longest external id. */
const MAX_EXTERNAL_ID_LENGTH = 200;
/** The id part of a prefixed mapping key (a registration question id). */
const MAPPING_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
// Printable characters only. Built from code points so the source has no
// literal control characters.
const CONTROL_CHAR_RE = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`);

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

/**
 * One cell as trimmed text. Numbers and booleans become text; anything else
 * is empty. runImport refuses a row with a mapped cell over the limit
 * before any importer reads it (overLongCells), so the cut here only bounds
 * what the digest reads.
 *
 * @param {unknown} v
 * @returns {string}
 */
function cell(v) {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return typeof v === 'string' ? v.trim().slice(0, MAX_CELL_LENGTH) : '';
}

/** A cell, or null when it is blank. */
function cellOrNull(v) {
  const text = cell(v);
  return text === '' ? null : text;
}

/**
 * The refusal for an external id, or null when it is usable.
 *
 * @param {string} id trimmed
 * @returns {string|null}
 */
function externalIdError(id) {
  if (!id) return 'externalId: the row has no external ID';
  if (id.length > MAX_EXTERNAL_ID_LENGTH) {
    return `externalId: use ${MAX_EXTERNAL_ID_LENGTH} characters or fewer`;
  }
  if (CONTROL_CHAR_RE.test(id)) return 'externalId: use printable characters only';
  return null;
}

/**
 * The key document id for one external id. Hashed, so an id from any
 * source system (spaces, slashes, any length up to the cap) is a usable
 * Firestore document id.
 *
 * @param {string} type
 * @param {string} externalId
 * @returns {string}
 */
function importKeyId(type, externalId) {
  return `${type}__${createHash('sha256').update(externalId).digest('hex').slice(0, 40)}`;
}

/**
 * The key of a reference made from a row's words. No typed ID can hold a
 * control character, so it never is the key of an ID that reads the same.
 */
const derivedKey = (reference) => `\u0000${reference}`;

/** Blank, null and absent compare as one "no value". */
function comparable(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string' && v === '') return null;
  if (Array.isArray(v)) return v.map(comparable);
  if (isPlainObject(v)) {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, comparable(v[k])]));
  }
  return v;
}

/** @returns {boolean} the two values are the same field value */
function sameValue(a, b) {
  return JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));
}

/**
 * The digest a key keeps for one field value. Equal values (blank, null and
 * absent among them) give equal digests.
 *
 * @param {unknown} v
 * @returns {string}
 */
function valueDigest(v) {
  return createHash('sha256').update(JSON.stringify(comparable(v))).digest('hex').slice(0, 32);
}

/** Each field's value as its digest, for the key document. */
function digestValues(values) {
  return Object.fromEntries(Object.entries(values ?? {}).map(([field, v]) => [field, valueDigest(v)]));
}

const importedMillis = ({ importedAt }) => Number(importedAt?.toMillis?.() ?? importedAt ?? 0);

/** Whether a key says less than, or other than, the last import. */
const staleKey = (key, values) => Object.entries(values).some(([field, digest]) => key.values?.[field] !== digest);

/**
 * The mapped columns of a row whose cell is longer than the import reads,
 * as row errors that name the field.
 *
 * @param {object} row
 * @param {Record<string,string>} mapping
 * @returns {string[]}
 */
function overLongCells(row, mapping) {
  return Object.entries(mapping)
    .filter(([, column]) => typeof row[column] === 'string' && row[column].trim().length > MAX_CELL_LENGTH)
    .map(([field, column]) => `${field}: the "${column}" cell is longer than ${MAX_CELL_LENGTH} characters`);
}

/**
 * True when an import key other than this row's already points at the
 * record. A record linked that way belongs to another external ID, so a
 * row with no key must not be matched to it. A key that a file without
 * references left (`derived`) names no other ID, so a row with a reference
 * of its own passes `derived: false` to count only the keys with one. The
 * session import counts only keys of the row's own kind. A page address is
 * not enough: two rows of one file can give the same one by mistake.
 *
 * @param {{ db, tx, type: string, docId: string, derived?: boolean }} args
 * @returns {Promise<boolean>}
 */
async function linkedByImport({ db, tx, type, docId, derived }) {
  const snap = await tx.get(db.collection(RECORD_IMPORTS).where('docId', '==', docId));
  return snap.docs.some((doc) => doc.data()?.type === type
    && (derived === undefined || Boolean(doc.data().derived) === derived));
}

/** The note on a row matched to a record that already exists. */
function matchNote(noun, id, by) {
  return `Matches the existing ${noun} "${id}" by its ${by}. The import links this row to it, fills its empty fields and keeps the values it has.`;
}

/**
 * The three-way merge of one row's mapped fields (module doc).
 *
 * @param {{ incoming: object, last: object|null, current: object }} args
 *   incoming: the file's normalized value for each MAPPED field;
 *   last: the digest of each value the last import wrote (the key
 *     document), or null;
 *   current: the record as it is stored now.
 * @returns {{ patch: object, conflicts: string[] }}
 */
function reconcileFields({ incoming, last, current }) {
  const patch = {};
  const conflicts = [];
  const lastDigests = isPlainObject(last) ? last : {};
  for (const [field, next] of Object.entries(incoming)) {
    const stored = current?.[field];
    const hasLast = Object.prototype.hasOwnProperty.call(lastDigests, field);
    if (hasLast && valueDigest(next) === lastDigests[field]) continue; // the file did not change it
    if (sameValue(stored, next)) continue; // already what the file says
    if (hasLast ? valueDigest(stored) === lastDigests[field] : comparable(stored) === null) {
      patch[field] = next;
    } else {
      conflicts.push(field);
    }
  }
  return { patch, conflicts };
}

/** The note a row carries for each field where the stored value was kept. */
function conflictNote(field) {
  return `${field}: kept the value in the admin panel. The file has a different value.`;
}

const DELETED_NOTE = 'The record from this row was deleted in the admin panel. The import does not create it again.';

/** The title or name as the file writes it, so an error row says which one it is. */
function writtenLabel(row, mapping) {
  const read = (field) => (mapping[field] ? cell(row[mapping[field]]) : '');
  return read('title') || read('name') || `${read('firstName')} ${read('lastName')}`.trim() || null;
}

const MADE_AGAIN_NOTE = 'The record from this row was deleted in the admin panel. The import makes it again.';

/**
 * Each row's own references: those of the importer's references that no
 * other row in the file has, widest first. Rows that share one are told apart by what they
 * say, never by their order, so a sorted file cannot move one record's values
 * into another. Every row counts, also one with an error. `alone` has the
 * numbers of the references that only this row has.
 */
function rowReferences({ importer, rows, mapping, context }) {
  const levels = (importer.references ?? []).map((reference) => {
    const written = rows.map((row) => reference({ row, mapping, context }));
    const times = new Map();
    for (const one of written) times.set(one, (times.get(one) ?? 0) + 1);
    return { written, times };
  });
  return rows.map((_, i) => {
    const own = levels.filter(({ written, times }) => written[i] && times.get(written[i]) === 1);
    return {
      alone: own.map((level) => levels.indexOf(level)),
      written: (own.length > 0 ? own : levels.slice(-1)).map(({ written }) => written[i]),
    };
  });
}

/**
 * Validate the request envelope. Field values are checked per row, because
 * a bad value in row 4 is a preview finding, not a 400.
 *
 * @param {unknown} body
 * @param {Record<string, object>} importers by type
 * @returns {{ ok: true, importer: object, type: string, mapping: Record<string,string>,
 *             rows: object[], dryRun: boolean, confirmDigest: string|null } |
 *           { ok: false, message: string }}
 */
function validateImportRequest(body, importers) {
  if (!isPlainObject(body)) return { ok: false, message: 'body: must be a JSON object' };

  const type = body.type;
  if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(importers, type)) {
    return { ok: false, message: `type: must be one of ${Object.keys(importers).join(', ')}` };
  }
  const importer = importers[type];

  if (!isPlainObject(body.mapping)) return { ok: false, message: 'mapping: must be a JSON object' };
  const mapping = {};
  for (const field of importer.fields.map((f) => f.id)) {
    const value = body.mapping[field];
    if (typeof value === 'string' && value.trim()) mapping[field] = value;
  }
  // An importer whose fields depend on stored data (the registration
  // questions) takes `<prefix><id>` keys; the importer checks each id.
  if (importer.mappingPrefix) {
    const extra = Object.keys(body.mapping).filter((field) => field.startsWith(importer.mappingPrefix));
    if (extra.length > MAX_COLUMNS) return { ok: false, message: `mapping: map at most ${MAX_COLUMNS} columns` };
    for (const field of extra) {
      const value = body.mapping[field];
      if (!MAPPING_KEY_RE.test(field.slice(importer.mappingPrefix.length))) return { ok: false, message: `mapping.${field}: not a usable field` };
      if (typeof value === 'string' && value.trim()) mapping[field] = value;
    }
  }
  const mappingError = importer.mappingError(mapping);
  if (mappingError) return { ok: false, message: mappingError };

  const rows = body.rows;
  if (!Array.isArray(rows)) return { ok: false, message: 'rows: must be an array' };
  if (rows.length === 0) return { ok: false, message: 'rows: the file has no data rows' };
  if (rows.length > MAX_IMPORT_ROWS) {
    return { ok: false, message: `rows: import at most ${MAX_IMPORT_ROWS} rows at a time. Split the file.` };
  }
  if (!rows.every(isPlainObject)) return { ok: false, message: 'rows: every row must be a JSON object' };
  if (rows.some((row) => Object.keys(row).length > MAX_COLUMNS)) {
    return { ok: false, message: `rows: a row may have at most ${MAX_COLUMNS} columns` };
  }

  const dryRun = body.dryRun !== false;
  const confirmDigest = typeof body.confirmDigest === 'string' ? body.confirmDigest : null;
  if (!dryRun && !confirmDigest) {
    return { ok: false, message: 'confirmDigest: preview the import first, then confirm it' };
  }
  return { ok: true, importer, type, mapping, rows, dryRun, confirmDigest };
}

/**
 * The digest a preview answers with and a commit must send back.
 *
 * @param {{ type: string, mapping: Record<string,string>, rows: object[] }} args
 * @returns {string}
 */
function requestDigest({ type, mapping, rows }) {
  const sortedMapping = Object.fromEntries(Object.keys(mapping).sort().map((k) => [k, mapping[k]]));
  const sortedRows = rows.map((row) => Object.fromEntries(Object.keys(row).sort().map((k) => [k, cell(row[k])])));
  return createHash('sha256')
    .update(JSON.stringify({ type, mapping: sortedMapping, rows: sortedRows }))
    .digest('hex');
}

/**
 * Run every row through the importer. The preview and the commit both call
 * this; only `dryRun` decides whether a row's writes are applied.
 *
 * An importer exposes:
 *   fields                 [{ id, required? }]
 *   mappingPrefix?         also take `<prefix><id>` mapping keys
 *   mappingError(mapping)  a refusal or null
 *   loadContext({ db })    read once per request (event config, say)
 *   references?            [({ row, mapping, context }) => string], the row's
 *                          key when no external ID is mapped, widest first
 *   mapRow({ row, mapping, context, reference })
 *                          { ok: true, externalId, input, notes? } or { ok: false, reasons }
 *   planRow({ db, tx, validationTx, input, key, alone, again, derived, claimed, context, actor, now, newId })
 *                          reads only; returns the verdict and, for a write,
 *                          `write(tx)` that applies it after the reads
 *                          `alone` has the numbers of the references that no
 *                          other row of the file has; `again` is the ID of
 *                          this row's deleted record, which it can use again
 *                          `validationTx` checks dependencies in the same
 *                          transaction without fingerprinting their content
 *
 * @returns {Promise<{ results: object[], summary: Record<string, number> }>}
 */
async function runImport({ db, importer, type, mapping, rows, dryRun, actor, now = Date.now, log = console, newId, expectedPlan }) {
  const context = importer.loadContext ? await importer.loadContext({ db }) : {};
  const seenAt = new Map();
  const claimed = new Set();
  const taken = new Set();
  const results = [];
  const plan = Array(rows.length).fill(null);
  const trackVersions = dryRun || expectedPlan !== undefined;
  const derived = !mapping.externalId;
  const references = rowReferences({ importer, rows, mapping, context });
  const rowOfKey = new Map(rows.flatMap((row, i) => (derived ? references[i].written.map(derivedKey) : [cell(row[mapping.externalId])])
    .map((one) => [importKeyId(type, one), i])));

  for (let index = 0; index < rows.length; index += 1) {
    const label = writtenLabel(rows[index], mapping);
    const tooLong = overLongCells(rows[index], mapping);
    if (tooLong.length > 0) {
      const externalId = mapping.externalId ? cell(rows[index][mapping.externalId]) || null : null;
      results.push({ index, verdict: 'error', externalId, label, reasons: tooLong });
      continue;
    }
    const mapped = importer.mapRow({ row: rows[index], mapping, context, reference: derived ? references[index].written[0] : undefined });
    if (!mapped.ok) {
      results.push({ index, verdict: 'error', externalId: derived ? null : mapped.externalId ?? null, label, reasons: mapped.reasons });
      continue;
    }
    const { externalId } = mapped;
    const shownId = derived ? null : externalId;
    if (seenAt.has(externalId)) {
      results.push({
        index,
        verdict: 'error',
        externalId: shownId,
        label,
        reasons: [derived
          ? `${mapping.title ? 'title: this session' : 'name: this name'} is on row ${seenAt.get(externalId) + 1} too. Keep one of the rows. If they are not the same, add a column with a different reference for each row.`
          : `externalId: the same ID is on row ${seenAt.get(externalId) + 1}`],
      });
      continue;
    }
    seenAt.set(externalId, index);

    const keyRefs = (derived ? references[index].written.map(derivedKey) : [externalId])
      .map((one) => db.collection(RECORD_IMPORTS).doc(importKeyId(type, one)));
    let rowPlan;
    try {
      rowPlan = await db.runTransaction(async (tx) => {
        const reads = new Map();
        const track = (snap) => {
          for (const doc of snap.docs ?? [snap]) reads.set(doc.ref.path, doc.data() ?? null);
          return snap;
        };
        const reader = trackVersions ? {
          async get(ref) { return track(await tx.get(ref)); },
          async getAll(...refs) { return (await tx.getAll(...refs)).map(track); },
        } : tx;
        if (expectedPlan !== undefined && importer.loadContext) {
          const currentContext = await importer.loadContext({ db, get: (ref) => tx.get(ref) });
          if (confirmationVersion(currentContext) !== confirmationVersion(context)) throw new ConfirmationConflict();
        }
        const keySnaps = await reader.getAll(...keyRefs);
        // The narrowest key first: it says the most. A record an earlier row
        // of this file took is not this row's too.
        const keysOf = async (docId) => {
          const docs = (await tx.get(db.collection(RECORD_IMPORTS).where('docId', '==', docId))).docs
            .filter((doc) => doc.data().type === type);
          // An earlier row of this commit can move its own keys. That is not
          // a change since the preview.
          track({ docs: docs.filter((doc) => (rowOfKey.get(doc.id) ?? index) === index) });
          return docs;
        };
        const newestOf = (docs, first) => docs.map((doc) => doc.data())
          .reduce((newest, one) => (!newest || importedMillis(one) >= importedMillis(newest) ? one : newest), first);
        // The last import is on the record's newest key: a time that changed
        // and changed back finds a narrow key an older file wrote.
        let key = null;
        for (const snap of [...keySnaps].reverse()) {
          const own = snap.exists ? snap.data() : null;
          if (key || !own || taken.has(own.docId)) continue;
          const docs = await keysOf(own.docId);
          const newest = newestOf(docs, own);
          // An outdated key gives way to a row that has a current one, or
          // the order of the rows would decide which of them gets the record.
          const current = docs.some((doc) => !staleKey(doc.data(), newest.values) && (rowOfKey.get(doc.id) ?? index) !== index);
          if (!current || !staleKey(own, newest.values)) key = newest;
        }
        const planArgs = {
          db, tx: reader, validationTx: tx, input: mapped.input, alone: references[index].alone, derived, claimed, context, actor, now, newId,
        };
        let planned = await importer.planRow({ ...planArgs, key });
        if (derived && planned.deleted) {
          planned = await importer.planRow({ ...planArgs, key: null, again: planned.docId });
          if (planned.verdict === 'create') planned.notes = [MADE_AGAIN_NOTE, ...(planned.notes ?? [])];
        }
        if (trackVersions) {
          const version = confirmationVersion(
            context, Object.fromEntries(reads), planned.verdict, planned.values, planned.reasons,
          );
          if (expectedPlan !== undefined && expectedPlan[index] !== version) throw new ConfirmationConflict();
          plan[index] = version;
        }
        if (dryRun || planned.verdict === 'error') return planned;
        // A new link keeps what earlier imports of the record read.
        const before = planned.matched ? newestOf(await keysOf(planned.docId), null)?.values : null;
        // A new record can have the ID of a deleted one. The keys of that one
        // go, or its row would put its values into the new record.
        const retired = planned.verdict === 'create'
          ? (await keysOf(planned.docId)).filter((doc) => !keyRefs.some((ref) => ref.id === doc.id)) : [];
        if (planned.write) await planned.write(tx);
        for (const doc of retired) tx.delete(doc.ref);
        const at = new Date(now());
        if (planned.verdict === 'create' || planned.matched) {
          // A new record, or one that existed before and is linked now.
          for (const keyRef of keyRefs) {
            tx.set(keyRef, {
              type,
              docId: planned.docId,
              ...(derived ? { derived } : {}),
              values: { ...before, ...digestValues(planned.values) },
              createdAt: at,
              importedAt: at,
              importedBy: actor.email,
            });
          }
        } else if (planned.values) {
          // The file's values become the new "last import", conflicts
          // included: the next run of the same file then leaves the kept
          // staff edit alone instead of reporting it again. Written only
          // when something moved, so a repeat run writes nothing at all.
          const values = { ...(key?.values ?? {}), ...digestValues(planned.values) };
          // The newest key can be one this row does not hold; the row's own
          // keys then become the newest, or the next run would trust old values.
          const outdated = !key || staleKey(key, values);
          keySnaps.forEach((snap, i) => {
            if (snap.data()?.docId !== planned.docId || outdated || staleKey(snap.data(), values)) {
              // A key that moves to another record keeps nothing of the old one.
              const kept = snap.data()?.docId === planned.docId;
              tx.set(keyRefs[i], { type, docId: planned.docId, ...(derived ? { derived } : {}), values, importedAt: at, importedBy: actor.email }, { merge: kept });
            }
          });
        }
        return planned;
      });
    } catch (err) {
      if (err instanceof ConfirmationConflict) throw err;
      log.error?.('importRecordsCsv row failed', err);
      results.push({ index, verdict: 'error', externalId: shownId, label, reasons: ['The row could not be imported. Try again.'] });
      continue;
    }
    if (rowPlan.verdict !== 'error') for (const claim of rowPlan.claims ?? []) claimed.add(claim);
    if (rowPlan.docId) taken.add(rowPlan.docId);
    results.push({
      index,
      verdict: rowPlan.verdict,
      externalId: shownId,
      label: rowPlan.label ?? label,
      docId: rowPlan.docId ?? null,
      changedFields: rowPlan.changedFields ?? [],
      matched: Boolean(rowPlan.matched),
      reasons: rowPlan.reasons ?? [],
      notes: [...(mapped.notes ?? []), ...(rowPlan.notes ?? [])],
    });
  }

  const summary = { create: 0, update: 0, unchanged: 0, error: 0 };
  for (const row of results) summary[row.verdict] += 1;
  return { results, summary, plan };
}

/** Shared admin-POST preamble. Sends the response itself on failure. */
async function gateStaffPost({ auth, db, getConfig }, req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return null;
  }
  const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
  if (!verdict.ok) {
    sendError(res, verdict.status, verdict.code, verdict.message);
    return null;
  }
  return { uid: verdict.uid, email: verdict.email };
}

/**
 * @param {{ db, auth, getConfig, importers, now?, log?, newId? }} deps
 */
function createImportRecordsCsvHandler({ db, auth, getConfig, importers, now = Date.now, log = console, newId }) {
  return async function importRecordsCsv(req, res) {
    const actor = await gateStaffPost({ auth, db, getConfig }, req, res);
    if (!actor) return;

    const validated = validateImportRequest(req.body, importers);
    if (!validated.ok) return badRequest(res, validated.message);
    const { importer, type, mapping, rows, dryRun, confirmDigest } = validated;

    if (importer.storesPeople) {
      const open = await checkAccountsOpen({ db });
      if (!open.ok) return sendError(res, open.status, open.code, open.message);
    }

    const digest = requestDigest({ type, mapping, rows });
    if (!dryRun && confirmDigest !== digest) {
      return sendError(
        res,
        409,
        'preview-mismatch',
        'The file or the column mapping changed after the preview. Preview the import again.',
      );
    }
    const expectedPlan = dryRun ? undefined : req.body.expectedPlan;
    const importArgs = { db, importer, type, mapping, rows, actor, now, log, newId };
    if (expectedPlan !== undefined) {
      if (!Array.isArray(expectedPlan) || expectedPlan.length !== rows.length ||
          !expectedPlan.every((value) => value === null || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)))) {
        return badRequest(res, 'expectedPlan: Confirm the plan returned by the import preview.');
      }
      try {
        const current = await runImport({ ...importArgs, dryRun: true });
        if (current.plan.some((version, index) => expectedPlan[index] !== version)) throw new ConfirmationConflict();
      } catch (err) {
        if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
        log.error('importRecordsCsv could not check confirmed plan', err);
        return internal(res, 'The import plan could not be checked. Try the preview again.');
      }
    }

    // The audit row is written, and awaited, BEFORE the first record write
    // (the exportAttendees rule): a commit that dies part way still leaves
    // a row that names who started it. The counts are added at the end.
    let auditRef = null;
    if (!dryRun) {
      auditRef = db.collection(ADMIN_LOGS).doc();
      try {
        await auditRef.set({
          action: 'records-import',
          docPath: importer.docPath,
          uid: actor.uid,
          email: actor.email,
          at: new Date(now()),
          details: { type, rows: rows.length, finished: false },
        });
      } catch (err) {
        log.error('importRecordsCsv: the admin_logs row could not be written; nothing was imported', err);
        return internal(res, 'The import could not be recorded in the audit log, so nothing was imported. Try again.');
      }
    }

    let outcome;
    try {
      outcome = await runImport({ ...importArgs, dryRun, expectedPlan });
    } catch (err) {
      if (err instanceof ConfirmationConflict) {
        return sendError(res, 409, err.code, 'The import changed while it was running. Earlier rows may have been saved. Preview the import again.');
      }
      log.error('importRecordsCsv failed', err);
      return internal(res, dryRun ? 'The import could not be checked. Keep this page open and contact support for help.' : 'The import could not be completed. Keep this page open and contact support for help.');
    }

    if (auditRef) {
      try {
        await auditRef.set({ details: { type, rows: rows.length, finished: true, ...outcome.summary } }, { merge: true });
      } catch (err) {
        log.warn('importRecordsCsv: the admin_logs counts could not be written', err);
      }
    }

    res.status(200).json({
      ok: true,
      type,
      dryRun,
      digest,
      total: rows.length,
      summary: outcome.summary,
      rows: outcome.results,
      ...(dryRun ? { plan: outcome.plan } : {}),
    });
  };
}

/** The importers, by request type. Required lazily so a test can load one alone. */
function defaultImporters() {
  return {
    speakers: require('./speakerImport.cjs'),
    sessions: require('./sessionImport.cjs'),
    organizations: require('./organizationImport.cjs'),
    registrations: require('./registrationImport.cjs'),
  };
}

/** Deployable export: importRecordsCsv. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  return {
    importRecordsCsv: onRequest({ region, timeoutSeconds: 300 }, async (req, res) => {
      const { applyCors, eventAllowedOrigins } = require('../core/http.cjs');
      const handled = applyCors(req, res, {
        allowedOrigins: eventAllowedOrigins(process.env),
        methods: ['POST'],
      });
      if (handled) return;
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const { getEventConfig } = require('../core/config.cjs');
      const db = getDb();
      await createImportRecordsCsvHandler({
        db,
        auth: getAuth(),
        getConfig: () => getEventConfig({ db }),
        importers: defaultImporters(),
        now: Date.now,
        log: console,
      })(req, res);
    }),
  };
}

module.exports = {
  createImportRecordsCsvHandler,
  defaultImporters,
  runImport,
  validateImportRequest,
  requestDigest,
  reconcileFields,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    RECORD_IMPORTS,
    MAX_IMPORT_ROWS,
    MAX_CELL_LENGTH,
    MAX_COLUMNS,
    MAX_EXTERNAL_ID_LENGTH,
    DELETED_NOTE,
    cell,
    valueDigest,
    digestValues,
    overLongCells,
    linkedByImport,
    matchNote,
    cellOrNull,
    externalIdError,
    importKeyId,
    derivedKey,
    sameValue,
    conflictNote,
    isPlainObject,
  },
};

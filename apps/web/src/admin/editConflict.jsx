import { useCallback, useId, useRef, useState } from 'react';
import { fieldLabelClass, primaryButtonClass, secondaryButtonClass } from './components/formControls.jsx';
import { mayBeStored } from './components/AdminPendingSave.jsx';
import { storedVersion } from './adminWriteClock.js';

// An editor sends the values it opened as `expected`. The server refuses a
// save that would overwrite a field someone else changed since then (409
// edit-conflict, functions/src/core/confirmation.cjs). The form keeps every
// value the person typed; this notice offers their version, a deliberate
// save over it, or a reload of theirs.

function plain(value) {
  if (value && typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
  }
  return value;
}

// The server's sameValue: map key order and undefined entries do not count.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => [key, canonical(value[key])]);
  }
  return value;
}

export function sameValue(a, b) {
  return JSON.stringify(canonical(plain(a))) === JSON.stringify(canonical(plain(b)));
}

/** The opened record's values for `keys`, as JSON the server compares. */
export function openedValues(record, keys) {
  return Object.fromEntries(keys.map((key) => [key, plain(record?.[key])]));
}

// A conflict names server keys; an attendee schedule's are dotted ('draft.subject').
function valueAt(record, path) {
  return path.split('.').reduce((value, key) => value?.[key], record);
}

function withValue(record, path, value) {
  const [key, ...rest] = path.split('.');
  return { ...record, [key]: rest.length === 0 ? value : withValue(record?.[key] ?? {}, rest.join('.'), value) };
}

export function isEditConflict(error) {
  return error?.status === 409 && error?.code === 'edit-conflict';
}

// Text the person typed that is not the opened text in another form. The
// server trims and cleans text and reads dates in several forms, so anything
// closer to the opened value than this counts as put back.
function textCharacters(text) {
  const characters = [];
  for (const [token] of text.matchAll(/<[^>]*>|[^\s<]+|</gu)) {
    if (token.length > 1 && token.startsWith('<')) continue;
    for (const character of token) characters.push(character);
  }
  return characters;
}
function isOtherText(value, opened) {
  if (typeof value !== 'string' || typeof opened !== 'string' || /^\d{4}-\d\d/.test(opened)) return false;
  const original = textCharacters(opened);
  return original.length > 0 && !sameValue(textCharacters(value), original);
}

export const DELETED_EDIT_NOTICE = 'Someone deleted this while you were editing. Your edits are still here.';

/**
 * Holds the record an editor opened and the conflict its last save met.
 * Call adopt(record) when the form is filled from a record, and overrule(latest)
 * before a deliberate save over another editor's change.
 */
export function useEditConflict() {
  const opened = useRef(null);
  // What each field was sent as in saves whose answer was lost, oldest first.
  // The record may hold any of these values, or the opened one.
  const lost = useRef({});
  const [conflict, setConflict] = useState(null);
  // Take a newer record as opened, and keep what a lost save may have stored.
  const reopen = useCallback((record) => {
    opened.current = record ?? null;
    setConflict(null);
  }, []);
  const adopt = useCallback((record) => {
    lost.current = {};
    reopen(record);
  }, [reopen]);
  // Call this with every failed save and what it sent. A first create has
  // nothing opened yet, so what it sent becomes the opened record.
  const noteLost = useCallback((error, sent) => {
    if (!mayBeStored(error)) return;
    if (!opened.current) { opened.current = sent; return; }
    for (const [key, value] of Object.entries(sent)) lost.current[key] = [...(lost.current[key] ?? []), value];
  }, []);
  // An editor that sends only changed fields sends these too: a field put
  // back to its opened value looks unchanged, and the record may differ.
  const unsure = useCallback((key) => Object.hasOwn(lost.current, key), []);
  // The value to name as opened for a field sent as `value`. The server keeps
  // the stored value of a field sent as it was opened, so after a lost save
  // this never names the value being sent while another may be stored.
  const openedAs = useCallback((key, value, latest) => {
    const before = opened.current[key];
    const others = (lost.current[key] ?? []).filter((tried) => !sameValue(tried, value));
    if (others.length === 0) return before;
    const shown = others.filter((tried) => sameValue(tried, latest?.[key]));
    if (shown.length > 0) return shown[0];
    return isOtherText(value, plain(before)) ? before : others.at(-1);
  }, []);
  // A confirmed save, or a listener value shown in a field the person has
  // not touched, moves only those fields of the opened record.
  const merge = useCallback((fields) => {
    opened.current = { ...opened.current, ...fields };
  }, []);
  // `sent` holds the values of this save and `latest` the record as the
  // listener has it now. An editor that calls noteLost passes them.
  const expected = useCallback(
    (keys, sent, latest) => (opened.current
      ? openedValues(sent ? Object.fromEntries(keys.map((key) => [key, openedAs(key, sent[key], latest)])) : opened.current, keys)
      : undefined),
    [openedAs],
  );
  // A save that replaces the whole record checks every key it opened or sends.
  const expectedWhole = useCallback(
    (sent, latest) => (opened.current
      ? expected([...new Set([...Object.keys(opened.current), ...Object.keys(sent ?? {}), ...Object.keys(lost.current)])], sent ?? {}, latest)
      : undefined),
    [expected],
  );
  // The server keeps the stored value of a sent field that still equals the
  // opened one, as a field this editor left alone. An editor that sends only
  // the fields the person changed, and keeps the opened value of a field its
  // listener refreshed under an edit, calls this before the save with the
  // record as its listener has it now. A field changed back to its opened
  // value after someone else saved it would be dropped while the save says
  // saved (#1725), so it is refused here as the conflict it is.
  const refuseReverts = useCallback((sent, latest) => {
    if (!opened.current || !latest) return;
    const fields = Object.keys(sent).filter((key) => (
      sameValue(sent[key], openedAs(key, sent[key], latest)) && !sameValue(sent[key], latest[key])
    ));
    if (fields.length === 0) return;
    throw Object.assign(new Error(
      'Someone else changed this after you opened it, so your changes were not saved. '
      + 'Your changes are still on this screen. Look at their version, then save again.',
    ), {
      status: 409,
      code: 'edit-conflict',
      conflict: {
        fields,
        updatedBy: typeof latest.updatedBy === 'string' ? latest.updatedBy : null,
        updatedAt: plain(latest.updatedAt) ?? null,
      },
    });
  }, [openedAs]);
  const capture = useCallback((error) => {
    if (!isEditConflict(error)) return false;
    const refused = { message: error.message, fields: [], updatedBy: null, updatedAt: null, ...(error.conflict ?? {}) };
    // The change may be this editor's own lost save, so the notice names nobody else.
    if (!refused.deleted && refused.fields.some((field) => Object.hasOwn(lost.current, field.split('.')[0]))) {
      refused.unsure = true;
      refused.message = 'The saved version is not the one you opened, so your changes were not saved. Your changes are still on this screen.';
    }
    setConflict(refused);
    return true;
  }, []);
  // A save was confirmed.
  const clear = useCallback(() => {
    lost.current = {};
    setConflict(null);
  }, []);
  // "Save mine anyway": only the fields the refusal named take their latest
  // value as opened. Every other field keeps what this editor opened, so a
  // field the person left alone does not overwrite a newer one.
  const overrule = useCallback((latest) => {
    const fields = conflict?.fields ?? [];
    if (fields.length === 0) opened.current = latest ?? null;
    else opened.current = fields.reduce((record, field) => withValue(record, field, valueAt(latest, field)), opened.current ?? {});
    // What the person looked at is stored now, not what the lost save sent.
    const settled = new Set(fields.map((field) => field.split('.')[0]));
    for (const key of Object.keys(lost.current)) {
      if (settled.size === 0 || settled.has(key)) lost.current[key] = [opened.current?.[key]];
    }
    setConflict(null);
  }, [conflict]);
  // An editor with no listener reads the record again after a refusal. Until
  // that read succeeds, the notice cannot offer either choice.
  const [read, setRead] = useState({ status: 'idle', latest: null });
  const reader = useRef(null);
  const readLatest = useCallback((load) => {
    reader.current = load;
    setRead({ status: 'reading', latest: null });
    Promise.resolve().then(load).then(
      (latest) => { if (reader.current === load) setRead({ status: 'ready', latest: latest ?? null }); },
      () => { if (reader.current === load) setRead({ status: 'failed', latest: null }); },
    );
  }, []);
  const retryRead = useCallback(() => { if (reader.current) readLatest(reader.current); }, [readLatest]);
  return {
    conflict, adopt, reopen, merge, noteLost, unsure, expected, expectedWhole, refuseReverts, capture, clear, overrule,
    read: { ...read, retry: retryRead }, readLatest,
  };
}

function shownValue(value) {
  if (value === null || value === undefined || value === '') return 'Empty';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || 'Empty';
  if (Array.isArray(value)) return value.length === 0 ? 'Empty' : value.map(shownValue).join(', ');
  return JSON.stringify(plain(value));
}

function savedWhen(updatedAt, timeZone) {
  const at = updatedAt ? new Date(updatedAt) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  return at.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', ...(timeZone ? { timeZone } : {}) });
}

/**
 * The refusal of an outdated save. `latest` is the record as the editor's
 * listener has it now; `format(field, value)` may show a value in the
 * editor's own words.
 */
export function EditConflictNotice({ conflict, latest: given, read, labels = {}, format, timeZone, busy = false, onSaveMine, onDiscardMine }) {
  const headingId = useId();
  const [looked, setLooked] = useState(false);
  if (!conflict) return null;
  // `read` is the hook's read of the latest record, for an editor with no listener.
  const latest = read ? read.latest : given;
  // A listener can still hold a version older than the save that refused
  // this one; until it catches up, neither choice would act on theirs. An
  // unstamped listener cannot prove it has caught up with a stamped refusal.
  // A successful explicit read can verify a legacy record with no timestamp.
  const latestAt = storedVersion(latest?.updatedAt);
  const conflictAt = storedVersion(conflict.updatedAt);
  const behind = conflictAt !== null && (latestAt === null ? !read : latestAt < conflictAt);
  const pendingListener = !read && !latest;
  const waiting = (read ? read.status !== 'ready' : pendingListener) || behind;
  const who = conflict.updatedBy ?? (typeof latest?.updatedBy === 'string' ? latest.updatedBy : null);
  const when = savedWhen(conflict.updatedAt, timeZone);
  // A field key is never shown; a field without a form label falls back to the plain message.
  const shown = conflict.fields.filter((field) => labels[field]);
  const saved = who ? `It was last saved by ${who}${when ? ` on ${when}` : ''}.` : when ? `It was last saved on ${when}.` : '';
  return (
    <section
      role="alert"
      aria-labelledby={headingId}
      className="admin-edit-conflict rounded-admin-small border border-admin-rule-hairline bg-admin-ground-proof px-md py-sm text-admin-sm text-admin-ink"
    >
      <h2 id={headingId} className={fieldLabelClass}>{
        conflict.deleted ? 'Someone deleted this while you were editing'
          : conflict.unsure ? 'The saved version is not the one you opened' : 'Someone else changed this while you were editing'
      }</h2>
      <p className="admin-prose">
        {saved} Your edits are still in the form and are not saved yet.
      </p>
      {!conflict.deleted && (
        <>
          {(read?.status === 'reading' || pendingListener || (behind && read?.status !== 'failed')) && <p className="admin-prose" role="status">Reading their version…</p>}
          {read?.status === 'failed' && (
            <p className="admin-prose">
              Their version could not be read, so neither choice is ready.{' '}
              <button type="button" className={secondaryButtonClass} onClick={read.retry}>Try again</button>
            </p>
          )}
          <details onToggle={(event) => setLooked(event.currentTarget.open)}>
            <summary className="admin-target cursor-pointer font-semibold">See their version</summary>
            {shown.length > 0 ? (
              <dl className="admin-prose">
                {shown.map((field) => (
                  <div key={field}>
                    <dt className="font-semibold">{labels[field]}</dt>
                    <dd>{format ? format(field, latest?.[field]) : shownValue(latest?.[field])}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="admin-prose">{conflict.message}</p>
            )}
            {looked && (
              <button type="button" className={primaryButtonClass} disabled={busy || waiting} onClick={onSaveMine}>
                Save mine anyway
              </button>
            )}
          </details>
          <button type="button" className={secondaryButtonClass} disabled={busy || waiting} onClick={onDiscardMine}>
            Discard mine and load theirs
          </button>
        </>
      )}
    </section>
  );
}

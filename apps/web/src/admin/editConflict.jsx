import { useCallback, useId, useRef, useState } from 'react';
import { fieldLabelClass, primaryButtonClass, secondaryButtonClass } from './components/formControls.jsx';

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

/** The opened record's values for `keys`, as JSON the server compares. */
export function openedValues(record, keys) {
  return Object.fromEntries(keys.map((key) => [key, plain(record?.[key])]));
}

export function isEditConflict(error) {
  return error?.status === 409 && error?.code === 'edit-conflict';
}

/**
 * Holds the record an editor opened and the conflict its last save met.
 * Call adopt(record) when the form is filled from a record, and again with
 * the latest record before a deliberate save over another editor's change.
 */
export function useEditConflict() {
  const opened = useRef(null);
  const [conflict, setConflict] = useState(null);
  const adopt = useCallback((record) => {
    opened.current = record ?? null;
    setConflict(null);
  }, []);
  // A confirmed save, or a listener value shown in a field the person has
  // not touched, moves only those fields of the opened record.
  const merge = useCallback((fields) => {
    opened.current = { ...opened.current, ...fields };
  }, []);
  const expected = useCallback(
    (keys) => (opened.current ? openedValues(opened.current, keys) : undefined),
    [],
  );
  // A save that replaces the whole record checks every key it opened or sends.
  const expectedWhole = useCallback(
    (sent) => (opened.current
      ? openedValues(opened.current, [...new Set([...Object.keys(opened.current), ...Object.keys(sent ?? {})])])
      : undefined),
    [],
  );
  const capture = useCallback((error) => {
    if (!isEditConflict(error)) return false;
    setConflict({ message: error.message, fields: [], updatedBy: null, updatedAt: null, ...(error.conflict ?? {}) });
    return true;
  }, []);
  const clear = useCallback(() => setConflict(null), []);
  return { conflict, adopt, merge, expected, expectedWhole, capture, clear };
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
export function EditConflictNotice({ conflict, latest, labels = {}, format, timeZone, busy = false, onSaveMine, onDiscardMine }) {
  const headingId = useId();
  const [looked, setLooked] = useState(false);
  if (!conflict) return null;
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
      <h2 id={headingId} className={fieldLabelClass}>Someone else changed this while you were editing</h2>
      <p className="admin-prose">
        {saved} Your edits are still in the form and are not saved yet.
      </p>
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
          <button type="button" className={primaryButtonClass} disabled={busy} onClick={onSaveMine}>
            Save mine anyway
          </button>
        )}
      </details>
      <button type="button" className={secondaryButtonClass} disabled={busy} onClick={onDiscardMine}>
        Discard mine and load theirs
      </button>
    </section>
  );
}

// SessionNote — the attendee's private note on one session (issue #170).
//
// PRIVATE BY DEFAULT AND BY WORDS. The label says "Private note" because
// that is the fact the reader needs: this text lives in their own account
// subtree, nobody else can read it, and it shows nowhere but their own
// schedule. It is a plain textarea — the keyboard path is the platform's,
// and saving happens while they type, with the answer stated under the
// field rather than assumed.
//
// THE LOADED TEXT ARRIVES ASYNCHRONOUSLY, and the field must not clobber
// what the reader has already typed when it does: the hook mirrors the
// document until the reader edits, so a slow snapshot can never overwrite
// a keystroke.
import { useRef } from 'react';
import { useSessionNote } from '../../hooks/useSessionNote.js';
import { inputClass, quietActionClass } from '../controlClasses.js';

const STATE_TEXT = {
  editing: '',
  saving: 'Saving your note…',
  saved: 'Saved.',
  error: 'The note could not be saved. Try again.',
  unconfirmed: 'The server did not confirm your note. It may be saved. Your text is still here: save it now to be sure.',
  denied: 'Access updating, or your ticket does not include this session. Your note is still here. Try again later.',
  restored: 'Unsaved text from your last visit. Save it now or discard it.',
};

/**
 * @param {{ uid: string, sessionId: string, noteId?: string }} props
 */
export default function SessionNote({ uid, sessionId, noteId }) {
  const { draft, state, maxLength, edit, flush, saveNow, discard, unsaved } = useSessionNote(uid, sessionId);
  const labelId = `note-${noteId ?? sessionId}`;
  const actionsRef = useRef(null);
  const busy = state === 'saving';
  // Moving to Save now or Discard must not save the text first.
  const onBlur = (event) => {
    if (!actionsRef.current?.contains(event.relatedTarget)) flush();
  };

  return (
    <div className="mt-sm">
      {/* The visible label rides above its own control — the eyebrow ban's
          one named exception (design brief §2.4). */}
      <label htmlFor={labelId} className="block font-data text-caption font-semibold text-text-primary">
        Private note
      </label>
      <textarea
        id={labelId}
        rows={2}
        className={`mt-3xs ${inputClass}`}
        value={draft}
        maxLength={maxLength}
        placeholder="Only you can see this."
        onChange={(event) => edit(event.target.value)}
        onBlur={onBlur}
      />
      {/* The answer is stated, and an error is announced, not painted. The empty line holds its height, so the note's read moves no row below. */}
      <p
        role={state === 'error' || state === 'denied' || state === 'unconfirmed' ? 'alert' : 'status'}
        className="mt-3xs min-h-[1lh] font-data text-caption text-text-secondary"
      >
        {STATE_TEXT[state] ?? ''}
      </p>
      {/* Unsaved text is kept in this browser until it saves or the reader drops it (#1007). */}
      {unsaved ? (
        <div ref={actionsRef} className="mt-3xs flex flex-wrap gap-x-md">
          {/* While a save is in flight both wait for its answer; focus stays. */}
          <button type="button" className={quietActionClass} onClick={saveNow} aria-disabled={busy || undefined}>
            Save now
          </button>
          <button
            type="button"
            className={quietActionClass}
            // Keep focus in the field, so a pointer discard does not save first.
            onMouseDown={(event) => event.preventDefault()}
            onClick={discard}
            aria-disabled={busy || undefined}
          >
            Discard unsaved text
          </button>
        </div>
      ) : null}
    </div>
  );
}

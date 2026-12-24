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
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { useOnline } from '../../hooks/useOnline.js';
import { useSessionNote } from '../../hooks/useSessionNote.js';
import { inputClass, quietActionClass } from '../controlClasses.js';

// [English, Spanish]. A state with no words here says nothing.
const STATE_TEXT = {
  saving: ['Saving your note…', 'Guardando tu nota…'],
  waiting: ['No connection. Saves when the signal is back.', 'Sin conexión. Se guarda cuando vuelva la señal.'],
  saved: ['Saved.', 'Guardada.'],
  error: ['The note could not be saved. Try again.', 'No se pudo guardar la nota. Inténtalo de nuevo.'],
  unconfirmed: ['The server did not confirm your note. It may be saved. Your text is still here: save it now to be sure.', 'El servidor no confirmó tu nota. Es posible que esté guardada. Tu texto sigue aquí: guárdalo ahora para no perderlo.'],
  denied: ['Access updating, or your ticket does not include this session. Your note is still here. Try again later.', 'Tu acceso se está actualizando o tu entrada no incluye esta sesión. Tu nota sigue aquí. Inténtalo más tarde.'],
  restored: ['Unsaved text from your last visit. Save it now or discard it.', 'Texto sin guardar de tu última visita. Guárdalo ahora o descártalo.'],
};

/**
 * With no `uid` the account has not answered yet (My schedule with no signal):
 * the field stands in its place and says so, so the note moves no row later.
 *
 * @param {{ uid?: string, sessionId: string, noteId?: string }} props
 */
export default function SessionNote({ uid, sessionId, noteId }) {
  const { text } = usePublicLanguage();
  const { draft, state, maxLength, edit, flush, saveNow, discard, unsaved } = useSessionNote(uid, sessionId);
  const labelId = `note-${noteId ?? sessionId}`;
  const actionsRef = useRef(null);
  const busy = state === 'saving';
  const online = useOnline();
  const words = uid && STATE_TEXT[busy && !online ? 'waiting' : state];
  // Moving to Save now or Discard must not save the text first.
  const onBlur = (event) => {
    if (!actionsRef.current?.contains(event.relatedTarget)) flush();
  };

  return (
    <div className="mt-sm">
      {/* The visible label rides above its own control — the eyebrow ban's
          one named exception (design brief §2.4). */}
      <label htmlFor={labelId} className="block font-data text-caption font-semibold text-text-primary">
        {text('Private note', 'Nota privada')}
      </label>
      <textarea
        id={labelId}
        rows={2}
        className={`mt-3xs ${inputClass}`}
        value={draft}
        maxLength={maxLength}
        disabled={!uid}
        placeholder={uid ? text('Only you can see this.', 'Solo tú puedes ver esto.')
          : text('Your note shows when the signal is back.', 'Tu nota se verá cuando vuelva la señal.')}
        onChange={(event) => edit(event.target.value)}
        onBlur={onBlur}
      />
      {/* The answer is stated, and an error is announced, not painted. The empty line holds its height, so the note's read moves no row below. */}
      <p
        role={state === 'error' || state === 'denied' || state === 'unconfirmed' ? 'alert' : 'status'}
        className="mt-3xs min-h-[1lh] font-data text-caption text-text-secondary"
      >
        {words ? text(...words) : ''}
      </p>
      {/* Unsaved text is kept in this browser until it saves or the reader drops it (#1007). */}
      {unsaved ? (
        <div ref={actionsRef} className="mt-3xs flex flex-wrap gap-x-md">
          {/* While a save is in flight both wait for its answer; focus stays. */}
          <button type="button" className={quietActionClass} onClick={saveNow} aria-disabled={busy || undefined}>
            {text('Save now', 'Guardar ahora')}
          </button>
          <button
            type="button"
            className={quietActionClass}
            // Keep focus in the field, so a pointer discard does not save first.
            onMouseDown={(event) => event.preventDefault()}
            onClick={discard}
            aria-disabled={busy || undefined}
          >
            {text('Discard unsaved text', 'Descartar el texto sin guardar')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

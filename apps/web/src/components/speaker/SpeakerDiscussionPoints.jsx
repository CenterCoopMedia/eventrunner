import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_DISCUSSION_POINTS_LENGTH, validateDiscussionPoints } from 'shared/speakerDiscussion';
import { getSpeakerDiscussionPoints, saveSpeakerDiscussionPoints } from '../../lib/speakerDiscussionApi.js';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import useLoadingStage from '../../lib/useLoadingStage.js';
import { TextAreaField, focusFirstError } from '../forms/publicForm.jsx';
import { primaryActionClass, secondaryActionClass } from '../controlClasses.js';
import LoadingState, { LoadingStateView } from '../LoadingState.jsx';

const INITIAL = {
  phase: 'loading', draft: '', submission: null, revision: null,
  pending: null, error: '', fieldError: '', accessBlocked: false,
};

// Messages are [English, Spanish].
const NOTIFICATION_COPY = {
  accepted: ['The email provider accepted the notification. Organizer receipt is unconfirmed.', 'El servicio de correo aceptó el aviso. No sabemos si el equipo del evento lo recibió.'],
  omitted: ['No organizer email was sent for this update.', 'No se envió ningún correo al equipo del evento por este cambio.'],
  failed: ['The organizer email failed.', 'No se pudo enviar el correo al equipo del evento.'],
  unknown: ['The organizer email outcome is unconfirmed.', 'No sabemos si se envió el correo al equipo del evento.'],
};
const ACCESS_UNCONFIRMED = [
  'Access could not be confirmed. Sign in with your speaker account, then check access.',
  'No pudimos confirmar tu acceso. Inicia sesión con tu cuenta de ponente y vuelve a comprobar el acceso.',
];

/** What is wrong with the text, as [English, Spanish]. */
function invalidWords(errors) {
  const spanish = errors.map((message) => (/control characters/.test(message)
    ? 'Quita los caracteres de control.'
    : /^text: Enter/.test(message)
      ? `Escribe entre 1 y ${MAX_DISCUSSION_POINTS_LENGTH} caracteres.`
      : 'Carga el texto guardado antes de guardar de nuevo.'));
  return [errors.map((message) => message.replace(/^text: /, '')).join(' '), spanish.join(' ')];
}

function accessFailure(error) {
  return error?.status === 401 || error?.status === 403;
}

// Called above TabPanel: private state survives panel/session changes. The hub
// keys its owner by account UID and canonical speaker ID before rendering it.
export function useSpeakerDiscussion({ user, speakerId }) {
  const [state, setState] = useState(INITIAL);
  const { stage: saveStage, clock: saveClock } = useLoadingStage({ active: state.phase === 'saving' });
  const latest = useRef(state);
  latest.current = state;
  const currentUser = useRef(user);
  currentUser.current = user;
  const active = useRef(false);
  const operation = useRef(0);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    if (!currentUser.current?.uid || !speakerId) {
      setState((previous) => ({ ...previous, phase: 'blocked', accessBlocked: true }));
      return;
    }
    busy.current = true;
    const ticket = ++operation.current;
    setState((previous) => ({ ...previous, phase: 'loading', error: '', fieldError: '' }));
    try {
      const submission = await getSpeakerDiscussionPoints({ user: currentUser.current, speakerId });
      if (!active.current || ticket !== operation.current) return;
      setState((previous) => ({
        ...previous, phase: 'ready', submission, revision: submission?.revision ?? 0,
        // A reconciliation updates the revision, never the owner's local text.
        draft: previous.revision === null ? submission?.text ?? '' : previous.draft,
        pending: null, error: '', accessBlocked: false,
      }));
    } catch (error) {
      if (!active.current || ticket !== operation.current) return;
      setState((previous) => ({
        ...previous, phase: accessFailure(error) ? 'blocked' : 'load-error',
        accessBlocked: previous.accessBlocked || accessFailure(error),
        error: accessFailure(error)
          ? ACCESS_UNCONFIRMED
          : ['Your saved discussion points could not be loaded. Your local text is kept. Try loading again.', 'No se pudieron cargar tus puntos guardados. Lo que escribiste sigue aquí. Vuelve a cargarlos.'],
      }));
    } finally {
      if (ticket === operation.current) busy.current = false;
    }
  }, [speakerId]);

  useEffect(() => {
    active.current = true;
    load();
    return () => {
      active.current = false;
      operation.current += 1;
      busy.current = false;
    };
  }, [load]);

  async function save(event) {
    event.preventDefault();
    const previous = latest.current;
    if (busy.current || !['ready', 'saved', 'uncertain'].includes(previous.phase) || previous.accessBlocked) return;
    const validation = validateDiscussionPoints(previous.pending ?? {
      speakerId, text: previous.draft, expectedRevision: previous.revision, requestId: crypto.randomUUID(),
    });
    if (!validation.ok) {
      const form = event.currentTarget;
      setState((value) => ({ ...value, fieldError: invalidWords(validation.errors) }));
      // Focus after the field's aria-invalid state has rendered.
      requestAnimationFrame(() => focusFirstError(form));
      return;
    }
    const request = previous.pending ?? { speakerId, ...validation.fields };
    busy.current = true;
    const ticket = ++operation.current;
    setState((value) => ({ ...value, phase: 'saving', pending: request, error: '', fieldError: '' }));
    try {
      const submission = await saveSpeakerDiscussionPoints({ user: currentUser.current, ...request });
      if (!active.current || ticket !== operation.current) return;
      setState((value) => ({ ...value, phase: 'saved', submission, revision: submission.revision, pending: null }));
    } catch (error) {
      if (!active.current || ticket !== operation.current) return;
      if (error?.code === 'read-only-demo') {
        setState((value) => ({
          ...value, phase: 'read-only', pending: null,
          error: ['This historical demo is read-only. Your local text is kept, but discussion points cannot be saved.', 'Esta demostración de un evento pasado es de solo lectura. Lo que escribiste sigue aquí, pero no se puede guardar.'],
        }));
        return;
      }
      const denied = accessFailure(error);
      const conflict = error?.status === 409;
      const invalid = error?.status === 400;
      setState((value) => ({
        ...value, phase: denied ? 'blocked' : conflict ? 'conflict' : invalid ? 'ready' : 'uncertain',
        accessBlocked: denied,
        pending: invalid ? null : request,
        error: denied
          ? ACCESS_UNCONFIRMED
          : conflict
            ? ['The saved submission changed. This request may already have saved. Load the current submission before you replace it. Your local text is kept.', 'El texto guardado cambió. Es posible que este envío ya se haya guardado. Carga el texto actual antes de reemplazarlo. Lo que escribiste sigue aquí.']
            : invalid
              ? ['The server refused this text. Check it before saving again.', 'El servidor no aceptó este texto. Revísalo antes de guardar de nuevo.']
              : ['The save outcome is unconfirmed. Retry the previous save or load the current submission. Your local text is kept.', 'No sabemos si se guardó. Reintenta el envío anterior o carga el texto actual. Lo que escribiste sigue aquí.'],
      }));
    } finally {
      if (ticket === operation.current) busy.current = false;
    }
  }

  return {
    ...state, load, save, saveStage, saveClock,
    changeDraft: (draft) => setState((previous) => ({
      ...previous, draft, fieldError: '', phase: previous.phase === 'saved' ? 'ready' : previous.phase,
    })),
  };
}

export default function SpeakerDiscussionPoints({ discussion }) {
  const { text } = usePublicLanguage();
  const { phase, draft, submission, revision, pending, error, fieldError, accessBlocked, load, save, saveStage, saveClock, changeDraft } = discussion;
  if (accessBlocked) {
    return (
      <div>
        <p role="alert" className="text-body text-danger">{error ? text(...error) : text('Sign in with your speaker account to access discussion points.', 'Inicia sesión con tu cuenta de ponente para ver tus puntos de conversación.')}</p>
        <button type="button" className={`${secondaryActionClass} mt-sm`} disabled={phase === 'loading'}
          aria-busy={phase === 'loading'} onClick={load}>
          {phase === 'loading' ? text('Checking access…', 'Comprobando el acceso…') : text('Check access', 'Comprobar el acceso')}
        </button>
      </div>
    );
  }
  const waiting = phase === 'loading' || phase === 'saving';
  const canSave = ['ready', 'saved', 'uncertain'].includes(phase);
  const draftMatchesSaved = submission?.text === draft.replace(/\r\n?/g, '\n').trim();
  const form = (
    <form onSubmit={save} aria-label={text('Speaker discussion points', 'Puntos de conversación')} aria-busy={waiting} className="space-y-md">
      <p className="text-body text-text-secondary">
        {text(
          'These notes are private to you and the organizers. One submission covers all your sessions. Each save replaces your current saved discussion points. These notes do not appear on your public profile or site.',
          'Solo tú y el equipo del evento ven estas notas. Un solo texto sirve para todas tus sesiones. Cada vez que guardas, reemplazas el texto anterior. Estas notas no aparecen en tu perfil público ni en el sitio.',
        )}
      </p>
      <TextAreaField
        label={text('Discussion points', 'Puntos de conversación')} value={draft} onChange={changeDraft} rows={8}
        hint={text(
          `Enter 1 to ${MAX_DISCUSSION_POINTS_LENGTH.toLocaleString('en-US')} characters. Line breaks are allowed.`,
          `Escribe entre 1 y ${MAX_DISCUSSION_POINTS_LENGTH.toLocaleString('es-US')} caracteres. Puedes usar saltos de línea.`,
        )}
        error={fieldError ? text(...fieldError) : ''} disabled={revision === null}
      />
      {error ? <p role="alert" className="text-body text-danger">{text(...error)}</p> : null}
      {submission ? (
        <div className="space-y-xs">
          {['ready', 'saved'].includes(phase) ? (
            <p role="status" className="text-body text-text-secondary">
              {phase === 'saved' && draftMatchesSaved
                ? text('Your discussion points are saved. ', 'Tus puntos de conversación están guardados. ')
                : text('Last confirmed submission: ', 'Último texto confirmado: ')}
              {text(...NOTIFICATION_COPY[submission.notification.state])}
            </p>
          ) : null}
          <details>
            <summary className="public-text-control touch-target font-data text-caption">{text('Last confirmed submission', 'Último texto confirmado')}</summary>
            <p className="mt-xs whitespace-pre-wrap break-words text-body text-text-primary">{submission.text}</p>
          </details>
          {!draftMatchesSaved
            ? <p className="text-body text-text-secondary">{text('Your current changes have not been saved.', 'Tus cambios actuales no están guardados.')}</p> : null}
        </div>
      ) : null}
      {pending && phase === 'uncertain' ? (
        <p className="text-body text-text-secondary">{text('Retry sends the previous text. Your current edits stay in the field.', 'Reintentar envía el texto anterior. Tus cambios actuales siguen en el campo.')}</p>
      ) : null}
      <div className="flex flex-wrap gap-sm">
        <button type="submit" className={primaryActionClass} disabled={!canSave && phase !== 'saving'}
          aria-disabled={phase === 'saving' || undefined} aria-busy={phase === 'saving'}>
          {phase === 'saving' ? text('Saving discussion points…', 'Guardando tus puntos de conversación…')
            : phase === 'uncertain' ? text('Retry previous save', 'Reintentar el envío anterior')
              : submission ? text('Replace saved discussion points', 'Reemplazar los puntos guardados')
                : text('Save discussion points', 'Guardar los puntos de conversación')}
        </button>
        {['load-error', 'uncertain', 'conflict'].includes(phase) ? (
          <button type="button" className={secondaryActionClass} onClick={load}>{text('Load current submission', 'Cargar el texto actual')}</button>
        ) : null}
      </div>
    </form>
  );
  return (
    <>
      {phase === 'loading' ? <LoadingState label={text('Loading saved discussion points…', 'Cargando tus puntos guardados…')} rows={0} /> : null}
      {phase === 'saving' ? <LoadingStateView label={text('Saving discussion points…', 'Guardando tus puntos de conversación…')} rows={0} stage={saveStage} clock={saveClock} /> : null}
      {form}
    </>
  );
}

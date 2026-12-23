import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PublicLink as Link } from '../PublicLink.jsx';
import Progress from '../Progress.jsx';
import LoadingState from '../LoadingState.jsx';
import { secondaryActionClass } from '../controlClasses.js';
import { speakerCompletion } from '../../lib/speakerCompletion.js';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { listSpeakerSessionMaterials } from '../../lib/speakerMaterialsApi.js';
import { selectOwnSpeakerSessions } from '../../lib/speakerSessions.js';

/** `onWaitingChange` says whether the checklist still waits for its first answer (#2396). */
export default function SpeakerActionItems({ speaker, scheduleData, eventConfig, user, refreshKey, onWaitingChange }) {
  const { text } = usePublicLanguage();
  const sessions = useMemo(
    () => selectOwnSpeakerSessions(scheduleData, speaker.speakerId, eventConfig),
    [scheduleData, speaker.speakerId, eventConfig],
  );
  const sessionIds = useMemo(() => [...new Set(sessions.map((session) => session.id))], [sessions]);
  const list = JSON.stringify([user?.uid ?? '', speaker.speakerId, sessionIds]);
  const scope = `${list}:${refreshKey}`;
  const request = useRef({ user, sessionIds });
  request.current = { user, sessionIds };
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState({ list: '', scope: '', status: 'loading', materialsBySession: {}, error: null });

  useEffect(() => {
    let current = true;
    const { user: requestUser, sessionIds: requestSessionIds } = request.current;
    // A new check of the same list keeps its rows until the answer: without
    // them, the sessions below would jump up and back (#2396).
    setLoad((previous) => (previous.list === list && previous.status === 'ready'
      ? previous
      : { list, scope, status: 'loading', materialsBySession: {}, error: null }));
    Promise.all(requestSessionIds.map(async (sessionId) => [
      sessionId,
      await listSpeakerSessionMaterials({ user: requestUser, sessionId }),
    ])).then(
      (entries) => {
        if (current) {
          setLoad({ list, scope, status: 'ready', materialsBySession: Object.fromEntries(entries), error: null });
        }
      },
      () => {
        if (current) {
          setLoad({ list, scope, status: 'error', materialsBySession: {}, error: true });
        }
      },
    );
    return () => { current = false; };
  }, [list, scope, attempt]);

  const ready = load.list === list && load.status === 'ready';
  const completion = ready
    ? speakerCompletion({ speaker, sessions, materialsBySession: load.materialsBySession })
    : null;
  const loading = !ready && (load.scope !== scope || load.status === 'loading');
  useLayoutEffect(() => {
    onWaitingChange?.(loading);
  }, [onWaitingChange, loading]);

  return (
    <section
      aria-labelledby="speaker-action-items-heading"
      className="mt-xl rounded-brand-lg border-hairline border-rule-hairline bg-surface-alt p-md"
    >
      <h2 id="speaker-action-items-heading" className="font-heading text-h3 font-semibold text-text-primary">
        {text('Your next steps', 'Tus próximos pasos')}
      </h2>
      <LoadingState
        key={`${list}:${attempt}`}
        active={loading}
        label={text('Checking your next steps…', 'Comprobando tus próximos pasos…')}
        completion={completion ? text('Your next steps are ready.', 'Tus próximos pasos están listos.') : ''}
        rows={0}
      />
      <div role="region" aria-label={text('Speaker checklist', 'Lista de tareas de ponente')} aria-busy={loading || load.scope !== scope}>
        {completion ? (
          <Progress value={completion.completed} max={completion.total} unit="items" done="complete" statement={text(undefined, `${completion.completed} de ${completion.total} tareas completas`)} className="mt-sm" />
        ) : null}
        {load.scope === scope && load.status === 'error' ? (
          <div className="mt-md">
            <p role="alert" className="text-body text-danger">{text('Your materials could not be checked.', 'No se pudieron comprobar tus materiales.')}</p>
            <button type="button" className={`${secondaryActionClass} mt-sm`} onClick={() => setAttempt((value) => value + 1)}>
              {text('Try again', 'Inténtalo de nuevo')}
            </button>
          </div>
        ) : null}
        {completion?.outstanding.length === 0 ? (
          <p className="mt-md text-body text-text-secondary">{text('Your speaker checklist is complete.', 'Tu lista de tareas de ponente está completa.')}</p>
        ) : completion ? (
          <ul className="mt-md divide-y divide-rule-hairline">
            {completion.outstanding.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-xs py-xs first:pt-0 last:pb-0">
                <span className="wrap-anywhere min-w-0 text-body text-text-primary">{text(item.label, item.labelEs)}</span>
                <Link to={item.to} aria-label={text(`Open ${item.label}`, `Abrir: ${item.labelEs}`)} className={secondaryActionClass}>{text('Open', 'Abrir')}</Link>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

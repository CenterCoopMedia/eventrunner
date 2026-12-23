import { useEffect, useMemo, useRef, useState } from 'react';
import { PublicLink as Link } from '../PublicLink.jsx';
import Progress from '../Progress.jsx';
import LoadingAnnouncement, { useWaitingDetails } from '../LoadingAnnouncement.jsx';
import { secondaryActionClass, textControlStateClass } from '../controlClasses.js';
import useLoadingStage from '../../lib/useLoadingStage.js';
import { speakerCompletion } from '../../lib/speakerCompletion.js';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { listSpeakerSessionMaterials } from '../../lib/speakerMaterialsApi.js';
import { selectOwnSpeakerSessions } from '../../lib/speakerSessions.js';

/**
 * The checklist has every row from the first draw. The answer about the
 * materials only marks rows as done, in the space each row already has, and
 * the line under the bar says "checking", the count or the failure. So the
 * sessions below never wait for the answer and never move (#2396).
 */
export default function SpeakerActionItems({ speaker, scheduleData, eventConfig, user, refreshKey }) {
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
    // A new check of the same list keeps its marks until the answer.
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
  const failed = load.scope === scope && load.status === 'error';
  const loading = !ready && !failed;
  const completion = speakerCompletion({ speaker, sessions, materialsBySession: ready ? load.materialsBySession : {} });
  const { stage, clock } = useLoadingStage({ active: loading, phase: `${list}:${attempt}`, report: false });
  const waitingDetails = useWaitingDetails();
  const checking = text('Checking your next steps…', 'Comprobando tus próximos pasos…');
  let statement;
  if (loading) {
    statement = waitingDetails[stage] ?? checking;
  } else if (failed) {
    statement = (
      <>
        <span role="alert" className="text-danger">{text('Your materials could not be checked.', 'No se pudieron comprobar tus materiales.')}</span>{' '}
        <button type="button" className={`${textControlStateClass} relative font-semibold text-text-primary underline before:absolute before:-inset-sm`} onClick={() => setAttempt((value) => value + 1)}>
          {text('Try again', 'Inténtalo de nuevo')}
        </button>
      </>
    );
  } else {
    statement = text(undefined, `${completion.completed} de ${completion.total} tareas completas`);
  }

  return (
    <section
      aria-labelledby="speaker-action-items-heading"
      className="mt-xl rounded-brand-lg border-hairline border-rule-hairline bg-surface-alt p-md"
    >
      <h2 id="speaker-action-items-heading" className="font-heading text-h3 font-semibold text-text-primary">
        {text('Your next steps', 'Tus próximos pasos')}
      </h2>
      <LoadingAnnouncement label={checking} stage={stage} clock={clock} active={loading}
        completion={ready ? text('Your next steps are ready.', 'Tus próximos pasos están listos.') : ''} />
      <div role="region" aria-label={text('Speaker checklist', 'Lista de tareas de ponente')} aria-busy={loading || load.scope !== scope}>
        {/* On a phone the failure and a long wait take two lines, so the line under the bar always has room for two. */}
        <Progress value={completion.completed} max={completion.total} unit="items" done="complete" statement={statement}
          className="mt-sm max-sm:[&_.progress-label]:min-h-[2lh]" />
        <ul className="mt-2xs divide-y divide-rule-hairline sm:mt-md">
          {completion.requirements.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-xs py-xs first:pt-0 last:pb-0">
              <span className="flex min-w-0 gap-xs text-body text-text-primary">
                <span aria-hidden="true" className="flex h-[1lh] shrink-0 items-center">
                  <span className={`grid size-[1.125rem] place-items-center rounded-brand border-hairline border-control text-caption font-bold leading-none ${item.complete ? 'bg-surface' : ''}`}>
                    {item.complete ? '✓' : null}
                  </span>
                </span>
                <span className="wrap-anywhere min-w-0">
                  {text(item.label, item.labelEs)}
                  {item.complete ? <span className="sr-only">{text(' (done)', ' (lista)')}</span> : null}
                </span>
              </span>
              <Link to={item.to} aria-label={text(`Open ${item.label}`, `Abrir: ${item.labelEs}`)} className={secondaryActionClass}>{text('Open', 'Abrir')}</Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

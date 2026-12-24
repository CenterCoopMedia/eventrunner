// The signed-in speaker's session hub (M12 issue #212).
//
// The session list comes from the public schedule projection and is joined to
// the account only by its canonical speaker id. Co-speakers resolve through
// speakers_public, never through another speaker's canonical profile.
import { dayLabel } from 'shared/dayLabel';
import { useEffect, useMemo, useRef, useState } from 'react';
import SectionHead from '../editorial/SectionHead.jsx';
import { SelectField } from '../forms/publicForm.jsx';
import { Tab, TabList, TabPanel, Tabs } from '../forms/Tabs.jsx';
import { useSessionSpeakerNames } from '../SessionCard.jsx';
import { sessionCancelled, sessionPlainTitle } from 'shared/sessionCancelled';
import { sessionRoom } from 'shared/venue';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { formatSessionTimeRange } from '../../lib/sessionTime.js';
import { selectOwnSpeakerSessions } from '../../lib/speakerSessions.js';
import SpeakerSessionMaterials from './SpeakerSessionMaterials.jsx';
import SpeakerDiscussionPoints, { useSpeakerDiscussion } from './SpeakerDiscussionPoints.jsx';

const TAB_IDS = Object.freeze(['details', 'co-speakers', 'materials', 'discussion']);

function Detail({ term, children, className = '' }) {
  return (
    <div className={className}>
      <dt className="font-data text-caption text-text-secondary">{term}</dt>
      <dd className="mt-2xs text-body text-text-primary">{children}</dd>
    </div>
  );
}

function SessionDetails({ eventConfig, session }) {
  const { text, language } = usePublicLanguage();
  const range = formatSessionTimeRange(eventConfig, session, language);
  const day = Array.isArray(eventConfig?.days)
    ? eventConfig.days.find((candidate) => candidate?.id === session.dayId)
    : null;

  return (
    <dl className="grid gap-md sm:grid-cols-2">
      {sessionCancelled(session) ? <Detail term={text('Status', 'Estado')} className="sm:col-span-2">{text('Cancelled. This session will not take place.', 'Cancelada. Esta sesión no se realizará.')}</Detail> : null}
      <Detail term={text('Time', 'Hora')}>
        {day?.label ? <span>{dayLabel(day.label, language)}</span> : null}
        {day?.label ? ' · ' : null}
        {range ? (
          <span className="font-mono">
            <time dateTime={range.startIso}>{range.startLabel}</time>
            {range.endLabel ? (
              <>
                –<time dateTime={range.endIso}>{range.endLabel}</time>
              </>
            ) : null}
            {range.zone ? <span className="ms-2xs">{range.zone}</span> : null}
          </span>
        ) : (
          text('To be announced', 'Por confirmar')
        )}
      </Detail>
      <Detail term={text('Room', 'Sala')}>{sessionRoom(eventConfig, session) || text('To be announced', 'Por confirmar')}</Detail>
      <Detail term={text('Format', 'Formato')}>{session.type || text('Not specified', 'Sin especificar')}</Detail>
      <Detail term={text('Description', 'Descripción')} className="sm:col-span-2">
        <span className="whitespace-pre-line text-pretty">
          {session.description || text('No description is available.', 'No hay descripción.')}
        </span>
      </Detail>
    </dl>
  );
}

function CoSpeakers({ session, speakerId }) {
  const { text } = usePublicLanguage();
  const publicSpeakers = useSessionSpeakerNames(session?.speakerIds);
  const coSpeakers = publicSpeakers.filter((speaker) => speaker.id !== speakerId);

  if (coSpeakers.length === 0) {
    return <p className="text-body text-text-secondary">{text('No co-speakers are listed for this session.', 'Esta sesión no tiene otros ponentes en el programa.')}</p>;
  }

  return (
    <ul className="divide-y divide-rule-hairline">
      {coSpeakers.map((speaker) => (
        <li key={speaker.id} className="py-xs first:pt-0 last:pb-0">
          <span className="text-body text-text-primary">{speaker.displayName}</span>
        </li>
      ))}
    </ul>
  );
}

export default function SpeakerSessionHub(props) {
  return <SpeakerSessionHubContent key={JSON.stringify([props.user?.uid ?? '', props.speakerId ?? ''])} {...props} />;
}

function SpeakerSessionHubContent({
  eventConfig, scheduleData, speakerId, user, requestedSessionId, requestedTab, navigationKey, onMaterialsChanged,
}) {
  const { text, language } = usePublicLanguage();
  const discussion = useSpeakerDiscussion({ user, speakerId });
  const sessions = useMemo(
    () => selectOwnSpeakerSessions(scheduleData, speakerId, eventConfig),
    [eventConfig, scheduleData, speakerId],
  );
  const [selectedId, setSelectedId] = useState(() => sessions[0]?.id ?? '');
  const [activeTab, setActiveTab] = useState(() => sessions.length ? 'details' : 'discussion');
  const openedFromLink = useRef(false);
  const selectedSession = sessions.find((session) => session.id === selectedId) ?? sessions[0] ?? null;
  const requestedTargetId = sessions.find((session) => session.id === requestedSessionId)?.id ?? null;

  // A live schedule can remove the selected row or the signed-in account can
  // change. Move the control to the first row from the new canonical list;
  // never keep displaying a session that no longer belongs to this speaker.
  useEffect(() => {
    const nextId = selectedSession?.id ?? '';
    if (selectedId !== nextId) setSelectedId(nextId);
    if (!selectedSession) setActiveTab('discussion');
  }, [selectedId, selectedSession]);

  useEffect(() => {
    if (requestedTab === 'materials' && requestedTargetId) {
      openedFromLink.current = true;
      setSelectedId(requestedTargetId);
      setActiveTab('materials');
    } else if (openedFromLink.current) {
      openedFromLink.current = false;
      setSelectedId('');
      setActiveTab('details');
    }
  }, [navigationKey, requestedTargetId, requestedTab]);

  return (
    <section aria-labelledby="speaker-sessions-heading" className="mt-xl">
      <SectionHead id="speaker-sessions-heading" title={text('Your sessions', 'Tus sesiones')} />
      <div className="mt-md">
        {selectedSession ? (
          <SelectField
            label={text('Session', 'Sesión')}
            value={selectedSession.id}
            onChange={setSelectedId}
            options={sessions.map((session) => ({ value: session.id, label: sessionPlainTitle(session, { language }) }))}
          />
        ) : (
          <p className="text-body text-text-secondary">{text('No sessions are assigned to you.', 'No tienes sesiones asignadas.')}</p>
        )}
        <div className="mt-md">
          <Tabs value={selectedSession ? activeTab : 'discussion'} onChange={setActiveTab}
            tabs={selectedSession ? TAB_IDS : ['discussion']}>
            <TabList label={selectedSession
              ? text('Session information and speaker discussion points', 'Información de la sesión y puntos de conversación')
              : text('Speaker discussion points', 'Puntos de conversación')}>
              {selectedSession ? (
                <>
                  <Tab id="details">{text('Details', 'Detalles')}</Tab>
                  <Tab id="co-speakers">{text('Co-speakers', 'Otros ponentes')}</Tab>
                  <Tab id="materials">{text('Materials', 'Materiales')}</Tab>
                </>
              ) : null}
              <Tab id="discussion">{text('Discussion points', 'Puntos de conversación')}</Tab>
            </TabList>
            <TabPanel id="discussion">
              <SpeakerDiscussionPoints discussion={discussion} />
            </TabPanel>
            {selectedSession ? (
              <>
                <TabPanel id="details">
                  <SessionDetails eventConfig={eventConfig} session={selectedSession} />
                </TabPanel>
                <TabPanel id="co-speakers">
                  <CoSpeakers session={selectedSession} speakerId={speakerId} />
                </TabPanel>
                <TabPanel id="materials">
                  <SpeakerSessionMaterials
                    key={`${speakerId}:${selectedSession.id}`}
                    sessionId={selectedSession.id}
                    speakerId={speakerId}
                    onMaterialsChanged={onMaterialsChanged}
                  />
                </TabPanel>
              </>
            ) : null}
          </Tabs>
        </div>
      </div>
    </section>
  );
}

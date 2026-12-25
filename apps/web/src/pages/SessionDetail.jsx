// SessionDetail — one published session at /schedule/:sessionId (issue #16).
// Feature-gated by config/features.schedule, same as Schedule.jsx (direct
// navigation bypasses the nav, so the route itself must gate too, matching
// the Speakers.jsx pattern). A session id that does not resolve to a
// visible cmsSchedule doc 404s here rather than rendering a blank page.
import { dayLabel } from 'shared/dayLabel';
import { useEffect, useState } from 'react';
import { useLocation, useParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { usePublicContent as useContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useEventClock } from '../hooks/useEventClock.js';
import { useMyBookmarks } from '../hooks/useMyBookmarks.js';
import EmptyState from '../components/EmptyState.jsx';
import { SpeakerNames, useSessionSpeakerNames } from '../components/SessionCard.jsx';
import SessionActions from '../components/session/SessionActions.jsx';
import ShareLink from '../components/ShareLink.jsx';
import SessionFormat from '../components/session/SessionFormat.jsx';
import SessionState from '../components/session/SessionState.jsx';
import ZoneSwitch from '../components/schedule/ZoneSwitch.jsx';
import SessionMaterialsList from '../components/SessionMaterialsList.jsx';
import { eventIsArchived, isBackIssue } from '../lib/backIssue.js';
import { longestWord } from '../lib/longestWord.js';
import { sessionCancelled, sessionPlainTitle } from 'shared/sessionCancelled';
import { resolveSiteStyle } from 'shared/themeAppearance';
import { sessionRoom } from 'shared/venue';
import { sessionStateOf } from '../lib/scheduleState.js';
import { formatSessionTimeRange } from '../lib/sessionTime.js';
import { useScheduleZone } from '../lib/scheduleZone.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import { useDocumentDescription } from '../lib/useDocumentDescription.js';
import { primaryActionClass } from '../components/controlClasses.js';
import { useRouteResult } from '../lib/routeResult.js';
import { useContentWait } from '../components/useContentWait.jsx';

/** The longest the end of the page waits for the parts that can still add to it. */
const END_WAIT_MS = 3_000;

function NotFoundState({ search }) {
  const { text } = usePublicLanguage();
  return (
    <EmptyState
      page
      title={text('This session is not available', 'Esta sesión no está disponible')}
      description={text('It may not be published yet, or the link may be out of date.', 'Es posible que aún no se haya publicado o que el enlace ya no esté vigente.')}
      action={
        <Link
          to={{ pathname: '/schedule', search }}
          className={primaryActionClass}
        >
          {text('Back to the schedule', 'Volver al programa')}
        </Link>
      }
    />
  );
}

export default function SessionDetail() {
  const { language, text } = usePublicLanguage();
  const { sessionId } = useParams();
  // The published theme alone: a site that took the choice back has no field,
  // and the build's own theme must not bring it back.
  const { eventConfig, features, publicTheme } = useEventConfig();
  const saveFirst = resolveSiteStyle(publicTheme).sessionPage === 'save-first';
  const { timeConfig, zoneSwitch } = useScheduleZone(eventConfig);
  const { scheduleData } = useContent();
  const { bookmarkedIds } = useMyBookmarks();
  // The schedule list already refreshes from this clock. A detail page left
  // open past the day end has to drop its live controls on the same tick.
  const now = useEventClock();
  // Carries ?preview=1 (and any other query string) back to /schedule —
  // without this, an admin previewing drafts loses the preview the moment
  // they click "back to the schedule" (spec: matches SessionCard.jsx's
  // detail-link fix for the same round trip).
  const { search, hash } = useLocation();

  // Looked up here, ahead of every early return, so useSessionSpeakerNames
  // (a hook) is called unconditionally — React's rules of hooks forbid
  // calling it only on the "found" branch below.
  const session = scheduleData.find((s) => s.id === sessionId && s.visible);
  const speakerNames = useSessionSpeakerNames(session?.speakerIds);
  // Gated on the feature as well as on the record: with the schedule
  // switched off this route renders "not available", and a tab naming a
  // session over that page would advertise what the event has turned off.
  // The server refuses the same route for the same reason.
  useDocumentTitle(features.schedule ? sessionPlainTitle(session, { language }) : null);
  useDocumentDescription(eventConfig, features.schedule ? session?.description : null);

  useRouteResult(features.schedule && Boolean(session));
  const waiting = useContentWait('cmsSchedule');

  // The reactions and the materials list come with live answers and add to
  // the page. The end of the page is drawn after them, so it does not move.
  const [reactionsWaiting, setReactionsWaiting] = useState(false);
  const [materialsWaiting, setMaterialsWaiting] = useState(false);
  const [waitedFor, setWaitedFor] = useState(null);
  const endWaiting = reactionsWaiting || materialsWaiting;
  const held = endWaiting && waitedFor !== sessionId;
  useEffect(() => {
    if (!endWaiting) return undefined;
    const timer = setTimeout(() => setWaitedFor(sessionId), END_WAIT_MS);
    return () => clearTimeout(timer);
  }, [endWaiting, sessionId]);

  if (!features.schedule) {
    return (
      <EmptyState
        page
        title={text('This event doesn’t have a public schedule', 'Este evento no tiene un programa público')}
        description={text('Everything else about the event is on the home page.', 'El resto de la información del evento está en la página de inicio.')}
        action={
          <Link to="/" className={primaryActionClass}>
            {text('Go to the home page', 'Ir a la página de inicio')}
          </Link>
        }
      />
    );
  }

  if (!session && waiting) return waiting;
  if (!session) return <NotFoundState search={search} />;

  const cancelled = sessionCancelled(session);
  const room = sessionRoom(eventConfig, session);
  const range = formatSessionTimeRange(timeConfig, session, language);
  const day = Array.isArray(eventConfig.days)
    ? eventConfig.days.find((d) => d?.id === session.dayId)
    : null;
  // Same rule as the schedule list. A past day or an archived event keeps
  // the recording and drops the controls that act on a live event.
  const backIssue = day ? isBackIssue(day, eventConfig, now) : eventIsArchived(eventConfig, now);

  const actions = { surface: 'detail', session, eventConfig, features, bookmarked: bookmarkedIds.has(session.id), backIssue };
  const share = (
    <ShareLink className={saveFirst ? '' : 'mt-sm'} asText={saveFirst} path={`/schedule/${encodeURIComponent(session.id)}`} title={session.title}
      shareLabel={text('Share session', 'Compartir sesión')} copyLabel={text('Copy session link', 'Copiar enlace de la sesión')} />
  );

  return (
    <article>
      <p className="mb-md">
        <Link
          to={{ pathname: '/schedule', search }}
          className="font-data text-caption font-semibold text-text-secondary hover:text-text-primary hover:underline"
        >
          {text('← Back to the schedule', '← Volver al programa')}
        </Link>
      </p>
      <header className="session-head">
        <div className="[container-type:inline-size] flex flex-wrap items-baseline gap-x-sm gap-y-2xs">
          <h1 lang={session.publicLanguage} style={{ '--title-word-chars': longestWord(session.title) }} className="title-fits-words font-heading font-semibold text-text-primary">{session.title}</h1>
          <SessionFormat format={session.type} />
          <SessionState state={sessionStateOf(eventConfig, session, now)} />
        </div>
        {cancelled ? (
          <p className="mt-xs text-body text-text-primary">
            {text('This session is cancelled. It will not take place.', 'Esta sesión está cancelada. No se realizará.')}
          </p>
        ) : null}
        <p className="session-head__when mt-2xs font-data text-caption text-text-secondary">
          {day ? <span>{dayLabel(day.label, language)}</span> : null}
          {day && range ? ' · ' : null}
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
          ) : !day ? (
            text('Time to be announced', 'Hora por confirmar')
          ) : null}
        </p>
        {room ? (
          <p className="session-head__when mt-2xs font-data text-caption text-text-secondary">{room}</p>
        ) : null}
        {range ? <ZoneSwitch zoneSwitch={zoneSwitch} /> : null}
        <SpeakerNames speakers={speakerNames} features={features} />
        {saveFirst ? (
          <div className="mt-sm flex flex-wrap items-start gap-x-md gap-y-2xs">
            <SessionActions {...actions} part="keep" />
            {share}
          </div>
        ) : share}
      </header>

      {session.description ? (
        <p lang={session.publicLanguage} className="mt-md whitespace-pre-line text-body text-text-secondary text-pretty">
          {session.description}
        </p>
      ) : null}

      {/* Every control this session has, on the page the session owns —
          the reactions among them (components/session/SessionActions.jsx).
          A schedule row carries none of this beyond a bookmark and a way
          in. */}
      <div className="mt-lg">
        <SessionActions {...actions} part={saveFirst ? 'react' : 'all'} onReactionsWaitingChange={setReactionsWaiting} />
      </div>

      {/* While it is held, it marks the page as loading, so the footer stays
          back (index.css). A link to the materials does not wait: ScrollReset
          opens the page at its top when that place is not there after three
          seconds. */}
      <div hidden={held && !hash} data-page-load={held ? '' : undefined} data-loading-stage={held ? 'initial' : undefined}>
        <SessionMaterialsList session={session} features={features} onWaitingChange={setMaterialsWaiting} />
      </div>
    </article>
  );
}

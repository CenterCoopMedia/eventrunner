// The public shared schedule page at /schedule/user/:uid (issue #173).
//
// IT READS THE PROJECTION AND NOTHING ELSE. The schedule is authorized by
// schedule_shares/{uid}'s own scheduleVisibility — never by the profile's
// visibility, and never from users_public, because a public profile says
// nothing about whether the person ever consented to share their sessions.
// A viewer permitted by the projection's own field gets the sessions,
// rendered as the same ruled rows the schedule draws. Anyone else gets the
// reason, stated as the privacy fact it is.
//
// ONE ANSWER FOR THE SIGNED OUT. The rules refuse a signed-out reader a
// private schedule, an attendees-only one and one that does not exist in the
// same way, so the page cannot know which it is. It says that signing in may
// help, and offers it here. The words are the same for all three, so they
// cannot confirm that the account exists.
//
// NOTHING AT ALL FOR THE UNCONSENTED. A signed-in reader whose uid has no
// projection document sees no schedule and no reason: an answer that reads as
// privacy would read as a fact about the owner. The listener's refusal (the
// rules deny a read the projection withholds) lands on the same denial path
// as a private schedule: the reason, never the sessions.
import { dayLabel } from 'shared/dayLabel';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicContent as useContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { useEventClock } from '../hooks/useEventClock.js';
import { useMyBookmarks } from '../hooks/useMyBookmarks.js';
import { useMaterialsSettled } from '../hooks/useSessionMaterials.js';
import { subscribeScheduleShare } from '../lib/scheduleShareSource.js';
import EmptyState from '../components/EmptyState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import SessionCard from '../components/SessionCard.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import { isBackIssue } from '../lib/backIssue.js';
import { formatDayDate } from '../lib/eventTime.js';
import { sortSessions } from '../lib/scheduleView.js';
import { reloadPage } from '../lib/pageReload.js';
import { primaryActionClass } from '../components/controlClasses.js';
import { useRouteResult } from '../lib/routeResult.js';
import { useContentPending } from '../components/useContentWait.jsx';
import LoadingState from '../components/LoadingState.jsx';

export default function SharedSchedule() {
  const { language, text } = usePublicLanguage();
  const { uid } = useParams();
  const { user, loading: authLoading } = useAuth();
  const { eventConfig, features } = useEventConfig();
  const { scheduleData } = useContent();
  const materialsSettled = useMaterialsSettled(Boolean(features.schedule && features.sessionMaterials));
  const { attendeeAccess, profileReady, profileConfirmed, profileFailed } = useProfile();
  const { bookmarkedIds, loading: bookmarksLoading } = useMyBookmarks();
  // An attendee whose account is still loading has no access yet, so an
  // earlier answer would tell them that the schedule is not shared with them.
  // The server can also confirm that an account has no profile. After a failed
  // account read, a public schedule opens as it does for a visitor. One for
  // attendees keeps waiting, because the account may well have access.
  const accountUnknown = Boolean(user && !profileReady && !profileConfirmed);
  const checkingAccount = authLoading || (accountUnknown && !profileFailed);
  // Same clock as the schedule list, so a shared page left open past the
  // day end drops bookmark and calendar controls without a reload.
  const now = useEventClock();
  // undefined = still loading; null = no projection document at all.
  const [share, setShare] = useState(undefined);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    setShare(undefined);
    setDenied(false);
    if (!uid || checkingAccount) return undefined;
    return subscribeScheduleShare(
      uid,
      (next) => {
        setShare(next);
        setDenied(false);
      },
      () => {
        // The rules refused this viewer: the same answer privacy gives.
        setDenied(true);
      },
    );
  }, [uid, user?.uid, attendeeAccess, checkingAccount]);

  const days = useMemo(
    () =>
      Array.isArray(eventConfig.days)
        ? eventConfig.days.filter((day) => day && typeof day.id === 'string')
        : [],
    [eventConfig.days],
  );

  const byDay = useMemo(() => {
    if (!share || !Array.isArray(share.sessionIds) || share.sessionIds.length === 0) {
      return new Map();
    }
    const wanted = new Set(share.sessionIds);
    const grouped = new Map();
    for (const session of scheduleData) {
      if (!session.visible || !wanted.has(session.id)) continue;
      const list = grouped.get(session.dayId) ?? [];
      list.push(session);
      grouped.set(session.dayId, list);
    }
    for (const [dayId, list] of grouped) grouped.set(dayId, sortSessions(list));
    return grouped;
  }, [share, scheduleData]);

  useRouteResult(features.schedule && Boolean(share) && !denied
    && (share.scheduleVisibility === 'public' || (share.scheduleVisibility === 'attendees_only' && Boolean(user) && Boolean(attendeeAccess))));
  const { pending: schedulePending, onRetry: retrySchedule } = useContentPending('cmsSchedule');

  if (!features.schedule) {
    return (
      <EmptyState
        page
        title={text('This event doesn’t have a public schedule', 'Este evento no tiene un programa público')}
        description={text('Everything else about the event is on the home page.', 'Encontrarás todo lo demás del evento en la página de inicio.')}
        action={
          <Link to="/" className={primaryActionClass}>
            {text('Go to the home page', 'Ir a la página de inicio')}
          </Link>
        }
      />
    );
  }

  // A row's bookmark control changes its words when the account and its saves
  // arrive, and the materials count adds a link. Each can add or remove a line,
  // so the rows wait for them.
  const accessUnknown = accountUnknown && !attendeeAccess && !denied && share?.scheduleVisibility === 'attendees_only';
  if (checkingAccount || accessUnknown || (share === undefined && !denied) || (share && ((user && bookmarksLoading) || !materialsSettled))) {
    return (
      <PageWait label={text('Loading the shared schedule…', 'Cargando el programa compartido…')} phase={uid} recover onRetry={reloadPage} />
    );
  }

  if (!user && (denied || share?.scheduleVisibility !== 'public')) {
    // Inline, like the speaker profile: signing in reads the schedule again here.
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('You may need to sign in to see this schedule', 'Es posible que debas iniciar sesión para ver este programa')}</h1>
        <p className="mt-xs text-body text-text-secondary text-pretty">
          {text('Some schedules are shared only with attendees. If this is one of them, sign in below with your attendee account to see it.', 'Algunos programas se comparten solo con asistentes. Si este es uno de ellos, inicia sesión abajo con tu cuenta de asistente para verlo.')}
        </p>
        <div className="mt-lg"><SignInPanel /></div>
      </article>
    );
  }

  // No projection document: an owner who never consented, a mistyped link,
  // or an account that does not exist — all render nothing at all, so the
  // page cannot confirm that the account exists.
  if (share === null) {
    return null;
  }

  // A refusal from the rules is privacy's own answer, whatever the
  // document would have said.
  if (denied || share === undefined) {
    return (
      <EmptyState
        page
        title={text('This schedule is private', 'Este programa es privado')}
        description={text('The person who shared this link has kept their schedule private.', 'La persona que compartió este enlace mantiene su programa en privado.')}
      />
    );
  }

  const visibility = typeof share.scheduleVisibility === 'string' ? share.scheduleVisibility : 'private';
  const permitted =
    !denied &&
    (visibility === 'public' ||
      (visibility === 'attendees_only' && Boolean(user) && attendeeAccess));

  if (!permitted) {
    return (
      <EmptyState
        page
        title={visibility === 'attendees_only' ? text('This schedule is shared with attendees', 'Este programa se comparte con asistentes') : text('This schedule is private', 'Este programa es privado')}
        description={
          visibility === 'attendees_only'
            ? text('Your registration does not have attendee access, so this schedule is not shared with you.', 'Tu inscripción no tiene acceso de asistente, así que este programa no se comparte contigo.')
            : text('The person who shared this link has kept their schedule private.', 'La persona que compartió este enlace mantiene su programa en privado.')
        }
      />
    );
  }

  const ownerName = typeof share.displayName === 'string' && share.displayName ? share.displayName : null;
  const sharedDays = days.filter((day) => (byDay.get(day.id) ?? []).length > 0);
  const pastDays = new Set(sharedDays.filter((day) => isBackIssue(day, eventConfig, now, scheduleData)));

  // Saved sessions that the schedule has not answered for yet wait for it.
  const waitingSchedule = schedulePending && sharedDays.length === 0 && share.sessionIds?.length > 0;

  return (
    <article>
      <header>
        <h1 className="font-heading text-h1 font-semibold text-text-primary">
          {ownerName ? text(`${ownerName}’s schedule`, `Programa de ${ownerName}`) : text('This attendee', 'Programa de una persona que asiste')}
        </h1>
        <p className="mt-2xs font-data text-caption text-text-secondary">
          {text('The sessions this attendee saved, shared by them.', 'Las sesiones que esta persona guardó y decidió compartir.')}
        </p>
      </header>

      {waitingSchedule ? (
        <div className="mt-lg">
          <LoadingState pageLoad shape="schedule" label={text('Loading the schedule…', 'Cargando el programa…')} recover onRetry={retrySchedule} />
        </div>
      ) : sharedDays.length === 0 ? (
        <div className="mt-lg">
          <EmptyState
            title={text('No saved sessions to show', 'No hay sesiones guardadas para mostrar')}
            description={text('This attendee hasn’t saved any published sessions yet.', 'Esta persona todavía no guardó ninguna sesión publicada.')}
          />
        </div>
      ) : (
        sharedDays.map((day) => (
          <section key={day.id} aria-labelledby={`shared-day-${day.id}`} className="mt-xl">
            <SectionHead
              variant="folio"
              level={2}
              id={`shared-day-${day.id}`}
              title={dayLabel(day.label, language)}
              folio={
                formatDayDate(day, eventConfig.timezone, language) ? (
                  <time dateTime={day.date}>{formatDayDate(day, eventConfig.timezone, language)}</time>
                ) : null
              }
            />
            {/* The same rows the schedule draws (issue #173): one session
                card per saved session, with the viewer's own bookmark
                state, and no gap because every row carries its rule. */}
            <ul className="mt-sm">
              {(byDay.get(day.id) ?? []).map((session) => (
                <SessionCard
                  key={session.id}
                  session={session}
                  eventConfig={eventConfig}
                  features={features}
                  bookmarked={bookmarkedIds.has(session.id)}
                  backIssue={pastDays.has(day)}
                />
              ))}
            </ul>
          </section>
        ))
      )}
    </article>
  );
}

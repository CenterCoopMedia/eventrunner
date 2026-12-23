// MySchedule renders account saves and any browser saves still awaiting
// import. Signed-out and ineligible readers use only the device list.
//
// Editorial base restyle (design brief §2.1, §5.1): the day head is the same
// folio-on-a-rule SectionHead device Schedule.jsx uses, and the page actions
// are ruled rectangles rather than filled pill buttons.
import { Fragment, useMemo, useState, useSyncExternalStore } from 'react';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { functionsOrigin } from '../lib/firebaseSettings.js';
import { usePublicContent as useContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { useEventClock } from '../hooks/useEventClock.js';
import { useMyBookmarks } from '../hooks/useMyBookmarks.js';
import { useMaterialsSettled } from '../hooks/useSessionMaterials.js';
import { useDeviceBookmarks } from '../hooks/useDeviceBookmarks.js';
import EmptyState from '../components/EmptyState.jsx';
import LoadingState from '../components/LoadingState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import SessionCard from '../components/SessionCard.jsx';
import ZoneSwitch from '../components/schedule/ZoneSwitch.jsx';
import SessionNote from '../components/session/SessionNote.jsx';
import ShareSchedule from '../components/schedule/ShareSchedule.jsx';
import CalendarAddressCard from '../components/schedule/CalendarAddressCard.jsx';
import CalendarSyncCard from '../components/schedule/CalendarSyncCard.jsx';
import SchedulePrint from '../components/SchedulePrint.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import TransferLine from '../components/TransferLine.jsx';
import { isBackIssue } from '../lib/backIssue.js';
import { formatDayDate } from '../lib/eventTime.js';
import { resolveTracks } from '../lib/scheduleTracks.js';
import { sortSessions } from '../lib/scheduleView.js';
import { eventZoneName, useScheduleZone } from '../lib/scheduleZone.js';
import { buildIcsCalendar, downloadIcs, icsFileName } from '../utils/calendar.js';
import { downloadMySchedulePdf, SchedulePdfError } from '../lib/schedulePdf.js';
import { sessionCancelled } from 'shared/sessionCancelled';
import { sessionMovement } from 'shared/venue';
import { primaryActionClass, quietActionClass } from '../components/controlClasses.js';
import { useRouteResult, useRouteSignIn } from '../lib/routeResult.js';
import { useContentPending } from '../components/useContentWait.jsx';

function subscribeOnline(onChange) {
  globalThis.addEventListener('online', onChange);
  globalThis.addEventListener('offline', onChange);
  return () => {
    globalThis.removeEventListener('online', onChange);
    globalThis.removeEventListener('offline', onChange);
  };
}

// THIS IS THE ONE LIST A TRANSFER BELONGS IN (design brief §4.6;
// shared/venue.cjs).
//
// A recorded movement says what it costs to go from one place to another.
// It does not say that this reader is going. On the full schedule nobody
// is: a reader scanning the programme skipped that session, or is
// following one track out of five, and a transfer line between two
// consecutive rows would be the old inference wearing better data.
//
// Here the reader has said it themselves. These are the sessions THEY
// bookmarked, grouped by day and in programme order, so consecutive
// entries are an itinerary they wrote. Between two of them the site may
// state the walk — if, and only if, somebody recorded that exact move.
// Where nothing was recorded the gap says nothing, which is what an
// unrecorded route honestly looks like.

export default function MySchedule() {
  const { language, text } = usePublicLanguage();
  const { eventConfig, features } = useEventConfig();
  const { timeConfig, zoneSwitch } = useScheduleZone(eventConfig);
  const { scheduleData } = useContent();
  const { user, loading: authLoading } = useAuth();
  const { attendeeAccess, profileReady, profileFailed } = useProfile();
  const { bookmarkedIds: accountBookmarkedIds, loading: bookmarksLoading } = useMyBookmarks();
  const device = useDeviceBookmarks();
  // After a failed account read, saves in this browser can still be shown. With
  // none, the page keeps waiting: an empty schedule could be a wrong answer.
  const accountUnread = Boolean(user && !profileReady && profileFailed && device.ids.length > 0);
  const profileLoading = Boolean(user && !profileReady && !accountUnread);
  const deviceOnly = !user || !attendeeAccess;
  const available = features.schedule && features.sessionBookmarks;
  const materialsSettled = useMaterialsSettled(Boolean(available && features.sessionMaterials));
  const checkingAccount = authLoading || profileLoading;
  const offline = useSyncExternalStore(subscribeOnline, () => navigator.onLine === false, () => false);
  const loadingSchedule = !deviceOnly && bookmarksLoading;
  // The schedule, or the empty state that says nothing is bookmarked, is the content.
  // A signed-out reader whose browser keeps no bookmarks sees a sign-in
  // prompt instead, which says so.
  useRouteResult(available && (Boolean(user) || device.available));
  useRouteSignIn(available && !checkingAccount && !user && !device.available, text('Sign in to see your schedule.', 'Inicia sesión para ver tu programa.'));
  const bookmarkedIds = useMemo(() => new Set([
    ...(deviceOnly ? [] : accountBookmarkedIds), ...device.ids,
  ]), [deviceOnly, accountBookmarkedIds, device.ids]);
  // Same clock as the schedule list, so a page left open past the day end
  // drops bookmark and calendar controls without a reload.
  const now = useEventClock();
  // The personal PDF request's state (issue #171): the only local state on
  // the page.
  const [pdfState, setPdfState] = useState({ status: 'idle', message: '' });

  /** Ask the server for this caller's own bookmarked programme. */
  async function onDownloadPdf() {
    setPdfState({ status: 'loading', message: '' });
    try {
      await downloadMySchedulePdf({ origin: functionsOrigin(), user, language, text });
      setPdfState({ status: 'idle', message: '' });
    } catch (err) {
      setPdfState({
        status: 'error',
        message: err instanceof SchedulePdfError
          ? err.message
          : text('Your schedule PDF could not be generated.', 'No se pudo descargar tu programa en PDF. Vuelve a intentarlo.'),
      });
    }
  }

  const days = useMemo(
    () =>
      Array.isArray(eventConfig.days)
        ? eventConfig.days.filter((d) => d && typeof d.id === 'string')
        : [],
    [eventConfig.days],
  );
  const dayIds = useMemo(() => new Set(days.map((d) => d.id)), [days]);

  const myByDay = useMemo(() => {
    const grouped = new Map();
    for (const session of scheduleData) {
      if (!session.visible || !bookmarkedIds.has(session.id)) continue;
      // A bookmarked session whose configured day was since removed from
      // config/event.days (an admin edit, independent of the session's own
      // dayId) is orphaned: grouping it under a day id nothing in `days`
      // matches would make it count toward `mySessions.length` — skipping
      // the "no bookmarks" empty state — while never being rendered under
      // any <section>, since the render below iterates `days`, not this
      // map's keys. That combination is a blank page under the header, not
      // a soft failure. Drop it here instead, so "has bookmarks" and
      // "renders bookmarks" stay the same fact.
      if (!dayIds.has(session.dayId)) continue;
      const list = grouped.get(session.dayId) ?? [];
      list.push(session);
      grouped.set(session.dayId, list);
    }
    for (const [dayId, list] of grouped) grouped.set(dayId, sortSessions(list));
    return grouped;
  }, [scheduleData, bookmarkedIds, dayIds]);

  // Flattened for bulk ICS export — day order doesn't matter there, so this
  // reads straight off myByDay's values rather than depending on `days`
  // (recomputed each render; keeping it out of this memo's deps avoids that
  // churn without needing its own memo).
  const mySessions = useMemo(() => Array.from(myByDay.values()).flat(), [myByDay]);
  const accountSessions = useMemo(() => mySessions.filter((session) => accountBookmarkedIds.has(session.id)), [mySessions, accountBookmarkedIds]);
  // The handout is in event time, as the program's is, and says so.
  const myDays = useMemo(() => days.filter((day) => myByDay.has(day.id)), [days, myByDay]);
  const columns = useMemo(() => resolveTracks(eventConfig), [eventConfig]);
  const eventZone = useMemo(() => eventZoneName(eventConfig), [eventConfig]);
  const { pending: schedulePending, onRetry: retrySchedule } = useContentPending('cmsSchedule');

  if (!available) {
    return (
      <EmptyState
        page
        title={text('This event doesn’t have a personal schedule', 'Este evento no tiene un programa personal')}
        description={text('Everything else about the event is on the schedule page.', 'Encontrarás todo lo demás del evento en la página del programa.')}
        action={
          <Link to="/schedule" className={primaryActionClass}>
            {text('Go to the schedule', 'Ir al programa')}
          </Link>
        }
      />
    );
  }

  // A saved copy opened offline cannot confirm the account (#1921): the
  // profile waits for the server. Say so instead of loading without end.
  if (checkingAccount && offline) {
    return (
      <EmptyState
        page
        title={text('Your schedule needs a connection', 'Tu programa necesita conexión')}
        description={text('Your account’s saved sessions load when this device is back online.', 'Las sesiones guardadas en tu cuenta se cargarán cuando este dispositivo vuelva a tener conexión.')}
        action={
          <Link to="/schedule" className={primaryActionClass}>
            {text('Go to the schedule', 'Ir al programa')}
          </Link>
        }
      />
    );
  }

  if (checkingAccount) {
    return (
      <PageWait label={text('Loading your schedule…', 'Cargando tu programa…')} />
    );
  }

  if (!user && !device.available) {
    return (
      <EmptyState
        page
        title={text('Sign in to see your schedule', 'Inicia sesión para ver tu programa')}
        description={text('Bookmark sessions from the schedule page and they’ll show up here.', 'Guarda sesiones en la página del programa y aparecerán aquí.')}
        action={
          <Link to="/signin" className={primaryActionClass}>
            {text('Sign in', 'Iniciar sesión')}
          </Link>
        }
      />
    );
  }

  // Bookmarks that the schedule has not answered for yet wait for it.
  const waitingSchedule = schedulePending && mySessions.length === 0 && bookmarkedIds.size > 0;
  // The cards under the rows wait with them, so that the rows cannot move them.
  const rowsWait = loadingSchedule || waitingSchedule || (mySessions.length > 0 && !materialsSettled);

  return (
    <article>
      <header className="flex flex-wrap items-baseline justify-between gap-md">
        <div>
          <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('My schedule', 'Mi programa')}</h1>
          <p className="mt-2xs font-data text-caption text-text-secondary">
            {deviceOnly ? text('These sessions are saved only in this browser. Browser settings may clear them.', 'Estas sesiones están guardadas solo en este navegador. La configuración del navegador puede borrarlas.')
              : text('Sessions you’ve bookmarked, across every day.', 'Las sesiones que guardaste, de todos los días.')}
          </p>
          {user && !attendeeAccess ? (
            <p className="mt-2xs text-body text-text-secondary">
              {accountUnread ? text(
                'Your account could not be loaded. Sessions saved to it are not shown here yet.',
                'No se pudo cargar tu cuenta. Las sesiones guardadas en ella todavía no aparecen aquí.',
              ) : text(
                'This account does not have attendee access. Your browser saves stay on this device.',
                'Esta cuenta no tiene acceso de asistente. Las sesiones guardadas en el navegador se quedan en este dispositivo.',
              )}
            </p>
          ) : null}
          {!deviceOnly && device.ids.length > 0 ? (
            <p className="mt-2xs text-body text-text-secondary">
              {text(
                `${device.ids.length} browser ${device.ids.length === 1 ? 'save has' : 'saves have'} not been added to your account.`,
                device.ids.length === 1
                  ? 'Hay 1 sesión guardada en este navegador que no está en tu cuenta.'
                  : `Hay ${device.ids.length} sesiones guardadas en este navegador que no están en tu cuenta.`,
              )}{' '}
              {text(
                'The PDF, sharing and calendar sync use sessions already saved to your account.',
                'El PDF, el enlace para compartir y la sincronización del calendario usan las sesiones guardadas en tu cuenta.',
              )}
            </p>
          ) : null}
        </div>
        <div className="no-print flex flex-wrap items-center gap-xs">
          <Link to="/schedule" className={quietActionClass}>
            {text('Full schedule', 'Programa completo')}
          </Link>
          {features.icsExport ? (
            <button
              type="button"
              disabled={loadingSchedule}
              onClick={() => downloadIcs(icsFileName('my-schedule'), buildIcsCalendar(eventConfig, mySessions))}
              className={quietActionClass}
            >
              {text('Download my schedule (.ics)', 'Descargar mi programa (.ics)')}
            </button>
          ) : null}
          {/* The personal PDF (issue #171): the server reads the caller's
              own bookmarks behind the verified token, so the button carries
              nothing but the request. The same flag gates the public PDF. */}
          {features.schedulePdf && !deviceOnly && accountSessions.length > 0 ? (
            <button
              type="button"
              onClick={onDownloadPdf}
              disabled={pdfState.status === 'loading'}
              className={quietActionClass}
            >
              {text('Download my schedule (PDF)', 'Descargar mi programa (PDF)')}
            </button>
          ) : null}
          {pdfState.status === 'error' ? (
            <p role="alert" className="basis-full font-data text-caption text-danger">
              {pdfState.message}
            </p>
          ) : null}
        </div>
      </header>

      {rowsWait ? (
        <div className="mt-lg">
          <LoadingState pageLoad shape="schedule" label={text('Loading your schedule…', 'Cargando tu programa…')}
            recover={waitingSchedule} onRetry={waitingSchedule ? retrySchedule : undefined} />
        </div>
      ) : mySessions.length === 0 ? (
        <div className="mt-lg">
          <EmptyState
            title={text('No bookmarked sessions yet', 'Todavía no guardaste sesiones')}
            description={text('Browse the schedule and bookmark the sessions you don’t want to miss.', 'Mira el programa y guarda las sesiones que no te quieres perder.')}
            action={
              <Link to="/schedule" className={primaryActionClass}>
                {text('Browse the schedule', 'Ver el programa')}
              </Link>
            }
          />
        </div>
      ) : (
        <>
        <ZoneSwitch zoneSwitch={zoneSwitch} />
        <div className="no-print">
        {myDays.map((day) => (
            // The Atlas sheet, on the one surface that holds a programme
            // (owner review, 2026-08-27). See Schedule.jsx for the rule.
            <section key={day.id} aria-labelledby={`my-day-${day.id}`} className="map-grid mt-xl">
              {/* The same folio-on-a-rule day head Schedule.jsx uses (brief
                  §2.1): the standing head of the day, with the date sitting
                  on the same rule rather than stacked above it. */}
              <SectionHead
                variant="folio"
                level={2}
                id={`my-day-${day.id}`}
                title={day.label}
                folio={
                  formatDayDate(day, eventConfig.timezone, language) ? (
                    <time dateTime={day.date}>{formatDayDate(day, eventConfig.timezone, language)}</time>
                  ) : null
                }
              />
              {/* No gap between rows: each SessionCard opens with its own
                  hairline, so the rules ARE the separation (brief §2.1). */}
              <ul className="mt-sm">
                {(myByDay.get(day.id) ?? []).map((session, index, list) => {
                  // The move INTO this session, from the one the reader
                  // attends before it. `null` for the first of the day —
                  // arriving is not transferring — and null wherever the
                  // pair has no recorded route, which is most pairs in most
                  // venues and renders as nothing at all.
                  // Nobody walks to or from a cancelled session (#2274).
                  const before = list.slice(0, index).reverse().find((earlier) => !sessionCancelled(earlier));
                  const movement =
                    before && !sessionCancelled(session) ? sessionMovement(eventConfig, before, session) : null;
                  return (
                    <Fragment key={session.id}>
                      {/* Its own item in the itinerary, because that is
                          what it is: the step between two sessions, not a
                          property of either. SessionCard renders the <li>
                          for the session itself. */}
                      {movement ? (
                        <li>
                          <TransferLine movement={movement} />
                        </li>
                      ) : null}
                      <SessionCard
                        session={session}
                        eventConfig={timeConfig}
                        features={features}
                        bookmarked
                        backIssue={isBackIssue(day, eventConfig, now)}
                        // The attendee's private note on this session
                        // (issue #170): the row is theirs, and so is the
                        // text under it. The public page passes nothing.
                        noteSlot={!deviceOnly && accountBookmarkedIds.has(session.id)
                          ? <SessionNote uid={user.uid} sessionId={session.id} />
                          : !deviceOnly && device.ids.includes(session.id)
                            ? <p className="mt-xs font-data text-caption text-text-secondary">{text('Saved in this browser; not yet in your account.', 'Guardada en este navegador, pero todavía no en tu cuenta.')}</p> : null}
                      />
                    </Fragment>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        <SchedulePrint days={myDays} sessionsByDay={myByDay} columns={columns} eventConfig={eventConfig}
          zoneNote={eventZone ? text(`All times are event time (${eventZone}).`, `Todas las horas son del evento (${eventZone}).`) : null} />
        </>
      )}
      <div className="no-print">

      {/* The private calendar address (issue #2273): any calendar app, no
          Google sign-in. The .ics switch gates it, on the server as well. */}
      {!rowsWait && features.icsExport === true && !deviceOnly ? <CalendarAddressCard key={user.uid} user={user} /> : null}

      {/* The owner's own consent panel (issue #172): its choice is separate
          from the profile's, widening asks twice, and the copy link is
          offered at every level because it never lies about what a visitor
          would receive. */}
      {!rowsWait && user ? <ShareSchedule uid={user.uid} /> : null}

      {/* Optional Google Calendar sync (issue #177, ADR 0003): the flag
          gates the whole card, and the .ics download above it stays the
          answer whenever the grant is refused or the flag is off. */}
      {features.calendarSync === true && features.icsExport === true && !deviceOnly && !rowsWait ? (
        <CalendarSyncCard key={user.uid} sessions={accountSessions} eventConfig={eventConfig} />
      ) : null}
      </div>
    </article>
  );
}

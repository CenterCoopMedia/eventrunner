// One speaker's public page — /speakers/:slug (ADR 0001, decision 8;
// issue #22).
//
// Reads the SAME `useContent().speakers` array the directory (Speakers.jsx)
// already subscribes to: it is the live `speakers_public` projection, and a
// speaker who is not `approved` has no document in it at all — there is no
// separate "unapproved" state to distinguish from "unknown slug", so both
// 404 identically, the same non-oracle rule AttendeeProfile.jsx follows for
// a private profile.
//
// Their sessions are a QUERY, not a stored list (ADR 0001, decision 8:
// sessions hold speaker ids): `scheduleData.filter(s => s.speakerIds.includes(speaker.id))`
// over the same live, already-visibility-filtered schedule Schedule.jsx
// renders from.
//
// Restyled onto the editorial base (design brief §2.1, §5.1) as a single
// specimen-index entry rather than a profile card: name, role, and org sit
// in one rule-bounded metadata block — a hairline opens it and a hairline
// closes it, the same device a directory row uses, just for one entry
// instead of many — the bio runs as plain body prose underneath, and the
// sessions list reuses the SectionHead + hairline-row idiom Schedule.jsx and
// SessionCard.jsx already carry. No avatar card: the headshot, where present,
// sits inline with the name at directory scale (Speakers.jsx), never boxed
// or shadowed on its own.
import { useParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import ShareLink from '../components/ShareLink.jsx';
import { usePublicContent as useContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import AssetImage from '../components/media/AssetImage.jsx';
import Rule from '../components/editorial/Rule.jsx';
import { PersonArt, useAvatarStyle } from '../components/editorial/Avatar.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import CancelledWord from '../components/session/CancelledWord.jsx';
import SessionTitle from '../components/session/SessionTitle.jsx';
import { formatDayDate } from '../lib/eventTime.js';
import { formatSessionTimeRange } from '../lib/sessionTime.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import { sortSessions } from '../lib/scheduleView.js';
import { primaryActionClass } from '../components/controlClasses.js';
import { useRouteResult } from '../lib/routeResult.js';
import { useContentWait } from '../components/useContentWait.jsx';

function text(value) {
  return typeof value === 'string' ? value : '';
}

function NotFoundState() {
  const { text: translate } = usePublicLanguage();
  return (
    <EmptyState
      page
      title={translate('This speaker isn’t available', 'Este perfil no está disponible')}
      description={translate('They may not have been announced yet, or the link may be out of date.', 'Puede que todavía no se haya anunciado o que el enlace sea antiguo.')}
      action={
        <Link to="/speakers" className={primaryActionClass}>
          {translate('Back to speakers', 'Volver a ponentes')}
        </Link>
      }
    />
  );
}

export default function SpeakerDetail() {
  const { language, text: translate } = usePublicLanguage();
  const { slug } = useParams();
  const { eventConfig, features } = useEventConfig();
  const { speakers, scheduleData } = useContent();
  const drawsFaces = useAvatarStyle() !== 'none';

  // Resolved ahead of every early return so useDocumentTitle (a hook) is
  // called unconditionally — React's rules of hooks forbid calling it only
  // on the "found" branch below.
  //
  // Gated on the feature as well as on the record: with the directory
  // switched off this route renders "not available", and a tab naming a
  // speaker over that page would advertise what the event has turned off.
  // The server refuses the same route for the same reason.
  const speaker = speakers.find((candidate) => candidate.slug === slug);
  useDocumentTitle(features.speakers && speaker ? text(speaker.displayName) : null);

  useRouteResult(features.speakers && Boolean(speaker));
  const waiting = useContentWait('speakers_public');

  if (!features.speakers) {
    return (
      <EmptyState
        page
        title={translate('This event doesn’t have a public speaker directory', 'Este evento no tiene un directorio público de ponentes')}
        description={translate('Everything else about the event is on the home page.', 'Encontrarás todo lo demás del evento en la página de inicio.')}
        action={
          <Link to="/" className={primaryActionClass}>
            {translate('Go to the home page', 'Ir a la página de inicio')}
          </Link>
        }
      />
    );
  }

  if (!speaker && waiting) return waiting;
  if (!speaker) return <NotFoundState />;

  const affiliation = [text(speaker.jobTitle), text(speaker.organization)].filter(Boolean).join(', ');
  // Gated on features.schedule (issue #22 review finding P2-6): the
  // schedule itself is a feature a deployment can turn off, and a session
  // list here would be a working cross-link into a part of the site that
  // does not otherwise exist for this event.
  //
  // Day-major, then time-minor (issue #22 review finding P2-10): a
  // speaker's sessions can span multiple days, and sortSessions alone only
  // orders by start time — correct for one day's list (Schedule.jsx groups
  // by day first), wrong across days, where a later day's early-morning
  // session would sort ahead of an earlier day's afternoon one. Array.sort
  // is stable, so sorting by day index AFTER sortSessions's time/order/title
  // pass preserves that ordering within each day.
  const days = Array.isArray(eventConfig.days) ? eventConfig.days : [];
  const dayOrder = new Map(days.map((day, index) => [day?.id, index]));
  const sessions = features.schedule
    ? sortSessions(
        scheduleData.filter(
          (session) =>
            session.visible && Array.isArray(session.speakerIds) && session.speakerIds.includes(speaker.id),
        ),
      ).sort((a, b) => (dayOrder.get(a.dayId) ?? Infinity) - (dayOrder.get(b.dayId) ?? Infinity))
    : [];

  const hasSocials = speaker.socialHandles && Object.keys(speaker.socialHandles).length > 0;

  return (
    <article>
      <p className="mb-md">
        <Link
          to="/speakers"
          className="font-data text-caption font-semibold text-text-secondary hover:text-text-primary hover:underline"
        >
          {translate('← Back to speakers', '← Volver a ponentes')}
        </Link>
      </p>

      {/* The specimen-index entry: name, role, and org sit in one
          rule-bounded metadata block — a hairline opens it and a hairline
          closes it, the same device a directory row uses (Speakers.jsx),
          just drawn once instead of repeated per row. No avatar card: the
          headshot, where present, sits inline with the name at directory
          scale, never boxed or shadowed on its own. */}
      <Rule weight="hairline" />
      <header className="py-sm">
        <div className="flex flex-wrap items-baseline gap-x-sm gap-y-2xs">
          {speaker.headshotPath ? (
            <AssetImage
              path={speaker.headshotPath}
              alt=""
              sizes="3.5rem"
              className="h-14 w-14 shrink-0 self-center rounded-brand bg-surface-alt object-cover speaker-photo"
            />
          ) : drawsFaces ? (
            <span aria-hidden="true" className="h-14 w-14 shrink-0 self-center overflow-hidden rounded-brand bg-surface-alt">
              <PersonArt name={text(speaker.displayName)} />
            </span>
          ) : null}
          <h1 className="font-heading text-h1 font-semibold text-text-primary">
            {text(speaker.displayName)}
          </h1>
        </div>
        {text(speaker.pronouns) ? (
          <p className="mt-2xs text-body text-text-secondary">{text(speaker.pronouns)}</p>
        ) : null}
        {affiliation ? (
          <p className="mt-2xs font-data text-caption text-text-secondary">{affiliation}</p>
        ) : null}
        {hasSocials ? (
          <ul className="mt-xs flex flex-wrap gap-x-md gap-y-2xs">
            {Object.entries(speaker.socialHandles).map(([label, handle]) => (
              <li key={label} className="font-data text-caption text-text-secondary">
                <span className="font-medium text-text-primary">{label}:</span> {handle}
              </li>
            ))}
          </ul>
        ) : null}
        <ShareLink
          className="mt-sm"
          path={`/speakers/${encodeURIComponent(speaker.slug)}`}
          title={text(speaker.displayName)}
          shareLabel={translate('Share speaker', 'Compartir perfil')}
          copyLabel={translate('Copy speaker link', 'Copiar enlace al perfil')}
        />
      </header>
      <Rule weight="hairline" />

      {text(speaker.bio) ? (
        <p className="mt-md whitespace-pre-line text-lead text-text-secondary text-pretty">
          {text(speaker.bio)}
        </p>
      ) : null}

      {sessions.length > 0 ? (
        <section className="mt-xl" aria-labelledby="speaker-sessions">
          <SectionHead title={translate('Sessions', 'Sesiones')} level={2} id="speaker-sessions" />
          {/* No gap: every row opens with its own hairline, the same list
              idiom Schedule.jsx and SessionCard.jsx use. */}
          <ul className="mt-sm">
            {sessions.map((session) => {
              const range = formatSessionTimeRange(eventConfig, session, language);
              // An event with one day has one date, and every page states it.
              const day = days.length > 1 ? days[dayOrder.get(session.dayId)] : null;
              const date = formatDayDate(day, eventConfig.timezone, language);
              return (
                <li key={session.id} className="border-t-hairline border-t-rule-hairline">
                  {/* Title first in the source, time second — the same order
                      SessionCard.jsx and Updates.jsx use, and for the same
                      reason: this is one column below `sm`, and a time
                      stacked above a heading is an eyebrow (brief §2.4).
                      Reading the title first is also the better order to
                      hear. At `sm` and up the grid puts the time back in its
                      own left-hand column. */}
                  <div className="grid py-sm sm:grid-cols-[13rem,1fr] sm:gap-x-md">
                    <h3 className="font-heading text-h3 font-semibold text-text-primary sm:col-start-2 sm:row-start-1">
                      <Link to={`/schedule/${session.id}`} lang={session.publicLanguage} className="hover:underline">
                        <SessionTitle session={session} />
                      </Link>
                      <CancelledWord session={session} />
                    </h3>
                    <p className="mt-2xs font-mono text-caption text-text-secondary sm:col-start-1 sm:row-start-1 sm:mt-0">
                      {date ? (
                        <>
                          <time dateTime={day.date} className="sm:block">{date}</time>
                          <span className="sm:hidden"> · </span>
                        </>
                      ) : null}
                      {range ? (
                        <>
                          <time dateTime={range.startIso}>{range.startLabel}</time>
                          {range.endLabel ? (
                            <>
                              –<time dateTime={range.endIso}>{range.endLabel}</time>
                            </>
                          ) : null}
                          {range.zone ? <span className="ms-2xs">{range.zone}</span> : null}
                        </>
                      ) : (
                        translate('Time to be announced', 'Hora por confirmar')
                      )}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

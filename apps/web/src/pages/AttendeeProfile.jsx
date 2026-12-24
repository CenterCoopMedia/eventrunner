// One attendee's public profile (issue #17).
//
// Reads users_public/{uid} — the trigger-maintained projection, the only
// document about another attendee any client may read. A profile the rules
// refuse and a profile that does not exist render the SAME "not available"
// state on purpose: distinguishing them would turn this page into an oracle
// for "this person is here but has a private profile".
//
// Editorial base restyle (design brief §2.1, §2.4): earned badges render as
// the small ruled-rectangle tag Attendees.jsx and SessionCard.jsx already
// use — never a pill, never a colored chip.
//
// Custom badge reports (ADR 0011 section 6): a signed-in viewer gets a
// "Report" control after each custom badge on someone else's profile when a
// report there is stored (shared/badges canStoreCustomBadgeReport). It
// opens CustomBadgeReportPanel under the list. The run-time report address
// (conduct email, else support email) shows with the badges for everyone.
import { useContext, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { canStoreCustomBadgeReport, validateCustomBadges } from 'shared/badges';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { fetchPublicProfile } from '../lib/profileSource.js';
import { RETRY_DELAY_MS } from '../lib/retrySubscription.js';
import { badgeLabel, visibleBadgeIds } from '../lib/badgeDisplay.js';
import EmptyState from '../components/EmptyState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import { reloadPage } from '../lib/pageReload.js';
import ProfileSidebar from '../components/ProfileSidebar.jsx';
import ProfilePhoto from '../components/media/ProfilePhoto.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import Tag from '../components/editorial/Tag.jsx';
import { primaryActionClass, textControlStateClass } from '../components/controlClasses.js';
import AuthContext from '../contexts/AuthContext.jsx';
import CustomBadgeReportPanel from '../components/CustomBadgeReportPanel.jsx';
import { badgeReportContact } from '../lib/badgeReportContact.js';
import { useRouteResult } from '../lib/routeResult.js';

/**
 * Render only strings — the projection coerces these fields and the rules
 * type-check them, but a page that hands React a map crashes outright.
 */
function plain(value) {
  return typeof value === 'string' ? value : '';
}

export default function AttendeeProfile() {
  const { text } = usePublicLanguage();
  const { uid } = useParams();
  const { features, badges: badgesConfig, eventConfig } = useEventConfig();
  // Outside an AuthProvider (isolated tests) there is no reporter.
  const authUser = useContext(AuthContext)?.user ?? null;
  // A read denied while the viewer was still pending must not stick: when
  // their approval lands (or they sign in, or out) the rules answer
  // differently, so the read is re-run rather than leaving "unavailable"
  // frozen on screen until a manual reload.
  const { attendeeAccess, status: accountStatus, uid: viewerUid } = useProfile();
  const [stored, setState] = useState({ uid, status: 'loading', profile: null });
  // Moving from one profile to another keeps this page mounted. The stored
  // read belongs to one uid; for any other it is loading, from the first
  // render, so the new read holds the navigation open (#957).
  const state = stored.uid === uid ? stored : { uid, status: 'loading', profile: null };
  const [selected, setSelected] = useState(null);
  const reportTriggers = useRef(new Map());

  useEffect(() => {
    let cancelled = false;
    let retry = null;
    setState({ uid, status: 'loading', profile: null });
    setSelected(null);
    const read = async () => {
      let checkAgain = attendeeAccess;
      try {
        const profile = await fetchPublicProfile(uid);
        if (cancelled) return;
        setState({ uid, status: profile ? 'found' : 'unavailable', profile });
        // A grant-only change can revoke or restore a protected profile
        // while the viewer's account stays approved.
        checkAgain &&= !profile || profile.profileVisibility === 'attendees_only';
      } catch {
        if (cancelled) return;
        // No answer is not a refusal: a refused read answers null. Read again
        // until an answer comes.
        setState((current) => current.uid !== uid || current.status === 'loading' ? { uid, status: 'failed', profile: null } : current);
        checkAgain = true;
      }
      if (checkAgain) retry = setTimeout(read, RETRY_DELAY_MS);
    };
    read();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [uid, attendeeAccess, accountStatus]);

  useRouteResult(features.attendeeDirectory && state.status === 'found');

  if (!features.attendeeDirectory) {
    return (
      <EmptyState
        page
        title={text('This event doesn’t have an attendee directory', 'Este evento no tiene un directorio de asistentes')}
        description={text('Everything else about the event is on the home page.', 'Encontrarás todo lo demás del evento en la página de inicio.')}
        action={
          <Link to="/" className={primaryActionClass}>
            {text('Go to the home page', 'Ir a la página de inicio')}
          </Link>
        }
      />
    );
  }

  if (state.status === 'loading') return <PageWait label={text('Loading profile…', 'Cargando perfil…')} phase={uid} recover onRetry={reloadPage} />;

  if (state.status === 'failed') {
    return (
      <EmptyState
        page
        title={text('This profile could not be loaded', 'No se pudo cargar este perfil')}
        description={text('It shows here when the connection is back.', 'Aparecerá aquí cuando vuelva la conexión.')}
        action={
          <Link to="/attendees" className={primaryActionClass}>
            {text('Back to the directory', 'Volver al directorio')}
          </Link>
        }
      />
    );
  }

  if (state.status === 'unavailable') {
    return (
      <EmptyState
        page
        title={text('This profile isn’t available', 'Este perfil no está disponible')}
        description={text('It may be private, or the attendee may not have set one up.', 'Puede que sea privado o que la persona no lo haya creado.')}
        action={
          <Link to="/attendees" className={primaryActionClass}>
            {text('Back to the directory', 'Volver al directorio')}
          </Link>
        }
      />
    );
  }

  const { profile } = state;
  // Intersect with the LIVE config/badges rather than trusting the stored
  // projection: the projection is rewritten when its user's document is
  // written, so a badge the operator removed from config/badges afterwards
  // stays in it until that user next edits their profile. Rendering through
  // the same validator the projection uses means a removed badge stops
  // being shown the moment the config changes. (The stored projection is
  // still stale — see the reprojection note in the PR.)
  const badges = visibleBadgeIds(profile.badges, badgesConfig);
  const customBadges = features.customBadges === true
    ? validateCustomBadges(profile.customBadges, {
        blockList: badgesConfig?.customBadgeBlockList,
      }).valid
    : [];
  const canReport = Boolean(authUser) && accountStatus !== 'signed-out'
    && canStoreCustomBadgeReport(profile, { targetUid: uid, reporterUid: viewerUid });
  const reportContact = customBadges.length > 0 ? badgeReportContact(eventConfig?.legal) : null;

  // The report belongs to the account that opened it and the badge it saw.
  const reporting = canReport && selected?.uid === viewerUid && customBadges.includes(selected?.badge)
    ? selected.badge : null;
  if (selected !== null && reporting === null) setSelected(null);

  function closeReport() {
    const badge = reporting;
    setSelected(null);
    // Hand focus back to the control the report came from.
    requestAnimationFrame(() => reportTriggers.current.get(badge)?.focus());
  }

  return (
    <div className="grid gap-xl lg:grid-cols-[2fr_1fr]">
      {/* min-w-0 and break-words let a long unbroken name wrap at phone
          width instead of widening the grid track and the page. */}
      <article className="min-w-0">
        <div className="flex items-start gap-sm">
          <ProfilePhoto
            size="lg"
            uid={uid}
            photoPath={profile.photoPath}
            displayName={plain(profile.displayName)}
          />
          <div className="min-w-0">
            <h1 className="break-words font-heading text-h1 font-semibold text-text-primary">
              {plain(profile.displayName)}
            </h1>
            {plain(profile.pronouns) ? (
              <p className="mt-2xs font-data text-caption text-text-secondary">
                {plain(profile.pronouns)}
              </p>
            ) : null}
            {plain(profile.jobTitle) || plain(profile.organization) ? (
              <p className="mt-2xs font-data text-caption text-text-secondary">
                {[plain(profile.jobTitle), plain(profile.organization)].filter(Boolean).join(' · ')}
              </p>
            ) : null}
            {profile.speakerId ? (
              <p className="mt-xs font-data text-caption font-semibold text-text-primary">
                {text('Speaker at this event', 'Ponente en este evento')}
              </p>
            ) : null}
          </div>
        </div>
        {plain(profile.bio) ? (
          <p className="mt-lg whitespace-pre-line text-body text-text-secondary">
            {plain(profile.bio)}
          </p>
        ) : null}
        {(features.badges && badges.length > 0) || customBadges.length > 0 ? (
          <section className="mt-xl">
            <SectionHead level={2} title={text('Badges', 'Insignias')} />
            <ul className="mt-sm flex flex-wrap gap-2xs">
              {features.badges && badges.map((badgeId) => (
                <li key={badgeId}>
                  <Tag>{badgeLabel(badgesConfig, badgeId)}</Tag>
                </li>
              ))}
              {customBadges.map((badge) => (
                <li key={`custom-${badge}`} className="inline-flex items-center gap-2xs">
                  <Tag>{badge}</Tag>
                  {canReport ? (
                    <button
                      ref={(node) => {
                        if (node) reportTriggers.current.set(badge, node);
                        else reportTriggers.current.delete(badge);
                      }}
                      type="button"
                      className={`${textControlStateClass} touch-target inline-flex items-center font-data text-caption text-text-secondary underline underline-offset-4 aria-disabled:cursor-not-allowed aria-disabled:no-underline`}
                      aria-label={text(`Report badge “${badge}”`, `Reportar la insignia “${badge}”`)}
                      aria-expanded={reporting === badge}
                      // Open only: closing or switching here would unmount a report mid-send and
                      // lose its answer. The panel closes itself (Cancel, Escape, Done).
                      aria-disabled={(reporting !== null && reporting !== badge) || undefined}
                      onClick={() => setSelected({ uid: viewerUid, badge: reporting ?? badge })}
                    >
                      {text('Report', 'Reportar')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
            {reporting ? (
              <CustomBadgeReportPanel
                key={reporting}
                uid={uid}
                badge={reporting}
                user={authUser}
                onClose={closeReport}
              />
            ) : null}
            {reportContact ? (
              <p className="mt-sm text-caption text-text-secondary">
                {canReport ? text('To report a custom badge, use Report next to it or write to', 'Para reportar una insignia personalizada, usa Reportar junto a ella o escribe a')
                  : text('To report a custom badge, write to', 'Para reportar una insignia personalizada, escribe a')}{' '}
                <a className="underline underline-offset-2" href={`mailto:${reportContact}`}>{reportContact}</a>.
              </p>
            ) : null}
          </section>
        ) : null}
        <p className="mt-xl">
          <Link to="/attendees" className="font-data text-caption text-text-secondary underline underline-offset-2 hover:text-text-primary">
            {text('Back to the directory', 'Volver al directorio')}
          </Link>
        </p>
      </article>
      <ProfileSidebar />
    </div>
  );
}

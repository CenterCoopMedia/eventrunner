// ProfileSidebar — the signed-in attendee's own card, rendered beside the
// directory and profile pages (issue #17).
//
// It is the one place the account owner sees what other attendees see: the
// name on their card, who their profile is visible to, and where their
// registration stands. Registration status is deliberately shown ONLY here,
// to its owner — it is not part of the public projection.
//
// It is bounded by a hairline rule rather than an ink-derived border, its
// ink reads the tier 2 role names, its type sits on the named scale, and its
// two actions are the shared filled and outlined controls (design brief
// §3.1, §3.7) — the vocabulary SessionCard and the restyled pages use.
import { PublicLink as Link } from './PublicLink.jsx';
import { validateCustomBadges } from 'shared/badges';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { primaryActionClass, secondaryActionClass } from './controlClasses.js';
import LoadingState from './LoadingState.jsx';
import { NO_TICKET_LABEL, REGISTRATION_STATUS_LABELS, waitsForTicket } from '../lib/registrationStatusLabels.js';

// [English, Spanish].
const VISIBILITY_LABELS = {
  public: ['Visible to anyone', 'Visible para cualquier persona'],
  attendees_only: ['Visible to attendees', 'Visible para asistentes'],
  private: ['Hidden from the directory', 'Fuera del directorio'],
};

// In a grid row beside a long page the card is as high as its own text.
const cardClass =
  'self-start rounded-brand-lg border-hairline border-rule-hairline bg-surface-alt p-md';

// The card's own heading: the section-heading step every other block-level
// heading on the site uses (EmptyState, SessionMaterialsList).
const headingClass = 'font-heading text-h3 font-semibold text-text-primary';

export default function ProfileSidebar() {
  const { features, badges: badgesConfig } = useEventConfig();
  const { profile, status, needsProfileSetup, profileUnanswered, attendeeAccess } = useProfile();
  const { text } = usePublicLanguage();

  if (status === 'signed-out') {
    return (
      <aside aria-labelledby="profile-sidebar-heading" className={cardClass}>
        <h2 id="profile-sidebar-heading" className={headingClass}>
          {text('Your profile', 'Tu perfil')}
        </h2>
        <p className="mt-xs text-body text-text-secondary">
          {features.events === true ? text('Sign in to edit your profile.', 'Inicia sesión para editar tu perfil.') : text('Sign in to add your profile to the attendee directory.', 'Inicia sesión para agregar tu perfil al directorio de asistentes.')}
        </p>
        <Link to="/signin" className={`${primaryActionClass} mt-md`}>
          {text('Sign in', 'Iniciar sesión')}
        </Link>
      </aside>
    );
  }

  if (status === 'pending-account') {
    return (
      <aside aria-labelledby="profile-sidebar-heading" className={cardClass}>
        <h2 id="profile-sidebar-heading" className={headingClass}>
          {text('Your profile', 'Tu perfil')}
        </h2>
        {profileUnanswered ? (
          <p className="mt-xs text-body text-text-secondary">
            {text('Your profile could not be loaded. It shows here when the connection is back.', 'No se pudo cargar tu perfil. Aparecerá aquí cuando vuelva la conexión.')}
          </p>
        ) : <LoadingState label={text('Setting up your account…', 'Preparando tu cuenta…')} rows={0} />}
      </aside>
    );
  }

  const noRegistration = profile?.registrationStatus === 'pending' && attendeeAccess;
  const registrationLabel = features.events === true || noRegistration ? null : waitsForTicket(profile, attendeeAccess) ? NO_TICKET_LABEL : REGISTRATION_STATUS_LABELS[profile?.registrationStatus] ?? null;
  // While public profiles are off, attendees alone see a profile set to public (functions/src/users/projection.cjs).
  const visibility = profile?.profileVisibility === 'public' && !features.publicAttendeeProfiles ? 'attendees_only' : profile?.profileVisibility;
  const visibilityLabel = features.events === true ? null : VISIBILITY_LABELS[visibility] ?? null;
  const predefinedBadgeCount = Array.isArray(profile?.badges) ? profile.badges.length : 0;
  const customBadgeCount = features.customBadges === true
    ? validateCustomBadges(profile?.customBadges, {
        blockList: badgesConfig?.customBadgeBlockList,
      }).valid.length
    : 0;
  const badgeCount = predefinedBadgeCount + customBadgeCount;

  return (
    <aside aria-labelledby="profile-sidebar-heading" className={cardClass}>
      <h2 id="profile-sidebar-heading" className={headingClass}>
        {text('Your profile', 'Tu perfil')}
      </h2>
      <p className="mt-xs text-body font-semibold text-text-primary">
        {profile?.displayName || text('No name yet', 'Sin nombre todavía')}
      </p>
      {profile?.jobTitle || profile?.organization ? (
        <p className="mt-3xs font-data text-caption text-text-secondary">
          {[profile.jobTitle, profile.organization].filter(Boolean).join(' · ')}
        </p>
      ) : null}
      <dl className="mt-md space-y-xs font-data text-caption">
        {visibilityLabel ? (
          <div>
            <dt className="text-text-secondary">{text('Directory visibility', 'Visibilidad en el directorio')}</dt>
            <dd className="text-text-primary">
              {/* The choice counts only once the profile is complete. */}
              {needsProfileSetup && profile?.profileVisibility !== 'private' ? text('Not in the directory yet', 'Todavía no está en el directorio') : text(...visibilityLabel)}
            </dd>
          </div>
        ) : null}
        {registrationLabel ? (
          <div>
            <dt className="text-text-secondary">{text('Registration', 'Inscripción')}</dt>
            <dd className="text-text-primary">{text(...registrationLabel)}</dd>
          </div>
        ) : null}
        {badgeCount > 0 ? (
          <div>
            <dt className="text-text-secondary">{text('Badges', 'Insignias')}</dt>
            <dd className="text-text-primary">{text(`${badgeCount} selected`, `Elegidas: ${badgeCount}`)}</dd>
          </div>
        ) : null}
      </dl>
      {needsProfileSetup ? (
        <p className="mt-md text-body text-text-secondary">
          {features.events === true ? text('Your profile is not complete yet.', 'Tu perfil todavía no está completo.') : text('Your profile is not complete yet, so it does not appear in the directory.', 'Tu perfil todavía no está completo, así que no aparece en el directorio.')}
        </p>
      ) : null}
      <Link to="/profile" className={`${secondaryActionClass} mt-md`}>
        {needsProfileSetup ? text('Complete your profile', 'Completa tu perfil') : text('Edit your profile', 'Editar tu perfil')}
      </Link>
    </aside>
  );
}

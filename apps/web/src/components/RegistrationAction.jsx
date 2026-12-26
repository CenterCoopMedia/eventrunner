// One destination in the header and home lead. The public catalog selects
// native ticketing; other providers keep the configured external action.
import { useState } from 'react';
import { useLocation } from 'react-router';
import { PublicLink as Link } from './PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { signedInHinted } from '../lib/signedInHint.js';
import { DEFAULT_REGISTRATION_LABEL, useRegistrationLink } from '../lib/useRegistrationLink.js';
import { ticketButtonClass } from './controlClasses.js';
import ExternalLink from './ExternalLink.jsx';
import { DEFAULT_TICKET_BUTTON_LABEL } from 'shared/registration';

// The default labels have Spanish. A label that staff wrote shows as written.
const SPANISH_LABELS = { [DEFAULT_TICKET_BUTTON_LABEL]: 'Obtén entradas', [DEFAULT_REGISTRATION_LABEL]: 'Inscribirse' };

export { DEFAULT_REGISTRATION_LABEL, resolveRegistrationLink, useRegistrationLink } from '../lib/useRegistrationLink.js';

// The one-row phone header has room for one word. Only a default label gets
// shorter: words that staff wrote show as written.
const SHORT_LABEL = ['Tickets', 'Entradas'];

/**
 * The register button of a site that registers people with an account. A
 * person who has one reads "Your registration" and goes to the dashboard. An
 * administrator and the site team keep the button that their visitors see,
 * and so does a speaker who has not registered.
 */
function AccountRegistrationLink({ label, className, short }) {
  const { text } = usePublicLanguage();
  const { adminStatus } = useAuth();
  const { profile, status } = useProfile();
  // For a remembered session the button has room for both of its labels, so
  // nothing moves when the account's answer comes.
  const [remembered] = useState(signedInHinted);
  const registered = status === 'ready' && adminStatus === 'denied' && profile && profile.role !== 'site_team'
    && !(profile.speakerId && profile.registrationStatus === 'pending');
  const ownLabel = short ? text('Registration', 'Inscripción') : text('Your registration', 'Tu inscripción');
  const words = registered ? ownLabel : label;
  return (
    <Link to={registered ? '/dashboard' : '/signin'} className={className}>
      {remembered
        ? <span className="site-account-label" data-signed-out={label} data-signed-in={ownLabel}><span>{words}</span></span>
        : words}
    </Link>
  );
}

export function RegistrationLink({ action, placement = 'lead', short = false }) {
  const { text } = usePublicLanguage();
  if (!action) return null;
  const label = short && action.label === DEFAULT_TICKET_BUTTON_LABEL
    ? text(...SHORT_LABEL)
    : text(action.label, SPANISH_LABELS[action.label] ?? action.label);
  const className = ticketButtonClass(action.button, { native: Boolean(action.native || action.pending), header: placement === 'header' });
  // A pending action holds the button's place, unlabelled and inert, until the
  // catalog check answers (lib/useRegistrationLink.js).
  const link = action.pending
    ? <span aria-hidden="true" className={`${className} invisible`}>{label}</span>
    : action.url === '/signin'
    ? <AccountRegistrationLink label={label} className={className} short={short} />
    : action.native
    ? <Link to={action.url} className={className}>{label}</Link>
    : <ExternalLink href={action.url} className={className}>{label}</ExternalLink>;
  return placement === 'header'
    ? <div className="site-header-cta">{link}</div>
    : link;
}

/** The header's ticket action, or null: the ticket page needs no button to
 *  itself, and a phone gives it a whole row. The dashboard shows the reader's
 *  registration, so the button that leads to it is left out there too. */
export function useHeaderRegistrationAction() {
  const action = useRegistrationLink();
  const { pathname } = useLocation();
  return action?.url === pathname || (action?.url === '/signin' && pathname === '/dashboard') ? null : action;
}

function HeaderRegistrationAction() {
  return <RegistrationLink action={useHeaderRegistrationAction()} placement="header" />;
}

export default function RegistrationAction({ placement = 'lead' }) {
  return placement === 'header' ? <HeaderRegistrationAction /> : <LeadRegistrationAction placement={placement} />;
}

function LeadRegistrationAction({ placement }) {
  const action = useRegistrationLink();
  return <RegistrationLink action={action} placement={placement} />;
}

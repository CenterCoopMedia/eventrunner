// One destination in the header and home lead. The public catalog selects
// native ticketing; other providers keep the configured external action.
import { useLocation } from 'react-router';
import { PublicLink as Link } from './PublicLink.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { DEFAULT_REGISTRATION_LABEL, useRegistrationLink } from '../lib/useRegistrationLink.js';
import { ticketButtonClass } from './controlClasses.js';
import ExternalLink from './ExternalLink.jsx';
import { DEFAULT_TICKET_BUTTON_LABEL } from 'shared/registration';

// The default labels have Spanish. A label that staff wrote shows as written.
const SPANISH_LABELS = { [DEFAULT_TICKET_BUTTON_LABEL]: 'Obtén entradas', [DEFAULT_REGISTRATION_LABEL]: 'Inscribirse' };

export { DEFAULT_REGISTRATION_LABEL, resolveRegistrationLink, useRegistrationLink } from '../lib/useRegistrationLink.js';

// The one-row phone header has room for one word. Only a default label gets
// shorter: words that staff wrote show as written.
const SHORT_LABELS = { [DEFAULT_TICKET_BUTTON_LABEL]: ['Tickets', 'Entradas'] };

export function RegistrationLink({ action, placement = 'lead', short = false }) {
  const { text } = usePublicLanguage();
  if (!action) return null;
  const label = short && SHORT_LABELS[action.label]
    ? text(...SHORT_LABELS[action.label])
    : text(action.label, SPANISH_LABELS[action.label] ?? action.label);
  const className = ticketButtonClass(action.button, { native: Boolean(action.native || action.pending), header: placement === 'header' });
  // A pending action holds the button's place, unlabelled and inert, until the
  // catalog check answers (lib/useRegistrationLink.js).
  const link = action.pending
    ? <span aria-hidden="true" className={`${className} invisible`}>{label}</span>
    : action.native
    ? <Link to={action.url} className={className}>{label}</Link>
    : <ExternalLink href={action.url} className={className}>{label}</ExternalLink>;
  return placement === 'header'
    ? <div className="site-header-cta">{link}</div>
    : link;
}

/** The header's ticket action, or null: the ticket page needs no button to
 *  itself, and a phone gives it a whole row. */
export function useHeaderRegistrationAction() {
  const action = useRegistrationLink();
  const { pathname } = useLocation();
  return action?.url === pathname ? null : action;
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

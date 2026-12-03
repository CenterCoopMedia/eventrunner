// One destination in the header and home lead. The public catalog selects
// native ticketing; other providers keep the configured external action.
import { PublicLink as Link } from './PublicLink.jsx';
import { useRegistrationLink } from '../lib/useRegistrationLink.js';
import { ticketButtonClass } from './controlClasses.js';
import ExternalLink from './ExternalLink.jsx';

export { DEFAULT_REGISTRATION_LABEL, resolveRegistrationLink, useRegistrationLink } from '../lib/useRegistrationLink.js';

export function RegistrationLink({ action, placement = 'lead' }) {
  if (!action) return null;
  const className = ticketButtonClass(action.button, { native: Boolean(action.native || action.pending), header: placement === 'header' });
  // A pending action holds the button's place, unlabelled and inert, until the
  // catalog check answers (lib/useRegistrationLink.js).
  const link = action.pending
    ? <span aria-hidden="true" className={`${className} invisible`}>{action.label}</span>
    : action.native
    ? <Link to={action.url} className={className}>{action.label}</Link>
    : <ExternalLink href={action.url} className={className}>{action.label}</ExternalLink>;
  return placement === 'header'
    ? <div className="ms-auto flex min-w-0 justify-end py-2xs">{link}</div>
    : link;
}

export default function RegistrationAction({ placement = 'lead' }) {
  const action = useRegistrationLink();
  return <RegistrationLink action={action} placement={placement} />;
}

// Check-in at the door (issue #2687): one field, one answer. Volunteers use it
// on a phone in a queue, so nothing else loads on this page.
import { ticketing } from '@generated/eventConfig.js';
import { Link } from 'react-router';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { isReadOnlyDemo } from '../../lib/readOnlyDemo.js';
import { useAdminApi } from '../adminApi.js';
import AdminPageHeader from '../components/adminChrome.jsx';
import { linkButtonClass, Notice } from '../components/formControls.jsx';
import StripeCheckInPanel from '../components/StripeCheckInPanel.jsx';

/** `volunteer` is a person with door access only: no other admin page opens for them. */
export default function AdminDoor({ volunteer = false }) {
  const call = useAdminApi();
  const { user } = useAuth();
  const { eventConfig } = useEventConfig();
  const closed = isReadOnlyDemo(eventConfig) ? 'This event demo does not check in tickets.'
    : ticketing.provider !== 'stripe' ? 'Door check-in works on a site that sells its tickets with Stripe.' : null;
  return <div className="space-y-md">
    <AdminPageHeader title="Door check-in" />
    {closed ? <Notice message={closed} />
      : <StripeCheckInPanel key={user?.uid} uid={user?.uid} call={call} timezone={eventConfig.timezone} days={eventConfig.days} volunteer={volunteer} />}
    {volunteer ? null : <p><Link to="/admin/ticketing" className={linkButtonClass}>Look up, change or cancel a ticket</Link></p>}
  </div>;
}

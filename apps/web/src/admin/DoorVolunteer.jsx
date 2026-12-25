// The admin area for a door volunteer (issue #2700). A volunteer is on no
// admin list, so the admin probes say no. The check-in call is the only thing
// that knows them: when it answers, the door screen opens, alone, without the
// menu. The server decides every call again; this only picks what to show.
import { ticketing } from '@generated/eventConfig.js';
import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useAdminApi } from './adminApi.js';
import { AdminErrorState, AdminLoadingState } from './components/adminChrome.jsx';
import { secondaryButtonClass } from './components/formControls.jsx';

const DOOR = '/admin/door';

/** `door` for a volunteer, `denied` in the notice for everyone else. */
export default function DoorVolunteer({ door, denied }) {
  const call = useAdminApi();
  const { user, signOut } = useAuth();
  const { eventConfig } = useEventConfig();
  const { pathname } = useLocation();
  const [answer, setAnswer] = useState(ticketing.provider === 'stripe' ? 'asking' : 'denied');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (ticketing.provider !== 'stripe') return undefined;
    let current = true;
    setAnswer('asking');
    call('ticketingCheckIn', { action: 'today' }).then(() => 'door', (error) => (error?.status === 403 ? 'denied' : 'failed'))
      .then((next) => { if (current) setAnswer(next); });
    return () => { current = false; };
  }, [call, attempt]);

  if (answer === 'denied') return denied;
  if (answer === 'asking') return <AdminLoadingState label="Checking your access…" />;
  if (answer === 'failed') {
    return <AdminErrorState title="We could not check your access" description="Check your connection and try again."
      onRetry={() => setAttempt((count) => count + 1)} retryLabel="Check again" exit={{ to: '/', label: 'Go to the event site' }} />;
  }
  if (pathname.replace(/\/$/, '') !== DOOR) return <Navigate to={DOOR} replace />;
  return <main className="mx-auto max-w-2xl space-y-md">
    <div className="flex flex-wrap items-center justify-between gap-sm">
      <p className="min-w-0 wrap-anywhere text-admin-sm text-admin-ink-secondary">{eventConfig.name} · {user.email}</p>
      <button type="button" className={secondaryButtonClass} onClick={signOut}>Sign out</button>
    </div>
    {door}
  </main>;
}

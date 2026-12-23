// The signed-in attendee's home (issue #168, CJS parity M8 issue 7).
//
// The cards own their account, schedule, reply-notification and event data.
// The shell arranges them and carries no data or subscriptions itself. It
// draws them together: a card that came later would move the others.
import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import AdminEntryLink from '../components/AdminEntryLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadingState from '../components/LoadingState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import LiveUpdatesCard from '../components/LiveUpdatesCard.jsx';
import ProfileSidebar from '../components/ProfileSidebar.jsx';
import RegistrationReminderCard from '../components/RegistrationReminderCard.jsx';
import MySessionsCard from '../components/dashboard/MySessionsCard.jsx';
import NotificationInbox from '../components/dashboard/NotificationInbox.jsx';
import ResourceCards from '../components/dashboard/ResourceCards.jsx';
import { primaryActionClass } from '../components/controlClasses.js';
import { useRouteResult, useRouteSignIn } from '../lib/routeResult.js';

/** The longest the cards wait for the slowest one. */
const CARDS_WAIT_MS = 3_000;

export default function Dashboard() {
  const accountViews = useOutletContext();
  const { user } = useAuth();
  const { text } = usePublicLanguage();
  const { features } = useEventConfig();
  const { profile, status } = useProfile();

  const [registrationWaiting, setRegistrationWaiting] = useState(true);
  const [sessionsWaiting, setSessionsWaiting] = useState(true);
  const [inboxWaiting, setInboxWaiting] = useState(true);
  const [updatesWaiting, setUpdatesWaiting] = useState(true);
  // Once the cards are drawn, no later answer hides them again.
  const [drawn, setDrawn] = useState(false);
  const mounted = Boolean(user) && status !== 'pending-account';
  const waiting = registrationWaiting || sessionsWaiting || inboxWaiting || (Boolean(features.liveUpdates) && updatesWaiting);
  if (mounted && !waiting && !drawn) setDrawn(true);
  useEffect(() => {
    if (!mounted || drawn) return undefined;
    const timer = setTimeout(() => setDrawn(true), CARDS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [mounted, drawn]);

  useRouteResult(Boolean(user) && drawn);
  useRouteSignIn(!user, text('Sign in to see your dashboard.', 'Inicia sesión para ver tu panel.'));

  if (status === 'pending-account') {
    return (
      <PageWait label={text('Loading your dashboard…', 'Cargando tu panel…')} />
    );
  }

  if (!user) {
    return (
      <EmptyState
        page
        title={text('Sign in to see your dashboard', 'Inicia sesión para ver tu panel')}
        description={features.events === true
          ? text('Your dashboard holds your account details.', 'Tu panel reúne los datos de tu cuenta.')
          : text('Your dashboard gathers your registration status, your sessions, and the event’s updates in one place.', 'Tu panel reúne el estado de tu inscripción, tus sesiones y las novedades del evento.')}
        action={
          <Link to="/signin" className={primaryActionClass}>
            {text('Sign in', 'Iniciar sesión')}
          </Link>
        }
      />
    );
  }

  return (
    <article>
      <header>
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Dashboard', 'Panel personal')}</h1>
        {/* The account's own name, exactly as the profile carries it: a
            person whose profile is not complete yet still gets the
            greeting, because the dashboard is where they are sent to fix
            that. */}
        <p className="mt-xs text-body text-text-secondary">
          {text('Welcome back', 'Hola de nuevo')}{profile?.displayName ? `, ${profile.displayName}` : ''}.
          {features.events === true ? null : text(' This is your place at the event.', ' Aquí tienes todo lo tuyo en el evento.')}
        </p>
        <AdminEntryLink account={accountViews} />
      </header>

      {drawn ? null : (
        <div className="mt-xl">
          <LoadingState pageLoad label={text('Loading your dashboard…', 'Cargando tu panel…')} />
        </div>
      )}
      <div hidden={!drawn}>
        {/* Account cards share the responsive grid. Each card hides itself
            when its feature or the current account's access is unavailable. */}
        <div className="mt-xl grid items-start gap-lg lg:grid-cols-2">
          {/* Draws nothing when the registration form asks nothing (ADR 0008 §5). */}
          <RegistrationReminderCard onWaitingChange={setRegistrationWaiting} />
          <MySessionsCard onWaitingChange={setSessionsWaiting} />
          <NotificationInbox onWaitingChange={setInboxWaiting} />
          <ProfileSidebar />
          {features.liveUpdates ? (
            <div className="min-w-0">
              <LiveUpdatesCard onWaitingChange={setUpdatesWaiting} />
            </div>
          ) : null}
        </div>

        {/* The event's own pages, one card each (issue #169). The row renders
            nothing when none of the pages exist, so it never offers a dead
            end. */}
        <div className="mt-xl">
          <ResourceCards />
        </div>
      </div>
    </article>
  );
}

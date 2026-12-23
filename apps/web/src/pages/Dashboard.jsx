// The signed-in attendee's home (issue #168, CJS parity M8 issue 7).
//
// The cards own their account, schedule, reply-notification and event data.
// The shell arranges them and carries no data or subscriptions itself.
import { useOutletContext } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import AdminEntryLink from '../components/AdminEntryLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import LiveUpdatesCard from '../components/LiveUpdatesCard.jsx';
import ProfileSidebar from '../components/ProfileSidebar.jsx';
import RegistrationReminderCard from '../components/RegistrationReminderCard.jsx';
import MySessionsCard from '../components/dashboard/MySessionsCard.jsx';
import NotificationInbox from '../components/dashboard/NotificationInbox.jsx';
import ResourceCards from '../components/dashboard/ResourceCards.jsx';
import { primaryActionClass } from '../components/controlClasses.js';
import { useRouteResult, useRouteSignIn } from '../lib/routeResult.js';

export default function Dashboard() {
  const accountViews = useOutletContext();
  const { user } = useAuth();
  const { text } = usePublicLanguage();
  const { features } = useEventConfig();
  const { profile, status } = useProfile();

  useRouteResult(Boolean(user));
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

      {/* Account cards share the responsive grid. Each card hides itself
          when its feature or the current account's access is unavailable. */}
      <div className="mt-xl grid items-start gap-lg lg:grid-cols-2">
        {/* Draws nothing unless questions are still unanswered (ADR 0008 §5). */}
        <RegistrationReminderCard />
        <MySessionsCard />
        <NotificationInbox />
        <ProfileSidebar />
        {features.liveUpdates ? (
          <div className="min-w-0">
            <LiveUpdatesCard />
          </div>
        ) : null}
      </div>

      {/* The event's own pages, one card each (issue #169). The row renders
          nothing when none of the pages exist, so it never offers a dead
          end. */}
      <div className="mt-xl">
        <ResourceCards />
      </div>
    </article>
  );
}

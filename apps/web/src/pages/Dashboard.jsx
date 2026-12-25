// The signed-in attendee's home (issue #168, CJS parity M8 issue 7).
//
// The cards own their account, schedule, reply-notification and event data.
// The shell arranges them and carries no data or subscriptions itself. It
// draws them in order, each one after all before it have answered, so a late
// answer has nothing under it to move (#2504). A failed read, or the SDK's own
// sign that it cannot reach the server, ends a card's wait too: the card then
// says so or draws nothing, and holds back none after it.
import { Fragment, useState } from 'react';
import { useOutletContext } from 'react-router';
import { siteHasRoute } from 'shared/routing';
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
import { REGISTRATION_STATUS_LABELS } from '../lib/registrationStatusLabels.js';
import { takesSiteRegistrations } from '../lib/useRegistrationLink.js';
import { useRouteResult, useRouteSignIn } from '../lib/routeResult.js';

export default function Dashboard() {
  const accountViews = useOutletContext();
  const { user } = useAuth();
  const { text } = usePublicLanguage();
  const { eventConfig, features, featuresStatus } = useEventConfig();
  const { profile, status, profileUnanswered, attendeeAccess } = useProfile();

  const [registrationWaiting, setRegistrationWaiting] = useState(true);
  const [sessionsWaiting, setSessionsWaiting] = useState(true);
  const [inboxWaiting, setInboxWaiting] = useState(true);
  const [updatesWaiting, setUpdatesWaiting] = useState(true);
  // One for each card below; the profile card waits for nothing.
  const waits = [registrationWaiting, sessionsWaiting, inboxWaiting, false, Boolean(features.liveUpdates) && updatesWaiting];
  // The site listens to its settings on every page. When the browser gives them
  // from its cache, the connection has gone, and no card's answer comes for now.
  const answered = waits.includes(true) && featuresStatus !== 'cached' ? waits.indexOf(true) : waits.length;
  // Where an account is how people register, this is the first page after it.
  // Speakers and the site team stay 'pending' and wait for no approval.
  const registersHere = takesSiteRegistrations(eventConfig, features);
  const pending = profile?.registrationStatus === 'pending';
  const requested = registersHere && pending && !attendeeAccess && profile.role !== 'site_team';
  const registration = registersHere && (requested || !pending) ? REGISTRATION_STATUS_LABELS[profile?.registrationStatus] : null;
  // A drawn card stays drawn: no later wait hides it again.
  const [shown, setShown] = useState(0);
  if (answered > shown) setShown(answered);
  const drawn = shown === waits.length;

  useRouteResult(Boolean(user) && drawn);
  useRouteSignIn(!user, text('Sign in to see your dashboard.', 'Inicia sesión para ver tu panel.'));

  if (status === 'pending-account' && !profileUnanswered) {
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
          {requested ? text('Welcome', 'Hola') : text('Welcome back', 'Hola de nuevo')}{profile?.displayName ? `, ${profile.displayName}` : ''}.
          {features.events === true ? null : text(' This is your place at the event.', ' Aquí tienes todo lo tuyo en el evento.')}
        </p>
        {registration ? (
          <div className="mt-md max-w-prose text-body">
            <p className="font-semibold text-text-primary">{text(...registration)}</p>
            {requested ? (
              <p className="mt-3xs text-text-secondary">
                {text('Your request to attend arrived. You get an email when the organizers approve it.', 'Recibimos tu solicitud para asistir. Te llegará un correo cuando el equipo organizador la apruebe.')}
              </p>
            ) : null}
          </div>
        ) : null}
        {/* At the door this is the page a person opens to reach the ticket code. A request has no ticket. */}
        {!requested && siteHasRoute('tickets/mine', features) ? <Link to="/tickets/mine" className={`${primaryActionClass} mt-md`}>{text('Your tickets', 'Tus entradas')}</Link> : null}
        <AdminEntryLink account={accountViews} />
      </header>

      {/* Account cards share the responsive grid. Each card hides itself
          when its feature or the current account's access is unavailable. */}
      <div className="mt-xl grid items-start gap-lg lg:grid-cols-2">
        {[
          // Draws nothing when the registration form asks nothing (ADR 0008 §5).
          <RegistrationReminderCard key="registration" onWaitingChange={setRegistrationWaiting} />,
          <MySessionsCard key="sessions" onWaitingChange={setSessionsWaiting} />,
          <NotificationInbox key="inbox" onWaitingChange={setInboxWaiting} />,
          <ProfileSidebar key="profile" />,
          features.liveUpdates ? <LiveUpdatesCard key="updates" onWaitingChange={setUpdatesWaiting} /> : null,
        ].map((card, index) => (
          <Fragment key={index}>
            {/* Mounted before it is drawn, because the card asks for its own data. A card with nothing to show leaves no gap. */}
            <div className={index < shown ? 'min-w-0 empty:hidden' : 'hidden'}>{card}</div>
            {index === shown ? <LoadingState pageLoad label={text('Loading your dashboard…', 'Cargando tu panel…')} /> : null}
          </Fragment>
        ))}
      </div>

      {/* The event's own pages, one card each (issue #169). The row renders
          nothing when none of the pages exist, so it never offers a dead
          end. */}
      {drawn ? (
        <div className="mt-xl">
          <ResourceCards />
        </div>
      ) : null}
    </article>
  );
}

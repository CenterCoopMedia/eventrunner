// The signed-in speaker's home (issue #210, CJS parity M12 issue 1).
//
// users/{uid}.speakerId identifies the canonical record, but it does not
// carry the speaker pipeline status. The dashboard reads that status through
// getOwnSpeakerProfile, the same owner-checked endpoint as the profile wizard.
// Only accepted and approved records enter. Every other signed-in account is
// sent to the attendee dashboard; a failed request stays visible and retryable
// because a network error is not evidence that the account is not a speaker.
import { useEffect, useLayoutEffect, useState } from 'react';
import { Navigate, useLocation, useOutletContext } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import AdminEntryLink from '../components/AdminEntryLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useContent } from '../contexts/ContentContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LiveUpdatesCard from '../components/LiveUpdatesCard.jsx';
import LoadingState from '../components/LoadingState.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import SpeakerSessionHub from '../components/speaker/SpeakerSessionHub.jsx';
import SpeakerActionItems from '../components/speaker/SpeakerActionItems.jsx';
import SpeakerResourceCard from '../components/speaker/SpeakerResourceCard.jsx';
import SpeakerStatusHeader from '../components/speaker/SpeakerStatusHeader.jsx';
import { secondaryActionClass } from '../components/controlClasses.js';
import { getOwnSpeakerProfile } from '../lib/speakerProfileApi.js';
import { speakerRefusalWords } from '../lib/speakerSpanish.js';
import { useOwnSpeaker } from '../lib/useOwnSpeaker.js';
import { isSpeakerDashboardEligible } from '../lib/speakerDashboardEligibility.js';
import { useRouteResult } from '../lib/routeResult.js';

const SPEAKER_STATUS = Object.freeze({
  accepted: {
    label: ['Accepted', 'Aceptado'],
    detail: ['An organizer is reviewing your speaker profile before it appears on the public programme.', 'El equipo del evento revisa tu perfil de ponente antes de que aparezca en el programa público.'],
  },
  approved: {
    label: ['Approved', 'Aprobado'],
    detail: ['Your speaker profile is live on the public programme.', 'Tu perfil de ponente ya aparece en el programa público.'],
  },
});

/** The longest the sessions wait for the checklist above them (#2396). */
const CHECKLIST_WAIT_MS = 3_000;

const statusCardClass =
  'rounded-brand-lg border-hairline border-rule-hairline bg-surface-alt p-md';

export default function SpeakerDashboard() {
  const accountViews = useOutletContext();
  const location = useLocation();
  const { text } = usePublicLanguage();
  const { user } = useAuth();
  const { eventConfig, features } = useEventConfig();
  const { scheduleData } = useContent();
  const { status: accountStatus } = useProfile();
  const { speakerId, pending: linkPending } = useOwnSpeaker();
  const scope = JSON.stringify([user?.uid ?? '', speakerId ?? '']);
  const [load, setLoad] = useState({ scope: '', status: 'idle', speaker: null, error: null });
  const [attempt, setAttempt] = useState(0);
  const [materialsRevision, setMaterialsRevision] = useState(0);
  const [checklistWaiting, setChecklistWaiting] = useState(true);
  // Whose sessions are drawn. Once drawn, no later check hides them again.
  const [drawnScope, setDrawnScope] = useState(null);

  useEffect(() => {
    if (!user || accountStatus !== 'ready' || !speakerId) return undefined;
    let current = true;
    setLoad({ scope, status: 'loading', speaker: null, error: null });
    setChecklistWaiting(true);
    setDrawnScope(null);
    getOwnSpeakerProfile({ user, speakerId }).then(
      (speaker) => {
        if (current) setLoad({ scope, status: 'ready', speaker, error: null });
      },
      (error) => {
        if (current) {
          setLoad({
            scope,
            status: 'error',
            speaker: null,
            error: speakerRefusalWords(error, 'Your speaker dashboard could not be loaded.', 'No se pudo cargar tu panel de ponente. Inténtalo de nuevo en un momento.'),
          });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [user, accountStatus, speakerId, scope, attempt]);

  // The checklist grows when its answer arrives, so what is below it is drawn
  // with that answer and does not move. A link to a place on this page does
  // not wait: ScrollReset looks for that place for a short time only.
  const ready = load.scope === scope && load.status === 'ready';
  const drawn = drawnScope === scope;
  useLayoutEffect(() => {
    if (!ready || drawn) return undefined;
    if (!checklistWaiting || location.hash) {
      setDrawnScope(scope);
      return undefined;
    }
    const timer = setTimeout(() => setDrawnScope(scope), CHECKLIST_WAIT_MS);
    return () => clearTimeout(timer);
  }, [ready, drawn, checklistWaiting, location.hash, scope]);

  useRouteResult(Boolean(user) && Boolean(speakerId) && ready);

  if (user && (accountStatus === 'pending-account' || (!speakerId && linkPending))) {
    return (
      <div className="mt-lg">
        <LoadingState pageLoad label={text('Loading your speaker dashboard…', 'Cargando tu panel de ponente…')} />
      </div>
    );
  }

  if (!user) {
    // Keep the deep link mounted through authentication. AuthContext updates
    // this branch in place after SignInPanel succeeds, and the dashboard then
    // resumes its owner-checked load without losing the requested URL.
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Sign in to continue', 'Inicia sesión para continuar')}</h1>
        <p className="mt-xs text-body text-text-secondary text-pretty">
          {text('Your speaker dashboard is part of your account. Sign in below to continue where you left off.', 'Tu panel de ponente es parte de tu cuenta. Inicia sesión aquí abajo para continuar donde lo dejaste.')}
        </p>
        <div className="mt-lg">
          <SignInPanel />
        </div>
      </article>
    );
  }
  if (accountStatus === 'ready' && !speakerId) return <Navigate to="/dashboard" replace />;

  if (load.scope === scope && load.status === 'error') {
    return (
      <EmptyState
        page
        title={text('Your speaker dashboard could not be loaded', 'No se pudo cargar tu panel de ponente')}
        description={text(...load.error)}
        action={
          <button type="button" onClick={() => setAttempt((value) => value + 1)} className={secondaryActionClass}>
            {text('Try again', 'Inténtalo de nuevo')}
          </button>
        }
      />
    );
  }

  if (!ready) {
    return (
      <div className="mt-lg">
        <LoadingState pageLoad label={text('Loading your speaker dashboard…', 'Cargando tu panel de ponente…')} />
      </div>
    );
  }

  if (!isSpeakerDashboardEligible(load.speaker)) return <Navigate to="/dashboard" replace />;
  const status = SPEAKER_STATUS[load.speaker.status];
  const searchParams = new URLSearchParams(location.search);

  const name = [load.speaker.firstName, load.speaker.lastName]
    .filter((part) => typeof part === 'string' && part.trim())
    .join(' ');

  return (
    <article>
      <header>
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Speaker dashboard', 'Panel de ponente')}</h1>
        <p className="mt-xs text-body text-text-secondary">
          {text(`Welcome back${name ? `, ${name}` : ''}. This is your place at the event.`, `Te damos la bienvenida de nuevo${name ? `, ${name}` : ''}. Este es tu lugar en el evento.`)}
        </p>
        <AdminEntryLink account={accountViews} />
      </header>

      <SpeakerStatusHeader
        eventConfig={eventConfig}
        scheduleData={scheduleData}
        speakerId={speakerId}
      />

      <SpeakerActionItems
        speaker={load.speaker}
        scheduleData={scheduleData}
        eventConfig={eventConfig}
        user={user}
        refreshKey={materialsRevision}
        onWaitingChange={setChecklistWaiting}
      />

      {/* While it is held, it marks the page as loading, so the footer stays back (index.css). */}
      <div hidden={!drawn} data-page-load={drawn ? undefined : ''} data-loading-stage={drawn ? undefined : 'initial'}>
        <SpeakerSessionHub
          user={user}
          eventConfig={eventConfig}
          scheduleData={scheduleData}
          speakerId={speakerId}
          requestedSessionId={searchParams.get('session')}
          requestedTab={searchParams.get('tab')}
          navigationKey={location.key}
          onMaterialsChanged={() => setMaterialsRevision((value) => value + 1)}
        />

        <SpeakerResourceCard />

        <div className="mt-xl grid items-start gap-lg lg:grid-cols-2">
          <section aria-labelledby="speaker-status-heading" className={statusCardClass}>
            <h2 id="speaker-status-heading" className="font-heading text-h3 font-semibold text-text-primary">
              {text('Your speaker profile', 'Tu perfil de ponente')}
            </h2>
            <dl className="mt-md font-data text-caption">
              <div>
                <dt className="text-text-secondary">{text('Speaker status', 'Estado como ponente')}</dt>
                <dd className="text-text-primary">{text(...status.label)}</dd>
              </div>
            </dl>
            <p className="mt-sm text-body text-text-secondary">{text(...status.detail)}</p>
            <Link to="/speaker/profile" className={`${secondaryActionClass} mt-md`}>
              {text('Edit your speaker profile', 'Editar tu perfil de ponente')}
            </Link>
          </section>

          {features.liveUpdates ? (
            <div className="min-w-0">
              <LiveUpdatesCard />
            </div>
          ) : null}
        </div>
      </div>
    </article>
  );
}

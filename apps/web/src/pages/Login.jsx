// Sign-in page (issue #11: Google and emailed code only; the
// magic-link branch and its inbox screen are gone).
//
// The form itself lives in components/SignInPanel.jsx, which the speaker
// invite-acceptance page mounts too (issue #21): §9 rewrites SpeakerAccept's
// email path onto the same request-code / enter-code flow, and one
// implementation is what keeps them from drifting. This page owns the
// heading, the already-signed-in branch, and where a successful sign-in
// lands.
//
// Editorial base restyle (design brief §2.1, §2.4): the already-signed-in
// state sits in a hairline-ruled block tinted by --color-surface-alt, the
// same flat-tint device SignInPanel itself uses — never a shadowed,
// rounded card.
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import { primaryButtonClass, secondaryButtonClass } from '../components/controlClasses.js';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useEventClock } from '../hooks/useEventClock.js';
import { siteRegistrationOpen, takesSiteRegistrations } from '../lib/useRegistrationLink.js';
import { REGISTRATION_STATUS_LABELS } from '../lib/registrationStatusLabels.js';
import { adminReturnPath } from '../lib/adminReturnPath.js';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { teamSignsInWhenClosed } from 'shared/config/dataDeletion';
import { accountsDeletedOn, accountsDeletedSentence } from 'shared/config/lifecycle';
import LoadingState from '../components/LoadingState.jsx';

/** The register button leads here too, so say where the registration stands. The line waits for the account. */
function RegistrationState() {
  const { text } = usePublicLanguage();
  const label = REGISTRATION_STATUS_LABELS[useProfile().profile?.registrationStatus];
  return <p className="min-h-[1lh] font-semibold text-text-primary">{label ? text(...label) : null}</p>;
}

export default function Login() {
  const { text, localize, language } = usePublicLanguage();
  const { user, loading, authStalled, signOut, authError, retryAuth } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { eventConfig, features } = useEventConfig();
  const readOnlyDemo = isReadOnlyDemo(eventConfig);
  const returnPath = adminReturnPath(location.state?.from);
  // Where people register with an account, the dashboard says how it stands.
  const landing = returnPath || (takesSiteRegistrations(eventConfig, features) ? '/dashboard' : '/');
  const takesRegistrations = siteRegistrationOpen(eventConfig, useEventClock(), features);
  const deletedOn = accountsDeletedOn(eventConfig);
  const teamOnly = readOnlyDemo && teamSignsInWhenClosed(eventConfig);
  const [reauthenticateUid, setReauthenticateUid] = useState(null);
  const panelOnly = (readOnlyDemo && !returnPath) || authError;
  const checkingSignIn = !panelOnly && loading && !authStalled;
  // The check ran past SIGN_IN_WAIT_MS (issue 1357). Offer the options and a
  // reload; Firebase's answer still replaces this view when it arrives.
  const stalled = !panelOnly && loading && authStalled;
  // LoadingState announces only the end of an active wait, so the answer
  // that arrives after the stalled view gets its own status line.
  const [waitedPastLimit, setWaitedPastLimit] = useState(false);
  if (stalled && !waitedPastLimit) setWaitedPastLimit(true);
  const lateResult = waitedPastLimit && !loading && !panelOnly
    ? (user ? text('You are signed in.', 'Iniciaste sesión.') : text('Sign-in options are ready.', 'Las opciones de inicio de sesión están listas.'))
    : '';
  const stalledNotice = text(
    'We could not confirm your sign-in yet. You can sign in below or try again.',
    'Aún no pudimos confirmar tu inicio de sesión. Puedes iniciar sesión abajo o intentarlo de nuevo.',
  );

  function finishSignIn() {
    navigate(localize(landing), {
      replace: true,
      state: landing === '/dashboard' ? { fromSignIn: true } : undefined,
    });
  }

  function renderSignInContent() {
    if (panelOnly) return <div className="mt-lg"><SignInPanel keepCodeStepRoom /></div>;
    if (checkingSignIn) return null;
    if (user) return (
      <>
        <div className="mt-lg space-y-md border-hairline border-rule-hairline bg-surface-alt p-lg">
          <p className="text-text-primary">
            {user.email ? text(`You are signed in as ${user.email}.`, `Iniciaste sesión como ${user.email}.`) : text('You are signed in.', 'Iniciaste sesión.')}
          </p>
          {landing === '/dashboard' ? <RegistrationState /> : null}
          <Link to={landing} className={primaryButtonClass}>
            {returnPath ? text('Go to the admin CMS', 'Ir al gestor de contenido') : landing === '/dashboard' ? text('Go to your dashboard', 'Ir a tu panel') : text('Go to the home page', 'Ir a la página de inicio')}
          </Link>
          {returnPath && user.email && (!readOnlyDemo || teamOnly) ? (
            <button type="button" onClick={() => setReauthenticateUid(user.uid)} className={secondaryButtonClass}>
              {text(`Continue as ${user.email}`, `Continuar como ${user.email}`)}
            </button>
          ) : null}
          <button type="button" onClick={() => signOut()} className={secondaryButtonClass}>
            {text('Sign out', 'Cerrar sesión')}
          </button>
        </div>
        {reauthenticateUid === user.uid ? (
          <div className="mt-lg">
            <SignInPanel keepCodeStepRoom initialEmail={user.email} onSignedIn={finishSignIn} />
          </div>
        ) : null}
      </>
    );
    return (
      <>
        {stalled ? (
          <div className="mt-lg space-y-sm border-hairline border-rule-hairline bg-surface-alt p-md">
            <p className="text-text-primary">{stalledNotice}</p>
            <button type="button" onClick={retryAuth} className={secondaryButtonClass}>
              {text('Try again', 'Intentar de nuevo')}
            </button>
          </div>
        ) : null}
        {takesRegistrations ? (
          <p className="mt-xs text-body text-text-primary text-pretty">
            {text('To register, sign in below. This sends a request to attend, and the organizers approve it.', 'Para inscribirte, inicia sesión abajo. Así envías una solicitud para asistir, y el equipo organizador la aprueba.')}
          </p>
        ) : null}
        {/* Two lines of room: the live settings can bring the longer sentence after the first paint. */}
        <p className="mt-xs min-h-[2lh] text-body text-text-secondary text-pretty">
          {teamOnly
            ? text('This event is over. Only the people who run this site can sign in.', 'Este evento terminó. Solo pueden iniciar sesión las personas que administran el sitio.')
            : readOnlyDemo
            ? text('Use the Google account for your admin email. This demo does not send email codes.', 'Usa la cuenta de Google de tu correo de administración. Esta demostración no envía códigos por correo.')
            : deletedOn ? accountsDeletedSentence(deletedOn, language)
            : eventConfig?.auth?.googleProviderEnabled === true
              ? text('Use your Google account, or get a one-time code by email. No password needed.', 'Usa tu cuenta de Google o recibe un código de un solo uso por correo. No necesitas contraseña.')
              : text('Get a one-time code by email. No password needed.', 'Recibe un código de un solo uso por correo. No necesitas contraseña.')}
        </p>

        <div className="mt-lg">
          <SignInPanel keepCodeStepRoom onSignedIn={finishSignIn} />
        </div>
      </>
    );
  }

  return (
    <article className="reading-page mx-auto max-w-md">
      <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Sign in', 'Iniciar sesión')}</h1>
      <LoadingState
        pageLoad
        active={checkingSignIn}
        label={text('Checking your sign-in…', 'Comprobando el inicio de sesión…')}
        completion={panelOnly ? '' : stalled ? stalledNotice : user
          ? text('You are signed in.', 'Iniciaste sesión.')
          : text('Sign-in options are ready.', 'Las opciones de inicio de sesión están listas.')}
        rows={0}
        onRetry={retryAuth}
      />
      {waitedPastLimit ? <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{lateResult}</p> : null}
      <section aria-label={text('Sign-in options', 'Opciones de inicio de sesión')} aria-busy={checkingSignIn}>
        {renderSignInContent()}
      </section>
    </article>
  );
}

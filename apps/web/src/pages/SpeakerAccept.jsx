// Speaker invite acceptance (ADR 0001, decision 8; issue #21).
//
// The page a speaker lands on from their invitation email. Three phases,
// and the middle one is why this is not just a button:
//
//   1. Check the link — POST validateSpeakerInvite with the ?token= from the
//      URL. The server answers 200 for a miss as well as a hit (one status
//      code for every outcome, so a network log is not an oracle), so the
//      branch is on `valid`, never on the HTTP status.
//   2. Sign in — acceptance needs an authenticated uid, because §9 retires
//      magic links entirely: the invitation is a claim ticket presented BY an
//      account, not a credential that signs anybody in. The form is the SAME
//      components/SignInPanel.jsx /signin mounts, which is what §9 means by
//      "the email path becomes request-code/enter-code".
//   3. Accept — POST acceptSpeakerInvite with the ID token. The server links
//      users.speakerId ↔ speakers.uid inside one transaction (§4.3 seam #3)
//      and burns the token.
//
// Signing in does not accept anything on its own. The click is the consent,
// and it is deliberately separate from the sign-in: a speaker who reaches
// this page signed in as the wrong account must be able to see WHICH account
// before they bind an invitation to it.
//
// Editorial base restyle (design brief §2.1, §2.4): every step sits in a
// hairline-ruled block tinted by --color-surface-alt — the same device
// SignInPanel uses — rather than a shadowed, rounded card.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadingState from '../components/LoadingState.jsx';
import {
  SpeakerInviteError,
  acceptSpeakerInvite,
  validateSpeakerInvite,
} from '../lib/speakerInvites.js';
import { IS_DEMO } from '../lib/demoMode.js';
import { SECURITY_CHECK, SECURITY_CHECK_WORDS } from '../lib/securityCheck.js';
import { primaryActionClass, secondaryActionClass } from '../components/controlClasses.js';
import BusyLabel from '../components/BusyLabel.jsx';
import { useRouteResult } from '../lib/routeResult.js';

// What the invitation asks for (INVITE_TYPES in functions/src/speakers/invites.cjs).
const INVITED_TO = Object.freeze({
  speaker: 'participar como ponente',
  panelist: 'participar como panelista',
  moderator: 'moderar una sesión',
  'workshop leader': 'dirigir un taller',
});
// The Spanish for a refused answer, by the server's code.
const REFUSALS = Object.freeze({
  unconfirmed: 'El servidor no confirmó tu respuesta. Es posible que se haya guardado. Selecciona «Aceptar la invitación» otra vez para comprobarlo. Puedes repetirlo desde esta cuenta sin problema.',
  [SECURITY_CHECK]: SECURITY_CHECK_WORDS[1],
  unauthorized: 'Inicia sesión primero y abre de nuevo el enlace de la invitación.',
  'email-mismatch': 'Esta invitación se envió a una dirección de correo distinta de la de tu cuenta.',
  'link-occupied': 'La cuenta con la que iniciaste sesión ya está vinculada a otro registro de ponente. Inicia sesión con la cuenta que usas para este evento o pide al equipo del evento que desvincule el otro registro.',
  'account-not-ready': 'Tu cuenta todavía se está preparando. Espera un momento e inténtalo de nuevo.',
});

const Panel = ({ children }) => (
  <div className="mt-lg space-y-md border-hairline border-rule-hairline bg-surface-alt p-lg">
    {children}
  </div>
);

/**
 * Static demo build only (lib/demoMode.js). Says what this page does on a
 * real deployment rather than claiming the visitor's link is expired or
 * invalid — nothing about it was checked, and pretending otherwise would be
 * the one demo state that reads as a bug.
 */
function DemoInviteNotice() {
  const { text } = usePublicLanguage();
  return (
    <article className="mx-auto max-w-md">
      <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Your invitation', 'Tu invitación')}</h1>
      <Panel>
        <p className="font-heading text-h3 font-semibold text-text-primary">
          {text('Invitations are disabled in this demo', 'Las invitaciones están desactivadas en esta demostración')}
        </p>
        <p className="text-body text-text-secondary text-pretty">
          {text(
            'On a real deployment this page checks the invitation link an organizer emailed you, then links it to the account you sign in with. This is a read-only tour of a fictional event, so no invitation is checked and nothing leaves your browser.',
            'En un sitio real, esta página comprueba el enlace de invitación que recibiste por correo y lo vincula a la cuenta con la que inicias sesión. Este es un recorrido de solo lectura por un evento ficticio: no se comprueba ninguna invitación y nada sale de tu navegador.',
          )}
        </p>
        <Link to="/" className={primaryActionClass}>
          {text('Back to the event', 'Volver al evento')}
        </Link>
      </Panel>
    </article>
  );
}

export default function SpeakerAccept() {
  const { text, language } = usePublicLanguage();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const { user, loading, signOut } = useAuth();

  const [check, setCheck] = useState({ state: 'checking', invite: null, reason: null });
  const [accepting, setAccepting] = useState(false);
  const [accepted, setAccepted] = useState(null); // the server's success payload
  const [error, setError] = useState(null); // { code, message }
  const errorRef = useRef(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    // Static demo build (lib/demoMode.js): every other read path in the app
    // is inert because Firestore is offline, but validating an invitation is
    // a plain POST to the functions origin, which nothing else switches off.
    // The token comes from the URL, so merely opening a shared
    // /speaker/accept?token=… link in the demo would send it offsite. Never
    // call out; DemoInviteNotice below is what renders instead. In a normal
    // client build IS_DEMO is a compile-time `false` and this branch is
    // dropped.
    if (IS_DEMO) return undefined;
    if (!token) {
      setCheck({ state: 'invalid', invite: null, reason: 'missing' });
      return undefined;
    }
    let cancelled = false;
    setCheck({ state: 'checking', invite: null, reason: null });
    (async () => {
      try {
        const result = await validateSpeakerInvite(token);
        if (cancelled) return;
        if (result?.valid) {
          setCheck({ state: 'valid', invite: result, reason: null });
        } else {
          setCheck({
            state: result?.reason === 'expired' ? 'expired' : 'invalid',
            invite: null,
            reason: result?.reason ?? 'invalid',
          });
        }
      } catch (err) {
        if (cancelled) return;
        // A network failure is NOT an invalid link — telling a speaker their
        // invitation is bad because their train went through a tunnel is the
        // one error here they cannot recover from on their own.
        setCheck({ state: 'unreachable', invite: null, reason: err?.code ?? 'network' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const accept = useCallback(async () => {
    setError(null);
    setAccepting(true);
    try {
      const idToken = await user.getIdToken();
      const result = await acceptSpeakerInvite({ token, idToken, lang: language });
      setAccepted(result);
    } catch (err) {
      setError({
        code: err instanceof SpeakerInviteError ? err.code : 'unknown',
        message:
          err instanceof SpeakerInviteError
            ? err.message
            : 'Your response to the invitation could not be confirmed. Try again.',
        invitedEmailMasked:
          err instanceof SpeakerInviteError ? err.invitedEmailMasked : null,
      });
      // An expired or already-used invitation is a fact about the link, not
      // about this attempt: move the whole page into that state so the
      // speaker gets the "ask for a new one" copy instead of a retry button
      // that can never succeed.
      if (err?.code === 'invite-expired') {
        setCheck({ state: 'expired', invite: null, reason: 'expired' });
      } else if (err?.code === 'invite-invalid') {
        setCheck({ state: 'invalid', invite: null, reason: 'invalid' });
      }
    } finally {
      setAccepting(false);
    }
  }, [token, user, language]);

  // The invitation itself is the content; the sign-in panel a signed-out
  // visitor sees in its place says nothing.
  useRouteResult(!IS_DEMO && Boolean(user) && !accepted && !['checking', 'unreachable', 'expired', 'invalid'].includes(check.state));

  // Every hook above has run, so this early return is safe — and it must
  // come before the `checking` branch below, because the demo never leaves
  // that state: the effect returns without validating anything, so the page
  // would otherwise sit on the spinner forever.
  //
  // Written as a bare `IS_DEMO` test rather than a branch on `check.state`
  // so the bundler can fold it: with the flag unset the condition is a
  // literal `false`, the branch goes, and DemoInviteNotice becomes an
  // unreferenced top-level function that tree-shakes out — the same shape,
  // and the same reason, as components/SignInPanel.jsx's DemoSignInNotice.
  if (IS_DEMO) return <DemoInviteNotice />;

  if (loading || check.state === 'checking') {
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Your invitation', 'Tu invitación')}</h1>
        <div className="mt-lg">
          <LoadingState pageLoad label={text('Checking your invitation…', 'Comprobando tu invitación…')} />
        </div>
      </article>
    );
  }

  if (check.state === 'unreachable') {
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Your invitation', 'Tu invitación')}</h1>
        <EmptyState
          title={text('We could not check your invitation', 'No pudimos comprobar tu invitación')}
          description={check.reason === SECURITY_CHECK ? text(...SECURITY_CHECK_WORDS) : text(
            'This looks like a connection problem rather than a problem with your link. Check your connection and reload this page.',
            'Parece un problema de conexión y no de tu enlace. Comprueba tu conexión y vuelve a cargar esta página.',
          )}
        />
      </article>
    );
  }

  if (check.state === 'expired') {
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Your invitation', 'Tu invitación')}</h1>
        <EmptyState
          title={text('This invitation has expired', 'Esta invitación venció')}
          description={text(
            'Invitation links stop working after two weeks. Ask the organizers to send you a new one — nothing is lost, and the new link works the same way.',
            'Los enlaces de invitación dejan de funcionar después de dos semanas. Pide al equipo del evento que te envíe otro. No se pierde nada, y el enlace nuevo funciona igual.',
          )}
        />
      </article>
    );
  }

  if (check.state === 'invalid') {
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Your invitation', 'Tu invitación')}</h1>
        <EmptyState
          title={text('This invitation link is not valid', 'Este enlace de invitación no es válido')}
          description={text(
            'It may have already been used, been replaced by a newer invitation, or been copied incompletely. If you are already a speaker, sign in with your invited address to open your dashboard. Otherwise, ask the organizers to send you a new invitation.',
            'Es posible que ya se haya usado, que lo haya reemplazado una invitación más reciente o que se haya copiado incompleto. Si ya eres ponente, inicia sesión con la dirección que recibió la invitación para abrir tu panel. Si no, pide al equipo del evento que te envíe una invitación nueva.',
          )}
          action={<Link to="/speaker/dashboard" className={secondaryActionClass}>{text('Open your speaker dashboard', 'Abrir tu panel de ponente')}</Link>}
        />
      </article>
    );
  }

  if (accepted) {
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('You are confirmed', 'Tu participación está confirmada')}</h1>
        <Panel>
          <p role="status" className="text-text-primary">
            {text(
              `Thank you${accepted.speakerName ? `, ${accepted.speakerName}` : ''} — your invitation is accepted and linked to this account.`,
              `Gracias${accepted.speakerName ? `, ${accepted.speakerName}` : ''}. Aceptaste la invitación, y quedó vinculada a esta cuenta.`,
            )}
          </p>
          {/* /speaker/profile is the wizard (issue #22): it edits the
              CANONICAL speaker record an organizer approves, not /profile
              (the attendee users/{uid} record) — same route
              speaker.accepted's email CTA now points at
              (functions/src/speakers/invites.cjs). */}
          <p className="text-body text-text-secondary text-pretty">
            {text(
              'Next, write your speaker profile — your biography, photograph, and organization — for the public programme. It appears publicly once an organizer has reviewed it.',
              'Ahora escribe tu perfil de ponente para el programa público: tu biografía, tu foto y tu organización. Se publica cuando el equipo del evento lo haya revisado.',
            )}
          </p>
          <Link to="/speaker/profile" className={primaryActionClass}>
            {text('Write your speaker profile', 'Escribir tu perfil de ponente')}
          </Link>
        </Panel>
      </article>
    );
  }

  const invite = check.invite;

  return (
    <article className="mx-auto max-w-md">
      <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Your invitation', 'Tu invitación')}</h1>
      <p className="mt-xs text-body text-text-secondary text-pretty">
        {text(
          `${invite.speakerName ? `${invite.speakerName}, you` : 'You'} are invited to take part as a ${invite.inviteType || 'speaker'}.`,
          `${invite.speakerName ? `${invite.speakerName}, recibiste` : 'Recibiste'} una invitación para ${INVITED_TO[invite.inviteType || 'speaker'] ?? 'participar en el evento'}.`,
        )}
        {invite.invitedEmailMasked
          ? text(` We sent this invitation to ${invite.invitedEmailMasked}.`, ` La enviamos a ${invite.invitedEmailMasked}.`)
          : ''}
      </p>

      {user ? (
        <Panel>
          <p className="text-text-primary">
            {text(`You are signed in${user.email ? ` as ${user.email}` : ''}.`, `Iniciaste sesión${user.email ? ` como ${user.email}` : ''}.`)}
          </p>
          {error ? (
            <p
              ref={errorRef}
              tabIndex={-1}
              role="alert"
              className="flex items-start gap-xs border-hairline border-danger/40 bg-danger/10 px-sm py-xs font-data text-caption text-danger"
            >
              <span aria-hidden="true" className="font-semibold">
                !
              </span>
              <span>{text(error.message, REFUSALS[error.code] ?? 'No pudimos confirmar tu respuesta a la invitación. Inténtalo de nuevo.')}</span>
            </p>
          ) : null}
          {/* The invited address is an authorization boundary, not a
              preference (functions/src/speakers/invites.cjs): the server
              refuses to link an account at any other address, because a
              forwarded invitation would otherwise let whoever holds the
              link claim the speaker record and the access that comes with
              it. So the wrong-account case gets the instruction that
              actually resolves it rather than a retry button that cannot
              succeed — sign in at the invited inbox, which the emailed code
              does without a password. */}
          {error?.code === 'email-mismatch' ? (
            <div className="space-y-sm">
              <p className="text-body text-text-secondary text-pretty">
                {text('Sign in with', 'Inicia sesión con')}{' '}
                {error.invitedEmailMasked ? (
                  <strong>{error.invitedEmailMasked}</strong>
                ) : (
                  text('the invited address', 'la dirección que recibió la invitación')
                )}{' '}
                {text(
                  'and request a sign-in code at that address. To use this account, ask the organizers to re-send the invitation to it.',
                  'y solicita un código en esa dirección. Para usar esta cuenta, pide al equipo del evento que envíe la invitación a su dirección.',
                )}
              </p>
              <button type="button" onClick={() => signOut()} className={primaryActionClass}>
                {text('Sign in with the invited address', 'Iniciar sesión con la dirección de la invitación')}
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={accept}
                disabled={accepting}
                className={primaryActionClass}
              >
                <BusyLabel busy={accepting} pending={text('Accepting the invitation…', 'Aceptando la invitación…')}>{text('Accept the invitation', 'Aceptar la invitación')}</BusyLabel>
              </button>
              {/* The way out of link-occupied and of "wrong account"
                  generally: the account is the thing that has to change, and
                  signing out here keeps the token in the URL so the page
                  comes straight back to this step. */}
              <button type="button" onClick={() => signOut()} className={secondaryActionClass}>
                {text('Use a different account', 'Usar otra cuenta')}
              </button>
            </>
          )}
        </Panel>
      ) : (
        <>
          <p className="mt-md text-body text-text-secondary text-pretty">
            {text(
              `Sign in with the address this invitation was sent to${invite.invitedEmailMasked ? ` (${invite.invitedEmailMasked})` : ''} to accept it. The quickest way is a one-time code emailed to that address — no password needed.`,
              `Para aceptarla, inicia sesión con la dirección que recibió esta invitación${invite.invitedEmailMasked ? ` (${invite.invitedEmailMasked})` : ''}. Lo más rápido es un código de un solo uso que te enviamos a esa dirección. No necesitas contraseña.`,
            )}
          </p>
          <div className="mt-md">
            <SignInPanel />
          </div>
        </>
      )}
    </article>
  );
}

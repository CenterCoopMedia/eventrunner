// Self-service ticket claim (ADR 0001, decision 6; issue #33).
//
// The page every `ticket.claim_prompt` CTA links to (manual.cjs,
// eventbrite.cjs `getRegistrationPrompt`): a signed-in attendee types the
// order number from their confirmation email, the server matches it against
// their account's VERIFIED address and claims every ticket on that order
// for this account (ticketingVerifyOrder → claimTicketsForUser,
// functions/src/ticketing/registration.cjs).
//
// The no-oracle rule carries through to this page on purpose. The server
// answers the SAME 404 for "no such order", "that order belongs to another
// event", "the order's address does not match this account", and "somebody
// else already claimed it" — so this page renders exactly ONE failure state for
// all of them, "No ticket matches that order number," rather than trying to
// distinguish causes the server deliberately does not distinguish. Telling
// a stranger typing order numbers WHICH of those was true is exactly the
// oracle the single response code exists to close off.
//
// Editorial base restyle (design brief §2.1, §2.4): the form and the result
// sit in a hairline-ruled block tinted by --color-surface-alt, the same
// device SignInPanel and the speaker-invite page use — never a shadowed,
// rounded card.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useHref, useSearchParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import { LoadingStateView } from '../components/LoadingState.jsx';
import LoadingAnnouncement from '../components/LoadingAnnouncement.jsx';
import LoadingStatus from '../components/LoadingStatus.jsx';
import { TicketClaimError, verifyTicketOrder } from '../lib/ticketClaim.js';
import { inputClass, primaryActionClass } from '../components/controlClasses.js';
import useLoadingStage from '../lib/useLoadingStage.js';
import { isUnconfirmedError, noConnection } from '../lib/authedWrite.js';
import BusyLabel from '../components/BusyLabel.jsx';
import { useRouteOwner, useRouteSpeaker, useRouteWait } from '../lib/routeLoading.jsx';
import { useRouteResult } from '../lib/routeResult.js';

const Panel = ({ children, ...rest }) => (
  <div {...rest} className="mt-lg space-y-md border-hairline border-rule-hairline bg-surface-alt p-lg">
    {children}
  </div>
);

// Every claim links only the tickets whose attendee email is the account's
// verified address (registration.cjs claimTicket, email_mismatch). No claim
// accepts another address or needs an invitation link.
const CLAIM_EMAIL_RULE = [
  'Each ticket on an order has its own attendee email, and only that address can claim it. If someone else bought your ticket, use the email they entered for you, not theirs. If you have more than one Google account, choose the one with that address. You do not need an invitation link.',
  'Cada entrada de un pedido tiene el correo de su asistente, y solo ese correo puede reclamarla. Si otra persona compró tu entrada, usa el correo que escribió para ti, no el suyo. Si tienes más de una cuenta de Google, elige la que usa ese correo. No necesitas un enlace de invitación.',
];

const PREPARING_ACCOUNT = ['Setting up your account…', 'Preparando tu cuenta…'];
const RELOAD_CLAIM = [
  'Setting up your account. Check your connection and reload this page, or contact the organizers if this continues.',
  'Estamos preparando tu cuenta. Comprueba tu conexión y vuelve a cargar esta página, o comunícate con los organizadores si esto continúa.',
];

// Marked as a page wait (index.css), so the footer stays back until the form is drawn.
function PreparingAccount({ retryHref, stage }) {
  const { text } = usePublicLanguage();
  const prolonged = stage === 'prolonged';
  return (
    <Panel data-page-load="" data-loading-stage={stage}>
      <LoadingStatus label={text(...(prolonged ? RELOAD_CLAIM : PREPARING_ACCOUNT))} stage={stage} announce={false} />
      {prolonged ? (
        <a href={retryHref} className={primaryActionClass}>{text('Reload claim page', 'Volver a cargar la página')}</a>
      ) : null}
    </Panel>
  );
}

export default function TicketClaim() {
  const { text } = usePublicLanguage();
  const { user, loading: authLoading } = useAuth();
  const { profile, status } = useProfile();
  const [searchParams] = useSearchParams();

  // Authentication stays on this page, preserving both the emailed reference
  // and any edit. The form submits the order number only on an explicit action.
  const [orderNumber, setOrderNumber] = useState(() => (searchParams.get('order') || '').slice(0, 160));
  const [reauthenticate, setReauthenticate] = useState(null);
  const identity = user ? `${user.uid}:${user.email || ''}` : null;
  const needsSignIn = !user || !user.emailVerified || reauthenticate === identity;
  // A fresh sign-in can precede the auth trigger that creates users/{uid}.
  // Also reject a prior account's profile during the subscription transition.
  const preparing = !authLoading && !needsSignIn && (status !== 'ready' || profile?.id !== user.uid);
  const waiting = authLoading || preparing;
  const route = useRouteWait(waiting);
  const owned = useRouteOwner(route, waiting);
  const { stage, clock } = useLoadingStage({ active: waiting, routeAttempt: owned ?? undefined });
  const readyWords = needsSignIn ? text('Sign-in options are ready to claim your ticket.', 'Ya puedes iniciar sesión para reclamar tu entrada.') : text('The ticket claim form is ready.', 'El formulario para reclamar tu entrada está listo.');
  // A wait on the navigation's clock hands these words to the route, said
  // here if this region said a stage line; a later wait says them itself.
  useRouteResult(true, readyWords);
  const { said, spoke } = useRouteSpeaker(owned, readyWords);
  const waitLabel = authLoading ? text('Checking your sign-in…', 'Comprobando tu sesión…') : text(...PREPARING_ACCOUNT);
  // Both waits reload with the order number kept. A reload only reads.
  const retryParams = new URLSearchParams(searchParams);
  if (orderNumber || retryParams.has('order')) retryParams.set('order', orderNumber);
  const retryHref = useHref(`/ticket/claim?${retryParams.toString()}`);

  let feedback;
  if (authLoading) {
    feedback = (
      <>
        <LoadingStateView pageLoad label={waitLabel} rows={0} stage={stage} announce={false} />
        {stage === 'prolonged' ? <a href={retryHref} className={primaryActionClass}>{text('Reload claim page', 'Volver a cargar la página')}</a> : null}
      </>
    );
  } else if (preparing) {
    feedback = <PreparingAccount retryHref={retryHref} stage={stage} />;
  }

  return (
    <article className="mx-auto max-w-md">
      {(waiting || needsSignIn) ? <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Claim your ticket', 'Reclama tu entrada')}</h1> : null}
      {feedback}
      <LoadingAnnouncement
        label={waitLabel}
        stage={stage}
        clock={clock}
        active={waiting}
        completion={owned ? said : readyWords}
        onAnnounce={spoke}
        prolongedAnnouncement={preparing ? text(...RELOAD_CLAIM) : undefined}
      />
      <section aria-label={text('Ticket claim', 'Reclamar una entrada')} aria-busy={waiting}>
        {waiting ? null : needsSignIn ? (
          <>
            <p className="mt-md text-text-secondary" role={reauthenticate === identity && user ? 'alert' : undefined}>
              {!user
                ? text('Sign in with the email address on your ticket to claim it.', 'Inicia sesión con el correo electrónico de tu entrada para reclamarla.')
                : reauthenticate === identity
                  ? text('Your sign-in could not be verified. Sign in again before claiming your ticket.', 'No se pudo verificar tu sesión. Inicia sesión de nuevo antes de reclamar tu entrada.')
                  : text('Verify your email before claiming your ticket. Sign in with an emailed code below.', 'Verifica tu correo antes de reclamar tu entrada. Inicia sesión abajo con un código enviado por correo.')}
            </p>
            <p className="mb-md mt-xs text-text-secondary">{text(...CLAIM_EMAIL_RULE)}</p>
            <SignInPanel key={identity || 'signed-out'} initialEmail={user?.email || ''} onSignedIn={() => setReauthenticate(null)} />
          </>
        ) : (
          // Mount submission state only for the current verified account.
          <ClaimForm key={identity} user={user} orderNumber={orderNumber} setOrderNumber={setOrderNumber} onRequireSignIn={() => setReauthenticate(identity)} />
        )}
      </section>
    </article>
  );
}

function ClaimForm({ user, orderNumber, setOrderNumber, onRequireSignIn }) {
  const { language, text } = usePublicLanguage();
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null); // the server's success payload
  const [error, setError] = useState(null); // [English, Spanish] — one shape, every cause
  const errorRef = useRef(null);
  const active = useRef(true);
  const inFlight = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const submit = useCallback(
    async (event) => {
      event.preventDefault();
      if (inFlight.current || !active.current) return;
      const trimmed = orderNumber.trim();
      if (!trimmed) {
        setError(['Enter the order number from your confirmation email.', 'Escribe el número de pedido de tu correo de confirmación.']);
        return;
      }
      setError(null);
      inFlight.current = true;
      setSubmitting(true);
      try {
        const idToken = await user.getIdToken();
        if (!active.current) return;
        const claimed = await verifyTicketOrder({ orderNumber: trimmed, idToken, language });
        if (active.current) setResult(claimed);
      } catch (err) {
        if (!active.current) return;
        const unsent = noConnection(err);
        if (unsent) {
          setError(unsent);
          return;
        }
        if ((err instanceof TicketClaimError && [401, 403].includes(err.status)) || (typeof err?.code === 'string' && err.code.startsWith('auth/'))) {
          onRequireSignIn();
          return;
        }
        // Every server-side refusal (unknown order, wrong event, address
        // mismatch, another account holds the ticket) reaches here as the identical 404 —
        // see the module doc. A network failure gets its own honest
        // message instead of being folded into "no ticket matches",
        // because that IS distinguishable and recoverable by trying again.
        // A claim with no answer may have gone through (#1525), so it says
        // where to check rather than "try again".
        setError(err instanceof TicketClaimError && isUnconfirmedError(err)
          ? [err.message, 'El servidor no confirmó la solicitud. Es posible que la entrada ya esté reclamada. Abre Tus entradas para comprobarlo antes de intentarlo de nuevo.']
          : ['No ticket matches that order number. Check it against your confirmation email, or contact the organizers.', 'Ninguna entrada coincide con ese número de pedido. Compáralo con tu correo de confirmación o comunícate con los organizadores.']);
      } finally {
        inFlight.current = false;
        if (active.current) setSubmitting(false);
      }
    },
    [orderNumber, user, onRequireSignIn, language],
  );

  if (result) {
    return (
      <>
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Ticket claimed', 'Entrada reclamada')}</h1>
        <Panel>
          <p role="status" className="text-text-primary">
            {result.claimed > 1
              ? text(`${result.claimed} tickets on that order are now linked to your account.`, `Las ${result.claimed} entradas de ese pedido ya están vinculadas a tu cuenta.`)
              : text('Your ticket is now linked to your account.', 'Tu entrada ya está vinculada a tu cuenta.')}
          </p>
          <Link to="/tickets/mine" className={primaryActionClass}>
            {text('View and print your tickets', 'Ver e imprimir tus entradas')}
          </Link>
        </Panel>
      </>
    );
  }

  return (
    <>
      <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Claim your ticket', 'Reclama tu entrada')}</h1>
      <p className="mt-xs text-body text-text-secondary text-pretty">
        {text(
          `You are signed in${user.email ? ` as ${user.email}` : ''}. Enter the order number from your confirmation email. Only the tickets on that order assigned to ${user.email || 'this address'} are linked to this account.`,
          `Iniciaste sesión${user.email ? ` como ${user.email}` : ''}. Escribe el número de pedido de tu correo de confirmación. Solo se vinculan a esta cuenta las entradas de ese pedido asignadas a ${user.email || 'este correo'}.`,
        )}
      </p>
      <Panel>
        <form onSubmit={submit} noValidate>
          <label htmlFor="order-number" className="block font-semibold text-text-primary">
            {text('Order number', 'Número de pedido')}
          </label>
          <input
            id="order-number"
            name="orderNumber"
            type="text"
            autoComplete="off"
            value={orderNumber}
            onChange={(event) => setOrderNumber(event.target.value)}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? 'order-number-error' : undefined}
            className={`mt-2xs ${inputClass}`}
          />
          {error ? (
            <p
              id="order-number-error"
              ref={errorRef}
              tabIndex={-1}
              role="alert"
              className="mt-xs flex items-start gap-xs border-hairline border-danger/40 bg-danger/10 px-sm py-xs font-data text-caption text-danger"
            >
              <span aria-hidden="true" className="font-semibold">
                !
              </span>
              <span>{text(...error)}</span>
            </p>
          ) : null}
          <button type="submit" disabled={submitting} className={`${primaryActionClass} mt-md`}>
            <BusyLabel busy={submitting} pending={text('Claiming the ticket…', 'Reclamando la entrada…')}>{text('Claim ticket', 'Reclamar entrada')}</BusyLabel>
          </button>
        </form>
      </Panel>
    </>
  );
}

// The signed-out sign-in form, shared by /signin and the speaker
// invite-acceptance page (issue #11, issue #21).
//
// Extracted from Login.jsx rather than reimplemented: §9 rewrites
// SpeakerAccept's email path onto OTP, and two copies of a request-code /
// enter-code state machine is exactly how the two pages drift — one gets the
// 429 countdown, the other keeps a stale error slot, and only one of them is
// tested. There is one implementation and both pages mount it.
//
// Two paths:
//   • Google popup.
//   • Emailed six-digit code, two steps: email → sendOtpCode →
//     code → verifyOtpCode → signInWithCustomToken (AuthContext owns the
//     endpoint fetches and the custom-token exchange).
//
// Interface guidelines applied here: real labels with correct
// input types, clipboard access on the code field, submit enabled
// until the request starts, validation on submit with aria-invalid and focus
// moved to the error, 429 surfaced as friendly role="status" copy with a
// countdown, tabular numerals on timers, 44px touch targets.
//
// Editorial base restyle (design brief §2.1, §2.4): the form sits in a
// hairline-ruled block tinted by --color-surface-alt rather than a
// shadowed card — elevation by tint, never depth. The "or" divider between
// the Google and email paths is drawn with the hairline rule tokens
// (§2.1's rule device), not a raw color literal. Countdown and code digits
// take the mono face with tabular figures (§3.2): they are values a reader
// compares, not running prose. Every form `<label>` stays above its input —
// that is a control label, the one exemption the eyebrow ban names (§2.4),
// never an eyebrow to "fix".
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useAuth } from '../contexts/AuthContext.jsx';
import { OtpRequestError } from '../lib/signInRequests.js';
import { dropSignInStep, readSignInStep, saveSignInStep, signInStepKey } from '../lib/signInStep.js';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useToast } from '../contexts/ToastContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { adminReturnPath } from '../lib/adminReturnPath.js';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { loadFirebase, prepareAppCheck } from '../lib/firebaseLoader.js';
import { useRouteSignIn } from '../lib/routeResult.js';
import {
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from './controlClasses.js';
import { EMAIL_ADDRESS_RE as EMAIL_RE } from 'shared/email';
import { teamSignsInWhenClosed } from 'shared/config/dataDeletion';
import { accountsDeletedOn, accountsDeletedSentence } from 'shared/config/lifecycle';

/** Seconds remaining until `deadline` (ms epoch), ticking once per second. */
function useCountdown(deadline) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!deadline || deadline <= Date.now()) return undefined;
    const id = setInterval(() => {
      setTick((t) => t + 1);
      if (Date.now() >= deadline) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [deadline]);
  if (!deadline) return 0;
  return Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
}

function formatClock(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

/** A countdown at the end of its sentence: the clock to look at, whole minutes to hear. */
function Countdown({ seconds, lead }) {
  const { text } = usePublicLanguage();
  const minutes = Math.ceil(seconds / 60);
  return (
    <>
      {lead}{' '}
      <span aria-hidden="true" data-numeric className="font-mono">
        {formatClock(seconds)}
      </span>
      <span className="sr-only">
        {' '}
        {text(`about ${minutes} minute${minutes === 1 ? '' : 's'}`, `aproximadamente ${minutes} minuto${minutes === 1 ? '' : 's'}`)}
      </span>
      .
    </>
  );
}

// A refused code request. It does not say that the person asked too often.
const CANNOT_SEND = ['We cannot send a code right now.', 'No podemos enviar un código en este momento.'];

/** A Google sign-in that made a new account for a person who is not on the site's team. */
async function isNewOutsider(result) {
  const { getAdditionalUserInfo } = await loadFirebase();
  if (!getAdditionalUserInfo(result)?.isNewUser) return false;
  const { probeAdmin } = await import('../lib/adminProbe.js');
  return (await probeAdmin())?.status === 'denied';
}

const linkButtonClass =
  'touch-target inline-flex items-center rounded-brand px-2xs py-3xs font-data text-caption underline ' +
  'underline-offset-2 text-text-secondary hover:text-text-primary';

/**
 * Room for the code step, the taller one, from the start (#2606). The code
 * step comes with the server's answer, which can be long after the press, and
 * must not push down the footer. Only the sign-in page asks for it
 * (keepCodeStepRoom), where nothing but the footer follows the panel. On a
 * page with text after the panel the room is an empty gap. The room is
 * outside the panel's own border, so the email step does not look empty.
 * Measured in both languages, with a line to spare; sign-in-slow.spec.js
 * pins it.
 */
const CODE_STEP_ROOM = {
  code: 'min-h-[29rem] sm:min-h-[24rem]',
  google: 'min-h-[36rem] sm:min-h-[31rem]',
};

/**
 * Inline form error: not color alone (icon + text), focusable so submit
 * handlers can move focus onto it (tabIndex -1).
 */
export function FormError({ id, message, errorRef }) {
  if (!message) return null;
  return (
    <p
      id={id}
      ref={errorRef}
      tabIndex={-1}
      className="flex items-start gap-xs rounded-brand border-hairline border-danger/40 bg-danger/10 px-sm py-xs font-data text-caption text-danger"
    >
      <span aria-hidden="true" className="font-semibold">
        !
      </span>
      <span>{message}</span>
    </p>
  );
}

/**
 * @param {{ onSignedIn?: () => void, initialEmail?: string, allowEmailCode?: boolean, allowGoogle?: boolean }} props
 *   `onSignedIn` fires after either path completes — the caller decides
 *   where that leads (the home page from /signin, staying put on the
 *   acceptance page). `initialEmail` prefills the address the invitation
 *   was sent to, when the caller knows it. `allowEmailCode` is false when
 *   the server refuses one-time codes. `allowGoogle` follows the site's
 *   hosting setup, with the historical demo's admin exception. `deletedOn` is
 *   the day the site deleted its attendee accounts (#675), or null.
 */
function SignInForm({ onSignedIn, initialEmail = '', allowEmailCode = true, allowGoogle = false, deletedOn = null, keepCodeStepRoom = false, card = false }) {
  const { text, language } = usePublicLanguage();
  const { user, signInWithGoogle, sendOtpCode, verifyOtpCode } = useAuth();
  const { showToast } = useToast();
  const stepKey = signInStepKey(user?.uid, useLocation().pathname);
  const [restored] = useState(() => allowEmailCode ? readSignInStep(stepKey) : null);
  // The email-code requests are attested; start reCAPTCHA while the reader types.
  useEffect(() => { if (allowEmailCode) prepareAppCheck(); }, [allowEmailCode]);

  const [step, setStep] = useState(restored ? 'code' : 'email');
  const [email, setEmail] = useState(restored?.email ?? initialEmail);
  const [code, setCode] = useState('');
  const [challengeId, setChallengeId] = useState(restored?.challengeId ?? null);
  const [expiresInMinutes, setExpiresInMinutes] = useState(() => (restored ? Math.ceil((restored.expiresAt - Date.now()) / 60_000) : null));
  const [expiresAt, setExpiresAt] = useState(restored?.expiresAt ?? null); // ms epoch
  const [retryAt, setRetryAt] = useState(null); // ms epoch (429 window)
  const [rateLimitMessage, setRateLimitMessage] = useState(null); // 429 w/o a countdown hint: [English, Spanish]
  const [busy, setBusy] = useState(null); // null | 'send' | 'verify' | 'google'
  const [error, setError] = useState(null); // { field: 'email'|'code'|null, message }
  const [linkNotice, setLinkNotice] = useState(false); // Google waits for this address's code

  const errorRef = useRef(null);
  const codeInputRef = useRef(null);
  const pendingSend = useRef(null);

  useLayoutEffect(() => {
    const page = window.location.pathname;
    return () => {
      if (pendingSend.current) {
        pendingSend.current = null;
        setBusy((current) => current === 'send' ? null : current);
      }
      if (window.location.pathname !== page) dropSignInStep(stepKey);
    };
  }, [stepKey]);

  const expirySeconds = useCountdown(expiresAt);
  const retrySeconds = useCountdown(retryAt);

  // Validation on submit: aria-invalid marks the field, focus moves to the
  // error (interface guidelines: Accessibility).
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const failWith = useCallback((field, err) => {
    setError({
      field,
      message:
        err instanceof OtpRequestError
          ? err.message
          : 'Sign-in could not be confirmed. Try again.',
      spanish: err?.code === 'accounts-deleted' && deletedOn ? accountsDeletedSentence(deletedOn, 'es')
        : err?.code === 'team-only' ? 'Este evento terminó. Solo pueden iniciar sesión las personas que administran el sitio.' : err?.spanish ?? (field === 'code' ? 'No se pudo verificar el código. Revisa el código o solicita otro.' : 'No se pudo completar el inicio de sesión. Inténtalo de nuevo.'),
    });
  }, [deletedOn]);

  async function requestCode(event) {
    event.preventDefault();
    if (busy === 'verify' || pendingSend.current) return;
    setError(null);
    setRateLimitMessage(null);
    const address = email.trim();
    if (!EMAIL_RE.test(address)) {
      setError({
        field: 'email',
        message: 'Enter a valid email address, like you@example.org.',
        spanish: 'Escribe una dirección de correo válida, como tu@example.org.',
      });
      return;
    }
    await sendCodeTo(address);
  }

  // Resolves true when the code was sent.
  async function sendCodeTo(address) {
    const request = Symbol();
    pendingSend.current = request;
    setBusy('send');
    try {
      const result = await sendOtpCode(address, language);
      if (pendingSend.current !== request) return false;
      const expires = Date.now() + result.expiresInMinutes * 60_000;
      saveSignInStep(stepKey, { challengeId: result.challengeId, email: address, expiresAt: expires });
      setEmail(address);
      setChallengeId(result.challengeId);
      setExpiresInMinutes(result.expiresInMinutes);
      setExpiresAt(expires);
      setRetryAt(null);
      setRateLimitMessage(null);
      setCode('');
      if (step === 'code') {
        showToast(text('New code sent. Check your inbox.', 'Te enviamos un código nuevo. Revisa tu correo.'));
        codeInputRef.current?.focus();
      } else {
        setStep('code');
      }
      return true;
    } catch (err) {
      if (pendingSend.current !== request) return false;
      if (err instanceof OtpRequestError && err.status === 429) {
        // Friendly rate-limit copy, announced via role="status" below. When
        // the server gives us a retry window we show a live countdown;
        // otherwise we still say it as status copy (no countdown to show,
        // but silence would look like nothing happened).
        if (err.retryAfterSeconds) {
          setRetryAt(Date.now() + err.retryAfterSeconds * 1000);
          setRateLimitMessage(null);
        } else {
          setRetryAt(null);
          setRateLimitMessage([`${CANNOT_SEND[0]} Try again later.`, `${CANNOT_SEND[1]} Inténtalo de nuevo más tarde.`]);
        }
      } else {
        // Route to the general (field: null) error slot, which renders on
        // both the email and code steps — a resend failure while already on
        // the code step must still be visible.
        failWith(null, err);
      }
      return false;
    } finally {
      if (pendingSend.current === request) {
        pendingSend.current = null;
        setBusy(null);
      }
    }
  }

  async function submitCode(event) {
    event.preventDefault();
    if (busy === 'verify' || pendingSend.current) return;
    setError(null);
    const digits = code.trim();
    if (!/^\d{6}$/.test(digits)) {
      setError({ field: 'code', message: 'Enter the six-digit code from the email.', spanish: 'Escribe el código de seis dígitos que recibiste por correo.' });
      return;
    }
    setBusy('verify');
    try {
      const result = await verifyOtpCode({ challengeId, email, code: digits }, () => dropSignInStep(stepKey));
      dropSignInStep(stepKey);
      showToast(result?.googleNotLinked
        ? text('Signed in. Google could not be added to this account, so keep using an emailed code.', 'Sesión iniciada. No se pudo agregar Google a esta cuenta; sigue usando un código por correo.')
        : text('Signed in.', 'Sesión iniciada.'));
      onSignedIn?.();
    } catch (err) {
      // These refuse the account, and the code is used up.
      if (err?.code === 'accounts-deleted' || err?.code === 'team-only') dropSignInStep(stepKey);
      failWith('code', err);
    } finally {
      setBusy(null);
    }
  }

  async function googleSignIn() {
    setError(null);
    setLinkNotice(false);
    setBusy('google');
    try {
      const result = await signInWithGoogle();
      // Google makes a new account by itself. After the attendee accounts were
      // deleted, only the site's team keeps one; the server deletes it too.
      if (deletedOn && await isNewOutsider(result)) {
        await result.user.delete();
        setError({ field: null, message: accountsDeletedSentence(deletedOn), spanish: accountsDeletedSentence(deletedOn, 'es') });
        return;
      }
      dropSignInStep(stepKey);
      showToast(text('Signed in.', 'Sesión iniciada.'));
      onSignedIn?.();
    } catch (err) {
      // The address already has an account that Google cannot join by
      // itself. An emailed code proves the address; the code sign-in then
      // adds Google to that account (keepGoogleForLink).
      if (err?.code === 'google-link-needed' && allowEmailCode) {
        // sendCodeTo changes the email only with the new challenge, so a
        // failed send keeps any earlier code usable.
        if (await sendCodeTo(err.email)) setLinkNotice(true);
        return;
      }
      // Closing the popup is a choice, not an error.
      if (
        err?.code !== 'auth/popup-closed-by-user' &&
        err?.code !== 'auth/cancelled-popup-request'
      ) {
        setError({
          field: null,
          message: err instanceof OtpRequestError
            ? err.message
            : 'Google sign-in did not complete. Try again or use an emailed code.',
          spanish: err?.spanish ?? 'No se pudo iniciar sesión con Google. Inténtalo de nuevo o usa un código por correo.',
        });
      }
    } finally {
      setBusy(null);
    }
  }

  // Move to the code input when step 2 appears. A step that came back with the
  // page does not take the focus: the panel can be far down the page.
  useEffect(() => {
    if (step === 'code' && challengeId !== restored?.challengeId) codeInputRef.current?.focus();
  }, [step, challengeId, restored]);

  return (
    <div className={keepCodeStepRoom && allowEmailCode ? CODE_STEP_ROOM[allowGoogle ? 'google' : 'code'] : undefined}>
    <div className={card ? 'site-card space-y-lg' : 'space-y-lg border-hairline border-rule-hairline bg-surface-alt p-lg'}>
      {error?.field === null && (
        <FormError id="signin-error" message={text(error.message, error.spanish)} errorRef={errorRef} />
      )}

      {allowGoogle && (
        <button
          type="button"
          onClick={googleSignIn}
          disabled={busy === 'google'}
          className={secondaryButtonClass}
        >
          {busy === 'google' ? text('Waiting for Google…', 'Esperando a Google…') : text('Continue with Google', 'Continuar con Google')}
        </button>
      )}

      {allowEmailCode ? (
      <>
      {allowGoogle && (
        <div className="flex items-center gap-sm" aria-hidden="true">
          <span className="h-0 flex-1 border-t-hairline border-t-rule-hairline" />
          <span className="font-data text-caption text-text-secondary">{text('or', 'o')}</span>
          <span className="h-0 flex-1 border-t-hairline border-t-rule-hairline" />
        </div>
      )}

      {step === 'email' ? (
        <form onSubmit={requestCode} noValidate className="space-y-sm">
          <div className="space-y-3xs">
            <label htmlFor="signin-email" className="block font-semibold text-text-primary">
              {text('Email address', 'Correo electrónico')}
            </label>
            <input
              id="signin-email"
              name="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={error?.field === 'email' ? 'true' : undefined}
              aria-describedby={
                error?.field === 'email' ? 'signin-email-error' : undefined
              }
              className={inputClass}
            />
          </div>
          {error?.field === 'email' && (
            <FormError
              id="signin-email-error"
              message={text(error.message, error.spanish)}
              errorRef={errorRef}
            />
          )}
          <button type="submit" disabled={busy === 'send' || busy === 'verify'} className={primaryButtonClass}>
            {busy === 'send' ? text('Sending code…', 'Enviando el código…') : text('Email me a code', 'Enviarme un código por correo')}
          </button>
          <p role="status" className="font-data text-caption text-text-secondary">
            {retrySeconds > 0 ? (
              <Countdown seconds={retrySeconds} lead={text(`${CANNOT_SEND[0]} You can request one in`, `${CANNOT_SEND[1]} Podrás solicitar uno en`)} />
            ) : (
              rateLimitMessage && text(...rateLimitMessage)
            )}
          </p>
        </form>
      ) : (
        <form onSubmit={submitCode} noValidate className="space-y-sm">
          {linkNotice && (
            <p role="status" className="text-text-primary text-pretty">
              {text(
                'This email address already has an account. We emailed you a sign-in code. Enter it below, and Continue with Google will open this account from then on.',
                'Esta dirección de correo ya tiene una cuenta. Te enviamos un código para iniciar sesión. Escríbelo abajo y, desde entonces, Continuar con Google abrirá esta cuenta.',
              )}
            </p>
          )}
          <p id="signin-code-hint" className="text-text-primary text-pretty">
            {text('We emailed a six-digit code to', 'Enviamos un código de seis dígitos a')} <strong>{email}</strong>
            {text(`. Enter it here within ${expiresInMinutes} minute${expiresInMinutes === 1 ? '' : 's'}.`, `. Escríbelo aquí en un plazo de ${expiresInMinutes} minuto${expiresInMinutes === 1 ? '' : 's'}.`)}
          </p>
          <div className="space-y-3xs">
            <label htmlFor="signin-code" className="block font-semibold text-text-primary">
              {text('Six-digit code', 'Código de seis dígitos')}
            </label>
            <input
              id="signin-code"
              name="code"
              ref={codeInputRef}
              type="text"
              // Keep the Android keyboard's Clipboard button available.
              pattern="[0-9]*"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) =>
                // Keep digits only; pasting "123 456" still lands as 123456.
                setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
              }
              aria-invalid={error?.field === 'code' ? 'true' : undefined}
              aria-describedby={
                error?.field === 'code'
                  ? 'signin-code-hint signin-code-error'
                  : 'signin-code-hint'
              }
              className={`${inputClass} font-mono tracking-[0.3em]`}
              data-numeric
            />
          </div>
          {error?.field === 'code' && (
            <FormError
              id="signin-code-error"
              message={text(error.message, error.spanish)}
              errorRef={errorRef}
            />
          )}
          <button
            type="submit"
            disabled={busy === 'verify' || busy === 'send'}
            className={primaryButtonClass}
          >
            {busy === 'verify' ? text('Signing in…', 'Iniciando sesión…') : text('Sign in', 'Iniciar sesión')}
          </button>
          <p role="status" className="font-data text-caption text-text-secondary">
            {retrySeconds > 0 ? (
              <Countdown seconds={retrySeconds} lead={text(`${CANNOT_SEND[0]} You can request one in`, `${CANNOT_SEND[1]} Podrás solicitar uno en`)} />
            ) : rateLimitMessage ? (
              text(...rateLimitMessage)
            ) : expirySeconds > 0 ? (
              <Countdown seconds={expirySeconds} lead={text('Your code expires in', 'Tu código vence en')} />
            ) : (
              text('Your code has expired. Email yourself a new one below.', 'Tu código venció. Solicita otro abajo.')
            )}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-xs">
            <button
              type="button"
              onClick={requestCode}
              disabled={busy === 'send' || busy === 'verify'}
              className={linkButtonClass}
            >
              {busy === 'send' ? text('Sending code…', 'Enviando el código…') : text('Email me a new code', 'Enviarme un código nuevo')}
            </button>
            <button
              type="button"
              disabled={busy === 'verify'}
              onClick={() => {
                if (pendingSend.current) {
                  pendingSend.current = null;
                  setBusy(null);
                }
                dropSignInStep(stepKey);
                setStep('email');
                setError(null);
                setLinkNotice(false);
                setChallengeId(null);
                setExpiresAt(null);
                setRetryAt(null);
                setRateLimitMessage(null);
                setCode('');
              }}
              className={linkButtonClass}
            >
              {text('Use a different email', 'Usar otro correo electrónico')}
            </button>
          </div>
        </form>
      )}
      </>
      ) : null}
    </div>
    </div>
  );
}

/**
 * The read-only demo's stand-in for the public sign-in panel.
 * A visitor sent here from the admin CMS is the exception: that path shows
 * Google sign-in, because the public tour stays closed.
 */
function DemoSignInNotice({ deletedOn }) {
  const { text, language } = usePublicLanguage();
  if (deletedOn) return (
    <p className="border-hairline border-rule-hairline bg-surface-alt p-lg text-text-primary text-pretty">
      {accountsDeletedSentence(deletedOn, language)}
    </p>
  );
  return (
    <div className="space-y-sm border-hairline border-rule-hairline bg-surface-alt p-lg">
      <p className="font-heading text-h3 font-semibold text-text-primary">
        {text('Sign-in is disabled in this demo', 'El inicio de sesión está desactivado en esta demostración')}
      </p>
      <p className="text-text-secondary text-pretty">
        {text(
          'This is a read-only event tour. Accounts, bookmarks, the attendee directory, and the admin CMS all work on a real deployment — ask us for a walkthrough.',
          'Este es un recorrido de solo lectura por el evento. Las cuentas, las sesiones guardadas, el directorio de asistentes y la administración funcionan en un sitio real. Pídenos una demostración.',
        )}
      </p>
    </div>
  );
}

/**
 * @param {{ onSignedIn?: () => void, initialEmail?: string, keepCodeStepRoom?: boolean, card?: boolean }} props
 */
export default function SignInPanel(props) {
  // A plain branch rather than an early return inside SignInForm: the form
  // is a hooks-heavy component and rules-of-hooks forbids returning before
  // them. In a normal client build IS_DEMO is a compile-time `false`.
  const { eventConfig } = useEventConfig();
  const readOnly = isReadOnlyDemo(eventConfig);
  const adminEntry = adminReturnPath(useLocation().state?.from);
  const { authError } = useAuth();
  const { text, language } = usePublicLanguage();
  const demoNotice = readOnly && !adminEntry;
  const deletedOn = accountsDeletedOn(eventConfig);
  // A route that ends on this form, or on the demo's notice in its place,
  // says so once it settles (#957).
  useRouteSignIn(demoNotice || !authError, demoNotice
    ? deletedOn ? accountsDeletedSentence(deletedOn, language) : text('Sign-in is disabled in this demo.', 'El inicio de sesión está desactivado en esta demostración.')
    : undefined);
  if (demoNotice) return <DemoSignInNotice deletedOn={deletedOn} />;
  if (authError) return null;
  const allowEmailCode = !readOnly || teamSignsInWhenClosed(eventConfig);
  // Without codes, Google is the only way in, even where its setup is not recorded.
  const allowGoogle = eventConfig?.auth?.googleProviderEnabled === true || !allowEmailCode;
  return <SignInForm {...props} allowEmailCode={allowEmailCode} allowGoogle={allowGoogle} deletedOn={deletedOn} />;
}

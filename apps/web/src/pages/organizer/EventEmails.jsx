// "Get event emails" on an organization site (#2212). The form asks for an
// address, and functions/src/events/subscribers.cjs emails a link to confirm
// it. Nobody is on the list before that.
//
// The answer is the same for every address, so the form tells nobody who is on
// the list. `submissionKey` stays the same until the server answers, so a retry
// after a lost answer sends no second email. `website` is a honeypot, out of
// sight and out of the tab order.
import { useEffect, useId, useRef, useState } from 'react';
import { eventEmailConsent, organizerName } from 'shared/organizer';
import { focusFirstError, TextField } from '../../components/forms/publicForm.jsx';
import { primaryActionClass, secondaryActionClass } from '../../components/controlClasses.js';
import { PublicLink } from '../../components/PublicLink.jsx';
import { useContent } from '../../contexts/ContentContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { postPublicForm } from '../../lib/feedbackApi.js';
import { prepareAppCheck } from '../../lib/firebaseLoader.js';
import { createSubmissionKey } from '../../lib/submissionKey.js';

// The server's shape for an address (functions/src/admin/feedback.cjs).
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const ALERT_CLASS = 'col-start-1 row-start-1 rounded-brand border-hairline border-danger/40 bg-danger/10 px-sm py-xs text-body text-danger';

/** @param {{ className: string, organizer: { name: string }|null }} props `className` is the section's place on its page */
export default function EventEmails({ className, organizer }) {
  const { features } = useEventConfig();
  return features.eventEmails === true ? <EventEmailsForm className={className} organizer={organizer} /> : null;
}

function EventEmailsForm({ className, organizer }) {
  const { language, text } = usePublicLanguage();
  const { eventConfig, features } = useEventConfig();
  // No link to a page that visitors cannot open.
  const privacyPage = useContent().getPublicPage('/privacy', features);
  const id = useId();
  const formRef = useRef(null);
  const doneRef = useRef(null);
  const pendingRef = useRef(false);
  const [submissionKey] = useState(createSubmissionKey);
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [error, setError] = useState(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState(null);
  const [done, setDone] = useState(null);
  // The answer holds the form's height, so the page below does not rise.
  const [heldHeight, setHeldHeight] = useState(null);
  // The pressed button is gone, so the keyboard goes to the message.
  useEffect(() => { if (done) doneRef.current?.focus(); }, [done]);

  const failures = {
    'not-found': text('This site does not send event emails now.', 'Este sitio no envía correos sobre eventos ahora.'),
    'rate-limited': text('Too many requests came from this address or network. Look for the email we sent, or try again later.', 'Llegaron demasiadas solicitudes desde esta dirección o red. Busca el correo que enviamos o inténtalo más tarde.'),
    // The bot check refused this browser (withAppCheckGate in functions/src/auth/otp.cjs).
    unauthorized: text('We could not check that a person sent this form. Reload the page, or use another browser.', 'No pudimos comprobar que una persona envió este formulario. Vuelve a cargar la página o usa otro navegador.'),
    unconfirmed: text('We could not confirm your request. Check your connection and try again.', 'No pudimos confirmar tu solicitud. Comprueba tu conexión e inténtalo de nuevo.'),
  };
  const emailError = text('Enter an email address, such as name@example.org.', 'Escribe un correo electrónico, como nombre@example.org.');

  async function onSubmit(submitted) {
    submitted.preventDefault();
    if (pendingRef.current) return;
    const payload = { email: email.trim().toLowerCase(), language };
    const valid = EMAIL_RE.test(payload.email);
    setError(valid ? null : emailError);
    setFailure(null);
    if (!valid) {
      // After the render that marks the field.
      window.setTimeout(() => focusFirstError(formRef.current), 0);
      return;
    }
    pendingRef.current = true;
    setSending(true);
    const result = await postPublicForm('requestEventEmails', {
      ...payload, honeypot: website, submissionKey: submissionKey.keyFor(payload),
    }, {
      demo: text('This read-only demo does not take email addresses.', 'Esta demostración no acepta correos electrónicos.'),
      noFetch: failures.unconfirmed, noOrigin: failures.unconfirmed, unconfirmed: failures.unconfirmed,
    }, { attest: true });
    pendingRef.current = false;
    setSending(false);
    // An answer ends this request, so the next press is a new one.
    if (result.ok || result.code) submissionKey.reset();
    if (result.ok) {
      setHeldHeight(formRef.current?.offsetHeight ?? null);
      setDone({ email: payload.email, emailed: result.emailed === true });
      return;
    }
    // The server's check of an address is stricter than this form's.
    if (result.code === 'bad-request') setError(emailError);
    else setFailure(result.code ? failures[result.code] ?? failures.unconfirmed : result.error);
  }

  function reopen() {
    if (done.emailed) setEmail('');
    setDone(null);
    // After the render that brings the form back.
    window.setTimeout(() => formRef.current?.querySelector('input')?.focus(), 0);
  }

  const button = text('Get event emails', 'Recibir correos');
  return (
    <section className={className} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{text('Get event emails', 'Recibe correos sobre los eventos')}</h2>
      {done ? (
        <div className="organizer-signup" style={heldHeight ? { minHeight: heldHeight } : undefined}>
          <p ref={doneRef} tabIndex={-1} role="status" className="text-body">
            {done.emailed
              ? text(`Check your email. Open the link we sent to ${done.email} to confirm your address.`, `Revisa tu correo. Abre el enlace que enviamos a ${done.email} para confirmar tu dirección.`)
              : text(`We could not confirm that the email to ${done.email} was sent. If you do not find it, send it again.`, `No pudimos confirmar que se envió el correo a ${done.email}. Si no lo encuentras, envíalo otra vez.`)}
          </p>
          {done.emailed ? <p className="organizer-quiet">{text('The link works for 7 days. You are not on the list until you confirm.', 'El enlace funciona durante 7 días. No estarás en la lista hasta que confirmes.')}</p> : null}
          <button type="button" className={secondaryActionClass} onClick={reopen}>
            {done.emailed ? text('Use another address', 'Usar otra dirección') : text('Send the email again', 'Enviar el correo otra vez')}
          </button>
        </div>
      ) : (
        <form ref={formRef} noValidate onSubmit={onSubmit} onFocus={prepareAppCheck} className="organizer-signup" aria-describedby={`${id}-consent`}>
          {/* The server stores this sentence with the confirmation, so both take it from one place. */}
          <p id={`${id}-consent`}>{eventEmailConsent(organizerName({ organizer, event: eventConfig }), language)}</p>
          <div className="organizer-signup__fields grid">
            <TextField label={text('Email', 'Correo electrónico')} type="email" autoComplete="email" required
              value={email} onChange={setEmail} readOnly={sending} error={error} reserveError={emailError} />
          </div>
          <p className="organizer-quiet">
            {text('To send you these emails, we store your email address, your language, and when you agreed.', 'Para enviarte estos correos, guardamos tu correo electrónico, tu idioma y cuándo aceptaste.')}
            {privacyPage ? <>{' '}<PublicLink to="/privacy" className="underline underline-offset-2">{text('Privacy policy', 'Política de privacidad')}</PublicLink></> : null}
          </p>
          <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, overflow: 'hidden' }}>
            <label htmlFor={`${id}-website`}>Leave this field blank</label>
            <input id={`${id}-website`} type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(change) => setWebsite(change.target.value)} />
          </div>
          <button type="submit" className={primaryActionClass} aria-disabled={sending ? 'true' : undefined}>
            {/* Both labels share a cell, so the button keeps its width. */}
            <span className="grid">
              <span aria-hidden={sending ? 'true' : undefined} className={`col-start-1 row-start-1 ${sending ? 'invisible' : ''}`}>{button}</span>
              {sending ? <span className="col-start-1 row-start-1">{text('Sending the email…', 'Enviando el correo…')}</span> : null}
            </span>
          </button>
          {failure ? <p role="alert" className={ALERT_CLASS}>{failure}</p> : null}
        </form>
      )}
    </section>
  );
}

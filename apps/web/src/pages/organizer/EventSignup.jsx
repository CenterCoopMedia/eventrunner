// The free sign-up for one small event (#683). functions/src/events/signup.cjs
// takes the place and emails the meeting link.
//
// The form is drawn at once, with room for the answer that the event is
// full, so the answer to "is it full?" moves nothing. A full event keeps the
// form: a person who has a place can ask for the email again, and the server
// gives everybody the same answer.
//
// `submissionKey` stays the same until the server answers (lib/submissionKey.js),
// so a retry after a lost answer cannot take two places. `website` is a
// honeypot, out of sight and out of the tab order.
import { useEffect, useId, useRef, useState } from 'react';
import { RETENTION_DAYS, signupDeletionSince } from 'shared/config/dataDeletion';
import { focusFirstError, TextField } from '../../components/forms/publicForm.jsx';
import { primaryActionClass, secondaryActionClass } from '../../components/controlClasses.js';
import { PublicLink } from '../../components/PublicLink.jsx';
import { useContent } from '../../contexts/ContentContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { postPublicForm } from '../../lib/feedbackApi.js';
import { SECURITY_CHECK, SECURITY_CHECK_WORDS } from '../../lib/securityCheck.js';
import { prepareAppCheck } from '../../lib/firebaseLoader.js';
import { fetchSignupState } from '../../lib/organizerEvents.js';
import { createSubmissionKey } from '../../lib/submissionKey.js';

// The server's limit and its shape for an address (events/signup.cjs).
const MAX_NAME_LENGTH = 120;
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

const MESSAGE_CLASS = 'col-start-1 row-start-1 self-start rounded-brand border-hairline px-sm py-xs text-body';
const QUIET_CLASS = `${MESSAGE_CLASS} border-border bg-surface-alt text-text-primary`;
const ALERT_CLASS = `${MESSAGE_CLASS} border-danger/40 bg-danger/10 text-danger`;

/** @param {{ id: string, event: object }} props a published event that takes sign-ups */
export default function EventSignup({ id: eventId, event }) {
  const { language, text } = usePublicLanguage();
  const { features, eventConfig } = useEventConfig();
  // No link to a page that visitors cannot open.
  const privacyPage = useContent().getPublicPage('/privacy', features);
  const id = useId();
  const formRef = useRef(null);
  const doneRef = useRef(null);
  const pendingRef = useRef(false);
  const [submissionKey] = useState(createSubmissionKey);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [full, setFull] = useState(false);
  const [failure, setFailure] = useState(null);
  const [done, setDone] = useState(null);
  // The people who signed up on this page. The server keeps one place for each address and answers a
  // second name as if it had one, so that nobody can learn who signed up. Only this page can say it.
  // The same person again is no fault: the server sends the email again.
  const [used, setUsed] = useState([]);
  // The thank-you holds the form's height, so the page below does not rise.
  const [heldHeight, setHeldHeight] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    // With no answer the form still works: the server decides at sign-up.
    fetchSignupState(eventId, controller.signal).then((state) => setFull(state === 'full'), () => {});
    return () => controller.abort();
  }, [eventId]);
  // The pressed button is gone, so the keyboard goes to the message.
  useEffect(() => { if (done) doneRef.current?.focus(); }, [done]);

  const online = event.format !== 'in_person';
  const failures = {
    'event-full': text('This event is full. If this address has a place, look for our email in the next few minutes. If it does not come, try again.', 'Este evento está completo. Si esta dirección tiene un lugar, busca nuestro correo en los próximos minutos. Si no llega, inténtalo de nuevo.'),
    'signup-closed': text('Sign-up for this event is closed.', 'La inscripción a este evento está cerrada.'),
    'not-found': text('This event does not take sign-ups now.', 'Este evento no acepta inscripciones ahora.'),
    'rate-limited': text('Too many sign-ups came from this address or network. Try again later.', 'Llegaron demasiadas inscripciones desde esta dirección o red. Inténtalo más tarde.'),
    // Five for one event (ADDRESS_LIMIT in functions/src/events/signup.cjs).
    'address-limited': text('This address reached its limit of 5 requests in 24 hours, so we sent no email. Look for an earlier one, or try again tomorrow.', 'Esta dirección llegó a su límite de 5 solicitudes en 24 horas y no enviamos ningún correo. Busca uno anterior o inténtalo mañana.'),
    [SECURITY_CHECK]: text(...SECURITY_CHECK_WORDS),
    unconfirmed: text('We could not confirm your sign-up. Check your connection and try again. You will not be signed up twice.', 'No pudimos confirmar tu inscripción. Comprueba tu conexión e inténtalo de nuevo. No quedarás inscrito dos veces.'),
  };
  const fullNotice = text('This event is full.', 'Este evento está completo.');
  const nameError = text('Enter your name.', 'Escribe tu nombre.');
  const emailError = text('Enter an email address, such as name@example.org.', 'Escribe un correo electrónico, como nombre@example.org.');
  const usedError = text('You just used this address with another name. Enter a different address.', 'Acabas de usar esta dirección con otro nombre. Escribe otra dirección.');

  /** Mark the fields and move to the first one. */
  function mark(found) {
    setErrors(found);
    // After the render that marks the fields.
    window.setTimeout(() => focusFirstError(formRef.current), 0);
  }

  async function onSubmit(submitted) {
    submitted.preventDefault();
    if (pendingRef.current) return;
    const payload = { eventId, name: name.trim(), email: email.trim().toLowerCase() };
    const found = {};
    if (!payload.name) found.name = nameError;
    if (!EMAIL_RE.test(payload.email)) found.email = emailError;
    else if (used.some((person) => person.email === payload.email && person.name.toLowerCase() !== payload.name.toLowerCase())) found.email = usedError;
    setFailure(null);
    if (Object.keys(found).length > 0) {
      mark(found);
      return;
    }
    setErrors({});
    pendingRef.current = true;
    setSending(true);
    const result = await postPublicForm('submitEventSignup', {
      ...payload, language, honeypot: website, submissionKey: submissionKey.keyFor(payload),
    }, {
      demo: text('This read-only demo does not take sign-ups.', 'Esta demostración no acepta inscripciones.'),
      noFetch: failures.unconfirmed, noOrigin: failures.unconfirmed, unconfirmed: failures.unconfirmed,
    }, { attest: true });
    pendingRef.current = false;
    setSending(false);
    // An answer ends this request, so the next press is a new one.
    if (result.ok || result.code) submissionKey.reset();
    if (result.ok) {
      setHeldHeight(formRef.current?.offsetHeight ?? null);
      setDone({ name: payload.name, email: payload.email, emailed: result.emailed !== false });
      return;
    }
    // The server's check is stricter than this form's, and its message starts with the field.
    const field = result.code === 'bad-request' ? /^(name|email): /.exec(result.error)?.[1] : null;
    if (field) mark({ [field]: field === 'name' ? nameError : emailError });
    else setFailure({ code: result.code, message: result.code ? failures[result.code] ?? failures.unconfirmed : result.error });
  }

  const heading = <h2 id={`${id}-title`}>{text('Sign up', 'Inscríbete')}</h2>;
  if (done) {
    return (
      <section className="organizer-section" aria-labelledby={`${id}-title`}>
        {heading}
        <div className="organizer-signup" style={heldHeight ? { minHeight: heldHeight } : undefined}>
          <p ref={doneRef} tabIndex={-1} role="status" className="text-body">
            {done.emailed
              ? text(`You are signed up. We sent the details to ${done.email}.`, `Tu inscripción está hecha. Enviamos los detalles a ${done.email}.`)
              : text(`You are signed up, but the email to ${done.email} did not leave. Send it again.`, `Tu inscripción está hecha, pero no salió el correo a ${done.email}. Envíalo otra vez.`)}
          </p>
          {done.emailed ? <p className="organizer-quiet">{text('To cancel, use the link in that email.', 'Para cancelar, usa el enlace de ese correo.')}</p> : null}
          <button type="button" className={secondaryActionClass} onClick={() => {
            if (done.emailed) { setUsed([...used, done]); setName(''); setEmail(''); }
            setDone(null);
            // After the render that brings the form back.
            window.setTimeout(() => formRef.current?.querySelector('input')?.focus(), 0);
          }}>
            {done.emailed ? text('Sign up another person', 'Inscribir a otra persona') : text('Send the email again', 'Enviar el correo otra vez')}
          </button>
        </div>
      </section>
    );
  }

  const button = full ? text('Email me again', 'Enviarme el correo otra vez') : text('Sign up', 'Inscribirme');
  return (
    <section className="organizer-section" aria-labelledby={`${id}-title`}>
      {heading}
      <form ref={formRef} noValidate onSubmit={onSubmit} onFocus={prepareAppCheck} className="organizer-signup" aria-describedby={`${id}-about`}>
        <p id={`${id}-about`}>
          {full ? text('Have a place? We can email you again.', '¿Tienes un lugar? Te escribimos otra vez.')
            : online ? text('It is free. We email you the meeting link.', 'Es gratis. Te enviamos por correo el enlace de la reunión.')
              : text('It is free. We email you the details.', 'Es gratis. Te enviamos por correo los detalles.')}
        </p>
        <div className="organizer-signup__fields grid">
          <TextField label={text('Name', 'Nombre')} autoComplete="name" required maxLength={MAX_NAME_LENGTH}
            value={name} onChange={setName} readOnly={sending} error={errors.name} reserveError={nameError} />
          <TextField label={text('Email', 'Correo electrónico')} type="email" autoComplete="email" required
            hint={text('Each person needs their own email address.', 'Cada persona necesita su propio correo electrónico.')}
            value={email} onChange={setEmail} readOnly={sending} error={errors.email} reserveError={used.length > 0 ? usedError : emailError} />
        </div>
        {/* What functions/src/events/signup.cjs keeps, and why. It names the deletion only on a site where an operator
            turned it on (functions/src/maintenance/signupRetention.cjs). */}
        <p className="organizer-quiet">
          {text('When you sign up, we store your name, email address and language to hold your place and to email you about this event.', 'Cuando te inscribes, guardamos tu nombre, tu correo electrónico y tu idioma para reservar tu lugar y escribirte sobre este evento.')}
          {signupDeletionSince(eventConfig) !== null ? ` ${text(`We delete it ${RETENTION_DAYS} days after the event.`, `Lo borramos ${RETENTION_DAYS} días después del evento.`)}` : null}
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
            {sending ? <span className="col-start-1 row-start-1">{full ? text('Sending your request…', 'Enviando tu solicitud…') : text('Signing you up…', 'Enviando tu inscripción…')}</span> : null}
          </span>
        </button>
        <div className="grid">
          {/* The room of the longest answer to "Email me again". Only a longer failure moves the page. */}
          <p aria-hidden="true" className={`invisible ${QUIET_CLASS}`}>{failures['address-limited']}</p>
          {/* "Full" is the expected answer to a person who asks for the email again. */}
          {failure && failure.code !== 'event-full' ? <p role="alert" className={ALERT_CLASS}>{failure.message}</p>
            : failure || full ? <p role="status" className={QUIET_CLASS}>{failure ? failure.message : fullNotice}</p> : null}
        </div>
      </form>
    </section>
  );
}

// The Contact page's form (issue #2099): a visitor writes to the organizers
// without a mail app. functions/src/public/contact.cjs sends the message to
// the event's configured inbox, with the visitor's address as Reply-To.
//
// - The inbox stays on the page as plain, selectable text and a mailto:
//   link, for a visitor who would rather write from their own mail.
// - A failed send keeps every field as typed, says what happened, and names
//   the inbox again in the alert.
// - `submissionKey` is bound to the text sent under it (lib/submissionKey.js):
//   a retry of an unconfirmed send resends the key, so the server replays the
//   stored message instead of sending a second email. After a send the server
//   reports as failed, the key is replaced, because the server answers that
//   failure again for the same key.
// - `website` is a honeypot, out of sight and out of the tab order.
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useId, useRef, useState } from 'react';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { postPublicForm } from '../lib/feedbackApi.js';
import { createSubmissionKey } from '../lib/submissionKey.js';
import { focusFirstError, SelectField, TextAreaField, TextField } from './forms/publicForm.jsx';
import { primaryActionClass, secondaryActionClass } from './controlClasses.js';

/** The server's limit (functions/src/admin/feedback.cjs MAX_MESSAGE_LEN). */
export const MAX_MESSAGE_LENGTH = 4000;

// The same shape the server checks: a dotted domain after one @.
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

/** The topics the server accepts (contact.cjs TOPICS), in English and Spanish. */
const TOPICS = Object.freeze([
  ['general', 'General question', 'Pregunta general'],
  ['registration', 'Registration and tickets', 'Inscripción y entradas'],
  ['program', 'Program and speakers', 'Programa y ponentes'],
  ['sponsors', 'Sponsors and partners', 'Patrocinadores y aliados'],
  ['press', 'Press', 'Prensa'],
  ['other', 'Something else', 'Otro tema'],
]);
/** The topics about a conference, which an organization site does not have. */
const CONFERENCE_TOPICS = Object.freeze(['registration', 'program', 'sponsors']);

const ALERT_CLASS = 'rounded-brand border-hairline border-danger/40 bg-danger/10 px-sm py-xs text-body text-danger';

/** @param {{ inbox: string }} props the configured contact inbox */
export default function ContactForm({ inbox }) {
  const { text } = usePublicLanguage();
  const { features } = useEventConfig();
  const topics = features.events === true ? TOPICS.filter(([value]) => !CONFERENCE_TOPICS.includes(value)) : TOPICS;
  const id = useId();
  const formRef = useRef(null);
  const pendingRef = useRef(false);
  const [submissionKey] = useState(createSubmissionKey);
  const [email, setEmail] = useState('');
  const [topic, setTopic] = useState('general');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState('');
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState(null);
  const [sentTo, setSentTo] = useState(null);
  // The form's height when a send succeeds: the thank-you holds it, so the
  // page below does not rise when the form gives way to it.
  const [heldHeight, setHeldHeight] = useState(null);

  const fallback = text('You can also email the organizers at', 'También puede escribir a los organizadores a');
  const inboxLink = (
    <a href={`mailto:${inbox}`} className="underline underline-offset-2">{inbox}</a>
  );

  const failures = {
    'send-failed': text(
      'Your message could not be sent. It is still in the form, so you can try again.',
      'No se pudo enviar su mensaje. Sigue en el formulario para que pueda intentarlo de nuevo.',
    ),
    'rate-limited': text(
      'Too many messages came from this connection. Your message is still in the form. Try again later.',
      'Llegaron demasiados mensajes desde esta conexión. Su mensaje sigue en el formulario. Inténtelo más tarde.',
    ),
    unconfirmed: text(
      'We could not confirm that your message was sent. Check your connection and try again. Your message is still in the form.',
      'No pudimos confirmar que su mensaje se envió. Revise su conexión e inténtelo de nuevo. Su mensaje sigue en el formulario.',
    ),
  };
  const failureText = (result) => failures[result.code] ?? failures.unconfirmed;
  const emailError = text('Enter the email address the organizers should reply to.', 'Escriba el correo electrónico al que deben responder los organizadores.');
  const emptyError = text('Write your message.', 'Escriba su mensaje.');
  const longError = text(
    `Keep your message to ${MAX_MESSAGE_LENGTH.toLocaleString('en-US')} characters.`,
    `Su mensaje no debe pasar de ${MAX_MESSAGE_LENGTH.toLocaleString('es')} caracteres.`,
  );
  const longest = (list) => list.reduce((a, b) => (b.length > a.length ? b : a), '');

  async function onSubmit(event) {
    event.preventDefault();
    if (pendingRef.current) return;
    const payload = { email: email.trim().toLowerCase(), topic, message: message.trim() };
    const found = {};
    if (!EMAIL_RE.test(payload.email)) {
      found.email = emailError;
    }
    if (!payload.message) {
      found.message = emptyError;
    } else if (payload.message.length > MAX_MESSAGE_LENGTH) {
      found.message = longError;
    }
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setFailure(null);
      // After the render that marks the fields.
      window.setTimeout(() => focusFirstError(formRef.current), 0);
      return;
    }

    pendingRef.current = true;
    setSending(true);
    setFailure(null);
    const unconfirmed = failureText({});
    const result = await postPublicForm('submitContactMessage', {
      ...payload,
      honeypot: website,
      submissionKey: submissionKey.keyFor(payload),
    }, {
      demo: text('This read-only demo does not send messages.', 'Esta demostración no envía mensajes.'),
      noFetch: unconfirmed,
      noOrigin: unconfirmed,
      unconfirmed,
    });
    pendingRef.current = false;
    setSending(false);
    if (result.ok) {
      setHeldHeight(formRef.current?.offsetHeight ?? null);
      submissionKey.reset();
      setSentTo(payload.email);
      setMessage('');
      setTopic('general');
      return;
    }
    if (result.code === 'send-failed') submissionKey.reset();
    setFailure(result.error && !result.code ? result.error : failureText(result));
  }

  if (sentTo) {
    return (
      <div className="flex flex-col items-start gap-sm" style={heldHeight ? { minHeight: heldHeight } : undefined}>
        <p role="status" className="text-body text-text-primary">
          {text(
            `Thank you. Your message was sent to the organizers. They will reply to ${sentTo}.`,
            `Gracias. Su mensaje se envió a los organizadores. Responderán a ${sentTo}.`,
          )}
        </p>
        <button type="button" className={secondaryActionClass} onClick={() => setSentTo(null)}>
          {text('Write another message', 'Escribir otro mensaje')}
        </button>
      </div>
    );
  }

  return (
    <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-md" aria-describedby={`${id}-about`}>
      <p id={`${id}-about`} className="text-body text-text-secondary">
        {text(
          'The organizers reply by email. Please leave out passwords, payment card numbers and other private details. You can also write to ',
          'Los organizadores responden por correo electrónico. No incluya contraseñas, números de tarjeta ni otros datos privados. También puede escribir a ',
        )}
        {inboxLink}.
      </p>
      <TextField
        label={text('Your email', 'Su correo electrónico')}
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={setEmail}
        readOnly={sending}
        error={errors.email}
        reserveError={emailError}
      />
      <SelectField
        label={text('Topic', 'Tema')}
        value={topic}
        onChange={setTopic}
        disabled={sending}
        options={topics.map(([value, en, es]) => ({ value, label: text(en, es) }))}
      />
      <TextAreaField
        label={text('Message', 'Mensaje')}
        rows={6}
        required
        maxLength={MAX_MESSAGE_LENGTH}
        value={message}
        onChange={setMessage}
        readOnly={sending}
        error={errors.message}
        reserveError={longest([emptyError, longError])}
      />
      <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor={`${id}-website`}>Leave this field blank</label>
        <input
          id={`${id}-website`}
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(event) => setWebsite(event.target.value)}
        />
      </div>
      <div>
        <button type="submit" className={primaryActionClass} aria-disabled={sending ? 'true' : undefined}>
          {sending ? text('Sending your message…', 'Enviando su mensaje…') : text('Send message', 'Enviar mensaje')}
        </button>
      </div>
      {/* Under the button, in a slot that holds the longest alert from the
          first paint, so an alert that appears moves nothing on the page. */}
      <div className="grid">
        <p aria-hidden="true" className={`invisible col-start-1 row-start-1 ${ALERT_CLASS}`}>
          {longest(Object.values(failures))} {fallback} {inbox}.
        </p>
        {failure ? (
          <p role="alert" className={`col-start-1 row-start-1 ${ALERT_CLASS}`}>
            {failure} {fallback} {inboxLink}.
          </p>
        ) : null}
      </div>
    </form>
  );
}

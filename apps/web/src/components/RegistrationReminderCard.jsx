// The dashboard's card for the registration questions (ADR 0008 §5). It
// shows when the form asks something. The form is one read, and what is left
// to answer takes three more behind it (the catalog, the tickets and their
// answers). So the card is drawn as soon as the form is known, and every
// later state fills the same lines: a late answer moves no other card (#2504).
import { useLayoutEffect } from 'react';
import { registrationAnswered } from 'shared/registrationForm';
import { PublicLink as Link } from './PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useEventClock } from '../hooks/useEventClock.js';
import { answersClosed } from '../lib/registrationAvailability.js';
import { useRegistrationTargets } from '../lib/useRegistrationTargets.js';

const cardClass = 'rounded-brand-lg border-hairline border-rule-hairline bg-surface-alt p-md';

/** `onWaitingChange` says whether the card still waits to know if the form asks something. */
export default function RegistrationReminderCard({ onWaitingChange }) {
  const { user, isAdmin } = useAuth();
  const { text } = usePublicLanguage();
  const { status, incomplete, form, questionCount, targets, saved, unanswered } = useRegistrationTargets(user);
  const { eventConfig } = useEventConfig();
  // Once registration has closed the server takes no answers, so the card asks for none.
  const closed = answersClosed(eventConfig, useEventClock(), { isAdmin, targets });
  const waiting = status === 'loading' && !questionCount && !unanswered;
  useLayoutEffect(() => {
    onWaitingChange?.(waiting);
  }, [onWaitingChange, waiting]);
  if (!questionCount) return null;
  const left = closed ? 0 : targets.filter((target) => !registrationAnswered(saved[target.id], form, user)).length;
  let summary;
  if (closed) {
    summary = text('Registration has closed.', 'La inscripción cerró.');
  } else if (status === 'loading') {
    summary = text('Checking your answers…', 'Comprobando tus respuestas…');
  } else if (status === 'error' || (incomplete && !left)) {
    summary = text('Your answers could not be checked.', 'No se pudieron comprobar tus respuestas.');
  } else if (!targets.length) {
    summary = text('There is nothing for you to answer right now.', 'No tienes nada que responder por ahora.');
  } else if (!left) {
    summary = text('You answered the organizers’ questions.', 'Respondiste las preguntas de los organizadores.');
  } else if (targets.length === 1) {
    summary = text('The organizers have a few questions for you.', 'Los organizadores tienen algunas preguntas para ti.');
  } else {
    summary = text(
      `${left} of ${targets.length} tickets still ${left === 1 ? 'needs' : 'need'} answers.`,
      `Faltan respuestas en ${left} de tus ${targets.length} entradas.`,
    );
  }
  return (
    <section aria-labelledby="registration-reminder-heading" className={cardClass}>
      <h2 id="registration-reminder-heading" className="font-heading text-h3 font-semibold text-text-primary">
        {left ? text('Complete your registration', 'Completa tu inscripción') : text('Your registration', 'Tu inscripción')}
      </h2>
      {/* On a phone a summary can take two lines, so there is always room for two. */}
      <p role="status" className="mt-xs text-body text-text-secondary max-sm:min-h-[2lh]">{summary}</p>
      <Link to="/registration" className="mt-md inline-block font-medium text-accent hover:underline">
        {left ? text('Answer the questions', 'Responder las preguntas') : text('Open your registration', 'Abrir tu inscripción')}
      </Link>
    </section>
  );
}

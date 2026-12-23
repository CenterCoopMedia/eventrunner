// The dashboard's reminder to answer the registration questions (ADR 0008
// §5). It shows only when the form asks something and a ticket (or the
// account) has no saved answers; while loading, or on a failed read, it
// draws nothing, so the dashboard never shows a card that may be wrong.
import { useLayoutEffect } from 'react';
import { PublicLink as Link } from './PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useRegistrationTargets } from '../lib/useRegistrationTargets.js';

const cardClass = 'rounded-brand-lg border-hairline border-rule-hairline bg-surface-alt p-md';

/** `onWaitingChange` says whether the card still waits for its answer. */
export default function RegistrationReminderCard({ onWaitingChange }) {
  const { user } = useAuth();
  const { text } = usePublicLanguage();
  const { status, questionCount, targets, saved } = useRegistrationTargets(user);
  const waiting = status === 'loading';
  useLayoutEffect(() => {
    onWaitingChange?.(waiting);
  }, [onWaitingChange, waiting]);
  if (status !== 'ready' || !questionCount) return null;
  const left = targets.filter((target) => !saved[target.id]).length;
  if (!left) return null;
  const summary = targets.length === 1
    ? text('The organizers have a few questions for you.', 'Los organizadores tienen algunas preguntas para ti.')
    : text(
      `${left} of ${targets.length} tickets still ${left === 1 ? 'needs' : 'need'} answers.`,
      `Faltan respuestas en ${left} de tus ${targets.length} entradas.`,
    );
  return (
    <section aria-labelledby="registration-reminder-heading" className={cardClass}>
      <h2 id="registration-reminder-heading" className="font-heading text-h3 font-semibold text-text-primary">
        {text('Complete your registration', 'Completa tu inscripción')}
      </h2>
      <p className="mt-xs text-body text-text-secondary">{summary}</p>
      <Link to="/registration" className="mt-md inline-block font-medium text-accent hover:underline">
        {text('Answer the questions', 'Responder las preguntas')}
      </Link>
    </section>
  );
}

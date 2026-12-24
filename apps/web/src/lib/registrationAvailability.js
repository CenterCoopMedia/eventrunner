import { getEventPhase, registrationAnswersClosed } from 'shared/config/lifecycle';

export function registrationEnded(eventConfig, now) {
  const phase = getEventPhase(eventConfig, now);
  return phase === 'ended' || phase === 'archived';
}

/**
 * Whether this person can no longer save registration answers. As on the server
 * (functions/src/ticketing/ticketAnswers.cjs), staff can still save the answers
 * for a ticket, but not for an account at an event that sells no tickets.
 */
export function answersClosed(eventConfig, now, { isAdmin, targets }) {
  // With no targets yet, staff read that their answers are being checked.
  const staffCanSave = isAdmin && !targets[0]?.account;
  return registrationAnswersClosed(eventConfig, now) && !staffCanSave;
}

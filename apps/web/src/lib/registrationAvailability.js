import { getEventPhase } from 'shared/config/lifecycle';

export function registrationEnded(eventConfig, now) {
  const phase = getEventPhase(eventConfig, now);
  return phase === 'ended' || phase === 'archived';
}

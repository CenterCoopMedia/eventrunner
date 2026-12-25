// Ticket access refusals in the browser (#1007). After an operator publishes
// a ticket resource policy, the server answers 403 `access-updating` (the
// grant is being recomputed) or 403 `ticket-resource` (the ticket does not
// include the resource); functions/src/ticketing/resourceAccess.cjs. The
// browser never reads the private grant itself, so these two codes are all
// it knows. A Firestore read refusal cannot tell them apart.

const STATES = Object.freeze({ 'access-updating': 'updating', 'ticket-resource': 'not-included' });

export const ACCESS_UPDATING_TEXT = 'Access updating. Try again in a few minutes.';

const NOT_INCLUDED_TEXT = Object.freeze({
  session: ['Your ticket does not include this session.', 'Tu entrada no incluye esta sesión.'],
  // True of a session that the ticket lacks, and of one that it has without reactions.
  reactions: ['Your ticket does not include reactions to this session.', 'Tu entrada no incluye reacciones a esta sesión.'],
  feed: ['Your ticket does not include the attendee feed.', 'Tu entrada no incluye el muro de asistentes.'],
});

/** 'updating', 'not-included', or null for any other error code. */
export function ticketAccessState(code) {
  return STATES[code] ?? null;
}

/**
 * The words for a ticket access state.
 *
 * @param {'updating'|'not-included'} state
 * @param {'session'|'reactions'|'feed'} subject
 * @param {(english: string, spanish: string) => string} [text] the page's language
 */
export function ticketAccessText(state, subject, text = (english) => english) {
  return state === 'updating'
    ? text(ACCESS_UPDATING_TEXT, 'Tu acceso se está actualizando. Vuelve a intentarlo en unos minutos.')
    : text(...NOT_INCLUDED_TEXT[subject]);
}

const FEED_REFUSED = [
  'Your ticket does not include the attendee feed, or your access is updating.',
  'Tu entrada no incluye el muro de asistentes o tu acceso se está actualizando.',
];

/** The attendee list without the people who share with attendees only: [English, Spanish]. */
export const DIRECTORY_REFUSED = [
  'Your ticket does not include the full directory, or your access is updating. Only public profiles appear here.',
  'Tu entrada no incluye el directorio completo o tu acceso se está actualizando. Aquí solo aparecen los perfiles públicos.',
];

/** A feed or thread read refused while the account itself qualifies: [English, Spanish]. */
export const FEED_ACCESS_REFUSED = [`${FEED_REFUSED[0]} This page checks again in the background.`, `${FEED_REFUSED[1]} Esta página lo comprueba de nuevo.`];

/**
 * The words for a feed refusal while the account itself qualifies: a server
 * grant code names its state, and a Firestore read refusal names both. Null
 * for any other code.
 */
export function feedRefusalText(code, text = (english) => english) {
  const state = ticketAccessState(code);
  if (state) return ticketAccessText(state, 'feed', text);
  return code === 'permission-denied' ? text(...FEED_REFUSED) : null;
}

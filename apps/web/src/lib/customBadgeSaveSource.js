// The attendee's custom badge save call (ADR 0011). profileSource.js loads
// this module only for a profile save that carries custom badges.
import { withTimeLimit } from './timeLimit.js';
import { functionsOrigin } from './firebaseSettings.js';
import { CONFIRMED, UNCONFIRMED, postAuthed } from './authedWrite.js';

const UNCONFIRMED_BADGES =
  'The server did not confirm your custom badges. They may be saved. Reload the page to check them before you save again.';

/**
 * Thrown by {@link saveOwnCustomBadges} when the server refuses the list,
 * or with code `unconfirmed` when no answer says whether it was stored.
 * `message` is the server's sentence, which names the next action; `index`
 * is the refused label's position in the list sent.
 */
export class CustomBadgeSaveError extends Error {
  constructor({ code, message, status, index = null }) {
    super(message);
    this.name = 'CustomBadgeSaveError';
    this.code = code;
    this.status = status;
    this.index = Number.isInteger(index) ? index : null;
  }
}

/**
 * Save the signed-in attendee's custom badge list through the server, which
 * checks it against the event's current policy and the account's removal
 * decisions (functions/src/admin/customBadges.cjs). The rules refuse a
 * direct write that adds or changes a label.
 *
 * `profileVisibility`, when given, is written in the same server
 * transaction as the list, so new text never lands under a visibility the
 * attendee is leaving.
 *
 * @param {import('firebase/auth').User} user
 * @param {string[]} customBadges the whole list, in form order
 * @param {{ profileVisibility?: string }} [options]
 * @returns {Promise<string[]>} the list as stored
 */
export async function saveOwnCustomBadges(user, customBadges, { profileVisibility } = {}) {
  if (!user || typeof user.getIdToken !== 'function') {
    throw new CustomBadgeSaveError({
      code: 'unauthorized',
      status: 401,
      message: 'Sign in again to save your custom badges.',
    });
  }
  const token = await user.getIdToken();
  const { outcome, status, body } = await withTimeLimit((signal) => postAuthed(`${functionsOrigin()}/saveOwnCustomBadges`, {
    signal,
    token,
    body: {
      uid: user.uid,
      customBadges,
      ...(profileVisibility !== undefined ? { profileVisibility } : {}),
    },
    // The profile form saves more after this; an already-ran save takes
    // the read-back path below rather than a reload that loses the form.
    alreadyDone: 'unconfirmed',
  }));
  if (outcome === UNCONFIRMED) {
    // The list may be stored (#1525): the form re-reads the account to say.
    throw new CustomBadgeSaveError({ code: UNCONFIRMED, status, message: UNCONFIRMED_BADGES });
  }
  if (outcome !== CONFIRMED) {
    const error = body?.error ?? {};
    throw new CustomBadgeSaveError({
      code: typeof error.code === 'string' ? error.code : 'unknown',
      status,
      message: typeof error.message === 'string' ? error.message : 'Your custom badges could not be saved. Try again.',
      index: error.index,
    });
  }
  return Array.isArray(body?.customBadges) ? body.customBadges : customBadges;
}

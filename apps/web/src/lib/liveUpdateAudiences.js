// Which live-update rows a reader may see. It stays in the initial chunk for
// the card's first render; the listener in liveUpdatesSource.js loads when the
// card subscribes (#1870).
import { hasAttendeeAccess } from 'shared/registration';

/**
 * Who may read a row, widest first. functions/src/admin/liveUpdates.cjs
 * (AUDIENCES) and firestore.rules carry the same three words.
 */
const LIVE_UPDATE_AUDIENCES = Object.freeze(['everyone', 'attendees', 'speakers']);

/**
 * The audiences this reader may see, as firestore.rules decide them:
 * signed out, `everyone`; an account with attendee access (hasAttendeeAccess,
 * a removed speaker included), `attendees` as well; a
 * speaker (`speakerId` set on their own account) or an admin, all three.
 * The profile is the reader's own users/{uid} doc, the one the rules read.
 *
 * @param {{ signedIn: boolean, profile?: object | null, isAdmin?: boolean }} reader
 * @returns {string[]}
 */
export function readableAudiences({ signedIn, profile = null, isAdmin = false }) {
  if (!signedIn) return ['everyone'];
  if (isAdmin || (profile?.speakerId ?? null) !== null) return [...LIVE_UPDATE_AUDIENCES];
  if (hasAttendeeAccess({ ...profile, role: undefined })) return ['everyone', 'attendees'];
  return ['everyone'];
}

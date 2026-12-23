// HTTP seam for the speaker invite pipeline (ADR 0001, decision 8; issue #21).
//
// Two endpoints, both reached the same way the OTP pair is (see
// AuthContext.jsx): POST <functionsOrigin>/<name> with the App Check
// attestation attached when the deployment configured one.
//
//   validateSpeakerInvite  { token } → { valid, reason? , speakerName, … }
//   acceptSpeakerInvite    { token } + Bearer ID token → { speakerId, … }
//
// validateSpeakerInvite answers 200 for a miss as well as a hit — the server
// deliberately gives every failure the same status so a network log cannot
// be read as an oracle — so `valid` is the field to branch on, not
// `response.ok`.
import { functionsOrigin } from './firebaseSettings.js';
import { appCheckHeaders } from './firebaseLoader.js';
import { IS_DEMO } from './demoMode.js';
import { postAuthedOrThrow } from './authedWrite.js';

/**
 * Error shape both calls normalize to. `code` mirrors the server's
 * `error.code` ('link-occupied', 'account-not-ready', 'invite-expired',
 * 'invite-invalid', …) plus 'unconfirmed' for a request with no answer.
 */
export class SpeakerInviteError extends Error {
  constructor({ code, message, status, invitedEmailMasked = null }) {
    super(message);
    this.name = 'SpeakerInviteError';
    this.code = code;
    this.status = status;
    // Only `email-mismatch` carries it: the masked address the invitation
    // went to, so the page can name the inbox to sign in from without
    // printing the address into a page opened from a travelling link.
    this.invitedEmailMasked = invitedEmailMasked;
  }
}

async function post(name, body, { idToken = null, unconfirmed, alreadyDone } = {}) {
  // Static demo build: there is no functions origin behind it, and unlike
  // Firestore (taken offline wholesale in firebase.js) a bare fetch has
  // nothing switching it off. Refusing here is what makes the claim true at
  // the seam rather than only at each call site: /speaker/accept is reached
  // from an emailed link, so a `?token=` deep link into the demo would
  // otherwise POST that token to a cloudfunctions.net host that is not ours.
  // pages/SpeakerAccept.jsx never gets this far — it renders its own demo
  // state — so this is the backstop, not the user-facing path.
  // In a normal client build IS_DEMO is a compile-time `false` and the
  // bundler drops the branch.
  if (IS_DEMO) {
    throw new SpeakerInviteError({
      code: 'demo',
      status: 0,
      message: 'Invitations are disabled in this demo.',
    });
  }
  const attestation = await appCheckHeaders();
  const payload = await postAuthedOrThrow(`${functionsOrigin()}/${name}`, {
    token: idToken,
    headers: attestation,
    body,
    // Verbatim: these messages are the actionable part (which account is
    // linked, whether to wait and retry), and rewriting them client-side
    // would throw that away.
    toError: ({ error, ...fields }) => new SpeakerInviteError({
      ...fields,
      invitedEmailMasked: typeof error.invitedEmailMasked === 'string' ? error.invitedEmailMasked : null,
    }),
    refusal: 'The invitation request could not be confirmed. Try again.',
    unconfirmed,
    alreadyDone,
  });
  return payload ?? {};
}

/** @param {string} token @returns {Promise<object>} the server's answer */
export function validateSpeakerInvite(token) {
  return post('validateSpeakerInvite', { token }, {
    unconfirmed: 'We could not reach the server. Check your connection and try again.',
  });
}

/**
 * @param {{ token: string, idToken: string, lang?: string }} args `lang` is the page language; the speaker's emails use it
 * @returns {Promise<{ speakerId: string, speakerName: string, emailMismatch: boolean }>}
 */
export function acceptSpeakerInvite({ token, idToken, lang }) {
  // The server answers a repeat from the same account with the original
  // success, so a second press is how the speaker checks (#1525). A reload
  // would not: validation treats a used invitation as invalid. So an accept
  // that already ran with its answer lost is sent again with a new key, and
  // that same-account repeat answers with the success (#1790).
  return post('acceptSpeakerInvite', { token, ...(lang ? { lang } : {}) }, {
    idToken,
    alreadyDone: 'resend',
    unconfirmed: 'The server did not confirm your answer. It may have gone through. Select “Accept the invitation” again to check. Repeating it from this account is safe.',
  });
}

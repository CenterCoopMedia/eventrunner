// The sign-in requests: the emailed-code endpoints and the wait every
// sign-in action shares. They load with the sign-in panel, not the initial
// chunk (#1870), and AuthContext imports them when an action runs.
import { appCheckHeaders, loadFirebase } from './firebaseLoader.js';
import { functionsOrigin } from './firebaseSettings.js';
import { SECURITY_CHECK, SECURITY_CHECK_WORDS } from './securityCheck.js';
import { withTimeLimit } from './timeLimit.js';
import { SIGN_IN_WAIT_MS } from '../contexts/AuthContext.jsx';

/**
 * Error shape every OTP endpoint failure is normalized to. `code` mirrors the
 * server's error.code ('rate-limited', 'invalid-code', …) plus 'network' for
 * a fetch that never reached the server; `retryAfterSeconds` is set on 429
 * (the server mirrors Retry-After into the body because the header is not
 * CORS-readable).
 */
export class OtpRequestError extends Error {
  constructor({ code, message, status, retryAfterSeconds = null, spanish = null }) {
    super(message);
    this.spanish = spanish;
    this.name = 'OtpRequestError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// Every sign-in action waits for the Firebase module and then for its auth
// startup, and neither has a time limit (issue 1357). Wait for both at most
// SIGN_IN_WAIT_MS together, then fail with a reload message. The App Check
// header uses the same wait but falls back to no header (see postJson). Verification
// calls this before the code is sent for checking, so a stalled page does not
// use up the emailed code.
function withinSignInWait(promise) {
  let timer;
  const stalled = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new OtpRequestError({
      code: 'auth-not-ready',
      status: 0,
      message: 'Sign-in is not ready on this page. Reload the page and try again.',
      spanish: 'El inicio de sesión no está listo en esta página. Vuelve a cargar la página e inténtalo de nuevo.',
    })), SIGN_IN_WAIT_MS);
  });
  return Promise.race([promise, stalled]).finally(() => clearTimeout(timer));
}

export function startedFirebase() {
  return withinSignInWait(loadFirebase().then(async (sdk) => {
    await sdk.auth.authStateReady();
    return sdk;
  }));
}

export async function postJson(name, body) {
  let response;
  // Empty unless App Check is configured for this deployment; the server
  // only requires it when EVENT_APP_CHECK_ENFORCED is on (issue #45).
  // A token that is slow to arrive gets the same fallback as a failed one:
  // the request goes without attestation and the server applies its policy.
  const attestation = await withinSignInWait(appCheckHeaders()).catch((error) => {
    console.warn('App Check is slow; sending the request unattested.', error);
    return {};
  });
  let payload = null;
  try {
    response = await withTimeLimit(async (signal) => {
      const answer = await fetch(`${functionsOrigin()}/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...attestation },
        body: JSON.stringify(body),
        signal,
      });
      // A body that is not JSON (a proxy's error page) reads as null.
      payload = await answer.json().catch((error) => { if (signal.aborted) throw error; return null; });
      return answer;
    });
  } catch {
    throw new OtpRequestError({
      code: 'network',
      status: 0,
      message:
        'We could not reach the sign-in service. Check your connection and try again.',
    });
  }
  if (!response.ok) {
    const error = payload?.error ?? {};
    throw new OtpRequestError({
      code: typeof error.code === 'string' ? error.code : 'unknown',
      status: response.status,
      message:
        typeof error.message === 'string'
          ? error.message
          : 'The sign-in request could not be confirmed. Try again.',
      retryAfterSeconds:
        typeof error.retryAfterSeconds === 'number'
          ? error.retryAfterSeconds
          : null,
      spanish: error.code === SECURITY_CHECK ? SECURITY_CHECK_WORDS[1] : null,
    });
  }
  return payload;
}

/**
 * signInWithGoogle while auth startup is still running: wait for startup
 * (bounded), then ask for a new click instead of opening the popup late.
 */
export async function askAgainWhenReady() {
  await startedFirebase();
  throw new OtpRequestError({
    code: 'auth-ready-now',
    status: 0,
    message: 'Sign-in is ready now. Select Continue with Google again.',
    spanish: 'El inicio de sesión ya está listo. Vuelve a seleccionar Continuar con Google.',
  });
}

// Firebase trusts Google for an address only when Google hosts its mail. A
// Google account on any other address (one made with a Yahoo address, say)
// is refused for an address that already has an account, with
// auth/account-exists-with-different-credential. Its credential waits here
// until an emailed code proves the address; verifyOtp then links it, so the
// next Google sign-in opens the same account.
let pendingGoogle = null; // { email, credential }

/**
 * signInWithGoogle's failure: keep the refused Google credential and return
 * a 'google-link-needed' error that names the address. Any other failure is
 * returned unchanged.
 */
export function keepGoogleForLink(error, GoogleAuthProvider) {
  const email = error?.customData?.email;
  const credential = error?.code === 'auth/account-exists-with-different-credential'
    ? GoogleAuthProvider.credentialFromError(error)
    : null;
  if (!email || !credential) return error;
  pendingGoogle = { email: email.toLowerCase(), credential };
  const linkNeeded = new OtpRequestError({
    code: 'google-link-needed',
    status: 0,
    message: 'This email address already has an account.',
    spanish: 'Esta dirección de correo ya tiene una cuenta.',
  });
  linkNeeded.email = email;
  return linkNeeded;
}

/**
 * Step 2 of the emailed-code flow: one failure shape for every miss (no
 * oracle), then the custom token signs the browser in. `setUser` is
 * AuthProvider's state setter. A Google credential kept for the signed-in
 * address is linked to the account.
 */
export async function verifyOtp({ challengeId, email, code }, setUser, onCodeAccepted) {
  const { auth, signInWithCustomToken, linkWithCredential } = await startedFirebase();
  const requestUser = auth.currentUser;
  const { token } = await postJson('verifyOtpCode', { challengeId, email, code });
  onCodeAccepted?.();
  if (auth.currentUser !== requestUser) {
    throw new OtpRequestError({
      code: 'auth-changed',
      status: 0,
      message: 'Your signed-in account changed. Request a new code to continue.',
    });
  }
  const credential = await signInWithCustomToken(auth, token);
  const refreshedUser = credential?.user;
  if (refreshedUser?.uid) {
    // Same-UID sign-in replaces Firebase's user without an auth-state
    // event. Ignore a returned object once Firebase has moved on to a
    // different user, sign-out, or newer credential.
    setUser((currentUser) => currentUser?.uid === refreshedUser.uid && auth.currentUser === refreshedUser
      ? refreshedUser
      : currentUser);
  }
  const google = pendingGoogle;
  pendingGoogle = null;
  if (google && refreshedUser?.email?.toLowerCase() === google.email) {
    // The person is signed in either way. A refused link (for example, a
    // Google account already linked to another account) leaves Google
    // sign-in as it was, and the result says so.
    const linked = await linkWithCredential(refreshedUser, google.credential).then(() => true, (error) => {
      console.warn('Google could not be added to this account.', error?.code);
      return false;
    });
    if (!linked) return { ...credential, googleNotLinked: true };
  }
  return credential;
}

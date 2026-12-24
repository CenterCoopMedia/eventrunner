// Firebase client init from Tier A deploy-time env (ADR 0001, decision 2).
// VITE_FIREBASE_* values are non-secret client config; CI supplies dummy
// values so the credential-free build succeeds. Emulator connection is
// dev-only and opt-in via VITE_USE_EMULATORS=true.
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import {
  getFirestore,
  connectFirestoreEmulator,
  disableNetwork,
} from 'firebase/firestore';
import { IS_DEMO } from './lib/demoMode.js';
import { restartFirestoreNetwork } from './lib/firestoreNetwork.js';
import { mountedProjectId } from './lib/eventBrowserState.js';
import { emulatorPorts, useEmulators, appCheckSiteKey } from './lib/firebaseSettings.js';

export { GoogleAuthProvider, getAdditionalUserInfo, linkWithCredential, onAuthStateChanged, signInWithCustomToken, signInWithPopup, signOut } from 'firebase/auth';
export { collection, doc, getDoc, getDocFromServer, getDocs, limit, onSnapshot, orderBy, query, runTransaction, serverTimestamp, updateDoc, where } from 'firebase/firestore';

// The build sets VITE_SIGN_IN_DOMAIN to the site's own domain when Google
// sign-in works there (signInDomain.js). Use it only on that domain: the
// site's other addresses keep the default, which the CSP frame-src allows.
const signInDomain = import.meta.env.VITE_SIGN_IN_DOMAIN;
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: signInDomain && globalThis.location?.hostname === signInDomain
    ? signInDomain
    : import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

// Auth persists by app name and API key. Give mounted events an SDK identity
// as well as scoped application keys, while preserving root sign-in state.
export const app = initializeApp(firebaseConfig, mountedProjectId || undefined);
export const auth = getAuth(app);
export const db = getFirestore(app);

// --- Demo mode (VITE_DEMO_MODE=1, lib/demoMode.js) --------------------------
// The static GitHub Pages demo has no Firebase project behind it, so every
// Firestore listener the providers attach would fail and spam the console.
// Taking the client offline before any of them attaches is the smallest
// intervention that makes the whole app inert: `disableNetwork` is queued on
// the SDK's internal async queue ahead of every later onSnapshot/getDocs, so
// each of them is answered from the (empty) local cache instead of the
// network. Listeners then simply never report a document, which is exactly
// the "no runtime doc yet" state every provider already renders from the
// committed snapshot (fail-soft first paint) — no error path, no
// retry loop, no request. Writes reject locally, which the read-only demo
// never attempts. Auth stays signed out: with no persisted user the SDK
// issues no request either, and sign-in is disabled in the UI
// (components/SignInPanel.jsx).
if (IS_DEMO) {
  disableNetwork(db).catch(() => {
    // Nothing to fall back to and nothing to report: the demo renders from
    // the snapshot whether or not the SDK acknowledged going offline.
  });
}

// "Check again" after a failed admin access check (issue #1329). The demo
// stays offline.
export function reconnectFirestore() {
  return IS_DEMO ? Promise.resolve() : restartFirestoreNetwork(db);
}

if (useEmulators) {
  connectAuthEmulator(auth, `http://127.0.0.1:${emulatorPorts.auth}`, { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', emulatorPorts.firestore);
}

// --- App Check (issue #45) ---------------------------------------------------
// Attests that OTP requests come from this web app rather than from a script,
// so the unauthenticated sendOtpCode/verifyOtpCode endpoints are not an open
// email-bomb and provider-cost amplifier. The server half is the deploy-time
// EVENT_APP_CHECK_ENFORCED flag; enable the key here first, then the flag.
//
// Entirely opt-in: with no site key the SDK is never even fetched (the import
// is dynamic, so it stays out of the main chunk) and every request goes out
// exactly as before. A failure to obtain a token is never fatal here either —
// the request is sent unattested and the server decides, which keeps a
// misconfigured reCAPTCHA from becoming a client-side sign-in outage with no
// server-side trace.
// Never in the demo build: reCAPTCHA is a third-party network fetch, and the
// demo has no OTP endpoint to attest to in the first place.
//
// Started on demand, not at import: reCAPTCHA Enterprise was the largest
// main-thread cost after the hero on public pages, and only an attested
// request needs it (#625). The loader starts it early where one is likely: a
// sign-in panel, a signed-in route.
let appCheckReady = null;
export function startAppCheck() {
  if (!appCheckSiteKey) return null;
  appCheckReady ??= Promise.all([import('firebase/app-check'), import('./lib/appCheckProvider.js')])
    .then(([{ initializeAppCheck, ReCaptchaEnterpriseProvider }, { recaptchaProvider }]) => {
      // Must be set before initializeAppCheck. Dev-only: a debug token in
      // a production bundle is a published bypass of the whole control.
      if (import.meta.env.DEV && import.meta.env.VITE_APP_CHECK_DEBUG_TOKEN) {
        self.FIREBASE_APPCHECK_DEBUG_TOKEN = import.meta.env.VITE_APP_CHECK_DEBUG_TOKEN;
      }
      return initializeAppCheck(app, {
        provider: recaptchaProvider(ReCaptchaEnterpriseProvider, appCheckSiteKey),
        isTokenAutoRefreshEnabled: true,
      });
    })
    .catch((error) => {
      console.error('App Check initialization failed; requests go out unattested.', error);
      // A chunk that was lost with the signal: the next request tries again.
      appCheckReady = null;
      return null;
    });
  return appCheckReady;
}

/**
 * Request headers carrying the App Check attestation, or `{}` when App Check
 * is not configured or the token could not be obtained.
 * @returns {Promise<Record<string, string>>}
 */
export async function appCheckHeaders() {
  const ready = startAppCheck();
  if (!ready) return {};
  try {
    const instance = await ready;
    if (!instance) return {};
    const { getToken } = await import('firebase/app-check');
    const { token } = await getToken(instance, /* forceRefresh */ false);
    return token ? { 'X-Firebase-AppCheck': token } : {};
  } catch (error) {
    console.warn('App Check token unavailable; sending the request unattested.', error);
    return {};
  }
}

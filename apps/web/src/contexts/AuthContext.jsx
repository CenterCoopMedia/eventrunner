// AuthProvider — Firebase auth state plus the two sign-in paths (issue #11,
// Google and emailed code only):
//
//   • signInWithGoogle() — Google popup via the Firebase client SDK.
//   • sendOtpCode(email, lang?) / verifyOtpCode({ challengeId, email, code }) — the
//     emailed six-digit code flow against the deployed HTTP endpoints in
//     functions/src/auth/otp.cjs:
//       sendOtpCode    { email, lang? } → { challengeId, expiresInMinutes }
//       verifyOtpCode  { challengeId, email, code } → { token }
//     verifyOtpCode() finishes with signInWithCustomToken. UID changes use
//     the same onAuthStateChanged stream as Google; a refreshed same-UID
//     credential also updates the context because Firebase suppresses that
//     auth-state event.
//
// Function URL convention (no hardcoded probe URLs):
//   https://<region>-<project>.cloudfunctions.net/<name>
// derived from VITE_FIREBASE_PROJECT_ID and VITE_FIREBASE_REGION (default
// us-central1). VITE_FUNCTIONS_ORIGIN overrides the whole origin — point it
// at the Functions emulator, e.g.
//   VITE_FUNCTIONS_ORIGIN=http://127.0.0.1:5001/<project>/<region>
//
// App Check (issue #45): both OTP calls carry an X-Firebase-AppCheck header
// when VITE_FIREBASE_APP_CHECK_SITE_KEY is configured (see firebase.js). With
// no key the header is absent and nothing changes; the server only requires it
// when the deployment sets EVENT_APP_CHECK_ENFORCED=true.
//
// isAdmin: config/bootstrap is server-only (firestore.rules), so the client
// cannot read either allowlist. It learns admin-ness by probing one
// admin-only read (cmsContent_drafts, limit 1): the rules' isAdmin() decides,
// the flag is UI convenience only — never an authorization boundary.
// `adminStatus` ('unknown' | 'admin' | 'denied') is the same answer with its
// in-flight state kept: `loading` reports the auth handshake, which finishes
// before the probe does, so a consumer that must not render a denial
// prematurely waits on adminStatus === 'unknown' instead.
//
// adminTier (issue #186): the same device answers WHICH tier. A second probe
// reads admin_logs (limit 1), the one client-readable collection the rules
// grant to isOperator() alone; success is 'operator', a refusal is 'staff'.
// Both probes run together and adminStatus stays 'unknown' until both have
// answered, so the docket never draws the staff set and then grows. The
// tier hides out-of-tier sections and refuses their routes in the shell
// (AdminLayout.jsx); the server (requireAdmin's tier option) and the rules
// (isOperator) are the enforcement.
//
// adminRole (issue #2877) is the word for the admin menu only. A viewer has
// the tier 'operator', so that every page opens, and the role 'view'.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
} from 'react';
import { loadFirebase, subscribeToFirebase, rememberSignedIn } from '../lib/firebaseLoader.js';
import { pageAlertClass, secondaryActionClass } from '../components/controlClasses.js';
import { forgetKeptList, settleKeptSchedule } from '../lib/keptSchedule.js';
import { clearLocalDrafts } from '../lib/localDraftSignOut.js';
import { clearStepperDrafts } from '../lib/stepperDraftAccount.js';
import { clearSignInSteps } from '../lib/signInStep.js';
import { reloadPage } from '../lib/pageReload.js';
import { releaseAllEditHolds } from '../lib/editHoldRegistry.js';

const AuthContext = createContext(null);

// Firebase reports the first auth state only after its own startup, and that
// startup has no overall time limit: on a phone it loads Google's auth iframe
// script first, and it waits on IndexedDB, which can stop answering (issue
// 1357). After this wait the sign-in page offers its options and a retry.
// The check itself goes on, and its answer replaces that view when it comes.
export const SIGN_IN_WAIT_MS = 15_000;

// The sign-in panel imports these first, so an action finds them loaded.
const signInRequests = () => import('../lib/signInRequests.js');

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  // The probes' answer, kept WITH the user object it was probed for. The
  // exposed adminStatus is derived in render from this pair: a verdict for
  // any other user (a different account, or a refreshed credential for the
  // same UID) reads as 'unknown' in the very render that brings the new
  // user, before any passive effect could reset it. A gate that read the old
  // verdict for one render would let a staff answer for account A authorize
  // account B (issue #788).
  //
  // adminStatus is 'unknown' until the probe answers for the current user:
  // `loading` covers the auth handshake only, and it goes false the moment
  // onAuthStateChanged fires — while the probe is still in flight. A gate
  // that read isAdmin at that instant would show "not an admin" to an admin
  // for a tick, so the tri-state is exposed alongside the boolean.
  //
  // adminTier is null until adminStatus is 'admin'; then 'operator' or
  // 'staff' — or 'unknown' when the tier probe failed for a reason other
  // than permission-denied. Only a permission-denied answer proves staff; a
  // transient failure must not make an operator staff for the session, so
  // it is left unknown, the rail says so and offers a retry, and no section
  // is refused on a guess (the server decides regardless).
  const [verdict, setVerdict] = useState(null);
  const [loading, setLoading] = useState(true);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [authError, setAuthError] = useState(null);
  const [authWaitEnded, setAuthWaitEnded] = useState(false);
  const retryAuth = useCallback(() => globalThis.location.reload(), []);
  // Refreshing checks the same user again. A failed check returns to loading
  // while it retries. The Access page keeps the current verdict until the
  // new one lands after an operator changes their own standing.
  const [probeRun, setProbeRun] = useState(0);
  // What the server linked at this sign-in, kept WITH its user object for the
  // reason the verdict is: `{ user, speakerId }`.
  const [links, setLinks] = useState(null);
  // The user this page opened with, or null: any other user signed in here.
  const openedWithRef = useRef();

  useEffect(() => {
    // The Firestore cache and the providers' state are shared by every
    // account in this tab (issue 1017). A sign-out reloads the page, so the
    // next account starts with an empty cache. Until then the account is
    // unknown, as it is when a page opens, so no page offers a sign-in form
    // that the reload empties (#2658). A different account in this
    // document, directly or after a sign-out, is never published: the
    // account tree unmounts and the page reloads.
    let shownUid = null;
    let lastUid = null;
    let switching = false;
    let unsubscribe;
    const subscribe = () => { unsubscribe = subscribeToFirebase(listen, failed); };
    // Offline, a reload cannot load the SDK and public pages need no
    // sign-in (#1921). Auth stays unknown and loads when the connection returns.
    const failed = () => {
      if (navigator.onLine === false) globalThis.addEventListener('online', subscribe, { once: true });
      else setAuthError('Sign-in could not load. Reload this page to try again.');
    };
    const listen = ({ auth, onAuthStateChanged }) => onAuthStateChanged(auth, (nextUser) => {
      rememberSignedIn(Boolean(nextUser));
      const nextUid = nextUser?.uid ?? null;
      settleKeptSchedule(nextUid);
      // Unsaved stepper text belongs to one account. A sign-out in any tab
      // reaches every tab here, so drafts never outlive the account's session.
      clearStepperDrafts(nextUid);
      clearSignInSteps(nextUid);
      if (switching) return;
      if (nextUid !== null && lastUid !== null && nextUid !== lastUid) {
        switching = true;
        setSwitchingAccount(true);
        reloadPage();
        return;
      }
      const signedOut = nextUid === null && shownUid !== null;
      if (signedOut) {
        // Also a signed-out reader's step: a slow send can keep one after they signed in another way.
        clearSignInSteps();
        reloadPage();
      }
      shownUid = nextUid;
      if (nextUid !== null) lastUid = nextUid;
      if (openedWithRef.current === undefined) openedWithRef.current = nextUser;
      setUser(nextUser);
      setAuthError(null);
      setLoading(signedOut);
      // The wait for the reload gets its own time, also after a slow first check.
      setAuthWaitEnded(false);
    });
    subscribe();
    return () => {
      globalThis.removeEventListener('online', subscribe);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!user?.emailVerified) return undefined;
    const controller = new AbortController();
    // A site in two languages has the reader's language in each address; none
    // means the site's own. A new account keeps the one of its first sign-in
    // for its emails (keepSignInLanguage on the server), so only a sign-in
    // sends it, not a page opened later.
    const signIn = user === openedWithRef.current ? {} : { lang: new URLSearchParams(globalThis.location.search).get('lang') ?? '' };
    import('../lib/ticketingCommerce.js')
      .then(({ ticketingRequest }) => ticketingRequest('ticketingClaimOwnTickets', { user, body: signIn, signal: controller.signal }))
      .catch(() => null) // Account access stays available while linking recovers on the next sign-in.
      .then((answer) => {
        if (!controller.signal.aborted) setLinks({ user, speakerId: typeof answer?.speakerId === 'string' ? answer.speakerId : null });
      });
    return () => controller.abort();
  }, [user]);
  const ownLinks = user && links?.user === user ? links : null;
  const linksPending = Boolean(user?.emailVerified) && !ownLinks;
  const linkedSpeakerId = ownLinks?.speakerId ?? null;
  // The account document names the speaker from its first answer on, so this
  // copy is dropped then. Kept, it would outlive a speaker staff delete.
  const dropLinkedSpeaker = useCallback(() => setLinks((current) => (current?.speakerId ? { ...current, speakerId: null } : current)), []);
  const accountLinks = useMemo(() => ({ pending: linksPending, speakerId: linkedSpeakerId }), [linksPending, linkedSpeakerId]);

  // The sign-in page and the header's account control read authStalled. A protected page keeps waiting
  // for Firebase's answer, so this timeout never reads as signed out.
  useEffect(() => {
    if (!loading) return undefined;
    const timer = window.setTimeout(() => setAuthWaitEnded(true), SIGN_IN_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);
  const authStalled = loading && authWaitEnded;

  // Admin probes (see module comment and lib/adminProbe.js). Run once per
  // signed-in user, and again on refreshAdminStatus.
  //
  // A failed check shows
  // "We could not check your admin access" with a retry, never the shell.
  // The one exception is an admin this page session already confirmed with
  // the server: a failed recheck keeps that verdict, so a network blip
  // mid-session does not close the shell, and asks the server again until it
  // answers (see the retry effect below). The server still refuses every
  // admin call it does not authorize.
  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    // A failed import stays unhandled on purpose: a browser keeps a failed
    // module load for the page, so a retry here would fail the same way.
    // AsyncChunkRecovery reloads onto the current build once and then shows
    // its reload control. probeAdmin itself never rejects.
    import('../lib/adminProbe.js').then(({ probeAdmin }) => probeAdmin()).then((answer) => {
      if (cancelled) return;
      setVerdict(answer ? { user, ...answer, checkFailed: false } : (current) => (current?.user === user && current.status === 'admin'
        ? { ...current, recheckPending: true }
        : { user, status: 'denied', tier: null, role: null, checkFailed: true }));
    });
    return () => {
      cancelled = true;
    };
  }, [user, probeRun]);

  const ownVerdict = user && verdict?.user === user ? verdict : null;
  const adminStatus = !user ? 'denied' : ownVerdict ? ownVerdict.status : 'unknown';
  const adminCheckFailed = ownVerdict?.checkFailed === true;
  const adminTier = ownVerdict?.status === 'admin' ? ownVerdict.tier : null;
  const adminRole = ownVerdict?.status === 'admin' ? ownVerdict.role : null;
  const isAdmin = adminStatus === 'admin';
  const isOperator = adminTier === 'operator';

  // After a failed check, "Check again" first restarts the SDK's network so
  // the probe asks the server now instead of the cache (issue #1329; see
  // reconnectFirestore). Only from the failed-check screen: an admin inside
  // the shell keeps its connection. A failed restart still runs the probe,
  // which fails closed as before.
  const refreshAdminStatus = useCallback(async () => {
    if (adminCheckFailed) {
      setVerdict((current) => current?.checkFailed ? null : current);
      try {
        await (await loadFirebase()).reconnectFirestore();
      } catch { /* The probe below decides. */ }
    }
    setProbeRun((run) => run + 1);
  }, [adminCheckFailed]);

  // A failed check, or a recheck that could not reach the server, is never
  // replaced by the probe effect alone: a staff reader who opened the app
  // offline would wait forever, and a kept admin verdict would outlive a
  // revocation. Ask the server again when the browser reconnects, and every
  // 30 s as a backstop, until it answers. "Check again" asks at once.
  const awaitingServer = adminCheckFailed || ownVerdict?.recheckPending === true;
  useEffect(() => {
    if (!awaitingServer) return undefined;
    const retry = () => setProbeRun((run) => run + 1);
    window.addEventListener('online', retry);
    const timer = window.setInterval(retry, 30_000);
    return () => {
      window.removeEventListener('online', retry);
      window.clearInterval(timer);
    };
  }, [awaitingServer]);

  // The popup must open inside the click that asked for it, or the browser
  // blocks it. A click while auth startup is still running waits for startup
  // (bounded) and then asks for a new click instead of opening the popup late.
  const signInWithGoogle = useCallback(
    async () => {
      if (loading) return (await signInRequests()).askAgainWhenReady();
      const { auth, signInWithPopup, GoogleAuthProvider } = await loadFirebase();
      try {
        return await signInWithPopup(auth, new GoogleAuthProvider());
      } catch (error) {
        throw (await signInRequests()).keepGoogleForLink(error, GoogleAuthProvider);
      }
    },
    [loading],
  );

  // Step 1 of the emailed-code flow. Resolves { challengeId,
  // expiresInMinutes }; throws OtpRequestError (429 carries
  // retryAfterSeconds for the caller's countdown copy).
  const sendOtpCode = useCallback(
    async (email, lang) => (await signInRequests()).postJson('sendOtpCode', { email, ...(lang ? { lang } : {}) }),
    [],
  );

  // Step 2: one failure shape for every miss (no oracle), then the custom
  // token signs the browser in.
  const verifyOtpCode = useCallback(async (request, onCodeAccepted) => (
    (await signInRequests()).verifyOtp(request, setUser, onCodeAccepted)
  ), []);

  const signOut = useCallback(async () => {
    const { auth, signOut } = await loadFirebase();
    // End this tab's edit holds while the session can still delete them.
    await releaseAllEditHolds();
    clearLocalDrafts(auth.currentUser?.uid ?? user?.uid);
    forgetKeptList();
    await signOut(auth);
    rememberSignedIn(false);
  }, [user?.uid]);

  const value = useMemo(
    () => ({
      user,
      accountLinks,
      dropLinkedSpeaker,
      isAdmin,
      isOperator,
      adminStatus,
      adminCheckFailed,
      adminTier,
      adminRole,
      loading,
      authStalled,
      authError,
      retryAuth,
      refreshAdminStatus,
      signInWithGoogle,
      sendOtpCode,
      verifyOtpCode,
      signOut,
    }),
    [
      user,
      accountLinks,
      dropLinkedSpeaker,
      isAdmin,
      isOperator,
      adminStatus,
      adminCheckFailed,
      adminTier,
      adminRole,
      loading,
      authStalled,
      authError,
      retryAuth,
      refreshAdminStatus,
      signInWithGoogle,
      sendOtpCode,
      verifyOtpCode,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>
    {authError ? <div role="alert" className={pageAlertClass}>
      <p>{authError}</p>
      <button type="button" className={secondaryActionClass} onClick={retryAuth}>Reload this page</button>
    </div> : null}
    {switchingAccount ? <p role="status" className="p-md text-text-secondary">Switching accounts…</p> : children}
  </AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>.');
  }
  return ctx;
}

export default AuthContext;

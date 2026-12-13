// The one wait for Firebase auth (#957). While the SDK restores a session,
// AuthContext's `user` is null, and null does not yet mean signed out. A
// page that branches on `!user` behind this gate sees a reader whose auth
// has answered, so a signed-in reader never sees a sign-in prompt first.
//
// routes.jsx wraps each route whose page decides between a signed-in and a
// signed-out view (SIGNED_IN_ROUTES). A page there must not keep its own
// auth wait.
import { useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { signedInHinted } from '../lib/signedInHint.js';
import { RouteWait } from './DeferredPage.jsx';

// The check draws the route's own wait, in its page shape or route frame, so
// the boxes hold still from check to chunk fallback to page.
export function AuthChecking({ shape, frame }) {
  const { text } = usePublicLanguage();
  return <RouteWait shape={shape} frame={frame} label={text('Checking your sign-in…', 'Comprobando el inicio de sesión…')} />;
}

/**
 * The route's page, rendered once auth has answered. The page's code still
 * loads during the wait, so the gate adds no request time. `wait` is the
 * route's `shape` and `frame`.
 */
export function withAuthGate(Page, prefetch, wait) {
  function AuthGatedPage(props) {
    const { loading } = useAuth();
    useEffect(() => {
      if (loading) prefetch?.();
    }, [loading]);
    return loading ? <AuthChecking {...wait} /> : <Page {...props} />;
  }
  return AuthGatedPage;
}

const ignoreChanges = () => () => {};
const notHinted = () => false;

/**
 * Whether auth is still answering for a reader this browser remembers as
 * signed in. A control on an ungated page, such as a schedule row, waits on
 * this instead of showing its signed-out form. A visitor with no remembered
 * session keeps the signed-out form while the SDK loads, as before.
 */
export function useRestoringSession() {
  const { loading } = useAuth();
  const hinted = useSyncExternalStore(ignoreChanges, signedInHinted, notHinted);
  return loading && hinted;
}

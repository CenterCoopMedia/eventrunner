import PageHeading from './PageHeading.jsx';
import { useEffect, useRef, useState } from 'react';
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, matchPath, useLocation, useSearchParams } from 'react-router';
import { AuthProvider, forgetReturn, rememberReturn, signInErrorMessage, useAuth } from './auth.jsx';
import SignIn from './pages/SignIn.jsx';
import LoadingState from './LoadingState.jsx';
import ReportProblem from './ReportProblem.jsx';
import RouteBoundary, { lazyPage } from './RouteBoundary.jsx';
import { SetupSaveContext } from './setup/useAutosave.js';
import { clearKeptAnswers } from './setup/keptAnswers.js';
import BusyButton from './BusyButton.jsx';

const AcceptInvite = lazyPage(() => import('./pages/AcceptInvite.jsx'));
const AcceptedAgreement = lazyPage(() => import('./pages/AcceptedAgreement.jsx'));
const ApplicationStatus = lazyPage(() => import('./pages/ApplicationStatus.jsx'));
const ConnectReturn = lazyPage(() => import('./pages/ConnectReturn.jsx'));
const OrganizationHome = lazyPage(() => import('./pages/OrganizationHome.jsx'));
const Setup = lazyPage(() => import('./pages/setup/Setup.jsx'));
const StartEvent = lazyPage(() => import('./pages/StartEvent.jsx'));
const Organizations = lazyPage(() => import('./pages/Organizations.jsx'));
const Team = lazyPage(() => import('./pages/Team.jsx'));
const ConsoleSettings = lazyPage(() => import('./pages/review/ConsoleSettings.jsx'));
const ReviewApplication = lazyPage(() => import('./pages/review/ReviewApplication.jsx'));
const ReviewQueue = lazyPage(() => import('./pages/review/ReviewQueue.jsx'));
const ProblemReportReceipts = lazyPage(() => import('./pages/review/ProblemReportReceipts.jsx'));
const SignInFinish = lazyPage(() => import('./pages/SignInFinish.jsx'));
const SiteConnectReturn = lazyPage(() => import('./pages/SiteConnectReturn.jsx'));
const SignupLinks = lazyPage(() => import('./pages/review/SignupLinks.jsx'));
const SiteErrors = lazyPage(() => import('./pages/review/SiteErrors.jsx'));
const Deployments = lazyPage(() => import('./pages/review/Deployments.jsx'));

const MARK = (
  <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false" className="mark">
    <g transform="scale(0.4)" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 44h7 M8 50h4" fill="none" stroke="rgb(var(--accent))" strokeWidth="3.5" />
      <g transform="matrix(1 0 -0.16 1 8 0)">
        <path d="M28 6 40 23 50 6" fill="none" stroke="rgb(var(--accent))" strokeWidth="3.5" />
        <path d="m31 59-7 10-7-3-1 2 M43 59l9 12 5-2 M54 42l8-8" fill="none" stroke="currentColor" strokeWidth="2.8" />
        <rect x="23" y="23" width="32" height="36" rx="5" fill="rgb(var(--surface))" stroke="currentColor" strokeWidth="2.5" />
        <path d="M24.25 28a3.75 3.75 0 0 1 3.75-3.75h22A3.75 3.75 0 0 1 53.75 28v4.75h-29.5Z" fill="rgb(var(--accent))" />
        <rect x="35" y="18" width="8" height="7" rx="1.5" fill="currentColor" />
        <circle cx="33" cy="43" r="2.2" fill="currentColor" />
        <circle cx="45" cy="43" r="2.2" fill="currentColor" />
        <path d="M34 50q5 4 10 0" fill="none" stroke="currentColor" strokeWidth="2.5" />
      </g>
    </g>
  </svg>
);

/** Focus the destination, including its main region while an async heading loads. */
function useFocusHeadingOnNavigate() {
  const { pathname } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    (document.querySelector('main h1') || document.querySelector('main'))?.focus();
  }, [pathname]);
}

function Layout() {
  const helpEmail = import.meta.env.VITE_CONSOLE_HELP_EMAIL;
  const helpName = import.meta.env.VITE_CONSOLE_HELP_NAME?.trim();
  const { user, signOut } = useAuth();
  const { pathname } = useLocation();
  const buildTracker = matchPath('/organizations/:orgId/applications/:appId', pathname);
  const beforeSignOut = useRef(null);
  const signOutPending = useRef(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  useFocusHeadingOnNavigate();

  async function leave() {
    if (signOutPending.current) return;
    signOutPending.current = true;
    setSigningOut(true);
    setSignOutError('');
    try {
      if (beforeSignOut.current && !await beforeSignOut.current()) {
        setSignOutError('Your answer was not saved. Save it before signing out.');
        return;
      }
      await signOut();
      clearKeptAnswers(user.uid);
    } catch {
      setSignOutError('We could not sign you out. Try again.');
    } finally {
      signOutPending.current = false;
      setSigningOut(false);
    }
  }

  useEffect(() => {
    // An unconfirmed reader still has to come back here from the emailed link.
    if (user?.emailVerified && !pathname.startsWith('/signin')) forgetReturn();
  }, [user, pathname]);

  return (
    <>
      <a href="#main" className="skip-link">Skip to main content</a>
      <header className="masthead">
        <div className="masthead-inner">
          <Link to="/" className="brand">{MARK}<span>Event Runner</span></Link>
          {user ? (
            <div className="account">
              <span className="account-email">{user.email}</span>
              {user.emailVerified ? <ReportProblem /> : null}
              <BusyButton className="button quiet" busy={signingOut} pending="Signing out…" onClick={leave}>Sign out</BusyButton>
            </div>
          ) : null}
        </div>
      </header>
      <main id="main" tabIndex={-1} className="page">
        {signOutError ? <p className="message error" role="alert">{signOutError}</p> : null}
        <RouteBoundary resetKey={pathname}>
          <SetupSaveContext.Provider value={{ flush: beforeSignOut, signingOut }}>
            <Outlet />
          </SetupSaveContext.Provider>
        </RouteBoundary>
        {!buildTracker && helpEmail ? <p className="muted section help-line">{helpName ? `Need a hand? Email ${helpName} at ` : 'Need the hosting team? Email '}<a href={`mailto:${helpEmail}`}>{helpEmail}</a>.</p> : null}
      </main>
    </>
  );
}

/** Ask a reader whose email is not confirmed to confirm it with an emailed link. */
function ConfirmEmail({ user }) {
  const { sendEmailLink } = useAuth();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  async function send() {
    if (sending) return;
    setError('');
    setSending(true);
    try {
      await sendEmailLink(user.email);
      setSent(true);
    } catch (err) {
      setError(signInErrorMessage(err));
    } finally {
      setSending(false);
    }
  }
  return (
    <section className="panel narrow" aria-labelledby="confirm-title">
      <PageHeading id="confirm-title" tabIndex={-1}>Confirm your email address</PageHeading>
      <p>Send a sign-in link to {user.email}, then open it to continue.</p>
      {error ? <p className="message error" role="alert">{error}</p> : null}
      {sent ? (
        <p className="message success" role="status">We sent a sign-in link to {user.email}. Open it on this device.</p>
      ) : (
        <BusyButton className="button primary" busy={sending} pending="Sending…" onClick={send}>Send link</BusyButton>
      )}
    </section>
  );
}

/** Pages for signed-in readers with a confirmed email address. */
function RequireAuth() {
  const { user, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <LoadingState long>Checking your sign-in.</LoadingState>;
  if (!user?.emailVerified) rememberReturn(`${location.pathname}${location.search}${location.hash}`);
  if (!user) return <Navigate to="/signin" replace />;
  if (!user.emailVerified) return <ConfirmEmail user={user} />;
  return <Outlet />;
}

/**
 * Decides once, from the address Stripe opened, who the return is for. A state
 * that a client site started has the prefix `site_`
 * (console/functions/src/siteStripe.cjs), and that Owner has no sign-in here.
 */
function ConnectReturnGate() {
  const [search] = useSearchParams();
  const [forSite] = useState(() => (search.get('state') || '').startsWith('site_'));
  return forSite ? <SiteConnectReturn /> : <RequireAuth />;
}

function NotFound() {
  return (
    <section className="panel" aria-labelledby="missing-title">
      <PageHeading id="missing-title" tabIndex={-1}>Page not found</PageHeading>
      <p><Link to="/">Go to your organizations</Link></p>
    </section>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/signin/finish" element={<SignInFinish />} />
        <Route element={<ConnectReturnGate />}>
          <Route path="/connect/:provider/return" element={<ConnectReturn />} />
        </Route>
        <Route element={<RequireAuth />}>
          <Route path="/" element={<Organizations />} />
          <Route path="/organizations/:orgId" element={<OrganizationHome />} />
          <Route path="/organizations/:orgId/team" element={<Team />} />
          <Route path="/organizations/:orgId/applications/:appId" element={<ApplicationStatus />} />
          <Route path="/organizations/:orgId/applications/:appId/accepted-agreement" element={<AcceptedAgreement />} />
          <Route path="/organizations/:orgId/applications/:appId/:step" element={<Setup />} />
          <Route path="/invite/:inviteId" element={<AcceptInvite />} />
          <Route path="/start/:linkId" element={<StartEvent />} />
          <Route path="/review" element={<ReviewQueue />} />
          <Route path="/review/settings" element={<ConsoleSettings />} />
          <Route path="/review/problem-reports" element={<ProblemReportReceipts />} />
          <Route path="/review/links" element={<SignupLinks />} />
          <Route path="/review/deployments" element={<Deployments />} />
          <Route path="/review/site-errors" element={<SiteErrors />} />
          <Route path="/review/:appId" element={<ReviewApplication />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AuthProvider>
  );
}

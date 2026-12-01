import PageHeading from '../PageHeading.jsx';
import { useRef, useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { signInErrorMessage, peekReturn, useAuth } from '../auth.jsx';
import { isEmail } from '../text.js';
import IconControl from '../IconControl.jsx';
import BusyButton from '../BusyButton.jsx';

/** The sign-in methods set up in this console's project. Left out, both show; set empty, only the emailed link does. */
function signInProviders() {
  return (import.meta.env.VITE_CONSOLE_SIGN_IN_PROVIDERS ?? 'google,microsoft').split(',').map((name) => name.trim()).filter(Boolean);
}

export default function SignIn() {
  const providers = signInProviders();
  const auth = useAuth();
  const location = useLocation();
  // Another tab can finish an emailed sign-in and clear the shared return
  // path first. This tab must still return to its own kept setup answer.
  const [returnTo] = useState(() => peekReturn(`${window.location.origin}${location.pathname}${location.search}`));
  const recovering = new URLSearchParams(location.search).get('recovery') === '1';
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [error, setError] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [busy, setBusy] = useState('');
  const fieldRef = useRef(null);

  if (auth.user) return <Navigate to={returnTo} replace />;

  async function run(method, action = 'provider') {
    if (busy) return;
    setError('');
    setBusy(action);
    try {
      await method();
    } catch (err) {
      setError(signInErrorMessage(err));
    } finally {
      setBusy('');
    }
  }

  async function onEmailSubmit(event) {
    event.preventDefault();
    if (!isEmail(email)) {
      setFieldError('Enter a valid email address.');
      fieldRef.current?.focus();
      return;
    }
    setFieldError('');
    await run(async () => {
      await auth.sendEmailLink(email);
      setSentTo(email.trim().toLowerCase());
    }, 'email');
  }

  return (
    <section className="panel narrow" aria-labelledby="signin-title">
      <PageHeading id="signin-title" tabIndex={-1}>Sign in to Event Runner</PageHeading>
      <p className="lead">Set up and manage your event sites.</p>
      {recovering ? <p>Your unsaved answer stays in this setup tab. If the email link opens another tab, return to this tab after signing in.</p> : null}

      {error ? <p className="message error" role="alert">{error}</p> : null}

      {providers.length > 0 ? (
        <div className="stack">
          {providers.includes('google') ? (
            <BusyButton className="button provider" busy={busy === 'google'} disabled={Boolean(busy) && busy !== 'google'} pending="Opening Google sign-in…" onClick={() => run(auth.signInWithGoogle, 'google')}>
              Continue with Google
            </BusyButton>
          ) : null}
          {providers.includes('microsoft') ? (
            <BusyButton className="button provider" busy={busy === 'microsoft'} disabled={Boolean(busy) && busy !== 'microsoft'} pending="Opening Microsoft sign-in…" onClick={() => run(auth.signInWithMicrosoft, 'microsoft')}>
              Continue with Microsoft
            </BusyButton>
          ) : null}
        </div>
      ) : null}

      <h2 className="divider">{providers.length > 0 ? 'Or use email' : 'Use email'}</h2>
      {sentTo ? (
        <div className="stack">
          <p className="message success" role="status">
            We sent a sign-in link to {sentTo}. Open the link to sign in.
          </p>
          <IconControl icon="edit" label="Use another email address" onClick={() => {
            setSentTo('');
            setTimeout(() => fieldRef.current?.focus(), 0);
          }} />
        </div>
      ) : (
        <form noValidate onSubmit={onEmailSubmit} className="stack">
          <div className="field">
            <label htmlFor="signin-email">Email address</label>
            <input
              id="signin-email"
              ref={fieldRef}
              type="email"
              inputMode="email"
              autoComplete="email"
              value={email}
              disabled={Boolean(busy)}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={fieldError ? 'true' : undefined}
              aria-describedby={fieldError ? 'signin-email-error' : undefined}
            />
            {fieldError ? <p id="signin-email-error" className="field-error">{fieldError}</p> : null}
          </div>
          <BusyButton type="submit" className="button primary" busy={busy === 'email'} disabled={Boolean(busy) && busy !== 'email'} pending="Sending…">Send link</BusyButton>
        </form>
      )}
    </section>
  );
}

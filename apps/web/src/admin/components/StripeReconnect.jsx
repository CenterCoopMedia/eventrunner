import { useEffect, useRef, useState } from 'react';
import { plannerMessage } from '../plannerErrors.js';
import { AdminLoadingState } from './adminChrome.jsx';
import { Notice, secondaryButtonClass } from './formControls.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';

const VERIFIER_KEY = 'stripe-connect-verifier';
const CHECK_MS = 30_000;
const CLOSED = 'Paid ticket sales are closed because the Stripe connection ended.';

/** What Stripe's page sent back through the console: `#state=…&code=…`, or `&denied=1`. */
function readReturn() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const state = params.get('state');
  if (!state?.startsWith('site_')) return null;
  return { state, ...(params.get('denied') ? { denied: true } : { code: params.get('code') || '' }) };
}

/** A secret that only this browser tab has. The site and the console see its hash first. */
async function makeVerifier() {
  const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, hash: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('') };
}

/**
 * The closed state of paid sales after the Stripe connection ended, and an
 * Owner's way to connect the same account again (#676). The site opens paid
 * sales itself when Stripe accepts the new key, so this only shows the state.
 */
export default function StripeReconnect({ call, data, isOperator, tierKnown = true, onData, onRefresh, goTo = (url) => window.location.assign(url) }) {
  const { connectionEnded, reconnect } = data;
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [wasClosed, setWasClosed] = useState(connectionEnded);
  const returned = useRef(false);

  useEffect(() => { if (connectionEnded) setWasClosed(true); }, [connectionEnded]);

  useEffect(() => {
    // While the access check has no answer, the code must wait: it works once.
    const answer = returned.current || !tierKnown ? null : readReturn();
    if (!answer) return;
    returned.current = true;
    // The code works once. It must not stay in the address or the history.
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    const verifier = sessionStorage.getItem(VERIFIER_KEY);
    sessionStorage.removeItem(VERIFIER_KEY);
    if (!isOperator || !connectionEnded) return;
    if (!verifier) {
      setError('We could not finish, because Stripe was opened in another tab or browser. Connect Stripe again.');
      return;
    }
    setBusy('finish');
    call('ticketingCommerceAdmin', { action: 'finishStripe', verifier, ...answer })
      .then((result) => { onData(result); if (!result.connected) setError('Stripe was not connected. Paid ticket sales are still closed.'); })
      .catch((err) => setError(plannerMessage(err.message)))
      .finally(() => setBusy(''));
  }, [call, connectionEnded, isOperator, tierKnown, onData]);

  useEffect(() => {
    if (!connectionEnded || !['moving', 'waiting'].includes(reconnect)) return undefined;
    const timer = setInterval(onRefresh, CHECK_MS);
    return () => clearInterval(timer);
  }, [connectionEnded, reconnect, onRefresh]);

  async function start() {
    if (busy) return;
    setBusy('start');
    setError('');
    try {
      const { verifier, hash } = await makeVerifier();
      const { url } = await call('ticketingCommerceAdmin', {
        action: 'startStripe', verifierHash: hash, returnUrl: `${window.location.origin}${window.location.pathname}`,
      });
      sessionStorage.setItem(VERIFIER_KEY, verifier);
      goTo(url);
    } catch (err) {
      setError(plannerMessage(err.message));
      setBusy('');
    }
  }

  if (!connectionEnded) {
    return wasClosed ? <div className="mt-sm"><Notice message="Stripe is connected. Paid ticket sales are open again, with the same tickets and dates." /></div> : null;
  }
  if (busy === 'finish') return <div className="mt-sm"><AdminLoadingState label="Connecting Stripe…" /></div>;
  return <div className="mt-sm flex flex-col items-start gap-sm">
    {error ? <Notice tone="error" message={error} /> : null}
    {reconnect === 'moving' ? <Notice message="Stripe is connected. Paid ticket sales stay closed while we check the account. This can take several minutes, and you can leave this page. If it does not finish, connect Stripe again." />
      : reconnect === 'waiting' ? <Notice tone="caution" message="Stripe is connected, but Stripe does not allow payments on this account yet. ">
        Complete the open items in your <a href="https://dashboard.stripe.com/" target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">Stripe Dashboard</a>. Paid ticket sales then open again without another step here.
      </Notice>
        : reconnect === 'failed' ? <Notice tone="caution" message={`Stripe is connected, but we could not finish. Paid ticket sales are still closed. ${isOperator ? 'Try again.' : 'An Owner can connect Stripe again.'}`} />
          : <Notice tone="caution" message={`${CLOSED} ${isOperator ? 'Free tickets still work. Connect the same Stripe account to open paid sales again.' : 'Free tickets still work. An Owner can connect Stripe again.'}`} />}
    {isOperator && reconnect !== 'waiting' ? <button type="button" className={secondaryButtonClass} aria-busy={busy === 'start'} aria-disabled={busy === 'start'} onClick={start}>
      <BusyLabel busy={busy === 'start'} pending="Opening Stripe…">Connect Stripe again</BusyLabel>
    </button> : null}
  </div>;
}

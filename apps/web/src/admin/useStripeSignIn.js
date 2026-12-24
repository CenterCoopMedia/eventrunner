import { useCallback, useEffect, useRef, useState } from 'react';
import { plannerMessage } from './plannerErrors.js';

const VERIFIER_KEY = 'stripe-connect-verifier';
const openPage = (url) => window.location.assign(url);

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
 * An Owner's trip to Stripe's page and back, for a first connection (#1804)
 * and for the same account again (#676). `denied` is the sentence for an Owner
 * who said no at Stripe.
 */
export default function useStripeSignIn({ call, tierKnown, allowed, denied, onData, goTo = openPage }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const returned = useRef(false);

  useEffect(() => {
    // While the access check has no answer, the code must wait: it works once.
    const answer = returned.current || !tierKnown ? null : readReturn();
    if (!answer) return;
    returned.current = true;
    // The code works once. It must not stay in the address or the history.
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    const verifier = sessionStorage.getItem(VERIFIER_KEY);
    sessionStorage.removeItem(VERIFIER_KEY);
    if (!allowed) return;
    if (!verifier) {
      setError('We could not finish, because Stripe was opened in another tab or browser. Connect Stripe again.');
      return;
    }
    setBusy('finish');
    call('ticketingCommerceAdmin', { action: 'finishStripe', verifier, ...answer })
      .then((result) => { onData(result); if (!result.connected) setError(denied); })
      .catch((err) => setError(plannerMessage(err.message)))
      .finally(() => setBusy(''));
  }, [call, allowed, tierKnown, denied, onData]);

  const start = useCallback(async () => {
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
  }, [busy, call, goTo]);

  return { busy, error, start };
}

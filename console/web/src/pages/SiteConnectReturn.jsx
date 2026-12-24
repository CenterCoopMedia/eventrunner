import PageHeading from '../PageHeading.jsx';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { callApi } from '../api.js';
import { replacePage } from '../setup/leavePage.js';
import LoadingState from '../LoadingState.jsx';

/**
 * Stripe sends everyone back to the Console, also an Owner who connects from
 * their own site's admin (#676). That person has no Console sign-in, so this
 * page comes before the sign-in check. It asks which site page the state came
 * from and goes there. The code is after the `#`, which no server or log sees.
 */
export default function SiteConnectReturn() {
  const [search, setSearch] = useSearchParams();
  const [failure, setFailure] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const state = search.get('state');
    const answer = search.has('error') ? { denied: '1' } : { code: search.get('code') || '' };
    setSearch({}, { replace: true });
    callApi('siteStripeReturn', { state })
      .then(({ returnUrl }) => replacePage(`${returnUrl}#${new URLSearchParams({ state, ...answer })}`))
      .catch((err) => setFailure(err.message));
    // Only the first render's address counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (failure) {
    return (
      <section className="panel narrow" aria-labelledby="site-connect-title">
        <PageHeading id="site-connect-title" tabIndex={-1}>We could not connect your account</PageHeading>
        <p className="message error" role="alert">{failure}</p>
        <p>Open the Ticketing page in your site’s admin and connect Stripe again there.</p>
      </section>
    );
  }
  return <LoadingState long>Taking you back to your site.</LoadingState>;
}

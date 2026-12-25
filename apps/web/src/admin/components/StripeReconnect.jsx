import { useEffect, useState } from 'react';
import { AdminLoadingState } from './adminChrome.jsx';
import { Notice, secondaryButtonClass } from './formControls.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import useStripeSignIn from '../useStripeSignIn.js';

const CHECK_MS = 30_000;
const CLOSED = 'Stripe is not connected. Paid ticket sales are closed.';

/**
 * The closed state of paid sales after the Stripe connection ended, and an
 * Owner's way to connect the same account again (#676). The site opens paid
 * sales itself when Stripe accepts the new key, so this only shows the state.
 * `closed`: registration has closed, so no ticket goes on sale with the key.
 */
export default function StripeReconnect({ call, data, closed = false, isOperator, tierKnown = true, onData, onRefresh, goTo }) {
  const { connectionEnded, reconnect } = data;
  const [wasClosed, setWasClosed] = useState(connectionEnded);

  useEffect(() => { if (connectionEnded) setWasClosed(true); }, [connectionEnded]);

  const { busy, error, start } = useStripeSignIn({
    call, tierKnown, allowed: isOperator && connectionEnded, onData, goTo, denied: 'Stripe was not connected. Paid ticket sales are still closed.',
  });

  useEffect(() => {
    if (!connectionEnded || !['moving', 'waiting'].includes(reconnect)) return undefined;
    const timer = setInterval(onRefresh, CHECK_MS);
    return () => clearInterval(timer);
  }, [connectionEnded, reconnect, onRefresh]);

  if (!connectionEnded) {
    return wasClosed ? <div className="mt-sm"><Notice message={closed ? 'Stripe is connected. Visitors cannot buy tickets, because registration has closed.' : 'Stripe is connected. Paid ticket sales are open again, with the same tickets and dates.'} /></div> : null;
  }
  if (busy === 'finish') return <div className="mt-sm"><AdminLoadingState label="Connecting Stripe…" /></div>;
  return <div className="mt-sm flex flex-col items-start gap-sm">
    {error ? <Notice tone="error" message={error} /> : null}
    {reconnect === 'moving' ? <Notice message="Stripe is connected. Paid ticket sales stay closed while we check the account. This can take several minutes, and you can leave this page. If it does not finish, connect Stripe again." />
      : reconnect === 'waiting' ? <Notice tone="caution" message="Stripe is connected, but Stripe does not allow payments on this account yet. ">
        Complete the open items in your <a href="https://dashboard.stripe.com/" target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">Stripe Dashboard</a>.{closed ? null : ' Paid ticket sales then open again without another step here.'}
      </Notice>
        : reconnect === 'failed' ? <Notice tone="caution" message={`Stripe is connected, but we could not finish. Paid ticket sales are still closed. ${isOperator ? 'Try again.' : 'An Owner can connect Stripe again.'}`} />
          : <Notice tone="caution" message={`${CLOSED} ${closed ? '' : 'Free tickets still work. '}${!isOperator ? 'An Owner can connect Stripe again.' : closed ? 'Connect the same Stripe account again, so that the site can check payments and refunds.' : 'Connect the same Stripe account to open paid sales again.'}`} />}
    {isOperator && reconnect !== 'waiting' ? <button type="button" className={secondaryButtonClass} aria-busy={busy === 'start'} aria-disabled={busy === 'start'} onClick={start}>
      <BusyLabel busy={busy === 'start'} pending="Opening Stripe…">Connect Stripe again</BusyLabel>
    </button> : null}
  </div>;
}

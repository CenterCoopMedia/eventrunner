import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { isReadOnlyDemo } from '../../lib/readOnlyDemo.js';
import { plannerMessage } from '../plannerErrors.js';
import useStripeSignIn from '../useStripeSignIn.js';
import { AdminLoadingState } from './adminChrome.jsx';
import { Notice, Panel, secondaryButtonClass } from './formControls.jsx';
import TicketingConfirmation from './TicketingConfirmation.jsx';

const CHECK_MS = 30_000;
const DENIED = 'Stripe was not connected. Nothing changed.';

/** Where the change is, in the words of the console's server (console/functions/src/siteStripe.cjs). */
function startNotice({ state, displayName, changes }, isOperator) {
  if (state === 'ended') {
    return { tone: 'caution', message: ['Stripe is not connected. Paid ticket sales are closed. Spreadsheet tickets work as before.',
      changes ? 'The site still changes to Stripe ticket sales with its next update. To keep spreadsheet tickets, contact support.' : '',
      isOperator ? 'To sell with Stripe, connect it again.' : 'An Owner can connect Stripe again.'].filter(Boolean).join(' ') };
  }
  const connected = displayName ? `The Stripe account ${displayName} is connected.` : 'Stripe is connected.';
  if (state === 'moving' || state === 'changing') {
    return { message: `${connected} The site is changing to Stripe ticket sales. This can take up to an hour, and you can leave this page. Until then, spreadsheet tickets work as before.` };
  }
  if (state === 'saved') return { message: `${connected} The site changes to Stripe ticket sales with its next update. Until then, spreadsheet tickets work as before.` };
  return { tone: 'caution', message: `${connected} We could not finish, so the site still uses spreadsheet tickets. ${isOperator ? 'Try again.' : 'An Owner can try again.'}` };
}

/**
 * A site that imports its tickets gets a first Stripe account (#1804). The
 * change needs a deploy, so this shows where it is. `onOpen` shows the Stripe
 * page when the site has changed.
 */
export default function StripeFirstConnection({ call, onOpen, goTo }) {
  const { isOperator, adminTier } = useAuth();
  const { eventConfig } = useEventConfig();
  const demo = isReadOnlyDemo(eventConfig);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [asking, setAsking] = useState(false);

  // A read that began before the connection finished knows less than its answer.
  const answers = useRef(0);
  const show = useCallback((result) => { answers.current += 1; setData(result); setLoadError(''); }, []);
  const load = useCallback(() => {
    const before = answers.current;
    return call('ticketingCommerceAdmin', { action: 'stripeStart' })
      .then((result) => { if (answers.current === before) show(result); })
      .catch((err) => { if (answers.current === before) setLoadError(plannerMessage(err.message)); });
  }, [call, show]);
  useEffect(() => { if (!demo) load(); }, [demo, load]);

  const { busy, error, start } = useStripeSignIn({
    call, tierKnown: adminTier !== 'unknown', allowed: isOperator, denied: DENIED, onData: show, goTo,
  });

  const state = data?.start?.state;
  const changed = data?.provider === 'stripe';
  useEffect(() => {
    if (!['moving', 'changing'].includes(state)) return undefined;
    const timer = setInterval(load, CHECK_MS);
    return () => clearInterval(timer);
  }, [state, load]);

  if (demo) return null;
  const notice = state ? startNotice(data.start, isOperator) : null;
  return (
    <Panel title="Sell tickets with Stripe" description="Take payments on this site with your own Stripe account, in place of spreadsheet tickets.">
      {busy === 'finish' ? <AdminLoadingState label="Connecting Stripe…" />
        : loadError ? <div className="flex flex-col items-start gap-sm">
          <Notice tone="error" message={loadError} />
          <button type="button" className={secondaryButtonClass} onClick={load}>Try again</button>
        </div>
          : !data ? <AdminLoadingState label="Loading the Stripe connection…" onRetry={load} />
            : changed ? <div className="flex flex-col items-start gap-sm">
              <Notice message="This site now sells tickets with Stripe. Sales stay closed until you add ticket types, publish them and turn on ticket sales." />
              <button type="button" className={secondaryButtonClass} onClick={onOpen}>Show Stripe ticketing</button>
            </div>
            : <div className="flex flex-col items-start gap-sm">
              {error && !asking ? <Notice tone="error" message={error} /> : null}
              {notice ? <Notice tone={notice.tone} message={notice.message} /> : null}
              {!isOperator ? (notice ? null : <p className="text-admin-sm text-admin-ink-secondary">An Owner can connect Stripe here.</p>)
                : !state || ['failed', 'ended'].includes(state)
                  ? <button type="button" className={secondaryButtonClass} onClick={() => setAsking(true)}>{state === 'ended' ? 'Connect Stripe again' : 'Connect Stripe'}</button> : null}
            </div>}
      {asking ? (
        <TicketingConfirmation
          title="Change to Stripe ticket sales?"
          confirmLabel="Continue to Stripe"
          busyLabel="Opening Stripe…"
          busy={busy === 'start'}
          error={error}
          onClose={() => setAsking(false)}
          onConfirm={start}
        >
          <p>The site changes from spreadsheet tickets to Stripe after you approve on Stripe’s page.</p>
          <ul className="list-disc pl-md">
            <li>Tickets that you imported stay valid at check-in.</li>
            <li>You can no longer import a spreadsheet, so import your last file first.</li>
            <li>Ticket sales stay closed until you add ticket types, publish them and turn on ticket sales.</li>
            <li>You cannot change back to spreadsheet tickets here.</li>
          </ul>
        </TicketingConfirmation>
      ) : null}
    </Panel>
  );
}

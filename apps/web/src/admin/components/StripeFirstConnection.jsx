import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { isReadOnlyDemo } from '../../lib/readOnlyDemo.js';
import { readStamp } from '../adminWriteClock.js';
import { plannerMessage } from '../plannerErrors.js';
import { useListenerFailureReport } from '../useListenerFailureReport.js';
import useStripeSignIn from '../useStripeSignIn.js';
import { AdminLoadingState } from './adminChrome.jsx';
import { Notice, Panel, secondaryButtonClass } from './formControls.jsx';
import TicketingConfirmation from './TicketingConfirmation.jsx';

const CHECK_MS = 30_000;
const DENIED = 'You did not connect a Stripe account. Nothing changed.';

/** Where the change is, in the words of the console's server (console/functions/src/siteStripe.cjs). */
function startNotice({ state, displayName, changes }, isOperator) {
  if (state === 'ended') {
    return { tone: 'caution', message: ['Stripe is not connected. Paid ticket sales are closed. Spreadsheet tickets work as before.',
      changes ? 'The site still changes to Stripe ticket sales with its next update. People can then no longer register with an account alone. To stop that, contact support.' : '',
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
  const [loadError, setLoadError] = useState(null);
  const [lastServerRead, setLastServerRead] = useState(0);
  const [asking, setAsking] = useState(false);

  // Only the newest question counts: an older read knows less.
  const newest = useRef(0);
  const show = useCallback((result) => { newest.current += 1; setData(result); setLoadError(null); setLastServerRead(readStamp()); }, []);
  const load = useCallback(() => {
    newest.current += 1;
    const read = newest.current;
    return call('ticketingCommerceAdmin', { action: 'stripeStart' })
      .then((result) => { if (newest.current === read) show(result); })
      .catch((err) => { if (newest.current === read) setLoadError(err); });
  }, [call, show]);
  useEffect(() => { if (!demo) load(); }, [demo, load]);
  useListenerFailureReport('stripe-start-check', { error: loadError, hasRows: Boolean(data), lastServerRead });

  const { busy, error, code, start } = useStripeSignIn({
    call, tierKnown: adminTier !== 'unknown', allowed: isOperator, denied: DENIED, onData: show, goTo,
  });

  // After a refusal or a lost answer, show where the change is now.
  useEffect(() => { if (error) load(); }, [error, load]);

  const state = data?.start?.state;
  const changed = data?.provider === 'stripe';
  const canStart = !state || ['failed', 'ended'].includes(state);
  useEffect(() => {
    if (!['moving', 'changing'].includes(state)) return undefined;
    const timer = setInterval(load, CHECK_MS);
    return () => clearInterval(timer);
  }, [state, load]);

  // Another Owner finished while the question was open. It closes, and the page says what happened.
  const stateRef = useRef(null);
  const question = asking && canStart && !changed;
  useEffect(() => {
    if (!asking || question) return;
    setAsking(false);
    stateRef.current?.focus();
  }, [asking, question]);

  if (demo) return null;
  // What the server says now is newer than a failure. Only the Owner whose account was refused needs both.
  const failure = error && !asking && (canStart || code === 'another-account') ? error : '';
  const notice = state && !(failure && canStart) ? startNotice(data.start, isOperator) : null;
  return (
    <Panel title="Sell tickets with Stripe" description="Take payments on this site with your own Stripe account. Tickets that you imported stay valid.">
      {busy === 'finish' ? <AdminLoadingState label="Connecting Stripe…" />
        : loadError && !data ? <div className="flex flex-col items-start gap-sm">
          <Notice tone="error" message={plannerMessage(loadError.message)} />
          <button type="button" className={secondaryButtonClass} onClick={load}>Try again</button>
        </div>
          : !data ? <AdminLoadingState label="Loading the Stripe connection…" onRetry={load} />
            : changed ? <div ref={stateRef} tabIndex={-1} className="flex flex-col items-start gap-sm">
              <Notice message="This site now sells tickets with Stripe. Sales stay closed until you add ticket types, publish them and turn on ticket sales." />
              <button type="button" className={secondaryButtonClass} onClick={onOpen}>Show Stripe ticketing</button>
            </div>
            : <div ref={stateRef} tabIndex={-1} className="flex flex-col items-start gap-sm">
              {failure ? <Notice tone="error" message={failure} /> : null}
              {notice ? <Notice tone={notice.tone} message={notice.message} /> : null}
              {!isOperator ? (notice ? null : <p className="text-admin-sm text-admin-ink-secondary">An Owner can connect Stripe here.</p>)
                : canStart
                  ? <button type="button" className={secondaryButtonClass} onClick={() => setAsking(true)}>{state === 'ended' ? 'Connect Stripe again' : 'Connect Stripe'}</button> : null}
            </div>}
      {question ? (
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
            <li>Tickets that you imported stay valid at check-in, and you can go on importing spreadsheets.</li>
            <li>Ticket sales stay closed until you add ticket types, publish them and turn on ticket sales. To use only your spreadsheet, leave them off.</li>
            <li>People can no longer register with an account alone. A register button that opens another site stays until you publish ticket types.</li>
            <li>You cannot undo this change here.</li>
          </ul>
        </TicketingConfirmation>
      ) : null}
    </Panel>
  );
}

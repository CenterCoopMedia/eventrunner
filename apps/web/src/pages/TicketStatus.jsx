import { ORDER_COMPLETE_STATUSES } from 'shared/ticketCommerce';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import TicketDocuments from '../components/TicketDocuments.jsx';
import { LoadingStateView } from '../components/LoadingState.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import { primaryActionClass, secondaryActionClass } from '../components/controlClasses.js';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import useLoadingStage from '../lib/useLoadingStage.js';
import { ticketingRequest } from '../lib/ticketingCommerce.js';
import {
  forgetCheckoutAttempt, formatTicketTime, readCheckoutAttempt, rememberCheckoutAttempt, safeCheckoutUrl, paymentStatusLabel, refundStateLabel,
} from '../lib/ticketingDetails.js';
import { formatTicketMoney } from '../lib/ticketMoney.js';
import { useRouteWait } from '../lib/routeLoading.jsx';
import { useRouteResult, useRouteSignIn } from '../lib/routeResult.js';

const COMPLETE = new Set(ORDER_COMPLETE_STATUSES);
const TERMINAL = new Set(['failed', 'expired', 'cancelled']);

export default function TicketStatus() {
  useDocumentTitle('Order status');
  const { user } = useAuth();
  const { eventConfig } = useEventConfig();
  const [search] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [resumeError, setResumeError] = useState('');
  const [resuming, setResuming] = useState(false);
  const resumeRef = useRef(false);
  const uidRef = useRef(user?.uid);
  uidRef.current = user?.uid;
  const demo = isReadOnlyDemo(eventConfig);
  const stored = readCheckoutAttempt(user?.uid);
  const orderId = search.get('orderId') || (!search.get('requestId') && stored?.orderId) || null;
  const requestId = orderId ? null : search.get('requestId') || stored?.requestId || null;
  const isCheckoutRequest = requestId && (stored
    ? stored.requestId === requestId
    : state?.checkoutRequestId === requestId && state?.checkoutUid === user?.uid);
  const key = `${user?.uid}:${orderId || requestId}`;
  const order = loaded?.key === key ? loaded.order : null;
  const error = failure?.key === key ? failure.error : null;
  // The first order read holds the page, after the sign-in check.
  const route = useRouteWait(!demo && Boolean(user?.emailVerified) && Boolean(orderId || requestId) && !order && !error);
  const { stage, clock, restart } = useLoadingStage({ active: busy, phase: `${key}:${refresh}`, routeAttempt: route });
  useRouteResult(Boolean(order) && !error);
  // An unverified account ends on a link to sign-in (SignInPanel says so for a signed-out reader).
  useRouteSignIn(!demo && Boolean(user) && !user.emailVerified, 'A verified email is required to view an order. Sign in with an emailed code.');
  const stalled = busy && stage === 'prolonged';
  function checkAgain() {
    setLoaded(null);
    setRefresh((value) => value + 1);
    restart();
  }
  const complete = order && COMPLETE.has(order.status) && order.paymentStatus === 'succeeded';
  const terminal = order && TERMINAL.has(order.status);
  const needsReview = order?.status === 'exception';
  const refunded = order?.status === 'refunded';
  const paymentFailed = order?.status === 'failed';
  const settling = order?.paymentSettling === true;
  const showTickets = order && ['paid', 'free', 'refunded', 'cancelled', 'exception'].includes(order.status);

  useEffect(() => {
    if (demo || !user?.emailVerified || !(orderId || requestId)) return undefined;
    const controller = new AbortController();
    setBusy(true);
    setFailure(null);
    ticketingRequest('ticketingOrderStatus', {
      user, query: orderId ? { orderId } : { requestId }, signal: controller.signal,
    }).then((result) => {
      if (!controller.signal.aborted) setLoaded({ key, order: result });
    }).catch((err) => {
      if (err?.name !== 'AbortError' && !controller.signal.aborted) setFailure({ key, error: err });
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [user, orderId, requestId, key, refresh, demo]);

  // A bounded refresh helps after the hosted handoff without claiming that the
  // redirect, an elapsed timer, or the browser itself fulfilled the order.
  useEffect(() => {
    if (!order || complete || terminal || needsReview || refunded || error || busy || refresh >= 12) return undefined;
    const timer = setTimeout(() => setRefresh((value) => value + 1), 5000);
    return () => clearTimeout(timer);
  }, [order, complete, terminal, needsReview, refunded, error, busy, refresh]);

  const resume = useCallback(async () => {
    if (resumeRef.current || !user) return;
    const body = order?.orderId ? { orderId: order.orderId, resume: true } : requestId ? { requestId, resume: true } : null;
    if (!body) return;
    resumeRef.current = true;
    setResuming(true);
    setResumeError('');
    const uid = user.uid;
    try {
      const result = await ticketingRequest('ticketingCheckout', { user, body });
      if (uidRef.current !== uid) return;
      rememberCheckoutAttempt(uid, { requestId: body.requestId, orderId: result.orderId });
      if (result.checkoutUrl) {
        const url = safeCheckoutUrl(result.checkoutUrl);
        if (!url) throw new Error('The payment link could not be verified. Contact the organizers.');
        window.location.assign(url);
      } else navigate(`/tickets/status?orderId=${encodeURIComponent(result.orderId)}`, { replace: true });
      setRefresh((value) => value + 1);
    } catch (err) {
      if (uidRef.current === uid) setResumeError(err.message);
    } finally {
      resumeRef.current = false;
      if (uidRef.current === uid) setResuming(false);
    }
  }, [user, requestId, order?.orderId, navigate]);

  const heading = <h1 className="font-heading text-h1 font-semibold">Order status</h1>;
  if (demo) return <article className="space-y-md">{heading}<p>This event demo does not create orders or take payments.</p></article>;
  if (!user) return <article className="space-y-md">{heading}<h2 className="font-heading text-h2">Sign in to view your order</h2><p>Use the purchaser’s verified email. Your order number and return link do not give other people access to your order.</p><SignInPanel /></article>;
  if (!user.emailVerified) return <article className="space-y-md">{heading}<p>A verified email is required to view an order. Sign in with an emailed code.</p><Link to="/signin" className={secondaryActionClass}>Open sign-in</Link></article>;
  if (!(orderId || requestId)) return <article className="space-y-md">{heading}<p>Open the order link from your confirmation, or view tickets assigned to your account.</p><Link to="/tickets/mine" className={secondaryActionClass}>View your tickets</Link></article>;

  function startAnother() {
    forgetCheckoutAttempt(user.uid);
    navigate('/tickets');
  }

  const checkoutUrl = safeCheckoutUrl(order?.checkoutUrl);
  const canRecoverCheckout = order?.canRecoverCheckout === true;
  const hasCheckoutAction = Boolean(checkoutUrl) || canRecoverCheckout;
  const failedClosedCheckout = order?.paymentStatus === 'failed' && !hasCheckoutAction;
  return (
    <article className="ticket-print-page min-w-0 space-y-lg text-body text-text-primary">
      {heading}
      {error ? <div className="space-y-sm no-print"><p role="alert" className="text-danger">{error.message}</p><button type="button" className={secondaryActionClass} onClick={() => setRefresh((value) => value + 1)}>Retry order status</button>{error.status === 404 && isCheckoutRequest ? <><p>No order is recorded for this saved request. If you recently submitted it, let the original request finish and check again before choosing tickets.</p><button type="button" className={secondaryActionClass} onClick={startAnother}>Return to ticket selection</button></> : null}</div> : null}
      {stalled || (!order && !error) ? <LoadingStateView pageLoad label="Loading your order…" rows={0}
        stage={stage} clock={clock} recover recoveryMessage="We don’t know your order status yet."
        retryLabel="Check again" onRetry={checkAgain} /> : null}
      <section aria-label="Order status content" aria-busy={!stalled && (busy || (!order && !error))} className="space-y-lg">
      {order && !stalled ? <>
        <section className="space-y-sm" aria-labelledby="payment-status-heading">
          <SectionHead title={complete ? 'Your order is confirmed' : needsReview ? 'Your order needs organizer review' : refunded ? 'Your order has been refunded' : paymentFailed ? 'Your bank payment did not go through' : terminal ? 'This order is closed' : settling ? 'Your bank payment is processing' : 'We are confirming your order'} id="payment-status-heading" />
          <p role="status">{complete ? 'Your admission records have been issued. Each attendee can claim their own ticket with their verified email.' : needsReview ? 'The organizers are reviewing a payment or admission exception. Contact them before attempting another payment.' : paymentFailed ? 'Your bank did not complete the payment, so no tickets were issued and the seats held for this order were released. Place a new order to pay again.' : settling ? 'A bank payment can take up to four business days to clear. Your seats are held, and we email you when your tickets are issued.' : refunded || terminal ? 'Check each ticket below for its current admission status. A cancelled ticket does not by itself mean money was refunded.' : 'Payment is not yet confirmed. You do not have new admission from this order until confirmation finishes.'}</p>
          <dl className="grid min-w-0 gap-sm sm:grid-cols-2">
            <div><dt className="font-semibold">Order reference</dt><dd className="wrap-anywhere font-data">{order.orderId}</dd></div>
            <div><dt className="font-semibold">Payment</dt><dd>{order.status === 'free' ? 'No payment required' : paymentStatusLabel(order.paymentStatus)}</dd></div>
            <div><dt className="font-semibold">Order total</dt><dd className="font-data tabular-nums">{formatTicketMoney(order.totalAmount, order.currency)}</dd></div>
            <div><dt className="font-semibold">Refund</dt><dd>{refundStateLabel(order.refundStatus || 'none')}{order.refundedAmount > 0 ? ` — ${formatTicketMoney(order.refundedAmount, order.currency)}` : ''}</dd></div>
          </dl>
          {order.refundStatus && order.refundStatus !== 'none' ? <p>A refund status describes the payment. Each ticket below shows whether it still grants admission.</p> : null}
          {!complete && !terminal && !needsReview && !refunded ? <div className="space-y-sm no-print">
            {order.paymentStatus === 'failed' && checkoutUrl ? <p>Your latest payment attempt failed. The existing checkout can still accept a new payment attempt. Use the same checkout to try again.</p> : null}
            {failedClosedCheckout ? <p>Your latest payment attempt failed. Contact the organizers before trying to pay again.</p> : null}
            {settling ? null : <p>Closing Stripe or returning here does not cancel its payment session. If you have already paid, allow confirmation to finish. Do not submit another payment to speed it up.</p>}
            {hasCheckoutAction && order.expiresAt ? <p>Checkout expires {formatTicketTime(order.expiresAt, eventConfig.timezone)}.</p> : null}
            <div className="flex flex-wrap gap-sm">
              {checkoutUrl ? <a href={checkoutUrl} rel="noreferrer" className={primaryActionClass}>Continue your existing Stripe checkout</a> : canRecoverCheckout ? <button type="button" className={primaryActionClass} aria-busy={resuming} aria-disabled={resuming} onClick={resume}>{resuming ? 'Recovering checkout…' : 'Recover existing checkout'}</button> : null}
              <button type="button" className={secondaryActionClass} aria-busy={busy} aria-disabled={busy} onClick={() => { if (!busy) setRefresh((value) => value + 1); }}>{busy ? 'Checking payment…' : 'Check payment status'}</button>
            </div>
            {resumeError ? <p role="alert" className="text-danger">{resumeError}</p> : null}
          </div> : null}
        </section>
        {order.lines?.length ? <section className="space-y-sm no-print"><h2 className="font-heading text-h2">Order details</h2><ul className="space-y-xs">{order.lines.map((line) => <li key={line.ticketTypeId} className="flex flex-wrap justify-between gap-sm border-b-hairline border-rule-hairline pb-xs"><span>{line.name} × {line.quantity}</span><span className="font-data tabular-nums">{formatTicketMoney(line.lineAmount ?? line.unitAmount * line.quantity, order.currency)}</span></li>)}{(order.addOnLines || []).map((line) => <li key={`addon-${line.addOnId}`} className="flex flex-wrap justify-between gap-sm border-b-hairline border-rule-hairline pb-xs"><span>{line.name} × {line.quantity}</span><span className="font-data tabular-nums">{formatTicketMoney(line.lineAmount, order.currency)}</span></li>)}</ul></section> : null}
        {showTickets && order.tickets?.length ? <TicketDocuments tickets={order.tickets.map((ticket) => ({ ...ticket, orderId: order.orderId }))} eventName={eventConfig.name} timezone={eventConfig.timezone} /> : null}
        <section className="space-y-sm no-print">
          <p>Stripe’s payment receipt and this event’s ticket confirmation serve different purposes. Contact the organizers about ticket assignments, cancellations, or refund policy.</p>
          <Link to="/tickets/mine" className={secondaryActionClass}>View tickets assigned to you</Link>
          {complete || terminal || refunded ? (
            <button type="button" className={secondaryActionClass} onClick={startAnother}>Choose tickets for a new order</button>
          ) : !needsReview && !failedClosedCheckout && (
            <p>{hasCheckoutAction ? 'Finish this checkout or wait for its confirmed expiry before starting another order.' : 'Wait for this order to be confirmed before starting another order.'} Contact the organizers if it remains unresolved.</p>
          )}
        </section>
      </> : null}
      </section>
      <p className="no-print"><Link to="/ticket/claim" className="underline">Claim a ticket with your attendee email</Link></p>
    </article>
  );
}

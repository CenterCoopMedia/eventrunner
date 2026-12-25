import { ORDER_COMPLETE_STATUSES } from 'shared/ticketCommerce';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { registrationClosed } from 'shared/config/lifecycle';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import TicketDocuments from '../components/TicketDocuments.jsx';
import { LoadingStateView } from '../components/LoadingState.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import { primaryActionClass, secondaryActionClass } from '../components/controlClasses.js';
import { registrationEnded } from '../lib/registrationAvailability.js';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import useLoadingStage from '../lib/useLoadingStage.js';
import { NO_ANSWER, TicketingRequestError, ticketingRequest } from '../lib/ticketingCommerce.js';
import { withTimeLimit } from '../lib/timeLimit.js';
import { paymentStateWords, refundStateWords, refusalWords } from '../lib/ticketingSpanish.js';
import {
  forgetCheckoutAttempt, formatTicketTime, readCheckoutAttempt, rememberCheckoutAttempt, safeCheckoutUrl,
} from '../lib/ticketingDetails.js';
import { formatTicketMoney } from '../lib/ticketMoney.js';
import { useRouteWait } from '../lib/routeLoading.jsx';
import { useRouteResult, useRouteSignIn } from '../lib/routeResult.js';

const COMPLETE = new Set(ORDER_COMPLETE_STATUSES);
const TERMINAL = new Set(['failed', 'expired', 'cancelled']);

export default function TicketStatus() {
  const { text, language } = usePublicLanguage();
  useDocumentTitle(text('Order status', 'Estado del pedido'));
  const { user } = useAuth();
  const { eventConfig } = useEventConfig();
  const [search] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [resumeError, setResumeError] = useState(null); // [English, Spanish]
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
  useRouteSignIn(!demo && Boolean(user) && !user.emailVerified, text('A verified email is required to view an order. Sign in with an emailed code.', 'Necesitas un correo verificado para ver un pedido. Inicia sesión con un código enviado por correo.'));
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
    setResumeError(null);
    const uid = user.uid;
    try {
      const result = await withTimeLimit((signal) => ticketingRequest('ticketingCheckout', { user, body, signal }));
      if (uidRef.current !== uid) return;
      rememberCheckoutAttempt(uid, { requestId: body.requestId, orderId: result.orderId });
      if (result.checkoutUrl) {
        const url = safeCheckoutUrl(result.checkoutUrl);
        if (!url) throw new TicketingRequestError('payment-link', 'The payment link could not be verified. Contact the organizers.');
        window.location.assign(url);
      } else navigate(`/tickets/status?orderId=${encodeURIComponent(result.orderId)}`, { replace: true });
      setRefresh((value) => value + 1);
    } catch (err) {
      // Only the time limit ends this request.
      const reason = err?.name === 'AbortError' ? new TicketingRequestError('network', NO_ANSWER) : err;
      if (uidRef.current === uid) setResumeError(refusalWords(reason));
    } finally {
      resumeRef.current = false;
      if (uidRef.current === uid) setResuming(false);
    }
  }, [user, requestId, order?.orderId, navigate]);

  const heading = <h1 className="font-heading text-h1 font-semibold">{text('Order status', 'Estado del pedido')}</h1>;
  if (demo) return <article className="space-y-md">{heading}<p>{text('This event demo does not create orders or take payments.', 'Esta demostración no crea pedidos ni acepta pagos.')}</p></article>;
  if (!user) return <article className="space-y-md">{heading}<h2 className="font-heading text-h2">{text('Sign in to view your order', 'Inicia sesión para ver tu pedido')}</h2><p>{text('Use the purchaser’s verified email. Your order number and return link do not give other people access to your order.', 'Usa el correo verificado de quien hizo la compra. Tu número de pedido y el enlace de regreso no dan a otras personas acceso a tu pedido.')}</p><SignInPanel /></article>;
  if (!user.emailVerified) return <article className="space-y-md">{heading}<p>{text('A verified email is required to view an order. Sign in with an emailed code.', 'Necesitas un correo verificado para ver un pedido. Inicia sesión con un código enviado por correo.')}</p><Link to="/signin" className={secondaryActionClass}>{text('Open sign-in', 'Ir a iniciar sesión')}</Link></article>;
  if (!(orderId || requestId)) return <article className="space-y-md">{heading}<p>{text('Open the order link from your confirmation, or view tickets assigned to your account.', 'Abre el enlace del pedido en tu confirmación o consulta las entradas asignadas a tu cuenta.')}</p><Link to="/tickets/mine" className={secondaryActionClass}>{text('View your tickets', 'Ver tus entradas')}</Link></article>;

  function startAnother() {
    forgetCheckoutAttempt(user.uid);
    navigate('/tickets');
  }

  // Stripe returns a buyer with this flag only after a finished checkout. An
  // order that still reads open or unpaid is then an old read: say that the
  // payment is being confirmed, and do not offer the same checkout again.
  const confirming = search.get('completed') === '1' && order?.status === 'pending' &&
    (Boolean(order.checkoutUrl) || order.paymentStatus === 'unpaid');
  const paymentStatus = confirming ? 'pending' : order?.paymentStatus;
  const checkoutUrl = confirming ? null : safeCheckoutUrl(order?.checkoutUrl);
  const canRecoverCheckout = order?.canRecoverCheckout === true;
  const hasCheckoutAction = Boolean(checkoutUrl) || canRecoverCheckout;
  const newOrders = !registrationClosed(eventConfig, new Date());
  const failedClosedCheckout = paymentStatus === 'failed' && !hasCheckoutAction;
  return (
    <article className="ticket-print-page min-w-0 space-y-lg text-body text-text-primary">
      {heading}
      {error ? <div className="space-y-sm no-print"><p role="alert" className="text-danger">{text(...refusalWords(error))}</p><button type="button" className={secondaryActionClass} onClick={() => setRefresh((value) => value + 1)}>{text('Retry order status', 'Volver a consultar el pedido')}</button>{error.status === 404 && isCheckoutRequest ? <><p>{text('No order is recorded for this saved request. If you recently submitted it, let the original request finish and check again before choosing tickets.', 'No hay ningún pedido registrado para esta solicitud guardada. Si la enviaste hace poco, espera a que termine y vuelve a comprobarlo antes de elegir entradas.')}</p><button type="button" className={secondaryActionClass} onClick={startAnother}>{text('Return to ticket selection', 'Volver a elegir entradas')}</button></> : null}</div> : null}
      {stalled || (!order && !error) ? <LoadingStateView pageLoad label={text('Loading your order…', 'Cargando tu pedido…')} rows={0}
        stage={stage} clock={clock} recover recoveryMessage={text('We don’t know your order status yet.', 'Todavía no sabemos el estado de tu pedido.')}
        retryLabel={text('Check again', 'Comprobar de nuevo')} onRetry={checkAgain} /> : null}
      <section aria-label={text('Order status content', 'Contenido del estado del pedido')} aria-busy={!stalled && (busy || (!order && !error))} className="space-y-lg">
      {order && !stalled ? <>
        <section className="space-y-sm" aria-labelledby="payment-status-heading">
          <SectionHead title={complete ? text('Your order is confirmed', 'Tu pedido está confirmado') : needsReview ? text('Your order needs organizer review', 'Los organizadores deben revisar tu pedido') : refunded ? text('Your order has been refunded', 'Tu pedido fue reembolsado') : paymentFailed ? text('Your bank payment did not go through', 'Tu pago bancario no se completó') : terminal ? text('This order is closed', 'Este pedido está cerrado') : settling ? text('Your bank payment is processing', 'Tu pago bancario está en proceso') : text('We are confirming your order', 'Estamos confirmando tu pedido')} id="payment-status-heading" />
          <p role="status">{complete ? text('Your admission records have been issued. Each attendee can claim their own ticket with their verified email.', 'Tus entradas ya se emitieron. Cada asistente puede reclamar su entrada con su correo verificado.') : needsReview ? text('The organizers are reviewing a payment or admission exception. Contact them before attempting another payment.', 'Los organizadores están revisando un problema con el pago o con las entradas. Comunícate con ellos antes de intentar otro pago.') : paymentFailed ? text(`Your bank did not complete the payment, so no tickets were issued and the seats held for this order were released. ${newOrders ? 'Place a new order to pay again.' : 'Registration has closed, so contact the organizers.'}`, `Tu banco no completó el pago, así que no se emitieron entradas y se liberaron los lugares reservados para este pedido. ${newOrders ? 'Haz un pedido nuevo para volver a pagar.' : 'La inscripción cerró, así que comunícate con los organizadores.'}`) : settling ? text('A bank payment can take up to four business days to clear. Your seats are held, and we email you when your tickets are issued.', 'Un pago bancario puede tardar hasta cuatro días hábiles en completarse. Tus lugares están reservados y te enviaremos un correo cuando se emitan tus entradas.') : refunded || terminal ? text('Check each ticket below for its current admission status. A cancelled ticket does not by itself mean money was refunded.', 'Consulta abajo el estado actual de cada entrada. Una entrada cancelada no significa por sí sola que se haya devuelto el dinero.') : text('Payment is not yet confirmed. You do not have new admission from this order until confirmation finishes.', 'El pago todavía no está confirmado. Este pedido no te da entradas nuevas hasta que termine la confirmación.')}</p>
          <dl className="grid min-w-0 gap-sm sm:grid-cols-2">
            <div><dt className="font-semibold">{text('Order reference', 'Número de pedido')}</dt><dd className="wrap-anywhere font-data">{order.orderId}</dd></div>
            <div><dt className="font-semibold">{text('Payment', 'Pago')}</dt><dd>{order.status === 'free' ? text('No payment required', 'No requiere pago') : paymentStateWords(paymentStatus, text)}</dd></div>
            <div><dt className="font-semibold">{text('Order total', 'Total del pedido')}</dt><dd className="font-data tabular-nums">{formatTicketMoney(order.totalAmount, order.currency)}</dd></div>
            <div><dt className="font-semibold">{text('Refund', 'Reembolso')}</dt><dd>{refundStateWords(order.refundStatus || 'none', text)}{order.refundedAmount > 0 ? ` — ${formatTicketMoney(order.refundedAmount, order.currency)}` : ''}</dd></div>
          </dl>
          {order.refundStatus && order.refundStatus !== 'none' ? <p>{text('A refund status describes the payment. Each ticket below shows whether it still grants admission.', 'El estado del reembolso se refiere al pago. Cada entrada de abajo muestra si todavía permite entrar al evento.')}</p> : null}
          {!complete && !terminal && !needsReview && !refunded ? <div className="space-y-sm no-print">
            {paymentStatus === 'failed' && checkoutUrl ? <p>{text('Your latest payment attempt failed. The existing checkout can still accept a new payment attempt. Use the same checkout to try again.', 'Tu último intento de pago falló. La página de pago actual todavía acepta otro intento. Usa la misma página para intentarlo de nuevo.')}</p> : null}
            {failedClosedCheckout ? <p>{text('Your latest payment attempt failed. Contact the organizers before trying to pay again.', 'Tu último intento de pago falló. Comunícate con los organizadores antes de volver a pagar.')}</p> : null}
            {settling ? null : <p>{text('Closing Stripe or returning here does not cancel its payment session. If you have already paid, allow confirmation to finish. Do not submit another payment to speed it up.', 'Cerrar Stripe o volver aquí no cancela la sesión de pago. Si ya pagaste, espera a que termine la confirmación. No hagas otro pago para acelerarla.')}</p>}
            {hasCheckoutAction && order.expiresAt ? <p>{text('Checkout expires', 'La página de pago vence:')} {formatTicketTime(order.expiresAt, eventConfig.timezone, language)}.</p> : null}
            <div className="flex flex-wrap gap-sm">
              {checkoutUrl ? <a href={checkoutUrl} rel="noreferrer" className={primaryActionClass}>{text('Continue your existing Stripe checkout', 'Continuar tu pago en Stripe')}</a> : canRecoverCheckout ? <button type="button" className={primaryActionClass} aria-busy={resuming} aria-disabled={resuming} onClick={resume}>{resuming ? text('Recovering checkout…', 'Recuperando el pago…') : text('Recover existing checkout', 'Recuperar el pago actual')}</button> : null}
              <button type="button" className={secondaryActionClass} aria-busy={busy} aria-disabled={busy} onClick={() => { if (!busy) setRefresh((value) => value + 1); }}>{busy ? text('Checking payment…', 'Comprobando el pago…') : text('Check payment status', 'Comprobar el estado del pago')}</button>
            </div>
            {resumeError ? <p role="alert" className="text-danger">{text(...resumeError)}</p> : null}
          </div> : null}
        </section>
        {order.lines?.length ? <section className="space-y-sm no-print"><h2 className="font-heading text-h2">{text('Order details', 'Detalles del pedido')}</h2><ul className="space-y-xs">{order.lines.map((line) => <li key={line.ticketTypeId} className="flex flex-wrap justify-between gap-sm border-b-hairline border-rule-hairline pb-xs"><span>{line.name} × {line.quantity}</span><span className="font-data tabular-nums">{formatTicketMoney(line.lineAmount ?? line.unitAmount * line.quantity, order.currency)}</span></li>)}{(order.addOnLines || []).map((line) => <li key={`addon-${line.addOnId}`} className="flex flex-wrap justify-between gap-sm border-b-hairline border-rule-hairline pb-xs"><span>{line.name} × {line.quantity}</span><span className="font-data tabular-nums">{formatTicketMoney(line.lineAmount, order.currency)}</span></li>)}</ul></section> : null}
        {showTickets && order.tickets?.length ? <TicketDocuments tickets={order.tickets.map((ticket) => ({ ...ticket, orderId: order.orderId }))} eventName={eventConfig.name} timezone={eventConfig.timezone} days={eventConfig.days} over={registrationEnded(eventConfig, new Date())} /> : null}
        <section className="space-y-sm no-print">
          <p>{text('Stripe’s payment receipt and this event’s ticket confirmation serve different purposes. Contact the organizers about ticket assignments, cancellations, or refund policy.', 'El recibo de pago de Stripe y la confirmación de entradas de este evento son documentos distintos. Comunícate con los organizadores sobre la asignación de entradas, las cancelaciones o los reembolsos.')}</p>
          <Link to="/tickets/mine" className={secondaryActionClass}>{text('View tickets assigned to you', 'Ver las entradas asignadas a ti')}</Link>
          {complete || terminal || refunded ? newOrders && (
            <button type="button" className={secondaryActionClass} onClick={startAnother}>{text('Choose tickets for a new order', 'Elegir entradas para un pedido nuevo')}</button>
          ) : !needsReview && !failedClosedCheckout && (
            <p>{hasCheckoutAction ? text('Finish this checkout or wait for its confirmed expiry before starting another order.', 'Termina este pago o espera a que se confirme su vencimiento antes de empezar otro pedido.') : text('Wait for this order to be confirmed before starting another order.', 'Espera a que se confirme este pedido antes de empezar otro.')} {text('Contact the organizers if it remains unresolved.', 'Comunícate con los organizadores si no se resuelve.')}</p>
          )}
        </section>
      </> : null}
      </section>
      {/* Not under the first wait: the order would push it down the page. */}
      {order || error || stalled ? <p className="no-print"><Link to="/ticket/claim" className="underline">{text('Claim a ticket with your attendee email', 'Reclama una entrada con tu correo de asistente')}</Link></p> : null}
    </article>
  );
}

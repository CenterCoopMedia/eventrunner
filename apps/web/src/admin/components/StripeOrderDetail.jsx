import HelpTooltip from './HelpTooltip.jsx';
import { plannerMessage } from '../plannerErrors.js';
import AdminIconControl from './AdminIconControl.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import ExternalLink from '../../components/ExternalLink.jsx';
import { Checkbox } from '../../components/forms/Choice.jsx';
import { addOnLabel, checkInText, formatTicketTime, safeStripeDashboardUrl, disputeStatusLabel, paymentStatusLabel, refundLabel, refundStateLabel, ticketStatusLabel, validOnText } from '../../lib/ticketingDetails.js';
import { formatTicketMoney } from '../../lib/ticketMoney.js';
import { AdminLoadingState, StatusBadge } from './adminChrome.jsx';
import { Notice, Panel, secondaryButtonClass, dangerButtonClass, linkButtonClass, TextAreaField, TextField, SelectField } from './formControls.jsx';
import SendAgain from './SendAgain.jsx';
import TicketingConfirmation from './TicketingConfirmation.jsx';
import { TicketingTable, TicketingHead, cellClass, dataCellClass } from './StripeTicketList.jsx';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';

const ATTENDEE_KEYS = ['email', 'firstName', 'lastName'];
const ATTENDEE_LABELS = { firstName: 'Corrected first name', lastName: 'Corrected last name', email: 'Corrected attendee email' };

function attendeeOf(ticket) {
  return { firstName: ticket?.firstName || '', lastName: ticket?.lastName || '', email: ticket?.email || '' };
}

const CONFIRMED_ACTIONS = new Set(['cancelTickets', 'allocateRefund', 'releaseHold', 'resend']);

function confirmationOutcome(result, unconfirmed, waiting = false) {
  const review = 'Retrying keeps this request. Review the email log before another send.';
  if (result?.skipped) {
    const reason = {
      'not-confirmed': 'The order’s payment is not confirmed.',
      'no-valid-tickets': 'This order has no valid admission tickets.',
      'read-only-demo': 'This historical demo is read-only.',
    }[result.skipped] || 'The server skipped this request. Review the order and email log before trying again.';
    return { tone: 'caution', message: `No confirmation messages were sent. ${reason} Retrying keeps this request.`, unconfirmed };
  }
  const sent = result?.sent;
  const failed = result?.failed;
  if (!Number.isSafeInteger(sent) || sent < 0 || !Number.isSafeInteger(failed) || failed < 0) {
    return { tone: 'caution', message: `The confirmation response did not confirm delivery. ${review}`, unconfirmed: true };
  }
  const sentMessage = `${sent} confirmation ${sent === 1 ? 'message' : 'messages'} sent.`;
  const pending = Number.isSafeInteger(result?.pending) ? result.pending : 0;
  if (pending > 0) {
    return { tone: 'caution', message: `${sentMessage} ${pending} ${pending === 1 ? 'message is' : 'messages are'} not confirmed yet; another request may still be sending ${pending === 1 ? 'it' : 'them'}. ${review}`, unconfirmed: true, waiting: true };
  }
  if (failed > 0) {
    return { tone: 'caution', message: `${sentMessage} ${failed} ${failed === 1 ? 'message' : 'messages'} failed or could not be confirmed. ${review}`, unconfirmed: true };
  }
  // The backend claims each recipient before delivery. Replayed claims also
  // cover failed or uncertain sends, so neither alreadySent nor a positive
  // retry count proves that every earlier recipient was sent its message.
  // Unconfirmed only because another request was still sending: once that
  // request reports nothing pending and nothing failed, the round is done.
  if (result.alreadySent && waiting) {
    return { tone: 'ok', message: 'Another request finished sending these confirmations. Stripe’s payment receipt is separate.', complete: true };
  }
  if (result.alreadySent) {
    return { tone: 'caution', message: `This request is already recorded. No messages were sent again. Delivery is still unconfirmed. ${review}`, unconfirmed: true };
  }
  if (sent === 0) {
    return { tone: 'caution', message: 'No confirmation messages were sent. Review the order’s recipients and email log before trying again. Retrying keeps this request.', unconfirmed };
  }
  if (unconfirmed) {
    return { tone: 'caution', message: `${sentMessage} Earlier delivery results are still unconfirmed. ${review}`, unconfirmed: true };
  }
  return { tone: 'ok', message: `${sentMessage} Stripe’s payment receipt is separate.`, complete: true };
}

// Keyed by the action names functions/src/ticketing writes to the audit log.
const AUDIT_LABELS = {
  'tickets-cancelled': 'Tickets canceled',
  'refund-allocated': 'Refund recorded',
  'attendee-corrected': 'Attendee updated',
  'reconciliation-requested': 'Payment checked',
  'checked-in': 'Attendee checked in',
  'admitted-wrong-day': 'Admitted on the wrong day',
  'check-in-corrected': 'Check-in corrected',
  'confirmation-sent': 'Confirmation sent',
  'confirmation-needs-attention': 'Confirmation needs attention',
  'cancellation-notice-sent': 'Cancellation email sent',
  'cancellation-notice-needs-attention': 'Cancellation email needs attention',
  'payment-notice-sent': 'Bank payment email sent',
  'payment-notice-needs-attention': 'Bank payment email needs attention',
  'hold-released': 'Held seats released',
  comp: 'Complimentary tickets issued',
  order_reserved: 'Order placed',
  free_order: 'Free order placed',
};

const NOTICE_OUTCOMES = Object.freeze({
  sent: { tone: 'ok', message: (to) => `The email to ${to} was sent.` },
  refused: { tone: 'error', message: (to) => `The email to ${to} was refused again. Check the address, or tell them another way.` },
  unknown: { tone: 'caution', message: (to) => `The email to ${to} may not have arrived. Ask them before you send it again.` },
});

export default function StripeOrderDetail({ call, orderId, isOperator, timezone, days, onChanged, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState([]);
  // Add-ons to remove while their tickets keep admission, as `${ticketId}/${addOnId}`.
  const [selectedAddOns, setSelectedAddOns] = useState([]);
  const [confirm, setConfirm] = useState(null);
  const [reason, setReason] = useState('');
  const [edit, setEdit] = useState(null);
  // The attendee as the correction form opened it.
  const opened = useEditConflict();
  const [refundId, setRefundId] = useState('');
  const [preserveAdmission, setPreserveAdmission] = useState(false);
  const busyRef = useRef(false);
  const resendRef = useRef(null);
  const headingRef = useRef(null);
  const cancellationHelpId = useId();
  useEffect(() => { headingRef.current?.focus(); }, []);
  useEffect(() => {
    let active = true;
    setError('');
    call('ticketingCommerceAdmin', { action: 'order', orderId }).then((result) => { if (active) setData(result); }).catch((err) => { if (active) setError(plannerMessage(err.message)); });
    return () => { active = false; };
  }, [call, orderId, refresh]);
  const order = data?.order;
  const tickets = data?.tickets || [];
  const showDays = tickets.some((ticket) => ticket.dayIds);
  const selectedTickets = tickets.filter((ticket) => selected.includes(ticket.externalId || ticket.id));
  // Who a failed email in the audit trail was for: the ticket holder, or the buyer.
  const noticeReader = (entry) => (entry.resend.kind === 'cancellation'
    ? tickets.find((ticket) => (ticket.externalId || ticket.id) === entry.ticketIds[0])?.email
    : null) || order.purchaserEmail;
  const failedNotices = (data?.audit ?? []).filter((entry) => entry.resend).length;
  const dashboardUrl = safeStripeDashboardUrl(data?.stripeDashboardUrl);
  const refunds = order?.refunds || data?.refunds || [];
  const selectedRefund = refunds.find((refund) => refund.id === refundId);
  // A ticket losing admission takes its add-ons with it, so its own picks are not sent.
  // A refund that keeps every ticket valid removes no ticket, so all picks are sent.
  const removedTicketIds = confirm !== 'cancel' && preserveAdmission ? [] : selected;
  const addOnPicks = selectedAddOns.map((key) => {
    const [ticketId, addOnId] = key.split('/');
    const ticket = tickets.find((candidate) => (candidate.externalId || candidate.id) === ticketId);
    return { ticketId, addOnId, ticket, addOn: ticket?.addOns?.find((candidate) => candidate.id === addOnId) };
  }).filter((pick) => pick.addOn && !removedTicketIds.includes(pick.ticketId));
  const addOnRequest = addOnPicks.length ? { addOns: addOnPicks.map(({ ticketId, addOnId }) => ({ ticketId, addOnId })) } : {};
  const clearSelection = () => { setSelected([]); setSelectedAddOns([]); };

  async function run(body, message) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice(null);
    const resend = body.action === 'resend' ? resendRef.current : null;
    // These actions confirm the order as this view shows it (#1790): one
    // that changed since is refused, and the view reloads it.
    const request = CONFIRMED_ACTIONS.has(body.action) ? { ...body, expectedVersion: data?.confirmationVersion } : body;
    try {
      const result = await call('ticketingCommerceAdmin', request);
      if (result.order && result.tickets) setData(result);
      else setRefresh((value) => value + 1);
      if (resend) {
        const outcome = confirmationOutcome(result, resend.unconfirmed, resend.waiting === true);
        // Waiting holds only while nothing but a pending send left it unconfirmed.
        resend.waiting = outcome.waiting === true && (!resend.unconfirmed || resend.waiting === true);
        resend.unconfirmed = outcome.unconfirmed === true;
        // A completed round moves the next press to the next round here, so
        // it never waits on the order read that follows.
        if (outcome.complete && resendRef.current === resend) {
          resendRef.current = { orderId: resend.orderId, resendsSeen: resend.resendsSeen + 1, unconfirmed: false, completed: true };
        }
        setNotice(outcome);
      } else setNotice({ tone: 'ok', message });
      setConfirm(null);
      setEdit(null);
      setReason('');
      clearSelection();
      onChanged();
    } catch (err) {
      // The order is read again so the notice can show their version.
      if (body.action === 'updateAttendee' && opened.capture(err)) {
        opened.readLatest(() => call('ticketingCommerceAdmin', { action: 'order', orderId }).then((result) => {
          setData(result);
          return (result.tickets || []).find((ticket) => (ticket.externalId || ticket.id) === body.ticketId) ?? null;
        }));
        return;
      }
      if (resend) {
        resend.unconfirmed = true;
        resend.waiting = false;
        setNotice({ tone: 'caution', message: 'Delivery is unconfirmed. Retrying keeps this request. Review the email log before another send.' });
      }
      setError(plannerMessage(err.message));
    }
    finally { busyRef.current = false; setBusy(false); }
  }

  /** Send one failed email of the audit trail again. */
  async function sendNoticeAgain(entry, to, confirmed) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice(null);
    try {
      const { outcome, ...current } = await call('ticketingCommerceAdmin', { action: 'resendNotice', orderId, noticeId: entry.id, seenRound: entry.resend.round, confirmed, expectedVersion: data?.confirmationVersion });
      setData(current);
      setNotice({ tone: NOTICE_OUTCOMES[outcome].tone, message: NOTICE_OUTCOMES[outcome].message(to) });
      onChanged();
    } catch (err) {
      // As the result: the read that follows clears `error`.
      setNotice({ tone: 'error', message: plannerMessage(err.message) });
      setRefresh((value) => value + 1);
    } finally {
      busyRef.current = false;
      setBusy(false);
      headingRef.current?.focus();
    }
  }

  function closeConfirmation() { setConfirm(null); setEdit(null); setReason(''); setError(''); opened.adopt(null); }
  async function reviewCancellation() {
    if (busyRef.current) return;
    if (!selected.length && !addOnPicks.length) { setError('Select the tickets or add-ons you want to cancel.'); return; }
    setReason(''); setError(''); setNotice(null);
    if (isOperator) { setConfirm('cancel'); return; }
    busyRef.current = true;
    setBusy(true);
    try {
      const current = await call('ticketingCommerceAdmin', { action: 'order', orderId });
      const open = (id) => current.tickets?.some((ticket) => (ticket.externalId || ticket.id) === id && !ticket.checkedInAt);
      const eligibleIds = selected.filter(open);
      const eligibleAddOns = selectedAddOns.filter((key) => open(key.split('/')[0]));
      setData(current);
      setSelected(eligibleIds);
      setSelectedAddOns(eligibleAddOns);
      if (!eligibleIds.length && !eligibleAddOns.length) {
        setError('The selected tickets are already checked in or no longer available. An operator must review their cancellation.');
        return;
      }
      if (eligibleIds.length !== selected.length || eligibleAddOns.length !== selectedAddOns.length) setNotice({ tone: 'caution', message: 'Checked-in or unavailable tickets were removed from the selection. An operator must cancel checked-in tickets.' });
      setConfirm('cancel');
    } catch (err) { setError(plannerMessage(err.message)); }
    finally { busyRef.current = false; setBusy(false); }
  }
  function performConfirmed() {
    if (!reason.trim()) { setError('Enter a reason for this change.'); return; }
    if (confirm === 'cancel') {
      if ((!selected.length && !addOnPicks.length) || selectedTickets.length !== selected.length || (!isOperator && [...selectedTickets, ...addOnPicks.map((pick) => pick.ticket)].some((ticket) => ticket.checkedInAt))) {
        setConfirm(null);
        setError('The ticket selection changed. Review the current tickets before cancelling.');
        return;
      }
      run({ action: 'cancelTickets', orderId, ticketIds: selected, ...addOnRequest, reason: reason.trim(), confirmed: true }, `${!addOnPicks.length ? 'Selected tickets' : selected.length ? 'Selected tickets and add-ons' : 'Selected add-ons'} cancelled. No money was refunded and no seats were restocked.`);
    } else if (confirm === 'refund') {
      if (!selectedRefund) { setError('Choose the refund being allocated.'); return; }
      if (!preserveAdmission && !selected.length) { setError('Select affected tickets or choose to keep every ticket valid.'); return; }
      run({ action: 'allocateRefund', orderId, refundId, ticketIds: preserveAdmission ? [] : selected, ...addOnRequest, preserveAdmission, reason: reason.trim(), confirmed: true }, preserveAdmission ? 'Refund allocation recorded. Admission remains valid.' : 'Refund allocated to the selected tickets. Their admission has been removed.');
    } else if (confirm === 'release') {
      run({ action: 'releaseHold', orderId, reason: reason.trim(), confirmed: true }, 'Seats released. They are on sale again, and the buyer can place a new order.');
    } else if (confirm === 'edit') {
      if (!edit.firstName.trim() || !edit.lastName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(edit.email.trim())) { setError('Enter the attendee’s name and a valid email.'); return; }
      run({ action: 'updateAttendee', ticketId: edit.ticketId, firstName: edit.firstName.trim(), lastName: edit.lastName.trim(), email: edit.email.trim(), reason: reason.trim(), expected: opened.expected(ATTENDEE_KEYS) }, 'Attendee details corrected. Payment ownership is unchanged.');
    }
  }

  const addOnSummary = addOnPicks.length ? <><p>These add-ons will be removed. Their tickets keep admission.</p><ul className="space-y-xs">{addOnPicks.map((pick) => <li key={`${pick.ticketId}/${pick.addOnId}`} className="wrap-anywhere"><span className="font-semibold">{pick.addOn.name}</span> — {pick.ticket.firstName} {pick.ticket.lastName}</li>)}</ul></> : null;
  const selectedSummary = <ul className="space-y-xs">{selectedTickets.map((ticket) => <li key={ticket.externalId || ticket.id} className="wrap-anywhere"><span className="font-semibold">{ticket.firstName} {ticket.lastName}</span> — <span className="font-admin-data">{ticket.email || 'No email'}</span>{ticket.checkedInAt ? ' — already checked in' : ''}</li>)}</ul>;
  return <Panel help="Review the purchaser, payment and tickets in this order." title="Order details" actions={<AdminIconControl label="Close order details" icon="close" className={secondaryButtonClass} onClick={onClose} />}>
    <div className="flex items-center gap-2xs"><h3 ref={headingRef} tabIndex={-1} className="mb-sm wrap-anywhere font-admin-data text-admin-base font-bold">{order?.purchaserEmail || order?.purchaser?.email || 'Order'}</h3><HelpTooltip label={order?.purchaserEmail || order?.purchaser?.email || "Order"}>Review the purchaser and payment details for this order.</HelpTooltip></div>
    {!order && !error ? <AdminLoadingState label="Loading order details…" /> : null}
    {error && !confirm ? <Notice tone="error" message={error} /> : null}
    {notice && confirm !== 'cancel' ? <Notice tone={notice.tone} message={notice.message} /> : null}
    {order ? <div className="space-y-md">
      <dl className="grid min-w-0 gap-md sm:grid-cols-2 lg:grid-cols-3">
        <div><dt className="text-admin-base font-semibold">Purchaser</dt><dd className="wrap-anywhere font-admin-data text-admin-sm">{order.purchaserEmail || order.purchaser?.email}</dd></div>
        <div><dt className="text-admin-base font-semibold">Payment</dt><dd><StatusBadge>{paymentStatusLabel(order.paymentStatus)}</StatusBadge></dd></div>
        <div><dt className="text-admin-base font-semibold">Original total</dt><dd className="font-admin-data text-admin-sm">{formatTicketMoney(order.totalAmount, order.currency)}</dd></div>
        {order.addOnLines?.length ? <div><dt className="text-admin-base font-semibold">Add-ons</dt><dd className="font-admin-data text-admin-sm"><ul>{order.addOnLines.map((line) => <li key={line.addOnId}>{line.quantity} × {line.name}: {formatTicketMoney(line.lineAmount, order.currency)}</li>)}</ul></dd></div> : null}
        {order.promo ? <div><dt className="text-admin-base font-semibold">Promo code</dt><dd className="font-admin-data text-admin-sm">{order.promo.code}: {formatTicketMoney(order.promo.discountAmount, order.currency)} off</dd></div> : null}
        <div><dt className="text-admin-base font-semibold">Refund state</dt><dd>{refundStateLabel(order.refundStatus || 'none')}</dd></div>
        <div><dt className="text-admin-base font-semibold">Refunded amount</dt><dd className="font-admin-data text-admin-sm">{formatTicketMoney(order.refundedAmount || 0, order.currency)}</dd></div>
        <div><dt className="text-admin-base font-semibold">Created</dt><dd className="font-admin-data text-admin-sm">{formatTicketTime(order.createdAt, timezone)}</dd></div>
      </dl>
      {failedNotices ? <Notice tone="caution" message={`${failedNotices === 1 ? 'An email' : `${failedNotices} emails`} about this order may not have arrived. See the audit trail below to send ${failedNotices === 1 ? 'it' : 'them'} again.`} /> : null}
      {order.reconciliationException ? <Notice tone="caution" message="This payment needs review. Check it in Stripe before changing admission." /> : null}
      <div className="flex flex-wrap gap-sm">
        <AdminIconControl label="Refresh order" icon="refresh" className={secondaryButtonClass} aria-busy={busy} disabled={busy} onClick={() => run({ action: 'reconcile', orderId }, 'Order updated.')} />
        <button type="button" className={secondaryButtonClass} aria-busy={busy} aria-disabled={busy} onClick={() => {
          if (busyRef.current) return;
          const last = resendRef.current;
          if (!last || last.orderId !== orderId || last.completed) {
            // After a completed round, a later round shown by the order wins.
            const shown = order.confirmationResends ?? 0;
            const resendsSeen = last?.completed && last.orderId === orderId ? Math.max(last.resendsSeen, shown) : shown;
            resendRef.current = { orderId, resendsSeen, unconfirmed: false };
          }
          run({ action: 'resend', orderId, resendsSeen: resendRef.current.resendsSeen });
        }}>Resend ticket confirmation</button>
        {dashboardUrl ? <ExternalLink href={dashboardUrl} className={secondaryButtonClass}>Open this payment in Stripe Dashboard</ExternalLink> : null}
        {isOperator && order.status === 'exception' && order.inventoryState === 'held' && order.paymentStatus !== 'succeeded' ? (
          <button type="button" className={dangerButtonClass} aria-busy={busy} aria-disabled={busy} onClick={() => { setReason(''); setError(''); setConfirm('release'); }}>Release the held seats</button>
        ) : null}
      </div>
      <p className="text-admin-sm text-admin-ink-secondary">Refund money through the authorized organizer’s Stripe Dashboard. Cancelling a ticket here removes admission without refunding the purchaser. Neither action returns sold seats to inventory. Payment amounts remain the original historical record.</p>
      <section className="space-y-sm" aria-label="Order admission tickets">
        <div className="flex items-center gap-2xs"><h3 className="text-admin-lg font-bold">Individual tickets</h3><HelpTooltip label="Individual tickets">Review each attendee’s admission and make ticket changes from here.</HelpTooltip></div>
        <div className="flex flex-wrap items-center gap-sm">
          <p role="status" className="text-admin-sm">{selected.length || addOnPicks.length ? [selected.length ? `${selected.length} tickets selected` : '', addOnPicks.length ? `${addOnPicks.length} add-ons selected` : ''].filter(Boolean).join(', ') : 'No tickets selected'}</p>
          <button type="button" className={secondaryButtonClass} disabled={busy} onClick={clearSelection}>Clear selection</button>
          <button type="button" className={dangerButtonClass} aria-busy={busy} aria-disabled={(!selected.length && !addOnPicks.length) || busy} onClick={reviewCancellation}>Review ticket cancellation</button>
        </div>
        {!isOperator && tickets.some((ticket) => ticket.checkedInAt) ? <p id={cancellationHelpId} className="text-admin-sm text-admin-ink-secondary">An operator must cancel a checked-in ticket.</p> : null}
        {tickets.length ? <TicketingTable label="Individual tickets on this order" wide={showDays}><thead><tr>{['Select', 'Attendee', 'Email', ...(showDays ? ['Valid on'] : []), 'Admission', 'Add-ons', 'Claim', 'Check-in', 'Correction'].map((column) => <TicketingHead key={column}>{column}</TicketingHead>)}</tr></thead>
          <tbody>{tickets.map((ticket) => {
            const id = ticket.externalId || ticket.id;
            const requiresOperator = !isOperator && Boolean(ticket.checkedInAt);
            return <tr key={id} className="border-b-admin-hairline border-admin-rule-hairline last:border-b-0">
              <td className={cellClass}><Checkbox data-help-skip="The accessible label names the attendee ticket being selected." tone="admin" label={<span className="sr-only">Select {ticket.firstName} {ticket.lastName}</span>} disabled={busy || requiresOperator} aria-describedby={requiresOperator ? cancellationHelpId : undefined} checked={selected.includes(id)} onChange={(event) => {
                if (busyRef.current || requiresOperator) return;
                setSelected((previous) => event.target.checked ? [...previous, id] : previous.filter((selectedId) => selectedId !== id));
              }} /></td>

              <td className={cellClass}>{ticket.firstName} {ticket.lastName}</td>
              <td className={dataCellClass}>{ticket.email}</td>
              {showDays ? <td className={cellClass}>{validOnText(ticket.dayIds, days)}</td> : null}
              <td className={cellClass}><StatusBadge tone={ticket.status === 'valid' ? 'ok' : 'caution'}>{ticketStatusLabel(ticket.status)}</StatusBadge></td>
              <td className={cellClass}>{ticket.addOns?.length ? <ul className="space-y-3xs">{ticket.addOns.map((addOn) => {
                const key = `${id}/${addOn.id}`;
                return <li key={addOn.id}>{addOn.status !== 'refunded' && !removedTicketIds.includes(id) ? <Checkbox data-help-skip="The label names the add-on selected for a refund or cancellation." tone="admin" label={addOnLabel(addOn)} disabled={busy || requiresOperator} aria-describedby={requiresOperator ? cancellationHelpId : undefined} checked={selectedAddOns.includes(key)} onChange={(event) => {
                  if (busyRef.current || requiresOperator) return;
                  setSelectedAddOns((previous) => event.target.checked ? [...previous, key] : previous.filter((selectedKey) => selectedKey !== key));
                }} /> : addOnLabel(addOn)}</li>;
              })}</ul> : 'None'}</td>
              <td className={cellClass}>{ticket.claimedByUid ? 'Claimed' : 'Unclaimed'}</td>
              <td className={cellClass}>{checkInText(ticket, timezone)}</td>
              <td className={cellClass}><AdminIconControl label="Correct attendee" icon="edit" className={linkButtonClass} onClick={() => { setEdit({ ticketId: id, ...attendeeOf(ticket), claimed: Boolean(ticket.claimedByUid), checkedIn: Boolean(ticket.checkedInAt) }); opened.adopt(ticket); setReason(''); setError(''); setConfirm('edit'); }} /></td>
            </tr>;
          })}</tbody></TicketingTable> : <p className="text-admin-sm text-admin-ink-secondary">No admission tickets have been issued for this order.</p>}
      </section>
      {refunds.length ? <section className="space-y-sm">
        <div className="flex items-center gap-2xs"><h3 className="text-admin-lg font-bold">Refund history</h3><HelpTooltip label="Refund history">Review amounts returned to the purchaser and the tickets affected.</HelpTooltip></div>
        <ul className="space-y-xs">{refunds.map((refund) => <li key={refund.id} className="wrap-anywhere border-b-admin-hairline border-admin-rule-hairline pb-xs">{formatTicketMoney(refund.amount, refund.currency || order.currency)} — {refundLabel(refund.status)} — {formatTicketTime(refund.createdAt, timezone)}{refund.failureReason ? ` — ${refund.failureReason}` : ''}</li>)}</ul>
        {isOperator ? <>
          <p className="text-admin-sm text-admin-ink-secondary">An amount-only partial refund does not identify which attendee loses admission. Record the organizer’s decision using the ticket selection above, or explicitly retain every ticket. For a refund of add-ons only, select the add-ons above and keep every ticket valid.</p>
          <SelectField label="Refund to allocate" value={refundId} onChange={setRefundId} options={[{ value: '', label: 'Choose a refund' }, ...refunds.map((refund) => ({ value: refund.id, label: `${formatTicketMoney(refund.amount, refund.currency || order.currency)} · ${formatTicketTime(refund.createdAt, timezone)} · ${refundLabel(refund.status)}` }))]} />
          <Checkbox tone="admin" label="Keep every ticket valid" checked={preserveAdmission} onChange={(event) => setPreserveAdmission(event.target.checked)} />
          <button type="button" className={secondaryButtonClass} onClick={() => {
            if (!refundId || (!preserveAdmission && !selected.length)) { setError('Choose a refund and select affected tickets, or choose to keep every ticket valid.'); return; }
            setReason(''); setError(''); setConfirm('refund');
          }}>Review refund allocation</button>
        </> : null}
      </section> : null}
      {order.disputes?.length ? <section className="space-y-sm"><div className="flex items-center gap-2xs"><h3 className="text-admin-lg font-bold">Payment disputes</h3><HelpTooltip label="Payment disputes">Check whether the purchaser has challenged a card payment.</HelpTooltip></div><p className="text-admin-sm text-admin-ink-secondary">Review and respond in Stripe Dashboard. A dispute does not automatically change admission; check each ticket before deciding whether to cancel it.</p><ul className="space-y-xs">{order.disputes.map((dispute) => <li key={dispute.id} className="wrap-anywhere">{formatTicketMoney(dispute.amount, dispute.currency || order.currency)} — {disputeStatusLabel(dispute.status)}</li>)}</ul></section> : null}
      <section className="space-y-sm">
        <div className="flex items-center gap-2xs"><h3 className="text-admin-lg font-bold">Audit trail</h3><HelpTooltip label="Audit trail">Review who changed this order and the reasons they recorded.</HelpTooltip></div>
        {data.audit?.length ? <ol className="space-y-sm">{data.audit.map((entry) => <li key={entry.id} className="space-y-3xs border-b-admin-hairline border-admin-rule-hairline pb-sm"><p className="font-semibold">{AUDIT_LABELS[String(entry.action).replace(/^ticketing\./, '')] || 'Order updated'}</p><p className="wrap-anywhere font-admin-data text-admin-xs">{formatTicketTime(entry.at, timezone)} · {entry.actorEmail || 'Staff'}</p>{entry.reason ? <p className="wrap-anywhere text-admin-sm">{entry.reason}</p> : null}{entry.dayIds ? <p className="text-admin-sm text-admin-ink-secondary">Valid on {validOnText(entry.dayIds, days)}. Admitted for {validOnText([entry.day], days)}.</p> : null}{entry.ticketIds?.length ? <p className="wrap-anywhere font-admin-data text-admin-xs">{entry.ticketIds.length} tickets affected</p> : null}{entry.resend ? <SendAgain to={noticeReader(entry)} mayHaveArrived={entry.resend.mayHaveArrived} busy={busy} disabled={busy} onSend={(confirmed) => sendNoticeAgain(entry, noticeReader(entry), confirmed)} /> : null}</li>)}</ol> : <p className="text-admin-sm text-admin-ink-secondary">No staff actions have been recorded for this order.</p>}
      </section>
    </div> : null}
    {confirm ? <TicketingConfirmation title={confirm === 'cancel' ? 'Cancel the selected admission tickets?' : confirm === 'refund' ? 'Record this refund’s admission consequences?' : confirm === 'release' ? 'Release this order’s held seats?' : 'Correct attendee details'} confirmLabel={confirm === 'cancel' ? (selected.length ? `Cancel ${selected.length} admission tickets` : `Cancel ${addOnPicks.length} add-ons`) : confirm === 'refund' ? preserveAdmission ? 'Record refund with admission retained' : `Remove admission from ${selected.length} tickets` : confirm === 'release' ? 'Release the held seats' : 'Save attendee correction'} busyLabel={confirm === 'cancel' ? 'Cancelling the tickets…' : confirm === 'refund' ? 'Recording the refund…' : confirm === 'release' ? 'Releasing the seats…' : 'Saving the attendee correction…'} destructive={confirm === 'cancel' || confirm === 'release' || (confirm === 'refund' && !preserveAdmission)} error={error} busy={busy} onClose={closeConfirmation} onConfirm={performConfirmed}>
      {confirm === 'release' ? <>
        <p>Check in Stripe that this buyer has not paid. The seats go back on sale, the promo code gets its uses back, and the buyer can place a new order.</p>
        <p>If a payment arrives later, the order is marked for review so you can refund it.</p>
      </> : confirm === 'edit' ? <>
        <EditConflictNotice
          conflict={opened.conflict}
          read={opened.read}
          labels={ATTENDEE_LABELS}
          busy={busy}
          onSaveMine={() => { opened.overrule(opened.read.latest); performConfirmed(); }}
          onDiscardMine={() => { if (!opened.read.latest) return; setEdit((previous) => ({ ...previous, ...attendeeOf(opened.read.latest) })); opened.adopt(opened.read.latest); }}
        />
        <TextField data-help-skip="The label directly names the requested detail; no further explanation needed." label="Corrected first name" value={edit.firstName} maxLength={100} onChange={(value) => setEdit((previous) => ({ ...previous, firstName: value }))} />
        <TextField data-help-skip="The label directly names the requested detail; no further explanation needed." label="Corrected last name" value={edit.lastName} maxLength={100} onChange={(value) => setEdit((previous) => ({ ...previous, lastName: value }))} />
        {edit.claimed || edit.checkedIn ? <p className="text-admin-sm">Email: {edit.email}</p> : <TextField data-help-skip="The label directly names the requested detail; no further explanation needed." label="Corrected attendee email" type="email" value={edit.email} maxLength={254} onChange={(value) => setEdit((previous) => ({ ...previous, email: value }))} />}
      </> : <>
        {confirm === 'cancel' && notice ? <Notice tone={notice.tone} message={notice.message} /> : null}
        <p className="wrap-anywhere">Original payment: {formatTicketMoney(order?.totalAmount, order?.currency)}.</p>
        {confirm === 'refund' ? <p>Refund: {formatTicketMoney(selectedRefund?.amount, selectedRefund?.currency || order?.currency)} — {refundLabel(selectedRefund?.status)}.</p> : null}
        {preserveAdmission && confirm === 'refund' ? <p>All ticket admission stays as it is. This records an amount-only payment adjustment.</p> : selected.length ? <>{selectedSummary}<p>These tickets will lose admission, including any that have already been checked in. Sold seats will not be returned to capacity.</p></> : null}
        {addOnSummary}
        <p>No refund payment is created by this action.</p>
      </>}
      <TextAreaField help="Explain this ticket change for staff reviewing the order history." label="Reason for this action" value={reason} onChange={setReason} required maxLength={500} />
    </TicketingConfirmation> : null}
  </Panel>;
}

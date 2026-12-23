import { plannerMessage } from '../plannerErrors.js';
import { ORDER_STATUSES, PAYMENT_STATUSES, REFUND_STATUSES, TICKET_STATUSES } from 'shared/ticketCommerce';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addOnsText, checkInText, formatTicketTime, orderStatusLabel, paymentStatusLabel, refundStateLabel, ticketStatusLabel, validOnText } from '../../lib/ticketingDetails.js';
import { formatTicketMoney } from '../../lib/ticketMoney.js';
import { AdminEmptyState, AdminLoadingState, StatusBadge } from './adminChrome.jsx';
import { Notice, Panel, secondaryButtonClass, SelectField, TextField, linkButtonClass } from './formControls.jsx';
import CreateAccountFromTicket, { canCreateAccountFromTicket } from './CreateAccountFromTicket.jsx';
import AdminTableScroll from './AdminTableScroll.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';

export function TicketingTable({ label, wide = false, children }) {
  return <AdminTableScroll role="region" aria-label={label} tabIndex={0} className="max-h-[32rem] overflow-auto rounded-admin border-admin-hairline border-admin-rule-hairline"><table className={`w-full ${wide ? 'min-w-[64rem] break-words' : 'min-w-[48rem]'} border-collapse text-admin-sm`}>{children}</table></AdminTableScroll>;
}
export function TicketingHead({ children, sort }) {
  return <th scope="col" aria-sort={sort} className="sticky top-0 z-10 border-b-admin-strong border-admin-rule-strong bg-admin-ground-soft px-sm py-xs text-start text-admin-xs font-semibold text-admin-ink-secondary">{children}</th>;
}
export const cellClass = 'px-sm py-xs text-admin-ink-secondary';
export const dataCellClass = 'px-sm py-xs font-admin-data text-admin-ink-data';

/** Each search owns its cursor. A late response cannot append rows from a previous filter. */
export default function StripeTicketList({ call, kind, catalog, timezone, days, refreshToken, onOpenOrder }) {
  const [filters, setFilters] = useState({ search: '', paymentStatus: '', refundStatus: '', ticketTypeId: '', status: '', claimState: '', checkInState: '' });
  const [submitted, setSubmitted] = useState({});
  // Orders only: the server sorts every matching order by creation time.
  const [created, setCreated] = useState('newest');
  const keepRowsRef = useRef(false);
  const [rows, setRows] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [accountResult, setAccountResult] = useState('');
  const accountResultRef = useRef(null);
  const runRef = useRef(0);
  const busyRef = useRef(false);
  const pendingCursor = useRef(null);
  const activeRef = useRef(true);
  const isOrders = kind === 'orders';
  const label = isOrders ? 'Orders' : 'Admission tickets';
  useEffect(() => { activeRef.current = true; return () => { activeRef.current = false; runRef.current += 1; }; }, []);
  // The row's action goes away once the ticket is claimed, so focus moves to the result line.
  useEffect(() => { if (accountResult) accountResultRef.current?.focus(); }, [accountResult]);
  const onAccountDone = useCallback(({ ticketId, uid, message }) => {
    setRows((previous) => (previous || []).map((row) => ((row.externalId || row.id) === ticketId ? { ...row, claimedByUid: uid || row.claimedByUid } : row)));
    setAccountResult(message);
  }, []);

  const search = useCallback(async (criteria, appendCursor = null, retry = false) => {
    if (appendCursor && busyRef.current && !retry) return;
    pendingCursor.current = appendCursor;
    const run = ++runRef.current;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setAccountResult('');
    // A new sort keeps the table, the sort button's focus and the page's
    // layout until the reordered page arrives; the busy guard above ignores
    // Load more until then.
    const keepRows = keepRowsRef.current;
    keepRowsRef.current = false;
    if (!appendCursor && !keepRows) { setCursor(null); setRows(null); }
    try {
      const body = Object.fromEntries(Object.entries(criteria).filter(([, value]) => value));
      const result = await call('ticketingCommerceAdmin', { action: kind, limit: 25, ...body, ...(appendCursor ? { cursor: appendCursor } : {}) });
      if (run !== runRef.current || !activeRef.current) return;
      setRows((previous) => appendCursor ? [...(previous || []), ...(result[kind] || [])] : result[kind] || []);
      setCursor(result.nextCursor || null);
    } catch (err) {
      if (run !== runRef.current || !activeRef.current) return;
      // Rows kept for a new sort no longer match it, nor does their cursor.
      if (!appendCursor) { setRows(null); setCursor(null); }
      setError(plannerMessage(err.message));
    }
    finally { if (run === runRef.current && activeRef.current) { busyRef.current = false; setBusy(false); } }
  }, [call, kind]);

  const criteria = useMemo(() => (isOrders ? { ...submitted, created } : submitted), [isOrders, submitted, created]);
  useEffect(() => { search(criteria); }, [search, criteria, refreshToken]);
  const toggleCreated = () => { keepRowsRef.current = true; setCreated((previous) => (previous === 'newest' ? 'oldest' : 'newest')); };
  const setFilter = (key, value) => setFilters((previous) => ({ ...previous, [key]: value }));
  const options = (values, words) => [{ value: '', label: 'Any' }, ...values.map((value) => ({ value, label: words(value) }))];

  // Shown only at an event that sells day tickets.
  const showDays = [...(catalog?.ticketTypes || []), ...(rows || [])].some((entry) => entry.dayIds);

  return <Panel help="Find orders and individual tickets, then open one to review its details." title={label} description={isOrders ? 'Find orders by purchaser email.' : 'Search attendee email or ticket code. Each row represents one seat.'}>
    <form className="mb-md grid items-end gap-sm sm:grid-cols-2 lg:grid-cols-3" onSubmit={(event) => { event.preventDefault(); setSubmitted({ ...filters }); }}>
      <TextField help="Search using an email address, order reference or ticket code for this list." label={isOrders ? 'Find a purchaser or order' : 'Find an attendee or ticket'} type="search" value={filters.search} onChange={(value) => setFilter('search', value.trimStart())} />
      {isOrders ? <>
        <SelectField help="Show orders with the selected payment result." label="Payment state" value={filters.paymentStatus} onChange={(value) => setFilter('paymentStatus', value)} options={options(PAYMENT_STATUSES, paymentStatusLabel)} />
        <SelectField help="Show orders with the selected refund status." label="Refund state" value={filters.refundStatus} onChange={(value) => setFilter('refundStatus', value)} options={options(REFUND_STATUSES, refundStateLabel)} />
        <SelectField help="Show orders by payment outcome, such as paid, refunded or expired." label="Order state" value={filters.status} onChange={(value) => setFilter('status', value)} options={options(ORDER_STATUSES, orderStatusLabel)} />
      </> : <>
        <SelectField help="Show tickets for one admission type, or leave this on all types." label="Ticket type filter" value={filters.ticketTypeId} onChange={(value) => setFilter('ticketTypeId', value)} options={[{ value: '', label: 'Any ticket type' }, ...(catalog?.ticketTypes || []).map((type) => ({ value: type.id, label: type.name }))]} />
        <SelectField help="Show tickets by whether they currently allow entry." label="Admission state" value={filters.status} onChange={(value) => setFilter('status', value)} options={options(TICKET_STATUSES, ticketStatusLabel)} />
        <SelectField help="Show tickets by whether an attendee has claimed them." label="Claim state" value={filters.claimState} onChange={(value) => setFilter('claimState', value)} options={[{ value: '', label: 'Any' }, { value: 'claimed', label: 'Claimed' }, { value: 'unclaimed', label: 'Unclaimed' }]} />
        <SelectField help="Show tickets by whether an arrival has been recorded." label="Check-in state" value={filters.checkInState} onChange={(value) => setFilter('checkInState', value)} options={[{ value: '', label: 'Any' }, { value: 'checked_in', label: 'Checked in' }, { value: 'not_checked_in', label: 'Not checked in' }]} />
      </>}
      <button type="submit" className={secondaryButtonClass} aria-busy={busy}>{isOrders ? 'Search' : 'Search'}</button>
    </form>
    {error ? <Notice tone="error" message={error} /> : null}
    {accountResult ? <div ref={accountResultRef} tabIndex={-1} className="mb-sm"><Notice tone="ok" message={accountResult} /></div> : null}
    {busy ? <AdminLoadingState label={`Loading ${label.toLowerCase()}…`} quiet={rows !== null} onRetry={() => search(criteria, pendingCursor.current, true)} /> : null}
    {rows?.length === 0 ? <AdminEmptyState title={`No ${label.toLowerCase()} found`} description="Adjust the filters to find another record." /> : rows?.length ? <>
      <p role="status" className="mb-xs text-admin-sm text-admin-ink-secondary">Showing {rows.length} {isOrders ? `orders, ${created} first` : 'tickets'}{cursor ? '; more are available' : ''}.</p>
      <TicketingTable label={label} wide={showDays}>
        <thead><tr>{isOrders ? <>
          {['Order', 'Purchaser', 'Payment', 'Refund', 'Total'].map((column) => <TicketingHead key={column}>{column}</TicketingHead>)}
          <TicketingHead sort={created === 'newest' ? 'descending' : 'ascending'}>
            <button type="button" className={`${linkButtonClass} inline-flex items-center gap-2xs`} onClick={toggleCreated}>Created<span aria-hidden="true">{created === 'newest' ? '↓' : '↑'}</span></button>
          </TicketingHead>
        </> : ['Ticket code', 'Attendee', 'Email', 'Type', ...(showDays ? ['Valid on'] : []), 'Add-ons', 'Admission', 'Claim', 'Check-in', 'Order'].map((column) => <TicketingHead key={column}>{column}</TicketingHead>)}</tr></thead>
        {/* Order rows hold no state, so they keep their place: a new sort changes
            their text instead of moving rows, which would shift the layout. */}
        <tbody>{rows.map((row, index) => <tr key={isOrders ? index : row.externalId || row.id} className="border-b-admin-hairline border-admin-rule-hairline last:border-b-0">
          {isOrders ? <>
            <td className={dataCellClass}><button type="button" className={linkButtonClass} aria-label={`View order ${row.orderId || row.id} for ${row.purchaserEmail || row.purchaser?.email || 'purchaser'}`} onClick={() => onOpenOrder(row.orderId || row.id)}>View order</button></td>
            <td className={dataCellClass}>{row.purchaserEmail || row.purchaser?.email || 'Not available'}</td>
            <td className={cellClass}><StatusBadge>{paymentStatusLabel(row.paymentStatus)}</StatusBadge></td>
            <td className={cellClass}>{refundStateLabel(row.refundStatus || 'none')}</td>
            <td className={dataCellClass}>{formatTicketMoney(row.totalAmount, row.currency)}</td>
            <td className={dataCellClass}>{formatTicketTime(row.createdAt, timezone)}</td>
          </> : <>
            <td className={dataCellClass}>{row.externalId || row.id}</td>
            <td className={cellClass}>{[row.firstName, row.lastName].filter(Boolean).join(' ') || 'Not provided'}</td>
            <td className={dataCellClass}>{row.email}</td>
            <td className={cellClass}>{row.ticketClass}</td>
            {showDays ? <td className={cellClass}>{validOnText(row.dayIds, days)}</td> : null}
            <td className={cellClass}>{addOnsText(row.addOns) || 'None'}</td>
            <td className={cellClass}><StatusBadge tone={row.status === 'valid' ? 'ok' : 'caution'}>{ticketStatusLabel(row.status)}</StatusBadge></td>
            <td className={cellClass}><div className="flex flex-wrap items-center gap-xs">{row.claimedByUid ? 'Claimed' : 'Unclaimed'}{canCreateAccountFromTicket(row) ? <CreateAccountFromTicket call={call} ticket={row} ticketId={row.externalId || row.id} onDone={onAccountDone} /> : null}</div></td>
            <td className={cellClass}>{checkInText(row, timezone)}</td>
            <td className={cellClass}><button type="button" className={linkButtonClass} aria-label={`View order for ticket ${row.externalId || row.id}`} onClick={() => onOpenOrder(row.orderId)}>View order</button></td>
          </>}
        </tr>)}</tbody>
      </TicketingTable>
    </> : null}
    {cursor ? <button type="button" className={`${secondaryButtonClass} mt-sm`} aria-busy={busy} aria-disabled={busy} onClick={() => search(criteria, cursor)}><BusyLabel busy={busy} pending={`Loading more ${isOrders ? 'orders' : 'tickets'}…`}>{`Load more ${isOrders ? 'orders' : 'tickets'}`}</BusyLabel></button> : null}
  </Panel>;
}

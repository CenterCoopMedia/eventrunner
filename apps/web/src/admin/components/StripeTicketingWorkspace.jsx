import TextDisclosure from './TextDisclosure.jsx';
import { plannerMessage } from '../plannerErrors.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { readStamp } from '../adminWriteClock.js';
import { useListenerFailureReport } from '../useListenerFailureReport.js';
import { registrationClosed } from 'shared/config/lifecycle';
import { hasOpenPaidSales } from 'shared/ticketCommerce';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { isReadOnlyDemo } from '../../lib/readOnlyDemo.js';
import { registrationEnded } from '../../lib/registrationAvailability.js';
import { AdminLoadingState, StatusBadge } from './adminChrome.jsx';
import { linkButtonClass, Notice, Panel, secondaryButtonClass, TextAreaField } from './formControls.jsx';
import StripeCatalogPanel from './StripeCatalogPanel.jsx';
import StripeTicketList from './StripeTicketList.jsx';
import StripeOrderDetail from './StripeOrderDetail.jsx';
import ImportedTicketDetail from './ImportedTicketDetail.jsx';
import StripeCompPanel from './StripeCompPanel.jsx';
import StripeMissing from './StripeMissing.jsx';
import StripeReconnect from './StripeReconnect.jsx';
import StripePromoCodesPanel from './StripePromoCodesPanel.jsx';
import TicketingConfirmation from './TicketingConfirmation.jsx';

/** `refreshToken` changes after a spreadsheet import, whose panel the page passes as `children`. */
export default function StripeTicketingWorkspace({ call, account, refreshToken = 0, children }) {
  const { isOperator, adminTier, user } = useAuth();
  const { eventConfig } = useEventConfig();
  const demo = isReadOnlyDemo(eventConfig);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [changes, setRefresh] = useState(0);
  const refresh = changes + refreshToken;
  // The open record: one order, or one imported ticket.
  const [open, setOpen] = useState(null);
  const setOrderId = useCallback((id) => setOpen(id ? { orderId: id } : null), []);
  const { orderId, ticketId } = open ?? {};
  const [pause, setPause] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const detailRef = useRef(null);
  const settingsRef = useRef(null);
  const bump = useCallback(() => setRefresh((value) => value + 1), []);
  useEffect(() => {
    if (demo) return undefined;
    let active = true;
    call('ticketingCommerceAdmin', { action: 'catalog' }).then((result) => { if (active) { setData(result); setLoadError(''); } }).catch((err) => { if (active) setLoadError(plannerMessage(err.message)); });
    return () => { active = false; };
  }, [call, demo, refresh]);
  // The wait for Stripe can take days. A check changes nothing else on the page, and the next one follows a failed one.
  const [check, setCheck] = useState({ error: null, lastServerRead: 0 });
  const checkConnection = useCallback(() => {
    call('ticketingCommerceAdmin', { action: 'catalog' }).then(({ connectionEnded, reconnect, missing }) => {
      setData((current) => ({ ...current, connectionEnded, reconnect, missing }));
      setCheck({ error: null, lastServerRead: readStamp() });
    }).catch((err) => setCheck((last) => ({ ...last, error: err })));
  }, [call]);
  useListenerFailureReport('stripe-connection-check', { ...check, hasRows: true });
  useEffect(() => { if (open) detailRef.current?.scrollIntoView?.({ block: 'start' }); }, [open]);

  async function changeSales() {
    if (busyRef.current) return;
    if (!reason.trim()) { setError('Enter a reason for the sales change.'); return; }
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await call('ticketingCommerceAdmin', { action: 'pauseSales', paused: pause.paused, expectedRevision: pause.revision, reason: reason.trim() });
      if (result.catalog) setData(result);
      else setData(await call('ticketingCommerceAdmin', { action: 'catalog' }));
      setPause(null);
      bump();
    } catch (err) {
      setError(plannerMessage(err.message));
      // The page behind the question shows what is stored now.
      if (err.code === 'stale-confirmation') bump();
    } finally { busyRef.current = false; setBusy(false); }
  }

  const ended = Boolean(data?.connectionEnded);
  const [wasEnded, setWasEnded] = useState(false);
  useEffect(() => { if (ended) setWasEnded(true); }, [ended]);
  // Stripe's yes that opened paid sales is newer than the account that this page loaded with.
  const payments = wasEnded && !ended ? undefined : account;
  // A failed check of Stripe's payment state blocks nothing the organizer is doing:
  // the badge says "Paid sales unverified" and the check is reported, not shown.
  const chargesUnverified = Boolean(data) && !ended && hasOpenPaidSales(data.catalog) && payments === null;
  useListenerFailureReport('stripe-charges-check', { error: chargesUnverified ? 'charges-unverified' : null, hasRows: true });

  if (demo) return <Notice message="This event demo does not sell tickets, take payments, or issue admission." />;
  if (!data) return loadError ? <div className="space-y-sm">
    <Notice tone="error" message={loadError} />
    <button type="button" className={secondaryButtonClass} onClick={() => { setLoadError(''); bump(); }}>Retry Stripe ticketing</button>
  </div> : <AdminLoadingState label="Loading Stripe ticketing…" onRetry={bump} />;
  const { catalog, connectionEnded } = data;
  const hasPaidSales = hasOpenPaidSales(catalog);
  const closed = registrationClosed(eventConfig);
  const chargesDisabled = !connectionEnded && hasPaidSales && payments?.chargesEnabled === false;
  const closedByDate = closed && !registrationEnded(eventConfig);
  const salesStatus = !catalog?.published ? 'Tickets not published'
    : catalog.salesPaused ? 'New sales paused'
      : closed ? 'New sales closed'
        : connectionEnded ? 'Paid sales closed'
          : chargesDisabled ? 'Paid sales unavailable'
            : chargesUnverified ? 'Paid sales unverified' : 'New sales enabled';
  const switchesOff = [!catalog?.published && ['published', 'Publish tickets'], (catalog?.salesPaused ?? true) && ['salesPaused', 'Ticket sales']].filter(Boolean);
  const showSwitch = (name) => {
    settingsRef.current.open = true;
    settingsRef.current.querySelector(`[name="${name}"]`).focus();
  };
  const warnAboutDisconnect = !connectionEnded && hasPaidSales && !chargesDisabled;
  return <div className="min-w-0 space-y-md" key={user?.uid}>
    <Panel title="Stripe sales" description="Manage ticket sales and admission. Purchases already in progress can finish while sales are paused.">
      <div className="flex flex-wrap items-center gap-sm">
        <StatusBadge tone={data.mode === 'live' ? 'caution' : 'info'}>{data.mode === 'live' ? 'Live payments' : 'Test mode'}</StatusBadge>
        <StatusBadge tone={salesStatus === 'New sales enabled' ? 'ok' : 'caution'}>{salesStatus}</StatusBadge>
        {isOperator && catalog ? <button type="button" className={secondaryButtonClass} onClick={() => { setPause({ paused: !catalog.salesPaused, revision: catalog.revision }); setReason(''); setError(''); }}>{catalog.salesPaused ? 'Reopen sales' : 'Pause sales'}</button> : null}
      </div>
      {account?.name ? <p className="mt-sm text-admin-base text-admin-ink-secondary">Stripe account: <span className="font-semibold text-admin-ink">{account.name}</span></p> : null}
      {switchesOff.length ? <div className="mt-sm flex flex-wrap items-center gap-xs text-admin-base text-admin-ink-secondary">
        <span>Visitors cannot buy tickets. Off in Ticket settings:</span>
        {switchesOff.map(([name, label]) => isOperator ? <button key={name} type="button" className={linkButtonClass} onClick={() => showSwitch(name)}>{label}</button> : <span key={name}>{label}</span>)}
      </div> : null}
      {closedByDate ? <div className="mt-sm"><Notice message="The “Registration closes” date has passed, so visitors cannot buy tickets. Staff can still issue tickets.">{' '}<Link to="/admin/settings" className={linkButtonClass}>Open Event settings</Link></Notice></div> : null}
      <StripeReconnect call={call} data={data} isOperator={isOperator} tierKnown={adminTier !== 'unknown'} onData={setData} onRefresh={checkConnection} />
      {chargesDisabled ? <div className="mt-sm"><Notice tone="caution" message="Stripe does not allow payments on this account, so visitors cannot buy paid tickets. "><StripeMissing missing={account.missing} isOperator={isOperator} /> Then refresh this page.</Notice></div> : null}
      {warnAboutDisconnect ? <div className="mt-sm"><Notice tone="caution" message="Disconnecting Stripe in the console stops open and scheduled paid ticket sales. An Owner can connect the same Stripe account again on this page." /></div> : null}
      {data.inventory ? <dl className={`mt-sm grid gap-sm ${data.importedTickets ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3'}`}><div><dt className="text-admin-base font-semibold">Event capacity</dt><dd className="font-admin-data">{data.catalog?.capacity ?? 'Not configured'}</dd></div><div><dt className="text-admin-base font-semibold">Seats reserved in checkout</dt><dd className="font-admin-data">{data.inventory.held || 0}</dd></div><div><dt className="text-admin-base font-semibold">Seats issued</dt><dd className="font-admin-data">{data.inventory.sold || 0}</dd></div>{data.importedTickets ? <div><dt className="text-admin-base font-semibold">Imported tickets, not in the capacity</dt><dd className="font-admin-data">{data.importedTickets}</dd></div> : null}</dl> : null}
      {(loadError || error) && pause === null ? <div className="mt-sm"><Notice tone="error" message={loadError || error} /></div> : null}
    </Panel>
    {isOperator ? <details ref={settingsRef} className="rounded-admin-panel border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised p-md"><summary className="min-h-admin-control cursor-pointer text-admin-lg font-bold text-admin-ink">Ticket settings</summary><div className="mt-md"><StripeCatalogPanel call={call} data={data} timezone={eventConfig.timezone} days={eventConfig.days} isOperator={isOperator} onSaved={(result) => { setData(result); bump(); }} /></div></details> : null}
    <TextDisclosure title="Promo codes" className="rounded-admin-panel border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised p-md" titleClassName="min-h-admin-control cursor-pointer text-admin-lg font-bold text-admin-ink"><div className="mt-md"><StripePromoCodesPanel call={call} catalog={data.catalog} timezone={eventConfig.timezone} onOpenOrder={setOrderId} /></div></TextDisclosure>
    <Panel title="Check-in at the door" description="Volunteers check in people by ticket code or name on their own page. It works on a phone.">
      <Link to="/admin/door" className={secondaryButtonClass}>Open door check-in</Link>
    </Panel>
    {orderId ? <div ref={detailRef} className="scroll-mt-lg"><StripeOrderDetail key={orderId} call={call} orderId={orderId} isOperator={isOperator} timezone={eventConfig.timezone} days={eventConfig.days} onChanged={bump} onClose={() => setOrderId(null)} /></div> : null}
    {ticketId ? <div ref={detailRef} className="scroll-mt-lg"><ImportedTicketDetail key={ticketId} call={call} ticketId={ticketId} isOperator={isOperator} timezone={eventConfig.timezone} days={eventConfig.days} onChanged={bump} onClose={() => setOpen(null)} /></div> : null}
    <StripeTicketList call={call} kind="orders" catalog={data.catalog} timezone={eventConfig.timezone} days={eventConfig.days} refreshToken={refresh} onOpenOrder={setOrderId} />
    <StripeTicketList call={call} kind="tickets" catalog={data.catalog} timezone={eventConfig.timezone} days={eventConfig.days} refreshToken={refresh} onOpenOrder={setOrderId} onOpenTicket={(id) => setOpen({ ticketId: id })} />
    {isOperator ? <details className="rounded-admin-panel border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised p-md"><summary className="min-h-admin-control cursor-pointer text-admin-lg font-bold text-admin-ink">Issue complimentary admission</summary><div className="mt-md"><StripeCompPanel call={call} catalog={data.catalog} days={eventConfig.days} onComplete={(id) => { if (id) setOrderId(id); bump(); }} /></div></details> : null}
    {children}
    {pause !== null ? <TicketingConfirmation title={pause.paused ? 'Pause new ticket sales?' : 'Reopen new ticket sales?'} confirmLabel={pause.paused ? 'Pause new sales' : 'Reopen new sales'} busyLabel={pause.paused ? 'Pausing new sales…' : 'Reopening new sales…'} busy={busy} error={error} onClose={() => { setPause(null); setError(''); }} onConfirm={changeSales}>
<<<<<<< HEAD
      <p>{pause.paused ? 'Attendees will not be able to start new purchases. Purchases already in progress can finish. Refunds and check-in remain available.' : 'Available ticket types will be offered for sale.'}</p>
      {!pause.paused && (connectionEnded || payments?.chargesEnabled === false) ? <p>Paid tickets stay closed for now. The Stripe sales panel says why.</p> : null}
=======
      <p>{pause.paused ? 'Attendees will not be able to start new purchases. Purchases already in progress can finish. Refunds and check-in remain available.' : closed ? 'Visitors still cannot buy tickets, because registration has closed.' : 'Available ticket types will be offered for sale.'}</p>
>>>>>>> e55d4e94 (fix(ticketing): stop public ticket sales when registration closes)
      <p>{data.mode === 'live' ? 'These sales collect real payments.' : 'These sales use test payments.'}</p>
      <TextAreaField label="Reason for changing sales" value={reason} onChange={setReason} required maxLength={500} />
    </TicketingConfirmation> : null}
  </div>;
}

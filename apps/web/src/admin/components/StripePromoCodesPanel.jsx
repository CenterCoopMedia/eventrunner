import { plannerMessage, refusalWords } from '../plannerErrors.js';
import { reasonOf } from '../userMessage.js';
// Promo codes for Stripe ticket sales (ADR 0004,
// ADR 0008 §6). Staff and operators list, add, change and delete codes. A
// used code cannot be deleted: its orders name it, so it is made inactive.
import AdminIconControl from './AdminIconControl.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { promoCodeState } from 'shared/promoCodes';
import { formatTicketTime } from '../../lib/ticketingDetails.js';
import { formatTicketMoney } from '../../lib/ticketMoney.js';
import { AdminLoadingState, StatusBadge } from './adminChrome.jsx';
import { DestructiveConfirm, Notice, Panel, secondaryButtonClass } from './formControls.jsx';
import StripePromoCodeEditor, { EMPTY_PROMO } from './StripePromoCodeEditor.jsx';
import StripePromoRedemptions from './StripePromoRedemptions.jsx';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';

const PROMO_KEYS = ['code', 'kind', 'value', 'ticketTypeIds', 'addOnIds', 'maxUses', 'maxPerOrder', 'startsAt', 'endsAt', 'active'];
const PROMO_LABELS = {
  kind: 'Discount', value: 'Discount amount', ticketTypeIds: 'Tickets it applies to', addOnIds: 'Add-ons it applies to',
  maxUses: 'Use limit (tickets)', maxPerOrder: 'Limit per order', startsAt: 'Code starts', endsAt: 'Code ends', active: 'Code is active',
};

function discountText(code, currency) {
  return code.kind === 'percent'
    ? `${code.value}% off each ticket`
    : `${formatTicketMoney(code.value, currency)} off each ticket`;
}

function ticketsText(code, catalog) {
  const types = new Map((catalog?.ticketTypes || []).map((type) => [type.id, type.name]));
  const addOns = new Map((catalog?.addOns || []).map((addOn) => [addOn.id, addOn.name]));
  const tickets = code.ticketTypeIds?.length
    ? code.ticketTypeIds.map((id) => types.get(id) || 'Unavailable ticket type').join(', ')
    : 'All paid tickets';
  if (!code.addOnIds?.length) return tickets;
  return `${tickets} · Add-ons: ${code.addOnIds.map((id) => addOns.get(id) || 'Unavailable add-on').join(', ')}`;
}

// The same state checkout uses: a code before its start or after its end is
// refused, so it is not shown as active.
const STATE_BADGES = Object.freeze({
  active: { tone: 'ok', label: 'Active' },
  scheduled: { tone: 'info', label: 'Scheduled' },
  ended: { tone: 'neutral', label: 'Ended' },
  inactive: { tone: 'caution', label: 'Inactive' },
});

function StateBadge({ code }) {
  const { tone, label } = STATE_BADGES[promoCodeState(code)];
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}

function windowText(code, timezone) {
  const parts = [];
  if (code.startsAt) parts.push(`Starts ${formatTicketTime(code.startsAt, timezone)}`);
  if (code.endsAt) parts.push(`Ends ${formatTicketTime(code.endsAt, timezone)}`);
  return parts.join(' · ');
}

/** The fields an admin sends: never the use count or the timestamps. */
function editable(code) {
  const { code: name, kind, value, ticketTypeIds, addOnIds = [], maxUses, maxPerOrder, startsAt, endsAt, active } = code;
  return { code: name, kind, value, ticketTypeIds, addOnIds, maxUses, maxPerOrder, startsAt, endsAt, active };
}

/**
 * @param {{ call: (name: string, body: object) => Promise<any>, catalog: object, timezone: string }} props
 */
export default function StripePromoCodesPanel({ call, catalog, timezone, onOpenOrder }) {
  const [codes, setCodes] = useState(null);
  const [editing, setEditing] = useState(null);
  const [notice, setNotice] = useState(null);
  // The server's refusal of fields the editor shows, such as a taken code,
  // marked on those fields (#2616). `round` tells a repeat apart.
  const [refusal, setRefusal] = useState(null);
  // The open editor now, read when a save's answer arrives.
  const editingRef = useRef(null);
  editingRef.current = editing;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // The open editor's form, so "Save mine anyway" submits what it shows now.
  const formRef = useRef(null);
  const edit = useEditConflict();
  const currency = catalog?.currency || 'usd';

  const load = useCallback(() => {
    setNotice(null);
    return call('ticketingCommerceAdmin', { action: 'promoCodes' })
      .then((result) => setCodes(result.codes))
      .catch((err) => setNotice({ tone: 'error', message: plannerMessage(err.message) }));
  }, [call]);
  useEffect(() => { load(); }, [load]);

  async function run(body, done) {
    if (busyRef.current) return;
    const opened = editingRef.current;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const result = await call('ticketingCommerceAdmin', body);
      setCodes(result.codes);
      done?.();
    } catch (err) {
      // The list has no live source, so it is read again to show their version.
      if (edit.capture(err)) { readLatest(body.promo?.code); return; }
      // Only the editor that sent the save, still open, marks its fields; a
      // code is an input only while creating, and the active switch has no
      // place for an error. Otherwise the notice says it.
      const sender = editingRef.current === opened ? opened : null;
      const fields = sender && body.action === 'savePromoCode' && err?.status < 500 ? (err.fieldErrors || []) : [];
      if (fields.length && fields.every((segment) => PROMO_KEYS.includes(segment.field) && segment.field !== 'active' && (segment.field !== 'code' || sender.creating))) {
        setRefusal((previous) => ({
          round: (previous?.round || 0) + 1,
          errors: Object.fromEntries(fields.map((segment) => [segment.field, reasonOf(segment)])),
        }));
        return;
      }
      setNotice({ tone: 'error', message: refusalWords(err) });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function readLatest(code) {
    edit.readLatest(() => call('ticketingCommerceAdmin', { action: 'promoCodes' }).then((result) => {
      setCodes(result.codes);
      return result.codes.find((item) => item.code === code) ?? null;
    }));
  }
  const save = (promo) => {
    return run({
      action: 'savePromoCode', create: editing.creating, promo,
      ...(editing.creating ? {} : { expected: edit.expected(PROMO_KEYS) }),
    }, () => {
      setEditing(null);
      edit.adopt(null);
      setNotice({ tone: 'ok', message: 'Promo code saved.' });
    });
  };
  const { latest } = edit.read;
  function openEditor(next) {
    setNotice(null);
    setEditing(next);
    edit.adopt(next.creating ? null : next.promo);
  }
  function shownPromo(field, value) {
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) {
      return field === 'ticketTypeIds' ? 'All paid tickets' : 'None';
    }
    if (field === 'kind') return value === 'percent' ? 'Percent off' : 'Amount off';
    if (field === 'value') return discountText({ kind: latest?.kind, value }, currency);
    if (field === 'ticketTypeIds' || field === 'addOnIds') {
      return ticketsText({ ticketTypeIds: field === 'ticketTypeIds' ? value : [], addOnIds: field === 'addOnIds' ? value : [] }, catalog);
    }
    if (field === 'startsAt' || field === 'endsAt') return formatTicketTime(value, timezone);
    if (field === 'active') return value ? 'Yes' : 'No';
    return String(value);
  }

  return (
    <Panel title="Promo codes" description="Offer a discount on selected ticket types.">
      <div className="space-y-md">
        {notice ? <Notice tone={notice.tone} message={notice.message} /> : null}
        {codes === null && !notice ? <AdminLoadingState label="Loading promo codes…" /> : null}
        {codes === null && notice?.tone === 'error' ? <button type="button" className={secondaryButtonClass} onClick={load}>Retry promo codes</button> : null}
        {codes?.length === 0 && !editing ? <p className="text-admin-sm text-admin-ink-secondary">Add a code to offer a discount at checkout.</p> : null}
        {codes?.length ? (
          <ul className="rounded-admin-panel border-admin-hairline border-admin-rule-hairline">
            {codes.map((code) => (
              <li key={code.code} aria-label={code.code} className="flex flex-wrap items-start justify-between gap-sm border-admin-rule-hairline border-b-admin-hairline px-md py-sm last:border-b-0">
                <div className="min-w-0 space-y-2xs">
                  <p className="flex flex-wrap items-center gap-xs">
                    <span className="font-admin-data text-admin-base font-bold text-admin-ink">{code.code}</span>
                    <StateBadge code={code} />
                  </p>
                  <p className="text-admin-sm text-admin-ink">{discountText(code, currency)}</p>
                  <p className="text-admin-sm text-admin-ink-secondary">{ticketsText(code, catalog)}</p>
                  <p className="font-admin-data text-admin-xs text-admin-ink-data">{code.maxUses ? `Used ${code.used} of ${code.maxUses}` : `Used ${code.used}`}{code.maxPerOrder ? ` · At most ${code.maxPerOrder} per order` : ''}</p>
                  {windowText(code, timezone) ? <p className="text-admin-xs text-admin-ink-secondary">{windowText(code, timezone)}</p> : null}
                </div>
                <div className="flex flex-wrap gap-xs">
                  <AdminIconControl className={secondaryButtonClass} label={`Edit ${code.code}`} icon="edit" onClick={() => openEditor({ creating: false, promo: editable(code), round: 0 })} />
                  {code.used === 0 ? (
                    <DestructiveConfirm
                      trigger={`Delete ${code.code}`} triggerIcon="delete"
                      title={`Delete ${code.code}?`} confirmLabel="Delete code" busy={busy} busyLabel="Deleting the code…"
                      consequence="Attendees can no longer use this code." permanence="This cannot be undone."
                      onConfirm={() => run({ action: 'deletePromoCode', code: code.code, expectedVersion: code.confirmationVersion })}
                    />
                  ) : null}
                </div>
                <StripePromoRedemptions call={call} code={code.code} onOpenOrder={onOpenOrder} />
              </li>
            ))}
          </ul>
        ) : null}
        <EditConflictNotice
          conflict={edit.conflict}
          read={edit.read}
          labels={PROMO_LABELS}
          format={shownPromo}
          timeZone={timezone}
          busy={busy}
          onSaveMine={() => { edit.overrule(latest && editable(latest)); formRef.current?.requestSubmit(); }}
          onDiscardMine={() => { if (latest) openEditor({ creating: false, promo: editable(latest), round: editing.round + 1 }); }}
        />
        {editing ? (
          <StripePromoCodeEditor
            key={editing.creating ? 'new' : `${editing.promo.code}-${editing.round}`}
            formRef={formRef} promo={editing.promo} creating={editing.creating} catalog={catalog} timezone={timezone} busy={busy} refusal={refusal}
            onSave={save} onCancel={() => { setEditing(null); edit.adopt(null); }}
          />
        ) : codes !== null ? (
          <button type="button" className={secondaryButtonClass} onClick={() => openEditor({ creating: true, promo: EMPTY_PROMO })}>New promo code</button>
        ) : null}
      </div>
    </Panel>
  );
}

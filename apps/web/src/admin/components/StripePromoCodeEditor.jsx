import '../plannerFields.css';
// One promo code's form (ADR 0004). It checks the
// fields with the shared validator before sending; the server checks again
// and owns the use count, which this form never sends.
import Switch from './Switch.jsx';
import { useId, useRef, useState } from 'react';
import { validatePromoCode } from 'shared/promoCodes';
import FormErrorSummary from './FormErrorSummary.jsx';
import { currencyDigits } from '../../lib/ticketMoney.js';
import EventDateTimeField from './EventDateTimeField.jsx';
import { CheckboxField, FieldError, primaryButtonClass, secondaryButtonClass, SelectField, TextField } from './formControls.jsx';

export const EMPTY_PROMO = {
  code: '', kind: 'percent', value: 10, ticketTypeIds: [], addOnIds: [], maxUses: null, maxPerOrder: null,
  startsAt: null, endsAt: null, active: true,
};

const countText = (value) => (value === null || value === undefined ? '' : String(value));
const countValue = (text) => (text.trim() === '' ? null : Number(text));

// The catalog no longer has the name, and an id says nothing to a person.
const removedLabel = (words, index, all) => (all.length > 1 ? `${words} ${index + 1}` : words);

/** The amount field in major units, or the percent as typed. */
function valueText(promo, currency) {
  if (promo.kind === 'amount') return String(promo.value / (10 ** currencyDigits(currency)));
  return String(promo.value);
}

function readValue(kind, text, currency) {
  const digits = currencyDigits(currency);
  if (kind === 'percent') return /^\d+$/.test(text.trim()) ? Number(text) : NaN;
  if (!/^\d+(\.\d+)?$/.test(text.trim()) || (text.split('.')[1]?.length || 0) > digits) return NaN;
  return Math.round(Number(text) * (10 ** digits));
}

/**
 * @param {{ promo: object, creating: boolean, catalog: object, timezone: string,
 *   busy: boolean, refusal?: { round: number, errors: object } | null,
 *   onSave: (promo: object) => void, onCancel: () => void }} props
 */
export default function StripePromoCodeEditor({ formRef: givenRef, promo, creating, catalog, timezone, busy, refusal = null, onSave, onCancel }) {
  const currency = catalog?.currency || 'usd';
  // The panel passes its ref, so "Save mine anyway" can submit this form.
  const ownRef = useRef(null);
  const formRef = givenRef ?? ownRef;
  const [draft, setDraft] = useState(() => ({ ...EMPTY_PROMO, ...promo }));
  const [texts, setTexts] = useState(() => ({
    value: valueText({ ...EMPTY_PROMO, ...promo }, currency),
    maxUses: countText(promo.maxUses), maxPerOrder: countText(promo.maxPerOrder),
  }));
  const [errors, setErrors] = useState({});
  const [timeProblems, setTimeProblems] = useState({});
  const [showTimeErrors, setShowTimeErrors] = useState(false);
  // Each refused save lists the refused fields above them and moves focus
  // there (#2616). Other server refusals stay the panel's notice.
  const [refusedSave, setRefusedSave] = useState(0);
  // A server refusal that names this form's fields (a taken code) marks them
  // the same way; one from before this editor opened is not its own.
  const [seenRefusal, setSeenRefusal] = useState(refusal?.round ?? 0);
  if (refusal && refusal.round !== seenRefusal) {
    setSeenRefusal(refusal.round);
    setErrors(refusal.errors);
    setRefusedSave((count) => count + 1);
  }
  const listId = useId();
  const paidTypes = (catalog?.ticketTypes || []).filter((type) => type.unitAmount > 0);
  // A code keeps an add-on it already lists, so a later price change does not drop it on save.
  const paidAddOns = (catalog?.addOns || []).filter((addOn) => addOn.unitAmount > 0 || draft.addOnIds.includes(addOn.id));
  // A choice the catalog no longer has stays listed, or a refused save would
  // have no box to clear.
  const removedIds = (key, items) => (catalog
    ? [...new Set([...(promo[key] || []), ...draft[key]])].filter((id) => !(items || []).some((item) => item.id === id))
    : []);
  const removedTypes = removedIds('ticketTypeIds', catalog?.ticketTypes);
  const removedAddOns = removedIds('addOnIds', catalog?.addOns);
  const change = (key, value) => setDraft((previous) => ({ ...previous, [key]: value }));
  const changeText = (key, value) => setTexts((previous) => ({ ...previous, [key]: value }));
  const timeProblem = (key) => (problem) => setTimeProblems((previous) => (previous[key] ?? null) === problem ? previous : { ...previous, [key]: problem });
  const toggle = (key, id) => change(key, draft[key].includes(id)
    ? draft[key].filter((item) => item !== id)
    : [...draft[key], id]);

  function submit(event) {
    event.preventDefault();
    const candidate = {
      code: draft.code, kind: draft.kind, value: readValue(draft.kind, texts.value, currency),
      ticketTypeIds: draft.ticketTypeIds, addOnIds: draft.addOnIds, maxUses: countValue(texts.maxUses), maxPerOrder: countValue(texts.maxPerOrder),
      startsAt: draft.startsAt, endsAt: draft.endsAt, active: draft.active,
    };
    const verdict = validatePromoCode(candidate);
    const timesHeld = Object.values(timeProblems).some(Boolean);
    setShowTimeErrors(timesHeld);
    setErrors(verdict.errors);
    if (!verdict.ok || timesHeld) {
      setRefusedSave((count) => count + 1);
      return;
    }
    setRefusedSave(0);
    onSave(candidate);
  }

  const valueLabel = draft.kind === 'percent' ? 'Percent off' : `Amount off each ticket (${currency.toUpperCase()})`;
  return (
    <form ref={formRef} className="space-y-md" onSubmit={submit} noValidate aria-label={creating ? 'New promo code' : `Edit ${draft.code}`}>
      <FormErrorSummary formRef={formRef} attempt={refusedSave} active={refusedSave > 0} />
      <div className="planner-fields grid gap-md sm:grid-cols-2">
        {creating ? <TextField hint="Attendees enter this at checkout." label="Code" value={draft.code} onChange={(value) => change('code', value)} error={errors.code}
          maxLength={32} autoCapitalize="characters"  /> : <p className="text-admin-base font-semibold">{draft.code}</p>}
        <SelectField label="Discount" value={draft.kind} onChange={(value) => change('kind', value)} error={errors.kind}
          options={[{ value: 'percent', label: 'Percent off each ticket' }, { value: 'amount', label: 'Amount off each ticket' }]}
        />
        <TextField label={valueLabel} inputMode={draft.kind === 'percent' ? 'numeric' : 'decimal'} value={texts.value} onChange={(value) => changeText('value', value)} error={errors.value} />
        <TextField label="Use limit (tickets)" inputMode="numeric" value={texts.maxUses} onChange={(value) => changeText('maxUses', value)} error={errors.maxUses} hint="Discounted tickets over all orders. Empty for no limit." />
        <TextField label="Limit per order" inputMode="numeric" value={texts.maxPerOrder} onChange={(value) => changeText('maxPerOrder', value)} error={errors.maxPerOrder} hint="An order with more discounted tickets, or more of one discounted add-on, is refused. Empty for no limit." />
        <EventDateTimeField label="Code starts" value={draft.startsAt} timeZone={timezone} clearable showError={showTimeErrors} error={errors.startsAt} summaryPrefix="Starts" emptySummary="Works as soon as it is saved." onProblemChange={timeProblem('startsAt')} onChange={(value) => change('startsAt', value)} />
        <EventDateTimeField label="Code ends" value={draft.endsAt} timeZone={timezone} clearable showError={showTimeErrors} error={errors.endsAt} summaryPrefix="Ends" emptySummary="No end." onProblemChange={timeProblem('endsAt')} onChange={(value) => change('endsAt', value)} />
      </div>
      <fieldset aria-label="Tickets it applies to" aria-describedby={errors.ticketTypeIds ? `${listId}-tickets-error` : undefined} className="min-w-0 space-y-xs">
        <legend className="text-admin-base font-semibold text-admin-ink">Tickets it applies to</legend>
        <p className="text-admin-sm text-admin-ink-secondary">Choose none for every paid ticket. Free tickets are never discounted.</p>
        {paidTypes.map((type) => (
          <CheckboxField key={type.id} label={type.name} checked={draft.ticketTypeIds.includes(type.id)} onChange={() => toggle('ticketTypeIds', type.id)} />
        ))}
        {removedTypes.map((id, index) => (
          <CheckboxField key={id} label={removedLabel('Removed ticket type', index, removedTypes)} checked={draft.ticketTypeIds.includes(id)} onChange={() => toggle('ticketTypeIds', id)} />
        ))}
        <FieldError id={`${listId}-tickets-error`} message={errors.ticketTypeIds} />
      </fieldset>
      {paidAddOns.length || removedAddOns.length ? (
        <fieldset aria-label="Add-ons it applies to" aria-describedby={errors.addOnIds ? `${listId}-add-ons-error` : undefined} className="min-w-0 space-y-xs">
          <legend className="text-admin-base font-semibold text-admin-ink">Add-ons it applies to</legend>
          <p className="text-admin-sm text-admin-ink-secondary">The chosen add-ons get the same discount when the order has a discounted ticket. Choose none to keep add-ons at full price. The limit per order also applies to each add-on.</p>
          {paidAddOns.map((addOn) => (
            <CheckboxField key={addOn.id} label={addOn.name} checked={draft.addOnIds.includes(addOn.id)} onChange={() => toggle('addOnIds', addOn.id)} />
          ))}
          {removedAddOns.map((id, index) => (
            <CheckboxField key={id} label={removedLabel('Removed add-on', index, removedAddOns)} checked={draft.addOnIds.includes(id)} onChange={() => toggle('addOnIds', id)} />
          ))}
          <FieldError id={`${listId}-add-ons-error`} message={errors.addOnIds} />
        </fieldset>
      ) : null}
      <Switch hint="Allow attendees to use this code during its start and end dates." label="Code is active" checked={draft.active} onChange={(value) => change('active', value)} />
      <div className="flex flex-wrap gap-sm">
        <button type="submit" className={primaryButtonClass} aria-label={busy ? 'Saving promo code…' : 'Save promo code'} aria-busy={busy} aria-disabled={busy}>{busy ? 'Saving promo code…' : 'Save'}</button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

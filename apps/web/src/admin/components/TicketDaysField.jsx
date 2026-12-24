import { useId } from 'react';
import { ticketDayNames } from 'shared/ticketDays';
import { Checkbox, Radio } from '../../components/forms/Choice.jsx';
import { FieldError } from './formControls.jsx';

/**
 * The event days a ticket type admits a person on (#2454). `value` is null for
 * the whole event. An event with one day has nothing to choose, so the field
 * stays away unless a saved type already names a day.
 */
export default function TicketDaysField({ days, value, sold, error, onChange }) {
  const id = useId();
  if (days.length < 2 && !value) return null;
  const toggle = (dayId, checked) => onChange(days.map((day) => day.id).filter((other) => (other === dayId ? checked : value.includes(other))));
  return (
    <fieldset className="min-w-0" aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}>
      <legend className="p-0 text-admin-base font-semibold text-admin-ink">Valid on</legend>
      <Radio tone="admin" name={id} label="The whole event" checked={!value} onChange={() => onChange(null)} />
      <Radio tone="admin" name={id} label="Only these days" checked={Boolean(value)} onChange={() => onChange([])} />
      {value ? <div className="ps-lg">
        {days.map((day) => <Checkbox key={day.id} tone="admin" label={ticketDayNames([day.id], days)[0]} checked={value.includes(day.id)} onChange={(event) => toggle(day.id, event.target.checked)} />)}
      </div> : null}
      <FieldError id={`${id}-error`} message={error} />
      <p id={`${id}-hint`} className="mt-2xs text-admin-sm text-admin-ink-secondary">
        {value ? 'Buyers see these days before they pay. There is no seat limit for each day. ' : ''}
        A change applies to new orders only.{sold ? ` ${sold === 1 ? 'The ticket sold so far keeps the days it was' : `The ${sold} tickets sold so far keep the days they were`} sold with.` : ''}
      </p>
    </fieldset>
  );
}

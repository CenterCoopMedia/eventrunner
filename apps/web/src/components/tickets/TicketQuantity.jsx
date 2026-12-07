import { useId } from 'react';
import { secondaryActionClass } from '../controlClasses.js';

const buttonClass = `${secondaryActionClass} min-w-11 px-0! text-body!`;

export default function TicketQuantity({ name, quantity, minimum, maximum, error, onChange }) {
  const id = useId();
  const less = quantity <= minimum ? 0 : quantity - 1;
  const more = Math.max(minimum, quantity + 1);
  const canRemove = quantity > 0;
  const canAdd = more <= maximum;
  return (
    <div className="flex flex-col items-start gap-2xs">
      <label htmlFor={id} className="font-data text-caption font-semibold text-text-primary">Quantity — {name}</label>
      <div className="flex items-center gap-2xs">
        <button id={`${id}-remove`} type="button" className={buttonClass} aria-label={`Remove ${name}`}
          aria-disabled={!canRemove} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
          onClick={() => { if (canRemove) onChange(less); }}>−</button>
        <output id={id} htmlFor={`${id}-remove ${id}-add`} aria-live="off" className="min-w-8 text-center font-data tabular-nums">{quantity}</output>
        <button id={`${id}-add`} type="button" className={buttonClass} aria-label={`Add ${name}`} aria-disabled={!canAdd}
          onClick={() => { if (canAdd) onChange(more); }}>+</button>
      </div>
      {minimum > 1 ? <p className="text-caption text-text-secondary">Minimum {minimum} per order</p> : null}
      {error ? <p id={`${id}-error`} className="text-caption text-danger">{error}</p> : null}
    </div>
  );
}

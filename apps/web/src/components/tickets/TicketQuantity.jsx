// The minus and plus counter for one ticket type (#1738). A button at its
// limit stays focusable, so a fast press never drops the keyboard focus.
import { useId } from 'react';
import { secondaryActionClass } from '../controlClasses.js';

const buttonClass = `${secondaryActionClass} flex-none px-0!`;

export default function TicketQuantity({ name, quantity, canAdd, error, onStep }) {
  const errorId = useId();
  const canRemove = quantity > 0;
  return (
    <div className="flex flex-none flex-col items-end gap-2xs">
      <div role="group" aria-label={`Quantity — ${name}`} className="flex items-center gap-2xs">
        <button type="button" className={buttonClass} aria-label={`Remove one ${name} ticket`} aria-disabled={!canRemove}
          aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
          onClick={() => { if (canRemove) onStep(-1); }}><span aria-hidden="true" className="text-h3 leading-none">−</span></button>
        <span className="min-w-8 text-center font-data text-lead font-semibold tabular-nums">{quantity}</span>
        <button type="button" className={buttonClass} aria-label={`Add one ${name} ticket`} aria-disabled={!canAdd}
          onClick={() => { if (canAdd) onStep(1); }}><span aria-hidden="true" className="text-h3 leading-none">+</span></button>
      </div>
      {error ? <p id={errorId} className="max-w-40 text-end text-caption text-danger">{error}</p> : null}
    </div>
  );
}

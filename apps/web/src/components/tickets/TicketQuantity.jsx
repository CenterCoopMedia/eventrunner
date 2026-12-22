// The minus and plus counter for one ticket type (#1738). A button at its
// limit stays focusable, so a fast press never drops the keyboard focus.
// `add` and `remove` are how many tickets one press changes: more than one
// at a type's minimum, and 0 at a limit.
import { useId } from 'react';
import { secondaryActionClass } from '../controlClasses.js';

const buttonClass = `${secondaryActionClass} flex-none px-0!`;

export default function TicketQuantity({ name, quantity, add, remove, error, onStep }) {
  const errorId = useId();
  const tickets = (count) => `${Math.max(1, count)} ${name} ${count > 1 ? 'tickets' : 'ticket'}`;
  return (
    <div className="flex flex-none flex-col items-end gap-2xs">
      <div role="group" aria-label={`Quantity — ${name}`} className="ticket-counter flex items-center gap-2xs">
        <button type="button" className={buttonClass} aria-label={`Remove ${tickets(remove)}`} aria-disabled={!remove}
          aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
          onClick={() => { if (remove) onStep(-1); }}><span aria-hidden="true" className="text-h3 leading-none">−</span></button>
        <span className="min-w-8 text-center font-data text-lead font-semibold tabular-nums">{quantity}</span>
        <button type="button" className={buttonClass} aria-label={`Add ${tickets(add)}`} aria-disabled={!add}
          onClick={() => { if (add) onStep(1); }}><span aria-hidden="true" className="text-h3 leading-none">+</span></button>
      </div>
      {error ? <p id={errorId} className="max-w-40 text-end text-caption text-danger">{error}</p> : null}
    </div>
  );
}

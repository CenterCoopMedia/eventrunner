// The minus and plus counter for one ticket type (#1738). A button at its
// limit stays focusable, so a fast press never drops the keyboard focus.
// `add` and `remove` are how many tickets one press changes: more than one
// at a type's minimum, and 0 at a limit.
import { useId } from 'react';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { secondaryActionClass } from '../controlClasses.js';

export default function TicketQuantity({ name, quantity, add, remove, error, onStep }) {
  const errorId = useId();
  const { text } = usePublicLanguage();
  const tickets = (count) => text(`${Math.max(1, count)} ${name} ${count > 1 ? 'tickets' : 'ticket'}`, `${Math.max(1, count)} ${count > 1 ? 'entradas' : 'entrada'} de ${name}`);
  return (
    <div className="ticket-quantity flex flex-col items-end gap-2xs">
      <div role="group" aria-label={text(`Quantity — ${name}`, `Cantidad — ${name}`)} className="ticket-counter flex items-center gap-2xs">
        <button type="button" className={secondaryActionClass} aria-label={`${text('Remove', 'Quitar')} ${tickets(remove)}`} aria-disabled={!remove}
          aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
          onClick={() => { if (remove) onStep(-1); }}><span aria-hidden="true">−</span></button>
        <span className="text-center font-data text-lead font-semibold tabular-nums">{quantity}</span>
        <button type="button" className={secondaryActionClass} aria-label={`${text('Add', 'Agregar')} ${tickets(add)}`} aria-disabled={!add}
          onClick={() => { if (add) onStep(1); }}><span aria-hidden="true">+</span></button>
      </div>
      {error ? <p id={errorId} className="text-caption text-danger">{error}</p> : null}
    </div>
  );
}

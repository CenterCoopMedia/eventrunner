// The ticket price beside the home page's ticket button (#1739), with the
// regular price struck out when the organizer set one. A pending action holds
// the price's place, unseen, like the button's own.
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { WHOLE_WITHOUT_CENTS, formatTicketMoney } from '../lib/ticketMoney.js';

/** A price, with the regular price struck out after it when there is one. */
export function PriceWithRegular({ unitAmount, regularAmount, currency }) {
  const { text } = usePublicLanguage();
  return (
    <>
      <span className="font-semibold tabular-nums">{formatTicketMoney(unitAmount, currency, WHOLE_WITHOUT_CENTS)}</span>
      {regularAmount ? (
        <span className="text-text-secondary tabular-nums">
          <span className="sr-only">{text('Regular price', 'Precio normal')} </span>
          <s>{formatTicketMoney(regularAmount, currency, WHOLE_WITHOUT_CENTS)}</s>
        </span>
      ) : null}
    </>
  );
}

export default function TicketPrice({ action }) {
  const price = action?.price;
  if (!price) return null;
  return (
    <p aria-hidden={action.pending || undefined} className={`flex min-w-0 flex-wrap items-center gap-x-xs text-body text-text-primary${action.pending ? ' invisible' : ''}`}>
      <span className="wrap-anywhere">{price.name}</span>
      <PriceWithRegular unitAmount={price.unitAmount} regularAmount={price.regularAmount} currency={price.currency} />
    </p>
  );
}

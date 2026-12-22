// The ticket types a visitor can read or buy (#1738): name and price first,
// then what the ticket includes. Types the organizer put in a group sit under
// its heading, after the types without one.
import { emailEndingsText } from 'shared/ticketCommerce';
import { formatSaleTime } from '../../lib/ticketingDetails.js';
import { PriceWithRegular } from '../TicketPrice.jsx';

function groupTypes(types) {
  const groups = new Map([['', []]]);
  for (const type of types) {
    const group = type.group || '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(type);
  }
  return [...groups].filter(([, members]) => members.length);
}

function TicketType({ type, catalog, timezone, eventYear, heading: Heading, control }) {
  const salesStartAt = [catalog.salesStartAt, type.salesStartAt].filter(Boolean).sort((left, right) => Date.parse(right) - Date.parse(left))[0];
  const salesEndAt = [catalog.salesEndAt, type.salesEndAt].filter(Boolean).sort((left, right) => Date.parse(left) - Date.parse(right))[0];
  const least = type.minPerOrder || 1;
  const soldOut = type.remaining === 0;
  return (
    <li className="min-w-0 space-y-xs border-b-hairline border-rule-hairline py-md">
      <div className="ticket-type-head flex min-w-0 items-start justify-between gap-md">
        <div className="min-w-0 space-y-2xs">
          <Heading className="wrap-anywhere font-heading text-lead font-semibold">{type.name}</Heading>
          <p className="flex flex-wrap gap-x-xs">
            <PriceWithRegular unitAmount={type.unitAmount} regularAmount={type.regularAmount} currency={catalog.currency} />
          </p>
        </div>
        {control ?? (type.available ? null : <p className="flex-none font-semibold">{soldOut ? 'Sold out' : 'Unavailable'}</p>)}
      </div>
      {type.description ? <p className="wrap-anywhere whitespace-pre-line">{type.description}</p> : null}
      {type.emailEndings?.length ? <p>Only for attendee email addresses ending in {emailEndingsText(type.emailEndings)}.</p> : null}
      <div className="flex flex-wrap gap-x-md gap-y-2xs text-caption text-text-secondary">
        {type.available && Number.isInteger(type.remaining) ? <p>{type.remaining} {type.remaining === 1 ? 'seat' : 'seats'} available</p> : null}
        {type.available && least > 1 ? <p>At least {least} per order</p> : null}
        {type.available && type.maxPerOrder < catalog.maxPerOrder ? <p>Up to {type.maxPerOrder} per order</p> : null}
        {!soldOut && salesStartAt ? <p>Sales open {formatSaleTime(salesStartAt, timezone, eventYear)}</p> : null}
        {!soldOut && salesEndAt ? <p>Sales close {formatSaleTime(salesEndAt, timezone, eventYear)}</p> : null}
      </div>
    </li>
  );
}

/** `renderControl` returns a type's quantity control, or null to say why it cannot be chosen. */
export default function TicketTypeList({ catalog, timezone, eventYear, renderControl }) {
  return (
    <div className="space-y-lg">
      {groupTypes(catalog.ticketTypes).map(([group, members]) => (
        <div key={group}>
          {group ? <h3 className="wrap-anywhere border-b-hairline border-rule-strong pb-xs font-heading text-h3 font-semibold">{group}</h3> : null}
          {/* The space above the first row is smaller: a heading, with its own space, comes before it. */}
          <ul className="[&>li:first-child]:pt-sm">
            {members.map((type) => (
              <TicketType key={type.id} type={type} catalog={catalog} timezone={timezone} eventYear={eventYear} heading={group ? 'h4' : 'h3'} control={renderControl?.(type)} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

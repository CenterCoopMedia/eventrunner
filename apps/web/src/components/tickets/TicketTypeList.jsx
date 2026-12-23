// The ticket types a visitor can read or buy (#1738): name and price first,
// then what the ticket includes. Types the organizer put in a group sit under
// its heading, after the types without one.
import { emailEndingsText } from 'shared/ticketCommerce';
import { ticketDaysSentence } from 'shared/ticketDays';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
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

function TicketType({ type, catalog, timezone, eventYear, days, heading: Heading, control }) {
  const { text, language } = usePublicLanguage();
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
        {control ?? (type.available ? null : <p className="font-semibold">{soldOut ? text('Sold out', 'Agotadas') : text('Unavailable', 'No disponible')}</p>)}
      </div>
      {days ? <p className="font-medium">{ticketDaysSentence(type.dayIds, days, language)}</p> : null}
      {type.description ? <p className="wrap-anywhere whitespace-pre-line">{type.description}</p> : null}
      {type.emailEndings?.length ? <p>{text(`Only for attendee email addresses ending in ${emailEndingsText(type.emailEndings)}.`, `Solo para asistentes cuyo correo electrónico termine en ${emailEndingsText(type.emailEndings, 'o')}.`)}</p> : null}
      <div className="flex flex-wrap gap-x-md gap-y-2xs text-caption text-text-secondary">
        {type.available && Number.isInteger(type.remaining) ? <p>{type.remaining === 1 ? text('1 seat available', '1 lugar disponible') : text(`${type.remaining} seats available`, `${type.remaining} lugares disponibles`)}</p> : null}
        {type.available && least > 1 ? <p>{text(`At least ${least} per order`, `Mínimo ${least} por pedido`)}</p> : null}
        {type.available && type.maxPerOrder < catalog.maxPerOrder ? <p>{text(`Up to ${type.maxPerOrder} per order`, `Máximo ${type.maxPerOrder} por pedido`)}</p> : null}
        {!soldOut && salesStartAt ? <p>{text('Sales open', 'La venta abre:')} {formatSaleTime(salesStartAt, timezone, eventYear, language)}</p> : null}
        {!soldOut && salesEndAt ? <p>{text('Sales close', 'La venta cierra:')} {formatSaleTime(salesEndAt, timezone, eventYear, language)}</p> : null}
      </div>
    </li>
  );
}

/** `renderControl` returns a type's quantity control, or null to say why it cannot be chosen. */
export default function TicketTypeList({ catalog, timezone, eventYear, days, renderControl }) {
  // Said only when a type on sale is for certain days: otherwise every ticket is for the whole event.
  const typeDays = catalog.ticketTypes.some((type) => type.dayIds) ? days : null;
  return (
    <div className="space-y-lg">
      {groupTypes(catalog.ticketTypes).map(([group, members]) => (
        <div key={group}>
          {group ? <h3 className="wrap-anywhere border-b-hairline border-rule-strong pb-xs font-heading text-h3 font-semibold">{group}</h3> : null}
          {/* The space above the first row is smaller: a heading, with its own space, comes before it. */}
          <ul className="ticket-types">
            {members.map((type) => (
              <TicketType key={type.id} type={type} catalog={catalog} timezone={timezone} eventYear={eventYear} days={typeDays} heading={group ? 'h4' : 'h3'} control={renderControl?.(type)} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

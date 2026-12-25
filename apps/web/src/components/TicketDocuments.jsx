import { ticketDaysText } from 'shared/ticketDays';
import { PublicLink as Link } from './PublicLink.jsx';
import TicketQr from './TicketQr.jsx';
import { secondaryActionClass } from './controlClasses.js';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { addOnsText, formatTicketTime, ticketArrivals } from '../lib/ticketingDetails.js';
import { ticketStateWords } from '../lib/ticketingSpanish.js';
import './ticketDocuments.css';

/**
 * A sold code (`ord_<long part>_<line>_<seat>`) is too long to read out, so its
 * short form is the end of the long part with the line and seat. The last characters
 * alone would be nearly the same for everybody. Any other code is shown whole.
 */
function shortCode(id) {
  const sold = /^ord_\w{6,}?(\w{6}(?:_\d+){2})$/.exec(id);
  return sold ? sold[1] : id;
}

/**
 * The printed credential is an opaque admission ID. It contains no embedded personal data.
 * The QR code and the name come first: at the door, staff scan one and read the other.
 * The code in words is smaller, for the times when the picture cannot be read.
 * `over` leaves out the words about the door, because the event has ended.
 * `underPageTitle` hides this heading where the page's own title says the same.
 */
export default function TicketDocuments({ tickets, eventName, timezone, days, over = false, underPageTitle = false }) {
  const { text, language } = usePublicLanguage();
  const stateOf = (status) => ticketStateWords(status, text);
  // The server orders by code. A cancelled ticket must not stand before the one that opens the door.
  const inOrder = [...tickets].sort((a, b) => (b.status === 'valid') - (a.status === 'valid'));
  return (
    <section className="space-y-md" aria-labelledby="admission-tickets-heading">
      <h2 id="admission-tickets-heading" className={underPageTitle ? 'sr-only' : 'font-heading text-h2 font-semibold'}>{text('Admission tickets', 'Entradas')}</h2>
      {/* Two tickets stand beside each other from 768 px, so both codes are in sight. One ticket keeps the full width, and paper keeps one column. */}
      <div className={`grid gap-md ${tickets.length > 1 ? 'md:grid-cols-2 print:grid-cols-1' : ''}`}>
        {inOrder.map((ticket) => {
          const id = ticket.externalId || ticket.id;
          const short = shortCode(id);
          return (
            <article key={id} className="ticket-document min-w-0 space-y-sm border-hairline border-rule-hairline bg-surface p-md">
              <h3 className="wrap-anywhere text-body font-semibold">{eventName}</h3>
              {ticket.status === 'valid' ? <TicketQr code={id} /> : null}
              {ticket.status === 'valid' && !over ? <p className="no-print">{text('Show this code at check-in.', 'Muestra este código al llegar.')}</p> : null}
              <dl className="min-w-0 space-y-sm">
                <div><dt className="font-semibold">{text('Attendee', 'Asistente')}</dt><dd className="wrap-anywhere text-h2 font-semibold">{[ticket.firstName, ticket.lastName].filter(Boolean).join(' ') || text('Not provided', 'Sin nombre')}</dd></div>
                <div><dt className="font-semibold">{text('Ticket code', 'Código de la entrada')}</dt><dd className="wrap-anywhere font-data text-body">
                  {short === id ? id : <><span className="print:hidden">{short}</span><span className="hidden print:inline">{id}</span></>}
                </dd></div>
              </dl>
              {short === id ? null : <details className="motion-disclosure no-print">
                <summary className="touch-target inline-flex cursor-pointer items-center font-semibold">{text('Show full code', 'Mostrar el código completo')}</summary>
                <p className="wrap-anywhere font-data">{id}</p>
              </details>}
              <p className="font-semibold">{ticket.ticketClass || text('Event admission', 'Entrada al evento')} · {stateOf(ticket.status)}</p>
              {ticket.dayIds || ticket.addOns?.length ? <dl className="grid min-w-0 gap-sm sm:grid-cols-2">
                {ticket.dayIds ? <div><dt className="font-semibold">{text('Valid on', 'Días de acceso')}</dt><dd>{ticketDaysText(ticket.dayIds, days, language)}</dd></div> : null}
                {ticket.addOns?.length ? <div><dt className="font-semibold">{text('Add-ons', 'Extras')}</dt><dd className="wrap-anywhere">{addOnsText(ticket.addOns, stateOf)}</dd></div> : null}
              </dl> : null}
              {ticket.status !== 'valid' ? <p className="font-semibold">{text('This ticket does not currently grant admission.', 'Esta entrada no permite entrar al evento en este momento.')}</p> : null}
              {ticketArrivals(ticket).map((at) => <p key={at}>{text('Checked in', 'Llegada registrada:')} {formatTicketTime(at, timezone, language)}.</p>)}
              <div className="no-print space-y-xs">
                {ticket.claimedByMe ? <p>{text('Claimed by your account.', 'Reclamada por tu cuenta.')}</p> : <p>{text('The attendee must use their verified email to claim this ticket. A ticket code or order number alone does not grant account access.', 'Cada asistente debe usar su correo verificado para reclamar su entrada. El código de la entrada o el número de pedido no bastan para entrar a una cuenta.')}</p>}
                {!ticket.claimedByMe && ticket.status === 'valid' && ticket.orderId ? <Link to={`/ticket/claim?order=${encodeURIComponent(ticket.orderId)}`} className="underline">{text('Claim this ticket with the attendee’s account', 'Reclamar esta entrada con la cuenta de quien asiste')}</Link> : null}
              </div>
            </article>
          );
        })}
      </div>
      <div className="no-print space-y-sm">
        {over ? null : <p>{text('A printed copy works too. Staff can also find your ticket by its code or your name.', 'También sirve una copia impresa. El equipo puede buscar tu entrada por el código o por tu nombre.')}</p>}
        <button type="button" className={secondaryActionClass} onClick={() => window.print()}>{text('Print tickets', 'Imprimir entradas')}</button>
      </div>
    </section>
  );
}

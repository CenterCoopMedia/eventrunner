import { ticketDaysText } from 'shared/ticketDays';
import { PublicLink as Link } from './PublicLink.jsx';
import { secondaryActionClass } from './controlClasses.js';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { addOnsText, formatTicketTime, ticketArrivals } from '../lib/ticketingDetails.js';
import { ticketStateWords } from '../lib/ticketingSpanish.js';
import './ticketDocuments.css';

/** The printed credential is an opaque admission ID. It contains no embedded personal data. */
export default function TicketDocuments({ tickets, eventName, timezone, days }) {
  const { text, language } = usePublicLanguage();
  const stateOf = (status) => ticketStateWords(status, text);
  return (
    <section className="space-y-md" aria-labelledby="admission-tickets-heading">
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <h2 id="admission-tickets-heading" className="font-heading text-h2 font-semibold">{text('Admission tickets', 'Entradas')}</h2>
        <button type="button" className={`${secondaryActionClass} no-print`} onClick={() => window.print()}>{text('Print tickets', 'Imprimir entradas')}</button>
      </div>
      <p className="no-print">{text('Bring the ticket code below or a printed copy to check-in. Staff can look up the code if you cannot scan or open a ticket.', 'Lleva el código de la entrada o una copia impresa al registro de llegada. El equipo puede buscar el código si no puedes escanear ni abrir una entrada.')}</p>
      {tickets.map((ticket) => {
        const id = ticket.externalId || ticket.id;
        return (
          <article key={id} className="ticket-document min-w-0 space-y-sm border-hairline border-rule-hairline bg-surface p-md">
            <h3 className="wrap-anywhere font-heading text-h3 font-semibold">{eventName}</h3>
            <p className="font-semibold">{ticket.ticketClass || text('Event admission', 'Entrada al evento')} · {stateOf(ticket.status)}</p>
            <dl className="grid min-w-0 gap-sm sm:grid-cols-2">
              {ticket.dayIds ? <div><dt className="font-semibold">{text('Valid on', 'Días de acceso')}</dt><dd>{ticketDaysText(ticket.dayIds, days, language)}</dd></div> : null}
              <div><dt className="font-semibold">{text('Attendee', 'Asistente')}</dt><dd className="wrap-anywhere">{[ticket.firstName, ticket.lastName].filter(Boolean).join(' ') || text('Not provided', 'Sin nombre')}</dd></div>
              <div><dt className="font-semibold">{text('Ticket code', 'Código de la entrada')}</dt><dd className="wrap-anywhere font-data text-body">{id}</dd></div>
              {ticket.addOns?.length ? <div><dt className="font-semibold">{text('Add-ons', 'Extras')}</dt><dd className="wrap-anywhere">{addOnsText(ticket.addOns, stateOf)}</dd></div> : null}
            </dl>
            {ticket.status !== 'valid' ? <p className="font-semibold">{text('This ticket does not currently grant admission.', 'Esta entrada no permite entrar al evento en este momento.')}</p> : null}
            {ticketArrivals(ticket).map((at) => <p key={at}>{text('Checked in', 'Llegada registrada:')} {formatTicketTime(at, timezone, language)}.</p>)}
            <div className="no-print space-y-xs">
              {ticket.claimedByMe ? <p>{text('Claimed by your account.', 'Reclamada por tu cuenta.')}</p> : <p>{text('The attendee must use their verified email to claim this ticket. A ticket code or order number alone does not grant account access.', 'Cada asistente debe usar su correo verificado para reclamar su entrada. El código de la entrada o el número de pedido no bastan para entrar a una cuenta.')}</p>}
              {!ticket.claimedByMe && ticket.status === 'valid' && ticket.orderId ? <Link to={`/ticket/claim?order=${encodeURIComponent(ticket.orderId)}`} className="underline">{text('Claim this ticket with the attendee’s account', 'Reclamar esta entrada con la cuenta de quien asiste')}</Link> : null}
            </div>
          </article>
        );
      })}
    </section>
  );
}

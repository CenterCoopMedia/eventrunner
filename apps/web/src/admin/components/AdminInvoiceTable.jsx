// The invoice rows on the shared record list: a table on a wide screen and
// cards on a phone. Each invoice's number is a real link, so it opens in a
// new tab too; the list itself pages and filters on the server, so it
// passes no search or filters of its own.
import { Link } from 'react-router';
import { formatMoney } from 'shared/invoice';
import { INVOICES_ROOT, INVOICE_STATUS_TONES, INVOICE_STATUS_WORDS } from '../invoiceDoc.js';
import { rowTitleLinkClass } from './formControls.jsx';
import { StatusBadge } from './adminChrome.jsx';
import RecordList from './RecordList.jsx';

const titleOf = (invoice) => invoice.number ?? `Draft for ${invoice.billTo?.name || 'no name yet'}`;

/** "Dec 15, 2026" from a stored YYYY-MM-DD due date, read as a calendar day. */
export function dueWords(dueDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate ?? '');
  if (!match) return dueDate || 'No due date';
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return day.toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
}

/**
 * @param {{ rows: object[], sentence: string }} props
 */
export default function AdminInvoiceTable({ rows, sentence }) {
  const title = (invoice) => (
    <Link to={`${INVOICES_ROOT}/${encodeURIComponent(invoice.id)}`} className={`${rowTitleLinkClass} [overflow-wrap:anywhere]`}>
      {titleOf(invoice)}
    </Link>
  );
  const status = (invoice) => (
    <span className="inline-flex flex-wrap items-center gap-3xs">
      <StatusBadge tone={INVOICE_STATUS_TONES[invoice.status] ?? 'neutral'} data-invoice-status={invoice.status}>
        {INVOICE_STATUS_WORDS[invoice.status] ?? 'Unknown'}
      </StatusBadge>
      {/* A card payment waits for an operator's review (#519). */}
      {invoice.needsReview ? <StatusBadge tone="error" data-invoice-review="">Needs review</StatusBadge> : null}
    </span>
  );
  const total = (invoice) => formatMoney(invoice.totals?.total ?? 0, invoice.currency);
  // The region keeps the old table's name and order for screen readers.
  return (
    <section aria-label="Invoices, newest first" className="min-w-0">
    <RecordList
      noun={{ one: 'invoice', other: 'invoices' }}
      items={rows}
      getKey={(invoice) => invoice.id}
      itemName={titleOf}
      describe={() => sentence}
      columns={[
        { id: 'invoice', header: 'Invoice', cell: title },
        { id: 'billTo', header: 'Bill to', cell: (invoice) => (invoice.billTo?.name
          ? <span className="[overflow-wrap:anywhere]">{invoice.billTo.name}</span>
          : <span className="text-admin-ink-secondary">No name yet</span>) },
        { id: 'status', header: 'Status', cell: status },
        { id: 'due', header: 'Due', cell: (invoice) => <span className="whitespace-nowrap tabular-nums">{dueWords(invoice.dueDate)}</span> },
        { id: 'total', header: 'Total', className: '!text-right', cell: (invoice) => <span className="block text-right tabular-nums">{total(invoice)}</span> },
      ]}
      card={(invoice) => (
        <span className="flex min-w-0 flex-col gap-3xs">
          <span className="flex flex-wrap items-baseline justify-between gap-x-sm">
            <span className="min-w-0 [overflow-wrap:anywhere]">{title(invoice)}</span>
            <b className="tabular-nums">{total(invoice)}</b>
          </span>
          <span className="text-admin-sm text-admin-ink-secondary [overflow-wrap:anywhere]">{invoice.billTo?.name || 'No name yet'} · {invoice.dueDate ? `Due ${dueWords(invoice.dueDate)}` : 'No due date'}</span>
          {status(invoice)}
        </span>
      )}
      empty={null}
    />
    </section>
  );
}

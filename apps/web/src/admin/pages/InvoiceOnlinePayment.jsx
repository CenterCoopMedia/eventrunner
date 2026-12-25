import { plannerError } from '../plannerErrors.js';
// Online payment through a Stripe pay link (issue #519), in the invoice record.
//
// PayOnline: on an issued invoice, staff make a Stripe link for the invoice
// total. The server builds it from the frozen invoice; this page sends only
// the invoice id. While the link works, the page shows it and when it ends.
// Without Stripe, the server's reason is shown and nothing is offered.
// A bank payment takes days (#1816): until Stripe confirms or refuses it, the
// page says it is on its way and offers no new link.
// Earlier links are listed with how each one ended.
//
// PaymentReviews: a payment Stripe took that was not applied (after a
// void, for another amount, and so on) is shown on the alarm ground until an
// operator closes it with a note. Staff are told an operator reviews it.
//
// These sit inside the editor's <form>, so their controls are plain buttons.
import { useEffect, useId, useRef, useState } from 'react';
import {
  INVOICE_LIMITS,
  PAY_LINK_STATUS_WORDS,
  formatMoney,
  formatPayLinkEnd,
  validateReviewNote,
} from 'shared/invoice';
import {
  ServerErrorSummary,
  TextField,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import BusyLabel from '../../components/BusyLabel.jsx';

const NO_STRIPE = 'Online payments are not connected. Contact support to connect Stripe.';

/** Why a link closed, in words. */
const CLOSED_WORDS = Object.freeze({
  void: 'The invoice was voided.',
  paid: 'A payment was recorded.',
  ended: 'It ran out.',
  refused: 'Stripe refused it.',
  mismatch: 'Stripe answered with a page that did not match the invoice.',
  'no-answer': 'Stripe did not answer in time.',
  replaced: 'A new link replaced it near its end.',
  issued: 'The invoice changed while it was made.',
  'bank-payment': 'A bank payment through another link is on its way.',
});

/** How a flagged payment differs from what the invoice expected. */
function reviewPhrase(entry) {
  switch (entry.code) {
    case 'invoice-void': return 'after it was voided';
    case 'invoice-already-paid': return 'after it was already paid';
    case 'invoice-not-issued': return 'before it was issued';
    case 'link-cancelled': return 'through a link that had been closed';
    case 'currency-mismatch': return `in a different currency (${(entry.currency ?? '').toUpperCase() || 'unknown'})`;
    case 'amount-mismatch': return 'for an amount that is not the invoice total';
    default: return 'through a payment page this invoice has no record of';
  }
}

/** "2026-10-20 14:05" on the reader's clock. */
function localTime(iso) {
  const ms = Date.parse(iso ?? '');
  if (!Number.isFinite(ms)) return 'an unknown time';
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The link a payer can use now, or null. */
export function openPayLink(invoice, nowMs = Date.now()) {
  if (invoice?.status !== 'issued') return null;
  const last = (invoice.payLinks ?? []).at(-1);
  if (!last || last.status !== 'open' || typeof last.url !== 'string') return null;
  let url;
  try {
    url = new URL(last.url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const ends = Date.parse(last.expiresAt ?? '');
  return Number.isFinite(ends) && ends > nowMs ? last : null;
}

/** The link whose bank payment Stripe has not yet confirmed or refused, or null. */
export function settlingPayLink(invoice) {
  return (invoice?.payLinks ?? []).find((link) => link.status === 'settling') ?? null;
}

const bankRefused = (link) => link?.closedReason === 'bank-refused';

function linkHistoryText(link, timeZone) {
  if (bankRefused(link)) return `Not paid: made ${localTime(link.createdAt)}. The bank refused the payment.`;
  const words = PAY_LINK_STATUS_WORDS[link.status] ?? 'Not made';
  let text = `${words}: made ${localTime(link.createdAt)}.`;
  if (link.closedReason && CLOSED_WORDS[link.closedReason]) text += ` ${CLOSED_WORDS[link.closedReason]}`;
  if (link.status === 'cancelled' && link.stripeClosed === true) text += ' Stripe closed it.';
  if (link.status === 'cancelled' && link.stripeClosed !== true) {
    const end = formatPayLinkEnd(link.expiresAt, timeZone);
    const outcome = link.closedReason === 'replaced'
      ? 'A payment through it still counts while the invoice is unpaid.'
      : 'A payment through it is flagged for review, not applied.';
    text += ` Stripe was not told, so the link may work${end ? ` until ${end}` : ' until it ends'}. ${outcome}`;
  }
  return text;
}

/**
 * @param {{ invoice: object, cardPayments?: { available: boolean, reason: string|null, testMode: boolean },
 *           timeZone?: string, busy: string|null, onCreatePayLink: () => Promise<void> }} props
 */
export function PayOnline({ invoice, cardPayments, timeZone, busy, onCreatePayLink }) {
  const headingId = useId();
  const linkRef = useRef(null);
  const [error, setError] = useState(null);
  const [focusLink, setFocusLink] = useState(false);
  // Moves on when the open link runs out, so the panel shows it ended and
  // offers a new link without a reload.
  const [, setClock] = useState(0);
  const links = invoice.payLinks ?? [];
  const current = openPayLink(invoice);
  const currentEnds = current ? Date.parse(current.expiresAt) : NaN;

  useEffect(() => {
    if (!Number.isFinite(currentEnds)) return undefined;
    // setTimeout holds at most about 24.8 days; a link lasts 23 hours.
    const wait = Math.min(Math.max(currentEnds - Date.now(), 0) + 50, 2 ** 31 - 1);
    const timer = setTimeout(() => setClock((tick) => tick + 1), wait);
    return () => clearTimeout(timer);
  }, [currentEnds]);
  const settling = settlingPayLink(invoice);
  const earlier = links.filter((link) => link !== current && link !== settling);
  const issued = invoice.status === 'issued';
  const available = cardPayments?.available === true;

  // The button that made the link is gone, so the keyboard moves to the link.
  useEffect(() => {
    if (focusLink && linkRef.current) {
      linkRef.current.focus();
      setFocusLink(false);
    }
  }, [focusLink, current]);

  if (!issued && links.length === 0) return null;

  async function create() {
    if (busy) return;
    setError(null);
    try {
      await onCreatePayLink();
      setFocusLink(true);
    } catch (err) {
      setError(plannerError(err));
    }
  }

  const total = formatMoney(invoice.totals?.total ?? 0, invoice.currency);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-xs border-admin-rule-hairline border-t-admin-hairline pt-sm">
      <h3 id={headingId} className="text-admin-base font-bold text-admin-ink">Pay online</h3>
      {issued && !available ? (
        <p className="text-admin-sm text-admin-ink-secondary">{cardPayments?.reason || NO_STRIPE}</p>
      ) : null}
      {settling ? (
        <p className="text-admin-sm text-admin-ink">
          {`A bank payment of ${total} is on its way. It started ${localTime(settling.settlingAt)} and can take up to four business days. ${issued && !settling.closedReason
            ? 'When Stripe confirms it, the invoice is marked paid. If the bank refuses it, you can make a new link.'
            : 'If it arrives, it is flagged for review here, not applied.'}`}
        </p>
      ) : null}
      {!settling && !current && issued && links.some(bankRefused) ? (
        <p className="text-admin-sm font-bold text-admin-ink">The bank refused the last payment, so the invoice is not paid. Tell the billing contact and send a new link.</p>
      ) : null}
      {available && cardPayments.testMode && issued ? (
        <p className="text-admin-sm text-admin-ink-secondary">Stripe test mode. No real money moves through these links.</p>
      ) : null}
      {current ? (
        <div className="flex flex-col gap-3xs">
          <p className="text-admin-sm text-admin-ink">
            {`The billing contact can pay ${total} at this link, by card or by bank account if your Stripe account takes it. It is printed on the PDF and included when you email the invoice. When Stripe confirms the payment, the invoice is marked paid. A bank payment can take up to four business days.`}
          </p>
          <p>
            <a
              ref={linkRef}
              href={current.url}
              target="_blank"
              rel="noopener noreferrer"
              className="font-bold text-admin-ink underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Open the payment link<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
          <p className="break-all font-admin-data text-admin-sm text-admin-ink-secondary">{current.url}</p>
          <p className="text-admin-sm text-admin-ink">{`Works until ${formatPayLinkEnd(current.expiresAt, timeZone)}.`}</p>
        </div>
      ) : null}
      {!current && !settling && issued && available ? (
        <div className="flex flex-col gap-xs">
          <p className="text-admin-sm text-admin-ink">
            {`Make a Stripe link the billing contact can use to pay ${total}, by card or by bank account if your Stripe account takes it. It works for 23 hours. When Stripe confirms the payment, the invoice is marked paid.`}
          </p>
          <ServerErrorSummary error={error} refusedTitle="The link was not made" />
          <div>
            <button
              type="button"
              className={primaryButtonClass}
              disabled={busy !== null}
              aria-busy={busy === 'paylink' || undefined}
              onClick={create}
            >
              {busy === 'paylink' ? 'Making the link…' : 'Create payment link'}
            </button>
          </div>
        </div>
      ) : null}
      {earlier.length ? (
        <EarlierLinks links={earlier} timeZone={timeZone} />
      ) : null}
    </section>
  );
}

function EarlierLinks({ links, timeZone }) {
  const headingId = useId();
  return (
    <div className="flex flex-col gap-3xs">
      <h4 id={headingId} className="text-admin-sm font-bold text-admin-ink">Earlier payment links</h4>
      <ul aria-labelledby={headingId} className="flex list-disc flex-col gap-3xs ps-5 text-admin-sm text-admin-ink">
        {[...links].reverse().map((link, index) => (
          <li key={link.linkId ?? index}>{linkHistoryText(link, timeZone)}</li>
        ))}
      </ul>
    </div>
  );
}

/** An operator's note that closes one flagged payment. */
function ReviewForm({ busy, onSubmit, onCancel }) {
  const sectionRef = useRef(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [serverError, setServerError] = useState(null);
  const [focusRequest, setFocusRequest] = useState(0);

  useFocusFirstError(sectionRef, focusRequest);
  useEffect(() => {
    sectionRef.current?.querySelector('input')?.focus();
  }, []);

  async function submit() {
    if (busy) return;
    const verdict = validateReviewNote(note);
    if (!verdict.ok) {
      setError(verdict.issues[0].message);
      setFocusRequest((count) => count + 1);
      return;
    }
    setError('');
    setServerError(null);
    try {
      await onSubmit(verdict.value);
    } catch (err) {
      setServerError(plannerError(err));
    }
  }

  return (
    <div ref={sectionRef} className="flex flex-col gap-xs">
      <ServerErrorSummary error={serverError} refusedTitle="The review was not saved" />
      <TextField hint="Required. What was done, such as a refund in the Stripe Dashboard. Kept with the payment and in the audit log."
        label="Review note"
        value={note}
        onChange={setNote}
        error={error}
        maxLength={INVOICE_LIMITS.reviewNote}
      />
      <div className="flex flex-wrap items-center gap-xs">
        <button type="button" className={primaryButtonClass} aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={submit}>
          <BusyLabel busy={busy} pending="Saving the review…">Save review</BusyLabel>
        </button>
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * @param {{ invoice: object, canResolve: boolean, busy: string|null,
 *           onResolve: (reviewId: string, note: string) => Promise<void> }} props
 */
export function PaymentReviews({ invoice, canResolve, busy, onResolve }) {
  const headingId = useId();
  const doneId = useId();
  const [open, setOpen] = useState(null);
  const reviews = invoice.paymentReviews ?? [];
  const waiting = reviews.filter((entry) => !entry.resolved);
  const done = reviews.filter((entry) => entry.resolved);
  if (!reviews.length) return null;
  const money = (entry) => {
    if (entry.amount === null || entry.amount === undefined) return 'a payment';
    const currency = entry.currency || invoice.currency;
    // A currency the formatter does not know still shows its amount, as
    // Stripe reported it, with its code.
    return formatMoney(entry.amount, currency)
      || `${entry.amount} ${(currency || 'unknown currency').toUpperCase()} (in the currency's smallest unit)`;
  };
  return (
    <>
      {waiting.length ? (
        <section
          aria-labelledby={headingId}
          className="flex flex-col gap-xs rounded-admin-panel border-admin-alarm border-admin-rule-alarm bg-admin-ground-alarm px-md py-sm"
        >
          <h3 id={headingId} className="text-admin-base font-bold text-admin-state-error">
            {waiting.length === 1 ? 'A payment needs review' : `${waiting.length} payments need review`}</h3>
          {waiting.map((entry) => (
            <div key={entry.reviewId} className="flex flex-col gap-3xs text-admin-sm text-admin-ink">
              <p className="font-bold">{`Stripe took ${money(entry)} for this invoice ${reviewPhrase(entry)}.`}</p>
              <p>
                It was recorded here and not applied to the invoice. Check it in the Stripe Dashboard, then refund it or record it another way.
              </p>
              {entry.paymentIntentId ? (
                <p className="wrap-anywhere font-admin-data">{`Stripe payment reference: ${entry.paymentIntentId}. Received ${localTime(entry.at)}.`}</p>
              ) : null}
              {canResolve ? (
                open === entry.reviewId ? (
                  <ReviewForm
                    busy={busy === 'review'}
                    onCancel={() => setOpen(null)}
                    onSubmit={async (note) => {
                      await onResolve(entry.reviewId, note);
                      setOpen(null);
                    }}
                  />
                ) : (
                  <div>
                    <button type="button" className={secondaryButtonClass} disabled={busy !== null} onClick={() => setOpen(entry.reviewId)}>
                      Mark reviewed
                    </button>
                  </div>
                )
              ) : (
                <p>An operator reviews it.</p>
              )}
            </div>
          ))}
        </section>
      ) : null}
      {done.length ? (
        <div className="flex flex-col gap-3xs">
          <h3 id={doneId} className="text-admin-base font-bold text-admin-ink">Reviewed payments</h3>
          <ul aria-labelledby={doneId} className="flex list-disc flex-col gap-3xs ps-5 text-admin-sm text-admin-ink">
            {done.map((entry) => (
              <li key={entry.reviewId}>{`${money(entry)}, ${reviewPhrase(entry)}. Reviewed: ${entry.note || 'no note'}`}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

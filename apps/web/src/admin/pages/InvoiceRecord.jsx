import { plannerError } from '../plannerErrors.js';
// The record of an issued invoice (issue #209), and what staff can do with
// it: email it as a PDF (part 4, InvoiceEmailForm), make a Stripe card
// payment link (part 5, InvoiceOnlinePayment), mark it paid, duplicate it into
// a new draft, and, for an operator, void it, reopen a paid one, or close a
// flagged payment.
//
// Everything here is the server's frozen copy: the number, the issue date
// and the issuer block were fixed at issue, so later settings edits do not
// show. The page above (AdminInvoiceEditor) owns the calls; this component
// owns the two small forms and states their refusals in place.
//
// The forms sit inside the editor's <form>, so their controls are plain
// buttons. A press with a field the rules refuse moves focus to that field
// and sends nothing, like every admin form.
import AdminIcon from '../components/AdminIcon.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { dueWords } from '../components/AdminInvoiceTable.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import {
  formatMoney,
  INVOICE_LIMITS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_WORDS,
  invoiceDateIn,
  paymentMethodText,
  validatePayment,
  validateReopenReason,
  validateVoidReason,
} from 'shared/invoice';
import {
  ServerErrorSummary,
  SelectField,
  TextField,
  dangerButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import { linkedRefusal, messageOf } from '../invoiceDoc.js';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import InvoiceEmailForm from './InvoiceEmailForm.jsx';
import { PayOnline, PaymentReviews, openPayLink, settlingPayLink } from './InvoiceOnlinePayment.jsx';

const panelClass = 'admin-panel min-w-0 rounded-admin-panel border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised p-md';
const termClass = 'text-admin-ink-secondary';
const valueClass = 'min-w-0 whitespace-pre-line break-words';
const numberCell = 'px-sm py-xs text-end tabular-nums whitespace-nowrap';

/** The issues a validator or the server named, keyed by field path. */
function issuesByPath(issues) {
  const map = new Map();
  for (const issue of issues ?? []) {
    if (issue.path && !map.has(issue.path)) map.set(issue.path, issue.message);
  }
  return map;
}

function fieldErrorsOf(error) {
  return issuesByPath((error?.fieldErrors ?? []).map((segment) => ({ path: segment.field, message: messageOf(segment.message) })));
}

function Row({ term, children }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <>
      <dt className={termClass}>{term}</dt>
      <dd className={valueClass}>{children}</dd>
    </>
  );
}

// The payment fields the form shows; the server names them the same way.
const PAYMENT_FIELDS = ['paidOn', 'method', 'note'];

/** Mark paid: the date it arrived, how, and an optional note. */
function MarkPaidForm({ settling, timeZone, busy, onSubmit, onCancel }) {
  const headingId = useId();
  const sectionRef = useRef(null);
  const [payment, setPayment] = useState(() => ({ paidOn: invoiceDateIn(new Date(), timeZone), method: 'bank-transfer', note: '' }));
  const [errors, setErrors] = useState(new Map());
  const [serverError, setServerError] = useState(null);
  const [focusRequest, setFocusRequest] = useState(0);
  // Refusals of the form's own checks, listed above the fields (#2616).
  // A refusal of the server is listed by ServerErrorSummary alone.
  const [attempt, setAttempt] = useState(0);

  useFocusFirstError(sectionRef, focusRequest);

  // The button that opened the form is gone, so the keyboard starts here.
  useEffect(() => {
    sectionRef.current?.querySelector('input, select')?.focus();
  }, []);

  async function submit() {
    if (busy) return;
    const verdict = validatePayment(payment, { today: invoiceDateIn(new Date(), timeZone) });
    if (!verdict.ok) {
      setErrors(issuesByPath(verdict.issues));
      setServerError(null);
      setAttempt((count) => count + 1);
      return;
    }
    setErrors(new Map());
    setServerError(null);
    setAttempt(0);
    try {
      await onSubmit(verdict.value);
    } catch (err) {
      setServerError(linkedRefusal(plannerError(err), err, PAYMENT_FIELDS));
      setErrors(fieldErrorsOf(err));
      if (err?.fieldErrors?.some((segment) => PAYMENT_FIELDS.includes(segment.field))) setFocusRequest((count) => count + 1);
    }
  }

  const set = (patch) => setPayment((current) => ({ ...current, ...patch }));
  return (
    <section ref={sectionRef} aria-labelledby={headingId} className="flex flex-col gap-sm border-admin-rule-hairline border-t-admin-hairline pt-sm">
      <h3 id={headingId} className="text-admin-base font-bold text-admin-ink">Record a payment</h3>
      {settling ? (
        <p className="text-admin-sm text-admin-ink">A bank payment through Stripe is on its way. Record a payment here only if the money came another way. If the bank payment also arrives, it is flagged for review.</p>
      ) : null}
      <FormErrorSummary formRef={sectionRef} attempt={attempt} active={attempt > 0} />
      <ServerErrorSummary error={serverError} refusedTitle="The payment was not recorded" formRef={sectionRef} />
      <div className="flex flex-wrap items-start gap-sm">
        <TextField
          label="Date paid"
          type="date"
          value={payment.paidOn}
          onChange={(value) => set({ paidOn: value })}
          error={errors.get('paidOn')}
          className="sm:max-w-[16rem]"
        />
        <SelectField
          label="Method"
          value={payment.method}
          onChange={(value) => set({ method: value })}
          error={errors.get('method')}
          options={PAYMENT_METHODS.map((method) => ({ value: method, label: PAYMENT_METHOD_WORDS[method] }))}
        />
      </div>
      <TextField hint="Optional. Such as a check number or a bank reference."
        label="Payment note"
        value={payment.note}
        onChange={(value) => set({ note: value })}
        error={errors.get('note')}
        maxLength={INVOICE_LIMITS.paymentNote}
      />
      <div className="flex flex-wrap items-center gap-xs">
        <button type="button" className={primaryButtonClass} disabled={busy} aria-busy={busy || undefined} onClick={submit}>
          <BusyLabel busy={busy} pending="Recording the payment…">Record payment</BusyLabel>
        </button>
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

/**
 * An operator's action that needs a reason: Void (on the alarm ground; the
 * number stays used) and Reopen (a paid invoice back to issued; the payment
 * is kept in the history). A press with no reason moves focus to the field.
 */
function ReasonForm({ title, explanation, label, hint, maxLength, validate, confirmLabel, busyLabel, errorTitle, alarm, busy, onSubmit, onCancel }) {
  const headingId = useId();
  const sectionRef = useRef(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [serverError, setServerError] = useState(null);
  const [focusRequest, setFocusRequest] = useState(0);

  useFocusFirstError(sectionRef, focusRequest);

  // The button that opened the form is gone, so the keyboard starts here.
  useEffect(() => {
    sectionRef.current?.querySelector('input')?.focus();
  }, []);

  async function submit() {
    if (busy) return;
    const verdict = validate(reason);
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
      setServerError(linkedRefusal(plannerError(err), err, ['reason']));
      const refused = err?.fieldErrors?.find((segment) => segment.field === 'reason');
      if (refused) {
        setError(messageOf(refused.message));
        setFocusRequest((count) => count + 1);
      }
    }
  }

  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      className={alarm
        ? 'flex flex-col gap-xs rounded-admin-panel border-admin-alarm border-admin-rule-alarm bg-admin-ground-alarm px-md py-sm'
        : 'flex flex-col gap-xs rounded-admin-panel border-admin-hairline border-admin-rule-strong bg-admin-ground-raised px-md py-sm'}
    >
      <h3 id={headingId} className={`text-admin-base font-bold ${alarm ? 'text-admin-state-error' : 'text-admin-ink'}`}>{title}</h3>
      <p className="text-admin-sm text-admin-ink">{explanation}</p>
      <ServerErrorSummary error={serverError} title={errorTitle} formRef={sectionRef} />
      <TextField
        label={label}
        hint={hint}
        value={reason}
        onChange={setReason}
        error={error}
        maxLength={maxLength}
      />
      <div className="flex flex-wrap items-center gap-xs">
        <button type="button" className={alarm ? dangerButtonClass : primaryButtonClass} disabled={busy} aria-busy={busy || undefined} onClick={submit}>
          <BusyLabel busy={busy} pending={busyLabel}>{confirmLabel}</BusyLabel>
        </button>
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={onCancel}>
          Keep it
        </button>
      </div>
    </section>
  );
}

/** The payments a reopen undid, oldest first. */
function PaymentHistory({ history }) {
  const headingId = useId();
  if (!history?.length) return null;
  return (
    <div className="flex flex-col gap-3xs">
      <h3 id={headingId} className="text-admin-base font-bold text-admin-ink">Earlier payments</h3>
      <ul aria-labelledby={headingId} className="flex list-disc flex-col gap-3xs ps-5 text-admin-sm text-admin-ink">
        {history.map((entry, index) => (
          <li key={`${entry.paidOn}-${index}`}>
            <span className="tabular-nums">{dueWords(entry.paidOn)}</span>
            {`, ${paymentMethodText(entry) || 'Other'}`}
            {entry.note ? `, ${entry.note}` : ''}
            {`. Reopened: ${entry.reason || 'no reason given'}`}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** How each email of the PDF ended, in words. */
const SEND_STATUS_WORDS = Object.freeze({
  sent: 'Sent',
  failed: 'Not sent',
  uncertain: 'May have been sent',
  sending: 'Sending',
});

/** "Oct 20, 2026, 2:05 PM" on the reader's clock. */
function sendTime(iso) {
  const ms = Date.parse(iso ?? '');
  if (!Number.isFinite(ms)) return 'an unknown time';
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Each email of the PDF, newest first. */
function EmailHistory({ sends }) {
  const headingId = useId();
  if (!sends?.length) return null;
  return (
    <div className="flex flex-col gap-3xs">
      <h3 id={headingId} className="text-admin-base font-bold text-admin-ink">Emails sent</h3>
      <ul aria-labelledby={headingId} className="flex list-disc flex-col gap-3xs ps-5 text-admin-sm text-admin-ink">
        {[...sends].reverse().map((entry, index) => (
          <li key={entry.sendId ?? index}>
            {`${SEND_STATUS_WORDS[entry.status] ?? 'May have been sent'}: ${sendTime(entry.at)}, to ${entry.to}${entry.cc ? `, copy to ${entry.cc}` : ''}.`}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * @param {{ invoice: object, canVoid: boolean, canReopen: boolean, timeZone?: string, busy: string|null,
 *           onMarkPaid: (payment: object) => Promise<void>, onVoid: (reason: string) => Promise<void>,
 *           onReopen: (reason: string) => Promise<void>, onDuplicate: () => void,
 *           onPreviewEmail: (input: object) => Promise<object>, onSendEmail: (input: object) => Promise<void>,
 *           cardPayments?: object, onCreatePayLink: () => Promise<void>,
 *           onResolveReview: (reviewId: string, note: string) => Promise<void> }} props
 */
export default function InvoiceRecord({
  invoice, canVoid, canReopen, timeZone, busy, onMarkPaid, onVoid, onReopen, onDuplicate, onPreviewEmail, onSendEmail,
  cardPayments, onCreatePayLink, onResolveReview,
}) {
  const headingId = useId();
  const [open, setOpen] = useState(null);
  const issuer = invoice.issuer ?? {};
  const status = invoice.status;

  return (
    <section aria-labelledby={headingId} className={panelClass}>
      <div className="mb-sm border-admin-rule-hairline border-b-admin-hairline pb-sm">
        <h2 id={headingId} className="font-admin-ui text-admin-lg font-bold text-admin-ink">Invoice record</h2>
        <p className="mt-3xs text-admin-sm text-admin-ink-secondary">
          Fixed when the invoice was issued. Later changes to the invoice settings do not change it.
        </p>
      </div>
      <div className="flex flex-col gap-md">
        <PaymentReviews invoice={invoice} canResolve={canVoid} busy={busy} onResolve={onResolveReview} />
        <dl className="grid max-w-[40rem] grid-cols-[minmax(8rem,auto)_1fr] gap-x-md gap-y-3xs text-admin-base">
          <Row term="Number"><span className="font-admin-data">{invoice.number}</span></Row>
          <Row term="Issue date"><span className="tabular-nums">{dueWords(invoice.issueDate)}</span></Row>
          <Row term="Due date">{invoice.dueDate ? <span className="tabular-nums">{dueWords(invoice.dueDate)}</span> : 'On receipt'}</Row>
          <Row term="From">{issuer.name}</Row>
          <Row term="Address">{issuer.address}</Row>
          <Row term="Email">{issuer.email}</Row>
          <Row term="Tax ID">{issuer.taxId}</Row>
          <Row term="How to pay">{issuer.paymentInstructions}</Row>
          <Row term="Bill to">{invoice.billTo?.name}</Row>
          <Row term="Billing contact">{invoice.billTo?.contactName}</Row>
          <Row term="Billing email">{invoice.billTo?.email}</Row>
          <Row term="Billing address">{invoice.billTo?.address}</Row>
          <Row term="Reference">{invoice.reference}</Row>
          <Row term="Notes">{invoice.notes}</Row>
          {invoice.payment ? (
            <>
              <Row term="Paid on"><span className="tabular-nums">{dueWords(invoice.payment.paidOn)}</span></Row>
              <Row term="Method">{paymentMethodText(invoice.payment) || 'Other'}</Row>
              <Row term="Payment note">{invoice.payment.note}</Row>
            </>
          ) : null}
          {invoice.voided ? <Row term="Void reason">{invoice.voided.reason}</Row> : null}
        </dl>
        <div role="region" aria-label="Invoice lines" tabIndex={0} className="overflow-auto">
          <table className="w-full text-start text-admin-sm">
            <caption className="sr-only">Invoice lines</caption>
            <thead><tr>{['Description', 'Quantity', 'Unit price', 'Amount'].map((label, index) => <th key={label} scope="col" className={`px-sm py-xs ${index ? 'text-end' : 'text-start'}`}>{label}</th>)}</tr></thead>
            <tbody>{(invoice.lines ?? []).map((line, index) => <tr key={index} className="border-b-admin-hairline border-admin-rule-hairline"><td className="px-sm py-xs">{line.description}</td><td className={numberCell}>{line.quantity}</td><td className={numberCell}>{formatMoney(line.unitAmount, invoice.currency)}</td><td className={numberCell}>{formatMoney(line.amount, invoice.currency)}</td></tr>)}</tbody>
          </table>
        </div>
        <dl className="grid max-w-[40rem] grid-cols-[1fr_auto] gap-x-md gap-y-xs text-admin-base tabular-nums [&>dd]:text-end">
          <Row term="Subtotal">{formatMoney(invoice.totals?.subtotal ?? 0, invoice.currency)}</Row>
          {(invoice.adjustments ?? []).map((row, index) => <Row key={index} term={row.label || (row.kind === 'discount' ? 'Discount' : 'Tax')}>{row.kind === 'discount' ? '−' : ''}{formatMoney(row.amount, invoice.currency)}</Row>)}
          <Row term="Total">{formatMoney(invoice.totals?.total ?? 0, invoice.currency)}</Row>
        </dl>
        <PaymentHistory history={invoice.paymentHistory} />
        <PayOnline invoice={invoice} cardPayments={cardPayments} timeZone={timeZone} busy={busy} onCreatePayLink={onCreatePayLink} />
        <EmailHistory sends={invoice.emailSends} />
        {status === 'void' ? (
          <p className="text-admin-sm text-admin-ink-secondary">
            {invoice.number} stays used. It is never given to another invoice. To bill again, duplicate this invoice as a new draft.
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-xs">
          {(status === 'issued' || status === 'paid') && open !== 'email' ? (
            <button type="button" className={secondaryButtonClass} disabled={busy !== null} onClick={() => setOpen('email')}>
              Email invoice
            </button>
          ) : null}
          {status === 'issued' && open !== 'paid' ? (
            <button type="button" className={secondaryButtonClass} disabled={busy !== null} onClick={() => setOpen('paid')}>
              Mark paid
            </button>
          ) : null}
          <button type="button" className={`${secondaryButtonClass} inline-flex items-center gap-xs`} disabled={busy !== null} aria-busy={busy === 'duplicate' || undefined} onClick={onDuplicate}>
            <AdminIcon name="copy" />
            <BusyLabel busy={busy === 'duplicate'} pending="Duplicating the invoice…">Duplicate as a new draft</BusyLabel>
          </button>
          {status === 'paid' && canReopen && open !== 'reopen' ? (
            <button type="button" className={secondaryButtonClass} disabled={busy !== null} onClick={() => setOpen('reopen')}>
              Reopen this invoice
            </button>
          ) : null}
          {status !== 'void' && canVoid && open !== 'void' ? (
            <button type="button" className={`${dangerButtonClass} ms-auto`} disabled={busy !== null} onClick={() => setOpen('void')}>
              Void this invoice
            </button>
          ) : null}
        </div>
        {status !== 'void' && !canVoid ? (
          <p className="text-admin-sm text-admin-ink-secondary">
            Only an operator can void an invoice or reopen a paid one. To correct this one, ask an operator to void it, then duplicate it.
          </p>
        ) : null}

        {open === 'email' && (status === 'issued' || status === 'paid') ? (
          <InvoiceEmailForm
            invoice={invoice}
            busy={busy === 'email'}
            onCancel={() => setOpen(null)}
            onPreview={onPreviewEmail}
            onSend={async (input) => {
              await onSendEmail(input);
              setOpen(null);
            }}
          />
        ) : null}
        {open === 'paid' && status === 'issued' ? (
          <MarkPaidForm
            settling={settlingPayLink(invoice) !== null}
            timeZone={timeZone}
            busy={busy === 'paid'}
            onCancel={() => setOpen(null)}
            onSubmit={async (payment) => {
              await onMarkPaid(payment);
              setOpen(null);
            }}
          />
        ) : null}
        {open === 'void' && status !== 'void' ? (
          <ReasonForm
            alarm
            title={`Void ${invoice.number}?`}
            explanation={`The invoice stays in the list as Void, and its number is never given to another invoice. A void cannot be undone. To bill again, duplicate it as a new draft.${
              openPayLink(invoice) ? ' The open payment link closes too.' : ''}${
              settlingPayLink(invoice) ? ' A bank payment is on its way and cannot be stopped here. If it arrives, it is flagged for review.' : ''}`}
            label="Reason"
            hint="Required. Kept with the invoice and in the audit log."
            maxLength={INVOICE_LIMITS.voidReason}
            validate={validateVoidReason}
            confirmLabel={`Void ${invoice.number}`}
            busyLabel="Voiding the invoice…"
            errorTitle="The invoice was not voided"
            busy={busy === 'void'}
            onCancel={() => setOpen(null)}
            onSubmit={async (reason) => {
              await onVoid(reason);
              setOpen(null);
            }}
          />
        ) : null}
        {open === 'reopen' && status === 'paid' ? (
          <ReasonForm
            title={`Reopen ${invoice.number}?`}
            explanation={`The invoice goes back to Issued, so it can be paid again. The payment is not deleted: it moves to Earlier payments with your reason.${
              invoice.payment?.via === 'stripe' ? ' The payment stays in Stripe. Refund it in the Stripe Dashboard if the money goes back.' : ''}`}
            label="Reason for reopening"
            hint="Required. Such as a bounced check. Kept with the payment and in the audit log."
            maxLength={INVOICE_LIMITS.reopenReason}
            validate={validateReopenReason}
            confirmLabel={`Reopen ${invoice.number}`}
            busyLabel="Reopening the invoice…"
            errorTitle="The invoice was not reopened"
            busy={busy === 'reopen'}
            onCancel={() => setOpen(null)}
            onSubmit={async (reason) => {
              await onReopen(reason);
              setOpen(null);
            }}
          />
        ) : null}
      </div>
    </section>
  );
}

import TextDisclosure from './TextDisclosure.jsx';
// Announcement email (issues #202, #203, #490, #496, #497): write, preview,
// test, confirm, send, saved messages, and the send history, on the
// Announcements page.
//
// THE FLOW. Staff write a subject, a message, and an optional link, and
// pick an audience. "Preview email" asks the server to resolve the audience
// and render the email; nothing is stored and nothing is sent. The preview
// names the recipient count, the sender, and where the unsubscribe link
// goes. "Send test" mails one copy to the person in "Send the test to".
// "Send to N recipients" opens a confirmation that repeats the count; only
// its own button sends. Any edit after the preview drops the preview, so a
// confirmation always matches what was shown. The server checks that too
// (functions/src/announcements/sends.cjs): its receipt binds the send to
// the previewed audience and content.
//
// SENDING IN CHUNKS. The server sends 200 recipients per call. This
// component calls again until the send record says it is done, and shows
// the progress in a status line. If the page closes part way, the send
// stays in the history as "Sending" with a "Continue sending" control;
// the send-once keys mean a continued send never mails anyone twice.
//
// RETRY. A send whose provider failed for a time (an outage or a rate
// limit) keeps those addresses. "Retry N failed addresses" loads the
// message and limits the next preview and send to them (`retryOf`). The
// server allows one retry per send, so the history offers it once.
//
// THE HISTORY (issue #497) is a summary: counts, the audience and the
// sender, never a recipient address or the message. It pages 20 at a time,
// newest first. "Show details" reads one send's frozen content and failed
// addresses from getAnnouncementSend, which writes an admin_logs row for
// the read; "Use this message" and a retry read the content the same way.
// The details link to that send's recipient rows in the email log. A send
// recorded before those rows carried its id has no such link; the details
// say its rows are in the email log under the source Announcement.
//
// A HOLD (issue #671): the server refuses announcement email while too much of
// the site's mail bounces or is reported as spam. Near the event it answers
// `canSendAnyway` to an Owner, who can then send over the hold after a warning.
//
// SAVED MESSAGES (issue #496) live in AnnouncementSavedMessages. A load
// replaces the subject, message and link, keeps the audience, and drops
// any preview. A draft counts as edited when its content differs from the
// last content loaded or saved.
//
// THE PREVIEW renders the server's HTML only through buildPreviewDoc in an
// <iframe sandbox="">, as the email log does, with the plain text beside it.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { contentLanguages } from 'shared/contentLanguages';
import { zoneLabel } from '../../lib/eventTime.js';
import { useAdminApi } from '../adminApi.js';
import AdminIconControl from './AdminIconControl.jsx';
import { communicationsError } from './communicationsErrors.js';
import { messageOf } from '../invoiceDoc.js';
import FormErrorSummary from './FormErrorSummary.jsx';
import { buildPreviewDoc } from '../emailPreview.js';
import {
  Notice,
  Panel,
  SelectField,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  linkButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from './formControls.jsx';
import { AdminLoadingState, StatusBadge } from './adminChrome.jsx';
import AnnouncementSavedMessages from './AnnouncementSavedMessages.jsx';
import TestRecipientField from './TestRecipientField.jsx';
import BusyLabel, { COUNT_STALLED_WORDS } from '../../components/BusyLabel.jsx';

const EMPTY_DRAFT = {
  audience: '', subject: '', message: '', linkUrl: '', linkLabel: '', spanishSubject: '', spanishMessage: '', spanishLinkLabel: '',
};
/** A safety bound on the continue loop: far above 5,000 / 200 calls. */
const MAX_CALLS = 60;
const BUSY_WAIT_MS = 3000;

const plural = (n, one, many) => `${Number(n).toLocaleString('en-US')} ${n === 1 ? one : many}`;
const recipients = (n) => plural(n, 'recipient', 'recipients');

const STATUS_WORDS = Object.freeze({
  sent: { label: 'Sent', tone: 'ok' },
  sending: { label: 'Sending', tone: 'caution' },
  // A scheduled attendee reminder that will send no more: its reminder day
  // ended, or staff approved new wording (functions/src/reminders).
  stopped: { label: 'Stopped', tone: 'caution' },
});

/** "Oct 19, 2026, 2:05 PM EDT" on the event clock, or the reader's own. */
function formatWhen(ms, timeZone) {
  if (!Number.isFinite(ms)) return null;
  const instant = new Date(ms);
  const options = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  let text;
  let zone = timeZone;
  try {
    text = new Intl.DateTimeFormat('en-US', { timeZone, ...options }).format(instant);
  } catch {
    text = new Intl.DateTimeFormat('en-US', options).format(instant);
    zone = undefined;
  }
  const label = zoneLabel(zone, instant);
  return label ? `${text} ${label}` : text;
}

/** Says that this message already went to people on the list (#2411). */
function alreadySentSentence({ count, at, by }, total, timeZone) {
  const who = count === total
    ? (total === 1 ? 'this person' : `all ${total} of these people`)
    : `${count} of these ${total} people`;
  const when = formatWhen(at, timeZone);
  return `This message was already sent to ${who}${when ? `, last on ${when}` : ''}${by ? `, by ${by}` : ''}. If you send it again, ${count === 1 ? 'that person gets' : 'they get'} a second copy.`;
}

/** The counts of one send as sentences, omitting zeros after the first. */
export function countsSentence(send) {
  const { counts = {}, total = 0, processed = 0 } = send;
  const parts = [`Sent to ${plural(counts.sent ?? 0, 'recipient', 'recipients')} of ${plural(total, 'address', 'addresses')}.`];
  if (counts.failed) parts.push(`${plural(counts.failed, 'message', 'messages')} failed.`);
  if (counts.uncertain) parts.push(`${plural(counts.uncertain, 'message has', 'messages have')} an unknown result.`);
  if (counts.skipped) parts.push(`${plural(counts.skipped, 'recipient was', 'recipients were')} already handled.`);
  if (counts.suppressed) parts.push(`${plural(counts.suppressed, 'address', 'addresses')} unsubscribed during the send.`);
  if (send.status === 'sending') parts.push(`${plural(Math.max(0, total - processed), 'address is', 'addresses are')} still to send.`);
  if (send.status === 'stopped') parts.push(`${plural(Math.max(0, total - processed), 'address was', 'addresses were')} not sent.`);
  return parts.join(' ');
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const CONTENT_FIELDS = Object.freeze(['subject', 'message', 'linkUrl', 'linkLabel', 'spanishSubject', 'spanishMessage', 'spanishLinkLabel']);
const SPANISH_FIELDS = Object.freeze(['spanishSubject', 'spanishMessage', 'spanishLinkLabel']);
const contentKey = (draft) => JSON.stringify(CONTENT_FIELDS.map((field) => draft[field]));
// Matches no draft: saved content that could not be read back.
const UNREAD_BASELINE = 'unread';
const hasContent = (draft) => CONTENT_FIELDS.some((field) => draft[field].trim() !== '');

function absoluteWebAddress(value) {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/**
 * What a preview needs that the draft lacks, by field, in the organizer's
 * words (issue #2001). The server checks the same rules again
 * (functions/src/announcements/compose.cjs validateDraft); this check only
 * keeps a request with blank required text from leaving the page.
 */
export function draftProblems(draft) {
  const problems = {};
  if (!draft.subject.trim()) problems.subject = 'Write a subject for the email.';
  if (!draft.message.trim()) problems.message = 'Write the message that recipients will read.';
  const url = draft.linkUrl.trim();
  const label = draft.linkLabel.trim();
  if (url && !absoluteWebAddress(url)) problems.linkUrl = 'Enter a full web address that starts with https://.';
  else if (!url && label) problems.linkUrl = 'Enter the web address the button opens, or clear the button label.';
  if (url && !label) problems.linkLabel = 'Write a label for the button, or clear the button link.';
  // The Spanish version is optional, but all or nothing.
  const esSubject = (draft.spanishSubject ?? '').trim();
  const esMessage = (draft.spanishMessage ?? '').trim();
  const esLabel = (draft.spanishLinkLabel ?? '').trim();
  if (esSubject || esMessage) {
    if (!esSubject) problems.spanishSubject = 'Write the Spanish subject, or clear the Spanish message.';
    if (!esMessage) problems.spanishMessage = 'Write the Spanish message, or clear the Spanish subject.';
    if ((url || label) && !esLabel) problems.spanishLinkLabel = 'Write the button label in Spanish.';
  }
  if (esLabel && (!(esSubject || esMessage) || !(url || label))) {
    problems.spanishLinkLabel = 'Clear the Spanish button label: it needs a Spanish version and a button link.';
  }
  return problems;
}

function draftBody(draft) {
  return {
    subject: draft.subject,
    message: draft.message,
    ...(draft.linkUrl.trim() || draft.linkLabel.trim() ? { linkUrl: draft.linkUrl, linkLabel: draft.linkLabel } : {}),
    ...Object.fromEntries(SPANISH_FIELDS.filter((field) => (draft[field] ?? '').trim()).map((field) => [field, draft[field]])),
  };
}

function PreviewFrame({ html, text, title = 'Email preview' }) {
  const srcDoc = useMemo(() => (html ? buildPreviewDoc(html, { fitWidth: true }) : null), [html]);
  return (
    <div className="flex flex-col gap-xs">
      {srcDoc ? (
        <>
          <iframe
            sandbox=""
            srcDoc={srcDoc}
            referrerPolicy="no-referrer"
            title={title}
            className="block h-[28rem] w-full rounded-admin border-admin-hairline border-admin-rule-hairline [color-scheme:light]"
          />
          <p className="text-admin-xs text-admin-ink-secondary">Links are inactive and images are hidden.</p>
        </>
      ) : (
        <p className="text-admin-sm text-admin-ink">The formatted preview is unavailable. The text preview is shown below.</p>
      )}
      <TextDisclosure title="Text preview" defaultOpen={!srcDoc} className="text-admin-sm" titleClassName="admin-target cursor-pointer font-semibold text-admin-ink">
        <pre className="mt-2xs max-h-[24rem] overflow-auto whitespace-pre-wrap break-words font-admin-ui text-admin-sm text-admin-ink">
          {text}
        </pre>
      </TextDisclosure>
    </div>
  );
}

/** How many failures the record kept, and how many there were in all. */
function failureCounts(send) {
  const shown = send.failures.length;
  const all = (send.counts?.failed ?? 0) + (send.counts?.uncertain ?? 0);
  return { shown, all, cut: all > shown };
}

/** What an Owner reads before an email goes out over a hold. */
const HOLD_WARNING = 'Announcement email is on hold. If more emails bounce or are reported as spam, the email service can stop all email from this site, sign-in codes and tickets included. Support is told that you sent this one.';

/** "Continue sending", which asks first when the rest would go out over a hold. */
function ContinueControl({ send, overHold, busy, blocked, onContinue }) {
  const [asking, setAsking] = useState(false);
  const questionRef = useRef(null);
  const buttonRef = useRef(null);
  useEffect(() => { if (asking) questionRef.current?.focus(); }, [asking]);
  const run = (over) => { if (!blocked) onContinue(send, over); };
  if (!overHold || !asking) {
    return (
      <button
        type="button"
        ref={buttonRef}
        className={linkButtonClass}
        aria-disabled={blocked ? 'true' : undefined}
        onClick={() => { if (overHold) setAsking(true); else run(false); }}
      >
        <BusyLabel busy={busy} measured pending="Continuing the send…">{overHold ? 'Send the rest anyway' : 'Continue sending'}</BusyLabel>
      </button>
    );
  }
  return (
    <section aria-label="Send the rest of this email" className="flex flex-col gap-xs rounded-admin-panel border-admin-strong border-admin-rule-strong px-md py-sm">
      <p ref={questionRef} tabIndex={-1} className="text-admin-sm text-admin-ink focus:outline-none">{HOLD_WARNING}</p>
      <div className="flex flex-wrap gap-xs">
        <button type="button" className={primaryButtonClass} aria-busy={busy ? 'true' : undefined} aria-disabled={blocked ? 'true' : undefined} onClick={() => run(true)}>
          <BusyLabel busy={busy} measured pending="Continuing the send…">Send the rest anyway</BusyLabel>
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => { setAsking(false); requestAnimationFrame(() => buttonRef.current?.focus()); }}
        >
          Go back
        </button>
      </div>
    </section>
  );
}

/** One send's frozen content and failed addresses, from getAnnouncementSend. */
function SendDetail({ send, state, regionId }) {
  let body;
  if (!state || state.status === 'loading') {
    body = <AdminLoadingState label="Loading the send…" />;
  } else if (state.status === 'error') {
    body = <Notice tone="error" message={communicationsError(state.error, 'This email could not be loaded. Close the details and try again.')} />;
  } else {
    const detail = state.send;
    const failures = failureCounts(detail);
    body = (
      <>
        <p className="text-admin-sm text-admin-ink">
          This preview uses a sample unsubscribe link. Open the email log to see each recipient’s message.
        </p>
        {send.recipientRowsLinked ? (
          <p className="text-admin-sm">
            <Link
              to={`/admin/email-log?send=${encodeURIComponent(send.id)}`}
              className="admin-target font-semibold text-admin-ink underline underline-offset-2"
            >
              Open the recipient messages in the email log
            </Link>
          </p>
        ) : (
          <p className="text-admin-sm text-admin-ink">
            Find these messages in the email log with the Announcement filter.
          </p>
        )}
        <dl className="grid grid-cols-[max-content_1fr] gap-x-sm gap-y-3xs text-admin-sm">
          <dt className="font-semibold text-admin-ink">Subject</dt>
          <dd className="text-admin-ink">{detail.renderedSubject}</dd>
        </dl>
        <PreviewFrame html={detail.html} text={detail.text} />
        {detail.failures.length > 0 ? (
          <TextDisclosure title={failures.cut
            ? `Failed addresses (first ${failures.shown} of ${failures.all.toLocaleString('en-US')})`
            : `Failed addresses (${failures.shown})`} className="text-admin-sm" titleClassName="admin-target cursor-pointer font-semibold text-admin-ink">
            {failures.cut ? (
              <p className="mt-2xs text-admin-ink-secondary">
                {`This list keeps the first ${failures.shown} failures. The email log has every recipient message of this send.`}
              </p>
            ) : null}
            <ul className="mt-2xs flex flex-col gap-3xs">
              {detail.failures.map((failure, index) => (
                <li key={`${failure.email}-${index}`} className="break-words">
                  <span className="font-admin-data text-admin-ink-data">{failure.email}</span>
                  {': Delivery failed. Check the email address before trying again.'}
                </li>
              ))}
            </ul>
          </TextDisclosure>
        ) : null}
      </>
    );
  }
  return (
    <section id={regionId} aria-label={`${send.subject}: details`} className="mt-xs flex flex-col gap-xs">
      {body}
    </section>
  );
}

function SendHistory({
  sends, timeZone, onReuse, onRetry, onContinue, continuingId, sending, overHold, openId, details, onToggle, rowRefs, onCompose,
}) {
  if (sends.length === 0) {
    return <div className="flex flex-col items-start gap-xs"><p className="text-admin-sm text-admin-ink-secondary">Write an announcement to tell people what is new.</p><button type="button" className={secondaryButtonClass} onClick={onCompose}>Write announcement</button></div>;
  }
  return (
    <ul className="flex flex-col">
      {sends.map((send) => {
        const word = STATUS_WORDS[send.status] ?? { label: 'Status unavailable', tone: 'neutral' };
        const when = formatWhen(send.createdAt, timeZone);
        const open = openId === send.id;
        const regionId = `announcement-send-${send.id}`;
        return (
          <li
            key={send.id}
            ref={(node) => { if (node) rowRefs.current.set(send.id, node); else rowRefs.current.delete(send.id); }}
            tabIndex={-1}
            className="flex flex-col gap-3xs border-b-admin-hairline border-admin-rule-hairline py-sm last:border-b-0 focus:outline-none"
          >
            <div className="flex flex-wrap items-center gap-x-sm gap-y-2xs">
              <StatusBadge tone={word.tone}>{word.label}</StatusBadge>
              <span className="font-semibold text-admin-ink">{send.subject}</span>
            </div>
            <p className="font-admin-data text-admin-xs text-admin-ink-data">
              {send.audienceLabel}
              {when ? ` · ${when}` : ''}
              {send.scheduled ? ' · Scheduled attendee reminder' : ''}
            </p>
            <p className="text-admin-sm text-admin-ink">{countsSentence(send)}</p>
            {send.scheduled && send.status === 'sending' ? (
              <p className="text-admin-sm text-admin-ink-secondary">
                Remaining reminders are scheduled for daytime hours.
              </p>
            ) : null}
            {send.auditGaps > 0 ? (
              <p className="text-admin-sm text-admin-state-caution">
                {`Details are unavailable for ${plural(send.auditGaps, 'message', 'messages')}. The delivery counts are shown above.`}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-xs">
              <AdminIconControl className={linkButtonClass} aria-expanded={open} aria-controls={open ? regionId : undefined} onClick={() => onToggle(send)} label={open ? 'Hide details' : 'Show details'} icon={open ? 'collapse' : 'expand'} />
              <button type="button" className={linkButtonClass} onClick={() => onReuse(send)}>
                Use this message
              </button>
              {send.status === 'sent' && send.retryCount > 0 && !send.retriedBy ? (
                <button type="button" className={linkButtonClass} onClick={() => onRetry(send)}>
                  {`Retry ${plural(send.retryCount, 'failed address', 'failed addresses')}`}
                </button>
              ) : null}
              {send.status === 'sending' && !send.scheduled ? (
                <ContinueControl send={send} overHold={overHold} busy={continuingId === send.id} blocked={sending || send.busy} onContinue={onContinue} />
              ) : null}
            </div>
            {open ? <SendDetail send={send} state={details[send.id]} regionId={regionId} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** One live sentence per server batch; the native bar adds no live region. */
function SendProgress({ send }) {
  const lineId = useId();
  const active = send !== null;
  const [showBar, setShowBar] = useState(false);
  const processed = send?.processed ?? 0;
  const total = send?.total ?? 0;
  const countKey = send ? `${send.id}:${processed}` : null;
  const [count, setCount] = useState({ key: countKey, stalled: false });
  if (count.key !== countKey) setCount({ key: countKey, stalled: false });

  useEffect(() => {
    setShowBar(false);
    if (!active) return undefined;
    // A measured send can run normally for minutes; it is not a held-up read.
    const timer = setTimeout(() => setShowBar(true), 1000);
    return () => clearTimeout(timer);
  }, [active]);

  useEffect(() => {
    if (countKey === null) return undefined;
    const timer = setTimeout(() => {
      setCount((current) => current.key === countKey ? { ...current, stalled: true } : current);
    }, 10000);
    return () => clearTimeout(timer);
  }, [countKey]);

  return (
    <div className={send ? 'flex flex-col gap-2xs' : 'sr-only'}>
      <p id={lineId} role="status" className="text-admin-sm text-admin-ink">
        {send ? `Sending. ${plural(processed, 'address', 'addresses')} of ${total.toLocaleString('en-US')} handled.` : ''}
        {send && count.stalled ? ` ${COUNT_STALLED_WORDS} Keep this page open while sending continues.` : ''}
      </p>
      {send && total > 0 && showBar ? (
        <progress
          aria-labelledby={lineId}
          value={Math.min(processed, total)}
          max={total}
          className="h-2 w-full max-w-xl accent-admin-action"
        />
      ) : null}
    </div>
  );
}

/** @param {{ openedDraft?: object | null }} props content another page wrote, as an unsent draft */
export default function AnnouncementEmailComposer({ openedDraft = null }) {
  const call = useAdminApi();
  const { showToast } = useToast();
  const { eventConfig } = useEventConfig();
  const timeZone = typeof eventConfig?.timezone === 'string' && eventConfig.timezone ? eventConfig.timezone : undefined;

  const [history, setHistory] = useState(null); // { sends, nextCursor, audiences, channel }
  const [historyError, setHistoryError] = useState(null);
  const [draft, setDraft] = useState(() => ({ ...EMPTY_DRAFT, ...openedDraft }));
  const [preview, setPreview] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(null); // 'preview' | 'test' | 'send' | null
  const [testTo, setTestTo] = useState('');
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [continuingId, setContinuingId] = useState(null);
  const [retry, setRetry] = useState(null); // { id, count, subject } of the send to retry
  const [restoreEmail, setRestoreEmail] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [restoreAsked, setRestoreAsked] = useState(false);
  const restoreHeadingRef = useRef(null);
  const restoreButtonRef = useRef(null);
  // Set by a press that swaps the button and the question; typing in the
  // field also closes the question, and keeps its focus.
  const moveRestoreFocus = useRef(false);
  useEffect(() => {
    if (!moveRestoreFocus.current) return;
    moveRestoreFocus.current = false;
    (restoreAsked ? restoreHeadingRef : restoreButtonRef).current?.focus();
  }, [restoreAsked]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [focusSendId, setFocusSendId] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [details, setDetails] = useState({}); // id -> { status, send?, error? }
  // The saved message the draft came from, and the content it had then.
  const [loaded, setLoaded] = useState(null); // { id, name }
  const [baseline, setBaseline] = useState(() => contentKey(EMPTY_DRAFT));
  // After a refused preview, each field shows what it still needs until it has it.
  const [checked, setChecked] = useState(false);
  // Each refused preview lists the marked fields at the top of the form and
  // moves focus there (#2616).
  const [attempt, setAttempt] = useState(0);
  const formRef = useRef(null);

  const previewHeadingRef = useRef(null);
  const confirmHeadingRef = useRef(null);
  const resultRef = useRef(null);
  const errorRef = useRef(null);
  const sendButtonRef = useRef(null);
  const subjectRef = useRef(null);
  const rowRefs = useRef(new Map());
  const detailsRef = useRef({});

  const loadHistory = useCallback(async () => {
    try {
      const response = await call('listAnnouncementSends', {});
      setHistory({
        sends: Array.isArray(response.sends) ? response.sends : [],
        nextCursor: response.nextCursor ?? null,
        audiences: Array.isArray(response.audiences) ? response.audiences : [],
        channel: response.channel ?? null,
      });
      setHistoryError(null);
      // A send in progress changes its failures: read details again.
      detailsRef.current = {};
      setDetails({});
      setOpenId(null);
    } catch (err) {
      setHistoryError(err);
    }
  }, [call]);

  useEffect(() => { loadHistory(); }, [loadHistory]);

  // The first audience the server lists is the default. It is worked out
  // while rendering, not stored by an effect, so the select, its hint and
  // the preview request agree from the first render that has the list.
  const audiences = history?.audiences ?? [];
  const selectedAudience = draft.audience || audiences[0]?.id || '';

  useEffect(() => { if (preview) previewHeadingRef.current?.focus(); }, [preview]);
  useEffect(() => { if (confirming) confirmHeadingRef.current?.focus(); }, [confirming]);
  useEffect(() => { if (result) resultRef.current?.focus(); }, [result]);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  useEffect(() => {
    if (!focusSendId) return;
    rowRefs.current.get(focusSendId)?.focus();
    setFocusSendId(null);
  }, [focusSendId, history]);

  // With content loaded or saved, any difference from it is an edit, an
  // emptied form included. With none, only typed content is.
  const dirty = baseline === contentKey(EMPTY_DRAFT) ? hasContent(draft) : contentKey(draft) !== baseline;

  /** The next page of the history, after the last send shown. */
  async function loadOlder() {
    if (loadingOlder || !history?.nextCursor) return;
    setLoadingOlder(true);
    try {
      const response = await call('listAnnouncementSends', { cursor: history.nextCursor });
      const more = Array.isArray(response.sends) ? response.sends : [];
      setHistory((current) => {
        const seen = new Set(current.sends.map((send) => send.id));
        return {
          ...current,
          sends: [...current.sends, ...more.filter((send) => !seen.has(send.id))],
          nextCursor: response.nextCursor ?? null,
        };
      });
      if (more[0]) setFocusSendId(more[0].id);
    } catch (err) {
      showToast(communicationsError(err, 'The action could not be completed. Try again.'), { tone: 'error' });
    } finally {
      setLoadingOlder(false);
    }
  }

  /** One send's detail, read once; each read is an audited read on the server. */
  async function readDetail(id) {
    const known = detailsRef.current[id];
    if (known?.status === 'ready') return known.send;
    const remember = (entry) => {
      detailsRef.current = { ...detailsRef.current, [id]: entry };
      setDetails(detailsRef.current);
    };
    remember({ status: 'loading' });
    try {
      const response = await call('getAnnouncementSend', { id });
      remember({ status: 'ready', send: response.send });
      return response.send;
    } catch (err) {
      remember({ status: 'error', error: err });
      throw err;
    }
  }

  async function toggleDetail(send) {
    if (openId === send.id) {
      setOpenId(null);
      return;
    }
    setOpenId(send.id);
    try {
      await readDetail(send.id);
    } catch {
      // The detail region states the error.
    }
  }

  /** Any edit drops the preview: a confirmation must match what was shown. */
  function edit(field, value) {
    setDraft((current) => ({ ...current, [field]: value }));
    // A retry goes to the earlier send's audience only.
    if (field === 'audience') setRetry(null);
    setPreview(null);
    setConfirming(false);
  }

  async function runPreview(event) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setResult(null);
    setChecked(true);
    if (Object.keys(draftProblems(draft)).length) {
      setAttempt((count) => count + 1);
      return;
    }
    // A complete draft clears the marks, so the empty form after a send shows none.
    setChecked(false);
    setAttempt(0);
    setBusy('preview');
    try {
      const chosen = { ...draft, audience: selectedAudience };
      const response = await call('previewAnnouncementEmail', {
        draft: draftBody(chosen),
        audience: chosen.audience,
        ...(retry ? { retryOf: retry.id } : {}),
      });
      setPreview({ ...response, draft: chosen, retryOf: retry?.id ?? null });
      setConfirming(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  async function sendTest() {
    if (busy || !preview) return;
    setBusy('test');
    setError(null);
    try {
      const response = await call('sendAnnouncementTest', { draft: draftBody(preview.draft), ...(testTo ? { to: testTo } : {}) }, { alreadyDone: 'unconfirmed' });
      showToast(`Test email sent to ${response.sentTo}.`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  /** Call until the record is done; returns the last summary. */
  async function drive(firstBody, sendId) {
    let response = await call('sendAnnouncementEmail', firstBody);
    for (let calls = 1; response.send?.status === 'sending' && calls < MAX_CALLS; calls += 1) {
      setProgress(response.send);
      if (response.send.busy) await sleep(BUSY_WAIT_MS);
      response = await call('sendAnnouncementEmail', { sendId });
    }
    return response.send;
  }

  async function confirmSend() {
    if (busy || continuingId !== null || !preview) return;
    setBusy('send');
    setError(null);
    setProgress({ id: preview.sendId, processed: 0, total: preview.recipientCount, counts: {}, status: 'sending' });
    try {
      const send = await drive({
        sendId: preview.sendId,
        receipt: preview.receipt,
        draft: draftBody(preview.draft),
        audience: preview.audience,
        ...(preview.retryOf ? { retryOf: preview.retryOf } : {}),
        ...(preview.alreadySent ? { sendAgain: preview.alreadySent.key } : {}),
        ...(preview.canSendAnyway ? { sendOverHold: true } : {}),
      }, preview.sendId);
      setResult(send);
      setPreview(null);
      setConfirming(false);
      setRetry(null);
      if (send?.status === 'sent') {
        setDraft((current) => ({ ...EMPTY_DRAFT, audience: current.audience }));
        setLoaded(null);
        setBaseline(contentKey(EMPTY_DRAFT));
      }
    } catch (err) {
      setError(err);
      if (err?.code === 'preview-stale' || err?.code === 'already-sent' || err?.code === 'mail-held') setPreview(null);
      setConfirming(false);
    } finally {
      setBusy(null);
      setProgress(null);
      loadHistory();
    }
  }

  async function continueSend(send, overHold = false) {
    if (busy === 'send' || continuingId !== null) return;
    setContinuingId(send.id);
    setError(null);
    setProgress(send);
    try {
      setResult(await drive({ sendId: send.id, ...(overHold ? { sendOverHold: true } : {}) }, send.id));
    } catch (err) {
      setError(err);
    } finally {
      setContinuingId(null);
      setProgress(null);
      loadHistory();
    }
  }

  /** Put content in the form as a new, unsent draft, and drop any preview. */
  function replaceDraft(content, audience) {
    const next = {
      audience,
      subject: content.subject ?? '',
      message: content.message ?? '',
      linkUrl: content.linkUrl ?? '',
      linkLabel: content.linkLabel ?? '',
      spanishSubject: content.spanishSubject ?? '',
      spanishMessage: content.spanishMessage ?? '',
      spanishLinkLabel: content.spanishLinkLabel ?? '',
    };
    setDraft(next);
    setBaseline(contentKey(next));
    setPreview(null);
    setConfirming(false);
    setResult(null);
    setRetry(null);
    setError(null);
    subjectRef.current?.querySelector('input')?.focus();
  }

  /** The frozen content of a past send, read through the audited detail. */
  async function reuse(send) {
    let detail;
    try {
      detail = await readDetail(send.id);
    } catch (err) {
      setError(err);
      return false;
    }
    replaceDraft(detail.draft, send.audience);
    setLoaded(null);
    return true;
  }

  async function retryFailed(send) {
    if (await reuse(send)) setRetry({ id: send.id, count: send.retryCount, subject: send.subject });
  }

  function loadSaved(message) {
    replaceDraft(message.draft, draft.audience);
    setLoaded({ id: message.id, name: message.name });
  }

  // `stored` is the content an update read back, or null when that read
  // failed: the draft stays unsaved until it matches what is stored.
  function savedMessageSaved(message, stored) {
    setLoaded(message);
    if (stored === undefined) setBaseline(contentKey(draft));
    else setBaseline(stored ? contentKey(stored) : UNREAD_BASELINE);
  }

  function cancelRetry() {
    setRetry(null);
    setPreview(null);
    setConfirming(false);
  }

  function askRestore(event) {
    event.preventDefault();
    moveRestoreFocus.current = true;
    setRestoreAsked(true);
  }

  function closeRestore() {
    moveRestoreFocus.current = true;
    setRestoreAsked(false);
  }

  async function restore() {
    if (restoring) return;
    setRestoring(true);
    try {
      const response = await call('removeEmailSuppression', { email: restoreEmail }, { alreadyDone: 'unconfirmed' });
      if (response.removed) {
        showToast('This address gets announcement email again.');
        setRestoreEmail('');
      } else if (response.provider === 'refused') {
        showToast('This address was not restored. The email service blocks it, for example because an email was reported as spam. Nobody can remove this block here.', { tone: 'error' });
      } else if (response.provider === 'newer') {
        showToast('This address was not restored, because the person unsubscribed again just now.', { tone: 'error' });
      } else if (response.provider === 'unknown') {
        showToast('This address was not restored, because the email service gave no clear answer. Try again in a few minutes.', { tone: 'error' });
      } else {
        showToast('This address was not unsubscribed. Nothing changed.');
      }
      closeRestore();
    } catch (err) {
      showToast(communicationsError(err, 'The action could not be completed. Try again.'), { tone: 'error' });
    } finally {
      setRestoring(false);
    }
  }

  const channel = history?.channel;
  // A stopped send has its own recovery. Keep log and history fallbacks separate.
  const hasServerMessage = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 &&
    typeof error.code === 'string' && error.code.trim() && error.code !== 'unknown' &&
    typeof error.message === 'string' && error.message.trim();
  const actionErrorMessage = hasServerMessage
    ? error.message
    : 'The email action could not be confirmed. Keep this page open and contact support for help.';
  // A refused audience (too many addresses for one send) is marked on the
  // Audience field and linked from the alert (#2616).
  const audienceRefusal = hasServerMessage && error.status < 500 && error.fieldErrors?.length
    && error.fieldErrors.every((segment) => segment.field === 'audience')
    ? messageOf(error.fieldErrors[0].message) : null;
  const shownError = audienceRefusal
    ? { status: error.status, message: audienceRefusal, fieldErrors: [{ field: 'audience', message: audienceRefusal }] }
    : error ? { message: communicationsError(error, actionErrorMessage) } : null;
  const audienceOptions = audiences.map((audience) => ({ value: audience.id, label: audience.label }));
  const audienceHint = audiences.find((audience) => audience.id === selectedAudience)?.description;
  const count = preview?.recipientCount ?? 0;
  const copies = preview?.alreadySent ?? null;
  const overHold = preview?.canSendAnyway === true;
  const sendable = Boolean(preview?.canSend) || overHold;
  const sendLabel = `Send ${copies ? 'again ' : ''}${overHold ? 'anyway ' : ''}to ${recipients(count)}`;
  const problems = checked ? draftProblems(draft) : {};
  // A bilingual site offers the Spanish version; a draft that already has
  // one keeps showing it, so no text is sent that staff cannot see.
  const showSpanish = contentLanguages(eventConfig).available.includes('es')
    || SPANISH_FIELDS.some((field) => draft[field].trim() !== '');
  const hasLink = draft.linkUrl.trim() !== '' || draft.linkLabel.trim() !== '';

  return (
    <div className="admin-email-workspace flex flex-col gap-md">
      <div className="admin-email-workspace__compose">
        <Panel
          title="Write your email"
          className="admin-email-workspace__writer"
          description="Write your message, then review it before sending."
        >
          {history === null && !historyError ? <AdminLoadingState label="Loading the email settings…" /> : null}
          {historyError ? <Notice tone="error" message={communicationsError(historyError, 'Email settings could not be loaded. Refresh the page to try again.')} /> : null}
          {channel && !channel.canSend ? <Notice tone="caution" message={channel.blocker} /> : null}
          {history ? (
            <form ref={formRef} className="mt-sm flex flex-col gap-sm" onSubmit={runPreview} noValidate>
              <FormErrorSummary formRef={formRef} attempt={attempt} active={checked && attempt > 0} action="previewing" />
              <ServerErrorSummary error={shownError} errorRef={errorRef} formRef={formRef} title="The email action did not finish" />
              {retry ? (
                <div className="flex flex-col gap-2xs">
                  <Notice
                    tone="caution"
                    message={`This email goes only to the ${plural(retry.count, 'address', 'addresses')} that failed in "${retry.subject}".`}
                  />
                  <div>
                    <button type="button" className={linkButtonClass} onClick={cancelRetry}>
                      Send to the whole audience instead
                    </button>
                  </div>
                </div>
              ) : null}
              <SelectField
                label="Audience"
                value={selectedAudience}
                options={audienceOptions}
                hint={audienceHint}
                error={audienceRefusal}
                onChange={(value) => edit('audience', value)}
              />
              <div ref={subjectRef}>
                <TextField
                  label="Subject"
                  value={draft.subject}
                  maxLength={150}
                  required
                  error={problems.subject}
                  onChange={(value) => edit('subject', value)}
                />
              </div>
              <TextAreaField
                label="Email message"
                value={draft.message}
                rows={8}
                maxLength={10000}
                required
                error={problems.message}
                onChange={(value) => edit('message', value)}
              />
              <div className="admin-email-workspace__link-fields">
                <TextField hint="The full web address. Leave empty for no button."
                  label="Button link (optional)"
                  type="url"
                  value={draft.linkUrl}
                  placeholder="https://example.org/schedule"
                  error={problems.linkUrl}
                  onChange={(value) => edit('linkUrl', value)}
                />
                <TextField
                  label="Button label (optional)"
                  value={draft.linkLabel}
                  maxLength={80}
                  error={problems.linkLabel}
                  onChange={(value) => edit('linkLabel', value)}
                />
              </div>
              {showSpanish ? (
                <fieldset className="flex min-w-0 flex-col gap-sm border-t-admin-hairline border-admin-rule-hairline pt-sm">
                  <legend className="font-admin-ui text-admin-base font-bold text-admin-ink">Spanish version (optional)</legend>
                  <p className="text-admin-sm text-admin-ink-secondary">
                    Recipients who use the site in Spanish get this version. Fill in both the subject and the message, or leave both empty to send the English email to everyone.
                  </p>
                  <TextField
                    label="Spanish subject"
                    lang="es"
                    value={draft.spanishSubject}
                    maxLength={150}
                    error={problems.spanishSubject}
                    onChange={(value) => edit('spanishSubject', value)}
                  />
                  <TextAreaField
                    label="Spanish message"
                    lang="es"
                    value={draft.spanishMessage}
                    rows={8}
                    maxLength={10000}
                    error={problems.spanishMessage}
                    onChange={(value) => edit('spanishMessage', value)}
                  />
                  {hasLink || draft.spanishLinkLabel.trim() ? (
                    <TextField hint="The Spanish button opens the same web address as the English one."
                      label="Spanish button label"
                      lang="es"
                      value={draft.spanishLinkLabel}
                      maxLength={80}
                      error={problems.spanishLinkLabel}
                      onChange={(value) => edit('spanishLinkLabel', value)}
                    />
                  ) : null}
                </fieldset>
              ) : null}
              <div className="flex flex-wrap gap-xs">
                <button type="submit" className={primaryButtonClass} aria-busy={busy === 'preview' ? 'true' : undefined}>
                  <BusyLabel busy={busy === 'preview'} pending="Preparing the preview…">Preview</BusyLabel>
                </button>
              </div>
            </form>
          ) : null}
        </Panel>

        <Panel title="Review before sending" className="admin-email-workspace__review">
          {preview ? (
            <section aria-labelledby="announcement-email-preview" className="flex flex-col gap-sm">
              <h3 id="announcement-email-preview" ref={previewHeadingRef} tabIndex={-1} className="font-admin-ui text-admin-lg font-bold text-admin-ink focus:outline-none">
                Preview</h3>
              <dl className="admin-email-workspace__envelope grid grid-cols-[max-content_1fr] gap-x-sm gap-y-3xs text-admin-sm">
                <dt className="font-semibold text-admin-ink">To</dt>
                <dd className="text-admin-ink">{`${recipients(count)}: ${preview.audienceLabel}`}</dd>
                <dt className="font-semibold text-admin-ink">From</dt>
                <dd className="font-admin-data text-admin-ink-data">{preview.from ?? 'Not set'}</dd>
                {preview.replyTo ? (
                  <>
                    <dt className="font-semibold text-admin-ink">Reply to</dt>
                    <dd className="font-admin-data text-admin-ink-data">{preview.replyTo}</dd>
                  </>
                ) : null}
                <dt className="font-semibold text-admin-ink">Subject</dt>
                <dd className="text-admin-ink">{preview.subject}</dd>
              </dl>
              {preview.suppressedCount > 0 ? (
                <p className="text-admin-sm text-admin-ink">
                  {`${plural(preview.suppressedCount, 'address is', 'addresses are')} left out because they unsubscribed.`}
                </p>
              ) : null}
              {preview.unusableCount > 0 ? (
                <p className="text-admin-sm text-admin-ink">
                  {`${plural(preview.unusableCount, 'account has', 'accounts have')} no usable email address and ${preview.unusableCount === 1 ? 'is' : 'are'} left out.`}
                </p>
              ) : null}
              <p className="text-admin-sm text-admin-ink-secondary">{preview.unsubscribeNote}</p>
              {preview.spanish ? (
                <p className="text-admin-sm text-admin-ink">
                  {preview.spanish.recipientCount > 0
                    ? `${plural(preview.spanish.recipientCount, 'recipient uses', 'recipients use')} the site in Spanish and ${preview.spanish.recipientCount === 1 ? 'gets' : 'get'} the Spanish version. Everyone else gets the English version.`
                    : 'No recipient uses the site in Spanish, so everyone gets the English version.'}
                </p>
              ) : null}
              {preview.spanish ? <h4 className="text-admin-sm font-bold text-admin-ink">English version</h4> : null}
              <PreviewFrame html={preview.html} text={preview.text} />
              {preview.spanish ? (
                <>
                  <h4 className="text-admin-sm font-bold text-admin-ink">Spanish version</h4>
                  <dl className="admin-email-workspace__envelope grid grid-cols-[max-content_1fr] gap-x-sm gap-y-3xs text-admin-sm">
                    <dt className="font-semibold text-admin-ink">Subject</dt>
                    <dd className="text-admin-ink" lang="es">{preview.spanish.subject}</dd>
                  </dl>
                  <PreviewFrame html={preview.spanish.html} text={preview.spanish.text} title="Spanish email preview" />
                </>
              ) : null}
              {preview.canSend ? null : <Notice tone="caution" message={preview.blocker} />}
              {sendable && copies ? <Notice tone="caution" message={alreadySentSentence(copies, count, timeZone)} /> : null}
              {sendable && !confirming ? (
                <>
                  <div className="flex flex-wrap items-end gap-sm">
                    <TestRecipientField value={testTo} onChange={setTestTo} />
                    <button
                      type="button"
                      className={secondaryButtonClass}
                      aria-busy={busy === 'test' ? 'true' : undefined}
                      aria-disabled={busy ? 'true' : undefined}
                      onClick={sendTest}
                    >
                      <BusyLabel busy={busy === 'test'} pending="Sending the test email…">Send test</BusyLabel>
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-xs">
                    <button
                      type="button"
                      ref={sendButtonRef}
                      className={primaryButtonClass}
                      onClick={() => setConfirming(true)}
                    >
                      {sendLabel}
                    </button>
                  </div>
                </>
              ) : null}
              {sendable && confirming ? (
                <section
                  aria-labelledby="announcement-email-confirm"
                  className="flex flex-col gap-xs rounded-admin-panel border-admin-strong border-admin-rule-strong px-md py-sm"
                >
                  <h3 id="announcement-email-confirm" ref={confirmHeadingRef} tabIndex={-1} className="text-admin-base font-bold text-admin-ink focus:outline-none">
                    {copies ? `Send this email again to ${recipients(count)}?` : `Send this email to ${recipients(count)}?`}</h3>
                  {overHold ? <Notice tone="caution" message={HOLD_WARNING} /> : null}
                  <p className="text-admin-sm text-admin-ink">
                    {copies
                      ? `${plural(copies.count, 'person was', 'people were')} already sent this message${formatWhen(copies.at, timeZone) ? `, last on ${formatWhen(copies.at, timeZone)}` : ''}. ${copies.count === 1 ? 'That person gets' : 'They get'} a second copy. A sent email cannot be recalled.`
                      : 'Each recipient gets one copy. A sent email cannot be recalled.'}
                  </p>
                  <div className="flex flex-wrap gap-xs">
                    <button
                      type="button"
                      className={primaryButtonClass}
                      aria-busy={busy === 'send' ? 'true' : undefined}
                      aria-disabled={busy || continuingId !== null ? 'true' : undefined}
                      onClick={confirmSend}
                    >
                      <BusyLabel busy={busy === 'send'} measured pending={`Sending to ${recipients(count)}…`}>{sendLabel}</BusyLabel>
                    </button>
                    <button
                      type="button"
                      className={secondaryButtonClass}
                      aria-disabled={busy ? 'true' : undefined}
                      onClick={() => {
                        if (busy) return;
                        setConfirming(false);
                        requestAnimationFrame(() => sendButtonRef.current?.focus());
                      }}
                    >
                      Go back
                    </button>
                  </div>
                </section>
              ) : null}
            </section>
          ) : (
            <div className="admin-email-workspace__empty-preview">
              <svg className="admin-email-workspace__document" viewBox="0 0 64 80" fill="none" aria-hidden="true">
                <path d="M40 4H12a8 8 0 0 0-8 8v56a8 8 0 0 0 8 8h40a8 8 0 0 0 8-8V24L40 4Z" />
                <path d="M40 4v20h20M16 38h32M16 50h32M16 62h24" />
              </svg>
              <h3 className="font-admin-ui text-admin-lg font-bold text-admin-ink">Review your email</h3>
              <p className="text-admin-sm text-admin-ink-secondary">Write a message, then preview it before sending.</p>
              <button type="button" className={secondaryButtonClass} onClick={() => subjectRef.current?.querySelector('input')?.focus()}>Write email</button>
            </div>
          )}
        </Panel>
      </div>

      <SendProgress send={progress} />

      {result ? (
        <div ref={resultRef} tabIndex={-1} className="focus:outline-none">
          <Notice
            tone={result.status === 'sent' && !result.counts?.failed && !result.counts?.uncertain ? 'ok' : 'caution'}
            message={result.status === 'sent'
              ? `The send is complete. ${countsSentence(result)}`
              : `The send stopped part way. ${countsSentence(result)} Use Continue sending in the history.`}
          />
        </div>
      ) : null}

      {history ? (
        <AnnouncementSavedMessages
          draft={draft}
          dirty={dirty}
          loaded={loaded}
          onLoad={loadSaved}
          onSaved={savedMessageSaved}
          onRenamed={(message) => setLoaded((current) => (current?.id === message.id ? message : current))}
          onRemoved={(id) => setLoaded((current) => (current?.id === id ? null : current))}
          formatTime={(ms) => formatWhen(ms, timeZone)}
          draftBody={draftBody}
        />
      ) : null}

      <Panel
        title="Email send history"
        description="Announcement emails from the past 90 days, newest first."
      >
        {history ? (
          <SendHistory
            sends={history.sends}
            timeZone={timeZone}
            onReuse={reuse}
            onRetry={retryFailed}
            onContinue={continueSend}
            continuingId={continuingId}
            overHold={channel?.canSendAnyway === true}
            sending={busy === 'send' || continuingId !== null}
            openId={openId}
            details={details}
            onToggle={toggleDetail}
            rowRefs={rowRefs}
            onCompose={() => subjectRef.current?.querySelector('input')?.focus()}
          />
        ) : null}
        {history?.nextCursor ? (
          <div className="mt-sm">
            <button
              type="button"
              className={secondaryButtonClass}
              aria-busy={loadingOlder ? 'true' : undefined}
              onClick={loadOlder}
            >
              {loadingOlder ? 'Loading older sends…' : 'Show older sends'}
            </button>
          </div>
        ) : null}
        <form className="mt-md flex flex-col gap-xs border-t-admin-hairline border-admin-rule-hairline pt-sm" onSubmit={askRestore}>
          <TextField label="Restore an unsubscribed address"
            hint="Use this only when the person asks to get announcement email again."
            type="email"
            autoComplete="off"
            value={restoreEmail}
            onChange={(value) => { setRestoreEmail(value); setRestoreAsked(false); }}
            disabled={restoring}
          />
          {restoreAsked ? (
            <section aria-labelledby="announcement-email-restore" className="flex flex-col gap-xs rounded-admin-panel border-admin-strong border-admin-rule-strong px-md py-sm">
              <h3 id="announcement-email-restore" ref={restoreHeadingRef} tabIndex={-1} className="text-admin-base font-bold text-admin-ink wrap-anywhere focus:outline-none">
                {`Send announcements to ${restoreEmail.trim()} again?`}
              </h3>
              <p className="text-admin-sm text-admin-ink">
                This removes the person’s unsubscribe here and at the email service. Continue only if the person asked for it.
              </p>
              <div className="flex flex-wrap gap-xs">
                <button type="button" className={primaryButtonClass} aria-busy={restoring ? 'true' : undefined} onClick={restore}>
                  <BusyLabel busy={restoring} pending="Restoring the address…">Restore this address</BusyLabel>
                </button>
                <button type="button" className={secondaryButtonClass} aria-disabled={restoring ? 'true' : undefined} onClick={() => { if (!restoring) closeRestore(); }}>Cancel</button>
              </div>
            </section>
          ) : (
            <div><button ref={restoreButtonRef} type="submit" className={secondaryButtonClass}>Restore address</button></div>
          )}
        </form>
      </Panel>
    </div>
  );
}

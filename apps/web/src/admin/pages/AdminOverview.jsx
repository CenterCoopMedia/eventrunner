// The overview (issue #179): how the event is going, on the page the admin
// opens on.
//
// EVERY FIGURE COMES FROM THE SERVER. The page calls getEventStats
// (functions/src/admin/eventStats.cjs) on mount and when "Refresh figures"
// is pressed, and prints each number exactly as the response carries it. It
// never reads `users`, `tickets`, `speakers`, or `system_errors` in the
// browser: every count is a server aggregate (parity plan, M9). There is no
// polling. A figure changes when somebody asks for it again, and the "read
// at" time says when that was.
//
// THE REFRESH CONTROL is never `disabled`: while a request runs it says
// "Refreshing…", carries aria-busy and aria-disabled, and its handler
// ignores the press, so the focus stays on it and a second press sends
// nothing (interface guidelines, Busy).
//
// Three states, each stated in place: on the first load the status line
// under the title says the figures are being read and every panel draws at
// its final size with a still bar for each number, so nothing moves when
// they land; a failure with nothing to show replaces the panels with an
// error and Try again, which stays in place and states its work while it
// runs; a failure after figures arrived keeps them on the
// page under a caution notice that says when they were read.
//
// Under the figures: content readiness, with milestones and the goal from
// config/event (issue #180), and the registration funnel. Site errors are the
// Event Runner team's work and do not appear here. All server figures come
// from the same response.
//
// INVOICES WITH A PAYMENT TO REVIEW: a Stripe payment that came late or with
// the wrong amount waits on its invoice (functions/src/admin/invoicePayLink.cjs).
// The status line adds "N invoices have a payment to review", linked to the
// Invoices list's Needs review filter, only when N is above 0. The count is its own
// read (invoiceAdmin reviewCount) beside the figures, so neither holds back
// the other. A failed count read keeps the last count shown, says nothing on
// the page, and is reported to the team.
//
// EMAILS THAT FAILED: a line of its own says how many emails failed in the
// last 7 days, linked to the Email log's Failed filter
// (functions/src/email/log.cjs countFailedEmails). Nothing else points staff
// to an email that did not leave. The line is there from the first frame and
// each of its sentences fits one row of a phone, so its answer moves nothing.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { reportClientError } from '../../lib/clientErrorReport.js';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { zoneLabel } from '../../lib/eventTime.js';
import { takesSiteRegistrations } from '../../lib/useRegistrationLink.js';
import { useAdminApi } from '../adminApi.js';
import BusyLabel from '../../components/BusyLabel.jsx';
import useLoadingStage from '../../lib/useLoadingStage.js';
import '../../components/loadingState.css';
import { Notice, primaryButtonClass, secondaryButtonClass } from '../components/formControls.jsx';
import AdminPageHeader, { AdminLoadingState } from '../components/adminChrome.jsx';
import EventFigures from '../overview/EventFigures.jsx';
import ConferencePanel from '../overview/ConferencePanel.jsx';
import MilestonesPanel from '../overview/MilestonesPanel.jsx';
import FunnelPanel from '../overview/FunnelPanel.jsx';
import ReadinessPanel from '../overview/ReadinessPanel.jsx';
import '../overview/overviewWorkspace.css';

/**
 * The time the figures were read, on the event's clock: "9:14 AM EDT". An
 * unreadable zone falls back to the instant itself rather than throwing.
 *
 * @param {string} iso the response's readAt
 * @param {string} [timeZone] the event's IANA timezone
 * @returns {string}
 */
export function formatReadAt(iso, timeZone) {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return String(iso ?? '');
  try {
    const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(instant);
    const zone = zoneLabel(timeZone, instant);
    return zone ? `${time} ${zone}` : time;
  } catch {
    return instant.toISOString();
  }
}

/**
 * The first read's words in the status line, with the admin's ring in a slot
 * held from the first frame: empty under one second, the ring from one
 * second (Waiting and progress), static under reduced motion by the shared
 * loading styles. The slow notice below the header takes over at ten.
 */
function ReadingLine() {
  const { stage } = useLoadingStage({ report: false });
  return (
    // `loading-status` and its stage attribute carry the shared ring motion
    // and its reduced-motion rule; this span's own layout wins.
    <span className="admin-overview-reading loading-status" data-loading-stage={stage}>
      <span className="loading-status__activity-slot" aria-hidden="true">
        {stage === 'initial' ? null : (
          <svg className="loading-status__activity" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
            <circle cx="12" cy="12" r="9" className="loading-status__track" />
            <path d="M12 3a9 9 0 0 1 9 9" />
          </svg>
        )}
      </span>
      Reading the event figures…
    </span>
  );
}

/** "1 invoice has a payment to review", "3 invoices have a payment to review". */
export function invoiceReviewWords(count) {
  return count === 1 ? '1 invoice has a payment to review' : `${count} invoices have a payment to review`;
}

/** "1 email failed in the last 7 days", "3 emails failed in the last 7 days". */
export function failedEmailWords({ count, days }) {
  return `${count === 1 ? '1 email' : `${count === 0 ? 'No' : count.toLocaleString('en-US')} emails`} failed in the last ${days} days`;
}

/** @param {{ failed: { count: number, days: number }|'unread'|null }} props null while the first read runs */
function FailedEmailsLine({ failed }) {
  let line = 'Counting the emails that failed…';
  if (failed === 'unread') line = 'The failed emails could not be counted.';
  else if (failed) line = `${failedEmailWords(failed)}.`;
  return (
    <p className="text-admin-sm text-admin-ink-secondary">
      {failed?.count > 0 ? (
        <Link to="/admin/email-log?status=failed" className="font-semibold text-admin-ink-link underline underline-offset-2">{failedEmailWords(failed)}</Link>
      ) : line}
    </p>
  );
}

/** "1 person waits for approval", "3 people wait for approval". */
export function waitingRequestWords(count) {
  return count === 1 ? '1 person waits for approval' : `${count === 0 ? 'No' : count.toLocaleString('en-US')} people wait for approval`;
}

/** The requests to attend, on a site where a new account is one. In place from the first frame, like the line above. */
function WaitingRequestsLine({ stats, failed }) {
  const count = stats?.registrations?.waiting;
  let line = 'Counting the requests to attend…';
  if (Number.isInteger(count)) line = `${waitingRequestWords(count)}.`;
  else if (stats || failed) line = 'The requests to attend could not be counted.';
  return (
    <p className="text-admin-sm text-admin-ink-secondary">
      {count > 0 ? (
        <Link to="/admin/attendees?status=pending" className="font-semibold text-admin-ink-link underline underline-offset-2">{waitingRequestWords(count)}</Link>
      ) : line}
    </p>
  );
}

export default function AdminOverview() {
  const call = useAdminApi();
  const { eventConfig, features } = useEventConfig();
  // A site that runs only small events (ADR 0012) has no registrations,
  // tickets, speakers or sessions to count.
  const organization = features.events === true;
  const requests = takesSiteRegistrations(eventConfig, features);
  const [stats, setStats] = useState(null);
  const [reviewCount, setReviewCount] = useState(0);
  const [failedEmails, setFailedEmails] = useState(null);
  const [error, setError] = useState(null);
  // Busy from the first frame: the mount effect starts the first read, and
  // the status line must say so before that effect runs.
  const [busy, setBusy] = useState(true);
  // The press guard lives in a ref, not in state: a second press in the same
  // tick must see the first one's request already running.
  const busyRef = useRef(false);
  const request = useRef(0);
  // A successful Try again removes itself; the focus then goes to Refresh
  // figures rather than falling to the page.
  const refreshButton = useRef(null);
  const refocus = useRef(false);

  const refresh = useCallback(async (retry = false) => {
    if (busyRef.current && !retry) return;
    const id = ++request.current;
    busyRef.current = true;
    setBusy(true);
    // The count runs beside the figures and lands on its own, so a slow or
    // failed read of either never holds back or hides the other.
    const figures = call('getEventStats', {});
    call('invoiceAdmin', { action: 'reviewCount' }).then((result) => {
      if (request.current === id && Number.isInteger(result?.count)) setReviewCount(result.count);
    }, (err) => {
      // No answer (offline) and no access are not ours to fix.
      if ([0, 401, 403].includes(err?.status)) return;
      void reportClientError({
        message: `The overview could not count the invoice payments that need review (${err?.code ?? 'unknown'}).`,
        context: { source: 'overview-invoice-review' },
      });
    });
    call('countFailedEmails', {}).then((result) => {
      if (request.current === id) setFailedEmails(Number.isInteger(result?.count) ? result : 'unread');
    }, (err) => {
      if (request.current === id) setFailedEmails((current) => current ?? 'unread');
      if ([0, 401, 403].includes(err?.status)) return;
      void reportClientError({
        message: `The overview could not count the failed emails (${err?.code ?? 'unknown'}).`,
        context: { source: 'overview-failed-emails' },
      });
    });
    // The error stays until an answer replaces it, so a retry pressed in the
    // error keeps its control, and the focus on it, while the request runs.
    try {
      const next = await figures;
      if (request.current !== id) return;
      setStats(next);
      setError(null);
    } catch {
      if (request.current === id) setError(new Error('The event figures could not be loaded. Refresh to try again.'));
    } finally {
      if (request.current === id) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }, [call]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const failed = !stats && error;
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    // Only when the focus fell to the page with the removed button; a person
    // who moved on to another control keeps their place.
    const dropped = !document.activeElement || document.activeElement === document.body;
    if (!failed && dropped) refreshButton.current?.focus();
  }, [busy, failed]);

  const readAt = stats ? formatReadAt(stats.readAt, eventConfig.timezone) : null;
  const pending = !stats && !error;
  // One status line, held from the first frame, so the work below it never
  // moves when the figures arrive.
  const status = readAt
    ? `Figures read at ${readAt}.`
    : failed ? 'The figures are not available.' : <ReadingLine />;

  return (
    <div className="admin-overview admin-overview-workspace flex flex-col gap-md">
      <AdminPageHeader
        title="Overview"
        identifiers={reviewCount > 0 ? (
          <>
            {status}{' '}
            <Link to="/admin/invoices?status=review" className="font-semibold text-admin-ink-link underline underline-offset-2">
              {invoiceReviewWords(reviewCount)}
            </Link>
          </>
        ) : status}
        actions={
          <>
            <button
              ref={refreshButton}
              type="button"
              className={secondaryButtonClass}
              onClick={() => refresh()}
              aria-busy={busy || undefined}
              aria-disabled={busy || undefined}
            >
              <BusyLabel busy={busy} pending="Refreshing the figures…">Refresh figures</BusyLabel>
            </button>
            <Link to="/admin/unpublished" className={primaryButtonClass}>Review changes</Link>
          </>
        }
      />

      {/* The coming-soon page one click away (issue #2090). The same words
          whether the site is open or not: the live launch value arrives after
          the first frame, and a line that changed then would move the page. */}
      <p className="text-admin-sm text-admin-ink-secondary">
        Before the site opens, visitors see the coming-soon page.{' '}
        <Link to="/admin/coming-soon" className="font-semibold text-admin-ink-link underline underline-offset-2">
          Edit the coming-soon page
        </Link>
      </p>
      <FailedEmailsLine failed={failedEmails} />
      {requests ? <WaitingRequestsLine stats={stats} failed={failed} /> : null}
      {/* Quiet: nothing until ten seconds, then the slow notice with a Try
          again that replaces a stalled request, a retry's included.
          Known and not fixed here: pressing that notice's Try again removes
          the notice (AdminLoadingState's restart), so the focus falls to the
          page. The shared component owns that; it is on the base already and
          its owner has the request (review of this branch, Dec. 2). */}
      {busy ? <AdminLoadingState label="Loading the event figures…" quiet onRetry={() => refresh(true)} /> : null}
      {stats && error ? (
        <Notice
          tone="caution"
          message={`The figures could not be refreshed. Showing the figures from ${readAt}; refresh to try again.`}
        />
      ) : null}
      {/* One live region from the first frame: it says what is loading, then when the figures were read. */}
      <p role="status" className="sr-only">
        {pending ? 'Loading the event figures…' : stats && !error ? `Figures read at ${readAt}.` : ''}
      </p>

      {failed ? (
        <Notice tone="error" message="The event figures could not be loaded. ">
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => {
              if (!busyRef.current) refocus.current = true;
              refresh();
            }}
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
          >
            <BusyLabel busy={busy} pending="Trying again…">Try again</BusyLabel>
          </button>
        </Notice>
      ) : organization ? null : <EventFigures requests={requests} stats={stats} />}

      <div className={failed ? undefined : 'admin-overview-working-grid'}>
        {failed ? null : <ReadinessPanel content={stats?.content} pending={pending} organization={organization} />}
        <div className="admin-overview-support">
          {organization ? <ConferencePanel /> : (
            <>
              <MilestonesPanel
                milestones={eventConfig.milestones}
                goal={eventConfig.registration?.goal}
                approved={stats?.registrations?.byStatus?.approved}
                timezone={eventConfig.timezone}
                pending={pending}
              />
              {failed ? null : (
                // The funnel goes last: an empty event's funnel is one sentence,
                // shorter than its three pending stages, and last it moves nothing
                // when it lands.
                <FunnelPanel funnel={stats?.funnel} revoked={stats?.registrations?.byStatus?.revoked} pending={pending} />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

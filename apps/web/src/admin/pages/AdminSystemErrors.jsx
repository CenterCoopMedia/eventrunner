// System errors admin surface (issue #58): unresolved `system_errors` rows
// (functions/src/telemetry/systemErrors.cjs, functions/src/auth/otp.cjs's
// template-override-invalid fallback), with a resolve action per row.
//
// `system_errors` is server-only (firestore.rules: allow read, write: if
// false) — listSystemErrors/resolveSystemErrors (functions/src/telemetry/
// systemErrorsAdmin.cjs) are the only way this page ever sees or changes a
// row, so there is no live listener here (unlike AdminPagesList): a plain
// fetch on mount, on manual refresh, and after every successful resolve,
// same shape as any other admin POST call.
//
// Resolving is not monotonic: auth/otp.cjs reopens a row (resolved: false,
// fresh lastSeenAt) when the same fault class recurs. Each row's `resolve`
// button sends back the `lastSeenAt` this page last displayed for it
// (`expectedLastSeenAt`) — if the row was reopened since this list loaded,
// the server treats that as stale and skips the write rather than silently
// re-hiding an active fault, and this page reports that instead of a
// generic success.
//
// A resolve is followed by a full reload rather than a local patch (Codex
// review finding, P1): patching only the resolved row locally can leave
// this page showing "No unresolved errors" once the last VISIBLE row is
// resolved, even though more unresolved rows exist past this page's limit
// — reloading from the server is the only way to know that is not true.
//
// On the December 2026 page anatomy: the header's status line says how many
// errors are open from the first frame, Refresh is one worded control, the
// row list is a ruled galley with the time on the event's clock, and every
// busy control stays focusable (aria-disabled, its handler refuses) rather
// than disabled. Every
// rejection uses a short recovery message on
// the alarm ground via `Notice tone="error"`, the same query pattern
// `ServerErrorSummary` uses. The soft list-load failure stays a caution
// notice, not an alarm: it is not a rejection, it is a stale, non-blocking
// read (same contract AdminPagesList's listener failure follows).
import { useCallback, useEffect, useRef, useState } from 'react';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { formatPublishedAt } from '../versionHistory.js';
import { Notice, Panel, secondaryButtonClass } from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
} from '../components/adminChrome.jsx';
import OperationIcon from '../components/OperationIcon.jsx';
import { systemErrorDetails } from '../systemErrorDetails.js';

const PAGE_SIZE = 100;
/** "Dec 2, 2026, 9:14 AM EST": on the event's clock, with the zone named. */
function formatWhen(ms, timeZone) {
  if (!Number.isFinite(ms)) return 'Time not recorded';
  return formatPublishedAt(ms, timeZone) ?? 'Time not recorded';
}

export default function AdminSystemErrors() {
  const call = useAdminApi();
  const { eventConfig } = useEventConfig();
  const [rows, setRows] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);
  const [moreError, setMoreError] = useState(null);
  const [resolvingId, setResolvingId] = useState(null);
  const [rowNotices, setRowNotices] = useState({});
  const [resolvedMessage, setResolvedMessage] = useState('');
  const readBusyRef = useRef(false);
  const resolveBusyRef = useRef(false);
  const resultRef = useRef(null);
  const refreshRef = useRef(null);
  const rowRefs = useRef(new Map());
  const [focusRow, setFocusRow] = useState(null);
  // Distinguishes the one-time initial fetch (full-page skeleton) from a
  // manual refresh or a post-resolve reload (keeps the current rows on
  // screen, just relabels the refresh control) — a ref so `load` does not
  // need `rows`/`loading` in its own dependency list.
  const hasLoadedRef = useRef(false);

  const load = useCallback(async () => {
    if (readBusyRef.current) return;
    readBusyRef.current = true;
    if (!hasLoadedRef.current) setLoading(true);
    else setRefreshing(true);
    try {
      const response = await call('listSystemErrors', { limit: PAGE_SIZE });
      setRows(Array.isArray(response?.rows) ? response.rows : []);
      setNextCursor(response?.nextCursor ?? null);
      setError(null);
      setMoreError(null);
      hasLoadedRef.current = true;
      return true;
    } catch (err) {
      // Fail soft: keep whatever rows we already have and surface a
      // non-blocking notice, the same contract AdminPagesList's listener
      // failure follows.
      setError(err);
      return false;
    } finally {
      readBusyRef.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, [call]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => { if (resolvedMessage) resultRef.current?.focus(); }, [resolvedMessage]);
  useEffect(() => {
    if (focusRow === null) return;
    (rowRefs.current.get(focusRow) ?? refreshRef.current)?.focus();
    setFocusRow(null);
  }, [focusRow]);

  async function loadMore() {
    if (!nextCursor || readBusyRef.current || resolveBusyRef.current) return;
    readBusyRef.current = true;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const response = await call('listSystemErrors', { limit: PAGE_SIZE, cursor: nextCursor });
      const more = Array.isArray(response?.rows) ? response.rows : [];
      setRows((current) => [...(current ?? []), ...more]);
      setNextCursor(response?.nextCursor ?? null);
      setError(null);
      setFocusRow(more.find((row) => !row.resolved)?.id ?? '');
    } catch {
      setMoreError('The next page could not be loaded. Try again.');
    } finally {
      readBusyRef.current = false;
      setLoadingMore(false);
    }
  }

  async function resolveRow(row) {
    if (resolveBusyRef.current || readBusyRef.current) return;
    resolveBusyRef.current = true;
    setResolvingId(row.id);
    setResolvedMessage('');
    setRowNotices((current) => {
      const next = { ...current };
      delete next[row.id];
      return next;
    });
    try {
      const result = await call('resolveSystemErrors', {
        id: row.id,
        expectedLastSeenAt: row.lastSeenAt,
      });
      if (result?.reopened) {
        setRowNotices((current) => ({
          ...current,
          [row.id]: 'This error has recurred since the list loaded, so it was not resolved. Refresh to see the latest state.',
        }));
      } else {
        // Reload from the server rather than patching local state — see the
        // file-level note on why a local-only patch is not enough here.
        const refreshed = await load();
        setResolvedMessage(refreshed ? 'Error resolved. The list has been checked again.' : 'Error resolved. Refresh to check the list again.');
      }
    } catch {
      setRowNotices((current) => ({ ...current, [row.id]: 'This error could not be marked as resolved. Refresh and try again.' }));
    } finally {
      resolveBusyRef.current = false;
      setResolvingId(null);
    }
  }

  // A worded refresh stays focusable while other work runs, so it refuses
  // here what `disabled` used to refuse: a reload in the middle of a resolve.
  // (resolveRow's own reload calls load directly.)
  const refreshList = () => {
    if (resolveBusyRef.current) return;
    load();
  };
  const visibleRows = (rows ?? []).filter((row) => !row.resolved);
  const readBusy = loading || refreshing;
  const anyBusy = readBusy || loadingMore || Boolean(resolvingId);
  const count = visibleRows.length;
  // Held from the first frame, so the list below never moves for it.
  const status = rows === null
    ? (error ? 'The error list is not available.' : 'Loading the error list…')
    : `${count} unresolved ${count === 1 ? 'error' : 'errors'}${nextCursor ? ' shown. More can be loaded.' : '.'}`;
  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="System errors"
        identifiers={status}
        description="Review site problems with the Event Runner team, then mark them as resolved. A problem appears again if it returns."
        actions={rows === null && error ? null : (
          <button
            ref={refreshRef}
            type="button"
            className={secondaryButtonClass}
            onClick={refreshList}
            aria-disabled={anyBusy || undefined}
            aria-busy={readBusy || undefined}
          >
            <OperationIcon name="refresh" />
            <BusyLabel busy={readBusy} pending="Refreshing…">Refresh</BusyLabel>
          </button>
        )}
      />
      {error && rows === null ? (
        <Notice tone="caution" message="We could not load the error list. Try again to check for unresolved errors. ">
          <button
            ref={refreshRef}
            type="button"
            className={secondaryButtonClass}
            onClick={refreshList}
            aria-disabled={anyBusy || undefined}
            aria-busy={readBusy || undefined}
          >
            <BusyLabel busy={readBusy} pending="Trying again…">Try again</BusyLabel>
          </button>
        </Notice>
      ) : null}
      {error && rows !== null ? (
        <Notice tone="caution" message="We could not refresh the error list; showing the last values we received." />
      ) : null}
      {resolvedMessage ? <div ref={resultRef} tabIndex={-1}><Notice tone="ok" message={resolvedMessage} /></div> : null}
      {loading && rows === null && !error ? (
        <AdminLoadingState label="Loading system errors…" rows={3} />
      ) : rows === null ? null : count === 0 && !nextCursor ? (
        <AdminEmptyState
          title="No unresolved errors"
          description="Check again for new site problems."
          action={(
            <button type="button" className={secondaryButtonClass} onClick={refreshList} aria-disabled={anyBusy || undefined} aria-busy={readBusy || undefined}>
              <BusyLabel busy={readBusy} pending="Checking…">Check for new errors</BusyLabel>
            </button>
          )}
        />
      ) : (
        <>
          <Panel flush>
            {/* The galley: hairline rows, no zebra striping and no row cards. */}
            <ul aria-label="Unresolved errors">
              {visibleRows.map((row) => {
                const details = systemErrorDetails(row);
                return (
                  <li
                    key={row.id}
                    className="border-admin-rule-hairline border-b-admin-hairline last:border-b-0"
                  >
                    <div className="flex flex-col gap-xs px-md py-sm">
                      <div className="grid gap-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                        <div className="min-w-0">
                          <h2 className="text-admin-base font-semibold text-admin-ink">{details.title}</h2>
                          <p className="mt-3xs text-admin-sm text-admin-ink wrap-anywhere">{details.message}</p>
                          <p className="mt-3xs text-admin-sm tabular-nums text-admin-ink-secondary">
                            Last seen {formatWhen(row.lastSeenAt ?? row.createdAt, eventConfig.timezone)}
                          </p>
                        </div>
                        <div>
                          <button
                            ref={(node) => { if (node) rowRefs.current.set(row.id, node); else rowRefs.current.delete(row.id); }}
                            type="button"
                            className={secondaryButtonClass}
                            onClick={() => resolveRow(row)}
                            aria-disabled={anyBusy || undefined}
                            aria-busy={resolvingId === row.id || undefined}
                          >
                            <BusyLabel busy={resolvingId === row.id} pending="Resolving…">Resolve</BusyLabel>
                          </button>
                        </div>
                      </div>
                      {rowNotices[row.id] ? (
                        <Notice tone="error" message={rowNotices[row.id]} />
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>
          {nextCursor ? (
            <div className="flex flex-col items-start gap-xs">
              {moreError ? <Notice tone="error" message={moreError} /> : null}
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={loadMore}
                aria-disabled={anyBusy || undefined}
                aria-busy={loadingMore || undefined}
              >
                <BusyLabel busy={loadingMore} pending="Loading more…">Load more</BusyLabel>
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

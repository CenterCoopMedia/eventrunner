import { plannerError } from '../plannerErrors.js';
// Invoices (issues #208, #209): every invoice, newest first, with a status filter
// and a search. The rows come from invoiceAdmin, never from Firestore: the
// invoice collections deny every client read (firestore.rules), because an
// invoice names a third party's billing contact.
//
// The status is a word in a badge, never colour alone. The status tabs and
// the search look like the shared record list's, but both run on
// the server over the invoice number, the bill-to name, contact and email,
// and the reference. One page examines a bounded window of invoices, so
// "Show more" continues the same filter from where the last page stopped.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAdminApi } from '../adminApi.js';
import {
  INVOICES_ROOT,
  INVOICE_SETTINGS_PATH,
  INVOICE_STATUS_WORDS,
} from '../invoiceDoc.js';
import AdminInvoiceTable from '../components/AdminInvoiceTable.jsx';
import AdminIcon from '../components/AdminIcon.jsx';
import {
  Notice,
  ServerErrorSummary,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
} from '../components/adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';

// "Needs review" is not a status: it asks the server for invoices with a
// card payment still waiting for review, the rows the list badges "Needs
// review" (the Overview links here with it).
export const NEEDS_REVIEW = 'review';

export const STATUS_FILTERS = Object.freeze([
  { value: '', label: 'All' },
  { value: NEEDS_REVIEW, label: 'Needs review' },
  ...Object.entries(INVOICE_STATUS_WORDS).map(([value, label]) => ({ value, label })),
]);

/** The status the URL names; anything else reads as all. */
export function readStatusFilter(value) {
  return STATUS_FILTERS.some((filter) => filter.value === value) ? value : '';
}

/** One request reads at most this many invoices (functions/src/admin/invoices.cjs MAX_SCAN). */
export const INVOICES_PER_SCAN = 250;

/** "Showing 3 invoices." The noun agrees with the count. */
export function invoiceCountLine(count, more) {
  const noun = count === 1 ? 'invoice' : 'invoices';
  return more ? `Showing ${count} ${noun}. There are more.` : `Showing ${count} ${noun}.`;
}

/** "the Paid invoices that match “press”" for the empty state. */
function filterWords(status, search) {
  const what = status === NEEDS_REVIEW ? 'invoices that need review'
    : status ? `${INVOICE_STATUS_WORDS[status]} invoices` : 'invoices';
  return search ? `${what} that match “${search}”` : what;
}

export default function AdminInvoicesList() {
  const call = useAdminApi();
  const [searchParams, setSearchParams] = useSearchParams();
  const status = readStatusFilter(searchParams.get('status') ?? '');
  const search = (searchParams.get('q') ?? '').slice(0, 150);
  const [searchText, setSearchText] = useState(search);
  const [rows, setRows] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [error, setError] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // How many pages the current filter has read, for the empty state.
  const [scans, setScans] = useState(0);
  // A filter change starts a new generation. An answer from an older one,
  // such as a Show more still in flight when the filter changed, is
  // dropped, so its rows and its cursor never join the new list.
  const generationRef = useRef(0);

  const load = useCallback(async ({ cursor = null } = {}) => {
    const filter = status === NEEDS_REVIEW ? { needsReview: true } : status ? { status } : {};
    const body = { action: 'list', limit: 25, ...filter, ...(search ? { search } : {}) };
    return call('invoiceAdmin', cursor ? { ...body, cursor } : body);
  }, [call, status, search]);

  useEffect(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    const current = () => generation === generationRef.current;
    setRows(null);
    setNextCursor(null);
    setError(null);
    setLoadingMore(false);
    setScans(0);
    load()
      .then((result) => {
        if (!current()) return;
        setRows(result.invoices ?? []);
        setNextCursor(result.nextCursor ?? null);
        setScans(1);
      })
      .catch((err) => {
        if (current()) {
          setRows([]);
          setError(plannerError(err));
        }
      });
  }, [load]);

  useEffect(() => {
    setSearchText(search);
  }, [search]);

  function applyFilters(next) {
    const params = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(next)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    setSearchParams(params, { replace: true });
  }

  async function showMore() {
    if (loadingMore) return;
    const generation = generationRef.current;
    const current = () => generation === generationRef.current;
    setLoadingMore(true);
    setError(null);
    try {
      const result = await load({ cursor: nextCursor });
      if (!current()) return;
      setRows((rowsNow) => [...(rowsNow ?? []), ...(result.invoices ?? [])]);
      setNextCursor(result.nextCursor ?? null);
      setScans((count) => count + 1);
    } catch (err) {
      if (current()) setError(plannerError(err));
    } finally {
      if (current()) setLoadingMore(false);
    }
  }

  const showMoreButton = (label) => (
    <button
      type="button"
      className={secondaryButtonClass}
      aria-disabled={loadingMore || undefined}
      aria-busy={loadingMore || undefined}
      onClick={showMore}
    >
      <BusyLabel busy={loadingMore} pending="Loading more invoices…">{label}</BusyLabel>
    </button>
  );

  const filtered = Boolean(status || search);


  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Invoices"
        description="Create and send invoices to sponsors and partners, then track payments."
        actions={(
          <Link to={`${INVOICES_ROOT}/new/invoice`} className={primaryButtonClass}>
            New invoice
          </Link>
        )}
        more={[{ label: 'Invoice settings', to: INVOICE_SETTINGS_PATH }]}
      />
      <div className="flex flex-wrap items-center gap-xs">
        <form
          role="search"
          aria-label="Find invoices"
          className="flex min-w-0 grow basis-80 items-center gap-xs sm:max-w-xl"
          onSubmit={(event) => {
            event.preventDefault();
            applyFilters({ q: searchText.trim() });
          }}
        >
          <div className="admin-record-list__search grow">
            <AdminIcon name="search" className="admin-record-list__search-icon" />
            <input data-help-skip="Search field; its label identifies the invoice search."
              type="search"
              aria-label="Search invoices"
              placeholder="Number, name, email or reference"
              className={inputClass}
              value={searchText}
              maxLength={150}
              onChange={(event) => setSearchText(event.target.value)}
            />
          </div>
          <button type="submit" className={`${secondaryButtonClass} shrink-0`}>
            Search
          </button>
        </form>
        <div role="group" aria-label="Show invoices" className="admin-chipset">
          {STATUS_FILTERS.map((filter) => (
            <button
              key={filter.value || 'all'}
              type="button"
              aria-pressed={status === filter.value}
              onClick={() => applyFilters({ status: filter.value })}
            >
              {filter.label}
            </button>
          ))}
        </div>
        {filtered ? (
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => {
              setSearchText('');
              applyFilters({ status: '', q: '' });
            }}
          >
            Clear filters
          </button>
        ) : null}
      </div>
      <ServerErrorSummary error={error} title="The invoices could not be loaded" />

      {rows === null ? (
        <AdminLoadingState label="Loading invoices…" rows={5} />
      ) : rows.length === 0 ? (
        filtered && nextCursor ? (
          // One read found no match, and older invoices are still unread.
          // The search goes on from where it stopped; it is not over.
          <AdminEmptyState
            title="No matches yet"
            description={`No matches in the newest ${INVOICES_PER_SCAN * Math.max(scans, 1)} invoices. Older invoices are not searched yet.`}
            action={showMoreButton('Show older invoices')}
          />
        ) : filtered ? (
          <AdminEmptyState
            title="No invoices match"
            description={`There are no ${filterWords(status, search)}.`}
            action={
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => {
                  setSearchText('');
                  applyFilters({ status: '', q: '' });
                }}
              >
                Clear filters
              </button>
            }
          />
        ) : error ? null : (
          <AdminEmptyState
            title="No invoices yet"
            description="Create an invoice for a sponsor or partner."
            action={
              <Link to={`${INVOICES_ROOT}/new/invoice`} className={primaryButtonClass}>
                New invoice
              </Link>
            }
          />
        )
      ) : (
        <>
          <AdminInvoiceTable rows={rows} sentence={invoiceCountLine(rows.length, Boolean(nextCursor))} />
          {nextCursor ? <div>{showMoreButton('Show more invoices')}</div> : null}
        </>
      )}
      {rows !== null && rows.length === 0 && !filtered && error ? (
        <Notice tone="caution" message="Reload the page to try again." />
      ) : null}
    </div>
  );
}

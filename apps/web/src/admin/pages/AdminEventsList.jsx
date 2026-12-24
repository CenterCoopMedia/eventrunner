// The events of an organization site (#685): the small events and the
// conferences that have a site of their own. An event opens in a side panel
// over the list, and so does the organizer's profile.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useToast } from '../../contexts/ToastContext.jsx';
import { eventDays, eventStartTime } from '../../lib/smallEventText.js';
import { useAdminApi } from '../adminApi.js';
import { contentError } from '../contentError.js';
import { DeletedRecordResult } from '../deletionUndo.jsx';
import { summarizePublish } from '../publishResult.js';
import { reviewedAt, savedStamp } from '../publishStamps.js';
import { isOver, needsMeetingLink } from '../smallEventDoc.js';
import { useAdminEvents, useMeetingLinks, useSignupCounts } from '../useAdminEvents.js';
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { ActionFeedback } from '../components/ActionFeedback.jsx';
import RecordList from '../components/RecordList.jsx';
import AdminPageHeader, { AdminEmptyState, AdminLoadingState, RecordListState, RecordState, StatusBadge } from '../components/adminChrome.jsx';
import { Notice, ghostButtonClass, primaryButtonClass, secondaryButtonClass } from '../components/formControls.jsx';
import '../components/draftRows.css';
import AdminEventEditor from './AdminEventEditor.jsx';
import AdminOrganizerProfile from './AdminOrganizerProfile.jsx';

const COLLECTION = 'cmsEvents';
const titleOf = (row) => row.current.title?.trim() || 'Untitled event';

function whenOf({ current }) {
  if (!current.startsAt || !current.endsAt || !current.timezone) return 'No date';
  return [eventDays(current, 'en'), eventStartTime(current, 'en')].filter(Boolean).join(', ');
}

export default function AdminEventsList({ creating = false, profile = false }) {
  const stored = useAdminEvents();
  const links = useMeetingLinks();
  const signups = useSignupCounts();
  // All arrive before the first row shows, so no mark or count moves the list later.
  const events = { ...stored, ready: stored.ready && links.ready && signups.ready, lacksLink: links.lacksLink };
  const { rows, ready, error, lastServerRead, stale } = events;
  const listFailed = useListenerFailureReport('events-listener', { error, hasRows: ready, lastServerRead, stale });
  const { eventId: openId = null } = useParams();
  const navigate = useNavigate();
  const call = useAdminApi();
  const { showToast } = useToast();
  const [marking, setMarking] = useState(null);
  const [notice, setNotice] = useState(null);

  // A live event with nothing waiting goes live with its mark. Any other keeps
  // the mark in its draft, so this press never publishes someone's edits.
  async function toggleFlagship(row) {
    if (marking) return;
    const flagship = row.current.flagship !== true;
    const publish = row.state.id === 'live';
    setMarking(row.id);
    setNotice(null);
    try {
      const saved = await call('cmsUpdateContent', {
        collection: COLLECTION, docId: row.id, fields: { flagship }, expected: { flagship: row.current.flagship ?? null },
        // The publish below must not take along a draft this list has not shown.
        ...(publish ? { reviewedAt: reviewedAt(COLLECTION, [row.id], [row])[COLLECTION][row.id] } : {}),
      });
      let message = 'Saved to the draft. Publish the event to change the site.';
      if (publish) {
        const response = await call('cmsPublish', { collection: COLLECTION, docIds: [row.id], reviewedAt: savedStamp(COLLECTION, row.id, saved) });
        const verdict = summarizePublish(response, COLLECTION, [row.id], 'events');
        if (!verdict.ok) throw Object.assign(new Error(verdict.message), { contentPublishResult: true });
        message = flagship ? `${titleOf(row)} is a flagship event.` : `${titleOf(row)} is no longer a flagship event.`;
      }
      setNotice({ tone: 'ok', message });
      showToast(message, { announce: false });
    } catch (err) {
      setNotice({ tone: 'error', message: contentError(err, { fallback: 'The flagship event did not change. Try again.' }).message });
    } finally {
      setMarking(null);
    }
  }

  // Empty for an event that takes no sign-ups and has none.
  const signupsOf = (row) => {
    const count = signups.countOf(row.id);
    if (count === null || !(row.current.signup || count)) return '';
    const { capacity } = row.current;
    return capacity ? `${count.toLocaleString('en-US')} of ${capacity.toLocaleString('en-US')}` : count.toLocaleString('en-US');
  };
  const addLink = <Link to="/admin/events/new/event" state={{ keepScroll: true }} className={primaryButtonClass}>Add an event</Link>;
  const statusCell = (row) => (
    <span className="flex flex-wrap items-center gap-2xs">
      <RecordListState state={row.state} live={<RecordState state={row.state} />} />
      {row.current.cancelled ? <StatusBadge tone="neutral">Cancelled</StatusBadge> : null}
      {isOver(row.current) ? <StatusBadge tone="neutral">Past</StatusBadge> : null}
      {needsMeetingLink(row.live, row.current) && links.lacksLink(row.id) ? <StatusBadge tone="caution">No meeting link</StatusBadge> : null}
    </span>
  );
  const flagshipButton = (row) => {
    if (isOver(row.current)) return null;
    const on = row.current.flagship === true;
    return (
      <button type="button" className={ghostButtonClass} aria-pressed={on} aria-label={`Flagship: ${titleOf(row)}`}
        aria-busy={marking === row.id || undefined} aria-disabled={marking !== null || undefined} onClick={() => toggleFlagship(row)}>
        <span aria-hidden="true">{on ? '★' : '☆'}</span> Flagship
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Events"
        description="The home page shows the events ahead, then the past ones. The next flagship event fills the top until its last day ends."
        actions={(
          <>
            <Link to="/admin/events/organizer/profile" state={{ keepScroll: true }} className={secondaryButtonClass}>Edit organizer profile</Link>
            {addLink}
          </>
        )}
      />
      <DeletedRecordResult />
      <ActionFeedback message={notice?.message} tone={notice?.tone} />
      {listFailed ? (
        <Notice tone="caution" message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : 'The events could not refresh. Check your connection.'} />
      ) : null}
      {!ready && !(error && rows.length) ? (
        error ? null : <AdminLoadingState recover label="Loading events…" rows={4} />
      ) : (
        <RecordList
          name="Events"
          noun={{ one: 'event', other: 'events' }}
          items={rows}
          getKey={(row) => row.id}
          itemName={titleOf}
          columns={[
            { id: 'title', header: 'Title', sort: (a, b) => titleOf(a).localeCompare(titleOf(b)), cell: (row) => <b className="text-admin-base wrap-anywhere">{titleOf(row)}</b> },
            {
              id: 'when', header: 'When', sort: (a, b) => a.current.startsAt.localeCompare(b.current.startsAt), blank: (row) => !row.current.startsAt, sortWords: ['Oldest first', 'Newest first'],
              cell: (row) => <span className="tabular-nums">{whenOf(row)}</span>,
            },
            { id: 'type', header: 'Type', cell: (row) => <span className="admin-record-list__label">{row.current.eventType ?? ''}</span> },
            {
              id: 'signups', header: 'Sign-ups', sort: (a, b) => signups.countOf(a.id) - signups.countOf(b.id), blank: (row) => !signupsOf(row), sortWords: ['Fewest first', 'Most first'],
              cell: (row) => <span className="tabular-nums whitespace-nowrap">{signupsOf(row)}</span>,
            },
            { id: 'status', header: 'Status', cell: statusCell },
          ]}
          search={{ placeholder: 'Search by title or type', text: (row) => `${titleOf(row)} ${row.current.eventType ?? ''}` }}
          filters={[
            { id: 'ahead', label: 'Upcoming', match: (row) => !isOver(row.current) },
            { id: 'past', label: 'Past', match: (row) => isOver(row.current) },
            { id: 'unpublished', label: 'Unpublished changes', match: (row) => row.state.id !== 'live' },
          ]}
          rowActions={(row) => (
            <>
              {flagshipButton(row)}
              <Link to={`/admin/events/new/event?from=${encodeURIComponent(row.id)}`} state={{ keepScroll: true }} className={ghostButtonClass}
                aria-label={`Duplicate: ${titleOf(row)}`}>Duplicate</Link>
            </>
          )}
          onOpen={(row) => navigate(`/admin/events/${encodeURIComponent(row.id)}`, { state: { keepScroll: true } })}
          openKey={openId}
          card={(row) => (
            <span className="flex min-w-0 flex-col gap-3xs">
              <b className="wrap-anywhere">{titleOf(row)}</b>
              <span className="text-admin-sm tabular-nums text-admin-ink-secondary">{[whenOf(row), row.current.eventType, signupsOf(row) && `${signupsOf(row)} signed up`].filter(Boolean).join(' · ')}</span>
              {statusCell(row)}
            </span>
          )}
          empty={<AdminEmptyState title="No events yet" description="Add a webinar, a workshop, or a conference that has a site of its own." action={addLink} />}
        />
      )}
      {creating || openId ? <AdminEventEditor mode={creating ? 'create' : 'edit'} eventId={openId} events={events} /> : null}
      {profile ? <AdminOrganizerProfile /> : null}
    </div>
  );
}

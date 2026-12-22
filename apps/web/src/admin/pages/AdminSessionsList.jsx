// Sessions list: every session on the shared RecordList, in schedule order,
// and a session opens in a side panel over it (the editor renders here, keyed
// by the address), so the list keeps its search, filter and place.
//
// The list owns the session and speaker listeners and passes them to the
// panel, so both read one copy. A badge marks only the exception: a live,
// visible session with no clash shows no word (direction: words).
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import AdminPendingSave from '../components/AdminPendingSave.jsx';
import { plannerMessage } from '../plannerErrors.js';
import PlannerFeatureControls from '../components/PlannerFeatureControls.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { DeletedRecordResult } from '../deletionUndo.jsx';
import { summarizePublish } from '../publishResult.js';
import { hiddenFromSite, publishSetForSession, sessionTimeText } from '../sessionDoc.js';
import { clashWord, rowClashes } from '../sessionWarnings.js';
import { useAdminSessions } from '../useAdminSessions.js';
import { useAdminSpeakers } from '../useAdminSpeakers.js';
import usePublishRun from '../usePublishRun.js';
import PublishRunProgress from '../components/PublishRunProgress.jsx';
import { sessionCancelled } from 'shared/sessionCancelled';
import { formatSessionStart, formatSessionTimeRange } from '../../lib/sessionTime.js';
import {
  Notice,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import RecordList from '../components/RecordList.jsx';
import SessionPopularityPanel from '../components/SessionPopularityPanel.jsx';
import SessionScheduleGrid from '../components/SessionScheduleGrid.jsx';
import AdminSessionEditor from './AdminSessionEditor.jsx';
import { reviewedAt } from '../publishStamps.js';
import BusyLabel from '../../components/BusyLabel.jsx';

const titleOf = (row) => row.current.title || 'Untitled session';
const NEW_SESSION = 'new/session';

export default function AdminSessionsList({ creating = false }) {
  const { eventConfig } = useEventConfig();
  const sessions = useAdminSessions();
  const { groups, rows, loading, error, findRow, ready, lastServerRead, stale } = sessions;
  // A failed refresh with the list on screen is reported, not shown, unless
  // the list may miss the organizer's own change (adminWriteClock).
  const listFailed = useListenerFailureReport('sessions-listener', { error, hasRows: ready, lastServerRead, stale });
  const speakerState = useAdminSpeakers();
  const { findSpeaker } = speakerState;
  const { sessionId: openId = null } = useParams();
  // The list or the day-by-room grid; the address keeps the choice, so a
  // panel opened from the grid closes back to it.
  const [searchParams] = useSearchParams();
  const view = searchParams.get('view') === 'schedule' ? 'schedule' : 'list';
  const viewSearch = view === 'schedule' ? '?view=schedule' : '';
  const showGrid = view === 'schedule' && rows.length > 0;
  const navigate = useNavigate();
  const { publish, run } = usePublishRun(useAdminApi());
  const { showToast } = useToast();
  const [publishing, setPublishing] = useState(null);
  const [notice, setNotice] = useState(null);
  const [resume, setResume] = useState(null);
  const placeNames = new Map(
    (eventConfig.venue?.places ?? []).map((place) => [place.id, place.name]),
  );
  const trackNames = new Map(
    (eventConfig.tracks ?? []).map((track) => [track.letter, track.name || `Track ${track.letter}`]),
  );
  const pendingIds = rows.filter((row) => row.state.id !== 'live').map((row) => row.id);

  // Facts each row shows: its day heading, its place in schedule order, its
  // clashes, and the parent it belongs to.
  const facts = useMemo(() => {
    const map = new Map();
    let order = 0;
    for (const group of groups) {
      for (const row of group.rows) {
        map.set(row.id, { day: group.label, order: order++, clashes: rowClashes(row, rows, eventConfig) });
      }
    }
    return map;
  }, [groups, rows, eventConfig]);
  const clashCount = (row) => {
    const clashes = facts.get(row.id)?.clashes;
    return clashes ? clashes.room.length + clashes.speaker.length : 0;
  };

  function reportPublish(response, ids) {
    const verdict = summarizePublish(response, 'cmsSchedule', ids, 'sessions');
    setNotice({ tone: verdict.ok ? 'ok' : 'error', message: verdict.message });
    showToast(verdict.message, verdict.ok ? { announce: false } : { tone: 'error', announce: false });
  }

  function reportFailure(err, ids) {
    setNotice({ tone: 'error', message: plannerMessage(err.message) });
    showToast(plannerMessage(err.message), { tone: 'error', announce: false });
    if (err?.queueId) setResume({ queueId: err.queueId, ids });
  }

  async function publishIds(ids, which) {
    if (publishing !== null) return;
    setPublishing(which);
    setNotice(null);
    setResume(null);
    try {
      const response = await publish({ collection: 'cmsSchedule', docIds: ids, reviewedAt: reviewedAt('cmsSchedule', ids, rows) });
      reportPublish(response, ids);
    } catch (err) {
      reportFailure(err, ids);
    } finally {
      setPublishing(null);
    }
  }

  async function resumePublish() {
    if (!resume || publishing !== null) return;
    const { queueId, ids } = resume;
    setPublishing('resume');
    try {
      const response = await publish({ queueId });
      setResume(null);
      reportPublish(response, ids);
    } catch (err) {
      reportFailure(err, ids);
    } finally {
      setPublishing(null);
    }
  }

  // The selected sessions with unpublished work, and any draft parent each
  // needs, as the editor's Publish sends them.
  function selectedPublishSet(selected) {
    const ids = new Set();
    for (const row of selected) {
      if (row.state.id === 'live') continue;
      for (const id of publishSetForSession(row, rows)) ids.add(id);
    }
    return [...ids];
  }

  // A new session's panel stays the same panel when its address moves to
  // the created record, so it keeps the form, its result and the created id
  // until the listener delivers the record.
  const [createdKey, setCreatedKey] = useState(null);
  const panelOpen = creating || openId !== null;
  useEffect(() => {
    if (!panelOpen) setCreatedKey(null);
  }, [panelOpen]);

  // Each time carries the zone in force at that instant. An event that
  // crosses a daylight saving change names both in the header and the zone
  // on each time; a session that runs across the change names the zone of
  // each end (#1682).
  const rangeOf = (row) => formatSessionTimeRange(eventConfig, row.current);
  const zones = [...new Set(rows.flatMap((row) => {
    const range = rangeOf(row);
    return [range?.zone, range?.endZone];
  }).filter(Boolean))];
  const whenCell = (row) => {
    const range = zones.length > 1 ? rangeOf(row) : null;
    const time = !range?.zone
      ? sessionTimeText(eventConfig, row.current)
      : range.endZone && range.endZone !== range.zone
        ? `${formatSessionStart(eventConfig, row.current).startLabel} ${range.zone}–${range.endLabel} ${range.endZone}`
        : `${sessionTimeText(eventConfig, row.current)} ${range.zone}`;
    return (
      <span className="flex flex-col">
        <span className="whitespace-nowrap tabular-nums">{time}</span>
        <span className="text-admin-sm text-admin-ink-secondary">{facts.get(row.id)?.day}</span>
      </span>
    );
  };
  const roomCell = (row) => {
    const session = row.current;
    const room = placeNames.get(session.placeId) || session.location;
    const track = session.track ? trackNames.get(session.track) ?? `Track ${session.track}` : null;
    return (
      <span className="flex flex-col">
        {room ? <span>{room}</span> : <span className="text-admin-ink-secondary">No room</span>}
        {track ? <span className="text-admin-sm text-admin-ink-secondary">{track}</span> : null}
      </span>
    );
  };
  const speakerNames = (row) => (row.current.speakerIds ?? [])
    .map((id) => findSpeaker(id)?.displayName).filter(Boolean);
  const speakersCell = (row) => {
    const names = speakerNames(row);
    // Stored speakers whose names have not loaded, or failed to load, are not "No speakers".
    if (!names.length && row.current.speakerIds?.length && (speakerState.loading || speakerState.error)) {
      return <span className="text-admin-ink-secondary">{speakerState.error ? 'Speaker names unavailable' : 'Loading speakers'}</span>;
    }
    if (!names.length) return <span className="text-admin-ink-secondary">No speakers</span>;
    return <>{names.slice(0, 2).join(', ')}{names.length > 2 ? <span className="text-admin-ink-secondary"> and {names.length - 2} more</span> : null}</>;
  };
  const statusCell = (row) => {
    const clashes = facts.get(row.id)?.clashes ?? { room: [], speaker: [] };
    const words = [];
    if (row.state.id !== 'live') words.push(<RecordState key="state" state={row.state} />);
    if (sessionCancelled(row.current)) words.push(<StatusBadge key="cancelled" tone="neutral">Cancelled</StatusBadge>);
    if (hiddenFromSite(row)) words.push(<StatusBadge key="hidden" tone="neutral">Hidden from site</StatusBadge>);
    if (clashes.room.length) words.push(<StatusBadge key="room" tone="caution">{clashWord(clashes.room, 'Room clash')}</StatusBadge>);
    if (clashes.speaker.length) words.push(<StatusBadge key="speaker" tone="caution">{clashWord(clashes.speaker, 'Speaker clash')}</StatusBadge>);
    return words.length
      ? <span className="flex flex-wrap items-start gap-3xs">{words}</span>
      : <span className="sr-only">Live</span>;
  };
  // Chronological order by the stored date and time; a session with no
  // placeable time sorts after every timed one.
  const startKey = (row) => formatSessionTimeRange(eventConfig, row.current)?.startIso ?? null;
  const compareStart = (a, b) => {
    const [x, y] = [startKey(a), startKey(b)];
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return x < y ? -1 : 1;
  };
  const parentTitle = (row) => {
    const parent = row.current.parentId ? findRow(row.current.parentId) : null;
    return parent ? titleOf(parent) : null;
  };
  const titleCell = (row) => (
    <span className="flex min-w-0 flex-col">
      <b className="text-admin-base">{titleOf(row)}</b>
      {parentTitle(row) ? <span className="text-admin-sm text-admin-ink-secondary">Part of {parentTitle(row)}</span> : null}
    </span>
  );

  const open = (row) => navigate(`${encodeURIComponent(row.id)}${viewSearch}`, { state: { keepScroll: true } });
  const chooseView = (next) => navigate(next === 'schedule' ? '?view=schedule' : '.', { replace: true, state: { keepScroll: true } });

  return (
    <div className="flex flex-col gap-md">
      <AdminPendingSave busy={publishing !== null} />
      <AdminPageHeader
        title="Sessions"
        identifiers={`${rows.length} session${rows.length === 1 ? '' : 's'}`}
        description={zones.length ? `Times are in ${zones.join(' or ')}.` : 'Sessions in schedule order.'}
        actions={
          <>
            {resume ? (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={resumePublish}
                disabled={publishing !== null}
              >
                <BusyLabel busy={publishing === 'resume'} measured pending="Resuming the publish…">Resume publish</BusyLabel>
              </button>
            ) : null}
            {pendingIds.length > 0 ? (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => publishIds(pendingIds, 'all')}
                disabled={publishing !== null}
              >
                <BusyLabel busy={publishing === 'all'} measured pending="Publishing sessions…">{`Publish all (${pendingIds.length})`}</BusyLabel>
              </button>
            ) : null}
            <Link to={`${NEW_SESSION}${viewSearch}`} state={{ keepScroll: true }} className={primaryButtonClass}>
              Add session
            </Link>
          </>
        }
      />
      <PublishRunProgress run={run} />
      <DeletedRecordResult />
      <PlannerFeatureControls choices={[{ key: 'schedule', label: 'Public schedule' }, { key: 'sessionBookmarks', label: 'Save sessions' }]} />

      {notice ? <Notice tone={notice.tone} message={notice.message} /> : null}

      {listFailed ? (
        <Notice
          tone="caution"
          message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : "The session list did not refresh. Reconnecting…"}
        />
      ) : null}

      {/* A search matches speaker names, so say when they are missing, outside any row a search can hide. */}
      {!loading && (speakerState.loading || speakerState.error) && rows.some((row) => row.current.speakerIds?.length) ? (
        <Notice
          tone={speakerState.error ? 'caution' : 'info'}
          message={speakerState.error
            ? 'Speaker names did not load, so a search by speaker can miss sessions.'
            : 'Loading speaker names. Until they load, a search by speaker can miss sessions.'}
        />
      ) : null}

      {rows.length > 0 || loading ? (
        <div role="group" aria-label="View" className="admin-chipset self-start">
          {[['list', 'List'], ['schedule', 'Schedule']].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={view === id} onClick={() => chooseView(id)}>{label}</button>
          ))}
        </div>
      ) : null}

      {!loading && showGrid ? (
        <SessionScheduleGrid
          groups={groups}
          eventConfig={eventConfig}
          clashesOf={(row) => facts.get(row.id)?.clashes ?? { room: [], speaker: [] }}
          onOpen={open}
          openKey={openId}
        />
      ) : null}
      {loading ? (
        <AdminLoadingState recover label="Loading sessions…" rows={4} />
      ) : (
        // The list stays mounted under the grid, so its search, filter, sort
        // and selection are there when staff switch back.
        <div hidden={showGrid} className="min-w-0">
          <RecordList
            name="Sessions"
            noun={{ one: 'session', other: 'sessions' }}
            items={rows}
            getKey={(row) => row.id}
            itemName={titleOf}
            columns={[
              { id: 'title', header: 'Session', sort: (a, b) => titleOf(a).localeCompare(titleOf(b)), cell: titleCell },
              {
                id: 'when', header: 'When', sortWords: ['Earliest first', 'Latest first'],
                sort: (a, b) => compareStart(a, b) || (facts.get(a.id)?.order ?? 0) - (facts.get(b.id)?.order ?? 0), cell: whenCell,
              },
              { id: 'room', header: 'Room', cell: roomCell },
              { id: 'speakers', header: 'Speakers', cell: speakersCell },
              { id: 'status', header: 'Status', cell: statusCell },
            ]}
            search={{ placeholder: 'Search by title, room or speaker', text: (row) => [
              titleOf(row), placeNames.get(row.current.placeId), row.current.location, facts.get(row.id)?.day, ...speakerNames(row),
            ].filter(Boolean).join(' ') }}
            filters={[
              { id: 'unpublished', label: 'Not published', match: (row) => row.state.id !== 'live' },
              { id: 'clashes', label: 'Clashes', match: (row) => clashCount(row) > 0 },
              { id: 'cancelled', label: 'Cancelled', match: (row) => sessionCancelled(row.current) },
              { id: 'hidden', label: 'Hidden', match: (row) => hiddenFromSite(row) },
            ]}
            describe={({ shown, total, filter }) => {
              const of = shown === total ? `${total} ${total === 1 ? 'session' : 'sessions'}` : `${shown} of ${total} sessions`;
              if (filter === 'unpublished') return `${of} ${shown === 1 ? 'has' : 'have'} changes to publish`;
              if (filter === 'clashes') return `${of} share a room or a speaker with another session at the same time`;
              return of;
            }}
            onOpen={open}
            openKey={openId}
            bulkActions={(selected, clear) => {
              const ids = selectedPublishSet(selected);
              return (
                <button
                  type="button"
                  aria-busy={publishing === 'selected' || undefined}
                  onClick={() => {
                    if (!selected.length) {
                      setNotice({ tone: 'info', message: 'Select the sessions to publish first.' });
                      return;
                    }
                    if (!ids.length) {
                      setNotice({ tone: 'info', message: 'The selected sessions are already live.' });
                      return;
                    }
                    publishIds(ids, 'selected').then(clear);
                  }}
                >
                  <BusyLabel busy={publishing === 'selected'} measured pending="Publishing sessions…">Publish selected</BusyLabel>
                </button>
              );
            }}
            card={(row) => (
              <span className="flex min-w-0 flex-col gap-3xs">
                {titleCell(row)}
                <span className="text-admin-sm">{whenCell(row)}</span>
                <span className="text-admin-sm">{roomCell(row)}</span>
                {statusCell(row)}
              </span>
            )}
            empty={(
              <AdminEmptyState
                title="No sessions yet"
                description="Add a session to start your program."
                action={<Link to={NEW_SESSION} state={{ keepScroll: true }} className={primaryButtonClass}>Add session</Link>}
              />
            )}
          />
        </div>
      )}

      {/* The sessions attendees saved most (issue #182), from the public
          bookmark counts. It sits under the list, so its own load never
          moves the rows. */}
      {!loading && rows.length > 0 ? <SessionPopularityPanel groups={groups} /> : null}

      {panelOpen ? (
        <AdminSessionEditor
          key={creating || openId === createdKey ? 'new' : openId}
          mode={creating ? 'create' : 'edit'}
          sessionId={openId}
          onCreated={setCreatedKey}
          sessions={sessions}
          speakers={speakerState}
        />
      ) : null}
    </div>
  );
}

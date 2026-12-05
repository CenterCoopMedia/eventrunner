import '../plannerFields.css';
// /admin/pitches: the session pitch queue (ADR 0008, admin review) on the
// shared RecordList. A pitch opens in a side panel over the queue
// (/admin/pitches/:pitchId renders this page, which opens the panel), so the
// queue keeps its search, filter and place.
//
// The call for sessions shows as one line of fixed height above the queue;
// its form lives on its own page, /admin/pitches/settings (issue #1582), so
// a form whose height depends on saved values never opens above a list that
// loads separately. CSV imports are /admin/pitches/import. Downloads hold
// contact details, never private notes.
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { isServerDelivery, readStamp } from '../adminWriteClock.js';
import { subscribePitchCall } from '../../lib/pitchSource.js';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { readPresenters } from 'shared/pitchForm';
import { readPitchFormUrl } from 'shared/pitch';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { subscribeAdminCollection } from '../adminSource.js';
import { saveTextFile } from '../downloadFile.js';
import { toMillis } from '../versionHistory.js';
import { pitchQueueCsv } from '../pitchCsv.js';
import { PITCH_STATUS_LABELS, PITCH_STATUS_OPTIONS, PITCH_STATUS_TONES, pitchRow } from '../pitchStatus.js';
import PitchSourceMarkers from './PitchSourceMarkers.jsx';
import AdminPageHeader, { AdminEmptyState, AdminLoadingState, StatusBadge } from '../components/adminChrome.jsx';
import RecordList from '../components/RecordList.jsx';
import { Notice, rowTitleLinkClass, secondaryButtonClass } from '../components/formControls.jsx';
import { SessionPitchPanel } from './AdminSessionPitch.jsx';

/** The row's detail line: what, how long, which track and how many presenters. */
function detailOf(row) {
  const presenters = readPresenters(row).length;
  return [
    row.format,
    row.lengthMinutes ? `${row.lengthMinutes} min` : null,
    row.track,
    presenters > 1 ? `${presenters} presenters` : null,
  ].filter(Boolean).join(' · ');
}

const newestFirst = (a, b) => (toMillis(b.createdAt) ?? -Infinity) - (toMillis(a.createdAt) ?? -Infinity) || a.id.localeCompare(b.id);

/** The call for sessions in one sentence. */
export function callSentence(settings, timeZone, now = Date.now()) {
  if (!settings) return '';
  const where = readPitchFormUrl(settings.externalFormUrl) ? ' on an external form' : ' on this site’s form';
  if (settings.enabled !== true) return 'Not accepting pitches.';
  if (!settings.closesAt) return `Accepting pitches${where} until you close the call.`;
  const closes = new Date(settings.closesAt);
  if (!Number.isFinite(closes.getTime())) return `Accepting pitches${where}.`;
  // dateStyle cannot be combined with timeZoneName, so the parts are named.
  const when = closes.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: timeZone || undefined, timeZoneName: 'short' });
  return closes.getTime() <= now ? `The call closed ${when}.` : `Accepting pitches${where} until ${when}.`;
}

export default function AdminSessionPitches() {
  const { isOperator } = useAuth();
  const { eventConfig } = useEventConfig();
  const { pitchId: openId = null } = useParams();
  const navigate = useNavigate();
  const [settings, setSettings] = useState(null);
  const [settingsFailed, setSettingsFailed] = useState(false);
  useEffect(() => subscribePitchCall((next) => { setSettings(next); setSettingsFailed(false); }, () => setSettingsFailed(true)), []);
  const [rows, setRows] = useState(null);
  const [listError, setListError] = useState(null);
  // The rows the list shows under its filter and search: Download pitches
  // saves these (docs/operator/session-pitches.md).
  const [shownRows, setShownRows] = useState(null);
  const [notice, setNotice] = useState('');
  // The call line reads the clock at each render; a timer renders it again
  // when a future deadline passes.
  const [tick, setTick] = useState(0);
  const closesAtMs = settings?.enabled === true && settings.closesAt ? new Date(settings.closesAt).getTime() : NaN;
  useEffect(() => {
    if (!Number.isFinite(closesAtMs) || closesAtMs <= Date.now()) return undefined;
    // setTimeout holds at most about 24.8 days; a later deadline re-arms then.
    const timer = setTimeout(() => setTick((count) => count + 1), Math.min(closesAtMs - Date.now() + 50, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [closesAtMs, tick]);
  const [lastServerRead, setLastServerRead] = useState(undefined);
  useEffect(() => subscribeAdminCollection('session_pitches', (docs, metadata) => {
    setRows(docs.map(pitchRow).sort(newestFirst));
    setListError(null);
    if (isServerDelivery(metadata)) setLastServerRead(readStamp());
  }, setListError), []);
  // A failed refresh with the list on screen is reported, not shown, unless
  // the list may miss the organizer's own change; Download says why it waits.
  const listFailed = useListenerFailureReport('pitches-listener', { error: listError, hasRows: rows !== null, lastServerRead });
  const total = rows?.length ?? 0;
  // A download is refused while the list is not current: after a failed
  // refresh the cached rows may predate an edit.
  const download = (list, name) => {
    if (!rows) return setNotice('The pitches have not loaded yet, so there is nothing to download.');
    if (listError) return setNotice('The list did not refresh, so a download could be out of date. Try again once it reconnects.');
    return saveTextFile(name, pitchQueueCsv(list));
  };
  const presenterNames = (row) => readPresenters(row).map((presenter) => presenter.name || '').join(' ');
  const open = (row) => navigate(encodeURIComponent(row.id), { state: { keepScroll: true } });

  const titleCell = (row) => (
    <span className="flex min-w-0 flex-col">
      <b className="text-admin-base">{row.title}</b>
      <span className="text-admin-sm text-admin-ink-secondary">{[row.email, row.organization].filter(Boolean).join(' · ')}</span>
    </span>
  );
  const decisionCell = (row) => (
    <span className="flex flex-col items-start gap-3xs">
      <span className="flex flex-wrap gap-3xs">
        <StatusBadge tone={PITCH_STATUS_TONES[row.status]}>{PITCH_STATUS_LABELS[row.status]}</StatusBadge>
        {row.submitted ? <StatusBadge tone="neutral">Edited by staff</StatusBadge> : null}
        {row.conversion ? <StatusBadge tone="neutral">Drafts created</StatusBadge> : null}
      </span>
      <PitchSourceMarkers row={row} />
    </span>
  );
  const receivedCell = (row) => {
    const ms = toMillis(row.createdAt);
    return ms === null
      ? <span className="text-admin-ink-secondary">Not recorded</span>
      : <span className="whitespace-nowrap tabular-nums">{new Date(ms).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: eventConfig?.timezone || undefined })}</span>;
  };

  return (
    <div className="flex flex-col gap-md [overflow-wrap:anywhere]">
      <AdminPageHeader
        title="Session pitches"
        identifiers={rows ? `${total} pitch${total === 1 ? '' : 'es'}` : 'Counting pitches…'}
        description="Review proposals and choose sessions for your program. Decisions do not send email."
        actions={<Link to="import" className={secondaryButtonClass}>Import pitches</Link>}
        more={[
          ...(isOperator ? [{ label: 'Call settings', to: 'settings' }] : []),
          { label: 'Download pitches', onSelect: () => download(shownRows ?? rows, 'session-pitches.csv') },
        ]}
      />
      {/* One line of fixed height: the call's state, and where to change it. */}
      <p className="admin-pitch-call flex min-h-admin-control flex-wrap items-center gap-x-xs text-admin-base" role="status">
        <span>{settings ? callSentence(settings, eventConfig?.timezone, Date.now()) : settingsFailed ? 'The call settings did not load. Trying again…' : 'Checking the call for sessions…'}</span>
        {settings && settingsFailed ? <span className="text-admin-ink-secondary">The call settings did not refresh. Trying again…</span> : null}
        {isOperator ? <Link to="settings" className={rowTitleLinkClass}>Change call settings</Link> : null}
        <Link to="/pitch" className={rowTitleLinkClass}>Open the public pitch form</Link>
      </p>
      <p className="text-admin-sm text-admin-ink-secondary">Downloads hold contact details: keep the file private. Private notes are left out.</p>
      {notice ? <Notice message={notice} /> : null}
      {listFailed ? <Notice tone="caution" message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : 'The list did not refresh. Trying again…'} /> : null}
      {rows === null ? <AdminLoadingState label="Loading session pitches…" rows={4} /> : (
        <RecordList
          name="Session pitches"
          noun={{ one: 'pitch', other: 'pitches' }}
          items={rows}
          getKey={(row) => row.id}
          itemName={(row) => row.title}
          columns={[
            { id: 'title', header: 'Pitch', sort: (a, b) => String(a.title).localeCompare(String(b.title)), cell: titleCell },
            { id: 'details', header: 'Details', cell: (row) => detailOf(row) || <span className="text-admin-ink-secondary">No details</span> },
            { id: 'decision', header: 'Decision', cell: decisionCell },
            { id: 'received', header: 'Received', sortWords: ['Oldest first', 'Newest first'], sort: (a, b) => -newestFirst(a, b), cell: receivedCell },
          ]}
          search={{ placeholder: 'Title, email, organization or presenter', text: (row) => `${row.title} ${row.email} ${row.organization || ''} ${presenterNames(row)}` }}
          filters={PITCH_STATUS_OPTIONS.map((option) => ({ id: option.value, label: option.label, match: (row) => row.status === option.value }))}
          describe={({ shown, total: all, filter }) => {
            const of = shown === all ? `${all} ${all === 1 ? 'pitch' : 'pitches'}` : `${shown} of ${all} pitches`;
            return filter === 'all' ? of : `${of}: ${PITCH_STATUS_LABELS[filter].toLowerCase()}`;
          }}
          onShownChange={setShownRows}
          onOpen={open}
          openKey={openId}
          bulkActions={(selected) => (
            <button
              type="button"
              onClick={() => (selected.length
                ? download(selected, 'session-pitches-selected.csv')
                : setNotice('Select the pitches to download first, or use Download pitches in the more menu.'))}
            >
              Download selected
            </button>
          )}
          card={(row) => (
            <span className="flex min-w-0 flex-col gap-3xs">
              {titleCell(row)}
              {detailOf(row) ? <span className="text-admin-sm">{detailOf(row)}</span> : null}
              {decisionCell(row)}
            </span>
          )}
          empty={(
            <AdminEmptyState title="No pitches yet" description="Import proposals to start your review." action={<Link to="import" className={secondaryButtonClass}>Import pitches</Link>} />
          )}
        />
      )}
      {openId ? <SessionPitchPanel key={openId} pitchId={openId} /> : null}
    </div>
  );
}

import { plannerError, plannerMessage } from '../plannerErrors.js';
import '../plannerFields.css';
import PlannerFeatureControls from '../components/PlannerFeatureControls.jsx';
// Session materials (issue #23; bulk download and coverage,
// issue #189). `session_materials` is fully server-only, even for an admin's
// direct read, so every operation here goes through Cloud Functions
// (functions/src/materials/*).
//
// ONE LIST FOR THE WHOLE EVENT. The page reads every material at once
// (`listAllSessionMaterials`, staff tier) and filters it here by session and
// review state, so the table, the selection and the coverage panel all read
// the same array. The sessions come from the admin listeners, live documents
// only: a material needs a live session, and a hidden session still has
// materials to review.
//
// THE ARCHIVE. A file row carries a checkbox; a link row does not, because a
// link has no bytes to put in an archive. "Download as archive" posts the
// selected ids to `downloadSessionMaterialsArchive`, which streams one zip
// through the function (no signed URL; see functions/src/materials/bulk.cjs)
// and records one admin_logs row per file before the first byte. The button
// never takes `disabled`: with nothing or too much selected it says why, and
// while the archive builds it carries aria-busy and aria-disabled and ignores
// a press, so focus stays where the admin left it.
//
// COVERAGE. The panel reads the same material array the table renders,
// before any filter (admin/materialsCoverage.js holds the rule).
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { downloadSessionMaterialFile } from '../../lib/materialsSource.js';
import { focusFirstError } from '../../lib/focusFirstError.js';
import { useCreateOnce } from '../../lib/useCreateOnce.js';
import { useAdminApi } from '../adminApi.js';
import AdminIconControl from '../components/AdminIconControl.jsx';
import { DEFAULT_SORT, REVIEW_LABEL, filterMaterials } from '../components/MaterialsTable.jsx';
import {
  ArchiveAction, MaterialActions, MaterialPanel, ReviewBadge, materialChanged, materialKind, materialName, useMaterialsArchive,
} from '../components/MaterialRecord.jsx';
import RecordList from '../components/RecordList.jsx';
import { useAdminSessions } from '../useAdminSessions.js';
import { useAdminSpeakers } from '../useAdminSpeakers.js';
import { liveSessions, materialsCoverage } from '../materialsCoverage.js';
import { MAX_ARCHIVE_FILES, downloadMaterialsArchive } from '../materialsArchive.js';
import {
  FieldError,
  Panel,
  SelectField,
  ServerErrorSummary,
  TextField,
  Notice,
  primaryButtonClass,
  rowMetaClass,
  rowTitleLinkClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
} from '../components/adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';

const RULED_ITEM_CLASS = 'border-b-admin-hairline border-admin-rule-hairline py-xs last:border-b-0';

/** "2:02 PM EDT" on the event's clock; the browser's clock if the zone is unreadable. */
function formatReadAt(date, timeZone) {
  const options = { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', options).format(date);
  }
}

function AddLinkForm({ sessionId, onAdded }) {
  const call = useAdminApi();
  const { showToast } = useToast();
  const formRef = useRef(null);
  const createOnce = useCreateOnce(sessionId);
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  async function submit(event) {
    event.preventDefault();
    // The control stays enabled while the URL is missing (#219): a disabled
    // control says nothing, so pressing Add with an empty field now moves
    // the operator to that field instead of doing nothing.
    if (!url) {
      focusFirstError(formRef.current);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await createOnce({ url, label }, (createId) => (
        call('addSessionMaterialLink', { createId, sessionId, url, label })
      ));
      setUrl('');
      setLabel('');
      showToast('Material added.');
      onAdded();
    } catch (err) {
      // The message sends the reader to the list, so the list is read again.
      if (err?.code === 'already-created') onAdded();
      setError(plannerError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form ref={formRef} className="flex flex-col gap-sm" onSubmit={submit}>
      <ServerErrorSummary error={error} formRef={formRef} />
      <TextField hint="Add the full address of the material attendees should open." label="Link" value={url} onChange={setUrl} type="url" required
        error={error?.fieldErrors?.find((item) => item.field === 'url')?.message} />
      <TextField hint="Optional. Leave empty to show “External link”."
        label="Link text"
        value={label}
        onChange={setLabel}
        
      />
      <div>
        <button
          type="submit"
          className={primaryButtonClass}
          disabled={saving}
          aria-busy={saving || undefined}
        >
          <BusyLabel busy={saving} pending="Adding the link…">Add link</BusyLabel>
        </button>
      </div>
    </form>
  );
}

/** A figure in the coverage sentence: the data face, bold. */
function Figure({ children }) {
  return <span className="font-admin-data font-bold">{children}</span>;
}

function CoverageSummary({ coverage, readAt, timeZone }) {
  const { consideredCount, coveredCount } = coverage;
  const uncovered = coverage.uncoveredSessions.length;
  const speakers = coverage.uncoveredSpeakers.length;
  return (
    <p className="text-admin-base text-admin-ink">
      <Figure>{coveredCount}</Figure> of <Figure>{consideredCount}</Figure>{' '}
      {consideredCount === 1 ? 'session' : 'sessions'} with speakers {coveredCount === 1 ? 'has' : 'have'} materials.{' '}
      <Figure>{uncovered}</Figure> {uncovered === 1 ? 'has' : 'have'} none.{' '}
      <Figure>{speakers}</Figure> {speakers === 1 ? 'speaker has' : 'speakers have'} no materials on any of their
      sessions. Read at <Figure>{formatReadAt(readAt, timeZone)}</Figure>.
    </p>
  );
}

function CoveragePanel({ materials, truncated, readAt, sessions, sessionsState, speakersState, timeZone }) {
  const headingId = useId();
  const coverage = useMemo(
    () => materialsCoverage({ sessions, speakers: speakersState.speakers, materials }),
    [sessions, speakersState.speakers, materials],
  );

  let body;
  if (truncated) {
    body = <Notice tone="caution" message="The list stops at 2,000 materials, so coverage is not shown." />;
  } else if (sessionsState.error || speakersState.error) {
    body = <Notice tone="error" message="Coverage needs the session and speaker lists, and they did not load." />;
  } else if (sessionsState.loading || speakersState.loading) {
    body = <AdminLoadingState label="Loading coverage…" />;
  } else if (coverage.consideredCount === 0) {
    body = (
      <p className="text-admin-sm text-admin-ink-secondary">
        No session has a speaker yet, so there is nothing to cover.
      </p>
    );
  } else {
    body = (
      <div className="flex flex-col gap-md">
        <CoverageSummary coverage={coverage} readAt={readAt} timeZone={timeZone} />
        {coverage.uncoveredSessions.length === 0 ? (
          <p className="text-admin-sm text-admin-ink-secondary">
            Every session with a speaker has at least one material.
          </p>
        ) : (
          <section aria-labelledby={`${headingId}-sessions`} className="flex flex-col gap-2xs">
            <h3 id={`${headingId}-sessions`} className="text-admin-base font-bold text-admin-ink">
              Sessions with no materials</h3>
            <ul className="flex flex-col">
              {coverage.uncoveredSessions.map((session) => (
                <li key={session.id} className={RULED_ITEM_CLASS}>
                  <Link to={`/admin/sessions/${encodeURIComponent(session.id)}`} className={rowTitleLinkClass}>
                    {session.title}
                  </Link>
                  <p className="text-admin-sm text-admin-ink-secondary">
                    {session.dayLabel}. Speakers: {session.speakers.map((speaker) => speaker.name).join(', ')}.
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}
        {coverage.uncoveredSpeakers.length > 0 ? (
          <section aria-labelledby={`${headingId}-speakers`} className="flex flex-col gap-2xs">
            <h3 id={`${headingId}-speakers`} className="text-admin-base font-bold text-admin-ink">
              Speakers with no materials</h3>
            <ul className="flex flex-col">
              {coverage.uncoveredSpeakers.map((speaker) => (
                <li key={speaker.id} className={RULED_ITEM_CLASS}>
                  {speaker.known ? (
                    <Link to={`/admin/speakers/${encodeURIComponent(speaker.id)}`} className={rowTitleLinkClass}>
                      {speaker.name}
                    </Link>
                  ) : (
                    <span className={`break-all ${rowMetaClass}`}>{'Speaker unavailable'}</span>
                  )}
                  <p className="text-admin-sm text-admin-ink-secondary">
                    Sessions: {speaker.sessions.map((session) => session.title).join(', ')}.
                  </p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <Panel
      title="Coverage"
      description="A pending or approved material counts. A rejected one does not. Sessions with no speaker are left out."
    >
      {body}
    </Panel>
  );
}

export default function AdminMaterialsTab() {
  const call = useAdminApi();
  const { user } = useAuth();
  const { eventConfig } = useEventConfig();
  const sessionsState = useAdminSessions();
  const speakersState = useAdminSpeakers();
  const sessionFieldRef = useRef(null);

  const [result, setResult] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [sessionFilter, setSessionFilter] = useState('');
  const [openId, setOpenId] = useState(null);
  // What each material is doing now, and its last failure, by id. The row,
  // the phone card and the side panel all read it.
  const [work, setWork] = useState({});
  const { showToast } = useToast();
  // A list request is out. Refresh and Try again state it and ignore a
  // press while it lasts; the ref answers a press in the same tick.
  const [listing, setListing] = useState(false);
  const listingRef = useRef(false);
  // A first load failed (not a refusal), so the error state and its Try
  // again stay in place until a list arrives, through each retry.
  const [retryShown, setRetryShown] = useState(false);
  const focusListRef = useRef(false);
  const listBodyRef = useRef(null);
  const listRef = useRef(null);
  // Guards against an out-of-order response: every row action and every
  // Refresh calls load() again while an earlier request may still be in
  // flight. Each call bumps this ref and keeps its own value; a response
  // applies only if it is still the newest request when it lands.
  const requestIdRef = useRef(0);
  const downloadingRef = useRef(new Set());

  const load = useCallback(async () => {
    const requestId = (requestIdRef.current += 1);
    listingRef.current = true;
    setListing(true);
    // The old error goes when the new request starts, so a second failure
    // mounts a fresh alert rather than leaving the first one in place.
    setLoadError(null);
    try {
      const response = await call('listAllSessionMaterials', {});
      if (requestIdRef.current !== requestId) return; // superseded by a newer request
      setResult({
        materials: Array.isArray(response.materials) ? response.materials : [],
        truncated: response.truncated === true,
        readAt: new Date(),
      });
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setLoadError(err);
      if (err?.status !== 403) setRetryShown(true);
    } finally {
      if (requestIdRef.current === requestId) {
        listingRef.current = false;
        setListing(false);
      }
    }
  }, [call]);

  useEffect(() => {
    load();
  }, [load]);

  /** Refresh and Try again: one request at a time. */
  function refresh({ fromRetry = false } = {}) {
    if (listingRef.current) return;
    focusListRef.current = fromRetry;
    load();
  }

  // Try again leaves the page when the list arrives, so focus goes to what
  // replaced it: the table, or the empty state's action.
  useEffect(() => {
    if (!result || !focusListRef.current) return;
    focusListRef.current = false;
    const body = listBodyRef.current;
    (body?.querySelector('[role="region"]') ?? body?.querySelector('button'))?.focus();
  }, [result]);

  const sessions = useMemo(
    () => liveSessions(sessionsState.rows, eventConfig?.days ?? [], eventConfig?.timezone),
    [sessionsState.rows, eventConfig?.days, eventConfig?.timezone],
  );
  const sessionById = useMemo(
    () => new Map(sessions.map((session, index) => [session.id, { ...session, index }])),
    [sessions],
  );

  const materials = useMemo(() => result?.materials ?? [], [result]);
  const shown = useMemo(
    () => filterMaterials(materials, { sessionFilter, reviewFilter: '', sort: DEFAULT_SORT, sessionById }),
    [materials, sessionFilter, sessionById],
  );
  const sessionTitleOf = (material) => sessionById.get(material.sessionId)?.title ?? null;
  const openMaterial = materials.find((material) => material.id === openId) ?? null;

  const note = (id, change) => setWork((current) => ({ ...current, [id]: { ...current[id], ...change } }));

  /**
   * One write on one material, then the list again. `apply` puts the saved
   * change in the rows first, so a list that then fails to load does not
   * leave the old state, or a deleted material, in the open panel.
   */
  async function change(material, name, body, apply, done, failed) {
    note(material.id, { busy: true, error: null });
    try {
      await call(name, { materialId: material.id, ...body });
      showToast(done);
      setResult((current) => (current ? { ...current, materials: apply(current.materials) } : current));
      load();
    } catch (err) {
      const message = plannerMessage(err.message || failed);
      note(material.id, { error: message });
      showToast(message, { tone: 'error', announce: false });
      if (err.code === 'stale-confirmation') load();
    } finally {
      note(material.id, { busy: false });
    }
  }
  const seen = ({ filename, url, reviewStatus }) => ({ filename, url, reviewStatus });
  const review = (material, reviewStatus) => change(material, 'setMaterialReviewStatus',
    { reviewStatus, expected: seen(material) },
    (rows) => rows.map((row) => (row.id === material.id ? { ...row, reviewStatus } : row)),
    `Marked ${REVIEW_LABEL[reviewStatus].toLowerCase()}.`, 'The review status was not updated. Try again.');
  const remove = (material) => change(material, 'deleteSessionMaterial', { expected: seen(material) },
    (rows) => rows.filter((row) => row.id !== material.id), 'Material deleted.', 'The material was not deleted. Try again.');

  async function download(material) {
    if (downloadingRef.current.has(material.id)) return;
    downloadingRef.current.add(material.id);
    note(material.id, { downloading: true, error: null });
    try {
      await downloadSessionMaterialFile({ user, materialId: material.id, filename: materialName(material) });
    } catch (err) {
      note(material.id, { error: plannerMessage(err.message || 'The file did not download. Try again.') });
    } finally {
      downloadingRef.current.delete(material.id);
      note(material.id, { downloading: false });
    }
  }

  /** Resolves to the failure in words, or null. */
  async function downloadArchive(materialIds) {
    try {
      await downloadMaterialsArchive({
        getIdToken: () =>
          user && typeof user.getIdToken === 'function'
            ? user.getIdToken()
            : Promise.reject(new Error('not signed in')),
        materialIds,
      });
      return null;
    } catch (err) {
      return plannerMessage(err.message);
    }
  }
  const archive = useMaterialsArchive({ maxFiles: MAX_ARCHIVE_FILES, download: downloadArchive });

  // SelectField forwards no ref, so the wrapper finds its select.
  function chooseSession() {
    sessionFieldRef.current?.querySelector('select')?.focus();
  }

  const refused = loadError?.status === 403;
  const sessionOptions = [
    { value: '', label: 'All sessions' },
    ...sessions.map((session) => ({ value: session.id, label: session.title })),
  ];

  let tableBody;
  if (refused) {
    tableBody = (
      <div className="px-md pb-md">
        <Notice tone="error" message={loadError.message} />
      </div>
    );
  } else if (!result && (loadError || retryShown)) {
    // The button keeps its place through the retry, so focus stays on it.
    tableBody = (
      <div className="flex flex-col items-start gap-sm px-md pb-md">
        {loadError ? <ServerErrorSummary error={loadError} title="The materials did not load" /> : null}
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => refresh({ fromRetry: true })}
          aria-busy={listing ? 'true' : undefined}
          aria-disabled={listing ? 'true' : undefined}
        >
          <BusyLabel busy={listing} pending="Loading the materials…">Try again</BusyLabel>
        </button>
      </div>
    );
  } else if (!result) {
    tableBody = (
      <div className="px-md pb-md">
        <AdminLoadingState label="Loading materials…" />
      </div>
    );
  } else if (materials.length === 0) {
    tableBody = (
      <div className="px-md pb-md">
        <AdminEmptyState
          title="No session has materials yet."
          action={
            <button type="button" className={secondaryButtonClass} onClick={chooseSession}>
              Choose a session to add a link
            </button>
          }
        />
      </div>
    );
  } else if (shown.length === 0) {
    tableBody = (
      <div className="px-md pb-md">
        <AdminEmptyState
          title="No materials match this session."
          action={
            <button type="button" className={secondaryButtonClass} onClick={() => setSessionFilter('')}>
              Show all materials
            </button>
          }
        />
      </div>
    );
  } else {
    const reviewCell = (material) => (
      <span className="flex flex-col items-start gap-3xs">
        <ReviewBadge material={material} />
        {openId === material.id ? null : <FieldError role="alert" message={work[material.id]?.error} />}
      </span>
    );
    tableBody = (
      <RecordList
        name="Materials"
        noun={{ one: 'material', other: 'materials' }}
        items={shown}
        getKey={(material) => material.id}
        itemName={materialName}
        columns={[
          {
            id: 'material', header: 'Material', sort: (a, b) => materialName(a).localeCompare(materialName(b)),
            cell: (material) => (
              <span className="flex flex-col">
                <b className="text-admin-base wrap-anywhere" data-material-name="">{materialName(material)}</b>
                <span className="text-admin-xs text-admin-ink-secondary">{materialKind(material)}</span>
              </span>
            ),
          },
          {
            id: 'session', header: 'Session', sortWords: ['Schedule order', 'Reverse schedule order'],
            sort: (a, b) => sessionById.get(a.sessionId).index - sessionById.get(b.sessionId).index,
            blank: (material) => sessionById.get(material.sessionId)?.index == null,
            cell: (material) => <span className="wrap-anywhere">{sessionTitleOf(material) ?? 'Session unavailable'}</span>,
          },
          { id: 'review', header: 'Review', cell: reviewCell },
          {
            id: 'changed', header: 'Changed', sortWords: ['Oldest first', 'Newest first'],
            sort: (a, b) => a.updatedAt - b.updatedAt,
            blank: (material) => material.updatedAt == null,
            cell: (material) => <span className="tabular-nums">{materialChanged(material)}</span>,
          },
        ]}
        sortedBy={{ column: 'session', direction: 'ascending' }}
        search={{ placeholder: 'Search by name or session', text: (material) => `${materialName(material)} ${sessionTitleOf(material) ?? ''}` }}
        filters={Object.entries(REVIEW_LABEL).map(([id, label]) => ({ id, label, match: (material) => material.reviewStatus === id }))}
        onOpen={(material) => setOpenId(material.id)}
        openKey={openId}
        canSelect={(material) => material.type === 'file'}
        rowActions={(material) => <MaterialActions material={material} work={work[material.id]} onDownload={download} onReview={review} />}
        bulkActions={(files, clear) => (
          <ArchiveAction files={files} clear={clear} scope={sessionFilter} archive={archive} />
        )}
        card={(material) => (
          <span className="flex min-w-0 flex-col items-start gap-3xs">
            <b className="wrap-anywhere">{materialName(material)}</b>
            <span className="text-admin-sm text-admin-ink-secondary wrap-anywhere">{materialKind(material)} · {sessionTitleOf(material) ?? 'Session unavailable'}</span>
            <span className="text-admin-sm tabular-nums text-admin-ink-secondary">Changed {materialChanged(material)}</span>
            {reviewCell(material)}
          </span>
        )}
        empty={null}
      />
    );
  }

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Materials"
        description="Every session’s files and links. Download files one at a time or together as one archive, and see which sessions have nothing yet."
      />
      <PlannerFeatureControls choices={[{ key: 'sessionMaterials', label: 'Session materials' }]} />

      <div ref={sessionFieldRef} className="max-w-[36rem]">
        <SelectField label="Session" value={sessionFilter} onChange={setSessionFilter} options={sessionOptions} />
      </div>

      {sessionFilter ? (
        <Panel title="Add a link" description="Share an external resource with attendees of the selected session.">
          <AddLinkForm sessionId={sessionFilter} onAdded={load} />
        </Panel>
      ) : null}

      <Panel
        title="Materials"
        flush
        actions={
          <AdminIconControl
            className={secondaryButtonClass}
            onClick={() => refresh()}
            aria-busy={listing ? 'true' : undefined}
            aria-disabled={listing ? 'true' : undefined}
            busy={listing}
            label={listing ? 'Refreshing the list…' : 'Refresh'}
            icon="refresh"
          />
        }
      >
        {/* The list is cut at 2,000 rows, so the table says so before an
            empty filter can read as "nothing exists". */}
        {result?.truncated && !refused ? (
          <div className="px-md pb-sm">
            <Notice tone="caution" message="The list stops at 2,000 materials. Some materials are not shown." />
          </div>
        ) : null}
        {/* A refresh that fails keeps the last list on screen and says so. */}
        {result && loadError && !refused ? (
          <div className="px-md pb-sm">
            <ServerErrorSummary error={loadError} title="The materials did not load" />
          </div>
        ) : null}
        <div ref={listBodyRef}>
          {result && !refused && shown.length > 0
            ? <div ref={listRef} role="region" aria-label="Materials" tabIndex={-1} className="px-md pb-md">{tableBody}</div>
            : tableBody}
        </div>
      </Panel>

      {openMaterial ? (
        <MaterialPanel material={openMaterial} sessionTitle={sessionTitleOf(openMaterial)} work={work[openMaterial.id]}
          onDownload={download} onReview={review} onRemove={remove} onClose={() => setOpenId(null)} returnFocusRef={listRef} />
      ) : null}

      {result && !refused ? (
        <CoveragePanel
          materials={materials}
          truncated={result.truncated}
          readAt={result.readAt}
          sessions={sessions}
          sessionsState={sessionsState}
          speakersState={speakersState}
          timeZone={eventConfig?.timezone}
        />
      ) : null}
    </div>
  );
}

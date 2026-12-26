// Version history, one record (issue #195): every version the record has
// had, newest first, each with when it was published, by which account, and
// what changed from the version before it.
//
// The page reads cmsGetVersionHistory (functions/src/cms/versions.cjs) for
// one docPath, up to 20 versions a call, and renders what the server answers: the
// server compares each version with the one before it, so this page never
// diffs anything itself. It reads the record's live and draft documents too
// (useAdminRecords), for its name, its state, and what a restore replaces.
//
// Stored content is shown as plain text with human labels. Internal fields
// and identifiers stay in requests. Stored URLs never become links.
//
// RESTORE. A past version can become the record's draft again. The page
// sends the version's fields through the record's normal save endpoint, so
// its validation and admin log still apply. Restoring never publishes.
//
// LATE ANSWERS. Every call takes a sequence number. An answer from a call
// that Refresh, another record, or leaving the page has overtaken is
// dropped, so a late "older" page never lands on a fresh list or on another
// record.
//
// FOCUS. Load older versions moves focus to the first new version's
// heading.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { pageEditRevision } from 'shared/pageEditing';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { useSignupEmailChoice } from '../components/signupEmailChoice.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
} from '../components/adminChrome.jsx';
import {
  DestructiveConfirm,
  Notice,
  Panel,
  primaryButtonClass,
  secondaryButtonClass,
  unavailableButtonClass,
} from '../components/formControls.jsx';
import { summarizePublish } from '../publishResult.js';
import AdminIconControl from '../components/AdminIconControl.jsx';
import { versionListPath, versionRecordName } from './versionDisplay.js';
import VersionEntry, { plural } from '../components/VersionEntry.jsx';
import { deadMatter } from '../recordState.js';
import { useAdminRecords } from '../useAdminRecords.js';
import { afterRestoreFor, leftOutWords, restoreLimitFor } from '../components/RecordRecovery.jsx';
import { plannerMessage } from '../plannerErrors.js';
import {
  collectionChoice,
  formatClock,
  pageIdForSection,
  restoreRequestFor,
} from '../versionHistory.js';
import BusyLabel from '../../components/BusyLabel.jsx';
import { savedStamp } from '../publishStamps.js';
import { publishRefusal } from '../userMessage.js';

const PAGE_SIZE = 20;
/** A non-destructive restore confirmation when no unpublished work is lost. */
function RestoreConfirm({ entry, removed, collection, busy, disabled, error, onConfirm, onCancel, headingRef, errorRef }) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-xs rounded-admin-panel border-admin-hairline border-admin-rule-strong bg-admin-ground-soft px-md py-sm"
    >
      <h3 id={headingId} ref={headingRef} tabIndex={-1} className="font-admin-ui text-admin-base font-bold text-admin-ink">
        {`Restore version ${entry.revision}?`}</h3>
      <p className="text-admin-sm text-admin-ink">
        {`Version ${entry.revision} becomes the draft of this record.`}
        {removed ? ' The record is saved again as a draft.' : ''}
        {' The site does not change until you publish.'}
        {removed ? ` ${restoreLimitFor(collection)}` : ''}
      </p>
      {error ? (
        <div ref={errorRef} tabIndex={-1}>
          <Notice tone="error" message={error} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-xs">
        <button type="button" className={primaryButtonClass} disabled={busy || disabled} onClick={onConfirm}>
          <BusyLabel busy={busy} pending="Restoring the version…">Restore as draft</BusyLabel>
        </button>
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export default function AdminVersionHistory() {
  const { collection, docId } = useParams();
  const [searchParams] = useSearchParams();
  // The list gives the name and the state that it shows, so the header has its
  // full height while the record loads, and nothing below it moves.
  const listed = useLocation().state;
  const choice = collectionChoice(collection);
  const docPath = choice ? `${choice.id}/${docId}` : null;
  const { call, dialog: emailDialog } = useSignupEmailChoice(useAdminApi());
  const { eventConfig } = useEventConfig();
  const timeZone = typeof eventConfig?.timezone === 'string' && eventConfig.timezone ? eventConfig.timezone : undefined;
  const records = useAdminRecords(choice ? choice.id : null);
  const pages = useAdminRecords(choice?.id === 'cmsContent' ? 'cmsPages' : null);
  const row = records.ready ? records.findRow(docId) : null;

  const [stored, setResult] = useState(null);
  // A result is shown only for the record that produced it. The router keeps
  // this page mounted from one record's address to the next, and the effect
  // below clears the old result only after the first render at the new one.
  const result = stored?.docPath === docPath ? stored : null;
  const [pending, setPending] = useState(null); // 'load' | 'refresh' | 'more' | null
  const [error, setError] = useState(null);
  const [focusRevision, setFocusRevision] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const [restoringRevision, setRestoringRevision] = useState(null);
  const [restoreError, setRestoreError] = useState(null);
  const [restoreReset, setRestoreReset] = useState(0);
  const [storedNotice, setNotice] = useState(null);
  const notice = storedNotice?.docPath === docPath ? storedNotice : null;
  const [publishing, setPublishing] = useState(false);
  const [noticeFocus, setNoticeFocus] = useState(0);
  const [returnFocus, setReturnFocus] = useState(null);

  const requestRef = useRef(0);
  // Only one restore or publish may run for this record. The token also
  // invalidates its completion after navigation or unmount.
  const mutationRef = useRef(null);
  const currentDocPath = useRef(docPath);
  currentDocPath.current = docPath;
  // The latest call, read when a read starts: a new token-bound callback
  // (useAdminApi follows the signed-in user) must not restart the reads.
  const callRef = useRef(call);
  callRef.current = call;
  const headingRefs = useRef(new Map());
  const restoreButtonRefs = useRef(new Map());
  const confirmHeadingRef = useRef(null);
  const confirmErrorRef = useRef(null);
  const dirtyErrorRef = useRef(null);
  const noticeRef = useRef(null);

  const load = useCallback(
    async (kind) => {
      const requestId = (requestRef.current += 1);
      setPending(kind);
      try {
        const response = await callRef.current('cmsGetVersionHistory', { docPath, limit: PAGE_SIZE });
        if (requestId !== requestRef.current) return;
        setResult({
          docPath,
          entries: Array.isArray(response?.entries) ? response.entries : [],
          nextCursor: Number.isFinite(response?.nextCursor) ? response.nextCursor : null,
          readAt: Date.now(),
        });
        setError(null);
      } catch (err) {
        if (requestId === requestRef.current) setError(err);
      } finally {
        if (requestId === requestRef.current) setPending(null);
      }
    },
    [docPath],
  );

  // The first read, and a fresh one for another record. Leaving the record
  // (or the page) overtakes every call still in flight.
  useEffect(() => {
    if (!docPath) return undefined;
    setResult(null);
    setError(null);
    setConfirming(null);
    setRestoreError(null);
    setRestoringRevision(null);
    setPublishing(false);
    setNotice(null);
    load('load');
    return () => {
      requestRef.current += 1;
      mutationRef.current = null;
    };
  }, [docPath, load]);

  useEffect(() => {
    if (focusRevision === null) return;
    headingRefs.current.get(focusRevision)?.focus();
    setFocusRevision(null);
  }, [focusRevision]);

  useEffect(() => {
    if (confirming !== null) confirmHeadingRef.current?.focus();
  }, [confirming]);

  // A clean draft can become dirty while the plain confirmation is open.
  // Close that path; the destructive confirmation below stays open and names
  // the unpublished work that the restore will replace.
  useEffect(() => {
    if (confirming !== null && row?.draft?.status === 'dirty') setConfirming(null);
  }, [confirming, row?.draft?.status]);

  useEffect(() => {
    if (!restoreError) return;
    if (confirming === restoreError.revision) confirmErrorRef.current?.focus();
    else dirtyErrorRef.current?.focus();
  }, [confirming, restoreError]);

  useEffect(() => {
    if (noticeFocus > 0) noticeRef.current?.focus();
  }, [noticeFocus]);

  useEffect(() => {
    if (returnFocus === null) return;
    restoreButtonRefs.current.get(returnFocus)?.focus();
    setReturnFocus(null);
  }, [returnFocus]);

  function refresh() {
    load('refresh');
  }

  // While a first read or a refresh runs, the entries on screen are about
  // to be replaced, so the pager refuses, and says why: paging them would
  // drop the answer the page asked for. While the pager runs itself it is
  // busy, which is its own state and keeps its own look.
  const pagerRefused = pending === 'load' || pending === 'refresh';

  async function loadMore() {
    if (result?.nextCursor == null || pending !== null) return;
    const requestId = (requestRef.current += 1);
    const cursor = result.nextCursor;
    setPending('more');
    try {
      const response = await callRef.current('cmsGetVersionHistory', { docPath, limit: PAGE_SIZE, cursor });
      if (requestId !== requestRef.current) return;
      const more = Array.isArray(response?.entries) ? response.entries : [];
      setResult((current) => {
        const known = new Set(current.entries.map((entry) => entry.revision));
        return {
          docPath: current.docPath,
          entries: [...current.entries, ...more.filter((entry) => !known.has(entry.revision))],
          nextCursor: Number.isFinite(response?.nextCursor) ? response.nextCursor : null,
          readAt: Date.now(),
        };
      });
      setError(null);
      if (more.length > 0) setFocusRevision(more[0].revision);
    } catch (err) {
      if (requestId === requestRef.current) setError(err);
    } finally {
      if (requestId === requestRef.current) setPending(null);
    }
  }

  function requestFor(entry) {
    const pageId =
      choice.id === 'cmsContent' && !row
        ? pageIdForSection(pages.rows, entry?.fields?.section)
        : null;
    return restoreRequestFor(choice.id, docId, entry, row?.current ?? null, {
      pageId,
      expectedRevision: choice.id === 'cmsPages' ? pageEditRevision(row?.draft, row?.live) : null,
    });
  }

  function openRestore(revision) {
    if (mutationRef.current) return;
    setRestoreError(null);
    setConfirming(revision);
  }

  function cancelRestore() {
    setReturnFocus(confirming);
    setConfirming(null);
    setRestoreError(null);
  }

  async function restore(entry) {
    const request = requestFor(entry);
    if (!request || mutationRef.current || currentDocPath.current !== docPath) return;
    const mutation = { docPath };
    mutationRef.current = mutation;
    const isCurrent = () => mutation === mutationRef.current && currentDocPath.current === docPath;
    setRestoringRevision(entry.revision);
    setRestoreError(null);
    try {
      const saved = await callRef.current(request.endpoint, request.body);
      if (!isCurrent()) return;
      setConfirming(null);
      setRestoreReset((value) => value + 1);
      setNotice({
        docPath,
        kind: 'restored',
        revision: entry.revision,
        liveRevision: typeof row?.live?.revision === 'number' ? row.live.revision : null,
        // The restored draft's stamp: Publish sends it, so a later save by
        // someone else is not published unseen (#1790).
        savedAt: saved?.savedAt,
        leftOut: saved?.leftOut,
      });
      setNoticeFocus((value) => value + 1);
    } catch (err) {
      if (isCurrent()) {
        setRestoreError({
          revision: entry.revision,
          message: `The restore did not finish. ${plannerMessage(err?.fieldErrors?.[0]?.message ?? err?.message)}`,
        });
      }
    } finally {
      if (isCurrent()) {
        mutationRef.current = null;
        setRestoringRevision(null);
      }
    }
  }

  async function publishRestored() {
    if (mutationRef.current || notice?.kind !== 'restored' || currentDocPath.current !== docPath) return;
    const mutation = { docPath };
    mutationRef.current = mutation;
    const isCurrent = () => mutation === mutationRef.current && currentDocPath.current === docPath;
    setPublishing(true);
    try {
      const response = await callRef.current('cmsPublish', {
        collection: choice.id, docIds: [docId], reviewedAt: savedStamp(choice.id, docId, notice),
      });
      if (!isCurrent()) return;
      const verdict = summarizePublish(response, choice.id, [docId], choice.plural);
      if (verdict.ok) {
        setNotice({ docPath, kind: 'published', message: `Published.${notice.liveRevision === null ? afterRestoreFor(choice.id) : ''}` });
        load('refresh');
      } else {
        setNotice((current) => ({ ...current, publishError: verdict.message }));
      }
    } catch (err) {
      if (isCurrent()) setNotice((current) => ({ ...current, publishError: err?.contentPublishResult ? err.message : publishRefusal(err) ?? 'The restored version could not be published. Try again.' }));
    } finally {
      if (isCurrent()) {
        mutationRef.current = null;
        setPublishing(false);
        setNoticeFocus((value) => value + 1);
      }
    }
  }

  const backLink = (
    <Link to={versionListPath(choice?.id, searchParams)} state={{ versionRecord: docId }} className={secondaryButtonClass}>
      Back to the list
    </Link>
  );

  if (!choice) {
    return (
      <div className="flex flex-col gap-md">
        <AdminEmptyState
          title="Version history is unavailable"
          description="Version history covers content blocks, pages, sessions, organizations, updates, and the timeline."
          action={
            <Link to="/admin/versions" className={secondaryButtonClass}>
              Back to the list
            </Link>
          }
        />
      </div>
    );
  }

  const entries = result?.entries ?? [];
  const denied = error?.status === 403;
  let recordState = null;
  if (records.ready && row) recordState = <RecordState state={row.state} />;
  else if (records.ready && entries.length > 0) recordState = <RecordState state={deadMatter('Removed')} />;
  else if (!(records.ready && result) && listed?.recordState) recordState = <RecordState state={listed.recordState} />;
  // A version's name can be older than the draft's, so it waits for the record.
  const named = row?.current ?? (records.ready || !listed?.recordName ? entries[0]?.fields : null);

  let errorNotice = null;
  if (error && !denied) {
    if (error.status === 401) {
      errorNotice = (
        <Notice tone="error" message="Your session has expired.">
          {' '}
          <Link to="/signin" className="font-semibold underline underline-offset-2">
            Sign in again
          </Link>
        </Notice>
      );
    } else if (result) {
      errorNotice = (
        <Notice tone="caution" message="The version history did not load. The versions already loaded stay on screen." />
      );
    } else {
      errorNotice = (
        <div className="flex flex-col items-start gap-xs">
          <Notice tone="error" message="Version history is temporarily unavailable. Try again." />
          <button
            type="button"
            className={secondaryButtonClass}
            aria-busy={pending === 'load' ? 'true' : undefined}
            onClick={() => load('load')}
          >
            <BusyLabel busy={pending === 'load'} pending="Loading version history…">Try again</BusyLabel>
          </button>
        </div>
      );
    }
  }

  let noticeBody = null;
  if (notice?.kind === 'restored') {
    const site =
      notice.liveRevision === null
        ? 'Nothing is on the site until you publish.'
        : `The site still shows version ${notice.liveRevision} until you publish.`;
    noticeBody = (
      <div className="flex flex-col items-start gap-xs">
        <Notice tone="info" message={`Version ${notice.revision} is now the draft. ${site}${leftOutWords(notice.leftOut)}${notice.liveRevision === null ? afterRestoreFor(choice.id) : ''}`} />
        <button
          type="button"
          className={primaryButtonClass}
          disabled={publishing || restoringRevision !== null}
          aria-busy={publishing ? 'true' : undefined}
          onClick={publishRestored}
        >
          <BusyLabel busy={publishing} pending="Publishing the version…">Publish now</BusyLabel>
        </button>
        {notice.publishError ? <Notice tone="error" message={notice.publishError} /> : null}
      </div>
    );
  } else if (notice?.kind === 'published') {
    noticeBody = <Notice tone="ok" message={notice.message} />;
  }

  const liveRevision = typeof row?.live?.revision === 'number' ? row.live.revision : null;
  const restoreOffered = (entry) => {
    if (!records.ready) return false;
    if (choice.id === 'cmsContent' && !row && !pages.ready) return false;
    if (requestFor(entry) === null) return false;
    return !(row?.state?.id === 'live' && liveRevision === entry.revision);
  };
  const sectionWasRemoved = (entry) =>
    choice.id === 'cmsContent' &&
    records.ready &&
    !row &&
    pages.ready &&
    typeof entry?.fields?.section === 'string' &&
    pageIdForSection(pages.rows, entry.fields.section) === null;

  let body = null;
  if (denied) {
    body = (
      <AdminEmptyState
        title="You don’t have access to version history"
        description="Version history is open to operators and staff. Ask an operator to check your access."
      />
    );
  } else if (!result) {
    body = error ? null : <AdminLoadingState label="Loading the version history…" />;
  } else if (entries.length === 0) {
    body = (
      <AdminEmptyState
        title="No published versions yet"
        description="This record has not been published. A version appears here each time it is published."
        action={backLink}
      />
    );
  } else {
    body = (
      <Panel flush>
        <ol aria-label="Versions">
          {entries.map((entry) => {
            return (
              <VersionEntry key={entry.revision} entry={entry} timeZone={timeZone}
                current={liveRevision === entry.revision} liveVisible={row?.live?.visible}
                headingRef={(node) => {
                  if (node) headingRefs.current.set(entry.revision, node);
                  else headingRefs.current.delete(entry.revision);
                }}>

                {restoreOffered(entry) && row?.draft?.status === 'dirty' ? (
                  <div className="flex flex-col items-start gap-xs">
                    <DestructiveConfirm
                      key={`${entry.revision}:${restoreReset}`}
                      trigger={`Restore version ${entry.revision}`}
                      title={`Restore version ${entry.revision}?`}
                      confirmLabel="Restore as draft"
                      busyLabel="Restoring the version…"
                      disabled={publishing || (restoringRevision !== null && restoringRevision !== entry.revision)}
                      busy={restoringRevision === entry.revision}
                      consequence="The unpublished changes in the current draft go, and no version keeps them."
                      permanence="This cannot be undone."
                      initiallyOpen={confirming === entry.revision}
                      onConfirm={() => restore(entry)}
                    />
                    {restoreError?.revision === entry.revision ? (
                      <div ref={dirtyErrorRef} tabIndex={-1}>
                        <Notice tone="error" message={restoreError.message} />
                      </div>
                    ) : null}
                  </div>
                ) : confirming === entry.revision ? (
                  <RestoreConfirm
                    entry={entry}
                    removed={!row}
                    collection={choice.id}
                    busy={restoringRevision === entry.revision}
                    disabled={publishing || (restoringRevision !== null && restoringRevision !== entry.revision)}
                    error={restoreError?.revision === entry.revision ? restoreError.message : null}
                    onConfirm={() => restore(entry)}
                    onCancel={cancelRestore}
                    headingRef={confirmHeadingRef}
                    errorRef={confirmErrorRef}
                  />
                ) : restoreOffered(entry) ? (
                  <div>
                    <button
                      type="button"
                      ref={(node) => {
                        if (node) restoreButtonRefs.current.set(entry.revision, node);
                        else restoreButtonRefs.current.delete(entry.revision);
                      }}
                      className={secondaryButtonClass}
                      disabled={publishing || restoringRevision !== null}
                      onClick={() => openRestore(entry.revision)}
                    >
                      {`Restore version ${entry.revision}`}
                    </button>
                  </div>
                ) : sectionWasRemoved(entry) ? (
                  <p className="text-admin-sm font-semibold text-admin-state-caution">
                    This version cannot be restored because its section is no longer on a page.
                  </p>
                ) : null}

              </VersionEntry>
            );
          })}
        </ol>
      </Panel>
    );
  }

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title={named || !listed?.recordName ? versionRecordName(choice.id, named, { full: true }) : listed.recordName}
        state={recordState}
        description="Newest first. A version is added each time this record is published."
        actions={
          <>
            {backLink}
            <AdminIconControl
              icon="refresh"
              label="Refresh"
              busy={pending === 'refresh'}
              className={secondaryButtonClass}
              aria-busy={pending === 'refresh' ? 'true' : undefined}
              onClick={refresh}
            />
          </>
        }
      />

      {errorNotice}

      {noticeBody ? (
        <div ref={noticeRef} tabIndex={-1}>
          {noticeBody}
        </div>
      ) : null}

      {result && entries.length > 0 && !denied ? (
        <p role="status" className="text-admin-sm text-admin-ink-secondary">
          {`${plural(entries.length, 'version', 'versions')} shown, newest first, read at ${formatClock(result.readAt, timeZone)}.`}
        </p>
      ) : null}

      {body}

      {result?.nextCursor != null && !denied ? (
        <div>
          <button
            type="button"
            className={pagerRefused ? `${secondaryButtonClass} ${unavailableButtonClass}` : secondaryButtonClass}
            aria-busy={pending === 'more' ? 'true' : undefined}
            aria-disabled={pagerRefused ? 'true' : undefined}
            onClick={loadMore}
          >
            <BusyLabel busy={pending === 'more'} pending="Loading older versions…">{pagerRefused ? 'Load older versions after the refresh' : 'Load older versions'}</BusyLabel>
          </button>
        </div>
      ) : null}
      {emailDialog}
    </div>
  );
}

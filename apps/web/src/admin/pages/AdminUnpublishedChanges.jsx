// Unpublished changes (issue #196): everything saved but not yet on the
// site, per collection, with the publish actions beside it and the publish
// runs under it.
//
// The page loads dirty draft rows only while it is open and derives its
// figure from those rows. The shell's count mark shows nothing here.
// The publish runs (cmsPublishQueue) are a different thing:
// the progress and failure record of each cmsPublish call. They sit in
// their own panel and never count unpublished work.
//
// Every action is cmsPublish: Publish all ({ all: true }), one collection
// ({ collection, docIds }), or Resume on a failed run ({ queueId }). One
// call runs at a time; while it runs every publish control is unavailable
// and the pressed one says what it is doing. The result is stated in place
// beside its collection or run, and a toast repeats it without a second
// announcement.
//
// Each collection is the shared RecordList without its search or sort: the
// order that matters is newest first, and the panel's own action publishes
// the whole collection.
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { useDirtyDrafts } from '../useDirtyDrafts.js';
import { usePendingChanges, useRecountWhenDrifted } from '../PendingChangesContext.jsx';
import { pendingCountWords } from '../components/PendingChangesCount.jsx';
import { useSignupEmailChoice } from '../components/signupEmailChoice.jsx';
import usePublishRun from '../usePublishRun.js';
import { subscribeFailedPublishRuns, subscribeRecentPublishRuns } from '../publishRunsSource.js';
import { countWords } from '../collectionWords.js';
import { summarizePublish } from '../publishResult.js';
import {
  editorPathFor,
  groupPending,
  mergeRuns,
  summarizeAll,
} from '../pendingChanges.js';
import { useAdminPages } from '../useAdminPages.js';
import { formatPublishedAt } from '../versionHistory.js';
import { versionAuthor, versionRecordName } from './versionDisplay.js';
import { blockPlacements } from '../contentDoc.js';
import { useLaunchState } from '../../lib/launchSource.js';
import { announce, prepareAnnouncer } from '../../lib/announce.js';
import TicketingConfirmation from '../components/TicketingConfirmation.jsx';
import {
  Notice,
  Panel,
  primaryButtonClass,
  rowTitleLinkClass,
  secondaryButtonClass,
  unavailableButtonClass,
} from '../components/formControls.jsx';
import { ActionFeedback } from '../components/ActionFeedback.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import RecordList from '../components/RecordList.jsx';
import '../components/draftRows.css';
import RunRow from '../components/PublishRunRow.jsx';
import PublishRunProgress from '../components/PublishRunProgress.jsx';
import { reviewedAtOfGroups } from '../publishStamps.js';
import BusyLabel from '../../components/BusyLabel.jsx';

/** cmsPublish takes at most this many ids for one collection (publish.cjs MAX_DOC_IDS). */
const MAX_COLLECTION_IDS = 2000;
const RECENT_RUNS = 10;
const FAILED_RUNS = 20;

export const COUNT_ERROR = 'The changes could not be counted. Check your connection and try again.';
const PAGES_UNREAD =
  'The page list could not be read, so content blocks do not say which page they are on. Check your connection.';
// Every publish here sends the stamps this list shows (#1790), so a list
// that is out of date cannot publish changes it does not show.
const STALE_LIST =
  'This list is out of date. Check your connection, then try again.';
const DRAFT_CHANGED =
  'A change was saved after this list showed it. Check the list, then publish again.';
const PART_WAY =
  'Some changes were not published. Resume the failed publish under Recent publishes.';
const STILL_RUNNING =
  'These changes are still publishing. Wait for the publish to finish, then try again.';

/** Give a recovery action without exposing server diagnostics. */
function errorText(err) {
  if (err?.contentPublishResult) return err.message;
  if (err?.queueId) return PART_WAY;
  if (err?.code === 'request-id-in-use') return 'Check Recent publishes for the status of this publish.';
  if (err?.code === 'stale-confirmation') return DRAFT_CHANGED;
  if (err?.code === 'resume-unavailable') return 'This publish can no longer be resumed. Publish the changes again.';
  if (err?.status === 409) return STILL_RUNNING;
  return 'The changes could not be published. Try again.';
}

// A publish's result line, said once its run has ended. The words for what
// remains arrive after "Published.", so the line holds their box from the
// start and nothing below it moves (#1866).
const PUBLISHED_RESERVE = 'Published. 999 unpublished changes remain.';
function remainingWords(total) {
  if (total === 0) return 'No unpublished changes.';
  return `${pendingCountWords(total)} ${total === 1 ? 'remains' : 'remain'}.`;
}
function PublishedLine({ rest }) {
  return (
    <span className="inline-grid">
      <span className="[grid-area:1/1]">{rest ? `Published. ${rest}` : 'Published.'}</span>
      <span aria-hidden="true" className="invisible [grid-area:1/1]">{PUBLISHED_RESERVE}</span>
    </span>
  );
}

/** Up to this many places are listed in the row; more fold into a list. */
const PLACES_SHOWN = 3;

function placeWords({ page, section, liveOnly, draftOnly, hidden, siteWide }) {
  const where = siteWide ? `Every page › ${section}` : `${page} › ${section}`;
  if (liveOnly) return `${where} (live; the page draft takes it off)`;
  if (draftOnly) return `${where} (in the page draft; not live yet)`;
  if (hidden) return `${where} (not shown to visitors)`;
  return where;
}

/** A content block's page and section, every place it is reused, or that it is on no page (issue #2022). */
export function placementWords(placements) {
  if (placements.length === 0) return 'Not on any page';
  if (placements.length > PLACES_SHOWN) return `On ${placements.length} pages`;
  return placements.map(placeWords).join('; ');
}

function BlockPlacement({ placements }) {
  const words = placementWords(placements);
  const className = 'block text-admin-sm text-admin-ink-secondary wrap-anywhere';
  if (placements.length <= PLACES_SHOWN) return <span className={className}>{words}</span>;
  return (
    <details className={className}>
      <summary>{words}</summary>
      <ul className="mt-3xs list-disc ps-md">
        {placements.map((place) => <li key={place.pageId}>{placeWords(place)}</li>)}
      </ul>
    </details>
  );
}

function CollectionPanel({ group, pages, timeZone, busyKey, controlProps, notice, resultRef, progressRun, quiet }) {
  const { choice, rows } = group;
  const key = `collection:${choice.id}`;
  // Past the server's cap the control stays, unavailable, and names why:
  // a removed control would leave the reader to guess.
  const tooMany = rows.length > MAX_COLLECTION_IDS;
  const whyId = useId();
  const recordName = (row) => {
    const href = editorPathFor(choice.id, row, pages);
    const name = href
      ? <Link to={href} className={rowTitleLinkClass}>{row.name}</Link>
      : <b className="text-admin-base wrap-anywhere">{row.name}</b>;
    if (!row.placements) return name;
    return <span className="flex min-w-0 flex-col items-start gap-3xs">{name}<BlockPlacement placements={row.placements} /></span>;
  };
  const recordState = (row) => (
    <span className="flex flex-wrap items-center gap-2xs">
      <RecordState state={row.state} />
      {row.hidden ? <StatusBadge tone="neutral">Hidden once published</StatusBadge> : null}
    </span>
  );
  return (
    <Panel
      flush
      title={choice.label}
      actions={rows.length > 0 ? (
        <button
          type="button"
          {...controlProps(key, secondaryButtonClass, tooMany)}
          aria-describedby={tooMany ? whyId : undefined}
        >
          <BusyLabel busy={busyKey === key} measured pending="Publishing the changes…">{`Publish ${countWords(choice, rows.length)}`}</BusyLabel>
        </button>
      ) : null}
    >
      {progressRun ? <PublishRunProgress run={progressRun} /> : null}
      <div ref={resultRef} tabIndex={-1} className="admin-row-result">
        <ActionFeedback message={notice?.message} tone={notice?.tone} announce={notice?.announce !== false} />
      </div>
      {tooMany ? (
        <p id={whyId} className="px-md pb-sm text-admin-sm text-admin-ink-secondary">
          Use Publish all to publish more than 2,000 changes at once.
        </p>
      ) : null}
      {rows.length > 0 ? (
        <div role="region" aria-label={`${choice.label} with unpublished changes, newest first`} className="px-md pb-md" data-collection={choice.id}>
          <RecordList
            quiet={quiet}
            name={`${choice.label} with unpublished changes, newest first`}
            noun={{ one: choice.singular, other: choice.plural }}
            items={rows}
            getKey={(row) => row.id}
            itemName={(row) => (row.placements ? `${row.name}, ${placementWords(row.placements)}` : row.name)}
            columns={[
              { id: 'record', header: 'Record', cell: recordName },
              { id: 'state', header: 'State', cell: recordState },
              { id: 'saved', header: 'Saved', cell: (row) => <span className="tabular-nums">{formatPublishedAt(row.savedAt, timeZone) ?? '—'}</span> },
              { id: 'by', header: 'By', cell: (row) => <span className="wrap-anywhere">{row.savedBy ? versionAuthor(row.savedBy) : '—'}</span> },
            ]}
            card={(row) => (
              <span className="flex min-w-0 flex-col items-start gap-3xs">
                {recordName(row)}
                {recordState(row)}
                <span className="text-admin-sm tabular-nums text-admin-ink-secondary wrap-anywhere">
                  {[formatPublishedAt(row.savedAt, timeZone), row.savedBy ? versionAuthor(row.savedBy) : null].filter(Boolean).join(' · ')}
                </span>
              </span>
            )}
            empty={null}
          />
        </div>
      ) : null}
    </Panel>
  );
}

function usePublishRuns() {
  const [recent, setRecent] = useState(null);
  const [failed, setFailed] = useState(null);
  const [errors, setErrors] = useState({ recent: null, failed: null });

  useEffect(() => {
    const unsubscribers = [
      subscribeRecentPublishRuns(
        RECENT_RUNS,
        (rows) => {
          setRecent(rows);
          setErrors((current) => ({ ...current, recent: null }));
        },
        (error) => setErrors((current) => ({ ...current, recent: error ?? true })),
      ),
      subscribeFailedPublishRuns(
        FAILED_RUNS,
        (rows) => {
          setFailed(rows);
          setErrors((current) => ({ ...current, failed: null }));
        },
        (error) => setErrors((current) => ({ ...current, failed: error ?? true })),
      ),
    ];
    return () => {
      for (const unsubscribe of unsubscribers) {
        if (typeof unsubscribe === 'function') unsubscribe();
      }
    };
  }, []);

  return {
    ready: recent !== null && failed !== null,
    error: errors.recent || errors.failed || null,
    runs: mergeRuns(recent, failed),
  };
}

export default function AdminUnpublishedChanges() {
  const { ready, error, docsByCollection, counts, total, sentence } = useDirtyDrafts();
  const loading = !ready && !error;
  useRecountWhenDrifted(ready && !error ? counts : null);
  const { rows: pages, ready: pagesReady, error: pagesError } = useAdminPages({ includeNavigationLinks: true });
  const { eventConfig, features } = useEventConfig();
  const timeZone = typeof eventConfig?.timezone === 'string' && eventConfig.timezone ? eventConfig.timezone : undefined;
  const runs = usePublishRuns();
  // A new site shows visitors a coming-soon page until someone opens it
  // here; publishing never opens it (functions/src/cms/launch.cjs). The
  // same admins can put the coming-soon page back. Both ask first.
  const { comingSoon, updatedAt: launchUpdatedAt } = useLaunchState();
  // The change the open question was asked about.
  const launchSeen = useRef(null);
  const [launchDialog, setLaunchDialog] = useState(null);
  // A result line to say in the page's region once the launch dialog closes.
  const sayAfterClose = useRef(null);
  const [launchError, setLaunchError] = useState(null);
  const { call, dialog: emailDialog } = useSignupEmailChoice(useAdminApi());
  const { ready: pendingReady, total: pendingTotal, error: pendingError } = usePendingChanges();
  // Set while "Published." waits for the run's end (#1866).
  const awaitingRef = useRef(false);
  // The line states what remains only after a final count from a count
  // listener that is not failing; otherwise the count line says it.
  const countLive = pendingReady && !pendingError;
  const { publish: publishTracked, run, settled, holding } = usePublishRun(call, {
    statesRemaining: (outcome) => outcome === 'final' && awaitingRef.current && countLive,
  });
  const { showToast } = useToast();

  const [busyKey, setBusyKey] = useState(null);
  const busyRef = useRef(false);
  const [notice, setNotice] = useState(null);
  const resultRef = useRef(null);
  // The control the last press came from. When it leaves the page with its
  // panel (the panel's rows were all published), focus would fall to the
  // document; it goes to the result instead.
  const pressedRef = useRef(null);
  // The publish control of the run that is completing. A launch press since
  // then replaces pressedRef, and focus on that launch control stays put.
  const publishTriggerRef = useRef(null);
  const resultShownRef = useRef(false);

  useEffect(() => {
    const pressed = pressedRef.current;
    // Wait for the answer while the call runs: the result is what focus
    // lands on, and until it arrives the result line is empty and hidden.
    if (!pressed || busyRef.current || !notice) return;
    if (pressed.isConnected) {
      if (!resultShownRef.current && document.activeElement === pressed) {
        resultRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
      }
      resultShownRef.current = true;
      return;
    }
    pressedRef.current = null;
    const active = document.activeElement;
    if (!active || active === document.body) {
      resultRef.current?.focus({ preventScroll: true });
      resultRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
    }
  });

  // The run has ended: complete the line with the count the shell ends on,
  // or, when that count is not known, leave "Published." alone and let the
  // count line say it. The finished line is said once: focus moves to it if
  // focus is on the pressed control or has fallen to the page; if focus is
  // already on the line, or the organizer has moved on, the announcer says it.
  const completed = useRef(null);
  const takeBack = useRef(null);
  useEffect(() => {
    if (notice?.awaiting) prepareAnnouncer(resultRef.current);
  }, [notice]);
  // A modal makes the page's region inert, so a dialog opened during the run
  // gets its own region before the line can arrive (its effect has opened it).
  useEffect(() => {
    if (launchDialog) prepareAnnouncer(document.querySelector('dialog[open]'));
    else if (sayAfterClose.current) {
      // The launch dialog has closed, so the page's region is no longer inert.
      const text = sayAfterClose.current;
      sayAfterClose.current = null;
      takeBack.current?.();
      takeBack.current = announce(resultRef.current, text);
    }
  }, [launchDialog]);
  useEffect(() => {
    if (!settled || !awaitingRef.current) return;
    awaitingRef.current = false;
    const rest = settled.remaining ? remainingWords(pendingTotal) : '';
    completed.current = rest ? `Published. ${rest}` : 'Published.';
    setNotice((current) => (current?.awaiting
      ? { ...current, awaiting: false, message: <PublishedLine rest={rest} /> }
      : current));
  }, [settled, pendingTotal]);
  useEffect(() => {
    const text = completed.current;
    const result = resultRef.current;
    if (!text || notice?.awaiting || !result) return;
    completed.current = null;
    const active = document.activeElement;
    if (!active || active === document.body || active === publishTriggerRef.current) {
      result.focus({ preventScroll: true });
    } else {
      // The region where focus is: an open dialog's, or the page's.
      takeBack.current = announce(active ?? result, text);
      // A closing dialog takes its region with it, perhaps before the line
      // is read, so it is said once more on the page after the close.
      // Hearing it twice is accepted; missing it is not.
      if (active?.closest?.('dialog[open]')) sayAfterClose.current = text;
    }
  });

  // Another action is about to replace a "Published." that still waits for
  // its run (a second publish, or a site-launch result). The line will not
  // be completed: the count line says the count instead (statesRemaining is
  // false once awaitingRef is), and "Published." is said where focus is,
  // unless focus is on the line and the reader heard it there. A closing
  // launch dialog defers it to the page's region, after the close.
  function endWaitingLine(afterClose) {
    completed.current = null;
    if (!awaitingRef.current) return;
    awaitingRef.current = false;
    if (afterClose) {
      sayAfterClose.current = 'Published.';
      return;
    }
    const active = document.activeElement;
    if (active && active === resultRef.current) return;
    takeBack.current?.();
    takeBack.current = announce(active ?? resultRef.current, 'Published.');
  }

  const resultKey = notice?.key ?? busyKey;
  const groups = groupPending(docsByCollection).map((group) => {
    const docs = new Map((docsByCollection[group.choice.id] ?? []).map((doc) => [doc.id, doc]));
    return {
      ...group,
      rows: group.rows.map((row) => ({
        ...row,
        name: versionRecordName(group.choice.id, docs.get(row.id), { full: true }),
        // Only from a full, current page list: a partial or failed one would
        // call a block "on no page" or name a page it has left.
        ...(group.choice.id === 'cmsContent' && pagesReady && !pagesError ? { placements: blockPlacements(row, pages, features) } : null),
      })),
    };
  }).filter((group) => group.rows.length > 0 || resultKey === `collection:${group.choice.id}`);
  const localResult = resultKey?.startsWith('collection:') || runs.runs.some((run) => resultKey === `resume:${run.id}`);

  async function publish(event, key, body, read) {
    if (busyRef.current) return;
    busyRef.current = true;
    pressedRef.current = event.currentTarget;
    publishTriggerRef.current = event.currentTarget;
    resultShownRef.current = false;
    if (awaitingRef.current) endWaitingLine();
    else {
      completed.current = null;
      takeBack.current?.();
      takeBack.current = null;
    }
    setBusyKey(key);
    setNotice(null);
    let result;
    const resumeRow = body.queueId ? runs.runs.find((row) => row.id === body.queueId) : null;
    try {
      const response = await publishTracked(body, resumeRow);
      result = read(response);
    } catch (err) {
      result = { ok: false, message: errorText(err) };
    } finally {
      busyRef.current = false;
      setBusyKey(null);
    }
    const message = result.ok && !resumeRow?.mediaReplacement ? 'Published.' : result.message;
    // "Published." shows at once. It is said, with what remains, when the
    // run's last count arrives (the effect below).
    awaitingRef.current = message === 'Published.';
    setNotice(message === 'Published.'
      ? { key, tone: 'ok', message: <PublishedLine />, announce: false, awaiting: true }
      : { key, tone: result.ok ? 'ok' : 'error', message });
    showToast(message, result.ok ? { announce: false } : { tone: 'error', announce: false });
  }

  // The server sets the state the dialog named, so a repeated press changes
  // nothing twice. The dialog stays open on a failure, with the reason.
  async function setLaunch() {
    if (busyRef.current) return;
    const key = launchDialog;
    busyRef.current = true;
    setBusyKey(key);
    setLaunchError(null);
    try {
      await call('cmsSetSiteLaunch', { comingSoon: key === 'close', expectedUpdatedAt: launchSeen.current });
    } catch (err) {
      if (err?.code === 'unconfirmed') {
        // The change may be stored, so it is not reported as failed. The
        // shared message says how to check (lib/authedWrite.js).
        endWaitingLine(true);
        setLaunchDialog(null);
        setNotice({ key, tone: 'error', message: err.message });
        return;
      }
      setLaunchError(err?.code === 'stale-confirmation' ? err.message : key === 'open'
        ? 'The site could not be opened. Try again.'
        : 'The coming-soon page could not be put back. Try again.');
      return;
    } finally {
      busyRef.current = false;
      setBusyKey(null);
    }
    const message = key === 'open'
      ? 'The site is open. Visitors now see the full site.'
      : 'Visitors now see the coming-soon page.';
    endWaitingLine(true);
    setLaunchDialog(null);
    setNotice({ key, tone: 'ok', message });
    showToast(message, { announce: false });
  }

  function onPress(key) {
    return (event) => {
      if (busyRef.current) return;
      // Publish all and the site controls read the counts, so they wait for
      // them; Publish all also waits for something to publish.
      if (!ready && (key === 'all' || key === 'open' || key === 'close')) return;
      if (key === 'all' && total === 0) return;
      if (key === 'all') {
        publish(event, key, { all: true, reviewedAt: reviewedAtOfGroups(groups) }, summarizeAll);
      } else if (key === 'open' || key === 'close') {
        pressedRef.current = event.currentTarget;
        setLaunchError(null);
        launchSeen.current = launchUpdatedAt;
        setLaunchDialog(key);
      } else if (key.startsWith('collection:')) {
        const group = groups.find((candidate) => `collection:${candidate.choice.id}` === key);
        // Past the server's cap the control refuses every press. So does a
        // stale list, whose ids and stamps may no longer be the current ones.
        if (!group || group.rows.length > MAX_COLLECTION_IDS || error) return;
        const ids = group.rows.map((row) => row.id);
        publish(event, key, { collection: group.choice.id, docIds: ids, reviewedAt: reviewedAtOfGroups([group]) }, (response) =>
          summarizePublish(response, group.choice.id, ids, group.choice.plural),
        );
      } else if (key.startsWith('resume:')) {
        publish(event, key, { queueId: key.slice('resume:'.length) }, summarizeAll);
      }
    };
  }

  /**
   * Every publish control: one handler, unavailable while any call runs,
   * or always when `unavailable` (a collection past the server's cap). A
   * collection's control also waits while the list is stale; Publish all
   * and a resume do not, because the server reads what they publish.
   */
  function controlProps(key, className, unavailable = false) {
    const pressed = busyKey === key;
    const held = unavailable || busyKey !== null || (Boolean(error) && key.startsWith('collection:'));
    return {
      className: held && !pressed ? `${className} ${unavailableButtonClass}` : className,
      onClick: onPress(key),
      'aria-disabled': held ? 'true' : undefined,
      'aria-busy': pressed ? 'true' : undefined,
      'data-publish-control': key,
    };
  }

  const nothingWaiting = (
    <AdminEmptyState
      title="Nothing is waiting to be published"
      description="Edit your pages to add content or change what visitors see."
      action={
        <Link to="/admin/pages" className={secondaryButtonClass}>
          Edit pages
        </Link>
      }
    />
  );

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Unpublished changes"
        description={`${features.events === true ? 'Events, pages, content blocks, updates' : 'Pages, content blocks, sessions, organizations, updates,'} and timeline entries that are saved but not yet on the site. Publish here or in each editor.`}
        actions={
          <>
            {/* The buttons hold their places, unavailable, while the counts
                load, and Publish all stays (unavailable) when nothing is
                waiting, so the header keeps its size whatever the count. */}
            {ready || loading ? (
              <button type="button" {...controlProps('all', primaryButtonClass, !ready || total === 0)}>
                <BusyLabel busy={busyKey === 'all'} measured pending="Publishing all changes…">{ready && total > 0 ? `Publish all (${total})` : 'Publish all'}</BusyLabel>
              </button>
            ) : null}
            {(ready || loading) && comingSoon ? (
              <button type="button" {...controlProps('open', ready && total === 0 ? primaryButtonClass : secondaryButtonClass, loading)}>
                Open the site
              </button>
            ) : null}
            {(ready || loading) && !comingSoon ? (
              <button type="button" {...controlProps('close', secondaryButtonClass, loading)}>
                Show the coming-soon page again
              </button>
            ) : null}
            {/* The editor needs no draft counts, so it shows at once. */}
            <Link to="/admin/coming-soon" className={secondaryButtonClass}>
              Edit the coming-soon page
            </Link>
            {!localResult ? <div ref={resultRef} tabIndex={-1} className="basis-full empty:hidden">
              <ActionFeedback message={notice?.message} tone={notice?.tone} announce={notice?.announce !== false} />
            </div> : null}
          </>
        }
      />
      {!localResult && run ? <PublishRunProgress run={run} /> : null}
      {launchDialog === 'open' ? (
        <TicketingConfirmation
          title="Open the site to visitors?"
          confirmLabel="Open the site"
          busyLabel="Opening the site"
          busy={busyKey === 'open'}
          error={launchError}
          onConfirm={setLaunch}
          onClose={() => setLaunchDialog(null)}
        >
          <p>Visitors will see the full site with everything you have published. The coming-soon page goes away.</p>
          {total > 0 ? <p>{total === 1 ? 'One unpublished change stays' : `${total} unpublished changes stay`} hidden until you publish.</p> : null}
          <p>You can put the coming-soon page back from this page.</p>
        </TicketingConfirmation>
      ) : null}
      {launchDialog === 'close' ? (
        <TicketingConfirmation
          title="Show the coming-soon page again?"
          confirmLabel="Show the coming-soon page"
          busyLabel="Showing the coming-soon page"
          busy={busyKey === 'close'}
          error={launchError}
          destructive
          onConfirm={setLaunch}
          onClose={() => setLaunchDialog(null)}
        >
          <p>Visitors will see the coming-soon page instead of the site. Sign-in, tickets, registration, session pitches and speaker pages stay open, and admins still see the whole site.</p>
          <p>Publishing does not open the site again. To open it, use Open the site on this page.</p>
        </TicketingConfirmation>
      ) : null}

      {!ready ? (
        error ? (
          <Notice tone="error" message={COUNT_ERROR} />
        ) : (
          <AdminLoadingState label="Loading unpublished changes…" hold={nothingWaiting} />
        )
      ) : (
        <>
          {error ? <Notice tone="caution" message={STALE_LIST} /> : null}
          {pagesError && groups.some((group) => group.choice.id === 'cmsContent') ? <Notice tone="caution" message={PAGES_UNREAD} /> : null}
          {total === 0 ? (
            nothingWaiting
          ) : (
            <p className="text-admin-base text-admin-ink" data-pending-total={total}>
              {sentence}
            </p>
          )}
          {groups.map((group) => (
            <CollectionPanel
              key={group.choice.id}
              group={group}
              pages={pages}
              timeZone={timeZone}
              busyKey={busyKey}
              controlProps={controlProps}
              notice={notice?.key === `collection:${group.choice.id}` ? notice : null}
              resultRef={resultKey === `collection:${group.choice.id}` ? resultRef : undefined}
              progressRun={resultKey === `collection:${group.choice.id}` ? run : null}
              quiet={holding}
            />
          ))}
        </>
      )}

      <Panel
        title="Recent publishes"
        description="Review recent publishes and resume any that stopped before they finished."
      >
        {runs.error ? (
          <Notice tone="caution" message="Recent publishes could not be refreshed. Check your connection and try again." />
        ) : null}
        {!runs.ready ? (
          runs.error ? null : <AdminLoadingState label="Loading recent publishes…" />
        ) : runs.runs.length === 0 ? (
          <p className="text-admin-sm text-admin-ink-secondary">No publish has run yet.</p>
        ) : (
          <ol aria-label="Publish runs">
            {runs.runs.map((row) => (
              <RunRow key={row.id} row={row} timeZone={timeZone} busyKey={busyKey} controlProps={controlProps}
                notice={notice?.key === `resume:${row.id}` ? notice : null}
                resultRef={resultKey === `resume:${row.id}` ? resultRef : undefined}
                progressRun={resultKey === `resume:${row.id}` ? run : null} />
            ))}
          </ol>
        )}
      </Panel>
      {emailDialog}
    </div>
  );
}

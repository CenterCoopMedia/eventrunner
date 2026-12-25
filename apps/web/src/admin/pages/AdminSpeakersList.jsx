// Speakers list (issue #20): every canonical `speakers/{speakerId}` record
// with its pipeline status, plus the entry points to create and edit — and
// the invite actions the pipeline needs (issue #21).
//
// The list reads the canonical store, not the public projection: an admin
// needs to see the speakers who are NOT published yet (drafts, outstanding
// invites, soft-deleted records), and `speakers_public` holds only the
// approved ones by design (ADR 0001, decision 8).
//
// Pipeline actions map one-to-one onto the endpoints, and together they are
// the whole path from a new record to the public site:
//   draft     → Invite      (sendSpeakerInvite)
//   invited   → Resend      (resendSpeakerInvite)
//               Cancel      (cancelSpeakerInvite; reverts to draft)
//   accepted  → Approve     (updateSpeaker { status: 'approved' }, which is
//               what publishes `speakers_public` through the onSpeakerWritten
//               projection; ADR 0001, decision 8)
//   otherwise → no action, because the server refuses those transitions and
//               offering a button the server will reject is worse than
//               offering none.
//
// The list is the shared RecordList, and a speaker opens in a side panel
// over it (the editor is a child route rendered through the Outlet), so the
// list keeps its search, filter and place while a record is open.
//
// Approve lives HERE rather than in the editor because the editor shows a
// mid-pipeline status read-only — the pipeline states belong to the
// invitation flow, not to a form that saves every field at once. Without
// this button an accepted speaker had no route to `approved` anywhere in the
// product, so the last step of the pipeline could only be done from a
// console. Removal stays in the editor, which owns the delete/soft-delete
// pair and its too-many-references fallback.
//
// Delivery state comes from listSpeakerInvites rather than from the speaker
// record: `speakers.status` says a speaker was invited, but only the invite
// row knows whether the mail actually went out — and an
// invitation that was recorded and never delivered is the one case an
// organizer must be able to see, because the speaker is waiting for mail
// that will never arrive.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { refusalWords } from '../plannerErrors.js';
import PlannerFeatureControls from '../components/PlannerFeatureControls.jsx';
import { useAdminSpeakers } from '../useAdminSpeakers.js';
import { useAdminSessions } from '../useAdminSessions.js';
import { useAdminApi } from '../adminApi.js';
import {
  DestructiveConfirm,
  Notice,
  linkButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import { ActionFeedback, useActionResultFocus } from '../components/ActionFeedback.jsx';
import AdminPageHeader, { AdminEmptyState, AdminLoadingState, StatusBadge } from '../components/adminChrome.jsx';
import RecordList from '../components/RecordList.jsx';
import AdminSpeakerEditor from './AdminSpeakerEditor.jsx';
import { pendingFieldsOf, speakerAccountNote, speakerStatusWord } from '../speakerRecord.js';
import BusyLabel from '../../components/BusyLabel.jsx';

/** What the public profile still lacks, in the organizer's words. */
function stillNeeded(speaker) {
  const needs = [];
  if (!speaker.headshotPath) needs.push('headshot');
  if (!String(speaker.bio ?? '').trim()) needs.push('bio');
  return needs;
}

const nameOf = (speaker) => speaker.displayName || 'Unnamed speaker';

/**
 * The stamp of the queued edits a row shows, in milliseconds (#1790). Apply
 * and discard act only while the stored edits carry the same stamp, so a
 * press never applies edits the speaker queued after the admin looked.
 */
function pendingEditsStamp(speaker) {
  const at = speaker.pendingEditsAt;
  if (typeof at?.toMillis === 'function') return at.toMillis();
  if (at instanceof Date) return at.getTime();
  return null;
}

export default function AdminSpeakersList({ creating = false }) {
  const { speakers, loading, error, findSpeaker } = useAdminSpeakers();
  const { rows: sessionRows, ready: sessionsReady, error: sessionsError } = useAdminSessions();
  const { speakerId: openId = null } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const call = useAdminApi();

  const [invites, setInvites] = useState(null); // speakerId → newest invite row
  const [busy, setBusy] = useState(null); // `${speakerId}:${action}`
  // speakerId → { tone, message }: each result stays with its speaker, so a
  // second action never wipes the first one's error.
  const [results, setResults] = useState({});
  // The speaker of the last action and the ids on screen: an action can move
  // its speaker out of the filter, and its result then shows above the list.
  const [lastActionId, setLastActionId] = useState(null);
  const [shownIds, setShownIds] = useState(null);
  const setResult = (id, result) => setResults((current) => ({ ...current, [id]: result }));
  const requestPending = useRef(false);
  const discardFrom = useRef(null);
  const actionFocus = useActionResultFocus(busy !== null);

  // Each speaker's sessions, for the Sessions column and the editor's
  // "Where this shows". A speaker counts as published in a session only when
  // the published revision names them; one named only in an unpublished
  // draft is listed as not published yet, and a published session hidden
  // from the site is listed as hidden. Null until both revisions load.
  const sessionsBySpeaker = useMemo(() => {
    if (!sessionsReady) return null;
    const map = new Map();
    for (const row of sessionRows) {
      const published = new Set(row.live?.speakerIds ?? []);
      const named = new Set([...published, ...(row.draft?.speakerIds ?? [])]);
      for (const id of named) {
        const live = published.has(id);
        if (!map.has(id)) map.set(id, []);
        map.get(id).push({ id: row.id, title: (live ? row.live.title : row.current?.title) || 'Untitled session', live, hidden: live && row.live.visible === false });
      }
    }
    return map;
  }, [sessionRows, sessionsReady]);

  const refreshInvites = useCallback(async () => {
    try {
      const { invites: rows } = await call('listSpeakerInvites', {});
      const newest = new Map();
      // Rows arrive newest-first, so the first row per speaker wins.
      for (const row of rows ?? []) {
        if (row?.speakerId && !newest.has(row.speakerId)) newest.set(row.speakerId, row);
      }
      setInvites(newest);
    } catch {
      // Non-blocking: the list itself still renders, it just cannot show
      // delivery state. Nothing here is an authorization boundary.
      setInvites(new Map());
    }
  }, [call]);

  useEffect(() => {
    refreshInvites();
  }, [refreshInvites]);

  const ACTION_NOTICES = {
    cancel: (name) => `Invitation to ${name} cancelled.`,
    approve: (name) => `${name} approved — they now appear on the public site.`,
    apply: (name) => `${name}'s changes are now live.`,
    discard: (name) => `${name}'s pending changes were discarded.`,
  };

  // The resend round this view shows. Every press from it is one resend
  // (#1790); the live record moves the view to the next round.
  const resendsSeen = (speaker) => (Number.isSafeInteger(speaker.inviteResends) && speaker.inviteResends >= 0 ? speaker.inviteResends : 0);

  // `from` is the pressed control: it names the copy, row or card, that
  // shows the result, whether or not the press moved focus.
  async function run(from, action, endpoint, speaker, body = {}) {
    if (requestPending.current) return;
    requestPending.current = true;
    actionFocus.remember(resultKey(speaker.id, from));
    setLastActionId(speaker.id);
    setBusy(`${speaker.id}:${action}`);
    setResult(speaker.id, null);
    const name = nameOf(speaker);
    try {
      const answer = await call(endpoint, { speakerId: speaker.id, ...body });
      const notice = answer?.alreadyResent
        ? `A new invitation already went to ${name} from another press. This one sent nothing.`
        : (ACTION_NOTICES[action] ?? ((who) => `Invitation emailed to ${who}.`))(name);
      setResult(speaker.id, { tone: 'ok', message: notice });
      await refreshInvites();
    } catch (err) {
      // Verbatim: the server's message is the actionable part — which
      // transition it refused, or that the invitation was recorded but not
      // delivered.
      setResult(speaker.id, { tone: 'error', message: err?.message ? refusalWords(err) : 'The speaker action could not be confirmed. Check the speaker status before trying again.' });
      await refreshInvites();
    } finally {
      requestPending.current = false;
      setBusy(null);
    }
  }

  // The list draws each speaker twice, as a table row and as a phone card,
  // and CSS hides one. A result's key names its copy, so the focus goes to
  // the result in the copy whose control was pressed.
  const resultKey = (id, node) => `${id}:${node?.closest?.('.admin-record-list__cards') ? 'card' : 'row'}`;
  function resultRef(id) {
    let key = null;
    return (node) => {
      if (node) {
        key = resultKey(id, node);
        actionFocus.resultRef(key)(node);
      } else if (key) {
        actionFocus.resultRef(key)(null);
      }
    };
  }

  const offListSpeaker = lastActionId && results[lastActionId] && shownIds && !shownIds.has(lastActionId)
    ? speakers.find((speaker) => speaker.id === lastActionId) : null;
  const offList = offListSpeaker ? { speaker: offListSpeaker, result: results[lastActionId] } : null;
  // The result above the list stands in for both copies, so focus and
  // scrolling find it under either key.
  function offListRef(id) {
    return (node) => {
      actionFocus.resultRef(`${id}:row`)(node);
      actionFocus.resultRef(`${id}:card`)(node);
    };
  }

  function inviteNote(speaker) {
    if (speaker.status !== 'invited') return null;
    const row = invites?.get(speaker.id);
    if (!row) return null;
    if (row.status === 'pending' && !row.sentAt) {
      return 'Invite not sent. Select Resend invite.';
    }
    if (row.status === 'pending' && row.expiresAt) {
      const expires = new Date(row.expiresAt);
      return Number.isFinite(expires.getTime()) ? `Expires ${expires.toLocaleDateString(undefined, { dateStyle: 'medium' })}` : null;
    }
    return null;
  }

  function actionButton(speaker, action, label, busyLabel, onClick, className = secondaryButtonClass) {
    const key = `${speaker.id}:${action}`;
    return (
      <button type="button" onClick={onClick} disabled={busy !== null && busy !== key}
        aria-disabled={busy !== null || undefined} aria-busy={busy === key || undefined}
        aria-label={`${label} ${nameOf(speaker)}`} className={className}>
        <BusyLabel busy={busy === key} pending={busyLabel}>{label}</BusyLabel>
      </button>
    );
  }

  function rowActions(speaker) {
    const pending = pendingFieldsOf(speaker).length > 0;
    // The queue names the live photo too, and a default picture is no upload.
    const queuedPhoto = speaker.pendingEdits?.headshotPath;
    const deletesPhoto = queuedPhoto !== speaker.headshotPath && Boolean(queuedPhoto?.startsWith(`speaker-photos/${speaker.id}/`));
    return (
      <>
        {speaker.status === 'draft' ? actionButton(speaker, 'invite', 'Invite', 'Inviting the speaker…', (event) => run(event.currentTarget, 'invite', 'sendSpeakerInvite', speaker)) : null}
        {speaker.status === 'invited' ? (
          <>
            {actionButton(speaker, 'resend', 'Resend invite', 'Resending the invite…', (event) => run(event.currentTarget, 'resend', 'resendSpeakerInvite', speaker, { resendsSeen: resendsSeen(speaker) }))}
            {actionButton(speaker, 'cancel', 'Cancel invite', 'Cancelling the invite…', (event) => run(event.currentTarget, 'cancel', 'cancelSpeakerInvite', speaker), linkButtonClass)}
          </>
        ) : null}
        {speaker.status === 'accepted'
          ? actionButton(speaker, 'approve', 'Approve', 'Approving the speaker…',
            (event) => run(event.currentTarget, 'approve', 'updateSpeaker', speaker, { speaker: { status: 'approved' }, expectedStatus: speaker.status }), primaryButtonClass)
          : null}
        {pending ? (
          <>
            {actionButton(speaker, 'apply', 'Apply changes', 'Applying the changes…', (event) => run(event.currentTarget, 'apply', 'applySpeakerPendingEdits', speaker, { pendingEditsAt: pendingEditsStamp(speaker) }), primaryButtonClass)}
            {/* The confirm button reports no press, so the wrapper notes
                which copy it sits in. */}
            <span className="contents" onClickCapture={(event) => { discardFrom.current = event.currentTarget; }}>
              <DestructiveConfirm
                trigger="Discard changes"
                title={`Discard changes from ${nameOf(speaker)}`}
                confirmLabel="Discard pending changes"
                consequence={`The speaker’s pending edits are removed. ${deletesPhoto ? 'The photo they sent is deleted for good. ' : ''}The published profile stays unchanged.`}
                busy={busy === `${speaker.id}:discard`}
                busyLabel="Discarding the changes…"
                disabled={busy !== null}
                onConfirm={() => run(discardFrom.current, 'discard', 'discardSpeakerPendingEdits', speaker, { pendingEditsAt: pendingEditsStamp(speaker) })}
              />
            </span>
          </>
        ) : null}
        {speaker.status === 'accepted' || speaker.status === 'approved' ? (
          <Link to={`reminders/send?speaker=${encodeURIComponent(speaker.id)}`} aria-label={`Remind ${nameOf(speaker)}`} className={linkButtonClass}>
            Remind
          </Link>
        ) : null}
      </>
    );
  }

  const statusCell = (speaker) => {
    const status = speakerStatusWord(speaker);
    const note = inviteNote(speaker) ?? speakerAccountNote(speaker, speakers);
    const pending = pendingFieldsOf(speaker).length;
    return (
      <span className="flex flex-col items-start gap-3xs">
        {status ? <StatusBadge tone={status.tone}>{status.word}</StatusBadge> : null}
        {note ? <span className="text-admin-sm text-admin-ink-secondary">{note}</span> : null}
        {pending ? <span className="text-admin-sm text-admin-ink-secondary">{pending} profile {pending === 1 ? 'change' : 'changes'} from the speaker</span> : null}
        <span ref={resultRef(speaker.id)} tabIndex={-1} className="admin-row-result admin-row-result--cell">
          <ActionFeedback message={results[speaker.id]?.message} tone={results[speaker.id]?.tone} />
        </span>
      </span>
    );
  };
  const needsCell = (speaker) => {
    const needs = stillNeeded(speaker);
    return needs.length
      ? <span className="font-semibold text-admin-state-caution">No {needs.join(', no ')}</span>
      : <span className="sr-only">Nothing</span>;
  };
  const sessionsCell = (speaker) => {
    if (!sessionsBySpeaker) return <span className="text-admin-ink-secondary">{sessionsError ? 'Sessions not loaded' : 'Loading sessions…'}</span>;
    const sessions = sessionsBySpeaker.get(speaker.id) ?? [];
    if (!sessions.length) return <span className="text-admin-ink-secondary">Not in a session yet</span>;
    return <>{sessions[0].title}{sessions.length > 1 ? <span className="text-admin-ink-secondary"> and {sessions.length - 1} more</span> : null}</>;
  };
  const role = (speaker) => [speaker.jobTitle, speaker.organization].filter(Boolean).join(', ');
  // A speaker just created arrives on the listener after the create call
  // returns; until that record is first seen, the editor waits rather than
  // saying there is no such speaker. The first sighting clears the marker
  // from this history entry, so a later removal, or a return to the entry,
  // shows the missing-record view as usual.
  const openSpeaker = openId ? findSpeaker(openId) : null;
  const awaitingCreated = Boolean(location.state?.created && openId && !openSpeaker);
  const openLoading = loading || awaitingCreated;
  const createdSeen = Boolean(location.state?.created && openSpeaker);
  useEffect(() => {
    if (createdSeen) navigate(`${location.pathname}${location.search}`, { replace: true, state: { ...location.state, created: false } });
  }, [createdSeen, location, navigate]);

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Speakers"
        identifiers={`${speakers.length} ${speakers.length === 1 ? 'speaker' : 'speakers'}`}
        description="Edit a speaker here and every session shows the change."
        actions={
          <>
            <Link to="reminders/send" className={secondaryButtonClass}>Send reminders</Link>
            <Link to="new" state={{ keepScroll: true }} className={primaryButtonClass}>Add speaker</Link>
          </>
        }
        more={[{ label: 'Edit email wording', to: 'mail/wording' }]}
      />
      <PlannerFeatureControls choices={[{ key: 'speakers', label: 'Speaker directory' }]} />

      {error ? <Notice tone="caution" message="The list did not refresh. Trying again…" /> : null}
      {sessionsError ? <Notice tone="caution" message="The sessions did not load, so each speaker's sessions are not shown. Trying again…" /> : null}

      {loading ? (
        <AdminLoadingState recover label="Loading speakers…" rows={4} />
      ) : (
        <>
          {offList ? (
            <div ref={offListRef(offList.speaker.id)} tabIndex={-1} className="admin-row-result">
              <ActionFeedback tone={offList.result.tone}
                message={offList.result.tone === 'error' ? `${nameOf(offList.speaker)}: ${offList.result.message}` : offList.result.message} />
            </div>
          ) : null}
          <RecordList
            name="Speakers"
            noun={{ one: 'speaker', other: 'speakers' }}
            items={speakers}
            getKey={(speaker) => speaker.id}
            itemName={nameOf}
            columns={[
              {
                id: 'name', header: 'Name', sort: (a, b) => nameOf(a).localeCompare(nameOf(b)),
                cell: (speaker) => (
                  <span className="flex min-w-0 flex-col">
                    <b className="text-admin-base">{nameOf(speaker)}</b>
                    {role(speaker) ? <span className="text-admin-sm text-admin-ink-secondary">{role(speaker)}</span> : null}
                  </span>
                ),
              },
              { id: 'sessions', header: 'Sessions', cell: sessionsCell },
              { id: 'needs', header: 'Still needed', cell: needsCell },
              { id: 'status', header: 'Status', cell: statusCell },
            ]}
            search={{ placeholder: 'Search by name, organization or session', text: (speaker) => [
              nameOf(speaker), speaker.jobTitle, speaker.organization, ...(sessionsBySpeaker?.get(speaker.id) ?? []).map((session) => session.title),
            ].filter(Boolean).join(' ') }}
            filters={[
              { id: 'needs', label: 'Needs something', match: (speaker) => stillNeeded(speaker).length > 0 },
              { id: 'unconfirmed', label: 'Not confirmed', match: (speaker) => speaker.status === 'invited' || speaker.status === 'accepted' },
              { id: 'account', label: 'No account', match: (speaker) => speakerAccountNote(speaker) !== null },
              { id: 'offsite', label: 'Not on the site', match: (speaker) => speaker.status !== 'approved' },
            ]}
            describe={({ shown, total, filter }) => {
              const of = shown === total ? `${total} ${total === 1 ? 'speaker' : 'speakers'}` : `${shown} of ${total} speakers`;
              return filter === 'needs' ? `${of} still need something` : of;
            }}
            onShownChange={(shown) => setShownIds(new Set(shown.map((speaker) => speaker.id)))}
            onOpen={(speaker) => navigate(encodeURIComponent(speaker.id), { state: { keepScroll: true } })}
            openKey={openId}
            rowActions={rowActions}
            card={(speaker) => (
              <span className="flex min-w-0 flex-col gap-3xs">
                <b>{nameOf(speaker)}</b>
                {role(speaker) ? <span className="text-admin-sm text-admin-ink-secondary">{role(speaker)}</span> : null}
                {needsCell(speaker)}
                {statusCell(speaker)}
              </span>
            )}
            empty={(
              <AdminEmptyState
                title="No speakers yet"
                description="Add a speaker to start building your program."
                action={<Link to="new" className={primaryButtonClass}>Add speaker</Link>}
              />
            )}
          />
        </>
      )}
      {/* Keyed by the record and by whether it has loaded, so the form starts
          from the stored record, and moving straight to another speaker starts
          a fresh form. */}
      {creating || openId ? (
        <AdminSpeakerEditor key={creating ? 'new' : `${openId}:${openLoading ? 'loading' : 'ready'}`} mode={creating ? 'create' : 'edit'}
          speakerId={openId} loading={openLoading} speaker={openSpeaker}
          sessions={sessionsBySpeaker ? sessionsBySpeaker.get(openId) ?? [] : null} />
      ) : null}
    </div>
  );
}

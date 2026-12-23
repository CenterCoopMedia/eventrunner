// The people signed up for one small event (#683): the list, its file, and
// the delete for a person who asks. The names come from a staff call, not a
// listener, so the list is read when the page opens and after each send.
//
// A person whose last email about the event failed is marked, and staff can
// send it again. An email with an unknown result may have arrived, so that
// one asks first: the answer decides whether the person can get two.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { saveTextFile } from '../downloadFile.js';
import { useAdminEvents } from '../useAdminEvents.js';
import { describeError } from '../userMessage.js';
import { ActionFeedback } from '../components/ActionFeedback.jsx';
import RecordList from '../components/RecordList.jsx';
import AdminPageHeader, { AdminEmptyState, AdminLoadingState, StatusBadge } from '../components/adminChrome.jsx';
import { DestructiveConfirm, Notice, secondaryButtonClass } from '../components/formControls.jsx';

const holdsPlace = (signup) => signup.status === 'registered';

const ABOUT = Object.freeze({
  'event.changed': 'the change',
  'event.cancelled': 'the cancellation',
  'event.reminder': 'the reminder',
});
const NOTICE_WORDS = Object.freeze({
  missed: { tone: 'error', words: (about) => `Did not get the email about ${about}` },
  unknown: { tone: 'caution', words: (about) => `May not have the email about ${about}` },
  pending: { tone: 'neutral', words: (about) => `Waiting for the email about ${about}` },
});
const SENT_WORDS = Object.freeze({
  sent: { tone: 'ok', message: (who) => `The email to ${who} was sent.` },
  sending: { tone: 'ok', message: (who) => `The email to ${who} is being sent.` },
  refused: { tone: 'error', message: (who) => `The email to ${who} was refused again. Check the address, or tell them another way.` },
  unknown: { tone: 'caution', message: (who) => `The email to ${who} may not have arrived. Ask them before you send it again.` },
});
const missedEmail = (signup) => ['missed', 'unknown'].includes(signup.notice?.state);

function NoticeStatus({ notice }) {
  if (!notice) return null;
  const { tone, words } = NOTICE_WORDS[notice.state];
  return <StatusBadge tone={tone}>{words(ABOUT[notice.about])}</StatusBadge>;
}

/** Send the last email again. One that may have arrived asks first. */
function SendAgain({ signup, busy, disabled, onSend }) {
  const [asking, setAsking] = useState(false);
  const question = useRef(null);
  const trigger = useRef(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (asking) question.current?.focus();
    else if (wasAsking.current) trigger.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  const send = async () => {
    await onSend(true);
    // The page has moved the focus to the result.
    wasAsking.current = false;
    setAsking(false);
  };
  const button = (label, onClick) => (
    <button ref={trigger} type="button" className={secondaryButtonClass} aria-label={`${label} to ${signup.name}`} disabled={disabled} aria-busy={busy || undefined} onClick={onClick}>
      <BusyLabel busy={busy} pending="Sending the email…">{label}</BusyLabel>
    </button>
  );
  if (signup.notice.state === 'missed') return button('Send again', () => onSend(false));
  if (!asking) return button('Send again', () => setAsking(true));
  return (
    <span role="group" className="flex flex-col items-start gap-xs whitespace-normal">
      <span ref={question} tabIndex={-1} className="text-admin-sm text-admin-ink">
        The first email to {signup.name} may have arrived. If you send it again, they can get it twice.
      </span>
      <span className="flex flex-wrap gap-xs">
        {button('Send it again', send)}
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => setAsking(false)}>Do not send</button>
      </span>
    </span>
  );
}

/** Each event has its own page state, so a row never acts under another event's address. */
export default function AdminEventSignups() {
  const { eventId } = useParams();
  return <EventSignups key={eventId} eventId={eventId} />;
}

function EventSignups({ eventId }) {
  const call = useAdminApi();
  const { eventConfig } = useEventConfig();
  const { ready, error: listenerError, findRow } = useAdminEvents();
  // People sign up against the live event, whatever its draft says.
  const row = findRow(eventId);
  const event = row?.live ?? row?.current ?? null;
  const [signups, setSignups] = useState(null);
  const [cannotEmail, setCannotEmail] = useState(false);
  const [deleted, setDeleted] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const busyRef = useRef(false);
  const noticeRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const answer = await call('getEventSignups', { eventId });
      setSignups(answer.signups);
      setCannotEmail(answer.cannotEmail === true);
      setDeleted(answer.deletedAt ? { at: answer.deletedAt, people: answer.deletedPeople } : null);
      setLoadError(null);
    } catch (err) {
      setLoadError(describeError(err).message);
    }
  }, [call, eventId]);
  useEffect(() => { load(); }, [load]);

  async function act(key, run) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    setNotice(null);
    try {
      const done = await run();
      setNotice(typeof done === 'string' ? { tone: 'ok', message: done } : done);
    } catch (err) {
      setNotice({ tone: 'error', message: describeError(err).message });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }
  const download = () => act('download', async () => {
    const file = await call('exportEventSignups', { eventId });
    saveTextFile(file.filename, file.csv);
    return `Downloaded ${file.filename}.`;
  });
  const remove = (signup) => act(signup.id, async () => {
    await call('deleteEventSignup', { eventId, signupId: signup.id });
    // The row and its focused button leave together.
    noticeRef.current?.focus();
    setSignups((current) => current.filter(({ id }) => id !== signup.id));
    return `${signup.name} was deleted from the list.`;
  });

  const sendAgain = (signup, confirmed) => act(signup.id, async () => {
    try {
      const { outcome } = await call('resendEventNotice', { eventId, signupId: signup.id, confirmed });
      const { tone, message } = SENT_WORDS[outcome];
      return { tone, message: message(signup.name) };
    } finally {
      // The row says what the person has now, also after a refusal. Its
      // button can leave with the answer.
      noticeRef.current?.focus();
      await load();
    }
  });

  const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: event?.timezone || eventConfig?.timezone || undefined });
  const when = (signup) => day.format(new Date(signup.registeredAt));
  const statusCell = (signup) => (
    <span className="flex flex-col items-start gap-3xs">
      <StatusBadge tone={holdsPlace(signup) ? 'ok' : 'neutral'}>{holdsPlace(signup) ? 'Signed up' : 'Cancelled'}</StatusBadge>
      <NoticeStatus notice={signup.notice} />
    </span>
  );
  const count = signups?.filter(holdsPlace).length ?? 0;
  const missed = signups?.filter(missedEmail).length ?? 0;
  const loaded = signups !== null && (ready || listenerError);

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Sign-ups"
        description="The people who signed up on the event’s page. This list shows who had signed up when you opened it."
        actions={(
          <>
            <Link to={`/admin/events/${encodeURIComponent(eventId)}`} className={secondaryButtonClass}>Open the event</Link>
            <button type="button" className={secondaryButtonClass} disabled={!signups?.length || busy !== null} aria-busy={busy === 'download' || undefined} onClick={download}>
              <BusyLabel busy={busy === 'download'} pending="Preparing file…">Download the list</BusyLabel>
            </button>
          </>
        )}
      />
      <div ref={noticeRef} tabIndex={-1}><ActionFeedback message={notice?.message} tone={notice?.tone} /></div>
      {loadError ? (
        <Notice tone="caution" message={`${loadError} `}>
          <button type="button" className={secondaryButtonClass} onClick={load}>Try again</button>
        </Notice>
      ) : !loaded ? <AdminLoadingState recover label="Loading sign-ups…" rows={4} /> : deleted && signups.length === 0 ? (
        <AdminEmptyState title="These sign-ups were deleted" description={`The site deletes the names and email addresses some time after an event ends. It deleted these on ${day.format(new Date(deleted.at))}. ${deleted.people === 1 ? '1 person' : `${deleted.people} people`} had a place.`} />
      ) : (
        <>
          <h2 className="font-admin-ui text-admin-lg font-bold text-admin-ink wrap-anywhere">
            {event?.title?.trim() || 'This event'}: {count.toLocaleString('en-US')}{event?.capacity ? ` of ${event.capacity.toLocaleString('en-US')} places taken` : ' signed up'}
          </h2>
          {cannotEmail ? <Notice tone="error" message="This site cannot send email about its events yet, so nobody here gets a reminder or a change. Contact support for help." /> : null}
          {missed > 0 ? <Notice tone="caution" message={`${missed === 1 ? '1 person did' : `${missed.toLocaleString('en-US')} people did`} not get the last email about this event, or may not have it. They are marked in the list.`} /> : null}
          <RecordList
            name="Sign-ups"
            noun={{ one: 'person', other: 'people' }}
            items={signups}
            getKey={(signup) => signup.id}
            itemName={(signup) => signup.name}
            columns={[
              {
                id: 'name', header: 'Name', sort: (a, b) => a.name.localeCompare(b.name),
                cell: (signup) => (
                  <span className="flex min-w-0 flex-col">
                    <b className="text-admin-base wrap-anywhere">{signup.name}</b>
                    <span className="text-admin-sm text-admin-ink-secondary wrap-anywhere">{signup.email}</span>
                  </span>
                ),
              },
              { id: 'when', header: 'Signed up', sort: (a, b) => a.registeredAt.localeCompare(b.registeredAt), sortWords: ['Oldest first', 'Newest first'], cell: (signup) => <span className="tabular-nums">{when(signup)}</span> },
              { id: 'status', header: 'Status', cell: statusCell },
            ]}
            search={{ placeholder: 'Search by name or email', text: (signup) => `${signup.name} ${signup.email}` }}
            filters={[
              { id: 'registered', label: 'Signed up', match: holdsPlace },
              { id: 'cancelled', label: 'Cancelled', match: (signup) => !holdsPlace(signup) },
              { id: 'missed', label: 'Email failed', match: missedEmail },
            ]}
            rowActions={(signup) => (
              <span className="inline-flex flex-wrap items-start gap-xs text-start align-top [&>section]:w-72 [&>section]:max-w-full">
                {missedEmail(signup) ? <SendAgain signup={signup} busy={busy === signup.id} disabled={busy !== null} onSend={(confirmed) => sendAgain(signup, confirmed)} /> : null}
                <DestructiveConfirm trigger={`Delete ${signup.name}`} triggerIcon="delete" confirmLabel="Delete this person" busyLabel="Deleting this person…"
                  busy={busy === signup.id} disabled={busy !== null}
                  consequence={`Their name and email address leave this list.${holdsPlace(signup) ? ' Their place opens for someone else.' : ''} They get no email about it.`}
                  permanence="This cannot be undone." onConfirm={() => remove(signup)} />
              </span>
            )}
            card={(signup) => (
              <span className="flex min-w-0 flex-col items-start gap-3xs">
                <b className="wrap-anywhere">{signup.name}</b>
                <span className="text-admin-sm text-admin-ink-secondary wrap-anywhere">{signup.email}</span>
                <span className="text-admin-sm tabular-nums text-admin-ink-secondary">{when(signup)}</span>
                {statusCell(signup)}
              </span>
            )}
            empty={<AdminEmptyState title="Nobody has signed up yet" description="People sign up on the event’s page while sign-up is on." />}
          />
        </>
      )}
    </div>
  );
}

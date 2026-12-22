// The event email list of an organization site (#2212): who confirmed their
// address, the file, and the delete for a person who asks. The addresses come
// from a staff call, not a listener, so the list is read when the page opens.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { saveTextFile } from '../downloadFile.js';
import { describeError } from '../userMessage.js';
import { ActionFeedback } from '../components/ActionFeedback.jsx';
import RecordList from '../components/RecordList.jsx';
import AdminPageHeader, { AdminEmptyState, AdminLoadingState, StatusBadge } from '../components/adminChrome.jsx';
import { DestructiveConfirm, Notice, secondaryButtonClass } from '../components/formControls.jsx';

// Whether the email service lets emails through to a person (#2323).
const BLOCKS = {
  refused: { badge: 'Emails blocked', note: 'Emails blocked: The email service blocks this address, for example because an email was reported as spam. Your emails do not reach this person, and nobody can remove the block here.' },
  unknown: { badge: 'Delivery not checked', note: 'Delivery not checked: The email service gave no clear answer when this person confirmed, so your emails may not reach them. To check again, enter the address in Announcements, under Restore an unsubscribed address.' },
};
const BlockMark = ({ person }) => (BLOCKS[person.emailBlock] ? <StatusBadge tone="caution">{BLOCKS[person.emailBlock].badge}</StatusBadge> : null);

export default function AdminEventEmailList() {
  const call = useAdminApi();
  const { isOperator } = useAuth();
  const { eventConfig, features, sources } = useEventConfig();
  const off = sources.features === 'live' && features.eventEmails !== true;
  const [people, setPeople] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const busyRef = useRef(false);
  const noticeRef = useRef(null);

  const load = useCallback(async () => {
    try {
      setPeople((await call('getEventEmailList', {})).subscribers);
      setLoadError(null);
    } catch (err) {
      setLoadError(describeError(err).message);
    }
  }, [call]);
  useEffect(() => { load(); }, [load]);

  async function act(key, run) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    setNotice(null);
    try {
      setNotice({ tone: 'ok', message: await run() });
    } catch (err) {
      setNotice({ tone: 'error', message: describeError(err).message });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }
  const download = () => act('download', async () => {
    const file = await call('exportEventEmailList', {});
    saveTextFile(file.filename, file.csv);
    return `Downloaded ${file.filename}.`;
  });
  const remove = (person) => act(person.id, async () => {
    await call('deleteEventEmailPerson', { subscriberId: person.id });
    // The row and its focused button leave together.
    noticeRef.current?.focus();
    setPeople((current) => current.filter(({ id }) => id !== person.id));
    return `${person.email} was deleted from the list.`;
  });

  const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: eventConfig?.timezone || undefined });
  const when = (person) => day.format(new Date(person.confirmedAt));

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Event email list"
        description="The people who asked for event emails on your site and confirmed their address. To email them, choose Event email list as the audience in Announcements."
        actions={(
          <>
            <Link to="/admin/announcements" className={secondaryButtonClass}>Open Announcements</Link>
            <button type="button" className={secondaryButtonClass} disabled={!people?.length || busy !== null} aria-busy={busy === 'download' || undefined} onClick={download}>
              <BusyLabel busy={busy === 'download'} pending="Preparing file…">Download the list</BusyLabel>
            </button>
          </>
        )}
      />
      {off ? (
        <Notice tone="caution" message={`Event emails is off, so nobody can join and you cannot email this list. ${isOperator ? '' : 'Ask an operator to turn it on in Features.'}`}>
          {isOperator ? <Link to="/admin/features#feature-eventEmails" className={secondaryButtonClass}>Open the switch</Link> : null}
        </Notice>
      ) : null}
      <div ref={noticeRef} tabIndex={-1}><ActionFeedback message={notice?.message} tone={notice?.tone} /></div>
      {loadError ? (
        <Notice tone="caution" message={`${loadError} `}>
          <button type="button" className={secondaryButtonClass} onClick={load}>Try again</button>
        </Notice>
      ) : people === null ? <AdminLoadingState recover label="Loading the list…" rows={4} /> : (
        <>
          <h2 className="font-admin-ui text-admin-lg font-bold text-admin-ink">
            {people.length.toLocaleString('en-US')} {people.length === 1 ? 'person' : 'people'} on the list
          </h2>
          <RecordList
            name="Event email list"
            noun={{ one: 'person', other: 'people' }}
            items={people}
            getKey={(person) => person.id}
            itemName={(person) => person.email}
            columns={[
              { id: 'email', header: 'Email', sort: (a, b) => a.email.localeCompare(b.email), cell: (person) => <span className="flex flex-wrap items-center gap-xs"><b className="text-admin-base wrap-anywhere">{person.email}</b><BlockMark person={person} /></span> },
              { id: 'when', header: 'Confirmed', sort: (a, b) => a.confirmedAt.localeCompare(b.confirmedAt), sortWords: ['Oldest first', 'Newest first'], cell: (person) => <span className="tabular-nums">{when(person)}</span> },
            ]}
            search={{ placeholder: 'Search by email', text: (person) => person.email }}
            rowActions={(person) => (
              <span className="inline-block text-start align-top [&>section]:w-72 [&>section]:max-w-full">
                <DestructiveConfirm trigger={`Delete ${person.email}`} triggerIcon="delete" confirmLabel="Delete this person" busyLabel="Deleting this person…"
                  busy={busy === person.id} disabled={busy !== null}
                  consequence="Their email address leaves this list, and they get no more event emails. They can ask for them again on your site."
                  permanence="This cannot be undone." onConfirm={() => remove(person)} />
              </span>
            )}
            card={(person) => (
              <span className="flex min-w-0 flex-col items-start gap-3xs">
                <b className="wrap-anywhere">{person.email}</b>
                <BlockMark person={person} />
                <span className="text-admin-sm tabular-nums text-admin-ink-secondary">{when(person)}</span>
              </span>
            )}
            empty={<AdminEmptyState title="Nobody is on the list yet" description="People ask for event emails on your home page and your events page while Event emails is on." />}
          />
          {Object.entries(BLOCKS).map(([id, { note }]) => (people.some(({ emailBlock }) => emailBlock === id)
            ? <p key={id} className="text-admin-sm text-admin-ink">{note}</p> : null))}
          <p className="text-admin-sm text-admin-ink-secondary">A person who unsubscribes leaves this list.</p>
        </>
      )}
    </div>
  );
}

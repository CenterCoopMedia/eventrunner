// What each ticket opens, in words, and what its holder can use (#557).
// Read-only: getTicketAccess (functions/src/ticketing/ticketAccessView.cjs)
// answers with the checks that the site itself uses, and an operator changes
// the limits (docs/operator/ticket-resource-grants.md).
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ticketDaysText } from 'shared/ticketDays';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { eventZoneName } from '../../lib/scheduleZone.js';
import { formatSessionStart } from '../../lib/sessionTime.js';
import { ACCESS_UPDATING_TEXT, ticketAccessText } from '../../lib/ticketAccess.js';
import { plannerMessage } from '../plannerErrors.js';
import { AdminLoadingState, StatusBadge } from './adminChrome.jsx';
import { Notice, Panel, secondaryButtonClass } from './formControls.jsx';
import RecordList from './RecordList.jsx';

const NOTICES = {
  starting: ['info', 'These limits are on their way. Until every account is ready, tickets work as before, without limits.'],
  changing: ['caution', `New limits are on their way. Until every account is ready, everybody except speakers, your team, and people whom staff approved reads “${ACCESS_UPDATING_TEXT}”`],
  unreadable: ['error', 'The limits of this site could not be read, so it can refuse people with a valid ticket. Contact support.'],
};

const AFTER_REVIEW = 'The whole event, after staff approve the holder';

const listed = (items) => new Intl.ListFormat('en', { type: 'conjunction' }).format(items);
const sentenceStart = (words) => words[0].toUpperCase() + words.slice(1);
const typeName = ({ name }) => name || 'No ticket type';

/** What a ticket decides on a site with these features: [what holders do with a session, what else they use]. */
function ticketUses({ schedule, sessionBookmarks, sessionReactions, attendeeDirectory, socialFeed, liveUpdates }) {
  return [
    schedule ? [sessionBookmarks && 'save', sessionBookmarks && 'write notes on', sessionReactions && 'react to'].filter(Boolean) : [],
    [attendeeDirectory && 'see the attendee directory', attendeeDirectory && socialFeed && 'post in the attendee feed', liveUpdates && 'read updates for attendees'].filter(Boolean),
  ];
}

/** On a Stripe site staff can review free tickets while a paid one approves its holder. */
const reviewsFree = (provider, features) => provider === 'stripe' && features.autoApproveTicketHolders && !features.autoApproveFreeTickets;

function leadText(state, provider, features) {
  const [session, pages] = ticketUses(features);
  if (state !== 'off') {
    const decides = [session.length && `which sessions its holder can ${listed(session)}`, pages.length && 'which attendee pages open'].filter(Boolean);
    return [features.schedule && 'Everyone can read the public program.', decides.length && `A ticket decides ${decides.join(', and ')}.`,
      'To change this, contact support.'].filter(Boolean).join(' ');
  }
  const uses = [...(session.length ? [`${listed(session)} every session`] : []), ...pages];
  return [`Every valid ticket opens the whole event${features.autoApproveTicketHolders ? '' : ' after staff approve its holder'}${uses.length ? `: its holder can ${listed(uses)}` : ''}.`,
    reviewsFree(provider, features) && 'A free or complimentary Stripe ticket does so after staff approve its holder.',
    'To limit a ticket type to some days or sessions, contact support.'].filter(Boolean).join(' ');
}

/** The days in the event's words; a day that is no longer in the event has none. */
const daysText = (dayIds, days) => ticketDaysText(dayIds, days) || 'a day that is no longer in the event';

/** What makes this row differ from the others of its type. */
function rowNote({ imported, otherEvent, soldForDays }, days) {
  return [imported && 'From an imported list', otherEvent && 'Sold for another event', soldForDays && `Sold for ${daysText(soldForDays, days)}`]
    .filter(Boolean).join(', ').replace(', Sold', ', sold');
}

function sessionsText({ opens, typeId, otherEvent }, sessions, days) {
  if (!opens.inLimits) {
    const why = otherEvent ? 'these tickets are for another event' : typeId === null ? 'this ticket type has no ID, so the limits cannot match it' : 'the limits do not name this ticket type';
    return `None: ${why}`;
  }
  if (opens.allSessions) return 'Every session';
  const named = sessions.filter(({ id, dayId }) => opens.sessionIds.includes(id) && !opens.dayIds.includes(dayId)).map(({ title }) => title);
  const wholeDays = opens.dayIds.length ? [`Every session on ${daysText(opens.dayIds, days)}`] : [];
  // A title can hold a comma or an "and", so a semicolon ends each part.
  const hidden = opens.hiddenSessions ? [`${opens.hiddenSessions === 1 ? '1 session that is' : `${opens.hiddenSessions} sessions that are`} not published`] : [];
  return [...wholeDays, ...(named.length > 3 ? [`${named.length} ${wholeDays.length ? 'other ' : ''}sessions`] : named), ...hidden].join('; ') || 'None';
}

/** The attendee pages that this site has, with what a holder gets on each. */
function pagesFor(opens, features) {
  return [
    features.attendeeDirectory && ['Attendee directory', opens.directory, 'Profiles shared with attendees, and public profiles.', 'Only public profiles.'],
    features.liveUpdates && ['Live updates', opens.attendeeUpdates, 'Updates for attendees, and updates for everyone.', 'Only updates for everyone.'],
    features.attendeeDirectory && features.socialFeed && ['Attendee feed', opens.interactions, 'Can read, post and reply.', ticketAccessText('not-included', 'feed')],
    features.schedule && features.sessionReactions && ['Reactions', opens.interactions && opens.sessionIds.length > 0, 'Can react to each session that the ticket includes.', 'Cannot react to a session.'],
  ].filter(Boolean).map(([name, open, yes, no]) => ({ name, open, text: open ? yes : no }));
}

/** The kinds of ticket that the limits give nothing, which is a fault. A day with no session yet is not one. */
function emptyTypes(types, features, days) {
  return types.filter(({ otherEvent, opens }) => !otherEvent && !opens.allSessions && !opens.dayIds.length && !opens.sessionIds.length &&
    !opens.hiddenSessions && !pagesFor(opens, features).some(({ open }) => open)).map((row) => {
    const note = rowNote(row, days);
    return note ? `${typeName(row)} (${note[0].toLowerCase()}${note.slice(1)})` : typeName(row);
  });
}

/** "all 15 included", "none of 3 included", or "2 of 3 included" */
function dayResult(included, total) {
  if (total === 1) return included ? '1 session, included' : '1 session, not included';
  return `${included === total ? `all ${total}` : `${included || 'none'} of ${total}`} included`;
}

function Included({ open }) {
  return <StatusBadge tone={open ? 'ok' : 'neutral'}>{open ? 'Included' : 'Not included'}</StatusBadge>;
}

function HolderPreview({ row, afterReview, sessions, eventConfig, features, headingRef }) {
  const headingId = useId();
  const days = eventConfig.days ?? [];
  const isIncluded = ({ id }) => row.opens.sessionIds.includes(id);
  const groups = [...days.map((day) => ({ id: day.id, name: daysText([day.id], days), sessions: sessions.filter(({ dayId }) => dayId === day.id) })),
    { id: 'none', name: 'No day yet', sessions: sessions.filter(({ dayId }) => !days.some(({ id }) => id === dayId)) }]
    .filter((group) => group.sessions.length)
    .map((group) => ({ ...group, included: group.sessions.filter(isIncluded).length }));
  const pages = pagesFor(row.opens, features);
  const note = rowNote(row, days);
  // This holder's own verbs: a ticket without interactions reacts to nothing.
  const [sessionUses] = ticketUses({ ...features, sessionReactions: features.sessionReactions && row.opens.interactions });
  const zone = eventZoneName(eventConfig);
  const frame = (content) => (
    <section aria-labelledby={headingId} className="mt-md border-admin-rule-hairline border-t-admin-hairline pt-md">
      <h3 id={headingId} ref={headingRef} tabIndex={-1} className="font-admin-ui text-admin-base font-bold text-admin-ink">
        What a holder sees: {typeName(row)}
        {note ? <span className="block text-admin-sm font-normal text-admin-ink-secondary"> {note}</span> : null}
      </h3>
      {content}
    </section>
  );
  if (afterReview) return frame(<p className="mt-sm text-admin-base text-admin-ink">Nothing until staff approve the holder of this free ticket. After that, the whole event.</p>);
  return frame(
    <>
      {pages.length ? (
        <dl className="mt-sm grid gap-sm sm:grid-cols-2">
          {pages.map(({ name, open, text }) => (
            <div key={name} className="min-w-0">
              <dt className="flex flex-wrap items-center gap-xs text-admin-base font-semibold text-admin-ink">{name} <Included open={open} /></dt>
              <dd className="text-admin-sm text-admin-ink-secondary">{text}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {ticketUses(features)[0].length ? <>
      <h4 className="mt-md text-admin-base font-semibold text-admin-ink">Sessions in this ticket</h4>
      <p className="mt-3xs text-admin-sm text-admin-ink-secondary">
        {row.opens.sessionIds.length && sessionUses.length ? `The holder can ${listed(sessionUses)} the included sessions. ` : ''}{zone ? `Times are in ${zone}.` : ''}
        {features.sessionBookmarks && row.opens.sessionIds.length < sessions.length
          ? ` A holder who tries to save another session reads “${ticketAccessText('not-included', 'session')}”` : ''}
      </p>
      {groups.length ? groups.map((group) => {
        // The day line says the result. In a mixed day only the smaller part has a label.
        const labelled = group.included * 2 < group.sessions.length;
        const mixed = group.included > 0 && group.included < group.sessions.length;
        return <div key={group.id} className="mt-sm">
          <h5 className="text-admin-sm font-semibold text-admin-ink">{group.name}: {dayResult(group.included, group.sessions.length)}</h5>
          <ul role="list">
            {group.sessions.map((session) => (
              <li key={session.id} className="flex items-baseline justify-between gap-sm border-admin-rule-hairline border-b-admin-hairline py-2xs">
                <span className="flex min-w-0 items-baseline gap-xs text-admin-base text-admin-ink">
                  <span className="w-20 shrink-0 font-admin-data text-admin-xs tabular-nums text-admin-ink-data">{formatSessionStart(eventConfig, session)?.startLabel}</span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">{session.title || 'Untitled session'}{session.cancelled ? <> <StatusBadge tone="caution">Cancelled</StatusBadge></> : null}</span>
                </span>
                {mixed && isIncluded(session) === labelled ? <span className="shrink-0"><Included open={labelled} /></span> : null}
              </li>
            ))}
          </ul>
        </div>;
      }) : <p className="mt-sm text-admin-base text-admin-ink">The program has no published session yet.</p>}
      </> : null}
    </>,
  );
}

function AccessList({ access, provider, eventConfig, features }) {
  const [openId, setOpenId] = useState(null);
  const previewRef = useRef(null);
  const days = eventConfig.days ?? [];
  const { types, sessions, staffApproved } = access;
  const row = types.find(({ id }) => id === openId);
  // Where staff approve every holder, no ticket is what lets a person in.
  const empty = features.autoApproveTicketHolders ? emptyTypes(types, features, days) : [];
  const usesSessions = ticketUses(features)[0].length > 0;
  const staffDecide = (item) => item.free && reviewsFree(provider, features);
  const opens = access.state === 'starting' ? ['will open', 'will open'] : ['opens', 'open'];
  useEffect(() => { if (openId) previewRef.current?.focus(); }, [openId]);

  const nameCell = (item) => (
    <span className="flex min-w-0 flex-col">
      <b className="font-semibold text-admin-ink [overflow-wrap:anywhere]">{typeName(item)}</b>
      {rowNote(item, days) ? <span className="text-admin-sm text-admin-ink-secondary">{rowNote(item, days)}</span> : null}
    </span>
  );
  const alsoText = ({ opens }) => {
    const names = pagesFor(opens, features).filter(({ open }) => open).map(({ name }) => name.toLowerCase());
    return names.length ? sentenceStart(listed(names)) : 'Nothing';
  };
  return (
    <>
      {features.autoApproveTicketHolders ? null : (
        <div className="mb-sm">
          <Notice tone="caution" message="Staff approve each ticket holder on this site, and an approval by staff opens the whole event, whatever the ticket says. The list shows what each ticket opens when Automatic ticket approval is on. An Owner can turn it on in Features." />
        </div>
      )}
      {empty.length ? (
        <div className="mb-sm">
          <Notice tone="caution" message={`${empty.length === 1 ? `1 kind of ticket ${opens[0]} nothing` : `${empty.length} kinds of ticket ${opens[1]} nothing`}: ${listed(empty)}. Contact support.`} />
        </div>
      ) : null}
      <ul className="admin-prose mb-sm list-disc ps-md text-admin-sm text-admin-ink-secondary">
        <li>A person with two tickets can use everything that either ticket opens.</li>
        {reviewsFree(provider, features)
          ? <li>A free or complimentary Stripe ticket opens nothing until staff approve its holder. That approval opens the whole event.</li> : null}
        <li>
          Speakers, your team, and people whom staff approved can use the whole event, whatever their ticket says.
          {staffApproved ? ` Staff approved ${staffApproved === 1 ? '1 person' : `${staffApproved} people`} so far.` : ''}
        </li>
      </ul>
      <RecordList
        name="What each ticket opens"
        noun={{ one: 'kind of ticket', other: 'kinds of ticket' }}
        items={types}
        getKey={({ id }) => id}
        itemName={typeName}
        describe={() => (types.length === 1 ? '1 kind of ticket. Select it to see what its holder sees.' : `${types.length} kinds of ticket. Select one to see what its holder sees.`)}
        onOpen={({ id }) => { setOpenId(id); if (id === openId) previewRef.current?.focus(); }}
        openKey={openId}
        columns={[
          { id: 'name', header: 'Ticket', cell: nameCell },
          { id: 'tickets', header: 'Valid tickets', cell: ({ tickets }) => <span className="font-admin-data tabular-nums">{tickets}</span> },
          ...(usesSessions ? [{ id: 'sessions', header: 'Sessions', cell: (item) => (staffDecide(item) ? AFTER_REVIEW : sessionsText(item, sessions, days)) }] : []),
          { id: 'also', header: 'Also opens', cell: (item) => (staffDecide(item) ? AFTER_REVIEW : alsoText(item)) },
        ]}
        card={(item) => (
          <span className="flex min-w-0 flex-col gap-3xs">
            {nameCell(item)}
            {staffDecide(item) ? <span className="text-admin-sm text-admin-ink">{AFTER_REVIEW}</span> : <>
              {usesSessions ? <span className="text-admin-sm text-admin-ink">Sessions: {sessionsText(item, sessions, days)}</span> : null}
              <span className="text-admin-sm text-admin-ink">Also opens: {alsoText(item)}</span>
            </>}
            <span className="text-admin-sm text-admin-ink-secondary">{item.tickets === 1 ? '1 valid ticket' : `${item.tickets} valid tickets`}</span>
          </span>
        )}
        empty={<p className="text-admin-base text-admin-ink">No valid tickets yet.</p>}
      />
      {row ? <HolderPreview key={row.id} row={row} afterReview={staffDecide(row)} sessions={sessions} eventConfig={eventConfig} features={features} headingRef={previewRef} /> : null}
    </>
  );
}

export default function TicketAccessPanel({ call, provider, refreshToken }) {
  const { eventConfig, features } = useEventConfig();
  const [access, setAccess] = useState(null);
  const [error, setError] = useState(null);
  const request = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    setError(null);
    try {
      const result = await call('getTicketAccess', {});
      if (request.current === id) setAccess(result);
    } catch (err) {
      if (request.current !== id) return;
      setAccess(null); // An old answer would read as the present one.
      setError(plannerMessage(err?.message ?? 'What each ticket opens could not be loaded.'));
    }
  }, [call]);
  useEffect(() => { load(); }, [load, refreshToken]);

  const [tone, message] = NOTICES[access?.state] ?? [];
  return (
    <Panel title="What each ticket opens" description={access && access.state !== 'unreadable' ? leadText(access.state, provider, features) : null}>
      {error ? (
        <div className="flex flex-col items-start gap-xs">
          <Notice tone="error" message={error} />
          <button type="button" className={secondaryButtonClass} onClick={load}>Try again</button>
        </div>
      ) : null}
      {!access && !error ? <AdminLoadingState label="Loading what each ticket opens…" onRetry={load} /> : null}
      {message ? <div className="mb-sm"><Notice tone={tone} message={message} /></div> : null}
      {access && !['off', 'unreadable'].includes(access.state) ? <AccessList access={access} provider={provider} eventConfig={eventConfig} features={features} /> : null}
    </Panel>
  );
}

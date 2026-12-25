import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const site = vi.hoisted(() => ({ features: null }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features: site.features, eventConfig: { name: 'Synthetic event', timezone: 'America/New_York',
    days: [{ id: 'fri', label: 'Friday', date: '2027-05-14' }, { id: 'sat', label: 'Saturday', date: '2027-05-15' }] } }),
}));

import TicketAccessPanel from './TicketAccessPanel.jsx';

const SESSIONS = [
  { id: 'keynote', title: 'Keynote', dayId: 'fri', startTime: '09:00' },
  { id: 'panel', title: 'Panel', dayId: 'sat', startTime: '10:00' },
  { id: 'workshop', title: 'Records workshop', dayId: 'sat', startTime: '11:00' },
];
const CLOSED = { inLimits: true, allSessions: false, dayIds: [], sessionIds: [], hiddenSessions: 0, interactions: false, directory: false, attendeeUpdates: false };
const type = (id, name, opens, fields = {}) => ({ id, name, typeId: id, imported: false, otherEvent: false, soldForDays: null, tickets: 2, opens: { ...CLOSED, ...opens }, ...fields });
const ACCESS = { state: 'on', sessions: SESSIONS, staffApproved: 3, types: [
  type('full', 'Full pass', { allSessions: true, sessionIds: ['keynote', 'panel', 'workshop'], interactions: true, directory: true, attendeeUpdates: true }),
  type('friday', 'Friday pass', { dayIds: ['fri'], sessionIds: ['keynote'], attendeeUpdates: true }, { tickets: 1 }),
  type('mixed', 'Friday and workshop', { dayIds: ['fri'], sessionIds: ['keynote', 'workshop'] }),
  type('sold', 'Full pass', { dayIds: ['sat'], sessionIds: ['panel', 'workshop'] }, { soldForDays: ['sat'], imported: true }),
  type('gone', 'Old day', {}, { soldForDays: ['thu'] }),
  type('unknown', 'Press pass', { inLimits: false }),
  type('other', 'Last year', { inLimits: false }, { otherEvent: true }),
  type('none', null, { inLimits: false }, { typeId: null }),
] };

const show = (answer, provider = 'manual') => {
  const call = vi.fn(async () => { if (answer instanceof Error) throw answer; return answer; });
  const panel = (refreshToken) => <TicketAccessPanel call={call} provider={provider} refreshToken={refreshToken} />;
  const view = render(panel('first'));
  return { call, ...view, refresh: () => view.rerender(panel('second')) };
};
const rowTexts = async () => (await within(await screen.findByRole('table')).findAllByRole('row')).slice(1)
  .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));

describe('TicketAccessPanel', () => {
  beforeEach(() => { site.features = { autoApproveTicketHolders: true, schedule: true, sessionBookmarks: true, attendeeDirectory: true, liveUpdates: true, socialFeed: true, sessionReactions: true }; });

  it('says each kind of ticket in words', async () => {
    show(ACCESS);
    expect(await rowTexts()).toEqual([
      ['Full pass', '2', 'Every session', 'Attendee directory, live updates, attendee feed, and reactions'],
      ['Friday pass', '1', 'Every session on Friday, May 14', 'Live updates'],
      ['Friday and workshop', '2', 'Every session on Friday, May 14; Records workshop', 'Nothing'],
      ['Full passFrom an imported list, sold for Saturday, May 15', '2', 'Every session on Saturday, May 15', 'Nothing'],
      ['Old daySold for a day that is no longer in the event', '2', 'None', 'Nothing'],
      ['Press pass', '2', 'None: the limits do not name this ticket type', 'Nothing'],
      ['Last yearSold for another event', '2', 'None: these tickets are for another event', 'Nothing'],
      ['No ticket type', '2', 'None: this ticket type has no ID, so the limits cannot match it', 'Nothing'],
    ]);
    expect(screen.getByText(/Staff approved 3 people so far\./)).toBeInTheDocument();
  });

  it('names at the top each kind of ticket that opens nothing, but not another event’s', async () => {
    show(ACCESS);
    expect(await screen.findByText('3 kinds of ticket open nothing: Old day (sold for a day that is no longer in the event), Press pass, and No ticket type. Contact support.')).toBeInTheDocument();
  });

  it('counts two kinds with one name, and does not blame a ticket whose sessions are not published yet', async () => {
    site.features = { autoApproveTicketHolders: true, schedule: true, sessionBookmarks: true };
    show({ ...ACCESS, sessions: [], types: [
      type('site', 'Guest pass', { allSessions: true }), type('list', 'Guest pass', { inLimits: false }, { imported: true }),
      type('list2', 'Guest pass', { inLimits: false }, { imported: true, soldForDays: ['sat'] }),
      type('day', 'Friday pass', { dayIds: ['fri'] }), type('hidden', 'Workshop', { hiddenSessions: 1 }), type('more', 'Track', { hiddenSessions: 2 })] });
    expect(await screen.findByText('2 kinds of ticket open nothing: Guest pass (from an imported list) and Guest pass (from an imported list, sold for Saturday, May 15). Contact support.')).toBeInTheDocument();
    expect((await rowTexts()).slice(3).map((cells) => cells[2])).toEqual(['Every session on Friday, May 14', '1 session that is not published', '2 sessions that are not published']);
  });

  it('says what will open nothing while the first limits are on their way', async () => {
    show({ ...ACCESS, state: 'starting', types: [ACCESS.types.find(({ id }) => id === 'unknown')] });
    expect(await screen.findByText('1 kind of ticket will open nothing: Press pass. Contact support.')).toBeInTheDocument();
  });

  it('shows the free seats of a ticket type as staff review them, beside its paid seats', async () => {
    const friday = { dayIds: ['fri'], sessionIds: ['keynote'] };
    show({ ...ACCESS, types: [type('paid', 'Friday pass', friday), type('comp', 'Friday pass', friday, { afterReview: true, tickets: 1 }),
      type('free', 'Guest pass', { inLimits: false }, { afterReview: true, soldForDays: ['sat'] })] }, 'stripe');
    const reviewed = ['The whole event, after staff approve the holder', 'The whole event, after staff approve the holder'];
    expect(await rowTexts()).toEqual([['Friday pass', '2', 'Every session on Friday, May 14', 'Nothing'], ['Friday passFree', '1', ...reviewed],
      ['Guest passFree, sold for Saturday, May 15', '2', ...reviewed]]);
    expect(screen.queryByText(/kinds? of ticket opens? nothing/)).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: /^Friday pass ?Free$/ }));
    expect(screen.getByRole('region')).toHaveTextContent('Nothing until staff approve the holder of this free ticket. After that, the whole event.');
    expect(screen.getByRole('region')).not.toHaveTextContent('Keynote');
  });

  it('says one empty kind in the singular, and nothing when every kind opens something', async () => {
    const { unmount } = show({ ...ACCESS, types: ACCESS.types.filter(({ id }) => ['full', 'unknown'].includes(id)) });
    expect(await screen.findByText('1 kind of ticket opens nothing: Press pass. Contact support.')).toBeInTheDocument();
    unmount();
    show({ ...ACCESS, types: ACCESS.types.filter(({ id }) => ['full', 'other'].includes(id)) });
    await screen.findByRole('table');
    expect(screen.queryByText(/opens? nothing/)).not.toBeInTheDocument();
  });

  it('shows what a holder sees, moves focus there, and says the result once for each day', async () => {
    show(ACCESS);
    fireEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Friday pass' }));
    const preview = screen.getByRole('region', { name: 'What a holder sees: Friday pass' });
    expect(within(preview).getByRole('heading', { level: 3 })).toHaveFocus();
    expect(preview).toHaveTextContent('Only public profiles.');
    expect(preview).toHaveTextContent('Updates for attendees, and updates for everyone.');
    expect(preview).toHaveTextContent('Your ticket does not include the attendee feed.');
    expect(preview).toHaveTextContent('The holder can save and write notes on the included sessions. Times are in ET. A holder who tries to save another session reads “Your ticket does not include this session.”');
    const days = () => screen.getAllByRole('heading', { level: 5 }).map((heading) => heading.textContent);
    const items = () => within(screen.getByRole('region')).getAllByRole('listitem').map((item) => item.textContent);
    expect(days()).toEqual(['Friday, May 14: 1 session, included', 'Saturday, May 15: none of 2 included']);
    expect(items()).toEqual(['9:00 AMKeynote', '10:00 AMPanel', '11:00 AMRecords workshop']);
    // The workshop is half of its day: the session left out has the label.
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Friday and workshop' }));
    expect(days()[1]).toBe('Saturday, May 15: 1 of 2 included');
    expect(items()).toEqual(['9:00 AMKeynote', '10:00 AMPanelNot included', '11:00 AMRecords workshop']);
    fireEvent.click(within(screen.getByRole('table')).getAllByRole('button', { name: /^Full pass/ })[0]);
    expect(days()[1]).toBe('Saturday, May 15: all 2 included');
    expect(screen.getByRole('region')).toHaveTextContent('The holder can save, write notes on, and react to the included sessions.');
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Press pass' }));
    expect(screen.getByRole('region')).not.toHaveTextContent('The holder can');
    fireEvent.click(within(screen.getByRole('table')).getAllByRole('button', { name: /^Full pass/ })[0]);
    expect(screen.getByRole('region')).not.toHaveTextContent('Your ticket does not include this session.');
  });

  it('labels the few included sessions of a day', async () => {
    show({ ...ACCESS, sessions: [...SESSIONS, { id: 'closing', title: 'Closing', dayId: 'sat', startTime: null }] });
    fireEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Friday and workshop' }));
    expect(within(screen.getByRole('region')).getAllByRole('listitem').map((item) => item.textContent).slice(1))
      .toEqual(['10:00 AMPanel', '11:00 AMRecords workshopIncluded', 'Closing']);
  });

  it('leaves out attendee pages that this site does not have', async () => {
    // The feed also needs the directory.
    site.features = { autoApproveTicketHolders: true, schedule: true, liveUpdates: true, socialFeed: true };
    show(ACCESS);
    expect((await rowTexts())[0]).toEqual(['Full pass', '2', 'Live updates']);
    expect(screen.getByText(/^Everyone can read/)).toHaveTextContent('A ticket decides which attendee pages open.');
    fireEvent.click(within(screen.getByRole('table')).getAllByRole('button', { name: 'Full pass' })[0]);
    const preview = screen.getByRole('region', { name: /What a holder sees/ });
    expect(preview).not.toHaveTextContent('Attendee directory');
    expect(preview).not.toHaveTextContent('Attendee feed');
    expect(preview).not.toHaveTextContent('Sessions in this ticket');
  });

  it('gives two rows with one name previews with different names', async () => {
    show(ACCESS);
    fireEvent.click(within(await screen.findByRole('table')).getAllByRole('button', { name: /^Full pass/ })[1]);
    expect(screen.getByRole('region', { name: 'What a holder sees: Full pass From an imported list, sold for Saturday, May 15' })).toBeInTheDocument();
  });

  it('counts the named sessions of a long list, and marks a cancelled session', async () => {
    const sessions = [...SESSIONS, ...['A', 'B', 'C'].map((title) => ({ id: title, title, dayId: 'sat', startTime: '15:00', cancelled: title === 'B' }))];
    const sessionIds = ['workshop', 'A', 'B', 'C'];
    show({ ...ACCESS, sessions, types: [type('track', 'Track', { sessionIds }), type('both', 'Track and Friday', { dayIds: ['fri'], sessionIds: ['keynote', ...sessionIds] })] });
    expect((await rowTexts()).map((cells) => cells[2])).toEqual(['4 sessions', 'Every session on Friday, May 14; 4 other sessions']);
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Track' }));
    expect(within(screen.getByRole('region')).getAllByRole('listitem').find((item) => /3:00 PMB/.test(item.textContent))).toHaveTextContent('Cancelled');
  });

  it('counts reactions only when the ticket includes a session', async () => {
    show({ ...ACCESS, types: [type('feed', 'Feed only', { interactions: true })] });
    expect((await rowTexts())[0][3]).toBe('Attendee feed');
  });

  const OFF = { state: 'off', types: [], sessions: [], staffApproved: 0 };
  it.each([
    ['a site that approves ticket holders by itself', {}, 'manual',
      'Every valid ticket opens the whole event: its holder can save, write notes on, and react to every session, see the attendee directory, post in the attendee feed, and read updates for attendees.'],
    ['a site where staff approve every holder', { autoApproveTicketHolders: false }, 'stripe', 'Every valid ticket opens the whole event after staff approve its holder: its holder can'],
    ['a Stripe site where staff review free tickets', {}, 'stripe', 'A free or complimentary Stripe ticket does so after staff approve its holder.'],
    ['a site without a public schedule', { schedule: false }, 'manual', 'opens the whole event: its holder can see the attendee directory, post in the attendee feed, and read updates for attendees.'],
    ['a site with two features', { sessionReactions: false, sessionBookmarks: true, attendeeDirectory: false, socialFeed: true }, 'manual',
      'its holder can save and write notes on every session and read updates for attendees.'],
  ])('without limits, says what a ticket opens on %s', async (_name, features, provider, words) => {
    Object.assign(site.features, features);
    show(OFF, provider);
    expect(await screen.findByText(/^Every valid ticket opens the whole event/)).toHaveTextContent(words);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('says when an approval by staff keeps the limits from working', async () => {
    const words = /^Staff approve each ticket holder on this site.*An Owner can turn it on in Features/;
    const free = /^A free or complimentary Stripe ticket opens nothing until staff approve its holder/;
    const { unmount } = show(ACCESS, 'stripe');
    expect(await screen.findByText(free)).toBeInTheDocument();
    expect(screen.queryByText(words)).not.toBeInTheDocument();
    unmount();
    site.features.autoApproveFreeTickets = true;
    const open = show(ACCESS, 'stripe');
    await screen.findByRole('table');
    expect(screen.queryByText(free)).not.toBeInTheDocument();
    open.unmount();
    site.features.autoApproveTicketHolders = false;
    show(ACCESS, 'stripe');
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByText(free)).not.toBeInTheDocument();
    expect(screen.queryByText(/kinds of ticket open nothing/)).not.toBeInTheDocument();
  });

  it('reads again after a refresh and keeps the open preview on its own kind of ticket', async () => {
    const { call, refresh } = show(ACCESS);
    fireEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Friday pass' }));
    call.mockResolvedValueOnce({ ...ACCESS, types: [type('early', 'Early pass', { sessionIds: ['keynote'] }), ...ACCESS.types] });
    refresh();
    expect(await screen.findByRole('button', { name: 'Early pass' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'What a holder sees: Friday pass' })).toBeInTheDocument();
    expect(call).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['starting', /tickets work as before, without limits/, 1],
    ['changing', /everybody except speakers, your team, and people whom staff approved reads “Access updating/, 1],
    ['unreadable', /can refuse people with a valid ticket/, 0],
  ])('names the state %s', async (state, words, tables) => {
    show({ ...ACCESS, state });
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryAllByRole('table')).toHaveLength(tables);
  });

  it('keeps no old answer after a failed refresh', async () => {
    const { call, refresh } = show(ACCESS);
    await screen.findByRole('table');
    call.mockRejectedValueOnce(new Error('What each ticket opens could not be loaded. Try again.'));
    refresh();
    expect(await screen.findByText('What each ticket opens could not be loaded. Try again.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('keeps no wrong answer after a failed read and asks again', async () => {
    const { call } = show(new Error('What each ticket opens could not be loaded. Try again.'));
    expect(await screen.findByText('What each ticket opens could not be loaded. Try again.')).toBeInTheDocument();
    expect(screen.queryByText(/whole event/)).not.toBeInTheDocument();
    call.mockResolvedValueOnce(ACCESS);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('table')).toBeInTheDocument());
  });
});

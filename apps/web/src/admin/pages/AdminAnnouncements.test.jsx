import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteAdminWrite } from '../adminWriteClock.js';

let report;
let fail;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: vi.fn((_name, onNext, onError) => { report = onNext; fail = onError; return () => {}; }),
}));
const call = vi.fn();
vi.mock('../adminApi.js', () => ({ useAdminApi: () => call }));
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
// Banner times are on the event's clock. A zone that is not the runner's
// shows the saved instant does not depend on the device (#1637).
let eventConfig = { timezone: 'America/Chicago' };
let features = {};
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig, features }) }));
// The email composer has its own tests and its own endpoint calls.
vi.mock('../components/AnnouncementEmailComposer.jsx', () => ({
  default: () => (
    <>
      <h2>Write your email</h2>
      <label>Email draft<input defaultValue="" /></label>
    </>
  ),
}));

import AdminAnnouncements from './AdminAnnouncements.jsx';
import { LATE_AFTER } from '../../components/BusyLabel.jsx';

function renderPage() {
  return render(<MemoryRouter initialEntries={['/admin/announcements']}><AdminAnnouncements /></MemoryRouter>);
}

function enterWhen(label, date, time) {
  fireEvent.change(screen.getByLabelText(`${label} Date`), { target: { value: date } });
  fireEvent.change(screen.getByLabelText(`${label} Time`), { target: { value: time } });
}

function enterBanner() {
  const message = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(message, { target: { value: 'Use the east entrance.' } });
  enterWhen('Starts', '2026-10-02', '09:00');
  enterWhen('Ends', '2026-10-02', '11:00');
  return message;
}

describe('AdminAnnouncements', () => {
  beforeEach(() => {
    call.mockReset();
    eventConfig = { timezone: 'America/Chicago' };
    features = {};
  });
  afterEach(() => vi.useRealTimers());

  it('has an email tab on a site with small events only while the event email list is on', () => {
    features = { events: true };
    const { unmount } = renderPage();
    expect(screen.queryByRole('tab')).toBeNull();
    unmount();
    features = { events: true, eventEmails: true };
    renderPage();
    expect(screen.getByRole('tab', { name: 'Email' })).toBeInTheDocument();
    expect(screen.getByText('Choose a site banner or an email to your event email list.')).toBeInTheDocument();
  });

  it('says that the same banner is on the site already, and keeps the typed text', async () => {
    const words = 'A banner with this text is already on the site, or planned for the same time. Nothing was added. Edit that banner in the list to change it.';
    call.mockRejectedValueOnce(Object.assign(new Error(words), { status: 409, code: 'already-posted' }));
    renderPage();
    const message = enterBanner();
    fireEvent.submit(message.closest('form'));
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(message).toHaveValue('Use the east entrance.');
  });

  it('refreshes status at the start and end boundaries', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-02T13:00:00Z'));
    renderPage();
    act(() => report([{
      id: 'a1', message: 'Doors are open.', level: 'info',
      startsAt: new Date('2026-10-02T13:00:01Z'), endsAt: new Date('2026-10-02T13:00:02Z'),
      link: null,
    }]));

    expect(screen.getByText('Scheduled')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByText('Active')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByText('Ended')).toBeInTheDocument();
  });

  it('says the list has not caught up when it fails after a new announcement, until a server delivery carries it', async () => {
    const SERVER = { fromCache: false, hasPendingWrites: false };
    // The real endpoint call stamps the write clock (adminApi.js).
    call.mockImplementationOnce(async () => { noteAdminWrite(); return { id: 'a1' }; });
    renderPage();
    act(() => report([], SERVER));
    // A failure with the rows on screen and no change of ours shows nothing.
    act(() => fail(new Error('unavailable')));
    expect(screen.queryByText(/has not caught up/)).toBeNull();
    enterBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The list has not caught up with your change yet. Trying again…')).toBeInTheDocument();
    // A cached delivery without the change does not count, so a failure after it still says so.
    act(() => report([], { fromCache: true, hasPendingWrites: false }));
    act(() => fail(new Error('unavailable')));
    expect(screen.getByText('The list has not caught up with your change yet. Trying again…')).toBeInTheDocument();
    const created = { id: 'a1', message: 'Use the east entrance.', level: 'info', startsAt: new Date('2026-10-02T09:00'), endsAt: new Date('2026-10-02T11:00'), link: null };
    act(() => report([created], SERVER));
    act(() => fail(new Error('unavailable')));
    expect(screen.queryByText(/has not caught up/)).toBeNull();
  });

  it('focuses the end field for an invalid range, then saves the corrected banner', async () => {
    call.mockResolvedValueOnce({ id: 'a1' });
    renderPage();
    act(() => report([]));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Use the east entrance.' } });
    enterWhen('Starts', '2026-10-02', '09:00');
    fireEvent.change(screen.getByLabelText('Link (optional)'), { target: { value: 'https://example.org/details' } });
    fireEvent.change(screen.getByLabelText('Link text (optional)'), { target: { value: 'Read details' } });
    enterWhen('Ends', '2026-10-01', '11:00');
    const endTime = screen.getByLabelText('Ends Time');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(endTime).toHaveFocus();
    expect(endTime).toHaveAttribute('aria-invalid', 'true');
    expect(endTime).toHaveAccessibleDescription(/The end must be after the start/);
    expect(call).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Ends Date'), { target: { value: '2026-10-02' } });
    expect(endTime).not.toHaveAttribute('aria-invalid');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(async () => Promise.resolve());
    // 9:00 and 11:00 on the event's clock (Central Daylight Time, UTC-5), whatever the device's zone.
    expect(call).toHaveBeenCalledWith('saveAnnouncement', {
      announcement: {
        message: 'Use the east entrance.',
        level: 'info',
        startsAt: '2026-10-02T14:00:00.000Z',
        endsAt: '2026-10-02T16:00:00.000Z',
        link: { url: 'https://example.org/details', label: 'Read details' },
      },
    }, { alreadyDone: 'unconfirmed' });
  });

  it('refuses to save a banner without a start and focuses the start', () => {
    renderPage();
    act(() => report([]));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Use the east entrance.' } });
    enterWhen('Ends', '2026-10-02', '11:00');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Starts Date')).toHaveFocus();
    expect(screen.getByRole('group', { name: 'Starts' })).toHaveTextContent('Enter a date and a time.');
    expect(call).not.toHaveBeenCalled();
  });

  it('shows and loads banner times on the event clock, not the device clock', () => {
    eventConfig = { timezone: 'Asia/Tokyo' };
    renderPage();
    act(() => report([{
      id: 'a1', message: 'Doors open', level: 'info', link: null,
      startsAt: new Date('2026-10-02T00:30:00Z'), endsAt: new Date('2026-10-02T02:00:00Z'),
    }]));
    // 00:30 UTC is 9:30 AM in Tokyo (UTC+9).
    expect(screen.getByText('Oct 2, 2026, 9:30 AM – Oct 2, 2026, 11:00 AM')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Starts Date')).toHaveValue('2026-10-02');
    expect(screen.getByLabelText('Starts Time')).toHaveValue('09:30');
    expect(screen.getByLabelText('Ends Time')).toHaveValue('11:00');
    expect(screen.getByRole('group', { name: 'Starts' })).toHaveTextContent(/Event time zone: .*Japan/);
  });

  it('clears half-typed times when an edit is cancelled', () => {
    renderPage();
    act(() => report([{
      id: 'a1', message: 'Doors open', level: 'info', link: null,
      startsAt: new Date('2026-10-02T14:00:00Z'), endsAt: new Date('2026-10-02T16:00:00Z'),
    }]));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Starts Time'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Starts Date')).toHaveValue('');
    expect(screen.getByLabelText('Ends Date')).toHaveValue('');
  });

  it('loads an existing row for editing', () => {
    renderPage();
    act(() => report([{
      id: 'a1', message: 'Old message', level: 'urgent',
      startsAt: new Date('2026-10-02T13:00:00Z'), endsAt: new Date('2026-10-02T15:00:00Z'),
      link: null,
    }]));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Message')).toHaveValue('Old message');
    expect(screen.getByLabelText('Priority')).toHaveValue('urgent');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('links each field a refused save names, in one alert (issue 2551)', async () => {
    call.mockRejectedValueOnce(Object.assign(new Error('link.url: must be an absolute http or https URL; message: must contain text'), {
      status: 400, code: 'invalid-argument',
      fieldErrors: [{ field: 'link.url', message: 'Url: must be an absolute http or https URL' }, { field: 'message', message: 'Message: must contain text' }],
    }));
    renderPage();
    enterBanner();
    fireEvent.click(screen.getByRole('button', { name: /^(Save|Create|Post)/ }));
    const link = await screen.findByRole('button', { name: 'Link: must be an absolute http or https URL' });
    expect(screen.getByRole('button', { name: 'Message: must contain text' })).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    fireEvent.click(link);
    expect(screen.getByRole('textbox', { name: /^Link \(optional\)/ })).toHaveFocus();
  });

  it('sends the announcement as opened and keeps the typing when someone else changed it', async () => {
    call.mockRejectedValueOnce(Object.assign(new Error('Someone else changed this.'), {
      status: 409, code: 'edit-conflict', conflict: { fields: ['message'], updatedBy: null, updatedAt: null },
    }));
    renderPage();
    const row = { id: 'a1', message: 'Opened', level: 'info', startsAt: new Date('2026-10-02T13:00:00Z'), endsAt: new Date('2026-10-02T15:00:00Z'), link: null };
    act(() => report([row]));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    act(() => report([{ ...row, message: 'Theirs' }]));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(call.mock.calls[0][1].expected).toEqual({
      message: 'Opened', level: 'info', startsAt: '2026-10-02T13:00:00.000Z', endsAt: '2026-10-02T15:00:00.000Z', link: null,
    });
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(screen.getByLabelText('Message')).toHaveValue('Mine');
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Message')).toHaveValue('Theirs');
  });

  it('saves the retained draft under a new ID after the original was deleted', async () => {
    call.mockRejectedValueOnce(Object.assign(new Error('Someone deleted this.'), {
      status: 409, code: 'edit-conflict', conflict: { deleted: true },
    })).mockResolvedValueOnce({ id: 'replacement' });
    renderPage();
    act(() => report([{
      id: 'a1', message: 'Opened', level: 'urgent', link: null,
      startsAt: new Date('2026-10-02T13:00:00Z'), endsAt: new Date('2026-10-02T15:00:00Z'),
    }]));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const message = screen.getByLabelText('Message');
    fireEvent.change(message, { target: { value: 'Keep these updates.' } });
    act(() => report([]));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Someone deleted this while you were editing');
    expect(screen.queryByText('Reading their version…')).toBeNull();
    expect(message).toHaveValue('Keep these updates.');
    fireEvent.click(screen.getByRole('button', { name: 'Save as new announcement' }));
    expect(call.mock.calls[1]).toEqual(['saveAnnouncement', { announcement: call.mock.calls[0][1].announcement }, { alreadyDone: 'unconfirmed' }]);
    await waitFor(() => expect(message).toHaveValue(''));
  });

  it('keeps the draft and sends only one save while waiting for a late result', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let reply;
    call.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    renderPage();
    act(() => report([]));
    const message = enterBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(async () => vi.advanceTimersByTimeAsync(LATE_AFTER));

    expect(screen.getByText(/have not heard back about this save/i)).toBeVisible();
    const check = screen.getByRole('link', { name: /check saved changes/i });
    expect(check).toHaveAttribute('href', '/admin/announcements');
    expect(check).toHaveAttribute('target', '_blank');
    expect(message).toHaveValue('Use the east entrance.');
    fireEvent.submit(message.closest('form'));
    expect(call).toHaveBeenCalledTimes(1);

    await act(async () => reply({ id: 'a1' }));
    expect(screen.queryByText(/have not heard back about this save/i)).not.toBeInTheDocument();
    expect(message).toHaveValue('');
  });

  it('keeps a lost save reply unknown and blocks a repeat submission', async () => {
    call.mockRejectedValueOnce({ code: 'network', status: 0 });
    renderPage();
    act(() => report([]));
    const message = enterBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByText(/could not tell if this was saved/i);
    expect(message).toHaveValue('Use the east entrance.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.submit(message.closest('form'));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  });

  it('keeps an offline draft available to save after reconnecting', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      call.mockResolvedValueOnce({ id: 'a1' });
      renderPage();
      act(() => report([]));
      const message = enterBanner();
      const save = screen.getByRole('button', { name: 'Save' });
      fireEvent.click(save);
      expect(screen.getByText(/the save was held while you were offline/i)).toBeVisible();
      expect(call).not.toHaveBeenCalled();
      expect(message).toHaveValue('Use the east entrance.');

      online.mockReturnValue(true);
      fireEvent.click(save);
      await waitFor(() => expect(message).toHaveValue(''));
      expect(screen.queryByText(/the save was held while you were offline/i)).not.toBeInTheDocument();
      expect(call).toHaveBeenCalledTimes(1);
    } finally {
      online.mockRestore();
    }
  });

  it('keeps both drafts mounted while switching between site banners and email', () => {
    renderPage();
    act(() => report([]));
    const banners = screen.getByRole('tab', { name: 'Site banners' });
    const email = screen.getByRole('tab', { name: 'Email' });
    expect(banners).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('heading', { name: 'Write your email' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Use the east entrance.' } });

    fireEvent.click(email);
    expect(screen.getByRole('tabpanel', { name: 'Email' })).toBeVisible();
    expect(screen.getByLabelText('Message')).not.toBeVisible();
    fireEvent.change(screen.getByLabelText('Email draft'), { target: { value: 'Your event guide' } });
    fireEvent.click(banners);
    expect(screen.getByLabelText('Message')).toHaveValue('Use the east entrance.');
    fireEvent.click(email);
    expect(screen.getByLabelText('Email draft')).toHaveValue('Your event guide');
    expect(call).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Open email log' })).toHaveAttribute('href', '/admin/email-log');
  });

  it('supports arrow keys, Home and End with one channel tab in the tab order', () => {
    renderPage();
    const banners = screen.getByRole('tab', { name: 'Site banners' });
    const email = screen.getByRole('tab', { name: 'Email' });
    banners.focus();
    fireEvent.keyDown(banners, { key: 'ArrowRight' });
    expect(email).toHaveFocus();
    expect(email).toHaveAttribute('aria-selected', 'true');
    expect(email).toHaveAttribute('tabindex', '0');
    expect(banners).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(email, { key: 'ArrowRight' });
    expect(banners).toHaveFocus();
    fireEvent.keyDown(banners, { key: 'End' });
    expect(email).toHaveFocus();
    fireEvent.keyDown(email, { key: 'Home' });
    expect(banners).toHaveFocus();
    fireEvent.keyDown(banners, { key: 'ArrowLeft' });
    expect(email).toHaveFocus();
  });

  it('requires confirmation before deletion', async () => {
    call.mockResolvedValueOnce({ id: 'a1', deleted: true });
    renderPage();
    act(() => report([{ id: 'a1', message: 'Remove me', level: 'info' }]));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove this announcement' }));
    await act(async () => Promise.resolve());
    expect(call).toHaveBeenCalledWith('deleteAnnouncement', { id: 'a1', expected: expect.objectContaining({ message: 'Remove me' }) });
  });

  it('undoes an edited banner with the values the server stored', async () => {
    renderPage();
    const row = { id: 'a1', message: 'Before', level: 'info', startsAt: '2026-10-02T13:00:00.000Z', endsAt: '2026-10-02T15:00:00.000Z', link: null };
    const { id, ...replaced } = row;
    const saved = { ...replaced, message: 'After' };
    call.mockResolvedValue({ id, saved, replaced });
    act(() => report([row]));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText(/^Message/), { target: { value: 'After' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Undone. The announcement is back to how it was before your change.')).toBeInTheDocument();
    expect(call).toHaveBeenLastCalledWith('saveAnnouncement', { id, announcement: replaced, expected: saved, undo: true });
  });
});

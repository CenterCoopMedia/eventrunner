import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import AuthContext from '../../contexts/AuthContext.jsx';
import ProfileContext from '../../contexts/ProfileContext.jsx';
import { ToastProvider } from '../../contexts/ToastContext.jsx';
import SpeakerProfile from '../../pages/SpeakerProfile.jsx';

const listMaterials = vi.fn();
vi.mock('../../lib/speakerMaterialsApi.js', () => ({
  listSpeakerSessionMaterials: (...args) => listMaterials(...args),
}));

const { default: SpeakerActionItems } = await import('./SpeakerActionItems.jsx');

const speaker = {
  speakerId: 'rae', firstName: 'Rae', lastName: 'Okonkwo', bio: '', headshotPath: null,
};
const user = { uid: 'account-one' };
const scheduleData = [
  { id: 'one', title: 'Opening', visible: true, speakerIds: ['rae'] },
  { id: 'two', title: 'Closing', visible: true, speakerIds: ['rae'] },
  { id: 'foreign', title: 'Another session', visible: true, speakerIds: ['other'] },
  { id: 'hidden', title: 'Unpublished', visible: false, speakerIds: ['rae'] },
];

function checklist(overrides) {
  return (
    <SpeakerActionItems
      speaker={speaker}
      scheduleData={scheduleData}
      eventConfig={{}}
      user={user}
      refreshKey={0}
      {...overrides}
    />
  );
}

function view(overrides = {}) {
  return <MemoryRouter>{checklist(overrides)}</MemoryRouter>;
}

beforeEach(() => {
  listMaterials.mockReset().mockImplementation(({ sessionId }) =>
    Promise.resolve(sessionId === 'two' ? [{ reviewStatus: 'pending' }] : [{ reviewStatus: 'rejected' }]));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('speaker action items', () => {
  it('explains a pending check outside busy content without repeating its reads', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    listMaterials.mockReturnValue(pending);
    render(view());

    const status = screen.getByRole('status');
    expect(screen.getByText('Checking your next steps…')).toBeVisible();
    const region = screen.getByRole('region', { name: 'Speaker checklist' });
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(region).toHaveAttribute('aria-busy', 'true');
    // Every row is there before the answer, and none is marked for its materials.
    const rows = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(rows).toHaveLength(4);
    act(() => vi.advanceTimersByTime(999));
    expect(status).toBeEmptyDOMElement();
    act(() => vi.advanceTimersByTime(1));
    expect(status).toHaveTextContent('Checking your next steps…');
    act(() => vi.advanceTimersByTime(9000));
    expect(status).toHaveTextContent('This is taking longer than usual.');
    expect(screen.getByRole('progressbar', { name: /^This is taking longer than usual/ })).toBeVisible();
    act(() => vi.advanceTimersByTime(50000));
    expect(status).toHaveTextContent('We haven’t received a result after a minute.');
    expect(screen.queryByRole('button')).toBeNull();
    expect(listMaterials).toHaveBeenCalledTimes(2);

    await act(async () => finish([{ reviewStatus: 'approved' }]));
    expect(status).toHaveTextContent('Your next steps are ready.');
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(region).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByRole('progressbar', { name: '2 of 4 items complete' })).toBeInTheDocument();
  });

  it('shows a fast result immediately and starts a new clock for a different account', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    listMaterials.mockReturnValue(pending);
    const { rerender } = render(view());
    act(() => vi.advanceTimersByTime(300));
    await act(async () => finish([{ reviewStatus: 'approved' }]));
    expect(screen.queryByText('Checking your next steps…')).toBeNull();
    expect(screen.getByRole('progressbar', { name: '2 of 4 items complete' })).toBeInTheDocument();

    listMaterials.mockReturnValue(new Promise(() => {}));
    rerender(view({ user: { uid: 'account-two' } }));
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByRole('status')).toHaveTextContent('This is taking longer than usual.');
    rerender(view({ user: { uid: 'account-three' } }));
    const status = screen.getByRole('status');
    expect(screen.getByText('Checking your next steps…')).toBeVisible();
    expect(status).toBeEmptyDOMElement();
    // The marks of the last account are gone.
    expect(screen.getByRole('progressbar', { name: 'Checking your next steps…' })).toHaveAttribute('value', '0');
    act(() => vi.advanceTimersByTime(1000));
    expect(status).toHaveTextContent('Checking your next steps…');
  });

  it('checks only assigned visible sessions and links each actual gap to its fixer', async () => {
    render(view());

    expect(await screen.findByRole('progressbar', { name: '1 of 4 items complete' })).toHaveAttribute('max', '4');
    expect(listMaterials.mock.calls.map(([args]) => args.sessionId).sort()).toEqual(['one', 'two']);
    expect(screen.getByText('Add your biography')).toBeInTheDocument();
    expect(screen.getByText('Add your headshot')).toBeInTheDocument();
    expect(screen.getByText('Send materials for Opening')).toBeInTheDocument();
    expect(screen.getByText('Send materials for Closing')).toHaveTextContent('Send materials for Closing (done)');
    expect(screen.getAllByText('(done)', { exact: false, selector: '.sr-only' })).toHaveLength(1);
    expect(screen.queryByText('Another session')).toBeNull();
    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/speaker/profile/bio',
      '/speaker/profile/bio',
      '/speaker/dashboard?session=two&tab=materials#speaker-sessions-heading',
      '/speaker/dashboard?session=one&tab=materials#speaker-sessions-heading',
    ]);
  });

  it.each(['Add your biography', 'Add your headshot'])('opens the profile fields from "%s" without a save', async (item) => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true, json: async () => ({ speaker: { ...speaker, status: 'accepted' } }),
    });
    try {
      render(
        <AuthContext.Provider value={{ user: { ...user, getIdToken: async () => 'test-token' } }}>
          <ProfileContext.Provider value={{ profile: { speakerId: speaker.speakerId }, status: 'ready' }}>
            <ToastProvider>
              <MemoryRouter initialEntries={['/speaker/dashboard']}>
                <Routes>
                  <Route path="/speaker/dashboard" element={checklist({ scheduleData: [] })} />
                  <Route path="/speaker/profile/:stepSlug?" element={<SpeakerProfile />} />
                </Routes>
              </MemoryRouter>
            </ToastProvider>
          </ProfileContext.Provider>
        </AuthContext.Provider>,
      );

      fireEvent.click(await screen.findByRole('link', { name: `Open ${item}` }));
      expect(await screen.findByRole('heading', { level: 2, name: 'Bio and photo' })).toBeInTheDocument();
      expect(screen.getByLabelText('Biography')).toBeInTheDocument();
      expect(screen.getByLabelText(/^Upload a photo/)).toBeInTheDocument();
      expect(request).toHaveBeenCalledOnce();
      expect(request.mock.calls[0][0]).toMatch(/\/getOwnSpeakerProfile$/);
    } finally {
      request.mockRestore();
    }
  });

  it('marks every item when every requirement is met', async () => {
    listMaterials.mockResolvedValue([{ reviewStatus: 'approved' }]);
    render(view({ speaker: { ...speaker, bio: 'A biography.', headshotPath: 'speaker-photos/rae/photo.png' } }));

    expect(await screen.findByRole('progressbar', { name: '4 of 4 items complete' })).toHaveAttribute('value', '4');
    expect(screen.getAllByText('(done)', { exact: false, selector: '.sr-only' })).toHaveLength(4);
  });

  it('withholds a completion claim when materials fail to load, then retries', async () => {
    listMaterials.mockRejectedValueOnce(new Error('offline'));
    render(view());
    expect(await screen.findByRole('alert')).toHaveTextContent('Your materials could not be checked.');
    expect(screen.getByRole('progressbar', { name: /could not be checked/ })).toHaveAttribute('value', '0');
    expect(screen.queryByText(/items complete/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(listMaterials).toHaveBeenCalledTimes(4));
    expect(await screen.findByRole('progressbar', { name: '1 of 4 items complete' })).toBeInTheDocument();
  });

  it('refreshes the same session after a material submission', async () => {
    listMaterials.mockResolvedValueOnce([{ reviewStatus: 'rejected' }])
      .mockResolvedValueOnce([{ reviewStatus: 'pending' }]);
    const props = { scheduleData: scheduleData.slice(0, 1) };
    const { rerender } = render(view(props));
    expect(await screen.findByRole('progressbar', { name: '0 of 3 items complete' })).toBeInTheDocument();

    rerender(view({ ...props, refreshKey: 1 }));
    expect(await screen.findByRole('progressbar', { name: '1 of 3 items complete' })).toBeInTheDocument();
  });

  it('keeps the checklist visible when an unrelated schedule entry changes', async () => {
    const { rerender } = render(view());
    expect(await screen.findByRole('progressbar', { name: '1 of 4 items complete' })).toBeInTheDocument();
    expect(listMaterials).toHaveBeenCalledTimes(2);

    rerender(view({
      scheduleData: scheduleData.map((session) => (
        session.id === 'foreign' ? { ...session, title: 'Another updated session' } : session
      )),
    }));

    expect(screen.getByRole('progressbar', { name: '1 of 4 items complete' })).toBeInTheDocument();
    expect(listMaterials).toHaveBeenCalledTimes(2);
  });

  it('does not show the previous account result after a switch', async () => {
    const pending = {};
    pending.promise = new Promise((resolve) => { pending.resolve = resolve; });
    listMaterials.mockImplementationOnce(() => pending.promise);
    const { rerender } = render(view({ scheduleData: scheduleData.slice(0, 1) }));
    rerender(view({
      speaker: { ...speaker, speakerId: 'sam', firstName: 'Sam' },
      user: { uid: 'account-two' },
      scheduleData: [{ id: 'sam-session', title: 'Sam session', visible: true, speakerIds: ['sam'] }],
    }));
    pending.resolve([{ reviewStatus: 'approved' }]);
    expect(await screen.findByRole('progressbar', { name: '0 of 3 items complete' })).toBeInTheDocument();
    expect(screen.getByText('Send materials for Sam session')).toBeInTheDocument();
    expect(screen.queryByText('Send materials for Opening')).toBeNull();
  });
});

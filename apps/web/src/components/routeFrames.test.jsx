// Issue 1090: a route whose page draws its first wait in its own frame
// draws its chunk fallback in that frame, so the held-up figure does not
// jump when the page takes over. The whole app renders each route; the
// page module is held so the fallback can be read first.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { onAuthStateChanged } from 'firebase/auth';
import App from '../App.jsx';
import { activeWait, frameSignature } from '../test/frameSignature.js';
import { loadPageFrames } from '../lib/pageFrames.js';

const { gates, held } = vi.hoisted(() => {
  const make = () => { let open; const promise = new Promise((resolve) => { open = resolve; }); return { promise, open }; };
  const state = { make, current: {}, features: null };
  const hold = (name) => async (importOriginal) => {
    await (state.current[name] ??= make()).promise;
    return importOriginal();
  };
  return { gates: state, held: hold };
});
vi.mock('../pages/Login.jsx', held('Login'));
vi.mock('../pages/TicketClaim.jsx', held('TicketClaim'));
vi.mock('../pages/SpeakerAccept.jsx', held('SpeakerAccept'));
vi.mock('../pages/SpeakerDashboard.jsx', held('SpeakerDashboard'));
vi.mock('../pages/SessionPitch.jsx', held('SessionPitch'));
vi.mock('../pages/Tickets.jsx', held('Tickets'));
vi.mock('../pages/Attendees.jsx', held('Attendees'));
vi.mock('../pages/SharedSchedule.jsx', held('SharedSchedule'));
vi.mock('../pages/Updates.jsx', held('Updates'));
vi.mock('../pages/Sponsors.jsx', held('Sponsors'));
vi.mock('../pages/Dashboard.jsx', held('Dashboard'));
vi.mock('../pages/SessionDetail.jsx', held('SessionDetail'));
vi.mock('../pages/SponsorDetail.jsx', held('SponsorDetail'));
vi.mock('../pages/ContentPage.jsx', held('ContentPage'));
vi.mock('../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext) => {
    if (docId === 'event') onNext({ historicalDemo: false });
    if (docId === 'features' && gates.features) onNext(gates.features);
    return () => {};
  },
}));
// The call for sessions never answers, so the pitch page stays on its check.
vi.mock('../lib/pitchSource.js', () => ({ subscribePitchCall: () => () => {} }));

// A direct visit has the frames before its first render (main.jsx).
beforeAll(loadPageFrames);

let signIn;
beforeEach(() => {
  globalThis.fetch = vi.fn(() => new Promise(() => {}));
  // Sign-in answers only when a test signs in, so each page stays on its first wait.
  vi.mocked(onAuthStateChanged).mockImplementation((_auth, listener) => {
    signIn = () => listener({ uid: 'speaker-1', email: 'speaker@example.org', getIdToken: () => new Promise(() => {}) });
    return () => {};
  });
});
afterEach(() => {
  vi.mocked(onAuthStateChanged).mockReset();
  gates.features = null;
});

const ROUTES = [
  { path: '/signin', module: 'Login', fallback: 'Loading sign in…', page: 'Checking your sign-in…' },
  { path: '/ticket/claim?order=A-1', module: 'TicketClaim', fallback: 'Loading ticket claim…', page: 'Checking your sign-in…' },
  { path: '/speaker/accept?token=abc', module: 'SpeakerAccept', fallback: 'Loading speaker invitation…', page: 'Checking your invitation…' },
  { path: '/pitch', module: 'SessionPitch', fallback: 'Loading session pitch…', page: 'Checking submissions…' },
];

// The signature inside `main`: signing in changes the site header above it.
const withinMain = (container) => {
  const levels = frameSignature(container);
  return levels.slice(0, levels.findIndex((level) => level.node.startsWith('main.')));
};

describe('a route fallback in its page frame (issue 1090)', () => {
  it.each(ROUTES)('$path draws its fallback where the page draws its first wait', async ({ path, module, fallback, page }) => {
    gates.current[module] ??= gates.make();
    const { container } = render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
    await screen.findByText(fallback, {}, { timeout: 5000 });
    const before = frameSignature(container);
    await act(async () => { gates.current[module].open(); });
    await screen.findByText(page, {}, { timeout: 5000 });
    await waitFor(() => expect(screen.queryByText(fallback)).toBeNull());
    expect(frameSignature(container)).toEqual(before);
  });

  it('/speaker/dashboard keeps one frame from the auth check through the fallback to the page', async () => {
    // A signed-in route (routes.jsx) checks auth before the page, so its
    // first wait is the auth check, then the chunk fallback, then the page's.
    gates.current.SpeakerDashboard ??= gates.make();
    const { container } = render(<MemoryRouter initialEntries={['/speaker/dashboard']}><App /></MemoryRouter>);
    await screen.findByText('Checking your sign-in…', {}, { timeout: 4000 });
    const first = withinMain(container);
    expect(first.some((level) => level.node === 'div.mt-lg')).toBe(true);
    await act(async () => { signIn(); });
    await screen.findByText('Loading speaker dashboard…', {}, { timeout: 4000 });
    expect(withinMain(container)).toEqual(first);
    await act(async () => { gates.current.SpeakerDashboard.open(); });
    await screen.findByText('Loading your speaker dashboard…', {}, { timeout: 4000 });
    expect(withinMain(container)).toEqual(first);
  });

  // A signed-in route with a page shape draws the shape during the auth
  // check too, not a plain wait that the shape then replaces.
  it.each([
    { path: '/attendees', module: 'Attendees', fallback: 'Loading attendees…', heading: 'Attendees' },
    { path: '/schedule/user/u-1', module: 'SharedSchedule', fallback: 'Loading shared schedule…' },
  ])('$path keeps its shape from the auth check to the fallback', async ({ path, module, fallback, heading }) => {
    gates.features = { attendeeDirectory: true };
    gates.current[module] ??= gates.make();
    const { container } = render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
    // The wait's own boxes too: its shape and the rows it draws.
    const wait = () => {
      const node = activeWait(container);
      return { frame: withinMain(container), className: node.className, shape: node.dataset.loadingShape, rows: node.querySelectorAll('.loading-state__row').length };
    };
    await screen.findByText('Checking your sign-in…', {}, { timeout: 4000 });
    const first = wait();
    if (heading) expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    await act(async () => { signIn(); });
    await screen.findByText(fallback, {}, { timeout: 4000 });
    expect(activeWait(container)).toHaveTextContent(fallback);
    expect(wait()).toEqual(first);
  });

  // Issue 615: a route's first wait draws its page's title where the page
  // draws it. A public page's is its chunk fallback; a signed-in page's is
  // the auth check.
  it.each([
    { path: '/updates', module: 'Updates', wait: 'Loading updates…', heading: 'Updates' },
    { path: '/sponsors', module: 'Sponsors', wait: 'Loading sponsors…', heading: 'Partners' },
    // The test event's registration has ended, so the page is "Tickets".
    { path: '/tickets', module: 'Tickets', wait: 'Loading tickets…', heading: 'Tickets' },
    { path: '/dashboard', wait: 'Checking your sign-in…', heading: 'Dashboard' },
    { path: '/profile', wait: 'Checking your sign-in…', heading: 'Your profile' },
    { path: '/tickets/status', wait: 'Checking your sign-in…', heading: 'Order status' },
    { path: '/tickets/mine', wait: 'Checking your sign-in…', heading: 'Your tickets' },
    { path: '/profile/change-requests', wait: 'Checking your sign-in…', heading: 'Your change requests' },
    { path: '/speaker/profile', wait: 'Checking your sign-in…', heading: 'Your speaker profile' },
    { path: '/registration', wait: 'Checking your sign-in…', heading: 'Complete your registration' },
  ])('$path draws its title over its first wait', async ({ path, module, wait, heading }) => {
    if (module) gates.current[module] ??= gates.make();
    render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
    await screen.findByText(wait, {}, { timeout: 4000 });
    expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
  });

  it('/dashboard keeps one frame from the auth check through the fallback to its account wait', async () => {
    gates.current.Dashboard ??= gates.make();
    const { container } = render(<MemoryRouter initialEntries={['/dashboard']}><App /></MemoryRouter>);
    await screen.findByText('Checking your sign-in…', {}, { timeout: 4000 });
    const first = withinMain(container);
    await act(async () => { signIn(); });
    await screen.findByText('Loading dashboard…', {}, { timeout: 4000 });
    expect(withinMain(container)).toEqual(first);
    await act(async () => { gates.current.Dashboard.open(); });
    await screen.findByText('Loading your dashboard…', {}, { timeout: 4000 });
    expect(withinMain(container)).toEqual(first);
  });

  // With the page's feature off the page shows only its unavailable state,
  // so the wait draws none of the page's heading or sections.
  it.each([
    { path: '/updates', module: 'Updates', features: { updates: false }, wait: 'Loading updates…', heading: 'Updates' },
    { path: '/sponsors', module: 'Sponsors', features: { sponsors: false }, wait: 'Loading sponsors…', heading: 'Partners' },
  ])('$path waits plain with its feature off', async ({ path, module, features, wait, heading }) => {
    gates.features = features;
    gates.current[module] ??= gates.make();
    render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
    const label = await screen.findByText(wait, {}, { timeout: 4000 });
    expect(screen.queryByRole('heading', { level: 1, name: heading })).toBeNull();
    expect(label.closest('article')).toBeNull();
  });

  it('keeps the plain fallback at an address with no site page', async () => {
    render(<MemoryRouter initialEntries={['/no-such-page']}><App /></MemoryRouter>);
    const label = await screen.findByText('Loading page…', {}, { timeout: 4000 });
    expect(label.closest('article')).toBeNull();
    expect(label.closest('.loading-state')).toHaveClass('py-xl');
  });

  // A site style places a title by the classes around it. The wait has the
  // page's own, so the title stands still when the page takes over.
  it.each([
    { path: '/schedule/session-check-in', module: 'SessionDetail', wait: 'Loading session…' },
    { path: '/sponsors/org-nc-local', module: 'SponsorDetail', wait: 'Loading sponsor…' },
    { path: '/updates', module: 'Updates', wait: 'Loading updates…' },
    { path: '/travel', module: 'ContentPage', wait: 'Loading page…' },
  ])('$path keeps the classes around its title from the wait to the page', async ({ path, module, wait }) => {
    gates.features = { schedule: true, sponsors: true, updates: true };
    gates.current[module] ??= gates.make();
    const { container } = render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
    const around = () => {
      const classes = [];
      for (let node = screen.getByRole('main').querySelector('.text-h1, .title-fits-words').parentElement; node.tagName !== 'MAIN'; node = node.parentElement) classes.push(`${node.className} ${node.dataset.pageLook ?? ''}`);
      return classes;
    };
    await screen.findByText(wait, {}, { timeout: 4000 });
    const [before, fallback] = [around(), activeWait(container)];
    await act(async () => { gates.current[module].open(); });
    await waitFor(() => expect(fallback.isConnected).toBe(false), { timeout: 4000 });
    expect(around()).toEqual(before);
  });
});

// The Unpublished changes page (issue #196), in the real admin shell at
// its route, with the publish endpoint answered through a mocked fetch.
//
// The done line: saving raises the count, publishing clears it, a failed
// publish run still reads Failed, and the count mark and the page never
// disagree. The browser half of each clause is here; the E2E spec
// (e2e/cms-unpublished.spec.js) proves the same on the emulators.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

// A docket that does not own an editor yet gives its rows no link. The
// editors land one branch at a time, so the tests that need an unlinked row
// take one editor off the docket here rather than naming one that is absent.
const unowned = vi.hoisted(() => new Set());
const launch = vi.hoisted(() => ({ comingSoon: false, updatedAt: null }));
vi.mock('../../lib/launchSource.js', () => ({ snapshotComingSoon: () => false, useComingSoon: () => launch.comingSoon, useLaunchState: () => ({ ...launch }) }));
vi.mock('../AdminLayout.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sectionTier: (path) => ([...unowned].some((prefix) => path.startsWith(prefix)) ? null : actual.sectionTier(path)),
  };
});

const adminSubscriptions = new Map();
const adminFailures = new Map();
// A test adds a collection here to hold back its first (empty) delivery.
const heldCollections = new Set();
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    adminSubscriptions.set(name, onNext);
    adminFailures.set(name, onError);
    if (!heldCollections.has(name)) onNext([]);
    return () => adminSubscriptions.delete(name);
  },
}));
// The page's two seams: the dirty drafts per collection, and the two run
// reads. Callbacks are kept so each test delivers what a listener would.
const drafts = new Map();
const runs = { recent: null, failed: null, active: new Map(), lost: new Map(), unconfirmed: new Map() };
vi.mock('../pendingChangesSource.js', () => ({
  subscribeDirtyDrafts: (collection, onNext, onError) => {
    drafts.set(collection, { onNext, onError });
    return () => drafts.delete(collection);
  },
}));
vi.mock('../publishRunsSource.js', () => ({
  subscribePublishRun: (id, onNext, onLost, onUnconfirmed) => {
    runs.active.set(id, onNext);
    runs.lost.set(id, onLost);
    runs.unconfirmed.set(id, onUnconfirmed);
    return () => {
      runs.active.delete(id);
      runs.lost.delete(id);
    };
  },
  subscribeRecentPublishRuns: (count, onNext, onError) => {
    runs.recent = { count, onNext, onError };
    return () => {
      runs.recent = null;
    };
  },
  subscribeFailedPublishRuns: (count, onNext, onError) => {
    runs.failed = { count, onNext, onError };
    return () => {
      runs.failed = null;
    };
  },
}));
vi.mock('../../lib/configSource.js', () => ({ subscribeConfigDoc: () => () => {} }));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  onAuthStateChanged: (_auth, next) => {
    next({ uid: 'admin-1', email: 'admin@example.org', getIdToken: async () => 'id-token' });
    return () => {};
  },
  signInWithCustomToken: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
}));
// The tier probe: an operator may read admin_logs; staff is refused it.
let staff = false;
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ name })),
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn((ref) => ref),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn((ref) =>
    staff && ref?.name === 'admin_logs'
      ? Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }))
      : Promise.resolve({ docs: [], metadata: { fromCache: false } }),
  ),
}));

import App from '../../App.jsx';
import { placementWords } from '../components/BlockPlacement.jsx';
import { subscribePendingCounts } from '../pendingCountsSource.js';
import { unavailableButtonClass } from '../components/formControls.jsx';
import { markTourDone } from '../tourState.js';
import { waitForListener } from '../testListeners.js';

const ALL = ['cmsContent', 'cmsPages', 'cmsSchedule', 'cmsOrganizations', 'cmsUpdates', 'cmsTimeline', 'cmsEvents'];
let sendCounts;
let failCounts;
const countDoc = (values = {}) => Object.fromEntries(ALL.map((id) => [id, values[id] ?? 0]));

function ok(body) {
  return { ok: true, status: 200, json: async () => body };
}
function refused(status, body) {
  return { ok: false, status, json: async () => body };
}

async function renderAt(path) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
  }, { timeout: 10_000 });
  await screen.findByRole('heading', { level: 1, name: 'Unpublished changes' }, { timeout: 5000 });
  await waitFor(() => {
    for (const collection of ALL) expect(drafts.has(collection)).toBe(true);
    expect(runs.recent).not.toBeNull();
    expect(runs.failed).not.toBeNull();
    expect(adminSubscriptions.has('cmsPages')).toBe(true);
    expect(adminSubscriptions.has('cmsPages_drafts')).toBe(true);
  });
}

/** Deliver every collection's dirty drafts at once, as their listeners would. */
function pushDrafts(byCollection = {}) {
  act(() => {
    for (const collection of ALL) drafts.get(collection).onNext(byCollection[collection] ?? []);
  });
}

function pushRuns(recent = [], failed = []) {
  act(() => {
    runs.recent.onNext(recent);
    runs.failed.onNext(failed);
  });
}

async function pushPages() {
  await waitForListener(adminSubscriptions, 'cmsPages', 'cmsPages_drafts');
  act(() => {
    adminSubscriptions.get('cmsPages')([
      { id: 'home', label: 'Home', path: '/', visible: true, revision: 1, sections: [{ id: 'hero', label: 'Hero' }] },
    ]);
    adminSubscriptions.get('cmsPages_drafts')([]);
  });
}

const block = (field, extra = {}) => ({
  id: `hero__${field}`,
  section: 'hero',
  field,
  value: 'x',
  status: 'dirty',
  basedOnRevision: 1,
  updatedBy: 'admin@example.org',
  updatedAt: { toMillis: () => Date.UTC(2026, 8, 23, 18, 2) },
  ...extra,
});

const at = (ms) => ({ toMillis: () => ms });

function bodyOf(index) {
  return JSON.parse(fetch.mock.calls[index][1].body);
}

const main = () => screen.getByRole('main');
// The result line, and the words it shows (its box also holds a hidden
// reserve for the longest ending, #1866).
const resultLine = () => main().querySelector('.admin-action-feedback');
// What the shell's count line has said (it may render twice, bar and sheet).
const countSaid = () => [...document.querySelectorAll('span.sr-only[aria-live="polite"]')]
  .map((node) => node.textContent).filter((text) => /unpublished change/.test(text)).join(' | ');
const announced = () => document.querySelector('[data-announcer]')?.textContent ?? '';
// What the announcer regions a reader can hear hold now: attached, and not
// inside a closed dialog.
const heard = () => [...document.querySelectorAll('[data-announcer]')]
  .filter((node) => node.isConnected && !node.closest('dialog:not([open])'))
  .map((node) => node.textContent).filter(Boolean);
const resultText = () => resultLine()?.querySelector('.inline-grid > span')?.textContent ?? resultLine()?.textContent;
const figure = () => main().querySelector('p[data-pending-total]');

/** The count's three readings on this page: the figure, the rows, the panel buttons. */
function expectPageAgrees() {
  const rows = main().querySelectorAll('table tbody tr');
  if (rows.length === 0) {
    expect(figure()).toBeNull();
    expect(within(main()).getByRole('heading', { name: 'Nothing is waiting to be published' })).toBeInTheDocument();
    return 0;
  }
  const total = Number(figure().getAttribute('data-pending-total'));
  expect(total).toBe(rows.length);
  expect(figure().textContent).toMatch(new RegExp(`^${total} unpublished change`));
  for (const table of main().querySelectorAll('table')) {
    const count = table.querySelectorAll('tbody tr').length;
    const panel = table.closest('section');
    const button = within(panel).getByRole('button', { name: /^Publish \d+ / });
    expect(Number(button.textContent.match(/^Publish (\d+)/)[1])).toBe(count);
  }
  expect(within(main()).getByRole('button', { name: `Publish all (${total})` })).toBeInTheDocument();
  return total;
}

beforeEach(() => {
  vi.mocked(subscribePendingCounts).mockImplementation((_initialize, onNext, onError) => {
    sendCounts = onNext;
    failCounts = onError;
    onNext(countDoc());
    return () => { sendCounts = null; };
  });
  // The editor tour (issue #198) opens on a first visit and states the
  // record words this file reads; the account has already ended it.
  markTourDone('admin-1');
  unowned.clear();
  launch.comingSoon = false;
  launch.updatedAt = null;
  adminSubscriptions.clear();
  drafts.clear();
  runs.recent = null;
  runs.failed = null;
  runs.active.clear();
  // lib/announce.js appends its regions to the body, which outlives a test.
  document.querySelectorAll('[data-announcer]').forEach((node) => node.remove());
  runs.lost.clear();
  runs.unconfirmed.clear();
  staff = false;
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  heldCollections.clear();
});

describe('the Unpublished changes page', () => {
  it('waits for every collection, then says nothing is waiting', async () => {
    await renderAt('/admin/unpublished');
    expect(screen.getByText('Loading unpublished changes…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(screen.getByText('Loading recent publishes…', { selector: '.loading-status__label' })).toBeInTheDocument();
    act(() => {
      for (const collection of ALL.slice(0, -1)) drafts.get(collection).onNext([]);
    });
    expect(screen.getByText('Loading unpublished changes…', { selector: '.loading-status__label' })).toBeInTheDocument();
    act(() => drafts.get(ALL.at(-1)).onNext([]));
    expect(screen.queryByText('Loading unpublished changes…', { selector: '.loading-status__label' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Nothing is waiting to be published' })).toBeInTheDocument();
    expect(screen.getByText(/Edit your pages to add content or change what visitors see/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit pages' })).toHaveAttribute('href', '/admin/pages');
    // Publish all keeps its place, unavailable, so the header keeps its size.
    expect(screen.getByRole('button', { name: 'Publish all' })).toHaveAttribute('aria-disabled', 'true');
    pushRuns();
    expect(screen.getByText('No publish has run yet.')).toBeInTheDocument();
    // The docket names the page; the count mark stays empty on its own page.
    expect(screen.getByRole('link', { name: 'Unpublished changes' })).toHaveAttribute('aria-current', 'page');
    expect(runs.recent.count).toBe(10);
    expect(runs.failed.count).toBe(20);
  });

  it('names an untitled block by its type, with its page and section, every page that reuses it, or no page (issue 2022)', async () => {
    await renderAt('/admin/unpublished');
    const page = (id, label, sections) => ({ id, label, path: `/${id}`, visible: true, status: 'clean', sections });
    act(() => adminSubscriptions.get('cmsPages')([
      page('home', 'Home', [{ id: 'hero', label: 'Hero' }]),
      page('travel', 'Travel', [{ id: 'shared', label: 'Getting here' }]),
      page('faq', 'FAQ', [{ id: 'shared', label: 'Getting here' }]),
    ]));
    pushDrafts({ cmsContent: [
      block('banner', { value: undefined, blockType: 'banner' }),
      { ...block('reused', { value: undefined, blockType: 'image' }), id: 'shared__reused', section: 'shared' },
      { ...block('lost', { value: undefined, blockType: 'cta' }), id: 'gone__lost', section: 'gone' },
    ] });
    const list = within(screen.getByRole('region', { name: /^Content blocks with unpublished changes/ }));
    // The table row and the phone card both name it.
    expect(list.getAllByText('Home › Hero').length).toBeGreaterThan(0);
    // A reused block names every page, in the page list's order.
    expect(list.getAllByText(/^(FAQ|Travel) › Getting here; (FAQ|Travel) › Getting here$/).length).toBeGreaterThan(0);
    expect(list.getAllByText('Not on any page').length).toBeGreaterThan(0);
    expect(list.queryByText('Content block')).toBeNull();
    expect(list.getAllByRole('link', { name: 'Banner' })[0]).toHaveAttribute('href', expect.stringContaining('/admin/pages/home'));
  });

  it('shows the drafts while the pages load, without saying where blocks are (issue 2022)', async () => {
    heldCollections.add('cmsPages');
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsContent: [{ ...block('lost', { value: undefined, blockType: 'image' }), id: 'gone__lost', section: 'gone' }] });
    const list = within(screen.getByRole('region', { name: /^Content blocks with unpublished changes/ }));
    expect(list.getAllByRole('link', { name: 'Image' }).length).toBeGreaterThan(0);
    expect(screen.queryByText('Not on any page')).toBeNull();
    act(() => adminSubscriptions.get('cmsPages')([]));
    expect(list.getAllByText('Not on any page').length).toBeGreaterThan(0);
  });

  it('says the page list failed instead of naming places from it (issue 2022)', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsContent: [{ ...block('lost', { value: undefined, blockType: 'cta' }), id: 'gone__lost', section: 'gone' }] });
    expect(screen.getAllByText('Not on any page').length).toBeGreaterThan(0);
    act(() => adminFailures.get('cmsPages')(new Error('offline')));
    expect(screen.queryByText('Not on any page')).toBeNull();
    expect(screen.getByText(/The page list could not be read/)).toBeInTheDocument();
  });

  it('says when a place is live only, in the draft only, or on every page (issue 2022)', () => {
    const at = { pageId: 'faq', page: 'FAQ', sectionId: 's', section: 'Getting here' };
    expect(placementWords([{ ...at, liveOnly: true }])).toBe('FAQ › Getting here (live; the page draft takes it off)');
    expect(placementWords([{ ...at, draftOnly: true }])).toBe('FAQ › Getting here (in the page draft; not live yet)');
    expect(placementWords([{ ...at, page: 'Home', section: 'Footer links', siteWide: true }])).toBe('Every page › Footer links');
    expect(placementWords([{ ...at, hidden: true }])).toBe('FAQ › Getting here (not shown to visitors)');
  });

  it('folds more than three places into a list (issue 2022)', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsContent: [{ ...block('reused', { value: undefined, blockType: 'image' }), id: 'shared__reused', section: 'shared' }] });
    const ids = ['a', 'b', 'c', 'd'];
    act(() => adminSubscriptions.get('cmsPages')(ids.map((id) => ({
      id, label: `Page ${id}`, path: `/${id}`, visible: true, status: 'clean', sections: [{ id: 'shared', label: 'Getting here' }],
    }))));
    const list = within(screen.getByRole('region', { name: /^Content blocks with unpublished changes/ }));
    const [summary] = list.getAllByText('On 4 pages');
    expect(summary.tagName).toBe('SUMMARY');
    const items = within(summary.closest('details')).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(ids.map((id) => `Page ${id} › Getting here`));
  });

  it('(a) raises the figure and adds the row when a block is saved', async () => {
    await renderAt('/admin/unpublished');
    await pushPages();
    pushDrafts();
    expectPageAgrees();
    act(() => drafts.get('cmsContent').onNext([block('subtitle')]));
    expect(figure()).toHaveAttribute('data-pending-total', '1');
    expect(figure()).toHaveTextContent('1 unpublished change: 1 content block.');
    const table = screen.getByRole('table', { name: 'Content blocks with unpublished changes, newest first' });
    const [row] = within(table).getAllByRole('row').slice(1);
    expect(within(row).getByRole('link', { name: 'x' })).toHaveAttribute(
      'href',
      '/admin/pages/home/sections/hero/blocks/subtitle',
    );
    expect(row).not.toHaveTextContent('hero__subtitle');
    expect(row).toHaveTextContent('Live with unpublished changes');
    expect(row).toHaveTextContent('admin@example.org');
    expect(within(row).getAllByRole('cell')).toHaveLength(4);
    expect(row).toHaveTextContent('Sep 23, 2026');
    expectPageAgrees();
  });

  it('asks before a publish emails the people signed up for an event, and sends the answer (issue 683)', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsEvents: [{ id: 'clinic', title: 'Clinic', status: 'dirty', basedOnRevision: 1 }] });
    const ask = { ok: false, status: 409, json: async () => ({ error: { code: 'signup-email-choice', message: 'Choose.', signups: [{ eventId: 'clinic', count: 3 }] } }) };
    fetch.mockResolvedValueOnce(ask);
    const button = screen.getByRole('button', { name: 'Publish 1 small event' });
    fireEvent.click(button);
    let dialog = await screen.findByRole('alertdialog', { name: 'People have signed up' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(resultText()).toBe('Nothing was published.'));
    fetch.mockResolvedValueOnce(ask).mockResolvedValueOnce(ok({ queueId: 'q1', status: 'done', results: { cmsEvents: { published: ['clinic'], skipped: [], chunksCommitted: 1 } } }));
    fireEvent.click(button);
    dialog = await screen.findByRole('alertdialog', { name: 'People have signed up' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(resultText()).toBe('Published.'));
    expect(bodyOf(2)).toEqual({ ...bodyOf(1), emailSignups: true });
  });

  it('(b) publishes one collection with its ids, and the list clears when the drafts go clean', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsContent: [block('subtitle')], cmsPages: [{ id: 'home', label: 'Home', status: 'dirty', basedOnRevision: null }] });
    fetch.mockResolvedValueOnce(ok({
      queueId: 'q1', status: 'done', results: { cmsContent: { published: ['hero__subtitle'], skipped: [], chunksCommitted: 1 } },
    }));
    const button = screen.getByRole('button', { name: 'Publish 1 content block' });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/cmsPublish$/);
    expect(bodyOf(0)).toEqual({
      collection: 'cmsContent', docIds: ['hero__subtitle'], requestId: expect.any(String),
      // The stamp of the draft shown (#1790): its updatedAt in milliseconds.
      reviewedAt: { cmsContent: { hero__subtitle: Date.UTC(2026, 8, 23, 18, 2) } },
    });
    // "Published." shows at once and is not said yet: the run's last count
    // has not arrived (#1866).
    await waitFor(() => expect(resultText()).toBe('Published.'));
    expect(resultLine()).not.toHaveAttribute('role');
    // The control is still here until the listener says the draft is clean.
    expect(document.activeElement).toBe(button);
    act(() => drafts.get('cmsContent').onNext([]));
    expect(screen.queryByRole('region', { name: /^Content blocks with/ })).toBeNull();
    expect(figure()).toHaveAttribute('data-pending-total', '1');
    expectPageAgrees();
    // The pressed control left with its panel; focus is on the result.
    const result = resultLine().parentElement;
    expect(document.activeElement).toBe(result);
    expect(result).toHaveAttribute('tabindex', '-1');
    // The done row brings the count the shell ends on; the line says what
    // remains, and focus says the finished line.
    act(() => sendCounts(countDoc({ cmsPages: 1 })));
    act(() => runs.active.get(bodyOf(0).requestId)({ status: 'done', progress: { cmsContent: { published: ['hero__subtitle'], skipped: [] } } }));
    expect(resultText()).toBe('Published. 1 unpublished change remains.');
    expect(document.activeElement).toBe(result);
    // Focus was already on the line, so a second focus would say nothing;
    // the announcer says the finished line.
    expect(announced()).toBe('Published. 1 unpublished change remains.');
  });

  describe("this tab's own publish speaks one line per chunk and one result (issue 1866)", () => {
    async function startPublish() {
      await renderAt('/admin/unpublished');
      act(() => sendCounts(countDoc({ cmsPages: 2 })));
      pushDrafts({ cmsPages: [{ id: 'home', status: 'dirty' }, { id: 'about', status: 'dirty' }] });
      let answer;
      fetch.mockImplementation((url) => (/cmsPublish$/.test(String(url))
        ? new Promise((resolve) => { answer = resolve; })
        : Promise.resolve(ok({}))));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Publish 2 pages' })); });
      const { requestId } = bodyOf(0);
      const row = (published, status = 'running') => ({
        id: requestId, status, plannedChunks: 2, request: { cmsPages: ['home', 'about'] },
        progress: { cmsPages: { published, skipped: [] } },
      });
      // What the count line said before the run (the change to 2 above).
      const said = countSaid();
      return { requestId, row, said, answer: (body) => act(async () => { answer(ok({ queueId: requestId, status: 'done', ...body })); }) };
    }

    it('keeps the count line quiet for a chunk, and says what remains once, with the result, when the last count comes after the answer', async () => {
      const run = await startPublish();
      act(() => runs.active.get(run.requestId)(run.row(['home'])));
      act(() => sendCounts(countDoc({ cmsPages: 1 })));
      expect(countSaid()).toBe(run.said);
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      expect(resultText()).toBe('Published.');
      // The last chunk's count arrives after the answer, then the done row.
      act(() => sendCounts(countDoc()));
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      expect(resultText()).toBe('Published. No unpublished changes.');
      expect(document.activeElement).toBe(resultLine().parentElement);
      // The result said the count: the count line says nothing new, and its
      // region is emptied (an emptied region is not read).
      expect(countSaid()).toBe('');
      // Released: a later change is said as usual.
      act(() => sendCounts(countDoc({ cmsPages: 1 })));
      expect(countSaid()).toBe('1 unpublished change.');
    });

    it('counts a draft another session added during the run in the result, said once', async () => {
      const run = await startPublish();
      act(() => sendCounts(countDoc({ cmsPages: 1 })));
      act(() => sendCounts(countDoc({ cmsPages: 1, cmsContent: 1 })));
      act(() => sendCounts(countDoc({ cmsContent: 1 })));
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      expect(resultText()).toBe('Published. 1 unpublished change remains.');
      // Said once, by the result; the count line's region is emptied.
      expect(countSaid()).toBe('');
    });

    it('says "Published." alone when the listener loses the server first, and lets the count line speak its next change', async () => {
      const run = await startPublish();
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      expect(resultText()).toBe('Published.');
      act(() => runs.lost.get(run.requestId)());
      expect(resultText()).toBe('Published.');
      expect(document.activeElement).toBe(resultLine().parentElement);
      expect(runs.active.size).toBe(0);
      act(() => sendCounts(countDoc()));
      expect(countSaid()).toBe('No unpublished changes.');
    });

    it('quiets the page list status during the run and gives it back after', async () => {
      const run = await startPublish();
      const listStatus = within(main()).getByRole('region', { name: /^Pages with unpublished changes/ }).querySelector('p[role="status"]');
      expect(listStatus).toHaveAttribute('aria-live', 'off');
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      expect(listStatus).not.toHaveAttribute('aria-live');
    });

    it('ends on "Published." when the run listener was offline from the start', async () => {
      const run = await startPublish();
      act(() => runs.unconfirmed.get(run.requestId)(true));
      act(() => sendCounts(countDoc()));
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      expect(resultText()).toBe('Published.');
      expect(runs.active.size).toBe(0);
      expect(countSaid()).toBe('No unpublished changes.');
    });

    it('leaves focus where the organizer moved it and says the finished line', async () => {
      const run = await startPublish();
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      const elsewhere = within(main()).getAllByRole('link')[0];
      elsewhere.focus();
      act(() => sendCounts(countDoc()));
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      expect(resultText()).toBe('Published. No unpublished changes.');
      expect(document.activeElement).toBe(elsewhere);
      expect(announced()).toBe('Published. No unpublished changes.');
    });

    it('says the finished line inside a dialog the organizer opened during the run', async () => {
      launch.comingSoon = true;
      const run = await startPublish();
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      fireEvent.click(within(main()).getByRole('button', { name: 'Open the site' }));
      const dialog = await screen.findByRole('dialog', { name: 'Open the site to visitors?' });
      // The dialog's region is there, empty, before the line arrives.
      const region = dialog.querySelector('[data-announcer]');
      expect(region).not.toBeNull();
      expect(region).toHaveTextContent('');
      act(() => sendCounts(countDoc()));
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      expect(region.textContent).toBe('Published. No unpublished changes.');
      expect(dialog.contains(document.activeElement)).toBe(true);
      const bodyRegion = [...document.querySelectorAll('[data-announcer]')].find((node) => node.parentElement === document.body);
      expect(bodyRegion?.textContent ?? '').toBe('');
    });

    it('leaves focus on a launch control the organizer pressed and cancelled during the run', async () => {
      launch.comingSoon = true;
      const run = await startPublish();
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      const launchButton = within(main()).getByRole('button', { name: 'Open the site' });
      launchButton.focus();
      fireEvent.click(launchButton);
      const dialog = await screen.findByRole('dialog', { name: 'Open the site to visitors?' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(launchButton);
      act(() => sendCounts(countDoc()));
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      expect(resultText()).toBe('Published. No unpublished changes.');
      expect(document.activeElement).toBe(launchButton);
      expect(announced()).toBe('Published. No unpublished changes.');
    });

    async function openLaunchDialog(run, launchAnswer) {
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      expect(resultText()).toBe('Published.');
      fetch.mockImplementation((url) => (/cmsSetSiteLaunch$/.test(String(url)) ? launchAnswer() : Promise.resolve(ok({}))));
      fireEvent.click(within(main()).getByRole('button', { name: 'Open the site' }));
      const dialog = await screen.findByRole('dialog', { name: 'Open the site to visitors?' });
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Open the site' })); });
      return dialog;
    }

    it('says "Published." on the page after a fast launch closes the dialog, and lets the count line say the count', async () => {
      launch.comingSoon = true;
      const run = await startPublish();
      await openLaunchDialog(run, () => Promise.resolve(ok({ comingSoon: false, changed: true })));
      expect(await within(main()).findByText('The site is open. Visitors now see the full site.')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
      // Said after the close, in a region the reader can hear.
      expect(heard()).toEqual(['Published.']);
      act(() => sendCounts(countDoc()));
      act(() => runs.active.get(run.requestId)?.(run.row(['home', 'about'], 'done')));
      // The run no longer completes a line; the count line says the count.
      expect(countSaid()).toBe('No unpublished changes.');
      expect(heard()).toEqual(['Published.']);
      expect(within(main()).queryByText(/^Published\. /)).toBeNull();
    });

    it('says the finished line in the dialog when the run settles while the launch call is pending', async () => {
      launch.comingSoon = true;
      const run = await startPublish();
      let answerLaunch;
      const dialog = await openLaunchDialog(run, () => new Promise((resolve) => { answerLaunch = resolve; }));
      // Nothing is said at confirm.
      expect(heard()).toEqual([]);
      act(() => sendCounts(countDoc()));
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      expect(dialog.hasAttribute('open')).toBe(true);
      expect(heard()).toEqual(['Published. No unpublished changes.']);
      expect(dialog.querySelector('[data-announcer]').textContent).toBe('Published. No unpublished changes.');
      expect(countSaid()).toBe('');
      await act(async () => { answerLaunch(ok({ comingSoon: false, changed: true })); });
      expect(await within(main()).findByText('The site is open. Visitors now see the full site.')).toBeInTheDocument();
      // The dialog's region left with the dialog, perhaps before it was
      // read, so the page's region says the line once more.
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(heard()).toEqual(['Published. No unpublished changes.']);
      expect(countSaid()).toBe('');
    });

    it('says the finished line in the dialog when the run settles after the launch failed', async () => {
      launch.comingSoon = true;
      const run = await startPublish();
      const dialog = await openLaunchDialog(run, () => Promise.resolve({
        ok: false, status: 403, json: async () => ({ error: { code: 'permission-denied', message: 'Admins only.' } }),
      }));
      expect(await within(dialog).findByText('The site could not be opened. Try again.')).toBeInTheDocument();
      expect(heard()).toEqual([]);
      act(() => sendCounts(countDoc()));
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      expect(dialog.hasAttribute('open')).toBe(true);
      expect(heard()).toEqual(['Published. No unpublished changes.']);
      expect(dialog.querySelector('[data-announcer]').textContent).toBe('Published. No unpublished changes.');
      expect(countSaid()).toBe('');
    });

    it('says the first "Published." before a second publish starts during the settle', async () => {
      const run = await startPublish();
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      expect(resultText()).toBe('Published.');
      act(() => drafts.get('cmsContent').onNext([block('subtitle')]));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Publish 1 content block' })); });
      expect(announced()).toBe('Published.');
      expect(fetch.mock.calls.filter(([url]) => /cmsPublish$/.test(String(url)))).toHaveLength(2);
    });

    it('says a count that returns to the total the region last held', async () => {
      const run = await startPublish();
      expect(run.said).toBe('2 unpublished changes.');
      act(() => sendCounts(countDoc()));
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      expect(resultText()).toBe('Published. No unpublished changes.');
      // The result line said the count, so the region is emptied, not left
      // holding "2 unpublished changes.".
      expect(countSaid()).toBe('');
      // Another session saves two drafts: the same words as before are said.
      act(() => sendCounts(countDoc({ cmsPages: 2 })));
      expect(countSaid()).toBe('2 unpublished changes.');
    });

    it('leaves the remaining count to the count line when the count listener is failing', async () => {
      const run = await startPublish();
      act(() => sendCounts(countDoc({ cmsPages: 1 })));
      act(() => failCounts(new Error('unavailable')));
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      act(() => runs.active.get(run.requestId)(run.row(['home', 'about'], 'done')));
      expect(resultText()).toBe('Published.');
      // The count it held is said at release, and the right one when it comes.
      expect(countSaid()).toBe('1 unpublished change.');
      act(() => sendCounts(countDoc()));
      expect(countSaid()).toBe('No unpublished changes.');
    });

    it('says a count that changed during the run when the listener loses the server', async () => {
      const run = await startPublish();
      act(() => runs.active.get(run.requestId)(run.row(['home'])));
      act(() => sendCounts(countDoc({ cmsPages: 1 })));
      expect(countSaid()).toBe(run.said);
      await run.answer({ results: { cmsPages: { published: ['home', 'about'], skipped: [] } } });
      act(() => runs.lost.get(run.requestId)());
      expect(resultText()).toBe('Published.');
      expect(countSaid()).toBe('1 unpublished change.');
    });

    it('lets the count line say the final count after a partial publish', async () => {
      const run = await startPublish();
      act(() => sendCounts(countDoc({ cmsPages: 1 })));
      await run.answer({ results: { cmsPages: { published: ['home'], skipped: [{ docId: 'about', reason: 'no-draft' }] } } });
      expect(resultText()).not.toMatch(/^Published\.$/);
      act(() => runs.active.get(run.requestId)(run.row(['home'], 'done')));
      expect(countSaid()).toBe('1 unpublished change.');
    });
  });

  it('moves focus to the result once it arrives when the panel left before the answer', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsPages: [{ id: 'home', label: 'Home', status: 'dirty', basedOnRevision: 1 }] });
    let answer;
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const button = screen.getByRole('button', { name: 'Publish 1 page' });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // The listener reports the publish before the endpoint answers.
    pushDrafts();
    expect(button.isConnected).toBe(false);
    await act(async () => {
      answer(ok({ queueId: 'q6', status: 'done', results: { cmsPages: { published: ['home'], skipped: [] } } }));
    });
    await waitFor(() => expect(resultText()).toBe('Published.'));
    await waitFor(() => expect(document.activeElement).toBe(resultLine().parentElement));
  });

  it('opens a coming-soon site only after the confirmation', async () => {
    launch.comingSoon = true;
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsPages: [{ id: 'home', title: 'Home', status: 'dirty' }] });
    fireEvent.click(within(main()).getByRole('button', { name: 'Open the site' }));
    const dialog = await screen.findByRole('dialog', { name: 'Open the site to visitors?' });
    expect(dialog).toHaveTextContent('One unpublished change stays hidden until you publish.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    fetch.mockResolvedValueOnce(ok({ comingSoon: false, changed: true, queueId: 'q-open' }));
    fireEvent.click(within(main()).getByRole('button', { name: 'Open the site' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Open the site' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(fetch.mock.calls[0][0]).toMatch(/\/cmsSetSiteLaunch$/);
    expect(bodyOf(0)).toEqual(expect.objectContaining({ comingSoon: false }));
    expect(await within(main()).findByText('The site is open. Visitors now see the full site.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sends the launch state the question was asked about, and shows the refusal when it changed since', async () => {
    launch.comingSoon = true;
    launch.updatedAt = 1000;
    await renderAt('/admin/unpublished');
    pushDrafts();
    fireEvent.click(await within(main()).findByRole('button', { name: 'Open the site' }));
    launch.updatedAt = 2000;
    const message = 'Someone changed this since you opened it, so nothing was changed. Visitors see the coming-soon page now. Go back, then try again.';
    fetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code: 'stale-confirmation', message } }) });
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open the site' }));
    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(bodyOf(0)).toEqual(expect.objectContaining({ comingSoon: false, expectedUpdatedAt: 1000 }));
  });

  it('puts the coming-soon page back only after the confirmation', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts();
    fetch.mockResolvedValueOnce(ok({ comingSoon: true, changed: true, queueId: 'q-close' }));
    fireEvent.click(await within(main()).findByRole('button', { name: 'Show the coming-soon page again' }));
    const dialog = await screen.findByRole('dialog', { name: 'Show the coming-soon page again?' });
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the coming-soon page' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(fetch.mock.calls[0][0]).toMatch(/\/cmsSetSiteLaunch$/);
    expect(bodyOf(0)).toEqual(expect.objectContaining({ comingSoon: true }));
    expect(await within(main()).findByText('Visitors now see the coming-soon page.')).toBeInTheDocument();
  });

  it('says the change may have gone through when no answer comes back', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts();
    // A lost reply is retried automatically with the same key; every try loses it.
    for (let i = 0; i < 4; i += 1) fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.click(await within(main()).findByRole('button', { name: 'Show the coming-soon page again' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Show the coming-soon page' }));
    expect(await within(main()).findByText(/may or may not have gone through/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(new Set(fetch.mock.calls.map((call) => call[1].headers['Idempotency-Key'])).size).toBe(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('The coming-soon page could not be put back. Try again.')).toBeNull();
  });

  it('keeps the dialog open with the reason when the change fails', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts();
    fetch.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: { code: 'permission-denied', message: 'Admins only.' } }) });
    fireEvent.click(await within(main()).findByRole('button', { name: 'Show the coming-soon page again' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the coming-soon page' }));
    expect(await within(dialog).findByText('The coming-soon page could not be put back. Try again.')).toBeInTheDocument();
  });

  it('publishes everything with { all: true } and reads the whole answer', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsContent: [block('subtitle'), block('title')], cmsSchedule: [{ id: 'opening', title: 'Opening', status: 'dirty' }] });
    fetch.mockResolvedValueOnce(ok({
      queueId: 'q2',
      status: 'done',
      results: {
        cmsContent: { published: ['hero__subtitle', 'hero__title'], skipped: [] },
        cmsSchedule: { published: ['opening'], skipped: [] },
      },
    }));
    const button = within(main()).getByRole('button', { name: 'Publish all (3)' });
    expect(button.className).toContain('bg-admin-action');
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // Every draft the page shows, with its stamp (#1790); a draft saved
    // since then is not published unseen.
    expect(bodyOf(0)).toEqual({
      all: true, requestId: expect.any(String),
      reviewedAt: {
        cmsContent: { hero__subtitle: Date.UTC(2026, 8, 23, 18, 2), hero__title: Date.UTC(2026, 8, 23, 18, 2) },
        cmsSchedule: { opening: null },
      },
    });
    await waitFor(() => expect(resultText()).toBe('Published.'));
    pushDrafts();
    // Publish all stays in place, unavailable with nothing left, so focus
    // stays on it and the result line shows beside it.
    expect(document.activeElement).toBe(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleName('Publish all');
  });

  it('labels committed counts, explains a stalled count, and resumes the same measured publish', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsContent: [block('subtitle')], cmsPages: [{ id: 'home', status: 'dirty' }] });
    pushRuns();
    let answer;
    fetch.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' })); });
    expect(screen.getByRole('button', { name: 'Publishing all changes…' })).toBeInTheDocument();
    const { requestId } = bodyOf(0);
    expect([...runs.active.keys()]).toEqual([requestId]);
    const row = {
      id: requestId,
      status: 'running',
      plannedChunks: 2,
      request: { cmsContent: ['hero__subtitle', 'hero__title'], cmsPages: ['home'] },
      progress: {},
    };
    act(() => runs.active.get(requestId)(row));
    act(() => vi.advanceTimersByTime(999));
    expect(screen.queryByRole('progressbar')).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    const bar = screen.getByRole('progressbar', { name: '0 of 3 changes published.' });
    const status = document.getElementById(bar.getAttribute('aria-labelledby')).closest('[role="status"]');
    expect(status).toHaveAttribute('aria-atomic', 'true');
    expect(bar.closest('[aria-live], [role="status"]')).toBeNull();
    expect(bar).toHaveAttribute('value', '0');
    expect(bar).toHaveAttribute('max', '3');

    const partial = {
      ...row,
      progress: { cmsContent: { published: ['hero__subtitle'], skipped: [{ docId: 'hero__title' }], chunksCommitted: 1 } },
    };
    act(() => runs.active.get(requestId)(partial));
    expect(bar).toHaveAccessibleName('1 of 3 changes published. 1 skipped.');
    expect(bar).toHaveAttribute('value', '1');
    act(() => vi.advanceTimersByTime(9999));
    expect(status).not.toHaveTextContent('The count has not changed');
    act(() => runs.active.get(requestId)({ ...partial }));
    act(() => vi.advanceTimersByTime(1));
    expect(status).toHaveTextContent('The count has not changed for ten seconds.');

    const failed = { ...partial, status: 'failed' };
    pushRuns([failed], [failed]);
    await act(async () => { answer(refused(500, { error: { code: 'publish-failed' }, queueId: requestId })); });
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText('1 of 3 changes published before the run stopped. 1 skipped.')).toBeInTheDocument();
    expect(runs.active.size).toBe(0);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Resume publish' })); });
    expect(bodyOf(1)).toEqual({ queueId: requestId });
    expect([...runs.active.keys()]).toEqual([requestId]);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole('progressbar', { name: '1 of 3 changes published. 1 skipped.' })).toHaveAttribute('value', '1');
    const results = {
      cmsContent: { published: ['hero__subtitle', 'hero__title'], skipped: [] },
      cmsPages: { published: ['home'], skipped: [] },
    };
    act(() => runs.active.get(requestId)({ ...row, status: 'done', progress: results }));
    expect(screen.getByRole('progressbar', { name: '3 of 3 changes published.' })).toHaveAttribute('value', '3');
    await act(async () => { answer(ok({ queueId: requestId, status: 'done', results })); });
    expect(screen.queryByRole('progressbar')).toBeNull();
    // The done row came before the answer, so the line is finished at once.
    expect(resultText()).toBe('Published. No unpublished changes.');
    expect(runs.active.size).toBe(0);
  });

  it('keeps small, fast, and no-op publishes free of a progress bar', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsPages: [{ id: 'home', status: 'dirty' }] });
    let answer;
    fetch.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Publish 1 page' })); });
    const { requestId } = bodyOf(0);
    act(() => runs.active.get(requestId)({ plannedChunks: 1, request: { cmsPages: ['home'] }, progress: {} }));
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText(/taking longer than usual/)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(50_000));
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText(/a minute has passed without a final result/i)).toBeInTheDocument();
    await act(async () => {
      answer(ok({ queueId: requestId, status: 'done', results: { cmsPages: { published: ['home'], skipped: [] } } }));
    });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Publish all (1)' })); });
    const fastId = bodyOf(1).requestId;
    expect(fastId).not.toBe(requestId);
    act(() => runs.active.get(fastId)({
      plannedChunks: 2, request: { cmsPages: ['home'], cmsContent: ['hero__title'] }, progress: {},
    }));
    act(() => vi.advanceTimersByTime(999));
    expect(screen.queryByRole('progressbar')).toBeNull();
    await act(async () => {
      answer(ok({ queueId: fastId, status: 'done', results: {
        cmsPages: { published: ['home'] }, cmsContent: { published: ['hero__title'] },
      } }));
    });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Publish all (1)' })); });
    expect(bodyOf(2).requestId).not.toBe(fastId);
    await act(async () => { answer(ok({ queueId: null, status: 'done', results: {} })); });
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText(/taking longer than usual|a minute has passed/i)).toBeNull();
    expect(runs.active.size).toBe(0);
  });

  it('(c) keeps a failed run listed as Failed with its error and one Resume, however many finished runs follow it', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts();
    const failed = {
      id: 'q-failed',
      status: 'failed',
      request: { cmsContent: ['a', 'b', 'c'] },
      progress: { cmsContent: { published: ['a'], skipped: [] } },
      requestedBy: 'staff@example.org',
      requestedAt: at(Date.UTC(2026, 8, 20, 12, 0)),
      error: 'Publish stranded: no progress for 90 minutes.',
      note: 'Checked by hand.',
    };
    pushRuns([failed], [failed]);
    expect(screen.getByRole('heading', { name: 'Recent publishes' }).closest('section')).toHaveTextContent(
      'Review recent publishes and resume any that stopped before they finished.',
    );
    const list = screen.getByRole('list', { name: 'Publish runs' });
    let row = list.querySelector('[data-run="q-failed"]');
    expect(within(row).getByText('Failed')).toBeInTheDocument();
    expect(row).toHaveTextContent('1 of 3 published before it stopped.');
    expect(row).toHaveTextContent('Some changes were not published. Resume to finish publishing them.');
    expect(row).not.toHaveTextContent('Checked by hand.');
    expect(row).toHaveTextContent('Resume publishes the latest saved changes that are still waiting.');
    expect(row).toHaveTextContent('staff@example.org');
    expect(within(list).getAllByRole('button')).toHaveLength(1);

    // Ten newer runs push it out of the recent read; the failed read keeps it.
    const done = Array.from({ length: 10 }, (_, index) => ({
      id: `q-done-${index}`,
      status: 'done',
      request: { cmsPages: ['home'] },
      progress: { cmsPages: { published: ['home'], skipped: [] } },
      requestedBy: 'admin@example.org',
      requestedAt: at(Date.UTC(2026, 8, 21, 12, index)),
    }));
    pushRuns(done.slice().reverse(), [failed]);
    const items = within(screen.getByRole('list', { name: 'Publish runs' })).getAllByRole('listitem');
    expect(items).toHaveLength(11);
    expect(items[0]).toHaveTextContent('Done');
    expect(items[0]).toHaveTextContent('1 of 1 published.');
    expect(items.at(-1).getAttribute('data-run')).toBe('q-failed');
    row = items.at(-1);
    expect(within(row).getByText('Failed')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Publish runs' })).getAllByRole('button')).toHaveLength(1);

    fetch.mockResolvedValueOnce(ok({
      queueId: 'q-failed', status: 'done', results: { cmsContent: { published: ['a', 'b', 'c'], skipped: [] } },
    }));
    fireEvent.click(within(row).getByRole('button', { name: 'Resume publish' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toEqual({ queueId: 'q-failed' });
    expect(await within(main()).findByText('Published.')).toBeInTheDocument();
  });

  it('(d) derives the page count from its rows and closes their listeners on other pages', async () => {
    await renderAt('/admin/unpublished');
    await pushPages();
    const snapshots = [
      {},
      { cmsContent: [block('subtitle')] },
      { cmsContent: [block('subtitle'), block('title')], cmsPages: [{ id: 'home', label: 'Home', status: 'dirty', basedOnRevision: 1 }] },
      {
        cmsContent: [block('title')],
        cmsPages: [{ id: 'home', label: 'Home', status: 'dirty', basedOnRevision: 1 }],
        cmsSchedule: [{ id: 's1', title: 'One', status: 'dirty' }, { id: 's2', title: 'Two', status: 'dirty' }],
        cmsTimeline: [{ id: 't1', status: 'dirty' }],
      },
    ];
    // A count-document delivery can arrive before the row snapshots. It
    // must not become the figure beside rows from a different delivery.
    act(() => sendCounts(countDoc({ cmsPages: 91 })));
    let total = 0;
    for (const snapshot of snapshots) {
      pushDrafts(snapshot);
      total = expectPageAgrees();
      expect(screen.queryByRole('link', { name: /^\d+ unpublished change/ })).toBeNull();
    }
    // One collection moves on its own: the page follows it at once.
    act(() => drafts.get('cmsSchedule').onNext([{ id: 's1', title: 'One', status: 'dirty' }]));
    total = expectPageAgrees();
    expect(total).toBe(4);

    // Other screens read only the count document for their count mark.
    fireEvent.click(screen.getByRole('link', { name: 'Pages' }));
    await screen.findByRole('heading', { level: 1, name: 'Pages' });
    await waitFor(() => expect(drafts.size).toBe(0));
    act(() => sendCounts(countDoc({ cmsContent: 1, cmsPages: 1, cmsSchedule: 1, cmsTimeline: 1 })));
    const count = screen.getByRole('link', { name: `${total} unpublished changes` });
    expect(count).toHaveAttribute('data-pending-total', String(total));
    fireEvent.click(count);
    await screen.findByRole('heading', { level: 1, name: 'Unpublished changes' });
    await waitFor(() => expect(drafts.size).toBe(ALL.length));
    expect(figure()).toBeNull();
    pushDrafts({ ...snapshots.at(-1), cmsSchedule: [{ id: 's1', title: 'One', status: 'dirty' }] });
    expect(figure()).toHaveAttribute('data-pending-total', String(total));
  });

  it('asks the server to recount once when the stored count stays apart from the rows', async () => {
    fetch.mockResolvedValue(ok({ ok: true }));
    await renderAt('/admin/unpublished');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => sendCounts(countDoc({ cmsContent: 1 })));
    pushDrafts();
    const recounts = () => fetch.mock.calls.filter(([url]) => /\/cmsEnsurePendingCounts$/.test(String(url)));
    // Two listeners that change together may deliver apart; wait it out.
    act(() => vi.advanceTimersByTime(2999));
    expect(recounts()).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(recounts()).toHaveLength(1);
    expect(JSON.parse(recounts()[0][1].body)).toEqual({ force: true });
    // The same disagreement is not retried while it stands.
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(recounts()).toHaveLength(1);
    // The recounted document agrees, so nothing more is asked.
    act(() => sendCounts(countDoc()));
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(recounts()).toHaveLength(1);
    // The same drift coming back later is repaired again.
    act(() => sendCounts(countDoc({ cmsContent: 1 })));
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(recounts()).toHaveLength(2);
  });

  it('holds every publish control while one call runs, and keeps focus on the pressed one', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsContent: [block('subtitle')], cmsPages: [{ id: 'home', label: 'Home', status: 'dirty' }] });
    let answer;
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const button = screen.getByRole('button', { name: 'Publish 1 page' });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(button).toHaveTextContent('Publishing the changes…');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    const all = within(main()).getByRole('button', { name: 'Publish all (2)' });
    expect(all).toHaveAttribute('aria-disabled', 'true');
    expect(all).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('button', { name: 'Publish 1 content block' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(all);
    fireEvent.click(button);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
    await act(async () => {
      answer(ok({ queueId: 'q3', status: 'done', results: { cmsPages: { published: ['home'], skipped: [] } } }));
    });
    await waitFor(() => expect(button).toHaveTextContent('Publish 1 page'));
    expect(button).not.toHaveAttribute('aria-busy');
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(document.activeElement).toBe(button);
  });

  it('states a part-way failure, a run still going, and a refusal in the server’s words', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsSchedule: [{ id: 'child', title: 'Child', status: 'dirty' }] });
    fetch.mockResolvedValueOnce(refused(500, {
      error: { code: 'publish-failed', message: 'Publish failed part-way. Re-run with { queueId } to resume.' },
      queueId: 'q4',
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish 1 session' }));
    const partWay = await within(main()).findByText(
      'Some changes were not published. Resume the failed publish under Recent publishes.',
    );
    expect(partWay).toHaveAttribute('role', 'alert');

    fetch.mockResolvedValueOnce(refused(409, {
      error: { code: 'already-running', message: 'That publish is still running. If it is stranded, it is marked failed within 90 minutes and can then be resumed.' },
    }));
    fireEvent.click(within(main()).getByRole('button', { name: 'Publish all (1)' }));
    expect(await within(main()).findByText(
      'These changes are still publishing. Wait for the publish to finish, then try again.',
    )).toBeInTheDocument();
    expect(within(main()).queryByText(/marked failed within 90 minutes/)).toBeNull();

    // A draft saved after the list showed it is not a run in progress (#1790).
    fetch.mockResolvedValueOnce(refused(409, {
      error: { code: 'stale-confirmation', message: 'A draft changed after this page showed it. Check the changes, then publish again.' },
    }));
    fireEvent.click(within(main()).getByRole('button', { name: 'Publish all (1)' }));
    expect(await within(main()).findByText(
      'A change was saved after this list showed it. Check the list, then publish again.',
    )).toBeInTheDocument();

    fetch.mockResolvedValueOnce(refused(400, {
      error: { code: 'invalid-argument', message: 'cmsSchedule/child names parent opening, which is not published.' },
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish 1 session' }));
    expect(await within(main()).findByText('The changes could not be published. Try again.')).toBeInTheDocument();
  });

  it('says which draft stops Publish all, and hides a diagnostic', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsContent: [block('subtitle')] });
    fetch.mockResolvedValueOnce(refused(400, { error: {
      code: 'bad-request',
      message: '“Spring social”: enter when the event starts; “Spring social”: choose a time zone',
    } }));
    fireEvent.click(within(main()).getByRole('button', { name: 'Publish all (1)' }));
    expect(await within(main()).findByText(
      'Not published yet. “Spring social”: enter when the event starts; “Spring social”: choose a time zone.',
    )).toBeInTheDocument();

    fetch.mockResolvedValueOnce(refused(400, { error: { code: 'bad-request', message: 'cmsSchedule/child: schemaVersion is missing' } }));
    fireEvent.click(within(main()).getByRole('button', { name: 'Publish all (1)' }));
    expect(await within(main()).findByText('The changes could not be published. Try again.')).toBeInTheDocument();
  });

  it('reads an answer that skipped a change as a problem, naming it', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsContent: [block('subtitle'), block('title')] });
    fetch.mockResolvedValueOnce(ok({
      queueId: 'q5',
      status: 'done',
      results: { cmsContent: { published: ['hero__subtitle'], skipped: [{ docId: 'hero__title', reason: 'conflict' }] } },
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish 2 content blocks' }));
    expect(await within(main()).findByText(
      'Published 1 of 2 content blocks. Not published: One item was edited while publishing, so its newer draft stayed unpublished.',
    )).toHaveAttribute('role', 'alert');
  });

  it('keeps the coming-soon editor link while the changes load and when they cannot be counted', async () => {
    await renderAt('/admin/unpublished');
    expect(within(main()).getByRole('link', { name: 'Edit the coming-soon page' })).toHaveAttribute('href', '/admin/coming-soon');
    act(() => drafts.get('cmsPages').onError(new Error('offline')));
    expect(within(main()).getByRole('link', { name: 'Edit the coming-soon page' })).toHaveAttribute('href', '/admin/coming-soon');
  });

  it('holds the header buttons unavailable while the changes load, so the header keeps its size', async () => {
    await renderAt('/admin/unpublished');
    const all = within(main()).getByRole('button', { name: 'Publish all' });
    const site = within(main()).getByRole('button', { name: /^(Open the site|Show the coming-soon page again)$/ });
    expect(all).toHaveAttribute('aria-disabled', 'true');
    expect(site).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(all);
    fireEvent.click(site);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    pushDrafts({ cmsPages: [{ id: 'home', status: 'dirty' }] });
    pushRuns();
    expect(within(main()).getByRole('button', { name: 'Publish all (1)' })).not.toHaveAttribute('aria-disabled');
  });

  it('keeps the rows and says so when the list cannot be refreshed; says so plainly before it has any', async () => {
    await renderAt('/admin/unpublished');
    act(() => drafts.get('cmsPages').onError(new Error('offline')));
    expect(within(main()).getByText('The changes could not be counted. Check your connection and try again.')).toHaveAttribute('role', 'alert');
    pushDrafts({ cmsPages: [{ id: 'home', label: 'Home', status: 'dirty' }] });
    expect(within(main()).queryByText('The changes could not be counted. Check your connection and try again.')).toBeNull();
    act(() => drafts.get('cmsPages').onError(new Error('offline again')));
    expect(within(main()).getByText(
      'This list is out of date. Check your connection, then try again.',
    )).toHaveAttribute('role', 'status');
    expect(screen.getByRole('table', { name: /^Pages with unpublished changes/ })).toBeInTheDocument();
    act(() => runs.recent.onError(new Error('offline')));
    expect(within(main()).getByText('Recent publishes could not be refreshed. Check your connection and try again.')).toBeInTheDocument();
  });

  it('holds the collection buttons while the list is stale, and keeps Publish all, which reads the current list', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({ cmsPages: [{ id: 'home', label: 'Home', status: 'dirty' }] });
    act(() => drafts.get('cmsPages').onError(new Error('offline')));
    // The row's id and stamp may no longer be the current ones.
    const stale = screen.getByRole('button', { name: 'Publish 1 page' });
    expect(stale).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(stale);
    expect(within(main()).getByText(
      'This list is out of date. Check your connection, then try again.',
    )).toHaveAttribute('role', 'status');
    const all = screen.getByRole('button', { name: 'Publish all (1)' });
    expect(all).not.toHaveAttribute('aria-disabled');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetch).not.toHaveBeenCalled();
    // The next delivery clears the error and frees the buttons.
    pushDrafts({ cmsPages: [{ id: 'home', label: 'Home', status: 'dirty' }] });
    expect(screen.getByRole('button', { name: 'Publish 1 page' })).not.toHaveAttribute('aria-disabled');
  });

  it('asks for Publish all past 2,000 changes in one collection', async () => {
    await renderAt('/admin/unpublished');
    pushDrafts({
      cmsSchedule: Array.from({ length: 2001 }, (_, index) => ({ id: `s-${String(index).padStart(4, '0')}`, status: 'dirty' })),
    });
    const table = screen.getByRole('table', { name: /^Sessions with unpublished changes/ });
    const panel = table.closest('section');
    // The control stays, unavailable, and says why: never a removed control.
    const button = within(panel).getByRole('button', { name: 'Publish 2001 sessions' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button.className).toContain(unavailableButtonClass);
    expect(button).toHaveAccessibleDescription('Use Publish all to publish more than 2,000 changes at once.');
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(fetch).not.toHaveBeenCalled();
    expect(button).not.toHaveAttribute('aria-busy');
    expect(within(main()).getByRole('button', { name: 'Publish all (2001)' })).not.toHaveAttribute('aria-disabled');
  }, 20_000);

  it('renders a hostile title as text, marks a hidden record, and links only where an editor exists', async () => {
    unowned.add('/admin/updates');
    await renderAt('/admin/unpublished');
    pushDrafts({
      cmsSchedule: [{ id: 's1', title: '<img src=x onerror="alert(1)">', status: 'dirty', visible: false }],
      cmsUpdates: [{ id: 'u1', title: 'An update', status: 'dirty' }],
    });
    const sessions = screen.getByRole('table', { name: /^Sessions with unpublished changes/ });
    expect(sessions.querySelector('img')).toBeNull();
    expect(within(sessions).getByRole('link', { name: '<img src=x onerror="alert(1)">' })).toHaveAttribute(
      'href',
      '/admin/sessions/s1',
    );
    expect(within(sessions).getByText('Hidden once published')).toBeInTheDocument();
    expect(within(sessions).getByText('Draft')).toBeInTheDocument();
    const updates = screen.getByRole('table', { name: /^Updates with unpublished changes/ });
    expect(within(updates).queryByRole('link')).toBeNull();
    expect(within(updates).getByText('An update')).toBeInTheDocument();
  });

  it('shows a long name in full, with or without an editor link', async () => {
    unowned.add('/admin/updates');
    await renderAt('/admin/unpublished');
    const long = `A long update title ${'that keeps going '.repeat(8)}until the end`;
    const session = `A long session title ${'that keeps going '.repeat(8)}until the end`;
    pushDrafts({
      cmsUpdates: [{ id: 'u-long', title: long, status: 'dirty' }],
      cmsSchedule: [{ id: 's-long', title: session, status: 'dirty' }],
    });
    // The docket does not own the updates editor here, so this row has no link.
    const updates = screen.getByRole('table', { name: /^Updates with unpublished changes/ });
    const [row] = within(updates).getAllByRole('row').slice(1);
    expect(within(row).queryByRole('link')).toBeNull();
    expect(within(row).getByText(long)).not.toHaveClass('sr-only');
    expect(within(row).queryByText(`${long.slice(0, 79)}…`)).toBeNull();
    // A linked row is named in full too.
    const sessions = screen.getByRole('table', { name: /^Sessions with unpublished changes/ });
    expect(within(sessions).getByRole('link', { name: session })).toHaveAttribute('href', '/admin/sessions/s-long');
  });

  it('opens for a staff account', async () => {
    staff = true;
    await renderAt('/admin/unpublished');
    expect(screen.queryByRole('heading', { name: 'This section needs operator access' })).toBeNull();
    pushDrafts({ cmsContent: [block('subtitle')] });
    expect(figure()).toHaveAttribute('data-pending-total', '1');
    expect(screen.queryByRole('link', { name: 'Branding' })).toBeNull();
  });
});

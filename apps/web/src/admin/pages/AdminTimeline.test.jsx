// The timeline list and editor (issue #194), rendered through the whole app
// at their real admin routes, with the endpoints behind fetch.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';

const adminSubscriptions = new Map();
const adminErrors = new Map();
// When true, the admin listeners attach but deliver nothing yet: the window
// in which a page is still loading.
let holdAdminCollections = false;
let useLiveConfig = false;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    adminSubscriptions.set(name, onNext);
    adminErrors.set(name, onError);
    if (!holdAdminCollections) onNext([]);
    return () => adminSubscriptions.delete(name);
  },
}));
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (name, receive) => {
    if (name === 'event' && useLiveConfig) receive({ historicalDemo: false });
    return () => {};
  },
}));
const contentSubscriptions = new Map();
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: (name, _readSource, onNext, onConfirmed) => {
    contentSubscriptions.set(name, { onNext, onConfirmed });
    return () => contentSubscriptions.delete(name);
  },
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
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(() => Promise.resolve({ docs: [], metadata: { fromCache: false } })),
}));

import * as contentCjs from '../../../../../functions/src/cms/content.cjs';
import { makeFakeDb } from '../../../../../functions/src/cms/firestoreFake.cjs';
import App from '../../App.jsx';
import { markTourDone } from '../tourState.js';
import { waitForListener } from '../testListeners.js';
import { noteAdminWrite } from '../adminWriteClock.js';

let currentPath = '';
function PathProbe() {
  currentPath = useLocation().pathname;
  return null;
}

function response(body) {
  return { ok: true, status: 200, json: async () => body };
}

function refusal(status, message, code = 'bad-request') {
  return { ok: false, status, json: async () => ({ error: { code, message } }) };
}

// An answer that does not say if the change was stored.
const LOST_ANSWER = { ok: false, status: 504, json: async () => ({}) };

function published(ids) {
  return response({ results: { cmsTimeline: { published: ids, skipped: [] } } });
}

async function renderAt(path) {
  render(
    <MemoryRouter
      initialEntries={[path]}
    >
      <App />
      <PathProbe />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
  }, { timeout: 10_000 });
}

async function pushTimeline(live, drafts) {
  await waitForListener(adminSubscriptions, 'cmsTimeline', 'cmsTimeline_drafts');
  act(() => {
    adminSubscriptions.get('cmsTimeline')(live);
    adminSubscriptions.get('cmsTimeline_drafts')(drafts);
  });
}

const endpointOf = (index) => String(fetch.mock.calls[index][0]).split('/').at(-1);
const bodyOf = (index) => JSON.parse(fetch.mock.calls[index][1].body);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const LIVE = [
  { id: 'edition-2025', year: 2025, title: 'Two workshop tracks', description: null, visible: true },
  { id: 'edition-2024', year: 2024, title: 'The first meeting', description: 'Teams met.', visible: true },
  { id: 'edition-2021', year: 2021, title: 'A hidden year', description: null, visible: false },
];
const DRAFTS = [
  { id: 'edition-2025', year: 2025, title: 'Two workshop tracks, edited', description: null, visible: true, status: 'dirty' },
  { id: 'edition-2024', year: 2024, title: 'The first meeting', description: 'Teams met.', visible: true, status: 'clean' },
  { id: 'edition-2019', year: 2019, title: 'A planning day', description: null, visible: true, status: 'dirty' },
];

async function openNewEntry() {
  await renderAt('/admin/timeline/new/entry');
  await screen.findByRole('heading', { level: 2, name: 'New entry' });
  await waitFor(() => expect(adminSubscriptions.has('cmsTimeline_drafts')).toBe(true));
}

function fillNewEntry({ year = '2023', title = 'A new edition' } = {}) {
  fireEvent.change(screen.getByLabelText('Year'), { target: { value: year } });
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: title } });
}

async function openEntry(id = 'edition-2024') {
  await renderAt(`/admin/timeline/${id}`);
  await waitFor(() => expect(adminSubscriptions.has('cmsTimeline_drafts')).toBe(true));
  await pushTimeline(LIVE, DRAFTS);
}

beforeEach(() => {
  // The editor tour (issue #198) opens on a first visit and states the
  // record words this file reads; the account has already ended it.
  markTourDone('admin-1');
  adminSubscriptions.clear();
  adminErrors.clear();
  contentSubscriptions.clear();
  holdAdminCollections = false;
  useLiveConfig = false;
  currentPath = '';
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('timeline editor server adoption', () => {
  it.each(['live', 'drafts'])('ignores cached revisions until both server answers arrive (%s first)', async (first) => {
    holdAdminCollections = true;
    await renderAt('/admin/timeline/edition-2025');
    await waitFor(() => expect(adminSubscriptions.has('cmsTimeline_drafts')).toBe(true));
    await waitForListener(adminSubscriptions, 'cmsTimeline');
    const nextLive = adminSubscriptions.get('cmsTimeline');
    await waitForListener(adminSubscriptions, 'cmsTimeline_drafts');
    const nextDrafts = adminSubscriptions.get('cmsTimeline_drafts');
    act(() => {
      nextLive(LIVE, { fromCache: true });
      nextDrafts([], { fromCache: true });
    });
    expect(screen.queryByLabelText('Title')).toBeNull();
    act(() => {
      if (first === 'live') nextLive(LIVE, { fromCache: false });
      else nextDrafts(DRAFTS, { fromCache: false });
    });
    expect(screen.queryByLabelText('Title')).toBeNull();
    act(() => {
      if (first === 'live') nextDrafts(DRAFTS, { fromCache: false });
      else nextLive(LIVE, { fromCache: false });
    });
    expect(await screen.findByLabelText('Title')).toHaveValue(DRAFTS[0].title);
    act(() => nextDrafts([], { fromCache: true }));
    expect(screen.getByLabelText('Title')).toHaveValue(DRAFTS[0].title);

    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toEqual({ collection: 'cmsTimeline', docId: 'edition-2025', fields: {} });
  });
});

describe('the timeline list', () => {
  it('says it is loading until both revisions have arrived', async () => {
    holdAdminCollections = true;
    await renderAt('/admin/timeline');
    // The lazy-route fallback has the same label as the data wait. The
    // Timeline listeners identify the mounted page whose readiness we test.
    await waitFor(() => {
      expect(adminSubscriptions.has('cmsTimeline')).toBe(true);
      expect(adminSubscriptions.has('cmsTimeline_drafts')).toBe(true);
    });
    expect(await screen.findByText('Loading timeline…', { selector: '.loading-status__label' })).toBeInTheDocument();
    await waitForListener(adminSubscriptions, 'cmsTimeline');
    act(() => adminSubscriptions.get('cmsTimeline')(LIVE, { fromCache: false }));
    expect(screen.getByText('Loading timeline…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'The first meeting', exact: true })).toBeNull();
    await waitForListener(adminSubscriptions, 'cmsTimeline_drafts');
    act(() => adminSubscriptions.get('cmsTimeline_drafts')(DRAFTS, { fromCache: false }));
    expect(screen.queryByText('Loading timeline…', { selector: '.loading-status__label' })).toBeNull();
    expect(screen.getByText('4 entries', { selector: 'span.tabular-nums' })).toBeInTheDocument();
  });

  it('offers the first entry when there is none', async () => {
    await renderAt('/admin/timeline');
    expect(await screen.findByRole('heading', { name: 'No timeline entries yet' })).toBeInTheDocument();
    expect(screen.getByText('An entry describes one past edition. To display published entries on a page, add a Timeline block in its content editor.')).toBeInTheDocument();
    const add = screen.getAllByRole('link', { name: 'Add an entry' });
    expect(add.length).toBeGreaterThan(0);
    for (const link of add) expect(link).toHaveAttribute('href', '/admin/timeline/new/entry');
    expect(screen.getByText('0 entries')).toBeInTheDocument();
  });

  it('warns when entries have no published placement and clears the warning once placed', async () => {
    await renderAt('/admin/timeline');
    await screen.findByRole('heading', { level: 1, name: 'Timeline' });
    await pushTimeline(LIVE, DRAFTS);
    const notice = () => screen.queryByText(/Published entries have no place to appear yet/);
    expect(notice()).toBeNull();
    const page = { id: 'archive', path: '/archive', visible: true, sections: [{ id: 'past-editions' }] };
    const block = { id: 'past-editions__timeline', section: 'past-editions', blockType: 'timeline' };
    const pageListener = contentSubscriptions.get('cmsPages');
    const blockListener = contentSubscriptions.get('cmsContent');
    act(() => {
      pageListener.onNext([page]);
      pageListener.onConfirmed(true);
      blockListener.onNext([{ ...block, visible: false }]);
    });
    expect(within(notice()).getByRole('link', { name: 'Pages' })).toHaveAttribute('href', '/admin/pages');
    act(() => blockListener.onNext([{ ...block, visible: true }]));
    expect(notice()).toBeNull();
    act(() => pageListener.onNext([{ ...page, visible: false }]));
    expect(notice()).toBeInTheDocument();
    act(() => pageListener.onNext([{ id: 'home', path: '/', visible: true, sections: [{ id: 'history' }] }]));
    expect(notice()).toBeNull();
  });

  it('lists the entries oldest first, each state in words, a hidden one never called Live', async () => {
    await renderAt('/admin/timeline');
    await screen.findByRole('heading', { level: 1, name: 'Timeline' });
    await pushTimeline(LIVE, DRAFTS);

    expect(screen.getByText('4 entries', { selector: 'span.tabular-nums' })).toBeInTheDocument();
    const table = screen.getByRole('table');
    const [, ...rows] = within(table).getAllByRole('row');
    const titles = rows.map((row) => within(row).getAllByRole('button')[0]);
    expect(titles.map((title) => title.textContent)).toEqual([
      'A planning day', 'A hidden year', 'The first meeting', 'Two workshop tracks, edited',
    ]);
    expect(within(rows[0]).getByText('2019')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Draft')).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/Live/)).toBeNull();
    expect(within(rows[1]).getByText('Hidden from site')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Live')).toBeInTheDocument();
    expect(within(rows[2]).queryByText('Hidden from site')).toBeNull();
    expect(within(rows[3]).getByText('Live with unpublished changes')).toBeInTheDocument();
    // A live entry with nothing waiting shows no badge.
    expect(rows[2].querySelector('.admin-status-badge')).toBeNull();
    // The row tint (draftRows.css, pinned in RecordList.test.jsx) keys on these states.
    expect(rows.map((row) => row.querySelector('[data-record-state]')?.dataset.recordState ?? null)).toEqual(['draft', 'live', null, 'dirty']);
    fireEvent.click(titles[2]);
    expect(screen.getByRole('dialog', { name: 'The first meeting' })).toBeInTheDocument();
  });

  it('publishes every entry that is not live, and only those', async () => {
    await renderAt('/admin/timeline');
    await screen.findByRole('heading', { level: 1, name: 'Timeline' });
    await pushTimeline(LIVE, DRAFTS);
    fetch.mockResolvedValueOnce(published(['edition-2019', 'edition-2025']));

    fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(endpointOf(0)).toBe('cmsPublish');
    expect(bodyOf(0)).toEqual({
      collection: 'cmsTimeline', docIds: ['edition-2019', 'edition-2025'], requestId: expect.any(String),
      reviewedAt: { cmsTimeline: { 'edition-2019': null, 'edition-2025': null } },
    });
    expect(await screen.findAllByText('Published.')).not.toHaveLength(0);
  });

  // Codex review on #288, the same flaw #281 found in the organizations
  // list: a resumed run is reported against the ids the failed run asked
  // for, not the drafts that are dirty now.
  it('reports a resumed publish against the ids the failed run asked for', async () => {
    await renderAt('/admin/timeline');
    await screen.findByRole('heading', { level: 1, name: 'Timeline' });
    await pushTimeline(LIVE, DRAFTS);
    fetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: { code: 'publish-failed', message: 'Publish failed part-way.' }, queueId: 'queue-7' }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' }));
    const resume = await screen.findByRole('button', { name: 'Resume publish' });

    // A third entry gains a draft after the failed run.
    await pushTimeline(LIVE, [...DRAFTS.filter((doc) => doc.id !== 'edition-2024'), { ...DRAFTS[1], title: 'The first meeting, again', status: 'dirty' }]);
    fetch.mockResolvedValueOnce(published(['edition-2019', 'edition-2025']));
    fireEvent.click(resume);
    expect(await screen.findByText('Published.', { selector: 'p[role="status"]' })).toBeInTheDocument();
    expect(bodyOf(1)).toEqual({ queueId: 'queue-7' });
  });

  it('keeps the rows that arrived readable when the other listener fails first', async () => {
    holdAdminCollections = true;
    await renderAt('/admin/timeline');
    await screen.findByRole('heading', { level: 1, name: 'Timeline' });
    await waitForListener(adminSubscriptions, 'cmsTimeline');
    act(() => {
      adminSubscriptions.get('cmsTimeline')(LIVE, { fromCache: false });
      adminErrors.get('cmsTimeline_drafts')(new Error('unavailable'));
    });
    expect(screen.getByText('The timeline could not refresh. Check your connection.')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByRole('button', { name: 'The first meeting' })).toBeInTheDocument();
  });

  // Codex review on #288: one listener's delivery must not clear the other's
  // failure.
  it('says the list has not caught up when a listener fails after a change, until both come from the server again', async () => {
    const SERVER = { fromCache: false, hasPendingWrites: false };
    await renderAt('/admin/timeline');
    await screen.findByRole('heading', { level: 1, name: 'Timeline' });
    await waitForListener(adminSubscriptions, 'cmsTimeline', 'cmsTimeline_drafts');
    act(() => {
      adminSubscriptions.get('cmsTimeline')(LIVE, SERVER);
      adminSubscriptions.get('cmsTimeline_drafts')(DRAFTS, SERVER);
    });
    // A confirmed write (callAdminEndpoint stamps the clock).
    act(() => { noteAdminWrite(); });
    act(() => adminErrors.get('cmsTimeline_drafts')(new Error('unavailable')));
    expect(screen.getByText('The list has not caught up with your change yet. Trying again…')).toBeInTheDocument();
    act(() => adminSubscriptions.get('cmsTimeline_drafts')(DRAFTS, SERVER));
    expect(screen.queryByText(/has not caught up/)).toBeNull();
  });

  it('shows no notice when a listener fails while the entries show', async () => {
    await renderAt('/admin/timeline');
    await screen.findByRole('heading', { level: 1, name: 'Timeline' });
    await pushTimeline(LIVE, DRAFTS);
    act(() => adminErrors.get('cmsTimeline_drafts')(new Error('unavailable')));
    act(() => adminSubscriptions.get('cmsTimeline')(LIVE));
    expect(screen.queryByText(/could not refresh/)).toBeNull();
  });

});

describe('the timeline entry editor', () => {
  it('creates a draft under a new UUID, and publishes nothing', async () => {
    holdAdminCollections = true;
    await openNewEntry();
    expect(screen.getByText('An entry describes one past edition.')).toBeInTheDocument();
    const where = within(screen.getByRole('region', { name: 'Where this entry shows' }));
    expect(where.getByText('Timeline blocks on your pages')).toBeInTheDocument();
    expect(where.getByText('The History section on Home, when that section is present')).toBeInTheDocument();
    await pushTimeline(LIVE, DRAFTS);
    fetch.mockResolvedValueOnce(response({ docId: 'x', status: 'dirty' }));
    fillNewEntry();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: '  One day of talks.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(endpointOf(0)).toBe('cmsCreateContent');
    const body = bodyOf(0);
    expect(body.docId).toMatch(UUID_RE);
    expect(body).toEqual({
      collection: 'cmsTimeline',
      docId: body.docId,
      visible: true,
      fields: { year: 2023, title: 'A new edition', description: 'One day of talks.', url: null, image: null, alt: null },
    });
    // Stated in place, and repeated by the toast.
    expect(await screen.findAllByText('Draft saved. It is not live until you publish it.')).not.toHaveLength(0);
    await waitFor(() => expect(currentPath).toBe(`/admin/timeline/${body.docId}`));
    // The entry's own address, the same form, while the listener catches up.
    expect(screen.getByLabelText('Title')).toHaveValue('A new edition');
    expect(screen.getByRole('heading', { level: 2, name: 'A new edition' })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('saves and publishes in one press', async () => {
    await openNewEntry();
    fetch
      .mockImplementationOnce(async () => response({ status: 'dirty', savedAt: 1790000000000 }))
      .mockImplementationOnce(async (_url, init) => published(JSON.parse(init.body).docIds));
    fillNewEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(endpointOf(0)).toBe('cmsCreateContent');
    expect(endpointOf(1)).toBe('cmsPublish');
    expect(bodyOf(1)).toEqual({
      collection: 'cmsTimeline', docIds: [bodyOf(0).docId], reviewedAt: { cmsTimeline: { [bodyOf(0).docId]: 1790000000000 } },
    });
    expect(await screen.findAllByText('Published.')).not.toHaveLength(0);
    await waitFor(() => expect(currentPath).toBe(`/admin/timeline/${bodyOf(0).docId}`));
  });

  it('retries a publish that failed after the create as an update on the same id, never a second create', async () => {
    await openNewEntry();
    fetch
      .mockImplementationOnce(async () => response({ status: 'dirty' }))
      .mockImplementationOnce(async () => refusal(503, 'Publish failed.', 'unavailable'))
      .mockImplementationOnce(async () => response({ status: 'dirty' }))
      .mockImplementationOnce(async (_url, init) => published(JSON.parse(init.body).docIds));
    fillNewEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    expect(await screen.findByText('Publishing did not finish. Your draft is saved. Try again.')).toBeInTheDocument();
    // The form keeps what was typed.
    expect(screen.getByLabelText('Title')).toHaveValue('A new edition');
    // A save that the page refuses keeps the notice of what was stored.
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(screen.getByText('Fix 1 thing before saving.')).toBeInTheDocument();
    expect(screen.getByText('Publishing did not finish. Your draft is saved. Try again.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A new edition' } });

    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(fetch.mock.calls.map((_, index) => endpointOf(index))).toEqual([
      'cmsCreateContent', 'cmsPublish', 'cmsUpdateContent', 'cmsPublish',
    ]);
    expect(bodyOf(2).docId).toBe(bodyOf(0).docId);
    expect(bodyOf(2).fields).toEqual({});
    expect(bodyOf(3).docIds).toEqual([bodyOf(0).docId]);
  });

  it.each([
    ['landed', ['cmsCreateContent', 'cmsUpdateContent'], () => response({ status: 'dirty' })],
    ['did not land', ['cmsCreateContent', 'cmsUpdateContent', 'cmsCreateContent'], () => refusal(404, 'No such document; use cmsCreateContent.', 'not-found')],
  ])('saves a new entry again under the same id after a lost answer to a create that %s', async (_outcome, endpoints, answer) => {
    await openNewEntry();
    fetch
      .mockResolvedValueOnce(LOST_ANSWER)
      .mockImplementationOnce(async () => answer())
      .mockImplementationOnce(async () => response({ status: 'dirty' }));
    fillNewEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await screen.findByText(/could not tell if this was saved/i);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A better title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));

    const id = bodyOf(0).docId;
    await waitFor(() => expect(currentPath).toBe(`/admin/timeline/${id}`));
    expect(fetch.mock.calls.map((_, index) => endpointOf(index))).toEqual(endpoints);
    // The second save names what the first one sent, so a teammate's change since is refused.
    expect(bodyOf(1)).toMatchObject({ docId: id, fields: { title: 'A better title' }, expected: { title: 'A new edition' } });
    expect(bodyOf(endpoints.length - 1)).toMatchObject({ docId: id, fields: { title: 'A better title' } });
  });

  describe('with the real content handlers', () => {
    // 'landed' stores the save and loses the answer; 'never' loses the request.
    let mode;
    let db;
    const sent = [];
    const press = async () => {
      const count = sent.length;
      fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
      await waitFor(() => expect(sent.length).toBeGreaterThan(count));
    };
    beforeEach(() => {
      sent.length = 0;
      let at = 1_750_000_000_000;
      db = makeFakeDb({
        'config/bootstrap': { adminEmails: ['admin@example.org'], staffEmails: [] },
        ...Object.fromEntries(LIVE.map(({ id, ...entry }) => [`cmsTimeline/${id}`, { ...entry, revision: 1 }])),
      });
      const deps = {
        db,
        auth: { verifyIdToken: async () => ({ uid: 'admin-1', email: 'admin@example.org', email_verified: true }) },
        getConfig: async () => ({}),
        now: () => (at += 1000),
        log: console,
      };
      const handlers = {
        cmsCreateContent: contentCjs.createCmsCreateContentHandler(deps),
        cmsUpdateContent: contentCjs.createCmsUpdateContentHandler(deps),
      };
      globalThis.fetch = vi.fn(async (url, init) => {
        const name = String(url).split('/').at(-1);
        if (mode === 'never') { sent.push(name); return LOST_ANSWER; }
        const res = { set() { return res; }, status(code) { res.code = code; return res; }, json(body) { res.body = body; return res; } };
        await handlers[name]({ method: 'POST', headers: { authorization: 'Bearer id-token' }, body: JSON.parse(init.body) }, res);
        sent.push(name);
        return mode === 'landed' ? LOST_ANSWER : { ok: res.code === 200, status: res.code, json: async () => res.body };
      });
    });

    it('stores the newer text of a new entry after two lost answers', async () => {
      await openNewEntry();
      fillNewEntry();
      mode = 'landed';
      await press();
      await screen.findByText(/could not tell if this was saved/i);
      mode = 'never';
      fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A better title' } });
      await press();
      await screen.findByText(/could not tell if this was saved/i);
      mode = 'ok';
      await press();
      const id = bodyOf(0).docId;
      await waitFor(() => expect(currentPath).toBe(`/admin/timeline/${id}`));
      expect(db.read('cmsTimeline_drafts', id).title).toBe('A better title');
    });

    it('stores the opened text again when it is put back after a lost answer', async () => {
      await openEntry('edition-2021');
      fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A lost title' } });
      mode = 'landed';
      await press();
      await screen.findByText(/could not tell if this was saved/i);
      expect(db.read('cmsTimeline_drafts', 'edition-2021').title).toBe('A lost title');
      fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A hidden year' } });
      await pushTimeline(LIVE, [...DRAFTS, { id: 'edition-2021', ...db.read('cmsTimeline_drafts', 'edition-2021') }]);
      expect(screen.getByLabelText('Title')).toHaveValue('A hidden year');
      mode = 'ok';
      await press();
      expect(await screen.findByText(/^Draft saved\./)).toBeInTheDocument();
      expect(db.read('cmsTimeline_drafts', 'edition-2021').title).toBe('A hidden year');
    });
  });

  it('restores a title after leaving the browser and keeps the newer saved year', async () => {
    useLiveConfig = true;
    await openEntry('edition-2021');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Unfinished title' } });
    cleanup();

    await renderAt('/admin/timeline/edition-2021');
    await pushTimeline(LIVE.map((row) => row.id === 'edition-2021' ? { ...row, year: 2022 } : row), DRAFTS);
    const restore = await screen.findByRole('button', { name: 'Restore', exact: true });
    expect(screen.getByLabelText('Title')).toHaveValue('A hidden year');
    fireEvent.click(restore);
    expect(screen.getByLabelText('Title')).toHaveValue('Unfinished title');
    expect(screen.getByLabelText('Year')).toHaveValue('2022');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(currentPath).toBe('/admin/timeline'));
  });

  it('marks the year when the server refuses it, and moves focus to the summary', async () => {
    await openNewEntry();
    fetch.mockResolvedValueOnce(refusal(400, 'year: enter a year from 1900 to 2100 as four digits'));
    fillNewEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Year: enter a year from 1900 to 2100 as four digits');
    await waitFor(() => expect(document.activeElement).toBe(summary));
    expect(screen.getByLabelText('Year')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Year')).toHaveAccessibleDescription(
      expect.stringContaining('Year: enter a year from 1900 to 2100 as four digits'),
    );
    expect(screen.getByLabelText('Title')).not.toHaveAttribute('aria-invalid');
    fireEvent.click(within(summary).getByRole('button', { name: 'Year: enter a year from 1900 to 2100 as four digits' }));
    expect(screen.getByLabelText('Year')).toHaveFocus();
    // The page's own list replaces the server's.
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(screen.getByRole('alert')).toHaveTextContent('Fix 1 thing before saving.');
    expect(screen.queryByText('Year: enter a year from 1900 to 2100 as four digits')).toBeNull();
  });

  it('answers a save with an invalid field by moving to it, and sends nothing', async () => {
    await openNewEntry();
    // A blank form shows no errors until the operator acts.
    expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    expect(fetch).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Year')));
    expect(screen.getByText('Enter a year as four digits.', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('Enter a title.', { selector: 'p' })).toBeInTheDocument();
    const summary = screen.getByText('Fix 2 things before saving.').closest('[role="alert"]');
    fireEvent.click(within(summary).getByRole('button', { name: 'Enter a title.' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Title'));
    // A fixed field leaves the summary.
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Launch' } });
    expect(await screen.findByText('Fix 1 thing before saving.')).toBeInTheDocument();
    // The controls stay enabled, so the next press says the same.
    expect(screen.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled();
  });

  it('keeps a pasted five-digit year in the field and refuses it before any call', async () => {
    await openNewEntry();
    fillNewEntry({ year: '20245' });
    expect(screen.getByLabelText('Year')).toHaveValue('20245');
    expect(screen.getByLabelText('Year')).not.toHaveAttribute('maxlength');
    // No field is marked while someone types.
    expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Year')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Enter a year as four digits.', { selector: 'p' })).toBeInTheDocument();
    // A save that is sent ends the check until the next refused one.
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.change(screen.getByLabelText('Year'), { target: { value: '2024' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Year'), { target: { value: '20' } });
    expect(screen.getByLabelText('Year')).not.toHaveAttribute('aria-invalid');
  });

  it('saves a draft when Enter is pressed in the title', async () => {
    await openNewEntry();
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fillNewEntry();
    const title = screen.getByLabelText('Title');
    // Enter in a one-line field submits its form through the first submit
    // control, which is Save draft.
    expect([...title.form.elements].find((control) => control.type === 'submit')).toHaveTextContent('Save');
    fireEvent.submit(title.form);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(endpointOf(0)).toBe('cmsCreateContent');
  });

  it('edits a stored entry as an update, with no preview link', async () => {
    await openEntry('edition-2025');
    expect(await screen.findByDisplayValue('Two workshop tracks, edited')).toBeInTheDocument();
    expect(screen.getByLabelText('Year')).toHaveValue('2025');
    expect(screen.queryByText('edition-2025')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /preview/i })).toBeNull();

    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Practice and planning.' } });
    fireEvent.click(screen.getByLabelText('Show this entry when it is published'));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(endpointOf(0)).toBe('cmsUpdateContent');
    expect(bodyOf(0)).toEqual({
      collection: 'cmsTimeline',
      docId: 'edition-2025',
      visible: false,
      fields: { description: 'Practice and planning.' },
      expected: { description: null, visible: true },
    });
  });

  it('keeps draft changes from a teammate and edits typed during a save', async () => {
    await openEntry('edition-2025');
    const title = await screen.findByLabelText('Title');
    let finishSave;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));

    fireEvent.change(title, { target: { value: 'Updated title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toEqual({
      collection: 'cmsTimeline', docId: 'edition-2025', fields: { title: 'Updated title' }, expected: { title: 'Two workshop tracks, edited' },
    });

    await pushTimeline(LIVE, [{
      ...DRAFTS[0], description: 'Updated description', visible: false,
      image: 'cms-images/edition/meeting.webp', alt: 'Attendees at a table',
    }, ...DRAFTS.slice(1)]);
    fireEvent.change(screen.getByLabelText('Link'), { target: { value: '/schedule' } });
    await act(async () => finishSave(response({ status: 'dirty' })));

    expect(title).toHaveValue('Updated title');
    expect(screen.getByLabelText('Description')).toHaveValue('Updated description');
    expect(screen.getByLabelText('Show this entry when it is published')).not.toBeChecked();
    expect(screen.getByLabelText('Image')).toHaveValue('cms-images/edition/meeting.webp');
    expect(screen.getByLabelText('Alt text')).toHaveValue('Attendees at a table');
    expect(screen.getByText(/Newer edits are still unsaved/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove image' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toEqual({
      collection: 'cmsTimeline', docId: 'edition-2025',
      fields: { description: null, url: '/schedule', image: null, alt: null },
      // The teammate's values the form showed, not the ones it first opened.
      expected: { description: 'Updated description', image: 'cms-images/edition/meeting.webp', alt: 'Attendees at a table' },
    });
    expect(await screen.findByText('Draft saved. It is not live until you publish it.')).toBeInTheDocument();
  });

  it('keeps the typed title on an edit conflict and loads theirs on request', async () => {
    await openEntry('edition-2025');
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Typed title' } });
    await pushTimeline(LIVE, [{ ...DRAFTS[0], title: 'Their title' }, ...DRAFTS.slice(1)]);
    expect(screen.getByLabelText('Title')).toHaveValue('Typed title');

    fetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code: 'edit-conflict', message: 'title: changed.', fields: ['title'] } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(bodyOf(0).expected).toEqual({ title: 'Two workshop tracks, edited' });
    expect(screen.getByLabelText('Title')).toHaveValue('Typed title');

    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Their title');
    expect(screen.queryByText('Someone else changed this while you were editing')).toBeNull();
  });

  it('keeps alt text while editing an image path and clears it when removing the image', async () => {
    await renderAt('/admin/timeline/edition-2025');
    await waitFor(() => expect(adminSubscriptions.has('cmsTimeline_drafts')).toBe(true));
    await pushTimeline(LIVE, [
      { ...DRAFTS[0], image: 'cms-images/edition/meeting.webp', alt: 'Attendees at a table' },
      ...DRAFTS.slice(1),
    ]);
    const image = await screen.findByLabelText('Image');
    fireEvent.change(image, { target: { value: 'cms-images/edition/gathering.webp' } });
    expect(screen.getByLabelText('Alt text')).toHaveValue('Attendees at a table');

    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText('Draft saved. It is not live until you publish it.')).toBeInTheDocument();
    expect(bodyOf(0).fields).toEqual({ image: 'cms-images/edition/gathering.webp', alt: 'Attendees at a table' });

    fireEvent.click(screen.getByRole('button', { name: 'Remove image' }));
    expect(screen.queryByLabelText('Alt text')).toBeNull();
    fireEvent.change(image, { target: { value: 'cms-images/edition/gathering.webp' } });
    expect(screen.getByLabelText('Alt text')).toHaveValue('');
  });

  // Codex review on #288, the race #281 found in the organizations editor.
  it('waits for both revisions before it fills the form, so a save keeps the unpublished draft', async () => {
    holdAdminCollections = true;
    await renderAt('/admin/timeline/edition-2025');
    await waitFor(() => expect(adminSubscriptions.has('cmsTimeline_drafts')).toBe(true));

    await waitForListener(adminSubscriptions, 'cmsTimeline');
    act(() => adminSubscriptions.get('cmsTimeline')(LIVE));
    // Only the live revision is in: no form yet, so nothing can be saved
    // from the live values.
    expect(screen.getByText('Loading entry…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();

    await waitForListener(adminSubscriptions, 'cmsTimeline_drafts');
    act(() => adminSubscriptions.get('cmsTimeline_drafts')(DRAFTS));
    expect(await screen.findByLabelText('Title')).toHaveValue('Two workshop tracks, edited');
    fetch.mockResolvedValueOnce(response({ ok: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toEqual({ collection: 'cmsTimeline', docId: 'edition-2025', fields: {} });
  });

  it('does not open the form from the live revision alone when the drafts listener fails, and says why', async () => {
    holdAdminCollections = true;
    await renderAt('/admin/timeline/edition-2025');
    await waitFor(() => expect(adminSubscriptions.has('cmsTimeline_drafts')).toBe(true));
    await waitForListener(adminSubscriptions, 'cmsTimeline');
    act(() => adminSubscriptions.get('cmsTimeline')(LIVE));
    act(() => adminErrors.get('cmsTimeline_drafts')(new Error('unavailable')));

    expect(screen.getByText(
      'This entry could not load. Check your connection and try again.',
    )).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();
    await waitForListener(adminSubscriptions, 'cmsTimeline_drafts');
    act(() => adminSubscriptions.get('cmsTimeline_drafts')(DRAFTS));
    expect(await screen.findByLabelText('Title')).toHaveValue('Two workshop tracks, edited');
  });

  it('says so when an address names no entry', async () => {
    await openEntry('nobody');
    expect(await screen.findByRole('heading', { name: 'No such entry' })).toBeInTheDocument();
    expect(screen.getByText('That entry does not exist. It may have been deleted.')).toBeInTheDocument();
    // One next action, a verb first.
    expect(screen.getByRole('link', { name: 'Open the timeline list' })).toHaveAttribute('href', '/admin/timeline');
  });

  it('deletes after the confirmation names what goes', async () => {
    await openEntry('edition-2024');
    await screen.findByDisplayValue('The first meeting');
    fetch.mockResolvedValueOnce(response({ entries: [{ revision: 1 }], nextCursor: null }));
    fetch.mockResolvedValueOnce(response({ deleted: ['cmsTimeline/edition-2024', 'cmsTimeline_drafts/edition-2024'] }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete this entry' }));
    const moment = screen.getByRole('region', { name: 'Delete The first meeting' });
    expect(moment).toHaveTextContent('The live entry and its draft are removed together. Its version history stays.');
    await waitFor(() => expect(moment).toHaveTextContent('Published versions can be restored as a draft'));
    expect(moment).toHaveTextContent('Unpublished edits are lost.');
    fireEvent.click(within(moment).getByRole('button', { name: 'Delete this entry' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(endpointOf(0)).toBe('cmsGetVersionHistory');
    expect(endpointOf(1)).toBe('cmsDeleteContent');
    expect(bodyOf(1)).toEqual({ collection: 'cmsTimeline', docId: 'edition-2024', expected: { edit: '["draft",null,null]', live: null } });
    await waitFor(() => expect(currentPath).toBe('/admin/timeline'));
  });
});

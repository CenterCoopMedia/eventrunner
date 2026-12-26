// The organizations list and editor (issue #192), rendered through the
// whole app at their real admin routes, with the endpoints behind fetch.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';

const adminSubscriptions = new Map();
const adminErrors = new Map();
// When true, the admin listeners attach but deliver nothing yet: the window
// in which a page is still loading.
let holdAdminCollections = false;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    adminSubscriptions.set(name, onNext);
    adminErrors.set(name, onError);
    if (!holdAdminCollections) onNext([]);
    return () => adminSubscriptions.delete(name);
  },
}));
const { configDocs } = vi.hoisted(() => ({ configDocs: new Map() }));
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext) => {
    if (configDocs.has(docId)) onNext(configDocs.get(docId));
    return () => {};
  },
}));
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
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(() => Promise.resolve({ docs: [], metadata: { fromCache: false } })),
}));

import App from '../../App.jsx';
import { markTourDone } from '../tourState.js';
import { waitForListener } from '../testListeners.js';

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

/**
 * Let every pending promise settle. A save reaches fetch only after
 * `await getIdToken()`, so a check for "no call" made straight after the
 * click passes even when a request is on its way.
 */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function published(ids) {
  return response({ results: { cmsOrganizations: { published: ids, skipped: [] } } });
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

async function renderOrganizationList() {
  await renderAt('/admin/organizations');
  await screen.findByRole('heading', { level: 1, name: 'Organizations' });
  await waitFor(() => {
    expect(adminSubscriptions.has('cmsOrganizations')).toBe(true);
    expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true);
  });
}

async function pushOrganizations(live, drafts) {
  await waitForListener(adminSubscriptions, 'cmsOrganizations', 'cmsOrganizations_drafts');
  act(() => {
    adminSubscriptions.get('cmsOrganizations')(live);
    adminSubscriptions.get('cmsOrganizations_drafts')(drafts);
  });
}

const endpointOf = (index) => String(fetch.mock.calls[index][0]).split('/').at(-1);
const bodyOf = (index) => JSON.parse(fetch.mock.calls[index][1].body);

const LIVE = [
  { id: 'beacon-fund', name: 'Beacon Fund', tier: 'presenting', order: 0, visible: true },
  { id: 'hidden-press', name: 'Hidden Press', tier: 'supporting', order: 2, visible: false },
  { id: 'tide-media', name: 'Tide Media', tier: 'partner', order: 1, visible: true },
];
const DRAFTS = [
  { id: 'tide-media', name: 'Tide Media Collective', tier: 'partner', order: 1, visible: true, status: 'dirty' },
  { id: 'new-grant', name: 'New Grant', tier: null, order: 3, visible: true, status: 'dirty' },
  { id: 'beacon-fund', name: 'Beacon Fund', tier: 'presenting', order: 0, visible: true, status: 'clean' },
];

async function openNewOrganization() {
  await renderAt('/admin/organizations/new/organization');
  await screen.findByRole('heading', { level: 2, name: 'New organization' });
  await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
}

async function fillNewOrganization(name = 'Example Fund') {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Tier'), { target: { value: 'supporting' } });
}

beforeEach(() => {
  // The editor tour (issue #198) opens on a first visit and states the
  // record words this file reads; the account has already ended it.
  markTourDone('admin-1');
  adminSubscriptions.clear();
  configDocs.clear();
  adminErrors.clear();
  holdAdminCollections = false;
  currentPath = '';
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the organizations list', () => {
  it('says it is loading until both revisions have arrived', async () => {
    holdAdminCollections = true;
    await renderAt('/admin/organizations');
    // The first test in the file pays for the list chunk's first transform,
    // which can pass the default second when other files run beside it.
    expect(await screen.findByText('Loading organizations…', { selector: '.loading-status__label' }, { timeout: 5000 })).toBeInTheDocument();
    // The route's own loading line reads the same, so wait for the page.
    fireEvent.click(await screen.findByRole('button', { name: 'Publish all (0)' }, { timeout: 5000 }));
    expect(screen.getByText('Loading organizations…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(await screen.findByText(/have not loaded yet, so nothing was published/)).toBeInTheDocument();
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    await pushOrganizations(LIVE, DRAFTS);
    expect(screen.queryByText('Loading organizations…', { selector: '.loading-status__label' })).toBeNull();
  });

  it('offers the first organization when there is none', async () => {
    await renderAt('/admin/organizations');
    expect(await screen.findByRole('heading', { name: 'No organizations yet' })).toBeInTheDocument();
    const add = screen.getAllByRole('link', { name: 'Add an organization' });
    expect(add.length).toBeGreaterThan(0);
    for (const link of add) expect(link).toHaveAttribute('href', '/admin/organizations/new/organization');
    expect(screen.getByText('0 organizations')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Publish all (0)' }));
    expect(screen.getByText('Nothing is waiting to be published.')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('lists organizations in their order and names only the exceptions', async () => {
    await renderOrganizationList();
    await pushOrganizations(LIVE, DRAFTS);

    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getByRole('button').textContent)).toEqual([
      'Beacon Fund', 'Tide Media Collective', 'Hidden Press', 'New Grant',
    ]);
    expect(rows.map((row) => within(row).getAllByRole('cell')[2].textContent)).toEqual(['1', '2', '3', '4']);
    // A live record with nothing waiting shows no badge.
    expect(rows[0].querySelector('.admin-status-badge')).toBeNull();
    expect(within(rows[1]).getByText('Live with unpublished changes')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Hidden from site')).toBeInTheDocument();
    expect(within(rows[3]).getByText('Draft')).toBeInTheDocument();
    expect(within(rows[3]).getByText('No tier')).toBeInTheDocument();
    expect(within(rows[0]).getByText('No logo, no description, no website')).toBeInTheDocument();
  });

  it('keeps the rows that arrived readable when the other listener fails first', async () => {
    holdAdminCollections = true;
    await renderOrganizationList();
    await waitForListener(adminSubscriptions, 'cmsOrganizations');
    act(() => {
      adminSubscriptions.get('cmsOrganizations')(LIVE);
      adminErrors.get('cmsOrganizations_drafts')(new Error('unavailable'));
    });
    expect(screen.getByText('The organization list did not refresh. Reconnecting…')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByRole('button', { name: 'Beacon Fund' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Publish all (0)' }));
    expect(await screen.findByText(/have not loaded yet, so nothing was published/)).toBeInTheDocument();
  });

  it('calls a record hidden by what visitors get now, not by its draft', async () => {
    await renderOrganizationList();
    await pushOrganizations(LIVE, [
      { ...LIVE[0], visible: false, status: 'dirty' },
      { ...LIVE[1], visible: true, status: 'dirty' },
    ]);
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(within(rows[0]).queryByText(/Hidden from site/)).toBeNull();
    expect(within(rows[2]).getByText('Hidden from site with unpublished changes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hidden from site 1' }));
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2);
  });

  it('says on the open organization that the sponsor list is off', async () => {
    configDocs.set('features', { sponsors: false });
    await renderAt('/admin/organizations/beacon-fund');
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    await pushOrganizations(LIVE, DRAFTS);
    const where = await screen.findByRole('region', { name: 'Where this organization shows' });
    expect(within(where).getByText(/^Nowhere now: the sponsor list is off/)).toBeInTheDocument();
  });

  it('keeps the search while a record opens over the list and closes back to it', async () => {
    await renderOrganizationList();
    await pushOrganizations(LIVE, DRAFTS);
    const search = screen.getByRole('searchbox', { name: 'Search organizations' });
    fireEvent.change(search, { target: { value: 'tide' } });
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Tide Media Collective' }));
    expect(await screen.findByRole('dialog', { name: 'Tide Media Collective' })).toBeInTheDocument();
    expect(currentPath).toBe('/admin/organizations/tide-media');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(currentPath).toBe('/admin/organizations'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Search organizations' })).toHaveValue('tide');
  });

  it('publishes every saved draft, and only those', async () => {
    await renderOrganizationList();
    await pushOrganizations(LIVE, DRAFTS);
    fetch.mockResolvedValueOnce(published(['tide-media', 'new-grant']));

    fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(endpointOf(0)).toBe('cmsPublish');
    expect(bodyOf(0)).toEqual({
      collection: 'cmsOrganizations', docIds: ['tide-media', 'new-grant'], requestId: expect.any(String),
      // The stamps of the drafts shown (#1790); these fixtures have none.
      reviewedAt: { cmsOrganizations: { 'tide-media': null, 'new-grant': null } },
    });
    // Stated in place, and repeated by the toast.
    expect(await screen.findAllByText('Published. The public site picks it up live.')).not.toHaveLength(0);
  });
});

// Review round (c2, finding 3). The notice in place is the record and the
// announcement; the toast repeats it with no live role.
describe('organization order', () => {
  it('saves a moved organization order as drafts and does not publish', async () => {
    await renderOrganizationList();
    await pushOrganizations(LIVE, DRAFTS);
    fetch.mockResolvedValue(response({ status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change order' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Tide Media Collective up' }));
    // Closing with an unsaved order asks first.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(0)).toEqual({
      collection: 'cmsOrganizations',
      docId: 'tide-media',
      visible: true,
      fields: { order: 0 },
      expected: { order: 1 },
    });
    expect(bodyOf(1)).toEqual({
      collection: 'cmsOrganizations',
      docId: 'beacon-fund',
      visible: true,
      fields: { order: 1 },
      expected: { order: 0 },
    });
    expect(fetch.mock.calls.some((call) => String(call[0]).includes('cmsPublish'))).toBe(false);
  });

  it('drops a discarded order when the address left for is a record over this list', async () => {
    await renderOrganizationList();
    await pushOrganizations(LIVE, DRAFTS);
    const openOrder = () => {
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Change order' }));
    };
    const addLink = screen.getByRole('link', { name: 'Add an organization' });
    openOrder();
    fireEvent.click(screen.getByRole('button', { name: 'Move Tide Media Collective up' }));
    fireEvent.click(addLink);
    fireEvent.click(screen.getByRole('button', { name: /^Discard/ }));
    await screen.findByRole('dialog', { name: 'New organization' });
    expect(screen.queryByRole('dialog', { name: 'Change order' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New organization' })).toBeNull());
    expect(screen.queryByRole('dialog', { name: 'Change order' })).toBeNull();
    openOrder();
    expect(screen.getByText('Drag a row, or use its arrows.')).toBeInTheDocument();

    // With nothing unsaved no question is asked, and one panel is open.
    fireEvent.click(addLink);
    await screen.findByRole('dialog', { name: 'New organization' });
    expect(screen.queryByRole('dialog', { name: 'Change order' })).toBeNull();
  });
});

describe('the organizations list, announcing a publish', () => {
  /** The live regions (status or alert) whose text holds `message`. */
  const liveRegionsSaying = (message) =>
    [...document.querySelectorAll('[role="status"], [role="alert"]')]
      .filter((node) => node.textContent.includes(message));

  it('announces a published result once, and a failure once', async () => {
    await renderOrganizationList();
    await pushOrganizations(LIVE, DRAFTS);
    fetch.mockResolvedValueOnce(published(['tide-media', 'new-grant']));
    fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' }));
    const message = 'Published. The public site picks it up live.';
    await waitFor(() => expect(screen.getAllByText(message)).toHaveLength(2));
    expect(liveRegionsSaying(message)).toHaveLength(1);

    fetch.mockResolvedValueOnce(refusal(500, 'Publish failed part-way.', 'publish-failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' }));
    await waitFor(() => expect(screen.getAllByText('Publish failed part-way.')).toHaveLength(2));
    expect(liveRegionsSaying('Publish failed part-way.')).toHaveLength(1);
    // The repeat keeps its error tone, stated as a word.
    const toast = screen.getAllByText('Publish failed part-way.').find((node) => !node.closest('[role]'));
    expect(toast.parentElement).toHaveTextContent(/^Problem/);
  });
});

// Review round (c2, finding 4): a busy control says so in its words and
// in aria-busy.
describe('the organizations list, while a publish runs', () => {
  it('marks Publish all and Resume publish busy while they run', async () => {
    await renderOrganizationList();
    await pushOrganizations(LIVE, DRAFTS);
    let finish;
    fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: { code: 'publish-failed', message: 'Publish failed part-way.' }, queueId: 'queue-7' }),
      })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));

    fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' }));
    const resume = await screen.findByRole('button', { name: 'Resume publish' });
    expect(resume).not.toHaveAttribute('aria-busy');
    fireEvent.click(resume);
    const resuming = await screen.findByRole('button', { name: 'Resuming the publish…' });
    expect(resuming).toHaveAttribute('aria-busy', 'true');
    await act(async () => finish(published(['tide-media', 'new-grant'])));

    const publishAll = await screen.findByRole('button', { name: 'Publish all (2)' });
    expect(publishAll).not.toHaveAttribute('aria-busy');
    fireEvent.click(publishAll);
    const publishing = await screen.findByRole('button', { name: 'Publishing organizations…' });
    expect(publishing).toHaveAttribute('aria-busy', 'true');
    await act(async () => finish(published(['tide-media', 'new-grant'])));
  });
});

describe('the organizations list, resuming a publish', () => {
  // Codex review on #281: a resumed run is reported against the ids the
  // failed run asked for, not the drafts that are dirty now. A draft saved
  // after the failure was never part of the run.
  it('reports a resumed publish against the ids the failed run asked for', async () => {
    await renderOrganizationList();
    await pushOrganizations(LIVE, DRAFTS);
    fetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: { code: 'publish-failed', message: 'Publish failed part-way.' }, queueId: 'queue-7' }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' }));
    const resume = await screen.findByRole('button', { name: 'Resume publish' });

    // A third organization gains a draft after the failed run.
    await pushOrganizations(LIVE, [...DRAFTS, { id: 'hidden-press', name: 'Hidden Press Ltd', tier: 'supporting', order: 2, visible: false, status: 'dirty' }]);
    fetch.mockResolvedValueOnce(published(['tide-media', 'new-grant']));
    fireEvent.click(resume);
    const results = await screen.findAllByText('Published. The public site picks it up live.');
    expect(results.some((node) => node.getAttribute('role') === 'status')).toBe(true);
    expect(bodyOf(1)).toEqual({ queueId: 'queue-7' });
    // The new draft is still waiting, and the list still counts it.
    expect(screen.getByRole('button', { name: /^Publish all \(\d\)$/ })).toBeInTheDocument();
  });
});

describe('the organization editor', () => {
  it.each(['live', 'drafts'])('ignores cached revisions until both server answers arrive (%s first)', async (first) => {
    holdAdminCollections = true;
    await renderAt('/admin/organizations/tide-media');
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    await waitForListener(adminSubscriptions, 'cmsOrganizations');
    const nextLive = adminSubscriptions.get('cmsOrganizations');
    await waitForListener(adminSubscriptions, 'cmsOrganizations_drafts');
    const nextDrafts = adminSubscriptions.get('cmsOrganizations_drafts');
    act(() => {
      nextLive(LIVE, { fromCache: true });
      nextDrafts([], { fromCache: true });
    });
    expect(screen.queryByLabelText('Name')).toBeNull();
    act(() => {
      if (first === 'live') nextLive(LIVE, { fromCache: false });
      else nextDrafts(DRAFTS, { fromCache: false });
    });
    expect(screen.queryByLabelText('Name')).toBeNull();
    act(() => {
      if (first === 'live') nextDrafts(DRAFTS, { fromCache: false });
      else nextLive(LIVE, { fromCache: false });
    });
    expect(await screen.findByLabelText('Name')).toHaveValue(DRAFTS[0].name);
    act(() => nextDrafts([], { fromCache: true }));
    expect(screen.getByLabelText('Name')).toHaveValue(DRAFTS[0].name);

    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toEqual({ collection: 'cmsOrganizations', docId: 'tide-media', fields: {} });
  });

  it('opens a blank new organization with every control and no unsaved mark', async () => {
    await openNewOrganization();
    const panel = screen.getByRole('dialog', { name: 'New organization' });
    for (const label of ['Name', 'Page address', 'Logo', 'Description', 'Website', 'Tier', 'Show on the sponsors page']) {
      expect(within(panel).getByLabelText(label)).toBeInTheDocument();
    }
    expect(within(panel).getByRole('button', { name: 'Choose or upload…' })).toBeEnabled();
    expect(within(panel).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(within(panel).getByRole('button', { name: 'Publish' })).toBeEnabled();
    expect(within(panel).queryByText('Unsaved changes')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('creates a draft at the address the name suggests', async () => {
    holdAdminCollections = true;
    await openNewOrganization();
    await pushOrganizations(LIVE, DRAFTS);
    fetch.mockResolvedValueOnce(response({ docId: 'example-fund', status: 'dirty' }));
    await fillNewOrganization();
    expect(screen.getByLabelText(/^Page address/)).toHaveValue('example-fund');
    fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'https://example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(endpointOf(0)).toBe('cmsCreateContent');
    expect(bodyOf(0)).toEqual({
      collection: 'cmsOrganizations',
      docId: 'example-fund',
      visible: true,
      fields: {
        name: 'Example Fund',
        tier: 'supporting',
        // After the last organization on the wall.
        order: 4,
        logoPath: null,
        url: 'https://example.org',
        description: null,
      },
    });
    await waitFor(() => expect(currentPath).toBe('/admin/organizations/example-fund'));
    expect(await screen.findByText('Draft saved. It is not live until you publish it.')).toBeInTheDocument();
  });

  it('saves and publishes in one press', async () => {
    await openNewOrganization();
    fetch
      .mockResolvedValueOnce(response({ docId: 'example-fund', status: 'dirty', savedAt: 1790000000000 }))
      .mockResolvedValueOnce(published(['example-fund']));
    await fillNewOrganization();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(endpointOf(0)).toBe('cmsCreateContent');
    expect(endpointOf(1)).toBe('cmsPublish');
    expect(bodyOf(1)).toEqual({
      collection: 'cmsOrganizations', docIds: ['example-fund'], reviewedAt: { cmsOrganizations: { 'example-fund': 1790000000000 } },
    });
    expect(await screen.findAllByText('Published. The public site picks it up live.')).not.toHaveLength(0);
  });

  it('retries a publish that failed after the create as an update, never a second create', async () => {
    await openNewOrganization();
    fetch
      .mockResolvedValueOnce(response({ docId: 'example-fund', status: 'dirty' }))
      .mockResolvedValueOnce(refusal(503, 'Publish failed.', 'unavailable'))
      .mockResolvedValueOnce(response({ docId: 'example-fund', status: 'dirty' }))
      .mockResolvedValueOnce(published(['example-fund']));
    await fillNewOrganization();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Publish failed.')).toBeInTheDocument();
    // The page already stands at the record's own address.
    await waitFor(() => expect(currentPath).toBe('/admin/organizations/example-fund'));
    // The form is still here, with what was typed, while the listener catches up.
    expect(screen.getByLabelText('Name')).toHaveValue('Example Fund');

    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(fetch.mock.calls.map((_, index) => endpointOf(index))).toEqual([
      'cmsCreateContent', 'cmsPublish', 'cmsUpdateContent', 'cmsPublish',
    ]);
    expect(bodyOf(2).docId).toBe('example-fund');
  });

  it('does not send a new organization twice after a lost answer, because its id follows the name', async () => {
    await openNewOrganization();
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    await fillNewOrganization();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/copy your text, then reload this page and start again/)).toBeInTheDocument();
    await fillNewOrganization('Example Foundation');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('marks the name when the server refuses it, and moves focus to the summary', async () => {
    await openNewOrganization();
    fetch.mockResolvedValueOnce(refusal(400, 'name: must be text'));
    await fillNewOrganization();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Name: must be text');
    await waitFor(() => expect(document.activeElement).toBe(summary));
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Name')).toHaveAccessibleDescription('Name: must be text');
    expect(screen.getByLabelText('Website')).not.toHaveAttribute('aria-invalid');
    fireEvent.click(within(summary).getByRole('button', { name: 'Name: must be text' }));
    expect(screen.getByLabelText('Name')).toHaveFocus();
  });

  it('marks the page address when the server says another organization holds it (issue 193)', async () => {
    await openNewOrganization();
    fetch.mockResolvedValueOnce(refusal(409, 'slug: another organization already uses "example-fund"', 'already-exists'));
    await fillNewOrganization();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Page link: another organization already uses "example-fund"');
    const address = screen.getByLabelText(/^Page address/);
    expect(address).toHaveAttribute('aria-invalid', 'true');
    expect(address).toHaveAccessibleDescription(
      expect.stringContaining('Page link: another organization already uses "example-fund"'),
    );
    // Refused at the save: nothing was published.
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(currentPath).toBe('/admin/organizations/new/organization');
  });

  it('catches an address a loaded organization holds before any call (issue 193)', async () => {
    await openNewOrganization();
    await pushOrganizations(LIVE, DRAFTS);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tide Media' } });
    const address = screen.getByLabelText(/^Page address/);
    expect(address).toHaveValue('tide-media');
    fireEvent.change(address, { target: { value: 'tide-media-2' } });
    fireEvent.change(address, { target: { value: 'tide-media' } });
    // No field is marked while someone types.
    expect(address).not.toHaveAttribute('aria-invalid');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(address));
    expect(screen.getByText('Another organization already uses this address.', { selector: 'p' })).toBeInTheDocument();
  });

  it.each([
    [400, false],
    [500, true],
  ])('after a %i on a draft save, a save that the page refuses keeps the server notice: %s', async (status, kept) => {
    await openNewOrganization();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tide Media' } });
    fetch.mockResolvedValueOnce(refusal(status, 'url: is not valid'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const heading = status === 500 ? 'This did not finish' : 'This was not saved';
    expect(await screen.findByText(heading)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/^Fix \d things? before saving\.$/)).toBeInTheDocument();
    expect(screen.queryAllByText(heading)).toHaveLength(kept ? 1 : 0);
  });

  it('answers a save with a blank name by moving to it, and sends nothing', async () => {
    await openNewOrganization();
    // A blank form shows no errors until the operator acts.
    expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Name')));
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Enter the organization’s name.', { selector: 'p' })).toBeInTheDocument();
    const summary = screen.getByText('Fix 2 things before saving.').closest('[role="alert"]');
    expect(within(summary).getAllByRole('button').map((link) => link.textContent)).toEqual(['Enter the organization’s name.', 'Enter a page address.']);
  });

  it('edits a stored organization as an update and keeps its address fixed', async () => {
    await renderAt('/admin/organizations/tide-media');
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    await pushOrganizations(LIVE, DRAFTS);
    expect(await screen.findByDisplayValue('Tide Media Collective')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Page address/)).toBeNull();
    expect(screen.getByRole('link', { name: /Preview draft/ })).toHaveAttribute('href', '/sponsors/tide-media?preview=1');

    fetch.mockResolvedValueOnce(response({ docId: 'tide-media', status: 'dirty' }));
    fireEvent.click(screen.getByLabelText('Show on the sponsors page'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(endpointOf(0)).toBe('cmsUpdateContent');
    expect(bodyOf(0)).toEqual({
      collection: 'cmsOrganizations',
      docId: 'tide-media',
      visible: false,
      fields: {},
      expected: { visible: true },
    });
  });

  it('sends only local edits when a teammate saves a newer organization draft', async () => {
    await renderAt('/admin/organizations/tide-media');
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    const opened = { ...DRAFTS[0], description: 'Original description.' };
    await pushOrganizations(LIVE, [opened]);
    expect(await screen.findByDisplayValue('Original description.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Tier'), { target: { value: 'supporting' } });

    const teammate = { ...opened, description: 'Newer description.', visible: false };
    await pushOrganizations(LIVE, [teammate]);
    expect(screen.getByLabelText('Description')).toHaveValue('Newer description.');
    expect(screen.getByLabelText('Show on the sponsors page')).not.toBeChecked();
    expect(screen.getByLabelText('Tier')).toHaveValue('supporting');
    fetch.mockResolvedValueOnce(response({ docId: 'tide-media', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByText('Draft saved. It is not live until you publish it.');
    expect(endpointOf(0)).toBe('cmsUpdateContent');
    expect(bodyOf(0)).toEqual({ collection: 'cmsOrganizations', docId: 'tide-media', fields: { tier: 'supporting' }, expected: { tier: 'partner' } });

    // The unrelated description update arrives before the echo of our tier save.
    await pushOrganizations(LIVE, [{ ...teammate, description: 'Another description.' }]);
    expect(screen.getByLabelText('Tier')).toHaveValue('supporting');
    expect(screen.getByLabelText('Description')).toHaveValue('Another description.');
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: '' } });
    fetch.mockResolvedValueOnce(response({ docId: 'tide-media', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    // The description the form showed, not the one it first opened.
    expect(bodyOf(1)).toEqual({
      collection: 'cmsOrganizations', docId: 'tide-media', fields: { description: null }, expected: { description: 'Another description.' },
    });
  });

  it('keeps the typed name on an edit conflict and loads theirs on request', async () => {
    await renderAt('/admin/organizations/tide-media');
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    await pushOrganizations(LIVE, DRAFTS);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Typed name' } });
    await pushOrganizations(LIVE, [{ ...DRAFTS[0], name: 'Their name' }]);
    expect(screen.getByLabelText('Name')).toHaveValue('Typed name');

    fetch.mockResolvedValueOnce(refusal(409, 'name: changed.', 'edit-conflict'));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(bodyOf(0).expected).toEqual({ name: 'Tide Media Collective' });
    expect(screen.getByLabelText('Name')).toHaveValue('Typed name');

    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Their name');
    expect(screen.queryByText('Someone else changed this while you were editing')).toBeNull();
  });

  // Codex review on #281: the two listeners report in no fixed order. A
  // form filled from the live doc alone, before the draft arrives, would
  // save the live values over the unpublished draft.
  it('waits for both revisions before it fills the form, so a save keeps the unpublished draft', async () => {
    holdAdminCollections = true;
    await renderAt('/admin/organizations/tide-media');
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    await waitForListener(adminSubscriptions, 'cmsOrganizations');
    act(() => adminSubscriptions.get('cmsOrganizations')(LIVE));
    expect(screen.queryByLabelText('Name')).toBeNull();
    await waitForListener(adminSubscriptions, 'cmsOrganizations_drafts');
    act(() => adminSubscriptions.get('cmsOrganizations_drafts')(DRAFTS));
    expect(await screen.findByDisplayValue('Tide Media Collective')).toBeInTheDocument();

    fetch.mockResolvedValueOnce(response({ docId: 'tide-media', status: 'dirty' }));
    fireEvent.change(screen.getByLabelText('Tier'), { target: { value: 'supporting' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields).toEqual({ tier: 'supporting' });
  });

  it('stays closed and says why when the drafts listener fails before it reports', async () => {
    holdAdminCollections = true;
    await renderAt('/admin/organizations/tide-media');
    await waitFor(() => expect(adminErrors.has('cmsOrganizations_drafts')).toBe(true));
    await waitForListener(adminSubscriptions, 'cmsOrganizations');
    act(() => adminSubscriptions.get('cmsOrganizations')(LIVE));
    act(() => adminErrors.get('cmsOrganizations_drafts')(new Error('permission-denied')));
    expect(await screen.findByText(/The organization did not load/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Name')).toBeNull();
    // The retried listener reports, and the form opens on the draft.
    await waitForListener(adminSubscriptions, 'cmsOrganizations_drafts');
    act(() => adminSubscriptions.get('cmsOrganizations_drafts')(DRAFTS));
    expect(await screen.findByDisplayValue('Tide Media Collective')).toBeInTheDocument();
  });

  // Codex review on #281: an organization stored before slugs were checked
  // may have any id, `_new` among them. Its address must open its editor,
  // not a blank create form.
  it('opens a stored organization whose id is _new, because the create form has its own two-part address', async () => {
    await renderAt('/admin/organizations/_new');
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    await pushOrganizations([{ id: '_new', name: 'Legacy Fund', tier: 'partner', order: 4, visible: true }], []);
    expect(await screen.findByDisplayValue('Legacy Fund')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'New organization' })).toBeNull();
  });

  it('says so when an address names no organization', async () => {
    await renderAt('/admin/organizations/nobody');
    expect(await screen.findByRole('heading', { name: 'No such organization' })).toBeInTheDocument();
  });

  it('closes without a question when a teammate deletes the open organization', async () => {
    await renderAt('/admin/organizations/tide-media');
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    await pushOrganizations(LIVE, DRAFTS);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Typed, not saved' } });
    await pushOrganizations([], []);
    expect(await screen.findByRole('heading', { name: 'No such organization' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(currentPath).toBe('/admin/organizations'));
  });

  it('deletes after the confirmation names what goes', async () => {
    await renderAt('/admin/organizations/tide-media');
    await waitFor(() => expect(adminSubscriptions.has('cmsOrganizations_drafts')).toBe(true));
    await pushOrganizations(LIVE, DRAFTS);
    await screen.findByDisplayValue('Tide Media Collective');
    fetch.mockResolvedValueOnce(response({ entries: [{ revision: 1 }], nextCursor: null }));
    fetch.mockResolvedValueOnce(response({ deleted: ['cmsOrganizations/tide-media', 'cmsOrganizations_drafts/tide-media'] }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete this organization' }));
    const moment = screen.getByRole('region', { name: 'Delete Tide Media Collective' });
    expect(moment).toHaveTextContent('Its page address is free again. The logo stays in the media library.');
    await waitFor(() => expect(moment).toHaveTextContent('Published versions can be restored as a draft'));
    expect(moment).toHaveTextContent('Restoring the organization does not restore representative access or an edit that was waiting for review.');
    fireEvent.click(within(moment).getByRole('button', { name: 'Delete this organization' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(endpointOf(0)).toBe('cmsGetVersionHistory');
    expect(endpointOf(1)).toBe('cmsDeleteContent');
    expect(bodyOf(1)).toEqual({ collection: 'cmsOrganizations', docId: 'tide-media', expected: { edit: '["draft",null,null]', live: null } });
    await waitFor(() => expect(currentPath).toBe('/admin/organizations'));
  });
});

// Issue #334: representatives and the edits they send for review.
const GRANTS = [
  { id: 'uid-ada', uid: 'uid-ada', email: 'ada@example.org', organizationId: 'tide-media' },
  // Another organization's representative never shows on this one.
  { id: 'uid-bo', uid: 'uid-bo', email: 'bo@example.org', organizationId: 'beacon-fund' },
];
const REQUESTS = [{
  id: 'tide-media',
  organizationId: 'tide-media',
  fields: { description: 'A newsroom for the whole coast.', bio: 'Founded in 2001.' },
  base: { description: null, bio: null },
  submittedByUid: 'uid-ada',
  submittedByEmail: 'ada@example.org',
  submittedAt: { toDate: () => new Date('2026-10-20T10:00:00Z') },
}];

async function pushRepresentatives(grants = GRANTS, requests = REQUESTS) {
  await waitForListener(adminSubscriptions, 'organization_representatives', 'organization_edit_requests');
  const server = { fromCache: false, hasPendingWrites: false };
  act(() => {
    adminSubscriptions.get('organization_representatives')(grants, server);
    adminSubscriptions.get('organization_edit_requests')(requests, server);
  });
}

async function openTideMedia() {
  await renderAt('/admin/organizations/tide-media');
  await waitFor(() => expect(adminSubscriptions.has('organization_edit_requests')).toBe(true));
  await pushOrganizations(LIVE, DRAFTS);
  await screen.findByDisplayValue('Tide Media Collective');
  await pushRepresentatives();
}

describe('organization representatives', () => {
  it('lists this organization’s representatives only, and the list marks an edit waiting', async () => {
    await renderAt('/admin/organizations');
    await waitFor(() => expect(adminSubscriptions.has('organization_edit_requests')).toBe(true));
    await pushOrganizations(LIVE, DRAFTS);
    await pushRepresentatives();
    const table = await screen.findByRole('table');
    const row = within(table).getByRole('button', { name: 'Tide Media Collective' }).closest('tr');
    expect(within(row).getByText('Edit waiting for review')).toBeInTheDocument();
    const beacon = within(table).getByRole('button', { name: 'Beacon Fund' }).closest('tr');
    expect(within(beacon).queryByText('Edit waiting for review')).toBeNull();
  });

  it('shows the edit beside the draft text, and applies it to the draft', async () => {
    await openTideMedia();
    const review = screen.getByRole('region', { name: 'Edit waiting for review' });
    expect(review).toHaveTextContent('ada@example.org');
    expect(review).toHaveTextContent('A newsroom for the whole coast.');
    expect(review).toHaveTextContent('Founded in 2001.');
    const reps = screen.getByRole('region', { name: 'Representatives' });
    expect(within(reps).getByText('ada@example.org')).toBeInTheDocument();
    expect(within(reps).queryByText('bo@example.org')).toBeNull();

    fetch.mockResolvedValueOnce(response({
      organizationId: 'tide-media',
      docPath: 'cmsOrganizations_drafts/tide-media',
      appliedFields: ['description', 'bio'],
      applied: { description: 'A newsroom for the whole coast.', bio: 'Founded in 2001.' },
    }));
    fireEvent.click(within(review).getByRole('button', { name: 'Apply to draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(endpointOf(0)).toBe('organizationRepresentatives');
    // The edit and draft this page shows, as stamps (#1790).
    expect(bodyOf(0)).toEqual({
      action: 'apply', organizationId: 'tide-media', reviewed: { submittedAt: Date.parse('2026-10-20T10:00:00Z'), draftSavedAt: null },
    });
    // Stated in place; the toast only repeats it.
    const applied = await screen.findAllByText('Edit applied to the draft. Publish to show it on the site.');
    expect(applied.some((node) => node.getAttribute('role') === 'status')).toBe(true);
    // The form adopts the text the server has already saved.
    expect(screen.getByLabelText('Description')).toHaveValue('A newsroom for the whole coast.');
    fetch.mockResolvedValueOnce(response({ docId: 'tide-media', status: 'dirty' }));
    fireEvent.change(screen.getByLabelText('Tier'), { target: { value: 'supporting' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).fields).toEqual({ tier: 'supporting' });
  });

  // Codex review on #540: the server may apply a newer edit than the one
  // this page listed. The form takes what the server says it wrote.
  it('adopts the values the server applied, not the edit the page listed', async () => {
    await openTideMedia();
    const review = screen.getByRole('region', { name: 'Edit waiting for review' });
    fetch.mockResolvedValueOnce(response({
      organizationId: 'tide-media',
      docPath: 'cmsOrganizations_drafts/tide-media',
      appliedFields: ['description', 'url'],
      applied: { description: 'A newer text the representative sent.', url: 'https://tide.example.org/new' },
    }));
    fireEvent.click(within(review).getByRole('button', { name: 'Apply to draft' }));
    await waitFor(() => expect(screen.getByLabelText('Description')).toHaveValue('A newer text the representative sent.'));
    expect(screen.getByLabelText('Website')).toHaveValue('https://tide.example.org/new');
  });

  it('expects the applied value when staff edit that field again before the listener brings it', async () => {
    await openTideMedia();
    const review = screen.getByRole('region', { name: 'Edit waiting for review' });
    fetch.mockResolvedValueOnce(response({
      organizationId: 'tide-media',
      docPath: 'cmsOrganizations_drafts/tide-media',
      appliedFields: ['description'],
      applied: { description: 'A newsroom for the whole coast.' },
    }));
    fireEvent.click(within(review).getByRole('button', { name: 'Apply to draft' }));
    await waitFor(() => expect(screen.getByLabelText('Description')).toHaveValue('A newsroom for the whole coast.'));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Staff wording.' } });
    fetch.mockResolvedValueOnce(response({ docId: 'tide-media', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toEqual({
      collection: 'cmsOrganizations', docId: 'tide-media', fields: { description: 'Staff wording.' }, expected: { description: 'A newsroom for the whole coast.' },
    });
  });

  it('expects the applied value when its snapshot reaches a field with new typing before Apply replies', async () => {
    await openTideMedia();
    let reply;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    const review = screen.getByRole('region', { name: 'Edit waiting for review' });
    const description = screen.getByLabelText('Description');
    fireEvent.click(within(review).getByRole('button', { name: 'Apply to draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.change(description, { target: { value: 'Staff wording.' } });
    const applied = 'A newsroom for the whole coast.';
    await pushOrganizations(LIVE, [{ ...DRAFTS[0], description: applied }]);
    await act(async () => reply(response({ applied: { description: applied } })));

    expect(description).toHaveValue('Staff wording.');
    fetch.mockResolvedValueOnce(response({ docId: 'tide-media', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toMatchObject({ fields: { description: 'Staff wording.' }, expected: { description: applied } });
  });

  it('asks before it overwrites a field staff changed since, then sends overwrite', async () => {
    await openTideMedia();
    const review = screen.getByRole('region', { name: 'Edit waiting for review' });
    fetch.mockResolvedValueOnce(refusal(
      409,
      'description: changed by staff since this edit was sent. Check it, then apply with overwrite.',
      'staff-changed',
    ));
    fireEvent.click(within(review).getByRole('button', { name: 'Apply to draft' }));
    expect(await within(review).findByText(/changed by staff since this edit was sent/)).toBeInTheDocument();
    fetch.mockResolvedValueOnce(response({ organizationId: 'tide-media', appliedFields: ['description', 'bio'] }));
    fireEvent.click(within(review).getByRole('button', { name: 'Apply and replace staff text' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toEqual({
      action: 'apply', organizationId: 'tide-media', overwrite: true, reviewed: { submittedAt: Date.parse('2026-10-20T10:00:00Z'), draftSavedAt: null },
    });
  });

  it('will not apply over unsaved text in the same field', async () => {
    await openTideMedia();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Typed by staff, not saved.' } });
    const review = screen.getByRole('region', { name: 'Edit waiting for review' });
    expect(within(review).getByRole('button', { name: 'Apply to draft' })).toBeDisabled();
    expect(review).toHaveTextContent('Save or undo your changes to Description first.');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('discards an edit after a confirmation', async () => {
    await openTideMedia();
    const review = screen.getByRole('region', { name: 'Edit waiting for review' });
    fireEvent.click(within(review).getByRole('button', { name: 'Discard this edit' }));
    const moment = screen.getByRole('region', { name: 'Discard the edit from ada@example.org' });
    fetch.mockResolvedValueOnce(response({ organizationId: 'tide-media' }));
    fireEvent.click(within(moment).getByRole('button', { name: 'Discard this edit' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toEqual({ action: 'discard', organizationId: 'tide-media', reviewed: { submittedAt: Date.parse('2026-10-20T10:00:00Z') } });
  });

  it('adds a representative by address and removes one after a confirmation', async () => {
    await openTideMedia();
    const reps = screen.getByRole('region', { name: 'Representatives' });
    fetch.mockResolvedValueOnce(response({ uid: 'uid-cy', organizationId: 'tide-media', changed: true }));
    fireEvent.change(within(reps).getByLabelText('Account address'), { target: { value: 'cy@example.org' } });
    fireEvent.click(within(reps).getByRole('button', { name: 'Add representative' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toEqual({ action: 'grant', organizationId: 'tide-media', email: 'cy@example.org' });
    expect(await within(reps).findByText('Representative added. They can edit this organization from their profile.')).toBeInTheDocument();

    fireEvent.click(within(reps).getByRole('button', { name: 'Remove ada@example.org' }));
    const moment = screen.getByRole('region', { name: 'Remove ada@example.org' });
    expect(moment).toHaveTextContent('Their edit waiting for review is discarded.');
    fetch.mockResolvedValueOnce(response({ uid: 'uid-ada', organizationId: 'tide-media', discardedEdit: true }));
    fireEvent.click(within(moment).getByRole('button', { name: 'Remove access' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toEqual({ action: 'revoke', uid: 'uid-ada' });
  });

  // Issue #1780.
  it('shows who waits for sign-in since when, copies the link for them, and removes them', async () => {
    await openTideMedia();
    const since = new Date('2026-10-20T10:00:00Z');
    const waiting = { id: 'waiting-abc', waiting: true, email: 'dee@example.org', organizationId: 'tide-media', grantedAt: { toDate: () => since } };
    const reps = screen.getByRole('region', { name: 'Representatives' });
    fetch.mockResolvedValueOnce(response({ waiting: true, organizationId: 'tide-media', changed: true }));
    fireEvent.change(within(reps).getByLabelText('Account address'), { target: { value: 'dee@example.org' } });
    fireEvent.click(within(reps).getByRole('button', { name: 'Add representative' }));
    expect(await within(reps).findByText(/^Representative added\. Their access starts when they sign in/)).toBeInTheDocument();
    await pushRepresentatives([...GRANTS, waiting]);
    expect(within(reps).getByText(`Waiting for sign-in since ${since.toLocaleString()}`)).toBeInTheDocument();
    // The account with access has no such line and no link to send.
    expect(within(reps).getAllByRole('button', { name: /^Copy sign-in link/ })).toHaveLength(1);

    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error('refused'));
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    const copy = within(reps).getByRole('button', { name: 'Copy sign-in link for dee@example.org' });
    fireEvent.click(copy);
    expect(await within(reps).findByText('Sign-in link copied. Send it to dee@example.org.')).toBeInTheDocument();
    const link = `${window.location.origin}/profile/organization`;
    expect(writeText).toHaveBeenCalledWith(link);
    fireEvent.click(copy);
    expect(await within(reps).findByText(`The link was not copied. Select and copy it here: ${link}`)).toBeInTheDocument();
    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', fetch);

    fireEvent.click(within(reps).getByRole('button', { name: 'Remove dee@example.org' }));
    const moment = screen.getByRole('region', { name: 'Remove dee@example.org' });
    expect(moment).toHaveTextContent('This person gets no access when they sign in.');
    fetch.mockResolvedValueOnce(response({ uid: 'waiting-abc', organizationId: 'tide-media', discardedEdit: false }));
    fireEvent.click(within(moment).getByRole('button', { name: 'Remove access' }));
    expect(await within(reps).findByText('dee@example.org no longer waits for access to this organization.')).toBeInTheDocument();
    expect(bodyOf(1)).toEqual({ action: 'revoke', uid: 'waiting-abc' });
  });

  it('names the server’s refusal of an address next to the field', async () => {
    await openTideMedia();
    const reps = screen.getByRole('region', { name: 'Representatives' });
    fetch.mockResolvedValueOnce(refusal(409, 'email: this account is turned off.', 'account-disabled'));
    const field = within(reps).getByLabelText('Account address');
    fireEvent.change(field, { target: { value: 'nobody@example.org' } });
    fireEvent.click(within(reps).getByRole('button', { name: 'Add representative' }));
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAccessibleDescription(expect.stringContaining('this account is turned off'));
  });
});

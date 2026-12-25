// The updates list and editor (issue #190), through the real App at the
// admin routes. The two listeners (adminSource.js) and fetch are mocked, so
// every endpoint call is read off the wire the page would send.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router';

const adminSubscriptions = new Map();
const adminErrors = new Map();
// When false, a listener reports only when a test pushes to it, so the
// loading state can be read.
let reportAtOnce = true;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    adminSubscriptions.set(name, onNext);
    adminErrors.set(name, onError);
    if (reportAtOnce) onNext([]);
    return () => adminSubscriptions.delete(name);
  },
}));
const configSubscriptions = new Map();
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext) => {
    configSubscriptions.set(docId, onNext);
    return () => configSubscriptions.delete(docId);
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
import { NEW_TAB_NOTE } from '../../components/ExternalLink.jsx';
import { markTourDone } from '../tourState.js';
import { waitForListener } from '../testListeners.js';

function response(body, status = 200) {
  return { ok: status < 400, status, json: async () => body };
}

let currentPath = null;
function LocationProbe() {
  currentPath = useLocation().pathname;
  return null;
}

async function renderAt(path, children = null) {
  render(
    <MemoryRouter
      initialEntries={[path]}
    >
      <App />
      <LocationProbe />
      {children}
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    // The page chunk owns these listeners; shell readiness does not prove it loaded.
    expect(adminSubscriptions.get('cmsUpdates')).toEqual(expect.any(Function));
    expect(adminSubscriptions.get('cmsUpdates_drafts')).toEqual(expect.any(Function));
  }, { timeout: 10_000 });
}

async function pushUpdates(live, drafts) {
  await waitForListener(adminSubscriptions, 'cmsUpdates', 'cmsUpdates_drafts');
  act(() => {
    adminSubscriptions.get('cmsUpdates')(live);
    adminSubscriptions.get('cmsUpdates_drafts')(drafts);
  });
}

function pushConfig(docId, doc) {
  act(() => {
    configSubscriptions.get(docId)(doc);
  });
}

const callsTo = (name) => fetch.mock.calls.filter(([url]) => String(url).endsWith(`/${name}`));
const bodyOf = (call) => JSON.parse(call[1].body);

const PUBLISHED = { id: 'published', title: 'Doors open at nine', body: 'Doors open.', publishAt: '2026-10-01T02:30:00Z', pinned: false, visible: true, revision: 1 };
const PUBLISHED_CLEAN = { ...PUBLISHED, status: 'clean' };
const EDITED_LIVE = { id: 'edited', title: 'Old wording', body: 'Old.', publishAt: '2026-09-20T12:00:00Z', pinned: true, visible: true, revision: 2 };
const EDITED_DRAFT = { ...EDITED_LIVE, title: 'New wording', status: 'dirty' };
const NEVER_PUBLISHED = { id: 'fresh', title: 'Not out yet', body: 'Soon.', publishAt: null, pinned: false, visible: false, status: 'dirty' };

beforeEach(() => {
  // The editor tour (issue #198) opens on a first visit and states the
  // record words this file reads; the account has already ended it.
  markTourDone('admin-1');
  adminSubscriptions.clear();
  adminErrors.clear();
  configSubscriptions.clear();
  reportAtOnce = true;
  currentPath = null;
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the updates list', () => {
  it('says it is loading until both revisions have reported', async () => {
    reportAtOnce = false;
    await renderAt('/admin/updates');
    // The page's own chunk loads first, then both listeners subscribe.
    await waitFor(() => expect(adminSubscriptions.has('cmsUpdates_drafts')).toBe(true));
    expect(screen.getByText('Loading updates…', { selector: '.loading-status__label' })).toBeInTheDocument();
    await waitForListener(adminSubscriptions, 'cmsUpdates');
    act(() => adminSubscriptions.get('cmsUpdates')([PUBLISHED]));
    expect(screen.getByText('Loading updates…', { selector: '.loading-status__label' })).toBeInTheDocument();
    await waitForListener(adminSubscriptions, 'cmsUpdates_drafts');
    act(() => adminSubscriptions.get('cmsUpdates_drafts')([PUBLISHED_CLEAN]));
    expect(screen.queryByText('Loading updates…', { selector: '.loading-status__label' })).toBeNull();
    expect(within(screen.getByRole('table')).getByRole('button', { name: PUBLISHED.title })).toBeInTheDocument();
  });

  it('offers the first update when there is none', async () => {
    await renderAt('/admin/updates');
    expect(await screen.findByRole('heading', { name: 'No updates yet' })).toBeInTheDocument();
    expect(screen.getByText('Write your first update.')).toBeInTheDocument();
    // One term: every control says "update", so the description does too.
    expect(screen.getByText("News and announcements for the Updates page.")).toBeInTheDocument();
    for (const link of screen.getAllByRole('link', { name: 'Write an update' })) {
      expect(link).toHaveAttribute('href', '/admin/updates/new/update');
    }
    expect(screen.getByText('0 updates')).toBeInTheDocument();
  });

  it('lists every update in the feed’s order with its state, date, and placement in words', async () => {
    await renderAt('/admin/updates');
    pushConfig('event', { timezone: 'America/Los_Angeles' });
    await pushUpdates([PUBLISHED, EDITED_LIVE], [PUBLISHED_CLEAN, EDITED_DRAFT, NEVER_PUBLISHED]);

    const table = screen.getByRole('table');
    const [, ...bodyRows] = within(table).getAllByRole('row');
    const cells = bodyRows.map((tr) => within(tr).getAllByRole('cell').map((td) => td.textContent));
    expect(cells).toEqual([
      ['New wording', 'September 20, 2026', 'None', 'Pinned', 'Live with unpublished changes'],
      // 02:30 UTC on 1 October is 30 September on the event's clock.
      ['Doors open at nine', 'September 30, 2026', 'None', 'By date', 'Live'],
      ['Not out yet', 'Undated', 'None', 'By date', 'DraftHidden from site'],
    ]);
    // A live update with nothing waiting shows no badge.
    expect(bodyRows[1].querySelector('.admin-status-badge')).toBeNull();
    // The row tint (draftRows.css, pinned in RecordList.test.jsx) keys on these
    // states: the edited live update and the draft are tinted, the clean one is not.
    expect(bodyRows.map((tr) => tr.querySelector('[data-record-state]')?.dataset.recordState ?? null)).toEqual(['dirty', null, 'draft']);
    // Each title opens its editor over the list.
    fireEvent.click(within(table).getByRole('button', { name: 'New wording' }));
    expect(currentPath).toBe('/admin/updates/edited');
    expect(screen.getByRole('dialog', { name: 'New wording' })).toBeInTheDocument();
  });

  it('publishes every dirty draft, and only those, through cmsPublish', async () => {
    await renderAt('/admin/updates');
    await pushUpdates([PUBLISHED, EDITED_LIVE], [PUBLISHED_CLEAN, EDITED_DRAFT, NEVER_PUBLISHED]);
    fetch.mockResolvedValueOnce(response({ results: { cmsUpdates: { published: ['edited', 'fresh'], skipped: [] } } }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' }));

    await waitFor(() => expect(callsTo('cmsPublish')).toHaveLength(1));
    expect(bodyOf(callsTo('cmsPublish')[0])).toEqual({
      collection: 'cmsUpdates', docIds: ['edited', 'fresh'], requestId: expect.any(String),
      reviewedAt: { cmsUpdates: { edited: null, fresh: null } },
    });
    expect(await screen.findByText('Published.', { selector: 'p[role="status"]' })).toBeInTheDocument();
  });

  // Codex review on #281 found this in the organizations list, which this
  // list shares a shape with: a resumed run is reported against the ids the
  // failed run asked for, not the drafts that are dirty now.
  it('reports a resumed publish against the ids the failed run asked for', async () => {
    await renderAt('/admin/updates');
    await pushUpdates([PUBLISHED, EDITED_LIVE], [PUBLISHED_CLEAN, EDITED_DRAFT, NEVER_PUBLISHED]);
    fetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: { code: 'publish-failed', message: 'Publish failed part-way.' }, queueId: 'queue-9' }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publish all (2)' }));
    const resume = await screen.findByRole('button', { name: 'Resume publish' });

    // A third update gains a draft after the failed run.
    await pushUpdates([PUBLISHED, EDITED_LIVE], [{ ...PUBLISHED, title: 'Doors open at ten', status: 'dirty' }, EDITED_DRAFT, NEVER_PUBLISHED]);
    fetch.mockResolvedValueOnce(response({ results: { cmsUpdates: { published: ['edited', 'fresh'], skipped: [] } } }));
    fireEvent.click(resume);
    expect(await screen.findByText('Published.', { selector: 'p[role="status"]' })).toBeInTheDocument();
    expect(bodyOf(callsTo('cmsPublish')[1])).toEqual({ queueId: 'queue-9' });
  });

  it('keeps the rows that arrived readable, with no notice, when the other listener fails', async () => {
    await renderAt('/admin/updates');
    await screen.findByRole('heading', { level: 1, name: 'Updates' });
    await waitFor(() => expect(adminSubscriptions.has('cmsUpdates_drafts')).toBe(true));
    await waitForListener(adminSubscriptions, 'cmsUpdates');
    act(() => {
      adminSubscriptions.get('cmsUpdates')([PUBLISHED]);
      adminErrors.get('cmsUpdates_drafts')(new Error('unavailable'));
    });
    // Rows on screen: the failure blocks nothing, so it is reported, not shown.
    expect(screen.queryByText(/could not refresh/)).toBeNull();
    expect(within(screen.getByRole('table')).getByRole('button', { name: PUBLISHED.title })).toBeInTheDocument();
  });

  it('says so while updates are off, since the site does not show them', async () => {
    await renderAt('/admin/updates');
    pushConfig('features', { updates: false });
    expect(screen.getByRole('switch', { name: 'Written updates' })).not.toBeChecked();
    pushConfig('features', { updates: true });
    expect(screen.getByRole('switch', { name: 'Written updates' })).toBeChecked();
  });
});

describe('the update editor', () => {
  it.each(['live', 'drafts'])('ignores cached revisions until both server answers arrive (%s first)', async (first) => {
    reportAtOnce = false;
    await renderAt('/admin/updates/edited');
    await waitForListener(adminSubscriptions, 'cmsUpdates');
    const nextLive = adminSubscriptions.get('cmsUpdates');
    await waitForListener(adminSubscriptions, 'cmsUpdates_drafts');
    const nextDrafts = adminSubscriptions.get('cmsUpdates_drafts');
    act(() => {
      nextLive([EDITED_LIVE], { fromCache: true });
      nextDrafts([], { fromCache: true });
    });
    expect(screen.queryByLabelText('Title')).toBeNull();
    act(() => {
      if (first === 'live') nextLive([EDITED_LIVE], { fromCache: false });
      else nextDrafts([EDITED_DRAFT], { fromCache: false });
    });
    expect(screen.queryByLabelText('Title')).toBeNull();
    act(() => {
      if (first === 'live') nextDrafts([EDITED_DRAFT], { fromCache: false });
      else nextLive([EDITED_LIVE], { fromCache: false });
    });
    expect(await screen.findByLabelText('Title')).toHaveValue(EDITED_DRAFT.title);
    act(() => nextDrafts([], { fromCache: true }));
    expect(screen.getByLabelText('Title')).toHaveValue(EDITED_DRAFT.title);

    fetch.mockResolvedValueOnce(response({ id: 'edited', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(1));
    expect(bodyOf(callsTo('cmsSaveUpdate')[0]).update.title).toBe(EDITED_DRAFT.title);
  });

  it('saves a new update as a draft only, and a retry after a failure reuses its id', async () => {
    await renderAt('/admin/updates/new/update');
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '  Room change  ' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'The clinic moves to Room B.' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-10-15' } });
    expect(screen.getByLabelText('Show this update when it is published')).toBeChecked();

    fetch.mockResolvedValueOnce(response({ error: { code: 'unavailable', message: 'The update could not be saved.' } }, 503));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText(/could not tell if the change was saved/)).toBeInTheDocument();

    fetch.mockResolvedValueOnce(response({ id: 'x', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(2));
    const [first, second] = callsTo('cmsSaveUpdate').map(bodyOf);
    expect(first.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(second.id).toBe(first.id);
    expect(second).toEqual({
      id: first.id,
      update: {
        title: 'Room change',
        body: 'The clinic moves to Room B.',
        publishAt: '2026-10-15T16:00:00.000Z',
        pinned: false,
        category: null,
        featured: false,
      },
      visible: true,
    });
    expect(callsTo('cmsPublish')).toHaveLength(0);
    expect(await screen.findByText('Draft saved. It is not live until you publish it.', { selector: 'p[role="status"]' })).toBeInTheDocument();
    // The editor moves to the update's own address and keeps the form.
    await waitFor(() => expect(currentPath).toBe(`/admin/updates/${first.id}`));
    expect(screen.getByLabelText('Title')).toHaveValue('  Room change  ');
    await pushUpdates([], [{ id: first.id, ...second.update, visible: true, status: 'dirty' }]);
    expect(screen.getByRole('heading', { level: 2, name: 'Room change' })).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByText('Draft', { selector: '[data-record-state]' })).toBeInTheDocument();
  });

  it('saves and publishes in that order, for a date a year ahead', async () => {
    await renderAt('/admin/updates/new/update');
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Next year' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Save the date.' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2027-10-15' } });
    fetch.mockImplementation(async (url, init) => {
      const { id, docIds } = JSON.parse(init.body);
      if (String(url).endsWith('/cmsSaveUpdate')) return response({ id, status: 'dirty', savedAt: 1790000000000 });
      return response({ results: { cmsUpdates: { published: docIds, skipped: [] } } });
    });
    const publish = screen.getByRole('button', { name: 'Publish', exact: true });
    // A future date never holds the publish action back.
    expect(publish).toBeEnabled();
    fireEvent.click(publish);

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/cmsSaveUpdate$/);
    expect(String(fetch.mock.calls[1][0])).toMatch(/\/cmsPublish$/);
    const saved = bodyOf(fetch.mock.calls[0]);
    expect(saved.update.publishAt).toBe('2027-10-15T16:00:00.000Z');
    expect(bodyOf(fetch.mock.calls[1])).toEqual({
      collection: 'cmsUpdates', docIds: [saved.id], reviewedAt: { cmsUpdates: { [saved.id]: 1790000000000 } },
    });
    expect(await screen.findByText('Published.', { selector: 'p[role="status"]' })).toBeInTheDocument();
  });

  it('keeps the draft and says so when the publish after a save fails, and the retry writes the same draft', async () => {
    await renderAt('/admin/updates/new/update');
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Retry me' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Body.' } });
    fetch
      .mockImplementationOnce(async (_url, init) => response({ id: JSON.parse(init.body).id, status: 'dirty' }))
      .mockResolvedValueOnce(response({ error: { code: 'unavailable', message: 'Publish failed.' } }, 503));
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    expect(await screen.findByText('The draft is saved, and it is not published')).toBeInTheDocument();
    const id = bodyOf(callsTo('cmsSaveUpdate')[0]).id;
    await waitFor(() => expect(currentPath).toBe(`/admin/updates/${id}`));
    // A save that the page refuses keeps the notice of what was stored.
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText('Fix 1 thing before saving.')).toBeInTheDocument();
    expect(screen.getByText('The draft is saved, and it is not published')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Retry me' } });

    fetch.mockImplementation(async (url, init) => {
      const body = JSON.parse(init.body);
      if (String(url).endsWith('/cmsSaveUpdate')) return response({ id: body.id, status: 'dirty' });
      return response({ results: { cmsUpdates: { published: body.docIds, skipped: [] } } });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    await waitFor(() => expect(callsTo('cmsPublish')).toHaveLength(2));
    expect(callsTo('cmsSaveUpdate').map(bodyOf).map((body) => body.id)).toEqual([id, id]);
  });

  it('describes the date in short sentences, capitalized after every stop', async () => {
    await renderAt('/admin/updates/new/update');
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    expect(screen.getByLabelText('Date')).toHaveAccessibleDescription(
      'The date shown to readers. A future date does not delay publishing.',
    );
  });

  it('refuses a save with no title or text, marks the fields, and moves focus to the first', async () => {
    await renderAt('/admin/updates/new/update');
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    // Nothing is marked before the first attempt.
    expect(screen.queryByText('Enter a title.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText('Enter a title.', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('Enter the text of the update.', { selector: 'p' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveFocus());
    expect(screen.getByLabelText('Title')).toHaveAttribute('aria-invalid', 'true');
    expect(fetch).not.toHaveBeenCalled();
    // The summary at the top lists both, and each line leads to its field.
    const summary = screen.getByText('Fix 2 things before saving.').closest('[role="alert"]');
    fireEvent.click(within(summary).getByRole('button', { name: 'Enter the text of the update.' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Text'));
    // A fixed field leaves the summary.
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Body.' } });
    expect(await screen.findByText('Fix 1 thing before saving.')).toBeInTheDocument();
  });

  // Review round, finding 3: a date control with only some of its parts
  // filled reports the value '' and validity.badInput. That is not a
  // blank date, and it must not save as undated.
  it('refuses a partly typed date, marks the field and moves focus to it, and saves once it is whole', async () => {
    await renderAt('/admin/updates/new/update');
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Half a date' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Body.' } });
    const date = screen.getByLabelText('Date');
    // jsdom has no date segments, so the browser's state is set by hand:
    // what Chromium reports for "10/dd/2026".
    Object.defineProperty(date, 'validity', { configurable: true, get: () => ({ badInput: true, valid: false }) });
    fireEvent.input(date, { target: { value: '' } });

    const save = screen.getByRole('button', { name: 'Save', exact: true });
    fireEvent.click(save);
    expect(await screen.findByText('Enter the full date, or clear the field.', { selector: 'p' })).toBeInTheDocument();
    expect(date).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(date).toHaveFocus());
    expect(save).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled();
    expect(fetch).not.toHaveBeenCalled();

    Object.defineProperty(date, 'validity', { configurable: true, get: () => ({ badInput: false, valid: true }) });
    fireEvent.input(date, { target: { value: '2026-10-15' } });
    expect(screen.queryByText('Enter the full date, or clear the field.', { selector: 'p' })).toBeNull();
    // The summary follows the field once it is whole.
    await waitFor(() => expect(screen.queryByText('Enter the full date, or clear the field.')).toBeNull());
    fetch.mockImplementation(async (_url, init) => response({ id: JSON.parse(init.body).id, status: 'dirty' }));
    fireEvent.click(save);
    await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(1));
    expect(bodyOf(callsTo('cmsSaveUpdate')[0]).update.publishAt).toBe('2026-10-15T16:00:00.000Z');
  });

  it('reads the date control’s state when the save is pressed, even with no input event before it', async () => {
    await renderAt('/admin/updates/new/update');
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Half a date' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Body.' } });
    Object.defineProperty(screen.getByLabelText('Date'), 'validity', {
      configurable: true,
      get: () => ({ badInput: true, valid: false }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    expect(await screen.findByText('Enter the full date, or clear the field.', { selector: 'p' })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('saves a draft on Enter in a one-line field: Save draft is the form’s first submit control', async () => {
    await renderAt('/admin/updates/new/update');
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    const title = screen.getByLabelText('Title');
    // A browser's implicit submission presses the form's first submit
    // button; jsdom does not implement it, so the test reads the structure
    // and submits the form the way the browser would.
    expect([...title.form.elements].find((control) => control.type === 'submit')).toBe(screen.getByRole('button', { name: 'Save', exact: true }));
    fireEvent.change(title, { target: { value: 'By keyboard' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Body.' } });
    fetch.mockImplementation(async (_url, init) => response({ id: JSON.parse(init.body).id, status: 'dirty' }));
    fireEvent.submit(title.form);
    await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(1));
    expect(callsTo('cmsPublish')).toHaveLength(0);
  });

  // Review round, finding 1: the two listeners report in no fixed order.
  // An update that is Live with unpublished changes must open with its
  // DRAFT, never with the live values that happened to arrive first.
  it('waits for both revisions before it fills the form, so a save keeps the unpublished draft', async () => {
    reportAtOnce = false;
    await renderAt('/admin/updates/edited');
    await waitFor(() => expect(adminSubscriptions.has('cmsUpdates_drafts')).toBe(true));
    const draft = { ...EDITED_DRAFT, body: 'New unpublished text.', category: 'Travel', featured: true };

    await waitForListener(adminSubscriptions, 'cmsUpdates');
    act(() => adminSubscriptions.get('cmsUpdates')([EDITED_LIVE]));
    // Only the live revision is in: no form yet, so nothing can be saved
    // from the live values.
    expect(screen.getByText('Loading update…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();

    await waitForListener(adminSubscriptions, 'cmsUpdates_drafts');
    act(() => adminSubscriptions.get('cmsUpdates_drafts')([draft]));
    expect(await screen.findByRole('heading', { level: 2, name: 'New wording' })).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByText('Live with unpublished changes', { selector: '[data-record-state]' })).toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveValue('New wording');
    expect(screen.getByLabelText('Text')).toHaveValue('New unpublished text.');
    expect(screen.getByLabelText('Category')).toHaveValue('Travel');
    expect(screen.getByLabelText('Feature this update at the head of the list')).toBeChecked();

    fetch.mockResolvedValueOnce(response({ id: 'edited', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(1));
    expect(bodyOf(callsTo('cmsSaveUpdate')[0]).update).toMatchObject({
      title: 'New wording',
      body: 'New unpublished text.',
      category: 'Travel',
      featured: true,
    });
  });

  it('does not open the form from the live revision alone when the drafts listener fails, and says why', async () => {
    reportAtOnce = false;
    await renderAt('/admin/updates/edited');
    await waitFor(() => expect(adminSubscriptions.has('cmsUpdates_drafts')).toBe(true));
    await waitForListener(adminSubscriptions, 'cmsUpdates');
    act(() => adminSubscriptions.get('cmsUpdates')([EDITED_LIVE]));
    act(() => adminErrors.get('cmsUpdates_drafts')(new Error('unavailable')));

    expect(screen.getByText(
      'This update could not load. Check your connection and try again.',
    )).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'No such update' })).toBeNull();

    // The listener's retry reports: the form opens with the draft.
    await waitForListener(adminSubscriptions, 'cmsUpdates_drafts');
    act(() => adminSubscriptions.get('cmsUpdates_drafts')([EDITED_DRAFT]));
    expect(await screen.findByLabelText('Title')).toHaveValue('New wording');
    expect(screen.queryByText(/We could not load this update/)).toBeNull();
  });

  it('opens an update whose id is `new` at /admin/updates/new, not the create form', async () => {
    await renderAt('/admin/updates/new');
    await pushUpdates([{ id: 'new', title: 'An update called new', body: 'b', publishAt: null, pinned: false, visible: true }], []);
    expect(await screen.findByRole('heading', { level: 2, name: 'An update called new' })).toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveValue('An update called new');
    expect(screen.getByRole('button', { name: 'Delete this update' })).toBeInTheDocument();
  });

  it('opens a seeded update, keeps its picture and blocks, and never sends its bookkeeping', async () => {
    await renderAt('/admin/updates/seeded');
    const seeded = {
      id: 'seeded',
      title: 'Seeded post',
      body: 'Body.',
      publishAt: '2026-09-12T13:00:00.000Z',
      pinned: true,
      visible: true,
      featuredImage: { url: 'demo/summit-gathering.webp', alt: 'A scene' },
      content: [
        { type: 'richtext', value: '<p>One</p>' },
        { type: 'richtext', value: '<p>Two</p>' },
        { type: 'button', label: 'Open the schedule', href: '/schedule' },
      ],
      seeded: true,
      seededAt: '2026-09-01T00:00:00.000Z',
      revision: 1,
      publishedBy: 'seed',
    };
    await pushUpdates([seeded], []);
    await screen.findByRole('heading', { level: 2, name: 'Seeded post' });
    expect(screen.queryByRole('heading', { name: 'Picture and blocks' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Pin this update to the top of the list')).toBeChecked();
    // The preview reads the draft on the public page, in a new tab.
    expect(screen.getByRole('link', { name: `Preview draft (${NEW_TAB_NOTE})` })).toHaveAttribute('href', '/updates/seeded?preview=1');

    fetch.mockResolvedValueOnce(response({ id: 'seeded', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(1));
    expect(bodyOf(callsTo('cmsSaveUpdate')[0])).toEqual({
      id: 'seeded',
      update: {
        title: 'Seeded post',
        body: 'Body.',
        publishAt: '2026-09-12T13:00:00.000Z',
        pinned: true,
        category: null,
        featured: false,
        featuredImage: seeded.featuredImage,
        content: seeded.content,
      },
      visible: true,
      // The opened values of the update keys, and none of the bookkeeping.
      expected: {
        title: 'Seeded post',
        body: 'Body.',
        publishAt: '2026-09-12T13:00:00.000Z',
        pinned: true,
        featuredImage: seeded.featuredImage,
        content: seeded.content,
      },
    });
  });

  it('deletes an update and returns to the list', async () => {
    await renderAt('/admin/updates/published');
    await pushUpdates([PUBLISHED], [PUBLISHED_CLEAN]);
    await screen.findByRole('heading', { level: 2, name: PUBLISHED.title });
    fetch.mockResolvedValueOnce(response({ entries: [{ revision: 1 }], nextCursor: null }));
    fetch.mockResolvedValueOnce(response({ id: 'published', deleted: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this update' }));
    expect(screen.getByText(/The live update and its draft are removed together/)).toBeInTheDocument();
    expect(await screen.findByText(/Published versions can be restored as a draft/)).toBeInTheDocument();
    expect(screen.getByText(/Unpublished edits are lost/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete this update' }));
    await waitFor(() => expect(callsTo('cmsDeleteUpdate')).toHaveLength(1));
    expect(bodyOf(callsTo('cmsDeleteUpdate')[0])).toEqual({
      id: 'published', expected: { edit: '["draft",null,null]', live: 1 },
    });
    await waitFor(() => expect(currentPath).toBe('/admin/updates'));
  });

  it('closes a created update after the listener has seen it and a later delete removes it', async () => {
    await renderAt('/admin/updates/new/update');
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '  Room change  ' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'The clinic moves to Room B.' } });
    fetch.mockImplementation(async (_url, init) => response({ id: JSON.parse(init.body).id, status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(1));
    const id = bodyOf(callsTo('cmsSaveUpdate')[0]).id;
    await waitFor(() => expect(currentPath).toBe(`/admin/updates/${id}`));
    // The listener has not reported the new draft. The form stays open.
    expect(screen.getByLabelText('Title')).toHaveValue('  Room change  ');
    expect(screen.queryByRole('heading', { name: 'No such update' })).toBeNull();

    await pushUpdates([], [{
      id,
      title: 'Room change',
      body: 'The clinic moves to Room B.',
      publishAt: null,
      pinned: false,
      visible: true,
      status: 'dirty',
    }]);
    // Adoption does not replace the text the operator typed.
    expect(screen.getByLabelText('Title')).toHaveValue('  Room change  ');

    await pushUpdates([], []);
    expect(await screen.findByRole('heading', { name: 'No such update' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save', exact: true })).toBeNull();
  });

  it('loads the created update again after viewing another update', async () => {
    function RecordLinks() {
      const { pathname } = useLocation();
      const [created, setCreated] = useState(null);
      return pathname === '/admin/updates/published'
        ? <Link to={created}>Return to created update</Link>
        : <Link to="/admin/updates/published" onClick={() => setCreated(pathname)}>Open the published update</Link>;
    }
    await renderAt('/admin/updates/new/update', <RecordLinks />);
    await screen.findByRole('heading', { level: 2, name: 'New update' });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Room change' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'The clinic moves to Room B.' } });
    fetch.mockImplementation(async (_url, init) => response({ id: JSON.parse(init.body).id, status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await screen.findByText('Draft saved. It is not live until you publish it.', { selector: '[role="status"]' });
    const { id } = bodyOf(callsTo('cmsSaveUpdate')[0]);
    await waitFor(() => expect(currentPath).toBe(`/admin/updates/${id}`));
    const saved = { ...NEVER_PUBLISHED, id, title: 'Room change', body: 'The clinic moves to Room B.' };
    await pushUpdates([PUBLISHED], [saved]);

    fireEvent.click(screen.getByRole('link', { name: 'Open the published update' }));
    await screen.findByRole('heading', { level: 2, name: PUBLISHED.title });
    expect(screen.queryByText('Draft saved. It is not live until you publish it.', { selector: '[role="status"]' })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Return to created update' }));
    await screen.findByRole('heading', { level: 2, name: 'Room change' });
    expect(screen.getByLabelText('Text')).toHaveValue(saved.body);
  });

  it.each(['late success', 'late lost reply', 'already lost reply'])(
    'keeps each update’s save state separate after a %s',
    async (outcome) => {
      await renderAt('/admin/updates/edited', <>
        <Link to="/admin/updates/published">Open published update</Link>
        <Link to="/admin/updates/edited">Open edited update</Link>
      </>);
      await pushUpdates([PUBLISHED, EDITED_LIVE], [PUBLISHED_CLEAN, EDITED_DRAFT]);
      await screen.findByRole('heading', { level: 2, name: EDITED_DRAFT.title });

      let finishFirstSave;
      const firstSave = new Promise((resolve, reject) => {
        finishFirstSave = outcome === 'late success'
          ? () => resolve(response({ id: EDITED_DRAFT.id, status: 'dirty' }))
          : () => reject(new TypeError('Failed to fetch'));
      });
      // A lost reply is retried automatically with the same key; every try loses it.
      const attempts = outcome === 'late success' ? 1 : 4;
      for (let i = 0; i < attempts; i += 1) fetch.mockReturnValueOnce(firstSave);
      const saveButton = () => screen.getByRole('button', { name: 'Save', exact: true });
      const unknownMessage = /could not tell if this was saved|have not heard back about this save/i;
      const savedMessage = 'Draft saved. It is not live until you publish it.';

      fireEvent.click(saveButton());
      await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(1));
      expect(screen.getByRole('button', { name: 'Saving draft…', exact: true })).toBeDisabled();
      if (outcome === 'already lost reply') {
        await act(async () => finishFirstSave());
        expect(screen.getByText(unknownMessage)).toBeInTheDocument();
        expect(saveButton()).toBeEnabled();
      }

      fireEvent.click(screen.getByRole('link', { name: 'Open published update' }));
      await screen.findByRole('heading', { level: 2, name: PUBLISHED.title });
      expect(saveButton()).toBeEnabled();
      expect(screen.queryByText(unknownMessage)).not.toBeInTheDocument();

      if (outcome !== 'already lost reply') await act(async () => finishFirstSave());
      expect(saveButton()).toBeEnabled();
      expect(screen.queryByText(unknownMessage)).not.toBeInTheDocument();
      expect(screen.queryByText(savedMessage)).not.toBeInTheDocument();

      fetch.mockResolvedValueOnce(response({ id: PUBLISHED.id, status: 'dirty' }));
      fireEvent.click(saveButton());
      await screen.findByText(savedMessage, { selector: '[role="status"]' });
      expect(callsTo('cmsSaveUpdate').map((call) => bodyOf(call).id)).toEqual([...Array(attempts).fill(EDITED_DRAFT.id), PUBLISHED.id]);

      if (outcome !== 'late success') {
        fireEvent.click(screen.getByRole('link', { name: 'Open edited update' }));
        expect(await screen.findByText(unknownMessage)).toBeInTheDocument();
        // The person may save again. The save names what the form opened, so
        // the server can refuse to overwrite a newer change.
        fetch.mockResolvedValueOnce(response({ id: EDITED_DRAFT.id, status: 'dirty' }));
        fireEvent.click(saveButton());
        await screen.findByText(savedMessage, { selector: '[role="status"]' });
        expect(screen.queryByText(unknownMessage)).not.toBeInTheDocument();
        expect(bodyOf(callsTo('cmsSaveUpdate').at(-1))).toMatchObject({ id: EDITED_DRAFT.id, expected: { title: EDITED_DRAFT.title } });
      }
    },
  );

  it('closes the form when a loaded update is deleted, so a save cannot write it back', async () => {
    await renderAt('/admin/updates/published');
    await pushUpdates([PUBLISHED], [PUBLISHED_CLEAN]);
    await screen.findByRole('heading', { level: 2, name: PUBLISHED.title });
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Typed, not saved' } });
    await pushUpdates([], []);
    expect(await screen.findByRole('heading', { name: 'No such update' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save', exact: true })).toBeNull();
    // Nothing is left to save, so closing does not ask.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(currentPath).toBe('/admin/updates'));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends the update as opened, and keeps the typing on an edit conflict until theirs is loaded', async () => {
    await renderAt('/admin/updates/published');
    await pushUpdates([PUBLISHED], [PUBLISHED_CLEAN]);
    await screen.findByRole('heading', { level: 2, name: PUBLISHED.title });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Typed title' } });
    const theirs = { ...PUBLISHED_CLEAN, title: 'Their title', status: 'dirty' };
    await pushUpdates([PUBLISHED], [theirs]);

    fetch.mockResolvedValueOnce(response({ error: { code: 'edit-conflict', message: 'title: changed.', fields: ['title'] } }, 409));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(bodyOf(callsTo('cmsSaveUpdate')[0]).expected).toEqual({
      title: PUBLISHED.title, body: PUBLISHED.body, publishAt: PUBLISHED.publishAt, pinned: false,
    });
    expect(screen.getByLabelText('Title')).toHaveValue('Typed title');

    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Their title');
    expect(screen.queryByText('Someone else changed this while you were editing')).toBeNull();
  });

  it('saves mine over only the refused field, and resumes the publish that met the conflict', async () => {
    await renderAt('/admin/updates/published');
    await pushUpdates([PUBLISHED], [PUBLISHED_CLEAN]);
    await screen.findByRole('heading', { level: 2, name: PUBLISHED.title });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Typed title' } });
    // Someone else changes the title and the text; this editor changed only the title.
    await pushUpdates([PUBLISHED], [{ ...PUBLISHED_CLEAN, title: 'Their title', body: 'Their text.', status: 'dirty' }]);

    fetch.mockResolvedValueOnce(response({ error: { code: 'edit-conflict', message: 'title: changed.', fields: ['title'] } }, 409));
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    await screen.findByText('Someone else changed this while you were editing');
    fetch.mockImplementation(async (url, init) => {
      const { id, docIds } = JSON.parse(init.body);
      if (String(url).endsWith('/cmsSaveUpdate')) return response({ id, status: 'dirty' });
      return response({ results: { cmsUpdates: { published: docIds, skipped: [] } } });
    });
    const details = screen.getByText('See their version').closest('details');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    fireEvent.click(screen.getByRole('button', { name: 'Save mine anyway' }));

    await waitFor(() => expect(callsTo('cmsPublish')).toHaveLength(1));
    const retry = bodyOf(callsTo('cmsSaveUpdate')[1]);
    expect(retry.update.title).toBe('Typed title');
    expect(retry.expected).toMatchObject({ title: 'Their title', body: PUBLISHED.body });
  });

  it('says an unknown update does not exist', async () => {
    await renderAt('/admin/updates/ghost');
    expect(await screen.findByRole('heading', { name: 'No such update' })).toBeInTheDocument();
    expect(screen.getByText('This update is no longer available. Choose another update.')).toBeInTheDocument();
  });

  it('says on the open update that updates are off, and draws no preview link', async () => {
    await renderAt('/admin/updates/published');
    await pushUpdates([PUBLISHED], [PUBLISHED_CLEAN]);
    pushConfig('features', { updates: false });
    await screen.findByRole('heading', { level: 2, name: PUBLISHED.title });
    expect(screen.getByText(/Written updates are off/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Preview draft/ })).toBeNull();
  });
});

describe('the category and the featured flag (issue 191)', () => {
  const TAGGED = {
    id: 'tagged', title: 'Arrival notes', body: 'Trains.', publishAt: '2026-09-08T15:00:00Z',
    pinned: true, featured: true, category: 'Travel', visible: true, revision: 1,
  };

  it('lists a category and a featured placement in words', async () => {
    await renderAt('/admin/updates');
    await pushUpdates([TAGGED, { ...PUBLISHED, featured: true }], [{ ...TAGGED, status: 'clean' }, { ...PUBLISHED_CLEAN, featured: true }]);
    const [, ...bodyRows] = within(screen.getByRole('table')).getAllByRole('row');
    const cells = bodyRows.map((tr) => within(tr).getAllByRole('cell').map((td) => td.textContent));
    expect(cells.map((row) => row.slice(2, 4))).toEqual([
      ['Travel', 'Featured and pinned'],
      ['None', 'Featured'],
    ]);
  });

  it('says what Pin and Feature will do, and which featured update leads (issue 2010)', async () => {
    await renderAt('/admin/updates/published');
    await pushUpdates([TAGGED, PUBLISHED], [{ ...TAGGED, status: 'clean' }, PUBLISHED_CLEAN]);
    await screen.findByRole('heading', { level: 2, name: 'Doors open at nine' });
    expect(screen.getByText('This update will be listed by its date, newest first.')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Feature this update at the head of the list'));
    expect(screen.getByText('“Arrival notes” will stay under “Featured”, because it is pinned. This update will be listed by its date, newest first.')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Pin this update to the top of the list'));
    // Pinned too, and newer than the other featured update, so this one leads.
    expect(screen.getByText('This update will appear alone under “Featured”, above the whole list.')).toBeInTheDocument();
  });

  it('round trips a category and the featured flag through the editor', async () => {
    await renderAt('/admin/updates/tagged');
    await pushUpdates([TAGGED, { ...PUBLISHED, category: 'Program' }], [{ ...TAGGED, status: 'clean' }, { ...PUBLISHED_CLEAN, category: 'Program' }]);
    await screen.findByRole('heading', { level: 2, name: 'Arrival notes' });
    const category = screen.getByLabelText('Category');
    expect(category).toHaveValue('Travel');
    expect(category).toHaveAttribute('maxlength', '24');
    expect(category).toHaveAccessibleDescription('An optional topic, such as Travel or Program.');
    // The categories in use are offered as suggestions.
    const list = document.getElementById(category.getAttribute('list'));
    expect([...list.querySelectorAll('option')].map((option) => option.value)).toEqual(['Program', 'Travel']);
    const featured = screen.getByLabelText('Feature this update at the head of the list');
    expect(featured).toBeChecked();

    fireEvent.change(category, { target: { value: ' Travel and arrival notes ' } });
    fireEvent.click(featured);
    fetch.mockResolvedValueOnce(response({ id: 'tagged', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(1));
    expect(bodyOf(callsTo('cmsSaveUpdate')[0]).update).toMatchObject({ category: 'Travel and arrival notes', featured: false });

    fireEvent.change(category, { target: { value: '' } });
    fetch.mockResolvedValueOnce(response({ id: 'tagged', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(callsTo('cmsSaveUpdate')).toHaveLength(2));
    expect(bodyOf(callsTo('cmsSaveUpdate')[1]).update).toMatchObject({ category: null });
  });

  it('refuses a category over 24 characters before sending, and focuses the field', async () => {
    await renderAt('/admin/updates/tagged');
    await pushUpdates([TAGGED], []);
    await screen.findByRole('heading', { level: 2, name: 'Arrival notes' });
    // maxLength stops typing; a value set another way is still checked.
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'x'.repeat(25) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText('Use 24 characters or fewer.', { selector: 'p' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Category')).toHaveFocus());
    expect(fetch).not.toHaveBeenCalled();
  });

  it('marks the category field with the server’s refusal', async () => {
    await renderAt('/admin/updates/tagged');
    await pushUpdates([TAGGED], []);
    await screen.findByRole('heading', { level: 2, name: 'Arrival notes' });
    fetch.mockResolvedValueOnce(response({
      error: { code: 'invalid-argument', message: 'Invalid update: category: use 24 characters or fewer on one line, or clear it.' },
    }, 400));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText('This was not saved')).toBeInTheDocument();
    expect(screen.getByLabelText('Category')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Category')).toHaveAccessibleDescription(/Category: use 24 characters or fewer on one line, or clear it\./);
    fireEvent.click(screen.getByRole('button', { name: 'Category: use 24 characters or fewer on one line, or clear it.' }));
    expect(screen.getByLabelText('Category')).toHaveFocus();
    // The page's own list replaces the server's.
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(screen.getByRole('alert')).toHaveTextContent('Fix 1 thing before saving.');
    expect(screen.queryByText('This was not saved')).toBeNull();
    expect(screen.getByLabelText('Category')).not.toHaveAttribute('aria-invalid');
  });
});

// The desk's shell (docs/plans/2026-08-27-admin-identity-story.md, amended
// by docs/plans/2026-09-10-admin-editorial-desk.md).
//
// Three things are pinned here, and each one is a rule a reviewer would
// otherwise have to eyeball:
//
//   1. The admin reads the admin-* tokens ONLY. No brand utility survives in
//      the shell chrome — that is the greppable form of "the admin stops
//      mirroring the client theme" (brief §5.2).
//   2. The open docket is a grouped standing list on the dark rail. Its
//      desktop collapsed state keeps named icons, and the current item carries four
//      signals rather than colour alone: the leading-edge marker, the bold
//      weight, the filled ground, and aria-current="page". Its groups fold,
//      and the rail collapses on a wide screen (issue #477).
//   3. The client's two elements are the job mark and the accent, and
//      nothing else on this surface belongs to the client.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const configSubscriptions = new Map();
const commandEditorRecords = new Map();
const commandEditorSubscriptions = new Map();
vi.mock('../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext) => {
    configSubscriptions.set(docId, onNext);
    return () => configSubscriptions.delete(docId);
  },
}));
vi.mock('../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));
vi.mock('./adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext) => {
    if (!commandEditorSubscriptions.has(name)) commandEditorSubscriptions.set(name, new Set());
    commandEditorSubscriptions.get(name).add(onNext);
    onNext(commandEditorRecords.get(name) ?? []);
    return () => commandEditorSubscriptions.get(name)?.delete(onNext);
  },
}));
// The signed-in account. The tour's stored mark is per account, so the one
// test that ends it with a refusing store signs in as its own account.
let signedInUid = 'admin-1';
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  onAuthStateChanged: (_auth, next) => {
    next({ uid: signedInUid, email: 'admin@example.org', getIdToken: async () => 'id-token' });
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

import App from '../App.jsx';
import {
  ADMIN_DESKTOP_VIEWPORT,
  ADMIN_TIERS,
  DOCKET,
  tierScope,
  activeGroupId,
  adminCrumbs,
  choicesOnArrival,
  docketForTier,
  docketGroupOpen,
  sectionTier,
  tierReaches,
} from './AdminLayout.jsx';
import {
  DOCKET_GROUPS_KEY,
  RAIL_COLLAPSED_KEY,
  forgetLayoutMemory,
} from './layoutPreference.js';
// Mocked for every file in src/test/setup.js; steered here for the banner.
import { subscribePendingCounts } from './pendingCountsSource.js';
import { markTourDone, readTourDone } from './tourState.js';
import { markWhatsNewSeen, whatsNewStorageKey } from './whatsNewSeen.js';
import { readCommandRecents, rememberCommandRecord } from './commandMenuRecents.js';

async function renderAdmin(path = '/admin/pages') {
  const result = render(
    <MemoryRouter
      initialEntries={[path]}
    >
      <App />
    </MemoryRouter>,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  // The admin area is a lazy chunk behind Suspense.
  // Two waits, not one: the lazy admin chunk, and then the admin probe the
  // gate holds on (AdminGate renders "Checking your access…" until it
  // answers). Waiting only for the chunk lets an assertion run while the
  // gate is still checking, which is a flake under load, not a bug.
  await waitFor(
    () => {
      expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    },
    // The admin chunk now pulls the whole public app in with it (the theme
    // editor's frame renders real pages), so the first mount in a file can
    // outrun the default budget on a loaded machine.
    { timeout: 5000 },
  );
  return result;
}

async function confirmCommandDraft(collection, docId, fields) {
  const name = `${collection}_drafts`;
  const docs = [{ id: docId, ...fields, status: 'dirty' }];
  commandEditorRecords.set(name, docs);
  await act(async () => {
    for (const notify of commandEditorSubscriptions.get(name) ?? []) notify(docs);
  });
}

/** The shell chrome only: the docket and its furniture, never the page. */
function shellChrome(container) {
  const room = container.querySelector('.admin-room').cloneNode(true);
  room.querySelector('#admin-content')?.remove();
  return room;
}

/** Open every closed docket group, so each link can be reached by role. */
function openEveryGroup() {
  for (const head of document.querySelectorAll('.admin-docket-group-toggle[aria-expanded="false"]')) {
    fireEvent.click(head);
  }
}

beforeEach(() => {
  signedInUid = 'admin-1';
  configSubscriptions.clear();
  commandEditorRecords.clear();
  commandEditorSubscriptions.clear();
  window.localStorage.removeItem(RAIL_COLLAPSED_KEY);
  window.localStorage.removeItem(DOCKET_GROUPS_KEY);
  window.localStorage.removeItem(whatsNewStorageKey('admin-1'));
  forgetLayoutMemory();
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the admin shell', () => {
  // Each case renders the whole admin, so each test checks one thing (the
  // test time budget): the new form is kept, the recents follow confirmed
  // saves, and Find work reopens a recent record.
  const COMMAND_CASES = [
    ['sessions', 'new/session', 'Public title', [['Public description', 'Welcome.'], ['Day', 'day-1'], ['Start time', '09:00'], ['End time', '10:00']], 'Save draft'],
    ['timeline', 'new/entry', 'Title', [['Year', '2026']], 'Save'],
  ];
  const OTHER_RECORD = { id: 'other-command-record', title: 'Other command record', year: 2025, dayId: 'day-1', description: 'Other.', startTime: '11:00', endTime: '12:00' };

  async function openCommandEditor(section, path) {
    signedInUid = `command-create-${section}`;
    commandEditorRecords.set(section === 'sessions' ? 'cmsSchedule' : 'cmsTimeline', [OTHER_RECORD]);
    rememberCommandRecord(signedInUid, { to: `/admin/${section}/other-command-record`, label: 'Other command record' });
    await renderAdmin(`/admin/${section}/${path}`);
    await act(async () => configSubscriptions.get('event')?.({ days: [{ id: 'day-1', label: 'Day one' }] }));
  }

  it.each(COMMAND_CASES)('keeps a newly created %s form before its listener reports the row, and lists it in recents only then', async (section, createPath, field, otherFields, saveName) => {
    await openCommandEditor(section, createPath);
    fireEvent.change(await screen.findByLabelText(field, { exact: true }), { target: { value: 'Created command record' } });
    for (const [label, value] of otherFields) fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
    globalThis.fetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: saveName }));
    await screen.findByRole('button', { name: saveName });
    await waitFor(() => expect(screen.getByLabelText(field, { exact: true })).toHaveValue('Created command record'));
    expect(await screen.findAllByText('Draft saved. It is not live until you publish it.')).not.toHaveLength(0);
    expect(String(globalThis.fetch.mock.calls[0][0])).toMatch(/\/cmsCreateContent$/);
    const created = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    const to = `/admin/${section}/${encodeURIComponent(created.docId)}`;
    expect(readCommandRecents(signedInUid).find((record) => record.to === to)).toBeUndefined();
    await confirmCommandDraft(created.collection, created.docId, created.fields);
    expect(readCommandRecents(signedInUid).find((record) => record.to === to)?.label).toBe('Created command record');
  });

  it.each(COMMAND_CASES)('updates a newly created %s record, with the edit, on the save after its row arrives', async (section, createPath, field, otherFields, saveName) => {
    await openCommandEditor(section, createPath);
    fireEvent.change(await screen.findByLabelText(field, { exact: true }), { target: { value: 'Created command record' } });
    for (const [label, value] of otherFields) fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
    globalThis.fetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: saveName }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    const created = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    await waitFor(() => expect(screen.getByRole('button', { name: saveName })).toBeEnabled());
    await confirmCommandDraft(created.collection, created.docId, created.fields);
    fireEvent.change(screen.getByLabelText(field, { exact: true }), { target: { value: 'Updated command record' } });
    fireEvent.click(screen.getByRole('button', { name: saveName }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(String(globalThis.fetch.mock.calls[1][0])).toMatch(/\/cmsUpdateContent$/);
    const updated = JSON.parse(globalThis.fetch.mock.calls[1][1].body);
    expect(updated.docId).toBe(created.docId);
    // The edit itself goes out with the update.
    expect(updated.fields.title).toBe('Updated command record');
  });

  it.each(COMMAND_CASES)('renames a %s record in recents only once its update is confirmed', async (section, createPath, field, otherFields, saveName) => {
    await openCommandEditor(section, 'other-command-record');
    const to = `/admin/${section}/other-command-record`;
    await waitFor(() => expect(screen.getByLabelText(field, { exact: true })).toHaveValue('Other command record'));
    fireEvent.change(screen.getByLabelText(field, { exact: true }), { target: { value: 'Updated command record' } });
    expect(readCommandRecents(signedInUid).find((record) => record.to === to)?.label).toBe('Other command record');
    globalThis.fetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: saveName }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    expect(String(globalThis.fetch.mock.calls[0][0])).toMatch(/\/cmsUpdateContent$/);
    const updated = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(updated.docId).toBe('other-command-record');
    expect(readCommandRecents(signedInUid).find((record) => record.to === to)?.label).toBe('Other command record');
    await confirmCommandDraft(updated.collection, updated.docId, updated.fields);
    expect(readCommandRecents(signedInUid).find((record) => record.to === to)?.label).toBe('Updated command record');
  });

  it.each(COMMAND_CASES)('opens a recent %s record from Find work', async (section, createPath, field) => {
    await openCommandEditor(section, createPath);
    await screen.findByLabelText(field, { exact: true });
    // A record in a side panel closes first: Find work never opens over a dialog.
    const panel = screen.queryByRole('dialog');
    if (panel) {
      fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    fireEvent.click(screen.getByRole('button', { name: 'Find work' }));
    fireEvent.click(screen.getByRole('option', { name: 'Other command record Recent record' }));
    await waitFor(() => expect(screen.getByLabelText(field, { exact: true })).toHaveValue('Other command record'));
  });

  it('keeps the organization publish error across create-to-edit before the created row arrives', async () => {
    signedInUid = 'command-create-organization';
    await renderAdmin('/admin/organizations/new/organization');
    fireEvent.change(await screen.findByLabelText('Name', { exact: true }), { target: { value: 'Command organization' } });
    let finishPublish;
    globalThis.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
      .mockImplementationOnce(() => new Promise((resolve) => { finishPublish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Name', { exact: true })).toHaveValue('Command organization');
    await act(async () => finishPublish({ ok: false, status: 503, json: async () => ({ error: { code: 'unavailable', message: 'Publishing is unavailable.' } }) }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The draft is saved, and it is not published');
    expect(screen.getByRole('alert')).toHaveTextContent('Publishing is unavailable.');
    expect(readCommandRecents(signedInUid)).toEqual([]);
    const created = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(created.fields.name).toBe('Command organization');
    await confirmCommandDraft(created.collection, created.docId, created.fields);
    expect(readCommandRecents(signedInUid)).toEqual([{ to: '/admin/organizations/command-organization', label: 'Command organization' }]);
    expect(screen.getByRole('alert')).toHaveTextContent('Publishing is unavailable.');
    globalThis.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(3));
    expect(String(globalThis.fetch.mock.calls[2][0])).toMatch(/\/cmsUpdateContent$/);
    expect(JSON.parse(globalThis.fetch.mock.calls[2][1].body)).toEqual({
      collection: 'cmsOrganizations', docId: 'command-organization', fields: {},
    });
  });

  it.each([
    ['organizations', 'cmsOrganizations', 'Name', { tier: 'partner', order: 0, visible: true }, 'name'],
    ['timeline', 'cmsTimeline', 'Title', { year: 2026, description: '', visible: true }, 'title'],
  ])('loads the destination record when Find work switches between two %s editors', async (section, collection, field, values, labelField) => {
    signedInUid = `command-editor-${section}`;
    commandEditorRecords.set(collection, [
      { id: 'command-first', ...values, [labelField]: 'First command record' },
      { id: 'command-second', ...values, [labelField]: 'Second command record' },
    ]);
    rememberCommandRecord(signedInUid, { to: `/admin/${section}/command-second`, label: 'Second command record' });
    await renderAdmin(`/admin/${section}/command-first`);
    expect(await screen.findByLabelText(field, { exact: true })).toHaveValue('First command record');
    // A record in a side panel covers the rail, so it closes first.
    const panel = screen.queryByRole('dialog', { name: 'First command record' });
    if (panel) fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Find work' }));
    fireEvent.click(screen.getByRole('option', { name: 'Second command record Recent record' }));
    await waitFor(() => expect(screen.getByLabelText(field, { exact: true })).toHaveValue('Second command record'));
    expect(screen.getByRole('heading', { level: panel ? 2 : 1, name: 'Second command record' })).toBeInTheDocument();
    expect(readCommandRecents(signedInUid).find((record) => record.to === `/admin/${section}/command-first`)?.label).toBe('First command record');
    expect(readCommandRecents(signedInUid)[0]).toEqual({ to: `/admin/${section}/command-second`, label: 'Second command record' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('opens Find work from the rail and a text-field shortcut, and leaves an existing dialog alone', async () => {
    await renderAdmin('/admin/pages');
    const trigger = screen.getByRole('button', { name: 'Find work' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Find work' });
    expect(within(dialog).getByRole('option', { name: /Pages Content/ })).toHaveAttribute('href', '/admin/pages');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    const text = document.createElement('textarea');
    document.querySelector('#admin-content').append(text);
    text.focus();
    const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
    fireEvent.keyDown(text, { key: 'k', metaKey: mac, ctrlKey: !mac });
    expect(screen.getByRole('dialog', { name: 'Find work' })).toHaveAttribute('open');
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Search sections and recent records' }), { key: 'Escape' });
    expect(text).toHaveFocus();
    const other = document.createElement('dialog');
    document.body.append(other);
    other.showModal();
    fireEvent.keyDown(other, { key: 'k', metaKey: mac, ctrlKey: !mac });
    expect(screen.queryByRole('dialog', { name: 'Find work' })).not.toBeInTheDocument();
    other.close();
    other.remove();
  });

  it('opens the docket at the same pixel breakpoint that hides Menu', () => {
    expect(ADMIN_DESKTOP_VIEWPORT).toBe('(min-width: 1024px)');
  });

  it('names the current section for case-insensitive and encoded admin routes', async () => {
    for (const path of ['/admin/Pages', '/admin/%50ages', '/Admin/pages', '/%41dmin/pages']) {
      const { container, unmount } = await renderAdmin(path);
      const summary = container.querySelector('.admin-mobile-docket__toggle');
      expect(within(summary).getByText('Pages')).toHaveAttribute('title', 'Pages');
      unmount();
    }
  });

  it('uses one compact phone bar and a full-width grouped menu sheet', async () => {
    const original = window.matchMedia;
    const originalBodyOverflow = document.body.style.overflow;
    let desktop = false;
    const desktopListeners = new Set();
    window.matchMedia = vi.fn((query) => ({
      get matches() {
        return query === ADMIN_DESKTOP_VIEWPORT ? desktop : false;
      },
      addEventListener: (type, listener) => {
        if (query === ADMIN_DESKTOP_VIEWPORT && type === 'change') desktopListeners.add(listener);
      },
      removeEventListener: (type, listener) => {
        if (type === 'change') desktopListeners.delete(listener);
      },
    }));
    const setDesktop = (next) => {
      desktop = next;
      act(() => {
        desktopListeners.forEach((listener) => listener({ matches: next }));
      });
    };
    try {
      const { container } = await renderAdmin('/admin/pages');
      const rail = container.querySelector('.admin-rail');
      vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(new window.DOMRect(0, 0, 320, 84));
      const docket = rail.querySelector('.admin-mobile-docket');
      const summary = docket.querySelector('.admin-mobile-docket__toggle');
      // The sheet renders only while open (#1932).
      const sheetOf = () => docket.querySelector('.admin-mobile-docket__content');
      const navOf = () => within(docket).getByRole('navigation', { name: 'Admin sections' });
      const expectOpen = () => expect(summary).toHaveAttribute('aria-expanded', 'true');
      const expectClosed = () => {
        expect(summary).toHaveAttribute('aria-expanded', 'false');
        expect(sheetOf()).toBeNull();
      };

      expect(rail.className).toContain('min-h-14');
      expect(rail.className).toContain('flex-wrap');
      expect(within(rail).getByText('NC Local')).toBeInTheDocument();
      expect(within(summary).getByText('Pages')).toBeInTheDocument();
      expect(summary).toHaveAccessibleName(/, open menu$/);
      expect(summary.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expectClosed();
      fireEvent.click(summary);
      expectOpen();
      const sheet = sheetOf();
      let nav = navOf();
      expect(sheet.className).toMatch(/\bfixed\b/);
      expect(sheet.className).toContain('top-[var(--admin-phone-bar-height,3.5rem)]');
      expect(sheet.className).toContain('bottom-0');

      for (const group of nav.children) {
        expect(group.className).not.toContain('flex-wrap');
      }
      for (const list of nav.querySelectorAll('ul')) {
        expect(list.className).toContain('flex-col');
      }
      for (const link of nav.querySelectorAll('a')) {
        expect(link.parentElement.className).toContain('w-full');
        expect(link.className).toContain('w-full');
        expect(link.className).toContain('min-h-admin-control');
      }
      expect(docket).toContainElement(screen.getByText('admin@example.org'));
      expect(docket).toContainElement(screen.getByRole('button', { name: 'Sign out' }));
      fireEvent.click(summary);
      expectClosed();

      // Stand in for an already-open media dialog, which owns body overflow.
      document.body.style.overflow = 'hidden';
      fireEvent.click(summary);
      expectOpen();
      await waitFor(() =>
        expect(container.querySelector('#admin-content')).toHaveAttribute('inert'),
      );
      // The scroll lock is applied in an effect after the sheet opens.
      await waitFor(() => expect(document.documentElement.style.overflow).toBe('hidden'));
      expect(rail.style.getPropertyValue('--admin-phone-bar-height')).toBe('84px');
      // A media dialog owns body overflow. If it closes while this sheet is
      // open, closing the sheet must not restore the dialog's stale lock.
      document.body.style.overflow = '';
      fireEvent.click(summary);
      await waitFor(() => expect(document.documentElement.style.overflow).toBe(''));
      expect(rail.style.getPropertyValue('--admin-phone-bar-height')).toBe('');
      expect(document.body.style.overflow).toBe('');

      fireEvent.click(summary);
      await waitFor(() => expect(document.documentElement.style.overflow).toBe('hidden'));
      nav = navOf();
      const pagesLink = within(nav).getByRole('link', { name: 'Pages' });
      pagesLink.focus();
      fireEvent.click(pagesLink);
      await waitFor(expectClosed);
      expect(summary).toHaveFocus();

      fireEvent.click(summary);
      await waitFor(expectOpen);
      await waitFor(() => expect(container.querySelector('#admin-content')).toHaveAttribute('inert'));
      nav = navOf();
      // Sessions is under Program, which a reader on Pages has not opened.
      fireEvent.click(within(nav).getByRole('button', { name: 'Program' }));
      const sessions = within(nav).getByRole('link', { name: 'Sessions' });
      sessions.focus();
      fireEvent.keyDown(sessions, { key: 'Tab' });
      fireEvent.keyDown(sessions, { key: 'Tab', shiftKey: true });
      expectOpen();
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      const dialogButton = document.createElement('button');
      dialogButton.type = 'button';
      dialogButton.textContent = 'Close detail';
      dialog.append(dialogButton);
      document.body.append(dialog);
      dialogButton.focus();
      fireEvent.keyDown(dialogButton, { key: 'Escape' });
      expectOpen();
      dialog.remove();
      sessions.focus();
      fireEvent.keyDown(sessions, { key: 'Escape' });
      await waitFor(expectClosed);
      expect(summary).toHaveFocus();
      expect(container.querySelector('#admin-content')).not.toHaveAttribute('inert');
      await waitFor(() => expect(document.documentElement.style.overflow).toBe(''));
      fireEvent.click(summary);
      await waitFor(() => expect(document.documentElement.style.overflow).toBe('hidden'));
      fireEvent.keyDown(summary, { key: 'Escape' });
      await waitFor(expectClosed);
      expect(summary).toHaveFocus();

      fireEvent.click(summary);
      await waitFor(() => expect(summary).toHaveAccessibleName(/, close menu$/));
      expectOpen();
      nav = navOf();
      fireEvent.click(within(nav).getByRole('link', { name: 'Sessions' }));
      expect(await within(summary).findByText('Sessions')).toBeInTheDocument();
      await waitFor(expectClosed);
      expect(summary).toHaveFocus();
      fireEvent.click(summary);
      await waitFor(() => expect(summary).toHaveAccessibleName(/, close menu$/));
      expectOpen();
      setDesktop(true);
      await waitFor(() => expect(document.documentElement.style.overflow).toBe(''));
      expect(container.querySelector('#admin-content')).not.toHaveAttribute('inert');
      expectOpen();
      fireEvent.keyDown(summary, { key: 'Escape' });
      expectOpen();
      setDesktop(false);
      await waitFor(() => expect(document.documentElement.style.overflow).toBe('hidden'));
      expect(container.querySelector('#admin-content')).toHaveAttribute('inert');
      fireEvent.keyDown(summary, { key: 'Escape' });
      await waitFor(expectClosed);
      expect(summary).toHaveFocus();
      expect(document.documentElement.style.overflow).toBe('');
    } finally {
      document.body.style.overflow = originalBodyOverflow;
      if (original) window.matchMedia = original;
      else delete window.matchMedia;
    }
  });

  it('reads the admin tokens only — no client brand utility reaches the room', async () => {
    const { container } = await renderAdmin();
    const html = shellChrome(container).innerHTML;

    // The client's palette, the client's faces, and the client's radius.
    expect(html).not.toMatch(/brand-(primary|accent|surface|ink)/);
    expect(html).not.toMatch(/\bfont-(heading|body|data|mono)\b/);
    expect(html).not.toMatch(/rounded-brand/);
    // What it uses instead.
    expect(html).toMatch(/admin-rail-ground/);
    expect(html).toMatch(/font-admin-(ui|data)/);
  });

  it('marks What’s new until this person has opened it', async () => {
    const link = () => screen.getByRole('link', { name: 'What’s new' });
    const { unmount } = await renderAdmin();
    expect(link()).toHaveAccessibleDescription('New features to read');
    unmount();
    markWhatsNewSeen('admin-1');
    await renderAdmin();
    expect(link()).not.toHaveAccessibleDescription();
  });

  it('sets the docket as the Overview and six named groups of words, not a tab row', async () => {
    await renderAdmin();
    const nav = screen.getByRole('navigation', { name: 'Admin sections' });
    openEveryGroup();

    // Group heads are folios on a hairline, not headings above a heading.
    // The lead group (the Overview, issue #179) has no label and no folio.
    const folios = [...nav.querySelectorAll('.admin-folio')].map((el) => el.textContent);
    expect(folios).toEqual(DOCKET.filter((group) => group.label).map((group) => group.label));
    expect(folios).toEqual([
      'Content',
      'Program',
      'Registration and tickets',
      'Communications',
      'Operations',
      'Settings',
    ]);
    expect(DOCKET[0]).toMatchObject({ id: 'lead', label: null });
    // The Overview is the first link on the rail.
    expect(nav.querySelector('a')).toHaveTextContent('Overview');
    expect(nav.querySelector('a')).toHaveAttribute('href', '/admin/overview');
    for (const group of docketForTier('operator')) {
      for (const item of group.items) {
        // Absolute, so a section reached from another section is not a dead
        // route: a relative `to` resolves against the current location here.
        expect(screen.getByRole('link', { name: item.label })).toHaveAttribute(
          'href',
          `/admin/${item.to}`,
        );
      }
    }
    // Every docket destination has a text label and its own link.
    expect(nav.querySelectorAll('a')).toHaveLength(35);
    expect(screen.getByRole('link', { name: 'Scheduled reminders' })).toHaveAttribute('href', '/admin/reminders');
    expect(screen.getByRole('link', { name: 'Updates' })).toHaveAttribute('href', '/admin/updates');
    expect(screen.getByRole('link', { name: 'Unpublished changes' })).toHaveAttribute(
      'href',
      '/admin/unpublished',
    );
    expect(nav.querySelector('svg')).toBeNull();
    expect(nav.querySelector('img')).toBeNull();
    for (const link of nav.querySelectorAll('a')) {
      expect(link.textContent.trim().length).toBeGreaterThan(0);
    }
  });

  it('marks the operator’s position with four signals, never colour alone', async () => {
    await renderAdmin('/admin/branding');
    const active = screen.getByRole('link', { name: 'Branding' });

    expect(active).toHaveAttribute('aria-current', 'page');
    expect(active.className).toContain('border-admin-nav-active-marker');
    expect(active.className).toContain('font-bold');
    expect(active.className).toContain('bg-admin-rail-current');

    // And an inactive item carries none of them.
    openEveryGroup();
    const inactive = screen.getByRole('link', { name: 'Media' });
    expect(inactive).not.toHaveAttribute('aria-current');
    expect(inactive.className).toContain('border-transparent');
  });

  it('carries the client logo as the job mark: one height, on a paper tile', async () => {
    const { container } = await renderAdmin();
    await act(async () => {
      configSubscriptions.get('theme')({ logos: { mark: 'branding/mark.svg' } });
      await Promise.resolve();
    });
    const mark = shellChrome(container).querySelector('img');

    expect(mark.getAttribute('src')).toBe('/branding/mark.svg');
    // Decorative: the short name beside it is the readable answer to "which
    // deployment am I in".
    expect(mark.getAttribute('alt')).toBe('');
    expect(mark.className).toContain('h-7');
    expect(mark.className).not.toMatch(/border|rounded|shadow/);
    // The tile under it is the one light thing on the rail, and it is a tint
    // on the raised ground — never a shadow.
    expect(mark.parentElement.className).toContain('bg-admin-ground-raised');
    expect(mark.parentElement.className).not.toMatch(/shadow/);
  });

  it('keeps the signed-in identity in the data face', async () => {
    await renderAdmin();
    expect(screen.getByText('admin@example.org').className).toContain('font-admin-data');
  });

  // The tiers (issue #186): one declaration per docket item, read in two
  // places — the rail and the route.
  it('declares a tier on every docket item, and every tier is one the server knows', () => {
    for (const group of DOCKET) {
      for (const item of group.items) {
        expect(ADMIN_TIERS, `${item.to} declares a tier`).toContain(item.tier);
      }
    }
    expect(ADMIN_TIERS).toEqual(['operator', 'staff']);
  });

  it('groups Registration form with tickets and keeps the operator sections restricted', () => {
    expect(DOCKET.find((group) => group.id === 'registration').items.map((item) => item.label)).toEqual([
      'Attendees', 'Ticketing', 'Registration form', 'Invoices', 'Badges',
    ]);
    expect(DOCKET.find((group) => group.id === 'settings').items.map((item) => item.label)).toEqual([
      'Event', 'Features', 'Branding', 'Email design', 'Web address', 'Access',
    ]);
    const byTier = (tier) =>
      DOCKET.flatMap((group) => group.items).filter((item) => item.tier === tier && !item.feature).map((item) => item.to);
    expect(byTier('operator')).toEqual(['registration-form', 'features', 'branding', 'web-address', 'access']);
    expect(byTier('staff')).toEqual([
      'overview', 'setup', 'whats-new',
      'pages', 'coming-soon', 'updates', 'timeline', 'media', 'materials', 'versions', 'unpublished',
      'sessions', 'pitches', 'speakers', 'organizations',
      'attendees', 'ticketing', 'invoices', 'badges',
      'announcements', 'reminders', 'live-updates', 'email-log',
      'import', 'feedback', 'feed-moderation', 'change-requests', 'data-export',
      'settings', 'email-design',
    ]);
  });

  it('reads a route’s tier from its docket entry, owning every path under the section', () => {
    expect(sectionTier('/admin/branding')).toBe('operator');
    expect(sectionTier('/admin/overview')).toBe('staff');
    expect(sectionTier('/admin/pages')).toBe('staff');
    expect(sectionTier('/admin/announcements')).toBe('staff');
    // The email log is staff visible (issue #183).
    expect(sectionTier('/admin/email-log')).toBe('staff');
    // Scheduled reminders are staff work (issue #518); the section owns the
    // page under it.
    expect(sectionTier('/admin/reminders/scheduled')).toBe('staff');
    // Change requests are staff work (issue #188). An undeclared item would
    // fall to the operator and lock staff out of their own queue.
    expect(sectionTier('/admin/change-requests')).toBe('staff');
    // So is the record import: it writes drafts through the editors' validators.
    expect(sectionTier('/admin/import')).toBe('staff');
    // Version history is staff work, the record route under it too (issue #195).
    expect(sectionTier('/admin/versions')).toBe('staff');
    expect(sectionTier('/admin/versions/cmsContent/x')).toBe('staff');
    // So is the list of unpublished changes (issue #196).
    expect(sectionTier('/admin/unpublished')).toBe('staff');
    expect(sectionTier('/admin/pages/new')).toBe('staff');
    expect(sectionTier('/admin/sessions/abc')).toBe('staff');
    // The organizations list and editor are content, so staff work (#192).
    expect(sectionTier('/admin/organizations')).toBe('staff');
    expect(sectionTier('/admin/organizations/new/organization')).toBe('staff');
    // Updates is content work (issue #190), its editors included.
    expect(sectionTier('/admin/updates')).toBe('staff');
    expect(sectionTier('/admin/updates/new/update')).toBe('staff');
    // The timeline list and editor are content, so staff work (#194).
    expect(sectionTier('/admin/timeline')).toBe('staff');
    expect(sectionTier('/admin/timeline/new/entry')).toBe('staff');
    expect(sectionTier('/admin')).toBeNull();
    expect(sectionTier('/admin/')).toBeNull();
  });

  it('normalises the segment the way the router matches it, and fails closed on a path no staff section owns', () => {
    // React Router matches routes case-insensitively, so /admin/Branding
    // renders the Branding page; the tier lookup must see the same section.
    expect(sectionTier('/admin/Branding')).toBe('operator');
    expect(sectionTier('/admin/ACCESS')).toBe('operator');
    expect(sectionTier('/admin/%41ccess')).toBe('operator');
    expect(sectionTier('/admin/Pages/new')).toBe('staff');
    // An /admin path no staff-tier section owns is the operator's — the
    // same default an undeclared docket item takes.
    expect(sectionTier('/admin/nope')).toBe('operator');
    expect(sectionTier('/admin/%E0%A4%A')).toBe('operator');
    // The PREFIX matches case-insensitively and decoded too, so it is read
    // the same way — the whole pathname is normalised, not one segment.
    expect(sectionTier('/Admin/branding')).toBe('operator');
    expect(sectionTier('/ADMIN/Branding')).toBe('operator');
    expect(sectionTier('/%41dmin/%42randing')).toBe('operator');
    expect(sectionTier('/Admin/pages')).toBe('staff');
    expect(sectionTier('/Admin')).toBeNull();
    // A segment that decodes to a slash, or an empty segment before more
    // path, is nothing the docket owns: the operator's.
    expect(sectionTier('/admin/%2Fbranding')).toBe('operator');
    expect(sectionTier('/admin//branding')).toBe('operator');
  });

  it('names each tier’s sections once, in the rail’s own words, Event included for staff', () => {
    const labels = (predicate) =>
      DOCKET.flatMap((group) => group.items).filter(predicate).map((item) => item.label);
    const staffLabels = labels((item) => item.tier === 'staff' && !item.feature);
    const operatorLabels = labels((item) => item.tier === 'operator');
    expect(tierScope().staff).toBe(
      `${staffLabels.slice(0, -1).join(', ')} and ${staffLabels.at(-1)}`,
    );
    expect(tierScope().staff).toContain('Event');
    expect(tierScope().operatorOnly).toBe('Registration form, Features, Branding, Web address and Access');
    expect(operatorLabels).toEqual(['Registration form', 'Features', 'Branding', 'Web address', 'Access']);
  });

  it('lets an operator reach everything, staff reach staff only, and an undeclared tier reach nothing but operators', () => {
    expect(tierReaches('operator', 'operator')).toBe(true);
    expect(tierReaches('operator', 'staff')).toBe(true);
    expect(tierReaches('staff', 'staff')).toBe(true);
    expect(tierReaches('staff', 'operator')).toBe(false);
    expect(tierReaches(null, 'staff')).toBe(false);
    // A forgotten declaration closes a section, the same default the
    // server's requireAdmin takes.
    expect(tierReaches('staff', undefined)).toBe(false);
    expect(tierReaches('operator', undefined)).toBe(true);
  });

  it('draws the staff docket without the operator sections and drops an emptied group', () => {
    const staffDocket = docketForTier('staff');
    expect(staffDocket.map((group) => group.id)).toEqual([
      'lead',
      'content',
      'program',
      'registration',
      'communications',
      'operations',
      'settings',
    ]);
    expect(staffDocket[0].items.map((item) => item.to)).toEqual(['overview', 'setup', 'whats-new']);
    expect(staffDocket.at(-1).items.map((item) => item.to)).toEqual(['settings', 'email-design']);
    // Events is on the rail only where the site turned it on.
    const events = (features) => docketForTier('operator', features).flatMap((group) => group.items).some((item) => item.to === 'events');
    expect([events({ events: true }), events({ events: false }), events()]).toEqual([true, false, false]);
    expect(docketForTier(null)).toEqual([]);
  });

  it('draws no conference section on a site that runs only small events, and names the site there', () => {
    const docket = docketForTier('operator', { events: true });
    expect(docket.map((group) => [group.label, group.items.map((item) => item.label)])).toEqual([
      [null, ['Overview', 'Set up your site', 'What’s new']],
      ['Content', ['Pages', 'Coming-soon page', 'Updates', 'Timeline', 'Media', 'Version history', 'Unpublished changes']],
      ['Program', ['Events']],
      ['Payments', ['Invoices']],
      ['Communications', ['Announcements', 'Event email list', 'Email log']],
      ['Operations', ['Feedback', 'Change requests', 'Data export']],
      ['Settings', ['Site', 'Features', 'Branding', 'Email design', 'Web address', 'Access']],
    ]);
    expect(tierScope({ events: true }).staff).toMatch(/Events, Invoices, .* Site and Email design$/);
  });

  // A phone that runs scripts: the menu sheet starts closed, so the count
  // shows in the bar. (Without matchMedia the shell keeps the sheet open.)
  const asPhone = () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn(() => ({
      matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    }));
    return () => { window.matchMedia = original; };
  };

  // The unpublished count (issue #196) is a mark in the rail head that opens
  // the list. Its slot keeps its size at zero, and nothing sits above the
  // stone in main any more.
  it('shows the unpublished count in the shell bar, linked to the list', async () => {
    const restore = asPhone();
    vi.mocked(subscribePendingCounts).mockImplementation((_initialize, onNext) => {
      onNext({ cmsContent: 1, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 });
      return () => {};
    });
    try {
      const { container } = await renderAdmin('/admin/pages');
      const count = await screen.findByRole('link', { name: '1 unpublished change' });
      expect(count).toHaveAttribute('href', '/admin/unpublished');
      expect(count).toHaveAttribute('data-pending-total', '1');
      // A phone in this test: the mark sits in the top bar beside Menu.
      expect(count.closest('.admin-rail')).not.toBeNull();
      expect(count.closest('.admin-rail__job')).toBeNull();
      expect(screen.queryByRole('complementary', { name: 'Unpublished changes' })).toBeNull();
      const main = container.querySelector('main#admin-content');
      expect(main.querySelector('.admin-pending-count')).toBeNull();
      // The docket link keeps its words.
      fireEvent.click(container.querySelector('.admin-mobile-docket__toggle'));
      expect(screen.getByRole('link', { name: 'Unpublished changes' })).toHaveTextContent(/^Unpublished changes$/);
    } finally {
      restore();
      vi.mocked(subscribePendingCounts).mockImplementation((_initialize, onNext) => {
        onNext({ cmsContent: 0, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 });
        return () => {};
      });
    }
  });

  it('takes the phone count out of the bar while the menu sheet is open', async () => {
    const restore = asPhone();
    vi.mocked(subscribePendingCounts).mockImplementation((_initialize, onNext) => {
      onNext({ cmsContent: 1, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 });
      return () => {};
    });
    try {
      const { container } = await renderAdmin('/admin/pages');
      expect(await screen.findByRole('link', { name: '1 unpublished change' })).toBeInTheDocument();
      fireEvent.click(container.querySelector('.admin-mobile-docket__toggle'));
      await waitFor(() => expect(screen.queryByRole('link', { name: '1 unpublished change' })).toBeNull());
      // Its announcements stay: a change while the sheet is open is heard.
      expect(container.querySelector('.admin-rail > [aria-live="polite"]')).not.toBeNull();
    } finally {
      restore();
      vi.mocked(subscribePendingCounts).mockImplementation((_initialize, onNext) => {
        onNext({ cmsContent: 0, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 });
        return () => {};
      });
    }
  });

  it('holds the count slot at zero and announces a change of the count once', async () => {
    const restore = asPhone();
    let push;
    vi.mocked(subscribePendingCounts).mockImplementation((_initialize, onNext) => {
      push = onNext;
      onNext({ cmsContent: 0, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 });
      return () => {};
    });
    try {
      const { container } = await renderAdmin('/admin/pages');
      const slot = container.querySelector('.admin-rail > .admin-pending-count');
      expect(slot).not.toBeNull();
      expect(within(slot).queryByRole('link')).toBeNull();
      act(() => push({ cmsContent: 2, cmsPages: 1, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 }));
      expect(await screen.findByRole('link', { name: '3 unpublished changes' })).toBeInTheDocument();
      expect(container.querySelector('.admin-rail > [aria-live="polite"]')).toHaveTextContent('3 unpublished changes.');
    } finally {
      restore();
      vi.mocked(subscribePendingCounts).mockImplementation((_initialize, onNext) => {
        onNext({ cmsContent: 0, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 });
        return () => {};
      });
    }
  });

  it('holds the account controls at the control height on every pointer', async () => {
    // The two ways out sit at the foot of the rail and are used constantly.
    // A button holds the control height everywhere (2.75rem), so touch gets
    // its 44px without a coarse-pointer special case.
    await renderAdmin();
    const viewSite = screen.getByRole('link', { name: 'View site' });
    expect(viewSite).toHaveAttribute('href', '/');
    expect(viewSite).toHaveAttribute('target', '_blank');
    expect(viewSite).toHaveAttribute('rel', 'noopener');
    expect(viewSite).toHaveAccessibleDescription('Opens in a new tab.');
    expect(viewSite.className).toContain(
      'min-h-admin-control',
    );
    expect(screen.getByRole('button', { name: 'Sign out' }).className).toContain(
      'min-h-admin-control',
    );
  });
});

// The editor tour (issue #198) is shell chrome: it opens on a first visit,
// sits inside the stone above the page, and ends from any step.
describe('the editor tour in the shell', () => {
  const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
  const tourPanel = () => screen.findByRole('complementary', { name: 'Admin tour' });
  // The tour is a lazy chunk. Before asserting it is ABSENT, let that chunk
  // load, so an open tour would have had every chance to draw.
  const settleTourChunk = () =>
    act(async () => {
      await import('./components/AdminTour.jsx');
      await Promise.resolve();
    });

  beforeEach(() => {
    window.localStorage.clear();
    signedInUid = 'admin-1';
  });

  it('opens on a first visit inside the stone, above the page heading, without taking the focus', async () => {
    const { container } = await renderAdmin('/admin/pages');
    const tour = await tourPanel();
    // Before the page: the first thing in the stone.
    expect(container.querySelector('.admin-stone').firstElementChild).toBe(tour);
    const heading = within(tour).getByRole('heading', { level: 2, name: 'Welcome to the admin panel' });
    // An operator reaches seven groups: a welcome, seven steps, and the last.
    const stepLine = within(tour).getByText('Step 1 of 9');
    expect(heading.compareDocumentPosition(stepLine) & FOLLOWING).toBeTruthy();
    const pageHeading = await screen.findByRole('heading', { level: 1, name: 'Pages' });
    expect(tour.compareDocumentPosition(pageHeading) & FOLLOWING).toBeTruthy();
    expect(heading).not.toHaveFocus();
  });

  it('stays closed for an account that has ended it in this browser', async () => {
    markTourDone('admin-1');
    await renderAdmin('/admin/pages');
    await screen.findByRole('heading', { level: 1, name: 'Pages' });
    await settleTourChunk();
    expect(screen.queryByRole('complementary', { name: 'Admin tour' })).toBeNull();
  });

  it('ends from End tour: it stores the mark, closes, and gives the focus to Take the tour', async () => {
    await renderAdmin('/admin/pages');
    const tour = await tourPanel();
    fireEvent.click(within(tour).getByRole('button', { name: 'End tour' }));
    expect(screen.queryByRole('complementary', { name: 'Admin tour' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Take the tour' })).toHaveFocus();
    expect(readTourDone('admin-1')).toBe(true);
  });

  it('returns focus to the visible Menu when a first phone tour ends with the docket closed', async () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      await renderAdmin('/admin/pages');
      const tour = await tourPanel();
      const menu = document.querySelector('.admin-mobile-docket__toggle');
      expect(menu).toHaveAttribute('aria-expanded', 'false');

      fireEvent.click(within(tour).getByRole('button', { name: 'End tour' }));

      expect(screen.queryByRole('complementary', { name: 'Admin tour' })).toBeNull();
      expect(menu).toHaveFocus();
      expect(readTourDone('admin-1')).toBe(true);
    } finally {
      if (original) window.matchMedia = original;
      else delete window.matchMedia;
    }
  });

  it('closes the phone menu before opening the tour, then returns focus to Menu', async () => {
    markTourDone('admin-1');
    await renderAdmin('/admin/pages');
    const menu = document.querySelector('.admin-mobile-docket__toggle');
    // Without matchMedia the shell starts with the sheet open.
    expect(menu).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() =>
      expect(document.querySelector('#admin-content')).toHaveAttribute('inert'),
    );
    const takeTour = screen.getByRole('button', { name: 'Take the tour' });
    // First in the rail foot's button row, and a rail control like its neighbours.
    expect(takeTour.parentElement.firstElementChild).toBe(takeTour);
    expect(takeTour.className).toContain('min-h-admin-control');
    fireEvent.click(takeTour);
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('#admin-content')).not.toHaveAttribute('inert');
    const heading = await screen.findByRole('heading', { level: 2, name: 'Welcome to the admin panel' });
    await waitFor(() => expect(heading).toHaveFocus());
    fireEvent.keyDown(heading, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: 'Admin tour' })).toBeNull();
    expect(menu).toHaveFocus();
  });

  it('stays on screen, at its step, while the reader opens the section it names', async () => {
    await renderAdmin('/admin/pages');
    const tour = await tourPanel();
    fireEvent.click(within(tour).getByRole('button', { name: 'Next' }));
    expect(within(tour).getByText('Step 2 of 9')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Updates' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Updates' })).toBeInTheDocument();
    expect(within(await tourPanel()).getByText('Step 2 of 9')).toBeInTheDocument();
  });

  it('still ends, for the life of the tab, when the browser refuses its store', async () => {
    signedInUid = 'admin-refused-store';
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      const first = await renderAdmin('/admin/pages');
      const tour = await tourPanel();
      fireEvent.click(within(tour).getByRole('button', { name: 'End tour' }));
      expect(screen.queryByRole('complementary', { name: 'Admin tour' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Take the tour' })).toHaveFocus();
      first.unmount();

      // A fresh shell in the same tab (the reader went to the site and back).
      await renderAdmin('/admin/pages');
      await screen.findByRole('heading', { level: 1, name: 'Pages' });
      await settleTourChunk();
      expect(screen.queryByRole('complementary', { name: 'Admin tour' })).toBeNull();
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });
});

describe('folding groups and the hiding rail, issue 477', () => {
  /** A wide screen: every min-width query matches. */
  const wideScreen = () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn((query) => ({
      matches: /min-width/.test(query),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    return () => {
      if (original) window.matchMedia = original;
      else delete window.matchMedia;
    };
  };
  const head = (name) =>
    within(screen.getByRole('navigation', { name: 'Admin sections' })).getByRole('button', { name });
  const storedGroups = () => JSON.parse(window.localStorage.getItem(DOCKET_GROUPS_KEY) ?? '{}');

  beforeEach(() => {
    signedInUid = 'admin-1';
    markTourDone('admin-1');
  });

  it('names the group that holds a section, and none for a path no section owns', () => {
    expect(activeGroupId(DOCKET, '/admin/pages/new')).toBe('content');
    expect(activeGroupId(DOCKET, '/admin/Sessions')).toBe('program');
    expect(activeGroupId(DOCKET, '/admin/ticketing')).toBe('registration');
    expect(activeGroupId(DOCKET, '/admin/email-log')).toBe('communications');
    expect(activeGroupId(DOCKET, '/admin/data-export')).toBe('operations');
    expect(activeGroupId(DOCKET, '/admin/branding')).toBe('settings');
    expect(activeGroupId(DOCKET, '/admin/overview')).toBe('lead');
    expect(activeGroupId(DOCKET, '/admin/nope')).toBeNull();
    // A staff docket has no Branding item, so the refused route opens nothing.
    expect(activeGroupId(docketForTier('staff'), '/admin/settings')).toBe('settings');
    expect(activeGroupId(docketForTier('staff'), '/admin/branding')).toBeNull();
  });

  it('names the rail group over a list and links back to the list from a record', () => {
    expect(adminCrumbs(DOCKET, '/admin/speakers')).toEqual([{ label: 'Program' }]);
    expect(adminCrumbs(DOCKET, '/admin/speakers/')).toEqual([{ label: 'Program' }]);
    expect(adminCrumbs(DOCKET, '/admin/speakers/abc')).toEqual([
      { label: 'Program' },
      { label: 'Speakers', to: '/admin/speakers' },
    ]);
    expect(adminCrumbs(DOCKET, '/admin/settings')).toEqual([{ label: 'Settings' }]);
    // The lead group has no name, and a path no section owns has no place.
    expect(adminCrumbs(DOCKET, '/admin/overview')).toEqual([]);
    expect(adminCrumbs(DOCKET, '/admin/nope/1')).toEqual([]);
  });

  it('opens a group by the reader’s choice first, then for the current page or one visited', () => {
    const content = DOCKET.find((group) => group.id === 'content');
    const lead = DOCKET[0];
    const none = { choices: {}, visited: new Set(), activeId: null };
    expect(docketGroupOpen(lead, none)).toBe(true);
    expect(docketGroupOpen(content, none)).toBe(false);
    expect(docketGroupOpen(content, { ...none, activeId: 'content' })).toBe(true);
    expect(docketGroupOpen(content, { ...none, visited: new Set(['content']) })).toBe(true);
    expect(docketGroupOpen(content, { ...none, choices: { content: true } })).toBe(true);
    expect(docketGroupOpen(content, { ...none, choices: { content: false }, activeId: 'content' })).toBe(false);
  });

  it('drops a closed choice for the group a reader arrives in, and keeps every other choice', () => {
    const choices = { content: false, program: true, settings: false };
    expect(choicesOnArrival(choices, 'content')).toEqual({ program: true, settings: false });
    expect(choicesOnArrival(choices, 'program')).toBe(choices);
    expect(choicesOnArrival(choices, null)).toBe(choices);
  });

  it('folds each group behind a real button, with the current page’s group open', async () => {
    await renderAdmin('/admin/branding');
    const nav = screen.getByRole('navigation', { name: 'Admin sections' });
    // The Overview has no head and is always there.
    expect(within(nav).getByRole('link', { name: 'Overview' })).toBeVisible();
    for (const group of DOCKET.filter((entry) => entry.label)) {
      const button = head(group.label);
      expect(button.tagName).toBe('BUTTON');
      expect(button).toHaveAttribute('type', 'button');
      const list = document.getElementById(button.getAttribute('aria-controls'));
      expect(list.tagName).toBe('UL');
      const open = group.id === 'settings';
      expect(button).toHaveAttribute('aria-expanded', String(open));
      if (open) expect(list).not.toHaveAttribute('hidden');
      else expect(list).toHaveAttribute('hidden');
    }
    expect(within(nav).getByRole('link', { name: 'Branding' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).queryByRole('link', { name: 'Pages' })).toBeNull();

    // Opening a group is a press of its head, by pointer or by keyboard.
    const content = head('Content');
    content.focus();
    fireEvent.click(content);
    expect(content).toHaveAttribute('aria-expanded', 'true');
    expect(content).toHaveFocus();
    expect(within(nav).getByRole('link', { name: 'Pages' })).toBeInTheDocument();
    expect(storedGroups()).toEqual({ content: true });
  });

  it('names the current page in the head when the reader closes its group', async () => {
    await renderAdmin('/admin/branding');
    const settings = head('Settings');
    fireEvent.click(settings);
    expect(settings).toHaveAttribute('aria-expanded', 'false');
    // jsdom spaces the hidden phrase off from the word; a browser does not.
    expect(settings).toHaveAccessibleName(/^Settings ?, current page: Branding$/);
    expect(screen.queryByRole('link', { name: 'Branding' })).toBeNull();
    expect(storedGroups()).toEqual({ settings: false });
    // Nothing about the route changed.
    expect(screen.getByRole('heading', { level: 1, name: 'Branding' })).toBeInTheDocument();
  });

  it('opens the group a navigation lands in, and keeps a visited group open', async () => {
    // A wide screen: the count sits in the rail head beside the event name.
    const restore = wideScreen();
    vi.mocked(subscribePendingCounts).mockImplementation((_initialize, onNext) => {
      onNext({ cmsContent: 1, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 });
      return () => {};
    });
    window.localStorage.setItem(DOCKET_GROUPS_KEY, JSON.stringify({ content: false, program: true }));
    try {
      await renderAdmin('/admin/branding');
      expect(head('Content')).toHaveAttribute('aria-expanded', 'false');
      expect(head('Program')).toHaveAttribute('aria-expanded', 'true');
      // The count's link leads into Content, a group the reader closed.
      fireEvent.click(await screen.findByRole('link', { name: '1 unpublished change' }));
      await screen.findByRole('heading', { level: 1, name: 'Unpublished changes' });
      await waitFor(() => expect(head('Content')).toHaveAttribute('aria-expanded', 'true'));
      expect(screen.getByRole('link', { name: 'Unpublished changes' })).toHaveAttribute('aria-current', 'page');
      // Settings held the page before; it stays open rather than folding
      // up under the pointer.
      expect(head('Settings')).toHaveAttribute('aria-expanded', 'true');
      expect(head('Program')).toHaveAttribute('aria-expanded', 'true');
      expect(storedGroups()).toEqual({ program: true });
    } finally {
      restore();
      vi.mocked(subscribePendingCounts).mockImplementation((_initialize, onNext) => {
        onNext({ cmsContent: 0, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 });
        return () => {};
      });
    }
  });

  it('remembers the open groups in this browser', async () => {
    const first = await renderAdmin('/admin/branding');
    fireEvent.click(head('Communications'));
    first.unmount();
    forgetLayoutMemory();
    await renderAdmin('/admin/branding');
    expect(head('Communications')).toHaveAttribute('aria-expanded', 'true');
    expect(head('Content')).toHaveAttribute('aria-expanded', 'false');
  });

  it('still folds, for the life of the tab, when the browser refuses its store', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      const first = await renderAdmin('/admin/branding');
      fireEvent.click(head('Program'));
      expect(head('Program')).toHaveAttribute('aria-expanded', 'true');
      first.unmount();
      await renderAdmin('/admin/branding');
      expect(head('Program')).toHaveAttribute('aria-expanded', 'true');
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  it('offers no rail toggle on a phone, where Menu does that work', async () => {
    await renderAdmin('/admin/pages');
    expect(screen.queryByRole('button', { name: 'Hide menu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show menu' })).toBeNull();
  });

  it('hides the rail on a wide screen from one button that keeps the focus and the route', async () => {
    const restore = wideScreen();
    try {
      const { container } = await renderAdmin('/admin/branding');
      const rail = container.querySelector('.admin-rail');
      const toggle = screen.getByRole('button', { name: 'Hide menu' });
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(toggle).toHaveAttribute('aria-controls', 'admin-docket');
      const docket = document.getElementById('admin-docket');
      expect(docket).toContainElement(screen.getByRole('navigation', { name: 'Admin sections' }));
      // The first control after the skip link, so the keyboard reaches it at once.
      const focusables = [...container.querySelectorAll('a[href], button, summary')];
      expect(focusables[0]).toHaveClass('skip-link');
      expect(focusables[1]).toBe(toggle);

      toggle.focus();
      fireEvent.click(toggle);
      expect(toggle).toHaveAccessibleName('Show menu');
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).toHaveFocus();
      expect(docket).toHaveAttribute('hidden');
      expect(screen.getByRole('navigation', { name: 'Admin sections' })).not.toBe(docket.querySelector('nav'));
      expect(rail).toHaveAttribute('data-collapsed', 'true');
      expect(window.localStorage.getItem(RAIL_COLLAPSED_KEY)).toBe('true');
      // The page, its route and its heading are untouched.
      expect(screen.getByRole('heading', { level: 1, name: 'Branding' })).toBeInTheDocument();

      fireEvent.click(toggle);
      expect(toggle).toHaveAccessibleName('Hide menu');
      expect(docket).not.toHaveAttribute('hidden');
      expect(screen.getByRole('link', { name: 'Branding' })).toHaveAttribute('aria-current', 'page');
      expect(rail).not.toHaveAttribute('data-collapsed');
      expect(window.localStorage.getItem(RAIL_COLLAPSED_KEY)).toBe('false');
    } finally {
      restore();
    }
  });

  it('shows Overview and every named group as icons in the collapsed desktop rail', async () => {
    const restore = wideScreen();
    try {
      await renderAdmin('/admin/branding');
      const openNav = screen.getByRole('navigation', { name: 'Admin sections' });
      expect(within(openNav).getByRole('link', { name: 'Overview' }).querySelector('svg')).toBeInTheDocument();
      for (const group of DOCKET.filter((entry) => entry.label)) {
        expect(head(group.label).querySelector('svg')).toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole('button', { name: 'Hide menu' }));
      const nav = screen.getByRole('navigation', { name: 'Admin sections' });
      const overview = within(nav).getByRole('link', { name: 'Overview' });
      expect(overview).toHaveAttribute('href', '/admin/overview');
      expect(overview.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      for (const group of DOCKET.filter((entry) => entry.label)) {
        const button = within(nav).getByRole('button', { name: group.label });
        expect(button).toHaveTextContent('');
        expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
        expect(button).toHaveAttribute('aria-expanded', 'false');
        expect(document.getElementById(button.getAttribute('aria-controls'))).toHaveAttribute('hidden');
      }
      expect(head('Settings')).toHaveAttribute('data-current', 'true');
      expect(head('Content')).not.toHaveAttribute('data-current');
      fireEvent.focus(head('Program'));
      expect(screen.getByRole('tooltip')).toHaveTextContent('Program');
      fireEvent.click(overview);
      await waitFor(() => expect(overview).toHaveAttribute('aria-current', 'page'));
      expect(head('Settings')).not.toHaveAttribute('data-current');
    } finally {
      restore();
    }
  });

  it('opens a collapsed group flyout with its destinations and closes it after navigation', async () => {
    const restore = wideScreen();
    try {
      await renderAdmin('/admin/branding');
      fireEvent.click(screen.getByRole('button', { name: 'Hide menu' }));
      const content = head('Content');
      fireEvent.click(content);
      expect(content).toHaveAttribute('aria-expanded', 'true');
      const list = document.getElementById(content.getAttribute('aria-controls'));
      expect(list).not.toHaveAttribute('hidden');
      for (const item of DOCKET.find((group) => group.id === 'content').items) {
        expect(within(list).getByRole('link', { name: item.label })).toHaveAttribute('href', `/admin/${item.to}`);
      }
      fireEvent.click(within(list).getByRole('link', { name: 'Pages' }));
      await screen.findByRole('heading', { level: 1, name: 'Pages' });
      expect(content).toHaveAttribute('aria-expanded', 'false');
      expect(list).toHaveAttribute('hidden');
      expect(content).toHaveAttribute('data-current', 'true');
    } finally {
      restore();
    }
  });

  it('closes a flyout on Escape and returns focus to its group button', async () => {
    const restore = wideScreen();
    try {
      await renderAdmin('/admin/branding');
      fireEvent.click(screen.getByRole('button', { name: 'Hide menu' }));
      const settings = head('Settings');
      fireEvent.click(settings);
      const link = screen.getByRole('link', { name: 'Branding' });
      expect(link).toHaveAttribute('aria-current', 'page');
      link.focus();
      fireEvent.keyDown(link, { key: 'Escape' });
      expect(settings).toHaveAttribute('aria-expanded', 'false');
      expect(settings).toHaveFocus();
      expect(screen.queryByRole('link', { name: 'Branding' })).toBeNull();
      // The icon's own tooltip must not consume Escape before the flyout.
      fireEvent.click(settings);
      fireEvent.focus(settings);
      fireEvent.keyDown(settings, { key: 'Escape' });
      expect(settings).toHaveAttribute('aria-expanded', 'false');
      expect(settings).toHaveFocus();
      // A dialog opened over the flyout (unsaved changes) handles Escape itself.
      fireEvent.click(settings);
      const dialog = document.createElement('dialog');
      const inside = document.createElement('button');
      dialog.append(inside);
      document.body.append(dialog);
      fireEvent.keyDown(inside, { key: 'Escape' });
      expect(settings).toHaveAttribute('aria-expanded', 'true');
      dialog.remove();
    } finally {
      restore();
    }
  });

  it('closes a flyout on an outside click and keeps only one group open', async () => {
    const restore = wideScreen();
    try {
      await renderAdmin('/admin/branding');
      fireEvent.click(screen.getByRole('button', { name: 'Hide menu' }));
      fireEvent.click(head('Content'));
      fireEvent.click(head('Program'));
      expect(head('Content')).toHaveAttribute('aria-expanded', 'false');
      expect(head('Program')).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(screen.getByRole('heading', { level: 1, name: 'Branding' }));
      expect(head('Program')).toHaveAttribute('aria-expanded', 'false');
    } finally {
      restore();
    }
  });

  it('opens hidden when this browser remembers a hidden rail, and ends the tour on Show menu', async () => {
    window.localStorage.setItem(RAIL_COLLAPSED_KEY, 'true');
    window.localStorage.removeItem('eventrunner.adminTour.v1:admin-1');
    const restore = wideScreen();
    try {
      await renderAdmin('/admin/pages');
      const toggle = screen.getByRole('button', { name: 'Show menu' });
      expect(document.getElementById('admin-docket')).toHaveAttribute('hidden');
      const tour = await screen.findByRole('complementary', { name: 'Admin tour' });
      fireEvent.click(within(tour).getByRole('button', { name: 'End tour' }));
      expect(toggle).toHaveFocus();
    } finally {
      restore();
    }
  });
});

describe('AdminLayout closed site', () => {
  const CLOSED = /Your site is still closed\. Visitors see only the coming-soon page/;

  it('says on every admin page that a closed site shows visitors nothing published, and leads to the page that opens it', async () => {
    await renderAdmin('/admin/pages');
    expect(screen.queryByText(CLOSED)).not.toBeInTheDocument();
    await act(async () => configSubscriptions.get('launch')?.({ comingSoon: true }));
    const line = screen.getByText(CLOSED);
    expect(within(line).getByRole('link', { name: 'Open the site' })).toHaveAttribute('href', '/admin/unpublished');
    await act(async () => configSubscriptions.get('launch')?.({ comingSoon: false }));
    expect(screen.queryByText(CLOSED)).not.toBeInTheDocument();
  });

  it('leaves the line off the page that has the Open the site button', async () => {
    await renderAdmin('/admin/pages');
    await act(async () => configSubscriptions.get('launch')?.({ comingSoon: true }));
    fireEvent.click(within(screen.getByText(CLOSED)).getByRole('link', { name: 'Open the site' }));
    await waitFor(() => expect(screen.queryByText(CLOSED)).not.toBeInTheDocument());
  });
});

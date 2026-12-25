// A page section's blocks, inside the page editor (issue #1153): the list
// that adds, opens, reorders, publishes and deletes them, the Home hero
// image slot and the footer pages editor. The block editor itself, the
// unplaced-blocks panel and the old /admin/content addresses are in
// AdminContent.test.jsx. Same mocked-HTTP-seam pattern as
// AdminPageEditor.test.jsx.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

let footerPageGroup;
let lightFeature;
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (id, next, status) => {
    if (id === 'event' && footerPageGroup !== undefined) {
      next({ footerPageGroup });
      status('confirmed');
    }
    if (id === 'features' && lightFeature !== undefined) {
      next({ lightView: lightFeature });
      status('confirmed');
    }
    return () => {};
  },
}));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));

// The admin CMS reads all four revisions (cmsPages/_drafts, cmsContent/_drafts);
// each test seeds what the listeners report per collection. Collections
// listed in `silentCollections` never report — the window in which one
// revision is known and the other is not (e.g. live arrives before drafts).
let sources = {};
let listenerError = null;
let silentCollections = [];
const adminSubscriptions = new Map();
const adminErrors = new Map();
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    adminSubscriptions.set(name, onNext);
    adminErrors.set(name, onError);
    if (!silentCollections.includes(name)) onNext(sources[name] ?? []);
    if (listenerError) onError?.(listenerError);
    return () => {};
  },
}));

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
import { pageSectionPath } from '../../lib/adminPaths.js';
// Load route modules in setup so the first test measures the editor, without a cold transform.
import '../AdminApp.jsx';
import '../pages/AdminPageEditor.jsx';
import { waitForListener } from '../testListeners.js';

const SCHOLARSHIPS_PAGE = {
  id: 'scholarships',
  label: 'Scholarships',
  path: '/scholarships',
  icon: null,
  order: 7,
  visible: true,
  systemPage: false,
  sections: [
    {
      id: 'intro',
      label: 'Intro',
      description: 'Who the scholarships are for.',
      allowedBlocks: ['richtext', 'stat'],
      maxBlocks: 2,
      reorderable: true,
      defaultBlocks: [
        { field: 'body', blockType: 'richtext', description: 'The programme in a paragraph.' },
      ],
    },
  ],
};

const BODY_BLOCK_DRAFT = {
  id: 'intro__body',
  section: 'intro',
  field: 'body',
  blockType: 'richtext',
  value: '<p>Scholarships open in spring.</p>',
  order: 1,
  visible: true,
  status: 'dirty',
  revision: 2,
  updatedAt: 'ignored',
};

const CTA_BLOCK_DRAFT = {
  id: 'intro__cta1',
  section: 'intro',
  field: 'cta1',
  blockType: 'cta',
  label: 'Apply now',
  url: 'https://example.org/apply',
  external: false,
  order: 2,
  visible: true,
  status: 'clean',
  revision: 1,
};

function okResponse(body = {}) {
  return { ok: true, status: 200, json: async () => body };
}

async function renderAt(path, { waitForPage = true } = {}) {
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
  // Two waits, not one: the lazy admin chunk, and then the admin probe the
  // gate holds on (AdminGate renders "Checking your access…" until it
  // answers).
  await waitFor(
    () => {
      expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Loading page editor…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      if (waitForPage) expect(screen.queryByText('Loading page…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    },
    // The admin chunk pulls the whole public app in with it, so the first
    // mount in a file can outrun the default budget on a loaded machine.
    { timeout: 5000 },
  );
  return result;
}

/** The page editor opened at one section, as a section link opens it. */
async function openSection(pageId, sectionId, heading = 'Blocks') {
  await renderAt(pageSectionPath(pageId, sectionId));
  return within(await screen.findByRole('region', { name: heading }));
}

function bodyOf(callIndex) {
  return JSON.parse(fetch.mock.calls[callIndex][1].body);
}
function urlOf(callIndex) {
  return String(fetch.mock.calls[callIndex][0]);
}

beforeEach(() => {
  sources = { cmsPages: [], cmsPages_drafts: [], cmsContent: [], cmsContent_drafts: [] };
  footerPageGroup = undefined;
  lightFeature = undefined;
  listenerError = null;
  silentCollections = [];
  adminSubscriptions.clear();
  adminErrors.clear();
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const HOME_PAGE = {
  id: 'home', label: 'Home', path: '/',
  sections: [{ id: 'hero', label: 'Hero', allowedBlocks: ['text', 'cta', 'image'], maxBlocks: 4 }],
};
const HERO_TEXT = ['title', 'subtitle'].map((field, order) => ({
  id: `hero__${field}`, section: 'hero', field, blockType: 'text', value: field, order,
}));

it('opens footer editing from Pages and saves a page selection beside existing custom links', async () => {
  footerPageGroup = null;
  sources.cmsPages = [
    { ...HOME_PAGE, systemPage: true, visible: true, sections: [{ id: 'footer', label: 'Footer links' }] },
    SCHOLARSHIPS_PAGE,
    { ...SCHOLARSHIPS_PAGE, id: 'faq', path: '/faq', label: 'FAQ', order: 8 },
    { ...SCHOLARSHIPS_PAGE, id: 'hidden', path: '/hidden', label: 'Hidden page', visible: false },
    { id: 'help-desk', label: 'Help desk', url: 'https://example.org/help', visible: true, systemPage: false },
  ];
  sources.cmsContent = [{
    id: 'footer__contact', section: 'footer', field: 'contact', blockType: 'link_group',
    group: 'Resources', label: 'Contact us', url: 'https://example.org/contact',
  }];
  fetch.mockResolvedValue(okResponse());
  await renderAt('/admin/pages');
  fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
  const editFooter = await screen.findByRole('menuitem', { name: 'Edit footer' });
  expect(editFooter).toHaveAttribute('href', '/admin/pages/home?section=footer');
  fireEvent.click(editFooter);
  const editor = within((await screen.findByRole('heading', { name: 'Footer pages' })).closest('section'));
  expect(screen.getByRole('link', { name: 'Contact us' })).toBeVisible();
  fireEvent.change(editor.getByRole('textbox', { name: 'Group heading' }), { target: { value: 'Explore' } });
  fireEvent.click(editor.getByRole('checkbox', { name: 'Choose which pages appear' }));
  expect(editor.queryByText('Hidden page')).toBeNull();
  expect(editor.queryByText('Help desk')).toBeNull();
  fireEvent.click(editor.getByRole('button', { name: 'Remove Home' }));
  fireEvent.click(editor.getByRole('button', { name: 'Move FAQ up' }));
  fireEvent.click(editor.getByRole('button', { name: 'Save footer pages' }));
  const saving = editor.getByRole('button', { name: 'Saving the footer pages…' });
  expect(saving).toHaveAttribute('aria-busy', 'true');
  expect(saving).toBeEnabled();
  await editor.findByText('Footer pages saved.');
  expect(urlOf(0)).toMatch(/\/updateEventConfig$/);
  expect(bodyOf(0)).toEqual({ event: {
    changes: { footerPageGroup: { heading: 'Explore', pageIds: ['faq', 'scholarships'] } },
    expected: { footerPageGroup: { heading: null, pageIds: null } },
  } });
  // Undo swaps the two, so the server refuses it over a later change.
  fireEvent.click(editor.getByRole('button', { name: 'Undo' }));
  await editor.findByText('Undone. The footer pages are back to how they were before your change.');
  expect(bodyOf(1)).toEqual({ event: {
    changes: { footerPageGroup: { heading: null, pageIds: null } },
    expected: { footerPageGroup: { heading: 'Explore', pageIds: ['faq', 'scholarships'], $present: true } },
  } });
});

it('chooses the pages of the light version, only while that feature is on', async () => {
  footerPageGroup = null;
  lightFeature = true;
  sources.cmsPages = [
    { ...HOME_PAGE, systemPage: true, visible: true, sections: [{ id: 'footer', label: 'Footer links' }] },
    { ...SCHOLARSHIPS_PAGE, order: 2 },
    { ...SCHOLARSHIPS_PAGE, id: 'faq', path: '/faq', label: 'FAQ', order: 8 },
    { ...SCHOLARSHIPS_PAGE, id: 'hidden', path: '/hidden', label: 'Hidden page', visible: false },
  ];
  sources.cmsContent = [];
  fetch.mockResolvedValue(okResponse());
  await renderAt(pageSectionPath('home', 'footer'));
  const group = within(await screen.findByRole('group', { name: 'Pages in the light version' }));
  expect(group.getAllByRole('checkbox').map((box) => box.labels[0].textContent)).toEqual(['Scholarships', 'FAQ']);
  fireEvent.click(group.getByRole('checkbox', { name: 'FAQ' }));
  fireEvent.click(group.getByRole('checkbox', { name: 'Scholarships' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save footer pages' }));
  await screen.findByText('Footer pages saved.');
  expect(bodyOf(0)).toEqual({ event: {
    changes: { lightViewPageIds: ['scholarships', 'faq'] },
    expected: { lightViewPageIds: null },
  } });
  expect(group.getByRole('checkbox', { name: 'FAQ' })).toBeChecked();
});

function heroUnloadBlocked() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('the Home hero image slot', () => {
  beforeEach(() => {
    sources.cmsPages = [HOME_PAGE];
    sources.cmsContent = HERO_TEXT;
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  /** The Hero section's image slot, in the page editor. */
  async function openHeroSlot() {
    await openSection('home', 'hero');
    return within((await screen.findByRole('heading', { name: 'Hero image' })).closest('section'));
  }

  it('creates a draft without a block type choice and can replace it after deletion', async () => {
    fetch.mockResolvedValue(okResponse({ docId: 'hero__image', status: 'dirty' }));
    const hero = await openHeroSlot();
    expect(hero.getByLabelText('Hero image')).toHaveAttribute('placeholder', 'Choose an image');
    expect(hero.getByLabelText('Alt text')).toHaveAttribute('aria-required', 'true');
    fireEvent.change(hero.getByLabelText('Hero image'), { target: { value: 'cms-images/hero.jpg' } });
    fireEvent.change(hero.getByLabelText('Alt text'), { target: { value: 'People at the event' } });
    fireEvent.click(hero.getByRole('button', { name: 'Save draft' }));
    await hero.findByText('Draft saved. Publish to show it on your site.');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(urlOf(0)).toMatch(/\/cmsCreateContent$/);
    expect(bodyOf(0)).toEqual({
      pageId: 'home', section: 'hero', field: 'image', visible: true,
      fields: { blockType: 'image', url: 'cms-images/hero.jpg', alt: 'People at the event', order: 2 },
    });
    // Keep this session's editor/result as the listener adds the normal row.
    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')([
      { id: 'hero__image', section: 'hero', field: 'image', blockType: 'image', url: 'cms-images/hero.jpg', alt: 'People at the event' },
    ]));
    expect(hero.getByLabelText('Hero image')).toHaveValue('cms-images/hero.jpg');
    expect(hero.getByText('Draft saved. Publish to show it on your site.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'People at the event' })).toHaveAttribute('href', '/admin/pages/home/sections/hero/blocks/image');
    const imageRow = screen.getByRole('link', { name: 'People at the event' }).closest('li');
    fetch.mockResolvedValueOnce(okResponse({ entries: [], nextCursor: null }));
    fireEvent.click(within(imageRow).getByRole('button', { name: 'Delete', exact: true }));
    await within(imageRow).findByText(/has no published version and cannot be restored after deletion/);
    fireEvent.click(within(imageRow).getByRole('button', { name: 'Delete this block' }));
    await within(imageRow).findByText(/deleted. The live block and its draft were removed/);
    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')([]));
    expect(hero.getByLabelText('Hero image')).toHaveValue('');
    expect(hero.getByLabelText('Alt text')).toHaveValue('');
    expect(heroUnloadBlocked()).toBe(false);
    fireEvent.change(hero.getByLabelText('Hero image'), { target: { value: 'cms-images/replacement.jpg' } });
    fireEvent.change(hero.getByLabelText('Alt text'), { target: { value: 'A replacement picture' } });
    fireEvent.click(hero.getByRole('button', { name: 'Save draft' }));
    await hero.findByText('Draft saved. Publish to show it on your site.');
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(urlOf(1)).toMatch(/\/cmsGetVersionHistory$/);
    expect(urlOf(2)).toMatch(/\/cmsDeleteContent$/);
    expect(urlOf(3)).toMatch(/\/cmsCreateContent$/);
    expect(bodyOf(3).fields).toMatchObject({ url: 'cms-images/replacement.jpg', alt: 'A replacement picture' });
  });

  it('links the hero field that the server refuses, by the name in this form (issue 2622)', async () => {
    fetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: { code: 'bad-request', message: 'alt: must be 300 characters or fewer' } }) });
    const hero = await openHeroSlot();
    fireEvent.change(hero.getByLabelText('Hero image'), { target: { value: 'cms-images/hero.jpg' } });
    fireEvent.change(hero.getByLabelText('Alt text'), { target: { value: 'People at the event' } });
    fireEvent.click(hero.getByRole('button', { name: 'Save draft' }));
    fireEvent.click(await hero.findByRole('button', { name: 'Alt text: must be 300 characters or fewer' }));
    expect(hero.getByLabelText('Alt text')).toHaveFocus();
  });

  it.each(['success', 'failure'])('keeps a delayed publish %s after the draft listener adds the image', async (outcome) => {
    let finishPublish;
    const publication = new Promise((resolve) => { finishPublish = resolve; });
    fetch.mockResolvedValueOnce(okResponse({ docId: 'hero__image' }))
      .mockImplementationOnce(() => publication);
    const hero = await openHeroSlot();
    fireEvent.change(hero.getByLabelText('Hero image'), { target: { value: 'cms-images/hero.jpg' } });
    fireEvent.change(hero.getByLabelText('Alt text'), { target: { value: 'People at the event' } });
    fireEvent.click(hero.getByRole('button', { name: 'Publish', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')([
      { id: 'hero__image', section: 'hero', field: 'image', blockType: 'image', url: 'cms-images/hero.jpg', alt: 'People at the event', visible: true, order: 2 },
    ]));
    const stayedMounted = screen.queryByLabelText('Hero image') !== null;
    const reloadWhilePublishing = heroUnloadBlocked();
    await act(async () => finishPublish(okResponse({ results: { cmsContent: outcome === 'success'
      ? { published: ['hero__image'], skipped: [] }
      : { published: [], skipped: [{ docId: 'hero__image', reason: 'conflict' }] } } })));
    expect(stayedMounted).toBe(true);
    expect(reloadWhilePublishing).toBe(true);
    if (outcome === 'success') expect(await screen.findByText('Published. The public site picks it up live.')).toBeInTheDocument();
    else expect(await screen.findByText(/The image draft is saved, but it was not published\./)).toBeInTheDocument();
    expect(screen.getByLabelText('Hero image')).toHaveValue('cms-images/hero.jpg');
  });

  it.each([['Hero image', 'cms-images/unsaved.jpg'], ['Alt text', 'Unsaved description']])('guards route navigation and reload for local %s edits', async (label, value) => {
    const hero = await openHeroSlot();
    fireEvent.change(hero.getByLabelText(label), { target: { value } });
    expect(heroUnloadBlocked()).toBe(true);
    const editTitle = screen.getAllByRole('link').find((link) => link.getAttribute('href') === '/admin/pages/home/sections/hero/blocks/title');
    fireEvent.click(editTitle);
    const dialog = screen.getByRole('alertdialog', { name: 'Unsaved changes' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(hero.getByLabelText(label)).toHaveValue(value);
    fireEvent.click(editTitle);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByLabelText('Hero image')).not.toBeInTheDocument());
    expect(heroUnloadBlocked()).toBe(false);
  });

  it('keeps edits dirty through listener readback and a failed save, clearing only after confirmation', async () => {
    let finishSave;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    const hero = await openHeroSlot();
    fireEvent.change(hero.getByLabelText('Hero image'), { target: { value: 'cms-images/hero.jpg' } });
    fireEvent.change(hero.getByLabelText('Alt text'), { target: { value: 'People at the event' } });
    fireEvent.click(hero.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')([
      { id: 'hero__image', section: 'hero', field: 'image', blockType: 'image', url: 'cms-images/hero.jpg', alt: 'People at the event', visible: true, order: 2 },
    ]));
    const dirtyDuringSave = heroUnloadBlocked();
    await act(async () => finishSave({ ok: false, json: async () => ({ error: { message: 'Save could not be confirmed.' } }) }));
    expect(dirtyDuringSave).toBe(true);
    expect(await hero.findByText(/Save could not be confirmed/)).toBeInTheDocument();
    expect(heroUnloadBlocked()).toBe(true);
    fetch.mockResolvedValueOnce(okResponse({ docId: 'hero__image' }));
    fireEvent.click(hero.getByRole('button', { name: 'Save draft' }));
    await hero.findByText('Draft saved. Publish to show it on your site.');
    await waitFor(() => expect(heroUnloadBlocked()).toBe(false));
    fireEvent.change(hero.getByLabelText('Alt text'), { target: { value: 'A newer local edit' } });
    expect(heroUnloadBlocked()).toBe(true);
  });

  it('requires non-empty alt text before it creates an image', async () => {
    const hero = await openHeroSlot();
    fireEvent.change(hero.getByLabelText('Hero image'), { target: { value: 'cms-images/hero.jpg' } });
    fireEvent.change(hero.getByLabelText('Alt text'), { target: { value: '   ' } });
    fireEvent.click(hero.getByRole('button', { name: 'Save draft' }));
    expect(hero.getByLabelText('Alt text')).toHaveAttribute('aria-invalid', 'true');
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(hero.getByLabelText('Hero image'), { target: { value: '' } });
    fireEvent.change(hero.getByLabelText('Alt text'), { target: { value: 'People at the event' } });
    fireEvent.click(hero.getByRole('button', { name: 'Save draft' }));
    expect(hero.getByLabelText('Hero image')).toHaveAttribute('aria-invalid', 'true');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the picture slot open when all four text and button places are used', async () => {
    sources.cmsContent = [...HERO_TEXT, ...['extra', 'another'].map((field) => ({
      id: `hero__${field}`, section: 'hero', field, blockType: 'text', value: field,
    }))];
    const hero = await openHeroSlot();
    expect(hero.getByLabelText('Hero image')).toBeEnabled();
    expect(hero.queryByText(/home page is full/)).not.toBeInTheDocument();
  });

  it('waits for draft content before it permits creation', async () => {
    silentCollections = ['cmsContent_drafts'];
    const hero = await openHeroSlot();
    expect(hero.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    expect(hero.getByText('Loading the home page…')).toBeInTheDocument();
  });

  it('keeps an existing image in the normal editor and updates the same field', async () => {
    sources.cmsContent_drafts = [{
      id: 'hero__photo', section: 'hero', field: 'photo', blockType: 'image',
      url: 'cms-images/old.jpg', alt: 'The old picture', order: 2,
    }];
    fetch.mockResolvedValue(okResponse({ docId: 'hero__photo', status: 'dirty' }));
    const blocks = await openSection('home', 'hero');
    expect(screen.queryByLabelText('Hero image')).not.toBeInTheDocument();
    fireEvent.click(blocks.getByRole('link', { name: 'The old picture' }));
    fireEvent.change(await screen.findByLabelText('Image'), { target: { value: 'cms-images/new.jpg' } });
    fireEvent.change(screen.getByLabelText('Alt text'), { target: { value: 'The new picture' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(urlOf(0)).toMatch(/\/cmsUpdateContent$/);
    expect(bodyOf(0)).toMatchObject({ section: 'hero', field: 'photo', fields: { url: 'cms-images/new.jpg', alt: 'The new picture' } });
  });
});

describe('a section’s block list', () => {
  it('opens the new timeline entry form from Home History', async () => {
    sources.cmsPages = [{
      ...HOME_PAGE,
      sections: [...HOME_PAGE.sections, { id: 'history', label: 'History' }],
    }];
    fetch.mockResolvedValue(okResponse());
    const blocks = await openSection('home', 'history');

    fireEvent.click(blocks.getByRole('link', { name: 'Add a timeline entry' }));
    expect(await screen.findByRole('heading', { name: 'New entry' }, { timeout: 5000 })).toBeVisible();
  });

  it('lists the section’s blocks, each linked to its block editor, and offers a new one', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    const blocks = await openSection('scholarships', 'intro');

    expect(screen.getByRole('button', { name: 'Intro 1 block' })).toHaveAttribute('aria-expanded', 'true');
    expect(blocks.getByRole('link', { name: 'Scholarships open in spring.' })).toHaveAttribute('href', '/admin/pages/scholarships/sections/intro/blocks/body');
    expect(blocks.getByText('Text:', { exact: true })).toBeInTheDocument();
    expect(blocks.getByText('Add and edit the content in this section.')).toBeInTheDocument();
    expect(blocks.getByRole('link', { name: 'Add a block' })).toHaveAttribute('href', '/admin/pages/scholarships/sections/intro/blocks/_new');
  });

  it('opens the right section from the path a public edit link builds, even for an id that needs encoding', async () => {
    const odd = { ...SCHOLARSHIPS_PAGE.sections[0], id: 'a b/c', label: 'Odd section' };
    sources.cmsPages_drafts = [
      { ...SCHOLARSHIPS_PAGE, sections: [...SCHOLARSHIPS_PAGE.sections, odd] },
    ];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];

    const blocks = await openSection('scholarships', 'a b/c');
    expect(screen.getByRole('button', { name: 'Odd section 0 blocks' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Intro 1 block' })).toHaveAttribute('aria-expanded', 'false');
    // Only the named section is open, and its list is its own.
    expect(screen.getAllByRole('region', { name: 'Blocks' })).toHaveLength(1);
    expect(blocks.getByText('No blocks yet.')).toBeInTheDocument();
    expect(blocks.getByRole('link', { name: 'Add a block' })).toHaveAttribute('href', '/admin/pages/scholarships/sections/a%20b%2Fc/blocks/_new');
  });

  it('opens the page without crashing when the named section is not on it', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    await renderAt(pageSectionPath('scholarships', 'nope'));
    expect(await screen.findByRole('button', { name: 'Intro 0 blocks' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Blocks' })).toBeNull();
  });

  it('marks a block’s unpublished changes on its row', async () => {
    sources.cmsPages = [SCHOLARSHIPS_PAGE];
    sources.cmsContent = [{ ...BODY_BLOCK_DRAFT, status: undefined, value: '<p>The published introduction.</p>' }];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    const blocks = await openSection('scholarships', 'intro');

    const block = blocks.getByRole('link', { name: 'Scholarships open in spring.' }).closest('li');
    expect(within(block).getByText('Live with unpublished changes')).toBeInTheDocument();
  });

  it('fails soft when a listener errors: rows stay, with no notice', async () => {
    sources.cmsPages = [SCHOLARSHIPS_PAGE];
    sources.cmsContent = [{ ...BODY_BLOCK_DRAFT, status: undefined }];
    listenerError = new Error('permission denied');

    const blocks = await openSection('scholarships', 'intro');
    expect(await blocks.findByRole('link', { name: 'Scholarships open in spring.' })).toBeInTheDocument();
    expect(blocks.queryByText(/lost the connection/i)).not.toBeInTheDocument();
  });

  it('blocks creation until the failed cmsContent_drafts listener recovers', async () => {
    sources.cmsPages = [SCHOLARSHIPS_PAGE];
    silentCollections = ['cmsContent_drafts'];
    const blocks = await openSection('scholarships', 'intro');

    act(() => adminErrors.get('cmsContent_drafts')(new Error('draft listener failed')));
    expect(blocks.getByRole('button', { name: 'Add a block' })).toBeDisabled();
    expect(blocks.queryByRole('link', { name: 'Add a block' })).toBeNull();

    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')([]));
    await waitFor(() => {
      expect(blocks.getByRole('link', { name: 'Add a block' })).toBeInTheDocument();
    });
  });

  it('offers no block list until the failed cmsPages_drafts listener recovers', async () => {
    sources.cmsPages = [SCHOLARSHIPS_PAGE];
    silentCollections = ['cmsPages_drafts'];
    await renderAt(pageSectionPath('scholarships', 'intro'), { waitForPage: false });

    act(() => adminErrors.get('cmsPages_drafts')(new Error('draft listener failed')));
    expect(screen.getByText(/We could not load this page and its saved draft\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a block' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Add a block' })).toBeNull();

    await waitForListener(adminSubscriptions, 'cmsPages_drafts');
    act(() => adminSubscriptions.get('cmsPages_drafts')([]));
    const blocks = within(await screen.findByRole('region', { name: 'Blocks' }));
    await waitFor(() => {
      expect(blocks.getByRole('link', { name: 'Add a block' })).toBeInTheDocument();
    });
  });

  it('disables Add a block at the section’s cap and says why', async () => {
    sources.cmsPages = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT, CTA_BLOCK_DRAFT];
    const blocks = await openSection('scholarships', 'intro');

    const add = blocks.getByRole('button', { name: 'Add a block' });
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription('This section already has its maximum of 2 blocks.');
    expect(blocks.queryByRole('link', { name: 'Add a block' })).toBeNull();
  });

  it('marks a starter block that is still hidden until filled in', async () => {
    sources.cmsPages = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [{ ...BODY_BLOCK_DRAFT, value: '<p>[Replace] Describe the scholarships.</p>' }];
    const blocks = await openSection('scholarships', 'intro');

    const row = blocks.getAllByRole('listitem')[0];
    expect(within(row).getByText('Hidden until filled in')).toBeInTheDocument();
  });
});

describe('content block order', () => {
  it('saves a moved block order as drafts and does not publish', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT, CTA_BLOCK_DRAFT];
    fetch.mockResolvedValue(okResponse({ status: 'dirty' }));
    const blocks = await openSection('scholarships', 'intro');
    fireEvent.click(blocks.getByRole('button', { name: 'Move Apply now up' }));
    fireEvent.click(blocks.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // Apply now was order 2 and is now first. The other block already sits at index 1.
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      section: 'intro', field: 'cta1', visible: true, fields: { order: 0 }, expected: { order: 2 },
    });
    expect(fetch.mock.calls.some((call) => String(call[0]).includes('cmsPublish'))).toBe(false);
  });

  it('says when someone else moved a block meanwhile, and a second save keeps this order over theirs', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT, CTA_BLOCK_DRAFT];
    const blocks = await openSection('scholarships', 'intro');
    fireEvent.click(blocks.getByRole('button', { name: 'Move Apply now up' }));
    act(() => adminSubscriptions.get('cmsContent_drafts')([BODY_BLOCK_DRAFT, { ...CTA_BLOCK_DRAFT, order: 5 }]));
    fetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code: 'edit-conflict', message: 'order: changed.', fields: ['order'] } }) });
    fireEvent.click(blocks.getByRole('button', { name: 'Save draft' }));
    expect(await blocks.findByText(/Someone else changed the order of Apply now while you were arranging it/)).toBeInTheDocument();
    expect(bodyOf(0).expected).toEqual({ order: 2 });

    fetch.mockResolvedValue(okResponse({ status: 'dirty' }));
    fireEvent.click(blocks.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(1));
    expect(bodyOf(1)).toMatchObject({ field: 'cta1', fields: { order: 0 }, expected: { order: 5 } });
  });

  it('does not move blocks until both content revisions have loaded', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT, CTA_BLOCK_DRAFT];
    silentCollections = ['cmsContent'];
    const blocks = await openSection('scholarships', 'intro');
    const up = blocks.getByRole('button', { name: 'Move Apply now up' });
    expect(up).toBeDisabled();
    expect(blocks.queryByRole('button', { name: 'Save draft' })).toBeNull();
  });

  it('holds the page editor’s leave guard while a moved order is unsaved', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT, CTA_BLOCK_DRAFT];
    const blocks = await openSection('scholarships', 'intro');
    expect(heroUnloadBlocked()).toBe(false);
    fireEvent.click(blocks.getByRole('button', { name: 'Move Apply now up' }));
    expect(heroUnloadBlocked()).toBe(true);
    fireEvent.click(blocks.getByRole('link', { name: 'Apply now' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Unsaved changes' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    fireEvent.click(blocks.getByRole('button', { name: 'Cancel' }));
    expect(heroUnloadBlocked()).toBe(false);
  });
});

describe('contextual block actions', () => {
  it('keeps inline Undo and its result as the draft returns, preserving the unsaved reorder guard', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent = [BODY_BLOCK_DRAFT, CTA_BLOCK_DRAFT];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT, CTA_BLOCK_DRAFT];
    const blocks = await openSection('scholarships', 'intro');
    fireEvent.click(blocks.getByRole('button', { name: 'Move Apply now up' }));
    const row = blocks.getByRole('link', { name: 'Scholarships open in spring.', exact: true }).closest('li');
    const fields = { section: 'intro', field: 'body', blockType: 'richtext', value: '<p>Published introduction.</p>', order: 1 };
    const entry = { revision: 2, fields, visible: true };
    fetch.mockResolvedValueOnce(okResponse({ entries: [entry], nextCursor: null }));
    fireEvent.click(within(row).getByRole('button', { name: 'Delete', exact: true }));
    await within(row).findByText(/Published versions can be restored as a draft/);
    fetch.mockResolvedValueOnce(okResponse({ publishedRevision: 2 }));
    fireEvent.click(within(row).getByRole('button', { name: 'Delete this block' }));
    const undo = await within(row).findByRole('button', { name: 'Undo' });
    expect(undo).toHaveFocus();
    expect(screen.queryByRole('alertdialog', { name: 'Unsaved changes' })).toBeNull();
    await waitForListener(adminSubscriptions, 'cmsContent', 'cmsContent_drafts');
    act(() => {
      adminSubscriptions.get('cmsContent')([CTA_BLOCK_DRAFT]);
      adminSubscriptions.get('cmsContent_drafts')([CTA_BLOCK_DRAFT]);
    });
    let finish;
    fetch.mockResolvedValueOnce(okResponse({ entries: [entry] }));
    fetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(undo);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(bodyOf(3)).toEqual({ collection: 'cmsContent', pageId: 'scholarships', section: 'intro', field: 'body', fields, visible: true, restore: true });
    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')([CTA_BLOCK_DRAFT, { ...fields, id: 'intro__body', status: 'dirty' }]));
    expect(within(row).getByRole('button', { name: 'Restoring the item…' })).toBeDisabled();
    await act(async () => finish(okResponse({ status: 'dirty' })));
    const link = await within(row).findByRole('link', { name: 'Open draft' });
    expect(link).toHaveFocus();
    expect(link).toHaveAttribute('href', '/admin/pages/scholarships/sections/intro/blocks/body');
    expect(within(row).getAllByRole('status')).toHaveLength(1);
    expect(within(row).getByRole('button', { name: 'More actions for Published introduction.' })).toBeInTheDocument();
    fireEvent.click(link);
    const guard = await screen.findByRole('alertdialog', { name: 'Unsaved changes' });
    fireEvent.click(within(guard).getByRole('button', { name: 'Stay' }));
    expect(link).toBeInTheDocument();
  });

  it('keeps publishing feedback on its row and restores focus when the publish control leaves', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    const blocks = await openSection('scholarships', 'intro');
    const row = blocks.getByRole('link', { name: 'Scholarships open in spring.', exact: true }).closest('li');
    let answer;
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const publish = within(row).getByRole('button', { name: 'Publish' });
    publish.focus();
    fireEvent.click(publish);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(publish).toHaveAttribute('aria-busy', 'true');
    expect(within(row).getByRole('button', { name: 'Delete' })).toBeDisabled();
    await waitForListener(adminSubscriptions, 'cmsContent', 'cmsContent_drafts');
    act(() => {
      adminSubscriptions.get('cmsContent')([{ ...BODY_BLOCK_DRAFT, status: undefined }]);
      adminSubscriptions.get('cmsContent_drafts')([{ ...BODY_BLOCK_DRAFT, status: 'clean' }]);
    });
    expect(publish.isConnected).toBe(false);
    await act(async () => { answer(okResponse({ results: { cmsContent: { published: ['intro__body'], skipped: [] } } })); });
    const result = within(row).getByRole('status');
    expect(result).toHaveTextContent('Published. The public site picks it up live.');
    expect(result.parentElement).toHaveFocus();
  });

  it('retains a deletion receipt where the removed block was', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    const blocks = await openSection('scholarships', 'intro');
    fetch.mockResolvedValueOnce(okResponse({ entries: [], nextCursor: null }));
    fireEvent.click(blocks.getByRole('button', { name: 'Delete', exact: true }));
    await blocks.findByText(/has no published version and cannot be restored after deletion/);
    const confirm = blocks.getByRole('button', { name: 'Delete this block' });
    confirm.focus();
    fetch.mockResolvedValueOnce(okResponse({}));
    fireEvent.click(confirm);
    const result = await blocks.findByText(/deleted. The live block and its draft were removed/);
    expect(bodyOf(1)).toEqual({ section: 'intro', field: 'body', expected: { edit: '["draft","ignored",null]', live: null } });
    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')([]));
    expect(result).toBeInTheDocument();
    expect(result.parentElement).toHaveFocus();
    expect(blocks.getByText('Deleted', { exact: true })).toBeInTheDocument();
    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')([{ ...BODY_BLOCK_DRAFT, value: '<p>Recreated introduction.</p>' }]));
    const restored = await blocks.findByRole('link', { name: 'Recreated introduction.', exact: true });
    const row = restored.closest('li');
    expect(within(row).getByRole('button', { name: 'Publish' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'More actions for Recreated introduction.' })).toBeInTheDocument();
    expect(blocks.queryByText('Deleted', { exact: true })).not.toBeInTheDocument();
    expect(within(row).getByRole('status')).toHaveTextContent('This block is available again.');
  });
});

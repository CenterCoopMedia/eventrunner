// Content-block editor flows (issue #61). The page editor owns a page's
// blocks (issue #1153); its block list is in
// components/SectionBlocks.test.jsx. This suite covers the block editor at
// /admin/pages/<page>/sections/<section>/blocks/<field> — edit a block's
// registry-driven VALUE, save as draft or publish, create, and delete — the
// Pages list's panel for blocks no page holds, and the old /admin/content
// addresses. Same mocked-HTTP-seam pattern as AdminPageEditor.test.jsx.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import Quill from 'quill/core.js';

vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: () => () => {},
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
import { BLOCK_TYPE_IDS } from 'shared/blockTypes';
import { blockEditorPath, pageSectionPath } from '../../lib/adminPaths.js';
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
  // Publish-model bookkeeping a stored doc carries; the generic content
  // endpoints reject reserved keys by name, so these must not travel back.
  status: 'dirty',
  revision: 2,
  updatedAt: 'ignored',
};

const SHORT_TEXT_BLOCK_DRAFT = {
  id: 'intro__note', section: 'intro', field: 'note', blockType: 'text',
  value: 'Fees & deadlines <2027>', order: 3, visible: true, status: 'clean', revision: 1,
  translations: { es: { value: 'Cuotas & plazos <2027>' } },
};

// A block type NOT in the 'intro' section's allowedBlocks, loaded as an
// existing doc — the block-type picker's "widen to show a mismatched
// existing type" path, and the fixture for switching types (label/url/
// external are stale once switched to e.g. 'stat').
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
function errorResponse(status, code, message) {
  return { ok: false, status, json: async () => ({ error: { code, message } }) };
}

async function renderAt(path) {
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
  // answers). Waiting only for the chunk lets an assertion run while the
  // gate is still checking, which is a flake under load, not a bug.
  await waitFor(
    () => {
      expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Loading the block editor…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    },
    // The admin chunk now pulls the whole public app in with it (the theme
    // editor's frame renders real pages), so the first mount in a file can
    // outrun the default budget on a loaded machine.
    { timeout: 5000 },
  );
  return result;
}

function bodyOf(callIndex) {
  return JSON.parse(fetch.mock.calls[callIndex][1].body);
}
function urlOf(callIndex) {
  return String(fetch.mock.calls[callIndex][0]);
}

async function findRichText(name = 'Text') {
  return screen.findByRole('textbox', { name });
}

async function replaceRichText(editor, html, text) {
  const quill = Quill.find(editor.parentElement);
  quill.setSelection(0, Math.max(0, quill.getLength() - 1), 'silent');
  fireEvent.paste(editor, {
    clipboardData: {
      getData(type) {
        return type === 'text/html' ? html : text;
      },
    },
  });
  await waitFor(() => expect(editor.innerHTML).toBe(html));
}

/** Pick a block type the way staff do: by its radio in the picker. */
async function chooseBlockType(label) {
  fireEvent.click(await screen.findByRole('radio', { name: `${label} block` }));
}

beforeEach(() => {
  sources = { cmsPages: [], cmsPages_drafts: [], cmsContent: [], cmsContent_drafts: [] };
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

describe('blocks not on any page', () => {
  it('recovers a block once both page revisions confirm it has no section', async () => {
    const sectionStillLive = {
      ...SCHOLARSHIPS_PAGE.sections[0], id: 'still-live', label: 'Still live',
    };
    const orphan = {
      ...BODY_BLOCK_DRAFT, id: 'removed__body', section: 'removed', status: undefined,
      value: '<p>Bring a notebook.</p>',
    };
    const orphanDraft = { ...orphan, status: 'dirty', value: '<p>Bring two notebooks.</p>' };
    const owned = { ...orphan, id: 'still-live__body', section: 'still-live', value: '<p>Keep this here.</p>' };
    const hero = { ...HERO_TEXT[0], value: 'Our event heading' };
    sources.cmsPages = [{ ...SCHOLARSHIPS_PAGE, sections: [...SCHOLARSHIPS_PAGE.sections, sectionStillLive] }];
    sources.cmsContent = [owned, orphan, hero];
    sources.cmsContent_drafts = [orphanDraft];
    silentCollections = ['cmsPages_drafts'];
    await renderAt('/admin/pages');
    expect(await screen.findByRole('heading', { level: 1, name: 'Pages' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Not on any page' })).not.toBeInTheDocument();

    await waitForListener(adminSubscriptions, 'cmsPages_drafts');
    act(() => adminSubscriptions.get('cmsPages_drafts')([SCHOLARSHIPS_PAGE]));
    const recovery = await screen.findByRole('region', { name: 'Not on any page' });
    expect(within(recovery).getByText('Bring a notebook.')).toBeInTheDocument();
    expect(within(recovery).getByText('Hidden')).toBeInTheDocument();
    expect(within(recovery).queryByText(/^Live/)).not.toBeInTheDocument();
    expect(within(recovery).queryByText('Keep this here.')).not.toBeInTheDocument();
    expect(within(recovery).queryByText('Our event heading')).not.toBeInTheDocument();
    fireEvent.click(within(recovery).getByRole('button', { name: 'Move to section…' }));
    const submit = within(recovery).getByRole('button', { name: 'Move and publish' });
    expect(submit).toBeDisabled();
    expect(within(recovery).getByRole('button', { name: 'Move as draft' })).toBeDisabled();
    expect(within(recovery).getByText('Publishing now moves the published version. Its saved changes stay in a draft.')).toBeInTheDocument();

    const target = pageSectionPath('scholarships', 'intro');
    fireEvent.change(within(recovery).getByRole('combobox', { name: 'Destination section' }), { target: { value: target } });
    globalThis.fetch.mockImplementationOnce(async () => errorResponse(409, 'conflict', 'Choose another section.'));
    fireEvent.click(submit);
    expect(await within(recovery).findByRole('alert')).toHaveTextContent('Choose another section.');
    expect(within(recovery).getByText('Bring a notebook.')).toBeInTheDocument();

    globalThis.fetch.mockImplementationOnce(async () => okResponse({ docId: 'intro__body' }));
    fireEvent.click(submit);
    expect(await screen.findByRole('link', { name: 'Open Scholarships · Intro' })).toHaveAttribute('href', target);
    expect(urlOf(1)).toMatch(/\/cmsMoveContent$/);
    expect(bodyOf(1)).toEqual({
      docId: orphan.id, pageId: 'scholarships', section: 'intro', expected: { edit: '["draft","ignored",null]', live: 2 },
    });
    await waitForListener(adminSubscriptions, 'cmsContent', 'cmsContent_drafts');
    act(() => {
      adminSubscriptions.get('cmsContent')([owned, hero, { ...orphan, id: 'intro__body', section: 'intro' }]);
      adminSubscriptions.get('cmsContent_drafts')([{ ...orphanDraft, id: 'intro__body', section: 'intro' }]);
    });
    expect(screen.queryByRole('region', { name: 'Not on any page' })).not.toBeInTheDocument();
    expect(screen.getByText('Moved “', { exact: false })).toHaveTextContent('Moved “Bring a notebook.” and published the block.');
  });

  it('opens the row a link names, and deletes the block after a plain question', async () => {
    const orphan = { ...BODY_BLOCK_DRAFT, id: 'removed__body', section: 'removed', status: undefined };
    sources.cmsPages = [SCHOLARSHIPS_PAGE];
    sources.cmsContent = [{ ...orphan, id: 'removed__other', field: 'other', value: 'Another block.' }, orphan];
    await renderAt('/admin/pages#unplaced-removed__body');
    const recovery = await screen.findByRole('region', { name: 'Not on any page' });
    const [other, row] = ['Another block.', 'Scholarships open in spring.'].map((title) => within(recovery).getByText(title).closest('li'));
    expect(within(row).getByRole('combobox', { name: 'Destination section' })).toBeInTheDocument();
    expect(within(other).queryByRole('combobox')).toBeNull();

    fireEvent.click(within(row).getByRole('button', { name: 'Delete this block…' }));
    expect(fetch).not.toHaveBeenCalled();
    expect(within(row).getByText(/Visitors see no change, because it is on no page\./)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Keep it' })).toBeEnabled();

    fetch.mockImplementationOnce(async () => errorResponse(409, 'conflict', 'This block is on a page again, so it was not deleted.'));
    fireEvent.click(within(row).getByRole('button', { name: 'Delete this block' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent('This block is on a page again');

    fetch.mockImplementationOnce(async () => okResponse({ deleted: [] }));
    const confirm = within(row).getByRole('button', { name: 'Delete this block' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText('Deleted “', { exact: false })).toHaveTextContent('Deleted “Scholarships open in spring.”.');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(urlOf(1)).toMatch(/\/cmsDeleteContent$/);
    expect(bodyOf(1)).toEqual({ section: 'removed', field: orphan.field, expected: { edit: 'live:2', live: 2 }, unplaced: true });
  });

  it('offers a full home hero as the destination for an orphaned picture', async () => {
    sources.cmsPages = [{ ...HOME_PAGE, systemPage: true, sections: [{ ...HOME_PAGE.sections[0], maxBlocks: 2 }] }];
    sources.cmsContent = [
      { id: 'hero__title', section: 'hero', field: 'title', blockType: 'text', value: 'Title', visible: true },
      { id: 'hero__subtitle', section: 'hero', field: 'subtitle', blockType: 'text', value: 'Line', visible: true },
      { id: 'removed__photo', section: 'removed', field: 'photo', blockType: 'image', url: 'cms-images/a.jpg', alt: 'The hall', visible: true },
    ];
    await renderAt('/admin/pages');
    const recovery = within(await screen.findByRole('region', { name: 'Not on any page' }));
    fireEvent.click(recovery.getByRole('button', { name: 'Move to section…' }));
    fireEvent.change(recovery.getByRole('combobox', { name: 'Destination section' }), { target: { value: pageSectionPath('home', 'hero') } });
    expect(recovery.getByRole('button', { name: 'Move as draft' })).toBeEnabled();
  });

  it('moves recovered content as a draft and opens it in its section in the page editor', async () => {
    const locale = vi.spyOn(navigator, 'language', 'get').mockReturnValue('es-MX');
    const orphan = { ...BODY_BLOCK_DRAFT, id: 'removed__body', section: 'removed', status: undefined };
    const moved = { ...BODY_BLOCK_DRAFT, basedOnRevision: null };
    sources.cmsPages = [SCHOLARSHIPS_PAGE];
    sources.cmsContent = [orphan];
    const target = pageSectionPath('scholarships', 'intro');
    fetch.mockResolvedValueOnce(okResponse({ docId: moved.id, status: 'dirty' }));

    try {
      await renderAt('/admin/pages');
      const recovery = within(await screen.findByRole('region', { name: 'Sin página asignada' }));
      expect(recovery.getByText('Oculto')).toBeInTheDocument();
      fireEvent.click(recovery.getByRole('button', { name: 'Mover a una sección…' }));
      fireEvent.change(recovery.getByRole('combobox', { name: 'Sección de destino' }), { target: { value: target } });
      expect(recovery.getByRole('button', { name: 'Mover y publicar' })).toBeEnabled();
      fireEvent.click(recovery.getByRole('button', { name: 'Mover como borrador' }));
      const open = await screen.findByRole('link', { name: 'Abrir Scholarships · Intro' });
      expect(open.closest('[role="status"]')).toHaveTextContent('Se movió «Scholarships open in spring.» como borrador.');
      expect(recovery.getByRole('option', { name: 'Scholarships · Intro' })).toHaveAttribute('lang', '');
      expect(urlOf(0)).toMatch(/\/cmsMoveContentAsDraft$/);
      expect(bodyOf(0)).toEqual({
        docId: orphan.id, pageId: 'scholarships', section: 'intro', expected: { edit: 'live:2', live: 2 },
      });

      sources.cmsContent = [];
      sources.cmsContent_drafts = [moved];
      await waitForListener(adminSubscriptions, 'cmsContent', 'cmsContent_drafts');
      act(() => {
        adminSubscriptions.get('cmsContent')([]);
        adminSubscriptions.get('cmsContent_drafts')([moved]);
      });
      expect(screen.queryByRole('region', { name: 'Sin página asignada' })).not.toBeInTheDocument();
      fireEvent.click(open);
      // The page editor opens at the section, with the moved block in its list.
      const blocks = within(await screen.findByRole('region', { name: 'Blocks' }));
      const link = blocks.getByRole('link', { name: 'Scholarships open in spring.' });
      const row = within(link.closest('li'));
      expect(row.getByText('Draft', { selector: '[data-record-state]' })).toBeInTheDocument();
      expect(row.getByRole('button', { name: 'Publish' })).toBeEnabled();
    } finally {
      locale.mockRestore();
    }
  });

  it('offers Home destinations only when the section has a place that displays the block', async () => {
    sources.cmsPages = [
      SCHOLARSHIPS_PAGE,
      {
        ...HOME_PAGE, systemPage: true, sections: [
          ...HOME_PAGE.sections, { id: 'sponsors', label: 'Sponsors', maxBlocks: 4 },
        ],
      },
    ];
    const text = (field, value) => ({ id: `removed__${field}`, section: 'removed', field, blockType: 'text', value });
    sources.cmsContent = [
      HERO_TEXT[0],
      { ...text('lede', 'The existing sponsor introduction'), id: 'sponsors__lede', section: 'sponsors' },
      text('body', 'Opening copy'), text('title', 'The old headline'), text('subtitle', 'The old subtitle'),
      { id: 'removed__art', section: 'removed', field: 'art', blockType: 'image', alt: 'The old photo' },
    ];
    sources.cmsContent_drafts = [
      { id: 'hero__art', section: 'hero', field: 'art', blockType: 'image', status: 'dirty' },
    ];
    await renderAt('/admin/pages');
    const recovery = await screen.findByRole('region', { name: 'Not on any page' });
    for (const title of ['Opening copy', 'The old headline', 'The old subtitle', 'The old photo']) {
      const row = within(within(recovery).getByText(title).closest('li'));
      fireEvent.click(row.getByRole('button', { name: 'Move to section…' }));
      expect(row.getByRole('option', { name: 'Scholarships · Intro' })).toBeInTheDocument();
      expect(row.queryByRole('option', { name: 'Home · Sponsors' })).not.toBeInTheDocument();
      if (title === 'The old subtitle') {
        expect(row.getByRole('option', { name: 'Home · Hero' })).toBeInTheDocument();
      } else {
        expect(row.queryByRole('option', { name: 'Home · Hero' })).not.toBeInTheDocument();
      }
    }
  });
});

// Staff bookmarks and old links still name /admin/content (issue #1153).
describe('old /admin/content addresses', () => {
  function Location() {
    const { pathname, search } = useLocation();
    return <output data-testid="location">{pathname + search}</output>;
  }

  beforeEach(() => {
    const odd = { ...SCHOLARSHIPS_PAGE.sections[0], id: 'a b/c', label: 'Odd section' };
    sources.cmsPages_drafts = [{ ...SCHOLARSHIPS_PAGE, sections: [...SCHOLARSHIPS_PAGE.sections, odd] }];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
  });

  it.each([
    ['the content index', '/admin/content', '/admin/pages'],
    ['a page', '/admin/content/scholarships', '/admin/pages/scholarships'],
    ['a section', '/admin/content/scholarships/intro', pageSectionPath('scholarships', 'intro')],
    ['a section whose id needs encoding', '/admin/content/scholarships/a%20b%2Fc', pageSectionPath('scholarships', 'a b/c')],
    ['a block', '/admin/content/scholarships/intro/body', blockEditorPath('scholarships', 'intro', 'body')],
    ['a new block', '/admin/content/scholarships/intro/_new', blockEditorPath('scholarships', 'intro', '_new')],
    ['a new block with its query', '/admin/content/scholarships/intro/_new?mapEmbed=x', `${blockEditorPath('scholarships', 'intro', '_new')}?mapEmbed=x`],
  ])('sends %s to its place under Pages', async (_name, from, to) => {
    render(
      <MemoryRouter initialEntries={[from]}>
        <App />
        <Location />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(to), { timeout: 5000 });
    expect(screen.getByTestId('location').textContent).toBe(to);
    if (to === '/admin/pages') {
      expect(await screen.findByRole('heading', { level: 1, name: 'Pages' })).toBeInTheDocument();
    } else if (to.includes('/blocks/_new')) {
      expect(await screen.findByRole('group', { name: 'Block type' })).toBeInTheDocument();
    } else if (to.includes('/blocks/')) {
      expect((await findRichText()).innerHTML).toBe('<p>Scholarships open in spring.</p>');
    } else if (to.includes('?section=')) {
      const label = to.endsWith('intro') ? 'Intro 1 block' : 'Odd section 0 blocks';
      expect(await screen.findByRole('button', { name: label })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getAllByRole('region', { name: 'Blocks' })).toHaveLength(1);
    } else {
      expect(await screen.findByRole('button', { name: 'Intro 1 block' })).toHaveAttribute('aria-expanded', 'false');
    }
  });
});

describe('the block editor at its page address', () => {
  it('waits for both revisions before it fills the form and saves the draft values', async () => {
    // If the live listener reports before cmsContent_drafts, `existingRow`
    // is already truthy (live-only) while the real dirty draft is still in
    // flight. Adopting from the stale live content here — and never
    // revisiting it once the draft lands, since adoption is a one-shot —
    // would make a later "Save draft" overwrite the operator's unpublished
    // changes with it.
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent = [{ ...BODY_BLOCK_DRAFT, value: '<p>STALE live content</p>', status: undefined }];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    silentCollections = ['cmsContent_drafts'];

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/body');

    expect(await screen.findByText('Loading block…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Text' })).toBeNull();

    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')(sources.cmsContent_drafts));
    expect((await findRichText()).innerHTML).toBe('<p>Scholarships open in spring.</p>');

    fetch.mockResolvedValueOnce(okResponse({ docId: 'intro__body', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields.value).toBe('<p>Scholarships open in spring.</p>');
  });

  it('keeps the form closed when the content drafts listener fails before it reports', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent = [{ ...BODY_BLOCK_DRAFT, value: '<p>STALE live content</p>', status: undefined }];
    silentCollections = ['cmsContent_drafts'];

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/body');
    await waitFor(() => expect(adminErrors.has('cmsContent_drafts')).toBe(true));
    act(() => adminErrors.get('cmsContent_drafts')(new Error('permission denied')));

    expect(await screen.findByText(/This block could not load/i)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Text' })).toBeNull();
  });

  it('keeps a field literally named "new" editable — the create route uses a different segment', async () => {
    // A cmsContent field id may legitimately be 'new' (SECTION_FIELD_RE
    // only requires an alnum first character); the creation route must not
    // collide with it or this URL would always render a blank create form
    // instead of this real field's editor.
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [{ ...BODY_BLOCK_DRAFT, id: 'intro__new', field: 'new' }];

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/new');

    expect((await findRichText()).innerHTML).toBe('<p>Scholarships open in spring.</p>');
    expect(screen.queryByLabelText('Field id')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete this block' })).toBeInTheDocument();
  });
});

describe('creating and editing a block', () => {
  it('creates a block and saves it as a draft only', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    fetch.mockResolvedValueOnce(okResponse({ docId: 'intro__body', status: 'dirty' }));

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/_new');

    expect(screen.queryByLabelText('Field id')).not.toBeInTheDocument();
    await chooseBlockType('Text');
    await replaceRichText(await findRichText(), '<p>Hello</p>', 'Hello');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(urlOf(0)).toMatch(/\/cmsCreateContent$/);
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer id-token');
    expect(bodyOf(0)).toEqual({
      pageId: 'scholarships',
      section: 'intro',
      field: 'hello',
      fields: { blockType: 'richtext', value: '<p>Hello</p>', order: 0 },
      visible: true,
    });
    expect(fetch.mock.calls.some((call) => String(call[0]).endsWith('/cmsPublish'))).toBe(false);
    expect(await screen.findByText(/not public until you publish/i)).toBeInTheDocument();
  });

  it('waits for both content revisions before a new block can take an order', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent = [{ ...BODY_BLOCK_DRAFT, status: undefined }];
    silentCollections = ['cmsContent_drafts'];
    await renderAt('/admin/pages/scholarships/sections/intro/blocks/_new');
    expect(await screen.findByText('Loading block…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  });

  it('offers every block type for a custom section, driven by the registry', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    await renderAt('/admin/pages/scholarships/sections/intro/blocks/_new');

    const picker = await screen.findByRole('group', { name: 'Block type' });
    await waitFor(() => {
      // Short text is not offered for a new block where Text is (#1184).
      expect(within(picker).getAllByRole('radio').map((radio) => radio.value)).toEqual(BLOCK_TYPE_IDS.filter((id) => id !== 'text'));
    });
    for (const radio of within(picker).getAllByRole('radio')) {
      expect(radio).toBeEnabled();
      expect(radio).toHaveAccessibleDescription(/\S/);
      expect(radio.closest('label').querySelector('.admin-block-picker__example')).not.toBeEmptyDOMElement();
    }
    expect(await within(picker).findByText('The program is out')).toBeInTheDocument();

    // Switching the block type swaps the value fields the registry declares.
    fireEvent.click(within(picker).getByRole('radio', { name: 'Text block' }));
    expect(await findRichText()).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole('radio', { name: 'Number block' }));
    expect(screen.getByLabelText(/^Caption/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Figure' })).toBeInTheDocument();
    // stat declares its own registry 'order' field. The section list sets
    // order, so the value form renders neither that field nor an Order input.
    expect(screen.queryByLabelText('Order')).toBeNull();
    expect(screen.queryByLabelText(/^order \(optional\)/)).toBeNull();
  });

  it('loads an existing draft’s value and updates it via cmsUpdateContent', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    fetch.mockResolvedValueOnce(okResponse({ docId: 'intro__body', status: 'dirty' }));

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/body');

    const editor = await findRichText();
    expect(editor.innerHTML).toBe('<p>Scholarships open in spring.</p>');
    await replaceRichText(editor, '<p>Updated copy.</p>', 'Updated copy.');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(urlOf(0)).toMatch(/\/cmsUpdateContent$/);
    expect(bodyOf(0)).toMatchObject({
      section: 'intro',
      field: 'body',
      fields: { blockType: 'richtext', value: '<p>Updated copy.</p>', order: 1 },
    });
    // Stored bookkeeping never travels back.
    expect(bodyOf(0).fields).not.toHaveProperty('status');
    expect(bodyOf(0).fields).not.toHaveProperty('revision');
  });

  it('publishes with the content call followed by cmsPublish for that one block', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    fetch
      .mockResolvedValueOnce(okResponse({ docId: 'intro__body', status: 'dirty', savedAt: 1790000000000 }))
      .mockResolvedValueOnce(
        okResponse({
          queueId: 'q1',
          status: 'done',
          results: { cmsContent: { published: ['intro__body'], skipped: [] } },
        }),
      );

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/body');
    fireEvent.click(await screen.findByRole('button', { name: 'Save and publish' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(urlOf(0)).toMatch(/\/cmsUpdateContent$/);
    expect(urlOf(1)).toMatch(/\/cmsPublish$/);
    // The stamp the save returned (#1790).
    expect(bodyOf(1)).toEqual({ collection: 'cmsContent', docIds: ['intro__body'], reviewedAt: { cmsContent: { intro__body: 1790000000000 } } });
    expect(await screen.findByText('Published.', { selector: 'p[role="status"]' })).toBeInTheDocument();
  });

  it('blocks the save when a required registry field is left blank', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    await renderAt('/admin/pages/scholarships/sections/intro/blocks/_new');

    await chooseBlockType('Number');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Figure: is required.');
    expect(alert).toHaveTextContent('Caption: is required.');
    expect(screen.getByLabelText(/^Figure/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/^Caption/)).toHaveAttribute('aria-invalid', 'true');
    // The server never even sees an incomplete block — this is caught
    // client-side, since the generic content endpoints validate only
    // reserved keys, never block shape.
    expect(fetch).not.toHaveBeenCalled();
    // The summary links each field (#2551), and a fixed field leaves it.
    expect(alert).toHaveTextContent('Fix 6 things before saving.');
    await waitFor(() => expect(alert).toHaveFocus());
    fireEvent.click(within(alert).getByRole('button', { name: 'Caption: is required.' }));
    expect(screen.getByLabelText(/^Caption/)).toHaveFocus();
    fireEvent.change(screen.getByLabelText(/^Figure/), { target: { value: '42' } });
    expect(await screen.findByText('Fix 5 things before saving.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Figure/)).not.toHaveAttribute('aria-invalid');
  });

  it('links a gallery with no pictures to the way to choose them', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    await renderAt('/admin/pages/scholarships/sections/intro/blocks/_new');

    await chooseBlockType('Gallery');
    // A phone showing the preview goes back to the fields the summary links.
    fireEvent.click(screen.getByRole('button', { name: 'Preview', pressed: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByRole('button', { name: 'Edit', pressed: true })).toBeInTheDocument();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Fix 1 thing before saving.');
    // A link followed from the preview shows the edit pane too.
    fireEvent.click(screen.getByRole('button', { name: 'Preview', pressed: false }));
    fireEvent.click(within(alert).getByRole('button', { name: /is required/ }));
    expect(screen.getByRole('button', { name: 'Edit', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose pictures…' })).toHaveFocus();
    expect(fetch).not.toHaveBeenCalled();
  });

  // The stat contract (design brief §2.1.1) is enforced from PR3 on: the
  // editor asks for all four parts and refuses to save without them, and
  // the server rejects a write that misses one.
  it('requires all four parts of the stat contract, and says what each is for', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    await renderAt('/admin/pages/scholarships/sections/intro/blocks/_new');

    await chooseBlockType('Number');
    fireEvent.change(screen.getByLabelText(/^Figure/), { target: { value: '42' } });
    fireEvent.change(screen.getByLabelText(/^Caption/), { target: { value: 'scholarships awarded' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    const alert = await screen.findByRole('alert');
    for (const label of ['Finding', 'What it counts', 'Source', 'Screen reader text']) {
      expect(alert).toHaveTextContent(`${label}: is required.`);
      expect(screen.getByLabelText(label)).toHaveAttribute('aria-invalid', 'true');
    }
    // Each field says what belongs in it, so "required" is actionable.
    expect(screen.getByLabelText('Finding')).toHaveAccessibleDescription(
      /State the finding in words/,
    );
    expect(screen.getByLabelText('Source')).toHaveAccessibleDescription(/the date you read it/);
    expect(fetch).not.toHaveBeenCalled();
  });

  // Issue #1184: Short text could not take a link. Switching an existing
  // Short text block to Text keeps its words, escaped, as one paragraph.
  it.each([
    { route: 'directly', intermediateType: null },
    { route: 'after trying another type', intermediateType: 'Number' },
  ])('keeps the words when a Short text block becomes Text $route', async ({ intermediateType }) => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [SHORT_TEXT_BLOCK_DRAFT];
    fetch.mockResolvedValueOnce(okResponse({ docId: 'intro__note', status: 'dirty' }));

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/note');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit block settings' }));
    const picker = screen.getByRole('group', { name: 'Block type' });
    expect(within(picker).getByRole('radio', { name: 'Short text block' })).toBeChecked();
    if (intermediateType) {
      const option = within(picker).getByRole('radio', { name: `${intermediateType} block` });
      fireEvent.click(option);
      expect(option).toBeChecked();
    }
    fireEvent.click(screen.getByRole('checkbox', { name: 'Visible' }));
    fireEvent.click(within(picker).getByRole('radio', { name: 'Text block' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toMatchObject({
      visible: false,
      fields: {
        blockType: 'richtext',
        order: 3,
        value: '<p>Fees &amp; deadlines &lt;2027&gt;</p>',
        translations: { es: { value: '<p>Cuotas &amp; plazos &lt;2027&gt;</p>' } },
      },
    });
  });

  it('restores edits in both Text languages after trying Number', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [SHORT_TEXT_BLOCK_DRAFT];

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/note');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit block settings' }));
    await chooseBlockType('Text');
    fireEvent.click(screen.getByRole('button', { name: 'Spanish translation' }));
    await replaceRichText(await findRichText(), '<p><strong>Updated fees</strong></p>', 'Updated fees');
    await replaceRichText(await findRichText('Spanish Text'), '<p>Cuotas actualizadas</p>', 'Cuotas actualizadas');

    await chooseBlockType('Number');
    expect(screen.getByRole('textbox', { name: 'Figure' })).toBeInTheDocument();
    await chooseBlockType('Text');

    expect((await findRichText()).innerHTML).toBe('<p><strong>Updated fees</strong></p>');
    expect((await findRichText('Spanish Text')).innerHTML).toBe('<p>Cuotas actualizadas</p>');
  });

  it('restores the original Short text in both languages when returning from edited Text', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [SHORT_TEXT_BLOCK_DRAFT];
    fetch.mockResolvedValueOnce(okResponse({ docId: 'intro__note', status: 'dirty' }));

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/note');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit block settings' }));
    await chooseBlockType('Text');
    fireEvent.click(screen.getByRole('button', { name: 'Spanish translation' }));
    await replaceRichText(await findRichText(), '<p>Updated fees</p>', 'Updated fees');
    await replaceRichText(await findRichText('Spanish Text'), '<p>Cuotas actualizadas</p>', 'Cuotas actualizadas');
    await chooseBlockType('Short text');
    expect(screen.getByRole('textbox', { name: 'Text' })).toHaveValue('Fees & deadlines <2027>');
    expect(screen.getByRole('textbox', { name: 'Spanish Text' })).toHaveValue('Cuotas & plazos <2027>');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // The restored Spanish text matches the saved draft, so the server keeps it.
    expect(bodyOf(0).fields).toEqual({
      blockType: 'text', value: 'Fees & deadlines <2027>', order: 3,
    });
  });

  it.each([
    { field: 'Text', value: 'Fees for 2027', english: '<p>Fees for 2027</p>', spanish: '<p>Cuotas actualizadas</p>' },
    { field: 'Spanish Text', value: 'Cuotas de 2027', english: '<p><strong>Updated fees</strong></p>', spanish: '<p>Cuotas de 2027</p>' },
  ])('uses the newer Short text edit in $field while keeping the other Text language', async ({ field, value, english, spanish }) => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [SHORT_TEXT_BLOCK_DRAFT];

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/note');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit block settings' }));
    await chooseBlockType('Text');
    fireEvent.click(screen.getByRole('button', { name: 'Spanish translation' }));
    await replaceRichText(await findRichText(), '<p><strong>Updated fees</strong></p>', 'Updated fees');
    await replaceRichText(await findRichText('Spanish Text'), '<p>Cuotas actualizadas</p>', 'Cuotas actualizadas');

    await chooseBlockType('Short text');
    fireEvent.change(screen.getByRole('textbox', { name: field }), { target: { value } });
    await chooseBlockType('Text');

    expect((await findRichText()).innerHTML).toBe(english);
    expect((await findRichText('Spanish Text')).innerHTML).toBe(spanish);
  });

  it('keeps newer Short text and Text edits when a Short text save finishes', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [SHORT_TEXT_BLOCK_DRAFT];
    let finishSave;
    fetch.mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/note');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit block settings' }));
    await chooseBlockType('Text');
    await chooseBlockType('Short text');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    await chooseBlockType('Text');
    fireEvent.click(screen.getByRole('button', { name: 'Spanish translation' }));
    await replaceRichText(await findRichText('Spanish Text'), '<p>Cuotas actualizadas</p>', 'Cuotas actualizadas');
    await chooseBlockType('Short text');
    await act(async () => finishSave(okResponse({ docId: 'intro__note', status: 'dirty' })));

    fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'Fees for 2027' } });
    await chooseBlockType('Text');
    expect((await findRichText()).innerHTML).toBe('<p>Fees for 2027</p>');
    expect((await findRichText('Spanish Text')).innerHTML).toBe('<p>Cuotas actualizadas</p>');
  });

  it('restores both languages after trying Number on a block that started as Text', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [{
      ...BODY_BLOCK_DRAFT,
      translations: { es: { value: '<p>Las becas abren en primavera.</p>' } },
    }];

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/body');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit block settings' }));
    expect(screen.getByRole('radio', { name: 'Text block' })).toBeChecked();
    await chooseBlockType('Number');
    expect(screen.getByRole('textbox', { name: 'Figure' })).toBeInTheDocument();
    await chooseBlockType('Text');
    fireEvent.click(screen.getByRole('button', { name: 'Spanish translation' }));

    expect((await findRichText()).innerHTML).toBe('<p>Scholarships open in spring.</p>');
    expect((await findRichText('Spanish Text')).innerHTML).toBe('<p>Las becas abren en primavera.</p>');
  });

  it('clears the old block type’s stale fields when switching types', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [CTA_BLOCK_DRAFT];
    fetch.mockResolvedValueOnce(okResponse({ docId: 'intro__cta1', status: 'dirty' }));

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/cta1');
    // An existing block keeps its type behind the settings summary.
    fireEvent.click(await screen.findByRole('button', { name: 'Edit block settings' }));
    await chooseBlockType('Number');
    fireEvent.change(screen.getByLabelText(/^Figure/), { target: { value: '42' } });
    fireEvent.change(screen.getByLabelText(/^Caption/), { target: { value: 'scholarships awarded' } });
    // A stat carries its four-part contract (design brief §2.1.1), and the
    // editor will not save one without it.
    fireEvent.change(screen.getByLabelText('Finding'), {
      target: { value: 'The fund placed every applicant it could' },
    });
    fireEvent.change(screen.getByLabelText('What it counts'), {
      target: { value: 'Awards made from the 2026 fund, across both rounds.' },
    });
    fireEvent.change(screen.getByLabelText('Source'), {
      target: { value: 'Scholarship committee minutes, read 1 September 2026.' },
    });
    fireEvent.change(screen.getByLabelText('Screen reader text'), {
      target: { value: 'The fund awarded 42 scholarships in 2026.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // cta's `url`, `external` and style fields are not part of stat's fields — cmsUpdateContent
    // merges submitted fields onto the prior draft, so without an explicit
    // clear they would otherwise survive under the new block type forever.
    expect(bodyOf(0).fields).toEqual({
      blockType: 'stat',
      order: 2, // unaffected — the shared Order control, not a per-type field
      value: '42',
      label: 'scholarships awarded',
      takeaway: 'The fund placed every applicant it could',
      description: 'Awards made from the 2026 fund, across both rounds.',
      source: 'Scholarship committee minutes, read 1 September 2026.',
      alt: 'The fund awarded 42 scholarships in 2026.',
      url: '__cms_delete_field__',
      external: '__cms_delete_field__',
      size: '__cms_delete_field__',
      corners: '__cms_delete_field__',
      color: '__cms_delete_field__',
      textColor: '__cms_delete_field__',
    });
  });

  it('deletes a block through cmsDeleteContent', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    fetch.mockResolvedValueOnce(okResponse({ entries: [], nextCursor: null }));
    fetch.mockResolvedValueOnce(okResponse({ deleted: ['cmsContent/intro__body', 'cmsContent_drafts/intro__body'] }));

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/body');
    // Moment 3: the first press states the cost, the second does the work.
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete this block' }));
    await screen.findByText(/has no published version and cannot be restored after deletion/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(urlOf(0)).toMatch(/\/cmsGetVersionHistory$/);
    expect(bodyOf(0)).toEqual({ docPath: 'cmsContent/intro__body', limit: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Delete this block' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(urlOf(1)).toMatch(/\/cmsDeleteContent$/);
    expect(bodyOf(1)).toEqual({ section: 'intro', field: 'body', expected: { edit: '["draft","ignored",null]', live: null } });
  });
});

describe('server errors and publish skips', () => {
  it('replaces server diagnostics with a recovery message', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    fetch.mockResolvedValueOnce(
      errorResponse(400, 'bad-request', 'fields may not set reserved keys: revision, status.'),
    );

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/_new');
    // Fill the required value field so this reaches the network call at
    // all — an empty one is caught by client-side validation first, which
    // has its own test.
    await chooseBlockType('Text');
    await replaceRichText(await findRichText(), '<p>Hi</p>', 'Hi');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/The change was not saved/);
  });

  it('does not claim success when cmsPublish skipped the block', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    fetch
      .mockResolvedValueOnce(okResponse({ docId: 'intro__body', status: 'dirty' }))
      .mockResolvedValueOnce(
        okResponse({
          queueId: 'q1',
          status: 'done',
          results: {
            cmsContent: {
              published: [],
              skipped: [{ docId: 'intro__body', reason: 'conflict' }],
            },
          },
        }),
      );

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/body');
    fireEvent.click(await screen.findByRole('button', { name: 'Save and publish' }));

    expect(
      (await screen.findAllByText(/One item was edited while publishing/i)).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText('Published.', { exact: true })).toBeNull();
  });

  it('resumes a part-way publish with its queueId instead of republishing', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    fetch
      .mockResolvedValueOnce(okResponse({ docId: 'intro__body', status: 'dirty' }))
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({
          error: { code: 'publish-failed', message: 'Publish failed part-way.' },
          queueId: 'queue-9',
        }),
      })
      .mockResolvedValueOnce(
        okResponse({
          queueId: 'queue-9',
          status: 'done',
          results: { cmsContent: { published: ['intro__body'], skipped: [] } },
        }),
      );

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/body');
    fireEvent.click(await screen.findByRole('button', { name: 'Save and publish' }));
    const resume = await screen.findByRole('button', { name: 'Resume publish' });

    fireEvent.click(resume);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(bodyOf(2)).toEqual({ queueId: 'queue-9' });
    expect(await screen.findByText('Published.', { selector: 'p[role="status"]' })).toBeInTheDocument();
  });

  it('keeps the notice of a stored draft when the page then refuses a save', async () => {
    sources.cmsPages_drafts = [SCHOLARSHIPS_PAGE];
    sources.cmsContent_drafts = [BODY_BLOCK_DRAFT];
    fetch
      .mockResolvedValueOnce(okResponse({ docId: 'intro__body', status: 'dirty' }))
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: { code: 'publish-failed', message: 'Publish failed part-way.' }, queueId: 'queue-9' }),
      });

    await renderAt('/admin/pages/scholarships/sections/intro/blocks/body');
    fireEvent.click(await screen.findByRole('button', { name: 'Save and publish' }));
    await screen.findByRole('button', { name: 'Resume publish' });

    const editor = await findRichText();
    act(() => {
      Quill.find(editor.parentElement).setText('', 'user');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Fix 1 thing before saving.')).toBeInTheDocument();
    expect(screen.getByText('The draft is saved, and it is not published')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume publish' })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

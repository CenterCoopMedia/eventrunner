// Content block editor's value-field routing (issue #76). BlockValueFields
// (AdminContentBlockEditor.jsx) renders one control per registry field
// (shared/blockTypes), keyed off `field.type` — every `url` field used to fall
// through to a plain TextField. Only the image block's `url` actually names
// a Storage object path; it now routes through ImagePicker,
// exactly as AdminBranding's logo slots do (AdminBranding.jsx). cta.url and
// link_group.url are real external destinations and must stay plain text —
// pinned here so a future edit to the `url` branch cannot widen the picker
// to them by accident.
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import Quill from 'quill/core.js';
import RichTextBlock from '../../components/blocks/RichTextBlock.jsx';

// A live config/features document, when a test sets one. Null leaves the
// build snapshot's flags in place.
let liveFeatures = null;
let liveEvent = null;
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext) => {
    if (docId === 'features' && liveFeatures) onNext(liveFeatures);
    if (docId === 'event' && liveEvent) onNext(liveEvent);
    return () => {};
  },
}));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));

// BlockTypePicker.test.jsx exercises the public examples. Keep the real
// picker radios and editor fields here without rendering those sample blocks.
vi.mock('../../components/blocks/SectionBlocks.jsx', () => ({ default: () => null }));
vi.mock('../components/media/MediaLibrary.jsx', () => ({
  default: ({ onSelect }) => (
    <div>
      <button type="button" onClick={() => onSelect({ path: 'cms-images/a/stage.jpg', alt: 'A speaker on stage' })}>Pick stage</button>
      <button type="button" onClick={() => onSelect({ path: 'cms-images/b/plain.jpg' })}>Pick plain</button>
    </div>
  ),
}));

// cmsPages/cmsContent each have a live + drafts sibling; both listeners must
// report (useAdminPages.js, useAdminContent.js) before the editor treats the
// section/block as known.
let pagesLive = [];
let pagesDrafts = [];
let contentLive = [];
let contentDrafts = [];
const adminSubscriptions = new Map();
const COLLECTIONS = {
  cmsPages: () => pagesLive,
  cmsPages_drafts: () => pagesDrafts,
  cmsContent: () => contentLive,
  cmsContent_drafts: () => contentDrafts,
};
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext) => {
    adminSubscriptions.set(name, onNext);
    onNext(COLLECTIONS[name]?.() ?? []);
    return () => adminSubscriptions.delete(name);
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
// Load route modules in setup so the first test measures the editor, without a cold transform.
import '../AdminApp.jsx';
import './AdminContentBlockEditor.jsx';
import { waitForListener } from '../testListeners.js';

const HOME_PAGE = {
  id: 'home',
  label: 'Home',
  path: '/',
  icon: null,
  order: 0,
  visible: true,
  systemPage: true,
  sections: [
    {
      id: 'hero',
      label: 'Hero',
      description: 'Top of the home page.',
      allowedBlocks: ['text', 'cta', 'image'],
      maxBlocks: 5,
      reorderable: true,
      defaultBlocks: [],
    },
  ],
};

function okResponse(body = {}) {
  return { ok: true, status: 200, json: async () => body };
}

// November 13 demo seed (c9803afa, details__hub), after the move sanitizer
// adds rel. The older formatting fixture uses its link and the sanitizer's
// supported line break spelling from functions/src/cms/richText.test.cjs.
const SEED_LINK = '<a href="https://nclocal.org/hub/" rel="noopener noreferrer">Explore The Hub</a>';
const SEED_BODY = 'for newsroom resources, an ecosystem newsletter and convenings.';
const LEGACY_TEXT = `<p>${SEED_LINK}   ${SEED_BODY}</p>`;
const CLEAN_TEXT = `<p>${SEED_LINK} ${SEED_BODY}</p>`;
const LEGACY_LINE_BREAK = `<p>${SEED_LINK}<br>${SEED_BODY}</p>`;
const CLEAN_LINE_BREAK = `<p>${SEED_LINK}</p><p>${SEED_BODY}</p>`;

function restoreTextDraft(value) {
  pagesLive = [{ ...HOME_PAGE, sections: [{ ...HOME_PAGE.sections[0], id: 'intro', allowedBlocks: ['richtext'] }] }];
  contentDrafts = [{ id: 'intro__hub', section: 'intro', field: 'hub', blockType: 'richtext', value, visible: true, status: 'dirty' }];
  return renderAt('/admin/pages/home/sections/intro/blocks/hub');
}

function expectCleanEditor() {
  expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  expect(fetch.mock.calls.some(([url]) => String(url).includes('cmsUpdateContent'))).toBe(false);
}

function CurrentAddress() {
  return <span data-testid="address" hidden>{useLocation().pathname}</span>;
}

async function renderAt(path, { strict = false } = {}) {
  const routed = (
    <MemoryRouter
      initialEntries={[path]}
    >
      <App />
      <CurrentAddress />
    </MemoryRouter>
  );
  const result = render(strict ? <StrictMode>{routed}</StrictMode> : routed);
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
  await screen.findByRole('heading', { level: 1 });
  return result;
}

async function pasteHtml(editor, html, text) {
  fireEvent.paste(editor, {
    clipboardData: {
      getData(type) {
        return type === 'text/html' ? html : text;
      },
    },
  });
  await waitFor(() => expect(editor).toHaveTextContent(text));
}

/** Pick a block type the way staff do: by its radio in the picker. */
async function chooseBlockType(label) {
  fireEvent.click(await screen.findByRole('radio', { name: `${label} block` }));
}

beforeEach(() => {
  liveFeatures = null;
  liveEvent = null;
  pagesLive = [HOME_PAGE];
  pagesDrafts = [];
  contentLive = [];
  contentDrafts = [];
  globalThis.fetch = vi.fn(() => Promise.resolve(okResponse({ docId: 'hero__banner' })));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('AdminContentBlockEditor value fields', () => {
  it('routes the image block’s url field through ImagePicker, not a plain text field', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');

    const picker = within(await screen.findByRole('group', { name: 'Block type' }));
    fireEvent.click(picker.getByRole('radio', { name: 'Image block' }));

    // ImagePicker's own affordance — a bare TextField never renders this.
    const content = within(screen.getByRole('heading', { name: 'Content', level: 2 }).closest('section'));
    // The home hero's picture has a second picker, for dark mode (#2055).
    expect(content.getAllByRole('button', { name: /choose or upload/i })).toHaveLength(2);
    expect(content.getByLabelText('Image for dark mode (optional)')).toHaveValue('');
    const urlInput = content.getByLabelText('Image');
    expect(urlInput).not.toHaveAttribute('type', 'url');
    expect(screen.queryByLabelText('Image size')).not.toBeInTheDocument();
    fireEvent.change(urlInput, { target: { value: 'cms-images/banner.jpg' } });
    expect(urlInput).toHaveValue('cms-images/banner.jpg');

    fireEvent.change(content.getByLabelText('Alt text'), { target: { value: 'Banner' } });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    expect(fetch).toHaveBeenCalled();
    const call = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    expect(call).toBeTruthy();
    const body = JSON.parse(call[1].body);
    expect(body.fields.url).toBe('cms-images/banner.jpg');
  });

  it('shows and links the reason a content type is refused (issue 2622)', async () => {
    contentLive = [{ id: 'hero__note', section: 'hero', field: 'note', blockType: 'cta', label: 'Go', url: '/tickets', order: 0, visible: true }];
    await renderAt('/admin/pages/home/sections/hero/blocks/note');
    // functions/src/cms/content.cjs writes these words.
    fetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: { code: 'bad-request', message: 'blockType: the hero already has its maximum of 5 blocks.' } }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Save draft' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Content type: the hero already has its maximum of 5 blocks.' }));
    expect(screen.getByRole('group', { name: 'Block type' })).toContainElement(document.activeElement);
  });

  it('gives a different library picture its own alt text, even none', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    const picker = within(await screen.findByRole('group', { name: 'Block type' }));
    fireEvent.click(picker.getByRole('radio', { name: 'Image block' }));
    const content = within(screen.getByRole('heading', { name: 'Content', level: 2 }).closest('section'));
    const alt = content.getByLabelText('Alt text');
    const choose = (name) => {
      fireEvent.click(content.getAllByRole('button', { name: /choose or upload/i })[0]);
      fireEvent.click(screen.getByRole('button', { name }));
    };

    choose('Pick stage');
    expect(alt).toHaveValue('A speaker on stage');
    choose('Pick plain');
    expect(content.getByLabelText('Image')).toHaveValue('cms-images/b/plain.jpg');
    expect(alt).toHaveValue('');
  });

  it('saves image size and alignment for an image in the page body', async () => {
    pagesLive = [{ ...HOME_PAGE, sections: [{ ...HOME_PAGE.sections[0], id: 'welcome', allowedBlocks: ['image'] }] }];
    await renderAt('/admin/pages/home/sections/welcome/blocks/_new');
    const size = await screen.findByLabelText('Image size');
    const alignment = screen.getByLabelText('Image alignment');
    expect(size).toHaveValue('full');
    expect(alignment).toHaveValue('left');
    fireEvent.change(screen.getByLabelText('Image'), { target: { value: 'cms-images/banner.jpg' } });
    fireEvent.change(screen.getByLabelText('Alt text'), { target: { value: 'Banner' } });
    fireEvent.change(size, { target: { value: 'medium' } });
    fireEvent.change(alignment, { target: { value: 'right' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const call = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    expect(JSON.parse(call[1].body).fields).toMatchObject({ blockType: 'image', size: 'medium', alignment: 'right' });
  });

  // The Home hero takes text, a button and an image. The picker lists those
  // first and keeps the rest visible but disabled, with the reason.
  it('keeps the Home hero restriction in the picker: only its own types can be chosen', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    const picker = await screen.findByRole('group', { name: 'Block type' });
    const radios = within(picker).getAllByRole('radio');
    expect(radios.map((radio) => radio.value)).toEqual([
      'text', 'image', 'cta',
      ...BLOCK_TYPE_IDS.filter((id) => !['text', 'image', 'cta'].includes(id)),
    ]);
    const enabled = radios.filter((radio) => !radio.disabled).map((radio) => radio.value);
    expect(enabled).toEqual(['text', 'image', 'cta']);
    const paragraphs = within(picker).getByRole('radio', { name: 'Text block' });
    expect(paragraphs).toBeDisabled();
    expect(paragraphs).toHaveAccessibleDescription(/^Hero takes only short text, button and image\.$/);
    expect(within(picker).getByRole('radio', { name: 'Button block' })).toHaveAccessibleDescription(
      'A button that takes readers to another page.',
    );
  });

  it('keeps cta.url as a plain text field, never the image picker', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');

    await chooseBlockType('Button');

    expect(screen.queryByRole('button', { name: /choose or upload/i })).not.toBeInTheDocument();
    const urlInput = screen.getByLabelText('Destination');
    expect(urlInput).toHaveAttribute('type', 'url');
    fireEvent.change(urlInput, { target: { value: 'https://example.org/register' } });
    expect(urlInput).toHaveValue('https://example.org/register');
  });

  it('offers only readable text colors for the button color and saves the style', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    await chooseBlockType('Button');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Register' } });
    fireEvent.change(screen.getByLabelText('Destination'), { target: { value: 'https://example.org/register' } });

    const textColor = screen.getByLabelText('Text color');
    const options = () => [...textColor.querySelectorAll('option')].map((option) => option.value);
    expect(options()).toEqual(['surface']);
    fireEvent.change(screen.getByLabelText('Button color'), { target: { value: 'surface' } });
    expect(options()).toEqual(['ink', 'accent', 'accent-strong', 'ink-muted']);
    fireEvent.change(textColor, { target: { value: 'accent' } });
    // A text color the new button color cannot carry goes back to its default.
    fireEvent.change(screen.getByLabelText('Button color'), { target: { value: 'surface-alt' } });
    expect(textColor).toHaveValue('ink');
    fireEvent.change(screen.getByLabelText('Button color'), { target: { value: 'surface' } });
    fireEvent.change(textColor, { target: { value: 'accent' } });
    fireEvent.change(screen.getByLabelText('Button size'), { target: { value: 'large' } });
    fireEvent.change(screen.getByLabelText('Corners'), { target: { value: 'rounded' } });
    expect(screen.getByText('How the button looks on the site').nextElementSibling.querySelector('a'))
      .toHaveClass('bg-surface', 'text-accent', 'rounded-action-round');

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Draft saved. It is not public until you publish.');
    const save = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    const { field } = JSON.parse(save[1].body);
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(`/admin/pages/home/sections/hero/blocks/${field}`));
    expect(JSON.parse(save[1].body).fields).toMatchObject({
      blockType: 'cta', size: 'large', corners: 'rounded', color: 'surface', textColor: 'accent',
    });
  });

  it('asks for a banner picture only on the picture background, and saves a brand-color banner without one', async () => {
    pagesLive = [{ ...HOME_PAGE, sections: [{ ...HOME_PAGE.sections[0], id: 'welcome', allowedBlocks: [] }] }];
    await renderAt('/admin/pages/home/sections/welcome/blocks/_new');
    await chooseBlockType('Banner');
    fireEvent.change(screen.getByLabelText('Heading'), { target: { value: 'Join us this spring' } });
    expect(screen.getByLabelText('Picture')).toBeInTheDocument();
    expect(screen.getByLabelText('Alt text')).toBeInTheDocument();
    // The gradient beside the picture is on unless an organizer turns it off.
    expect(screen.getByRole('checkbox', { name: /^Gradient/ })).toBeChecked();
    // Size and side default to the banner's look before these choices existed.
    expect(screen.getByLabelText('Picture size')).toHaveDisplayValue('Site default');
    expect(screen.getByLabelText('Picture side')).toHaveDisplayValue('Right');

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect((await screen.findAllByText(/Picture: choose one, or pick another background\./)).length).toBeGreaterThan(0);
    expect(fetch.mock.calls.some(([url]) => String(url).includes('cmsCreateContent'))).toBe(false);

    fireEvent.change(screen.getByLabelText('Background'), { target: { value: 'brand' } });
    expect(screen.queryByRole('textbox', { name: 'Picture' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Alt text')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /^Gradient/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Picture size')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Picture side')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Draft saved. It is not public until you publish.');
    const save = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    expect(JSON.parse(save[1].body).fields).toMatchObject({ blockType: 'banner', heading: 'Join us this spring', background: 'brand' });
  });

  it('keeps link_group.url as a plain text field, never the image picker', async () => {
    pagesLive = [{ ...HOME_PAGE, sections: [{ ...HOME_PAGE.sections[0], id: 'resources', allowedBlocks: [] }] }];
    await renderAt('/admin/pages/home/sections/resources/blocks/_new');

    await chooseBlockType('Link');

    expect(screen.queryByRole('button', { name: /choose or upload/i })).not.toBeInTheDocument();
    const urlInput = screen.getByLabelText('Destination');
    expect(urlInput).toHaveAttribute('type', 'url');
    fireEvent.change(urlInput, { target: { value: 'https://example.org/resources' } });
    expect(urlInput).toHaveValue('https://example.org/resources');
  });

  it.each([
    ['Button', 'cta', 'Button text'],
    ['Link', 'link_group', 'Link text'],
  ])('previews and saves an HTTPS destination for a bare domain in a %s block', async (name, blockType, label) => {
    pagesLive = [{ ...HOME_PAGE, sections: [{ ...HOME_PAGE.sections[0], id: 'resources', allowedBlocks: [blockType] }] }];
    await renderAt('/admin/pages/home/sections/resources/blocks/_new');
    await chooseBlockType(name);
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'Get directions' } });
    if (blockType === 'link_group') fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'Getting here' } });

    const input = screen.getByLabelText('Destination');
    const address = 'maps.example.org/directions?q=north#parking';
    fireEvent.change(input, { target: { value: address } });
    expect(input).toHaveValue(address);
    const warning = screen.getByText(`Saves as https://${address}`);
    expect(warning.closest('[aria-live="polite"]')).toBeInTheDocument();
    expect(input.getAttribute('aria-describedby').split(' ')).toContain(warning.id);

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Draft saved. It is not public until you publish.');
    const save = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    expect(JSON.parse(save[1].body).fields).toMatchObject({ blockType, url: `https://${address}` });
  });

  // Launch rehearsal: "Explore the program → /schedule" saved with the
  // schedule off and no word from the editor (admin-09b-cta-saved.png).
  it('warns when a cta leads to a section that is off, and still saves it', async () => {
    liveFeatures = { schedule: false, speakers: true };
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    await chooseBlockType('Button');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Explore the program' } });
    const urlInput = screen.getByLabelText('Destination');
    fireEvent.change(urlInput, { target: { value: '/speakers' } });
    expect(screen.queryByText(/is off/)).toBeNull();

    fireEvent.change(urlInput, { target: { value: '/schedule' } });
    const warning = screen.getByText(
      'Public schedule is off. This link is hidden until it is turned on.',
    );
    expect(warning).toHaveAttribute('id');
    expect(urlInput.getAttribute('aria-describedby')).toContain(warning.id);

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes('cmsCreateContent'))).toBe(true));
    const call = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    expect(JSON.parse(call[1].body).fields).toMatchObject({ label: 'Explore the program', url: '/schedule' });
    expect(await screen.findByText('Draft saved. It is not public until you publish.')).toBeInTheDocument();
  });

  it('warns when a banner button leads to a section that is off', async () => {
    liveFeatures = { schedule: false, speakers: true };
    pagesLive = [{ ...HOME_PAGE, sections: [{ ...HOME_PAGE.sections[0], id: 'welcome', allowedBlocks: [] }] }];
    await renderAt('/admin/pages/home/sections/welcome/blocks/_new');
    await chooseBlockType('Banner');
    fireEvent.change(screen.getByLabelText('Button destination (optional)'), { target: { value: '/schedule' } });
    expect(screen.getByText('Public schedule is off. This button is hidden until it is turned on.')).toBeInTheDocument();
  });

  it('warns on a link group item too, and says nothing while the section is on', async () => {
    liveFeatures = { schedule: true, speakers: false };
    pagesLive = [{ ...HOME_PAGE, sections: [{ ...HOME_PAGE.sections[0], id: 'resources', allowedBlocks: [] }] }];
    await renderAt('/admin/pages/home/sections/resources/blocks/_new');
    await chooseBlockType('Link');
    const urlInput = screen.getByLabelText('Destination');
    fireEvent.change(urlInput, { target: { value: '/schedule' } });
    expect(screen.queryByText(/is off/)).toBeNull();
    fireEvent.change(urlInput, { target: { value: '/speakers/a-speaker' } });
    expect(screen.getByText(
      'Speaker directory is off. This link is hidden until it is turned on.',
    )).toBeInTheDocument();
  });

  // A fresh site seeds Recap, Guidelines and City guide hidden. A link to a
  // hidden page, or to an address no page has, opens the 404 page, so the
  // public site does not draw it and the editor says so.
  it('warns when a link leads to a hidden page or to an address no page has', async () => {
    pagesLive = [
      HOME_PAGE,
      { id: 'guidelines', label: 'Guidelines', path: '/guidelines', order: 13, visible: false, systemPage: false, sections: [] },
      { id: 'travel', label: 'Travel', path: '/travel', order: 2, visible: true, systemPage: false, sections: [] },
    ];
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    await chooseBlockType('Button');
    const urlInput = screen.getByLabelText('Destination');
    fireEvent.change(urlInput, { target: { value: '/travel' } });
    expect(screen.queryByText(/does not show this link/)).toBeNull();
    fireEvent.change(urlInput, { target: { value: '/guidelines#formats' } });
    expect(screen.getByText(
      'The Guidelines page is hidden. The public site does not show this link until you make the page visible in Pages.',
    )).toBeInTheDocument();
    fireEvent.change(urlInput, { target: { value: '/no-such-page' } });
    expect(screen.getByText(
      'No page has this address. The public site does not show this link until a visible page does.',
    )).toBeInTheDocument();
    // An app route and a file are not pages, and are never this question.
    fireEvent.change(urlInput, { target: { value: '/tickets' } });
    expect(screen.queryByText(/does not show this link/)).toBeNull();
    fireEvent.change(urlInput, { target: { value: '/files/kit.pdf' } });
    expect(screen.queryByText(/does not show this link/)).toBeNull();
  });

  // The warning appears while the operator types. A screen reader hears it
  // only if it lands in a live region that was on the page before it.
  it('announces the warning through a polite live region that is there before it appears', async () => {
    liveFeatures = { schedule: false };
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    await chooseBlockType('Button');
    const urlInput = screen.getByLabelText('Destination');
    const region = urlInput.parentElement.querySelector('[aria-live="polite"]');
    expect(region).not.toBeNull();
    expect(region).toBeEmptyDOMElement();
    fireEvent.change(urlInput, { target: { value: '/schedule' } });
    expect(urlInput.parentElement.querySelector('[aria-live="polite"]')).toBe(region);
    expect(region).toHaveTextContent('Public schedule is off.');
  });

  // Issue 193: the sponsors page's package section takes the new block, and
  // the editor says what the limit is for under the field itself.
  it('edits a sponsor package, with the limit a number and its hint under it', async () => {
    pagesLive = [{
      id: 'sponsors',
      label: 'Sponsors',
      path: '/sponsors',
      icon: null,
      order: 3,
      visible: true,
      systemPage: true,
      sections: [{
        id: 'sponsor_packages',
        label: 'Sponsorship packages',
        description: 'What a sponsor can support, one package per block.',
        allowedBlocks: ['sponsor_package', 'richtext'],
        maxBlocks: 6,
        reorderable: true,
        defaultBlocks: [],
      }],
    }];
    await renderAt('/admin/pages/sponsors/sections/sponsor_packages/blocks/_new');

    await chooseBlockType('Sponsor package');
    const limit = screen.getByLabelText('Limit (optional)');
    expect(limit).toHaveAttribute('type', 'number');
    expect(limit).toHaveAccessibleDescription('How many sponsors can take this package. Leave it empty for no limit.');
    expect(screen.getByLabelText('Price (optional)')).toHaveAccessibleDescription(
      'As it should read, with its currency. Leave it empty to show no price.',
    );

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Coffee break' } });
    fireEvent.change(limit, { target: { value: '2' } });
    await pasteHtml(
      await screen.findByRole('textbox', { name: 'Benefits' }, { timeout: 5000 }),
      '<p>Signs</p>',
      'Signs',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const call = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    expect(JSON.parse(call[1].body).fields).toMatchObject({
      blockType: 'sponsor_package',
      name: 'Coffee break',
      limit: 2,
      benefits: '<p>Signs</p>',
    });
  });

  it('previews and saves a Map block using the configured venue without embed code', async () => {
    const mapUrl = 'https://maps.app.goo.gl/test-venue';
    liveEvent = { venue: { name: 'Test Hall', addressLine1: '100 Main Street', mapUrl } };
    pagesLive = [{
      ...HOME_PAGE,
      id: 'travel',
      path: '/travel',
      systemPage: false,
      sections: [{ ...HOME_PAGE.sections[0], id: 'travel_map', allowedBlocks: [] }],
    }];
    await renderAt('/admin/pages/travel/sections/travel_map/blocks/_new');
    expect(await screen.findByRole('radio', { name: 'Map block' })).toHaveAccessibleDescription(
      'An interactive street map for the event venue or another place.',
    );
    await chooseBlockType('Map');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use the event’s venue' }));
    expect(screen.queryByRole('textbox', { name: 'Google Maps embed' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Map label' })).toHaveValue('Map of Test Hall');
    expect(screen.getByTitle('Map of Test Hall')).toHaveAttribute(
      'src',
      'https://www.google.com/maps?q=Test+Hall%2C+100+Main+Street&output=embed',
    );
    expect(screen.getByRole('link', { name: 'Open in Google Maps' })).toHaveAttribute('href', mapUrl);

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes('cmsCreateContent'))).toBe(true));
    const [, request] = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    expect(JSON.parse(request.body).fields).toMatchObject({
      blockType: 'map',
      useEventVenue: true,
      label: 'Map of Test Hall',
      embedUrl: '__cms_delete_field__',
    });
  });

  it('offers a map only by its own embed on a site that runs small events', async () => {
    liveFeatures = { events: true };
    pagesLive = [{
      ...HOME_PAGE,
      id: 'travel',
      path: '/travel',
      systemPage: false,
      sections: [{ ...HOME_PAGE.sections[0], id: 'travel_map', allowedBlocks: [] }],
    }];
    await renderAt('/admin/pages/travel/sections/travel_map/blocks/_new');
    await chooseBlockType('Map');
    expect(screen.getByRole('textbox', { name: 'Google Maps embed' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Use the event’s venue' })).toBeNull();
  });

  it('saves a formatted value from the richtext block editor', async () => {
    pagesLive = [{
      id: 'about',
      label: 'About',
      path: '/about',
      icon: null,
      order: 1,
      visible: true,
      systemPage: false,
      sections: [{
        id: 'intro',
        label: 'Introduction',
        description: 'Opening copy.',
        allowedBlocks: ['richtext'],
        maxBlocks: 2,
        reorderable: true,
        defaultBlocks: [],
      }],
    }];
    await renderAt('/admin/pages/about/sections/intro/blocks/_new');
    await chooseBlockType('Text');
    const editor = await screen.findByRole('textbox', { name: 'Text' });
    await pasteHtml(editor, '<p><strong>Formatted</strong> body</p>', 'Formatted body');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const call = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    expect(JSON.parse(call[1].body).fields.value).toBe('<p><strong>Formatted</strong> body</p>');
  });

  it('opens a restored Text draft clean, guards a real edit, and clears the guard after undo', async () => {
    Range.prototype.getBoundingClientRect ??= () => new DOMRect();
    await restoreTextDraft(LEGACY_TEXT);
    const editor = await screen.findByRole('textbox', { name: 'Text' });
    expectCleanEditor();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    const quill = Quill.find(editor.parentElement);
    act(() => quill.insertText(0, 'New ', 'user'));
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    // Back opens the page editor at this block's section (issue #1153).
    expect(screen.getByRole('link', { name: 'Back to the page' })).toHaveAttribute('href', '/admin/pages/home?section=intro');
    fireEvent.click(screen.getByRole('link', { name: 'Back to the page' }));
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));

    act(() => quill.history.undo());
    expectCleanEditor();
    fireEvent.click(screen.getByRole('link', { name: 'Back to the page' }));
    expect(screen.queryByRole('alertdialog', { name: 'Unsaved changes' })).not.toBeInTheDocument();
    await waitFor(() => expect(editor).not.toBeInTheDocument());
  });

  it('explains the line break change and saves the cleaned value only on submit', async () => {
    await restoreTextDraft(LEGACY_LINE_BREAK);
    const editor = await screen.findByRole('textbox', { name: 'Text' });
    expect(editor).toHaveAccessibleDescription(/line breaks.*paragraph/i);
    expectCleanEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Draft saved. It is not public until you publish.')).toBeInTheDocument();
    const [, request] = fetch.mock.calls.find(([url]) => String(url).includes('cmsUpdateContent'));
    expect(JSON.parse(request.body).fields.value).toBe(CLEAN_LINE_BREAK);
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });

  it('keeps the public renderer output for both restored Text fixtures', () => {
    const { container } = render(<>
      <RichTextBlock block={{ value: LEGACY_TEXT }} />
      <RichTextBlock block={{ value: CLEAN_TEXT }} />
      <RichTextBlock block={{ value: LEGACY_LINE_BREAK }} />
      <RichTextBlock block={{ value: CLEAN_LINE_BREAK }} />
    </>);
    expect(Array.from(container.children, (block) => block.innerHTML)).toEqual([
      LEGACY_TEXT, CLEAN_TEXT, LEGACY_LINE_BREAK, CLEAN_LINE_BREAK,
    ]);
  });

  it('opens the Map form with the carried URL and saves a new block in the same section', async () => {
    pagesLive = [{
      ...HOME_PAGE,
      id: 'travel',
      path: '/travel',
      sections: [{ ...HOME_PAGE.sections[0], id: 'travel_map', allowedBlocks: [] }],
    }];
    const mapUrl = 'https://www.google.com/maps/embed?pb=fixture&hl=en';
    await renderAt(`/admin/pages/travel/sections/travel_map/blocks/_new?${new URLSearchParams({ mapEmbed: mapUrl })}`);

    await screen.findByRole('radio', { name: 'Map block', checked: true });
    expect(screen.getByRole('textbox', { name: 'Google Maps embed' })).toHaveValue(mapUrl);
    fireEvent.change(screen.getByRole('textbox', { name: 'Map label' }), { target: { value: 'Directions' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => {
      const [, request] = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent')) ?? [];
      expect(request).toBeDefined();
      expect(JSON.parse(request.body)).toMatchObject({
        pageId: 'travel',
        section: 'travel_map',
        fields: { blockType: 'map', embedUrl: mapUrl, label: 'Directions' },
      });
    });
  });

  it('loads and saves the FAQ rich-text answer from the existing draft', async () => {
    pagesLive = [{
      id: 'faq',
      label: 'FAQ',
      path: '/faq',
      icon: null,
      order: 2,
      visible: true,
      systemPage: false,
      sections: [{
        id: 'faq_items',
        label: 'Questions',
        description: 'Frequently asked questions.',
        allowedBlocks: ['faq_item'],
        maxBlocks: 20,
        reorderable: true,
        defaultBlocks: [],
      }],
    }];
    contentLive = [{
      id: 'faq_items__what_is_this',
      section: 'faq_items',
      field: 'what_is_this',
      blockType: 'faq_item',
      question: 'What is this?',
      answer: '<p>Published answer.</p>',
      visible: true,
    }];
    contentDrafts = [{
      id: 'faq_items__what_is_this',
      section: 'faq_items',
      field: 'what_is_this',
      blockType: 'faq_item',
      question: 'What is this?',
      answer: '<p><strong>Saved draft answer.</strong></p>',
      visible: true,
      status: 'dirty',
    }];
    await renderAt('/admin/pages/faq/sections/faq_items/blocks/what_is_this');
    const editor = await screen.findByRole('textbox', { name: 'Answer' });
    expect(editor).toHaveTextContent('Saved draft answer.');
    expect(editor.querySelector('strong')).toHaveTextContent('Saved draft answer.');
    expect(editor).not.toHaveTextContent('Published answer.');

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const call = fetch.mock.calls.find(([url]) => String(url).includes('cmsUpdateContent'));
    expect(JSON.parse(call[1].body).fields.answer).toBe('<p><strong>Saved draft answer.</strong></p>');
  });

  // Review round (c2, finding 1): "Leave it empty for no limit" has to hold
  // on an existing package too. The update merges onto the stored draft, so
  // the cleared field goes as a deletion.
  it('clears a stored limit when the field is emptied and saved', async () => {
    pagesLive = [{
      id: 'sponsors',
      label: 'Sponsors',
      path: '/sponsors',
      icon: null,
      order: 3,
      visible: true,
      systemPage: true,
      sections: [{
        id: 'sponsor_packages',
        label: 'Sponsorship packages',
        description: 'What a sponsor can support, one package per block.',
        allowedBlocks: ['sponsor_package', 'richtext'],
        maxBlocks: 6,
        reorderable: true,
        defaultBlocks: [],
      }],
    }];
    contentLive = [{
      id: 'sponsor_packages__supporting',
      section: 'sponsor_packages',
      field: 'supporting',
      blockType: 'sponsor_package',
      name: 'Supporting',
      price: 'Illustrative figure: 3,000',
      limit: 3,
      benefits: '<p>Workshop materials.</p>',
      order: 1,
      visible: true,
    }];
    await renderAt('/admin/pages/sponsors/sections/sponsor_packages/blocks/supporting');
    const limit = await screen.findByLabelText('Limit (optional)');
    expect(limit).toHaveValue(3);
    fireEvent.change(limit, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const call = fetch.mock.calls.find(([url]) => String(url).includes('cmsUpdateContent'));
    expect(call).toBeTruthy();
    expect(JSON.parse(call[1].body).fields.limit).toBe('__cms_delete_field__');
  });
});


describe('the home hero’s picture for dark mode (issue 2055)', () => {
  it('removes it with a replaced picture, says so, and puts both back', async () => {
    contentLive = [{
      id: 'hero__photo', section: 'hero', field: 'photo', blockType: 'image', order: 1, visible: true,
      url: 'cms-images/old.jpg', darkUrl: 'cms-images/old-night.jpg', alt: 'The stage',
    }];
    await renderAt('/admin/pages/home/sections/hero/blocks/photo');
    const dark = () => screen.getByLabelText('Image for dark mode (optional)');
    expect(dark()).toHaveValue('cms-images/old-night.jpg');
    fireEvent.change(screen.getByLabelText('Image'), { target: { value: 'cms-images/new.jpg' } });
    expect(screen.getByText(/The picture for dark mode was removed with the old picture/)).toBeInTheDocument();
    expect(dark()).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Put the old picture back' }));
    expect(screen.getByLabelText('Image')).toHaveValue('cms-images/old.jpg');
    expect(dark()).toHaveValue('cms-images/old-night.jpg');
    fireEvent.change(screen.getByLabelText('Image'), { target: { value: 'cms-images/new.jpg' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes('cmsUpdateContent'))).toBe(true));
    const call = fetch.mock.calls.find(([url]) => String(url).includes('cmsUpdateContent'));
    expect(JSON.parse(call[1].body).fields).toMatchObject({ url: 'cms-images/new.jpg', darkUrl: '' });
  });
});

describe('content editing workspace', () => {
  beforeEach(() => {
    contentLive = [{
      id: 'hero__register', section: 'hero', field: 'register', blockType: 'cta',
      label: 'Register now', url: 'https://example.org/register', order: 2, visible: true,
    }];
  });

  it('puts content first and keeps type and visibility behind a summary', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    expect(screen.getByLabelText('Button text')).toBeVisible();
    const valueHeading = screen.getByRole('heading', { name: 'Content' });
    const settingsHeading = screen.getByRole('heading', { name: 'Block settings' });
    expect(valueHeading.compareDocumentPosition(settingsHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Button · Visible')).toBeVisible();
    const toggle = screen.getByRole('button', { name: 'Edit block settings' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('group', { name: 'Block type' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Reserve a place' } });
    fireEvent.click(toggle);
    expect(within(screen.getByRole('group', { name: 'Block type' })).getByRole('radio', { name: 'Button block' })).toBeChecked();
    expect(screen.queryByLabelText('Field id')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Order')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hide block settings' }));
    expect(screen.getByText('Button · Visible')).toBeVisible();
    expect(screen.getByLabelText('Button text')).toHaveValue('Reserve a place');

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes('cmsUpdateContent'))).toBe(true));
    const call = fetch.mock.calls.find(([url]) => String(url).includes('cmsUpdateContent'));
    expect(JSON.parse(call[1].body)).toMatchObject({
      section: 'hero', field: 'register', visible: true,
      fields: { blockType: 'cta', label: 'Reserve a place', url: 'https://example.org/register', order: 2 },
    });
  });

  it('leaves a teammate’s Spanish draft alone when saving an English block edit', async () => {
    const draft = { ...contentLive[0], status: 'dirty', translations: { es: { label: 'Inscríbete' } } };
    contentDrafts = [draft];
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    await act(async () => {
      adminSubscriptions.get('cmsContent_drafts')([{ ...draft, translations: { es: { label: 'Reserva tu plaza' } } }]);
    });

    async function saveFields() {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
      expect(screen.getByText('Draft saved. It is not public until you publish.')).toBeInTheDocument();
      const [, request] = fetch.mock.calls.filter(([url]) => String(url).includes('cmsUpdateContent')).at(-1);
      return JSON.parse(request.body).fields;
    }

    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Reserve a place' } });
    const englishEdit = await saveFields();
    expect(englishEdit.label).toBe('Reserve a place');
    expect(englishEdit).not.toHaveProperty('translations');

    fireEvent.click(screen.getByRole('button', { name: 'Spanish translation' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Spanish Button text' }), { target: { value: 'Únete' } });
    expect((await saveFields()).translations).toEqual({ es: { label: 'Únete' } });

    fireEvent.click(screen.getByRole('button', { name: 'Remove Spanish translation' }));
    expect((await saveFields()).translations).toBe('__cms_delete_field__');
  });

  it('sends the block as opened, and keeps the typing on an edit conflict until theirs is loaded', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Reserve a place' } });
    await waitForListener(adminSubscriptions, 'cmsContent');
    await act(async () => {
      adminSubscriptions.get('cmsContent')([{ ...contentLive[0], label: 'Their label' }]);
    });
    fetch.mockImplementationOnce(() => Promise.resolve({
      ok: false,
      status: 409,
      json: async () => ({ error: { code: 'edit-conflict', message: 'label: changed.', fields: ['label'] } }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    const [, request] = fetch.mock.calls.find(([url]) => String(url).includes('cmsUpdateContent'));
    expect(JSON.parse(request.body).expected).toMatchObject({ label: 'Register now', url: 'https://example.org/register', order: 2 });
    expect(screen.getByLabelText('Button text')).toHaveValue('Reserve a place');

    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Button text')).toHaveValue('Their label');
    expect(screen.queryByText('Someone else changed this while you were editing')).toBeNull();
  });

  it('holds both conflict choices for a seeded block until the listener receives the refusing version', async () => {
    contentLive = contentLive.map((row) => ({ ...row, seededAt: new Date('2026-11-13T12:00:00Z') }));
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Reserve a place' } });
    const updatedAt = '2026-12-02T19:14:00.000Z';
    fetch.mockImplementationOnce(() => Promise.resolve({
      ok: false,
      status: 409,
      json: async () => ({ error: { code: 'edit-conflict', message: 'label: changed.', fields: ['label'], updatedAt } }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Someone else changed this while you were editing');
    fireEvent.click(screen.getByText('See their version'));
    expect(await screen.findByRole('button', { name: 'Save mine anyway' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeDisabled();
    expect(screen.getByText('Reading their version…')).toBeInTheDocument();
    expect(screen.getByLabelText('Button text')).toHaveValue('Reserve a place');

    await waitForListener(adminSubscriptions, 'cmsContent');
    await act(async () => {
      adminSubscriptions.get('cmsContent')([{ ...contentLive[0], label: 'Their label', updatedAt: new Date(updatedAt) }]);
    });
    expect(screen.getByRole('button', { name: 'Save mine anyway' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeEnabled();
    expect(screen.getByLabelText('Button text')).toHaveValue('Reserve a place');
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Button text')).toHaveValue('Their label');
    expect(screen.queryByText('Someone else changed this while you were editing')).toBeNull();
  });

  it('keeps creation setup visible before the value and retains it after saving', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    const setupHeading = screen.getByRole('heading', { name: 'Content type' });
    const valueHeading = screen.getByRole('heading', { name: 'Content' });
    expect(setupHeading.compareDocumentPosition(valueHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Block type' })).toBeVisible();
    expect(screen.queryByLabelText('Field id')).not.toBeInTheDocument();
    await chooseBlockType('Image');
    fireEvent.change(screen.getByLabelText('Image'), { target: { value: 'cms-images/banner.jpg' } });
    fireEvent.change(screen.getByLabelText('Alt text'), { target: { value: 'Event banner' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Draft saved. It is not public until you publish.');
    expect(screen.queryByLabelText('Field id')).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Block type' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hide block settings' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('reuses the generated field id when the first save fails and the text changes', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    await chooseBlockType('Button');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Register now' } });
    fireEvent.change(screen.getByLabelText('Destination'), { target: { value: 'https://example.org/join' } });
    fetch.mockImplementationOnce(() => Promise.resolve({
      ok: false,
      status: 503,
      json: async () => ({ error: { code: 'unavailable', message: 'The draft service is down.' } }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText(/could not tell if the change was saved/)).toBeInTheDocument();
    const first = fetch.mock.calls.find(([url]) => String(url).includes('cmsCreateContent'));
    expect(JSON.parse(first[1].body).field).toBe('register-now');

    fetch.mockImplementationOnce(() => Promise.resolve(okResponse({ docId: 'hero__register-now' })));
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Join us' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Draft saved. It is not public until you publish.');
    const creates = fetch.mock.calls.filter(([url]) => String(url).includes('cmsCreateContent'));
    expect(creates).toHaveLength(2);
    expect(JSON.parse(creates[1][1].body).field).toBe('register-now');
    expect(JSON.parse(creates[1][1].body).fields.label).toBe('Join us');
  });

  it('saves a new block again after a lost answer, and offers their version when someone changed it since', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    await chooseBlockType('Button');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Join us' } });
    fireEvent.change(screen.getByLabelText('Destination'), { target: { value: 'https://example.org/join' } });
    fetch.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 504, json: async () => ({}) }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText(/could not tell if this was saved/i);
    const saved = { id: 'hero__join-us', section: 'hero', field: 'join-us', blockType: 'cta', url: 'https://example.org/join', order: 3, visible: true };
    await act(async () => {
      adminSubscriptions.get('cmsContent')([...contentLive, { ...saved, label: 'Their label' }]);
    });

    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Join us now' } });
    fetch.mockImplementationOnce(() => Promise.resolve({
      ok: false,
      status: 409,
      json: async () => ({ error: { code: 'edit-conflict', message: 'label: changed.', fields: ['label'] } }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    fireEvent.click(await screen.findByText('See their version'));
    fireEvent.click(await screen.findByRole('button', { name: 'Save mine anyway' }));
    const updates = () => fetch.mock.calls.filter(([url]) => String(url).includes('cmsUpdateContent')).map(([, init]) => JSON.parse(init.body));
    await waitFor(() => expect(updates()).toHaveLength(2));
    expect(updates()[0]).toMatchObject({ field: 'join-us', fields: { label: 'Join us now' }, expected: { label: 'Join us' } });
    expect(updates()[1]).toMatchObject({ field: 'join-us', fields: { label: 'Join us now' }, expected: { label: 'Their label' } });
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('cmsCreateContent'))).toHaveLength(1);
  });

  it('on the creation route, a conflict after the first save uses the saved block', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    await chooseBlockType('Button');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Join us' } });
    fireEvent.change(screen.getByLabelText('Destination'), { target: { value: 'https://example.org/join' } });
    fetch.mockImplementationOnce(() => Promise.resolve(okResponse({ docId: 'hero__join-us' })));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Draft saved. It is not public until you publish.');
    const saved = { id: 'hero__join-us', section: 'hero', field: 'join-us', blockType: 'cta', url: 'https://example.org/join', order: 3, visible: true };
    await act(async () => {
      adminSubscriptions.get('cmsContent')([...contentLive, { ...saved, label: 'Their label' }]);
    });
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Join us now' } });
    fetch.mockImplementationOnce(() => Promise.resolve({
      ok: false,
      status: 409,
      json: async () => ({ error: { code: 'edit-conflict', message: 'label: changed.', fields: ['label'] } }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Someone else changed this while you were editing');
    fireEvent.click(screen.getByText('See their version'));
    fireEvent.click(await screen.findByRole('button', { name: 'Save mine anyway' }));
    await waitFor(() => expect(fetch.mock.calls.filter(([url]) => String(url).includes('cmsUpdateContent'))).toHaveLength(2));
    const retry = JSON.parse(fetch.mock.calls.filter(([url]) => String(url).includes('cmsUpdateContent'))[1][1].body);
    expect(retry.fields.label).toBe('Join us now');
    expect(retry.expected).toMatchObject({ label: 'Their label', url: 'https://example.org/join' });
  });

  it('on the creation route, a conflict before the saved block arrives keeps the draft and holds both choices', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    await chooseBlockType('Button');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Join us' } });
    fireEvent.change(screen.getByLabelText('Destination'), { target: { value: 'https://example.org/join' } });
    fetch.mockImplementationOnce(() => Promise.resolve(okResponse({ docId: 'hero__join-us' })));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Draft saved. It is not public until you publish.');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Join us now' } });
    fetch.mockImplementationOnce(() => Promise.resolve({
      ok: false,
      status: 409,
      json: async () => ({ error: { code: 'edit-conflict', message: 'label: changed.', fields: ['label'] } }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Someone else changed this while you were editing');
    expect(screen.getByText('Reading their version…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeDisabled();
    expect(screen.getByLabelText('Button text')).toHaveValue('Join us now');
  });

  it('gives a recovery message without exposing a setting people cannot change', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    fetch.mockImplementation((url) => Promise.resolve(String(url).includes('cmsUpdateContent')
      ? { ok: false, status: 400, json: async () => ({ error: { code: 'bad-request', message: 'order: must be a non-negative number' } }) }
      : okResponse({})));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(screen.getByRole('alert')).toHaveTextContent(/The change was not saved/);
    expect(screen.queryByLabelText('Order')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit block settings' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('Button text')).toHaveValue('Register now');
  });

  it('keeps value validation in view without expanding unrelated settings', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByRole('alert')).toHaveFocus();
    expect(screen.getByLabelText('Button text')).toBeVisible();
    expect(screen.getByLabelText('Button text')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Edit block settings' })).toHaveAttribute('aria-expanded', 'false');
    expect(fetch.mock.calls.some(([url]) => String(url).includes('cmsUpdateContent'))).toBe(false);
  });

  it('shows unsaved changes until the field returns or a draft save lands', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    expect(screen.getAllByText('Live').length).toBeGreaterThan(0);
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();

    const label = screen.getByLabelText('Button text');
    fireEvent.change(label, { target: { value: 'Reserve a place' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(screen.getAllByText('Live').length).toBeGreaterThan(0);

    fireEvent.change(label, { target: { value: 'Register now' } });
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();

    fireEvent.change(label, { target: { value: 'Reserve a place' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Draft saved. It is not public until you publish.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument());
    expect(label).toHaveValue('Reserve a place');
  });

  it('keeps the text and the unsaved state when save fails', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    const label = screen.getByLabelText('Button text');
    fireEvent.change(label, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByRole('alert')).toHaveFocus();
    expect(label).toHaveValue('');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(fetch.mock.calls.some(([url]) => String(url).includes('cmsUpdateContent'))).toBe(false);

    fireEvent.change(label, { target: { value: 'Reserve a place' } });
    fetch.mockImplementation(() => Promise.resolve({
      ok: false,
      status: 503,
      json: async () => ({ error: { code: 'unavailable', message: 'The draft service is down.' } }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText(/could not tell if the change was saved/)).toBeInTheDocument();
    expect(label).toHaveValue('Reserve a place');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });

  it('asks before leaving and can stay, then discard', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    const label = screen.getByLabelText('Button text');
    fireEvent.change(label, { target: { value: 'Reserve a place' } });

    const blocked = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true);

    fireEvent.click(screen.getByRole('link', { name: 'Back to the page' }));
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(label).toHaveValue('Reserve a place');

    fireEvent.click(screen.getByRole('link', { name: 'Back to the page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByLabelText('Button text')).not.toBeInTheDocument());
  });

  it('marks a new block unsaved only after the operator edits it', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/_new');
    await screen.findByRole('radio', { name: 'Short text block', checked: true });
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'Banner' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: '' } });
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });

  it('still reports a saved draft after the development remount', async () => {
    await renderAt('/admin/pages/home/sections/hero/blocks/register', { strict: true });
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Reserve a place' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Draft saved. It is not public until you publish.')).toBeInTheDocument();
  });

  it('does not offer discard while a save is still running', async () => {
    let release;
    fetch.mockImplementation(() => new Promise((resolve) => {
      release = resolve;
    }));
    await renderAt('/admin/pages/home/sections/hero/blocks/register');
    fireEvent.change(screen.getByLabelText('Button text'), { target: { value: 'Reserve a place' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByRole('button', { name: 'Saving the draft…' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Back to the page' }));
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Button text')).toHaveValue('Reserve a place');
    // The token read yields before fetch, so the hang is armed on the next turn.
    await waitFor(() => expect(typeof release).toBe('function'));
    await act(async () => {
      release(okResponse({ docId: 'hero__register' }));
    });
  });
});

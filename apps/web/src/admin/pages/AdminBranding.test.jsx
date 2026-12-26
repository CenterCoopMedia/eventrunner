// The theme editor — the proof (design brief §5.2; admin story moment 2).
//
// What is pinned here:
//
//   • The preview is FRAMED. The candidate lands on the frame element, the
//     frame carries data-theme/data-mode/data-motif-set for the draft, and
//     the room around it never adopts any of them.
//   • The frame renders the client's REAL page, not swatches.
//   • Task navigation groups Identity, Page style, Workspace and Advanced.
//     Switching tasks preserves every field and the real page preview.
//   • Admin colours is the one decision about the room rather than the
//     page: it follows the brand colour unless a house scheme is chosen,
//     and the choice is written on every publish, brand included, because
//     the provider's shallow overlay would otherwise hand a snapshot's
//     house scheme back to a document that stopped naming one.
//   • The whole-document replace really is whole — a save carries preset,
//     optionPicks, brandColor, tokens, motifSet, mode, fonts, and logos
//     together. Dropping one would silently delete it.
//   • A contrast failure is stated inline with the pair, the mode, and the
//     ratio, and the frame keeps rendering.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import scheduleData from '@generated/scheduleData.js';

// This file mounts the full branding editor, whose preview frame renders
// the whole public app on top of the admin chunk. On an idle machine that
// first render clears the stock 5s budgets comfortably; under a loaded
// parallel run (#230) it can outrun both vitest's per-test timeout and
// Testing Library's default wait timeout before the gate even finishes
// checking access, failing the file's first test for load, not for a
// defect. Both budgets are widened for this file only — no editor behavior
// changes; a fast run still finishes in well under the new budget.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });
configure({ asyncUtilTimeout: 20_000 });

const configSubscriptions = new Map();
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext) => {
    configSubscriptions.set(docId, onNext);
    if (docId === 'event') onNext({ historicalDemo: false });
    return () => configSubscriptions.delete(docId);
  },
}));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));
let adminSources = {};
const adminSubscriptions = new Map();
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext) => {
    adminSubscriptions.set(name, onNext);
    onNext(adminSources[name] ?? []);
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
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(() => Promise.resolve({ docs: [], metadata: { fromCache: false } })),
  // The stress fixture puts real session rows on the schedule, and a session
  // row subscribes to its own reaction counts. Without this the frame's
  // Schedule page throws inside the preview rather than rendering.
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
}));

import { findThemeContrastFailures } from 'shared/theme';
import App from '../../App.jsx';
import { markTourDone } from '../tourState.js';
import { PREVIEW_COMPARE_SCOPE_ID, PREVIEW_SCOPE_ID, PREVIEW_STYLE_ID } from '../themePreview.js';
import { BRANDING_SPLIT_KEY, COMPARE_SPLIT_KEY, forgetLayoutMemory } from '../layoutPreference.js';
import { BRANDING_SPLIT, brandColourCommitted } from './AdminBranding.jsx';
import { waitForListener } from '../testListeners.js';
import { getButton, getByLabelText, getGroup, getRadio } from '../../test/labelQueries.js';

// Hex values are DATA here, never literals in source (the lint rule forbids hex
// literals outside the allowlist — including in tests).
const hex = (digits) => `#${digits}`;
const TEAL = hex('2a9d8f');
const RUST = hex('c84b31');

/**
 * A deployment made before presets existed: its stored palette IS the theme.
 *
 * `preset: null` is load-bearing. EventConfigProvider overlays config/theme
 * onto the committed snapshot shallowly (ADR 0001, decision 4), and the snapshot runs a
 * preset, so a document that simply omits the field would inherit that one.
 * Saying null is how a stored document says "no preset".
 */
const LEGACY_THEME = {
  preset: null,
  colors: { primary: TEAL, ink: hex('2c3e50') },
  fonts: {
    heading: 'serif-editorial',
    body: 'sans-humanist',
    data: 'serif-editorial',
    mono: 'script-casual',
  },
  texture: 'paper',
  radius: 'soft',
  mode: 'system',
  logos: { primary: 'branding/logo.svg', mark: 'branding/mark.svg' },
};

/** A deployment on the preset pipeline — what PR2-A ships. */
const PRESET_THEME = {
  preset: 'broadsheet',
  header: 'masthead',
  optionPicks: { headingFace: 'libre-baskerville', nameplate: 'full-measure' },
  tokens: { light: { surface: hex('f7f4ee') } },
  motifSet: 'none',
  brandColor: hex('1a3a6e'),
  colors: {},
  fonts: {},
  texture: 'flat',
  radius: 'sharp',
  mode: 'light',
  logos: { primary: 'branding/logo.svg' },
};

function okResponse(body = {}) {
  return { ok: true, status: 200, json: async () => body };
}
function errorResponse(status, code, message) {
  return { ok: false, status, json: async () => ({ error: { code, message } }) };
}
const previewIframe = (scopeId = PREVIEW_SCOPE_ID) =>
  document.querySelector(`iframe[data-theme-proof="${scopeId}"]`);
const previewDocument = (scopeId = PREVIEW_SCOPE_ID) => previewIframe(scopeId)?.contentDocument;
const previewCss = (scopeId = PREVIEW_SCOPE_ID) =>
  previewDocument(scopeId)?.getElementById(PREVIEW_STYLE_ID)?.textContent ?? '';
const frame = (scopeId = PREVIEW_SCOPE_ID) => previewDocument(scopeId)?.documentElement;

async function renderBranding(themeDoc = LEGACY_THEME) {
  const result = render(
    <MemoryRouter
      initialEntries={['/admin/branding']}
    >
      <App />
    </MemoryRouter>,
  );
  // Two waits, not one: the lazy admin chunk, and then the admin probe the
  // gate holds on (AdminGate renders "Checking your access…" until it
  // answers). Waiting only for the chunk lets an assertion run while the
  // gate is still checking, which is a flake under load, not a bug.
  //
  // This explicit timeout OVERRIDES the file's configured asyncUtilTimeout
  // (#230) — an explicit `waitFor` timeout always wins over the configured
  // default in Testing Library — so it has to carry the same widened
  // budget itself rather than lean on the file-level config.
  await waitFor(
    () => {
      expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    },
    // The frame renders the whole public app, so the first mount in this
    // file is slower than the default budget allows for.
    { timeout: 20_000 },
  );
  await waitFor(() => expect(configSubscriptions.has('theme')).toBe(true));
  // These client palettes have no NC Local deployment token overrides.
  act(() => configSubscriptions.get('theme')({ tokens: {}, ...themeDoc }));
  await waitFor(() => {
    expect(frame()).not.toBeNull();
    expect(previewCss()).not.toBe('');
  });
  if (typeof themeDoc.brandColor === 'string') {
    await waitFor(() =>
      expect(getByLabelText('Main brand color')).toHaveValue(themeDoc.brandColor),
    );
  } else if (themeDoc.preset) {
    await waitFor(() => expect(getByLabelText('Site style')).toHaveValue(themeDoc.preset));
  } else if (themeDoc.colors?.primary) {
    await waitFor(() =>
      expect(getByLabelText('Primary')).toHaveValue(themeDoc.colors.primary),
    );
  }
  return result;
}

/** The colour well beside a colour field. Its name holds the field's own label, so a label query scans the page. */
const colorPicker = (field) => document.querySelector(`input[type="color"][aria-label="${field} picker"]`);

/** Open Advanced. Nothing behind it is needed for a finished site. */
function openAdvanced() {
  fireEvent.click(getButton('Advanced'));
}

/** The panel titles the bench shows, in the order a staff member meets them. */
function panelTitles() {
  // The frame renders a whole public page, headings and all, so the bench's
  // own panels are the level-2 headings OUTSIDE it.
  const preview = document.getElementById(PREVIEW_SCOPE_ID);
  return screen
    .getAllByRole('heading', { level: 2 })
    .filter((heading) => !preview?.contains(heading))
    .map((heading) => heading.textContent);
}

beforeEach(() => {
  // The editor tour (issue #198) opens on a first visit; this file tests
  // the page, so the account has already ended it.
  markTourDone('admin-1');
  configSubscriptions.clear();
  adminSources = {};
  adminSubscriptions.clear();
  document.getElementById(PREVIEW_STYLE_ID)?.remove();
  for (const attribute of ['theme', 'mode', 'motifSet', 'texture']) {
    delete document.documentElement.dataset[attribute];
  }
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the Homepage hero image field', () => {
  const home = {
    id: 'home', label: 'Home', path: '/',
    sections: [{ id: 'hero', allowedBlocks: ['text', 'cta', 'image'], maxBlocks: 4 }],
  };
  const photo = {
    id: 'hero__photo', section: 'hero', field: 'photo', blockType: 'image',
    url: 'cms-images/live.jpg', alt: 'The live picture', order: 3,
    caption: 'Keep the caption', focalX: 20, focalY: 40, visible: true,
  };
  beforeEach(() => {
    adminSources.cmsPages = [home];
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  it('shows the current draft image and requires alt text', async () => {
    adminSources.cmsContent = [photo];
    adminSources.cmsContent_drafts = [{ ...photo, url: 'cms-images/draft.jpg', alt: 'The draft picture' }];
    await renderBranding();
    expect(getByLabelText('Homepage hero image')).toHaveValue('cms-images/draft.jpg');
    expect(getByLabelText('Homepage hero image')).toHaveAttribute('placeholder', 'Choose an image');
    expect(screen.getByText(/The picture at the top of your home page\./)).toBeInTheDocument();
    fireEvent.change(getByLabelText('Alt text'), { target: { value: '   ' } });
    fireEvent.click(getButton('Publish'));
    expect(getByLabelText('Alt text')).toHaveAttribute('aria-required', 'true');
    expect(getByLabelText('Alt text')).toHaveAttribute('aria-invalid', 'true');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('creates the content draft and uses update on a second save before listener readback', async () => {
    fetch.mockResolvedValue(okResponse({ docId: 'hero__image', status: 'dirty' }));
    await renderBranding();
    fireEvent.change(getByLabelText('Homepage hero image'), { target: { value: 'cms-images/new.jpg' } });
    fireEvent.change(getByLabelText('Alt text'), { target: { value: 'People at the event' } });
    fireEvent.click(getButton('Save draft'));
    await screen.findByText('Draft saved. Publish to show it on your site.');
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/cmsCreateContent$/);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      pageId: 'home', section: 'hero', field: 'image', visible: true,
      fields: { blockType: 'image', url: 'cms-images/new.jpg', alt: 'People at the event', order: 0 },
    });
    fireEvent.change(getByLabelText('Alt text'), { target: { value: 'Guests at the event' } });
    fireEvent.click(getButton('Save draft'));
    await screen.findByText('Draft saved. Publish to show it on your site.');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[1][0])).toMatch(/\/cmsUpdateContent$/);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      section: 'hero', field: 'image', fields: { url: 'cms-images/new.jpg', alt: 'Guests at the event' },
      expected: { url: 'cms-images/new.jpg', alt: 'People at the event' },
    });
  });

  it('saves a new hero picture again after a lost answer, over what it sent before', async () => {
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    await renderBranding();
    fireEvent.change(getByLabelText('Homepage hero image'), { target: { value: 'cms-images/new.jpg' } });
    fireEvent.change(getByLabelText('Alt text'), { target: { value: 'People at the event' } });
    fireEvent.click(getButton('Save draft'));
    await screen.findByText(/could not tell if this was saved/i);
    fetch.mockResolvedValueOnce(okResponse({ docId: 'hero__image', status: 'dirty' }));
    fireEvent.change(getByLabelText('Alt text'), { target: { value: 'Guests at the event' } });
    fireEvent.click(getButton('Save draft'));
    await screen.findByText('Draft saved. Publish to show it on your site.');
    expect(String(fetch.mock.calls[1][0])).toMatch(/\/cmsUpdateContent$/);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
      section: 'hero', field: 'image', fields: { alt: 'Guests at the event' }, expected: { alt: 'People at the event' },
    });
  });

  it('updates the first visible drawable image in content order and preserves a hidden row', async () => {
    // A full section still permits updates. Hidden content comes first in
    // stored order, and the second visible image is first in the listener.
    adminSources.cmsContent = [
      { ...photo, id: 'hero__second', field: 'second', order: 4 }, photo,
      { ...photo, id: 'hero__hidden', field: 'hidden', visible: false, order: 2, url: 'cms-images/hidden.jpg' },
      { id: 'hero__title', section: 'hero', field: 'title', blockType: 'text', order: 0 },
    ];
    fetch.mockResolvedValueOnce(okResponse({ docId: photo.id, savedAt: 1790000000000 }))
      .mockResolvedValueOnce(okResponse({ results: { cmsContent: { published: [photo.id], skipped: [] } } }));
    await renderBranding();
    expect(getByLabelText('Homepage hero image')).toHaveValue(photo.url);
    fireEvent.change(getByLabelText('Homepage hero image'), { target: { value: 'cms-images/new.jpg' } });
    fireEvent.change(getByLabelText('Alt text'), { target: { value: 'Guests in the hall' } });
    fireEvent.click(getButton('Publish'));
    await screen.findByText('Published. The public site picks it up live.');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/cmsUpdateContent$/);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      // A new picture drops the old picture's untouched caption (imageReplacement.js).
      section: 'hero', field: 'photo', fields: { url: 'cms-images/new.jpg', alt: 'Guests in the hall', caption: '__cms_delete_field__' },
      expected: { url: photo.url, alt: photo.alt, caption: photo.caption },
    });
    expect(String(fetch.mock.calls[1][0])).toMatch(/\/cmsPublish$/);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      collection: 'cmsContent', docIds: [photo.id], reviewedAt: { cmsContent: { [photo.id]: 1790000000000 } },
    });
  });

  it('removes the old dark picture with a replaced hero picture, says so, and puts both back (issue 2055)', async () => {
    const night = { ...photo, darkUrl: 'cms-images/live-night.jpg' };
    adminSources.cmsContent = [night];
    fetch.mockResolvedValueOnce(okResponse({ docId: photo.id }));
    await renderBranding();
    const darkPicker = () => getByLabelText('Image for dark mode (optional)');
    expect(darkPicker()).toHaveValue(night.darkUrl);
    fireEvent.change(getByLabelText('Homepage hero image'), { target: { value: 'cms-images/new.jpg' } });
    expect(screen.getByText(/The picture for dark mode was removed with the old picture/)).toBeInTheDocument();
    expect(darkPicker()).toHaveValue('');
    fireEvent.click(getButton('Put the old picture back'));
    expect(getByLabelText('Homepage hero image')).toHaveValue(photo.url);
    expect(darkPicker()).toHaveValue(night.darkUrl);
    expect(screen.queryByText(/removed with the old picture/)).not.toBeInTheDocument();
    fireEvent.change(getByLabelText('Homepage hero image'), { target: { value: 'cms-images/new.jpg' } });
    fireEvent.change(getByLabelText('Alt text'), { target: { value: 'Guests in the hall' } });
    fireEvent.click(getButton('Save draft'));
    await screen.findByText('Draft saved. Publish to show it on your site.');
    expect(JSON.parse(fetch.mock.calls[0][1].body).fields).toEqual({
      url: 'cms-images/new.jpg', alt: 'Guests in the hall', caption: '__cms_delete_field__', darkUrl: '__cms_delete_field__',
    });
  });

  it('previews the hero in the site’s mode, so a dark site shows its dark picture (issue 2055)', async () => {
    adminSources.cmsContent = [{ ...photo, darkUrl: 'cms-images/live-night.jpg' }];
    await renderBranding({ ...PRESET_THEME, mode: 'dark' });
    const preview = screen.getByRole('region', { name: 'Image preview' });
    expect(preview.querySelector('source')).toHaveAttribute('media', 'all');
  });

  it('guards local image edits on Branding navigation and reload', async () => {
    adminSources.cmsContent = [photo];
    await renderBranding();
    fireEvent.change(getByLabelText('Alt text'), { target: { value: 'An unsaved picture description' } });
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole('link', { name: 'Overview', exact: true }));
    const dialog = screen.getByRole('alertdialog', { name: 'Unsaved changes' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(getByLabelText('Alt text')).toHaveValue('An unsaved picture description');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not report success when publication skips the image', async () => {
    adminSources.cmsContent = [photo];
    fetch.mockResolvedValueOnce(okResponse({ docId: photo.id }))
      .mockResolvedValueOnce(okResponse({ results: { cmsContent: { published: [], skipped: [{ docId: photo.id, reason: 'conflict' }] } } }));
    await renderBranding();
    fireEvent.click(getButton('Publish'));
    await screen.findByText(/The image draft is saved, but it was not published\./);
    expect(screen.queryByText('Published. The public site picks it up live.')).not.toBeInTheDocument();
  });

  it('reads an image added in Content after Branding loads', async () => {
    await renderBranding();
    await waitForListener(adminSubscriptions, 'cmsContent_drafts');
    act(() => adminSubscriptions.get('cmsContent_drafts')([photo]));
    expect(getByLabelText('Homepage hero image')).toHaveValue(photo.url);
    expect(getByLabelText('Alt text')).toHaveValue(photo.alt);
  });

  it('edits a hidden hero picture and shows it again instead of adding a second one', async () => {
    adminSources.cmsContent = [
      ...['title', 'subtitle', 'extra', 'another'].map((field) => ({
        id: `hero__${field}`, section: 'hero', field, blockType: 'text', value: field,
      })),
      { ...photo, visible: false },
    ];
    fetch.mockResolvedValueOnce(okResponse({ docId: photo.id, status: 'dirty' }));
    await renderBranding();
    fireEvent.change(getByLabelText('Homepage hero image'), { target: { value: 'cms-images/new.jpg' } });
    fireEvent.click(getButton('Save draft'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/cmsUpdateContent$/);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ field: 'photo', visible: true, fields: { url: 'cms-images/new.jpg' } });
  });

  it('offers the picture when the hero already holds its four text and button items', async () => {
    adminSources.cmsContent = ['title', 'subtitle', 'extra', 'another'].map((field) => ({
      id: `hero__${field}`, section: 'hero', field, blockType: 'text', value: field,
    }));
    await renderBranding();
    expect(getByLabelText('Homepage hero image')).toBeEnabled();
    expect(screen.queryByText(/home page is full/)).not.toBeInTheDocument();
  });
});

describe('the proof', () => {
  it('reports fonts that began loading between the preview render and event subscription', async () => {
    await renderBranding({ ...PRESET_THEME, preset: 'civic', optionPicks: {} });
    const chosen = getByLabelText('Site style').value;
    const originalDocument = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentDocument').get;
    const face = { family: 'Merriweather', weight: '400', status: 'unloaded' };
    const listeners = new Map();
    let resolveReady;
    const fontChecks = [];
    const fonts = {
      ready: new Promise((resolve) => { resolveReady = resolve; }),
      check: (spec) => {
        if (!spec.includes('Merriweather')) return true;
        fontChecks.push(face.status);
        return face.status === 'loaded';
      },
      forEach: (visit) => visit(face),
      addEventListener: (type, listener) => {
        // Layout requested the face after render read "unloaded", but its
        // loading event was delivered before this effect could subscribe.
        if (type === 'loading' && face.status === 'unloaded') face.status = 'loading';
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(listener);
      },
      removeEventListener: (type, listener) => listeners.get(type)?.delete(listener),
    };
    const documentGetter = vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get')
      .mockImplementation(function () {
        const doc = originalDocument.call(this);
        if (doc && this.dataset.themeProof === PREVIEW_COMPARE_SCOPE_ID && !Object.hasOwn(doc, 'fonts')) {
          Object.defineProperty(doc, 'fonts', { configurable: true, value: fonts });
          const style = doc.createElement('style');
          style.textContent = '@font-face { font-family: "Merriweather"; font-weight: 400; src: url("/fonts/merriweather-400-latin.woff2"); }';
          doc.head.appendChild(style);
        }
        return doc;
      });
    try {
      fireEvent.change(getByLabelText('Mode'), { target: { value: 'compare' } });
      expect(frame(PREVIEW_COMPARE_SCOPE_ID)).not.toBeNull();
      expect(fontChecks).toContain('unloaded');
      expect(face.status).toBe('loading');
      expect(screen.getByText(/Merriweather weight 400 is still loading, so the/)).toBeInTheDocument();
      expect(getByLabelText('Site style')).toHaveValue(chosen);

      await act(async () => {
        face.status = 'loaded';
        for (const listener of listeners.get('loadingdone') || []) listener();
        resolveReady();
      });
      expect(screen.queryByText(/still loading, so the/)).not.toBeInTheDocument();
      expect(screen.queryByText(/did not load, so the/)).not.toBeInTheDocument();
      expect(getByLabelText('Site style')).toHaveValue(chosen);
    } finally {
      documentGetter.mockRestore();
    }
  });

  it('renders the client’s real page inside the frame, not swatches', async () => {
    await renderBranding();
    // The public shell, rendered by the app's own routes and components.
    expect(within(frame()).getByRole('banner')).toBeInTheDocument();
    expect(within(frame()).getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  it('applies the candidate to the FRAME, and the room never adopts it', async () => {
    await renderBranding();
    expect(previewCss()).toContain(`#${PREVIEW_SCOPE_ID}`);
    expect(previewCss()).not.toContain(':root');
    expect(previewCss()).toContain('--brand-primary-rgb: 42 157 143;');

    // The frame states its own mode and motif set…
    expect(frame().dataset.mode).toBe('light');
    expect(frame().dataset.motifSet).toBe('none');
    // …and the room keeps the attributes the SAVED theme gave it. (The
    // provider writes those; the draft must not move them.)
    const room = { ...document.documentElement.dataset };
    fireEvent.change(getByLabelText('Site style'), { target: { value: 'zine' } });
    await waitFor(() => expect(frame().dataset.theme).toBe('zine'));
    expect({ ...document.documentElement.dataset }).toEqual(room);
  });

  it('states the page, the mode, the width, and the draft below the frame', async () => {
    await import('../../pages/Schedule.jsx');
    await renderBranding();
    expect(screen.getByText('Home · light · 1440px · published theme')).toBeInTheDocument();

    fireEvent.change(getByLabelText('Page'), { target: { value: 'schedule' } });
    expect(screen.getByText('Schedule · light · 1440px · published theme')).toBeInTheDocument();
    // And the FRAME really moved. `initialEntries` is read once, so the
    // router has to remount or the line and the picture disagree.
    expect(await within(frame()).findByRole('heading', { name: 'Program' })).toBeInTheDocument();
  });

  it('switches light and dark instantly, as two proofs of one forme', async () => {
    await renderBranding();
    fireEvent.change(getByLabelText('Mode'), { target: { value: 'dark' } });

    expect(frame().dataset.mode).toBe('dark');
    expect(screen.getByText('Home · dark · 1440px · published theme')).toBeInTheDocument();
    // The room is not dragged into dark mode with it: the admin obeys the
    // mode the OPERATOR is working in, never the one being previewed.
    expect(document.documentElement.dataset.mode).not.toBe('dark');
  });

  it('renders a phone at a phone’s real width, so its own breakpoints fire', async () => {
    await renderBranding();
    fireEvent.click(getButton('Phone'));
    const phone = getButton('Phone');
    expect(phone).toHaveAttribute('aria-pressed', 'true');
    expect(phone.className).toContain('bg-admin-action-soft');
    expect(phone.className).not.toContain('bg-admin-action ');
    expect(getButton('Publish the theme').className).toContain('bg-admin-action ');
    const preview = screen.getByTitle('Home preview, light mode, 390px wide');
    expect(preview).toHaveAttribute('width', '390');
    expect(frame().ownerDocument).toBe(preview.contentDocument);
    // Twice on purpose: the visible identification line and the screen-reader
    // description of the frame carry the same facts.
    expect(screen.getAllByText(/Home · light · 390px/).length).toBeGreaterThan(0);
  });

  it('shows light and dark side by side, on one candidate', async () => {
    // Dark mode is its own palette, and it is where a brand colour usually
    // fails. Flipping a toggle and remembering is not the same as looking.
    await renderBranding(PRESET_THEME);
    fireEvent.change(getByLabelText('Mode'), { target: { value: 'compare' } });

    const compared = frame(PREVIEW_COMPARE_SCOPE_ID);
    expect(frame().dataset.mode).toBe('light');
    expect(compared.dataset.mode).toBe('dark');
    // One candidate, two frames: both carry the same style.
    expect(compared.dataset.theme).toBe(frame().dataset.theme);
    expect(previewCss(PREVIEW_COMPARE_SCOPE_ID)).toContain(`#${PREVIEW_COMPARE_SCOPE_ID}`);
    expect(screen.getAllByText(/Home · dark · 1440px/).length).toBeGreaterThan(0);

    const comparedDocument = compared.ownerDocument;
    fireEvent.change(getByLabelText('Mode'), { target: { value: 'light' } });
    expect(previewIframe(PREVIEW_COMPARE_SCOPE_ID)).toBeNull();
    expect(comparedDocument.getElementById(PREVIEW_STYLE_ID)).toBeNull();
  });

  it('draws a bilingual site’s language choice in every frame, and switching changes only the preview', async () => {
    document.documentElement.lang = 'en';
    await renderBranding(PRESET_THEME);
    act(() => configSubscriptions.get('event')({ historicalDemo: false, contentLanguages: { default: 'en', available: ['en', 'es'] } }));
    fireEvent.change(getByLabelText('Mode'), { target: { value: 'compare' } });
    const site = (scopeId) => within(frame(scopeId)).findByRole('group', { name: 'Site language' });
    expect(within(await site(PREVIEW_SCOPE_ID)).getByRole('button', { name: 'EN, English' })).toHaveAttribute('aria-pressed', 'true');
    await site(PREVIEW_COMPARE_SCOPE_ID);

    fireEvent.click(within(getGroup('Language')).getByRole('button', { name: 'Español' }));
    for (const scopeId of [PREVIEW_SCOPE_ID, PREVIEW_COMPARE_SCOPE_ID]) {
      const spanish = within(frame(scopeId)).getByRole('group', { name: 'Idioma del sitio' });
      expect(within(spanish).getByRole('button', { name: 'ES, español' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(frame(scopeId)).getByText('Puede haber textos en inglés.')).toBeInTheDocument();
    }
    expect(document.documentElement.lang).toBe('en');
    expect(Object.keys(localStorage).filter((key) => key.startsWith('eventrunner:language:'))).toEqual([]);
  });

  it('swaps in a long title and a dense day on request, and says it is doing it', async () => {
    await renderBranding(PRESET_THEME);
    fireEvent.change(getByLabelText('Page'), { target: { value: 'schedule' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Stress test' }));

    expect(screen.getByText(/Nothing here is saved or published/)).toBeInTheDocument();
    expect(screen.getAllByText(/Schedule · light · 1440px · stress test/).length)
      .toBeGreaterThan(0);
    // The frame is rendering the fixture, not the real programme.
    await waitFor(() =>
      expect(frame().textContent).toContain('Roundtable: Sustaining multi-newsroom'),
    );
  });

  it('previews the session page a shared link lands on', async () => {
    await import('../../pages/SessionDetail.jsx');
    // The first in document id order, the order of a live answer.
    const [first] = scheduleData.filter((session) => session.visible !== false)
      .sort((x, y) => (x.id < y.id ? -1 : 1));
    // PROOF_PAGES covers the routes a visitor navigates to, and session
    // detail, the one page most visitors reach first — the page where a theme meets one session's own type, room,
    // and speakers.
    await renderBranding(PRESET_THEME);
    fireEvent.change(getByLabelText('Page'), { target: { value: 'session' } });
    await waitFor(() =>
      expect(
        within(frame()).getByRole('heading', { level: 1, name: first.title }),
      ).toBeInTheDocument(),
    );
    expect(screen.getAllByText(/Session · light · 1440px/).length).toBeGreaterThan(0);
    expect(frame().querySelector('.site-header--masthead')).not.toBeNull();
  });

  it('names a colour it cannot read and says what is showing instead', async () => {
    await renderBranding({ ...PRESET_THEME, brandColor: 'brand blue' });
    expect(screen.getByText(/Main brand color is not a color this system can read/))
      .toBeInTheDocument();
    expect(screen.getByText(/style’s own color is showing instead/)).toBeInTheDocument();
  });

  it('discards the preview when the tab is left', async () => {
    const { unmount } = await renderBranding();
    const proofDocument = previewDocument();
    expect(proofDocument.getElementById(PREVIEW_STYLE_ID)).not.toBeNull();
    unmount();
    expect(proofDocument.getElementById(PREVIEW_STYLE_ID)).toBeNull();
  });
});

describe('the staff workflow', () => {
  it('groups the work into five tasks and keeps the real preview mounted', async () => {
    await renderBranding(PRESET_THEME);
    const taskNav = getGroup('Branding tasks');
    expect(within(taskNav).getAllByRole('button').map((button) => button.getAttribute('aria-label')))
      .toEqual(['Identity', 'Page style', 'Look and movement', 'Workspace', 'Advanced']);
    const proof = previewIframe();
    expect(getButton('Identity')).toHaveAttribute('aria-pressed', 'true');
    expect(panelTitles()).toEqual(['Logo and icon', 'Homepage hero image', 'Page preview']);

    fireEvent.change(getByLabelText('Primary logo'), { target: { value: 'branding/draft.svg' } });
    expect(screen.getByText('Active site style').parentElement).toHaveTextContent('Broadsheet');
    fireEvent.click(getButton('Change site style'));
    expect(panelTitles()).toEqual(['Site style', 'Main brand color', 'Header and schedule', 'Navigation', 'Light or dark', 'Page preview']);
    expect(getByLabelText('Where the navigation sits')).toBeVisible();
    expect(getByLabelText('Primary logo')).not.toBeVisible();
    expect(getByLabelText('Site style')).toBeVisible();
    expect(getByLabelText('Site style')).toHaveFocus();
    expect(previewIframe()).toBe(proof);
    fireEvent.change(getByLabelText('Site style'), { target: { value: 'zine' } });
    expect(screen.getByRole('heading', { name: 'Page preview' }).parentElement).toHaveTextContent('Zine');
    expect(screen.getByText('Active site style').parentElement).toHaveTextContent('Broadsheet');

    fireEvent.click(getButton('Workspace'));
    expect(panelTitles()).toEqual(['Admin colors', 'Page preview']);
    expect(getByLabelText('Admin colors')).toBeVisible();
    expect(previewIframe()).toBe(proof);

    fireEvent.click(getButton('Look and movement'));
    expect(panelTitles()).toEqual(['Look and movement', 'Page preview']);
    expect(getGroup('Movement')).toBeVisible();
    expect(previewIframe()).toBe(proof);

    openAdvanced();
    expect(panelTitles()).toEqual(['Advanced', 'Page preview']);
    expect(getByLabelText('Corners')).toBeVisible();
    fireEvent.click(getButton('Identity'));
    expect(getByLabelText('Primary logo')).toHaveValue('branding/draft.svg');
    expect(screen.getByText('Primary logo', { selector: 'label' })).toBeVisible();
    expect(previewIframe()).toBe(proof);
  });

  it('offers every style with no second tier, and says who each suits', async () => {
    await renderBranding(PRESET_THEME);
    const picker = getByLabelText('Site style');
    expect(picker).toHaveValue('broadsheet');
    const offered = [...picker.options].map((option) => option.textContent);
    expect(offered).toEqual([
      'None — this deployment’s stored palette',
      'Institutional',
      'Newsroom',
      'Broadsheet',
      'Atlas',
      'Field Guide',
      'Zine',
      'Sketchbook',
      'Gallery',
      'Listings',
      'Playbill',
      'Mosaic',
      'NC Local',
    ]);
    // Nothing carries a warning label.
    expect(offered.join(' ')).not.toMatch(/experimental|beta|unstable/i);
    expect(screen.getByText(/Best for: Use this style for formal programmes/)).toBeInTheDocument();
  });

  it('asks for the header and the schedule, with the reason for each choice', async () => {
    await renderBranding(PRESET_THEME);
    expect(getByLabelText('Header style')).toHaveValue('full-measure');
    expect(getByLabelText('Schedule style')).toHaveValue('ruled-programme');
    // The catalog's `why` is the hint, so a choice is never a bare name.
    expect(screen.getByText(/Uses hairline rows and a separate time column/)).toBeInTheDocument();
  });

  it('re-renders the frame on the picked style, with that style’s own choices', async () => {
    await renderBranding(PRESET_THEME);
    expect(frame().dataset.theme).toBe('broadsheet');

    fireEvent.change(getByLabelText('Site style'), { target: { value: 'zine' } });
    await waitFor(() => expect(frame().dataset.theme).toBe('zine'));
    // The picks follow the style that offers them, rather than carrying a
    // stale group id the server would reject by name.
    expect(getByLabelText('Schedule style')).toHaveValue('flat-block');
    openAdvanced();
    expect(getByLabelText('Heading face')).toHaveValue('karrik');
  });

  it('states the style’s recommended type pairing in the faces’ own names', async () => {
    // The library is 23 families. These are the four a reader of THIS site
    // gets, so the editor says them rather than leaving an operator to read
    // them off four select boxes.
    await renderBranding(PRESET_THEME);
    openAdvanced();
    const pairing = document.querySelector('#admin-theme-advanced dl');
    expect(pairing.textContent).toContain('Libre Baskerville');
    expect(pairing.textContent).toContain('Libre Caslon Text');
    expect(pairing.textContent).toContain('Source Serif 4');
  });

  it('keeps typography, illustrations, shape, and raw colours behind Advanced', async () => {
    await renderBranding(PRESET_THEME);
    expect(getButton('Advanced')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    for (const label of ['Heading face', 'Illustration set', 'Corners', 'Spacing']) {
      expect(getByLabelText(label).closest('[hidden]'), label).not.toBeNull();
    }
    expect(getByLabelText('Surface — light').closest('[hidden]')).not.toBeNull();

    openAdvanced();
    expect(getButton('Advanced')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    for (const label of ['Heading face', 'Illustration set', 'Corners', 'Spacing']) {
      expect(getByLabelText(label).closest('[hidden]'), label).toBeNull();
    }
    expect(getByLabelText('Surface — light').closest('[hidden]')).toBeNull();
  });

  it('leaves a shape field blank so a save cannot pin a style to a shape', async () => {
    // Zine names the copier grain; the stored document names no texture. A
    // form that seeded a concrete value here would write it on the next
    // publish and quietly flatten the style.
    await renderBranding({
      preset: 'zine',
      optionPicks: {},
      colors: {},
      mode: 'light',
      // Explicit nulls: the provider overlays config/theme onto the
      // committed snapshot shallowly, and the snapshot predates this rule.
      texture: null,
      radius: null,
      density: null,
    });
    fireEvent.click(getButton('Look and movement'));
    expect(within(getGroup('Page background')).getByRole('radio', { name: 'Your style’s own' })).toBeChecked();
    openAdvanced();
    expect(getByLabelText('Corners')).toHaveValue('');
    expect(getByLabelText('Spacing')).toHaveValue('');

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme.texture).toBeUndefined();
    expect(theme.radius).toBeUndefined();
    expect(theme.density).toBeUndefined();
  });

  it('starts every look and movement choice on today\'s look, and saves the one picked', async () => {
    await renderBranding(PRESET_THEME);
    fireEvent.click(getButton('Look and movement'));
    const checked = (legend) => within(getGroup(legend)).getAllByRole('radio').find((radio) => radio.checked);
    expect(['Movement', 'Loading screen', 'Cards', 'Buttons', 'Headline accent'].map((legend) => checked(legend).value))
      .toEqual(['off', 'off', 'ruled', 'flat', 'none']);

    fireEvent.click(within(getGroup('Movement')).getByRole('radio', { name: 'Lively' }));
    fireEvent.click(within(getGroup('Buttons')).getByRole('radio', { name: 'Offset' }));
    fireEvent.click(within(getGroup('Page background')).getByRole('radio', { name: 'Grid' }));
    await waitFor(() => expect(previewIframe().contentDocument.documentElement.dataset.movement).toBe('lively'));
    expect(previewIframe().contentDocument.documentElement.dataset.buttons).toBe('offset');

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme).toMatchObject({ movement: 'lively', loadingScreen: 'off', cards: 'ruled', buttons: 'offset', headlineAccent: 'none', texture: 'grid' });
  });

  it('draws the session page of the draft in the preview', async () => {
    await import('../../pages/SessionDetail.jsx');
    await renderBranding(PRESET_THEME);
    fireEvent.change(getByLabelText('Page'), { target: { value: 'session' } });
    // The link is the boxed control until Save takes that place.
    const copy = () => within(frame()).getByRole('button', { name: 'Copy session link' });
    await waitFor(() => expect(copy()).toHaveClass('border-control'));
    fireEvent.click(getButton('Look and movement'));
    fireEvent.click(within(getGroup('Session page')).getByRole('radio', { name: 'Save under the title' }));
    await waitFor(() => expect(copy()).not.toHaveClass('border-control'));
  });

  it('replays the movement on the preview page and mode already chosen', async () => {
    await renderBranding(PRESET_THEME);
    fireEvent.click(getButton('Look and movement'));
    const page = getByLabelText('Page');
    const other = [...page.querySelectorAll('option')].map((option) => option.value).find((value) => value !== page.value);
    fireEvent.change(page, { target: { value: other } });
    fireEvent.change(getByLabelText('Mode'), { target: { value: 'dark' } });
    const before = previewIframe();
    fireEvent.click(getButton('Play the movement again'));
    await waitFor(() => expect(previewIframe()).not.toBe(before));
    expect(getByLabelText('Page')).toHaveValue(other);
    expect(getByLabelText('Mode')).toHaveValue('dark');
  });

  it('plays the loading screen in the preview when it is picked', async () => {
    await renderBranding(PRESET_THEME);
    fireEvent.click(getButton('Look and movement'));
    expect(previewDocument()?.getElementById('site-intro') ?? null).toBeNull();
    // jsdom runs no animations: an entrance that never ends keeps the screen up.
    previewIframe().contentWindow.Element.prototype.getAnimations = () => [{ finished: new Promise(() => {}) }];
    fireEvent.click(within(getGroup('Loading screen')).getByRole('radio', { name: 'Your logo' }));
    await waitFor(() => expect(previewDocument().getElementById('site-intro')).not.toBeNull());
    const intro = previewDocument().getElementById('site-intro');
    expect(intro.querySelector('.site-intro__name')?.textContent).toBeTruthy();
    // The frame runs no script: the screen brings none, and the editor ends
    // it, here at a scroll in the frame.
    expect(previewDocument().querySelectorAll('script')).toHaveLength(0);
    fireEvent.scroll(previewIframe().contentWindow);
    expect(previewDocument().getElementById('site-intro')).toBeNull();
  });

  it('asks which words to highlight only while the accent is on, and saves them', async () => {
    await renderBranding(PRESET_THEME);
    fireEvent.click(getButton('Look and movement'));
    expect(screen.queryByText('Highlighted words', { selector: 'label' })).toBeNull();
    fireEvent.click(within(getGroup('Headline accent')).getByRole('radio', { name: 'Handwritten' }));
    fireEvent.change(getByLabelText('Highlighted words'), { target: { value: 'Brooklyn' } });
    expect(await screen.findByText(/does not have these words, so its last word is highlighted/)).toBeInTheDocument();
    fireEvent.change(getByLabelText('Highlighted words'), { target: { value: '  Harbor Valley ' } });
    const ownLine = screen.getByRole('checkbox', { name: 'Put them on their own line' });
    const shown = ownLine.checked;
    fireEvent.click(ownLine);

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme).toMatchObject({ headlineAccent: 'handwritten', headlineAccentWords: 'Harbor Valley', headlineAccentOwnLine: !shown });
  });

  it('places the highlighted words in the published headline, not a draft', async () => {
    adminSources.cmsContent = [{ id: 'hero__title', section: 'hero', field: 'title', blockType: 'text', value: 'Harbor Valley Summit' }];
    adminSources.cmsContent_drafts = [{ id: 'hero__title', section: 'hero', field: 'title', blockType: 'text', value: 'Annual Harbor Valley Summit' }];
    await renderBranding({ ...PRESET_THEME, headlineAccent: 'handwritten', headlineAccentWords: 'Harbor Valley' });
    fireEvent.click(getButton('Look and movement'));
    // The published title starts with the words, so they take their own line.
    expect(screen.getByRole('checkbox', { name: 'Put them on their own line' })).toBeChecked();
  });

  it('asks for one brand colour and derives the supporting shades from it', async () => {
    // The operator picks the client's colour. The emphasis and soft steps
    // are worked out for both modes, so there is nothing else to get wrong.
    await renderBranding({ ...PRESET_THEME, brandColor: hex('7a1f3d') });
    expect(getByLabelText('Main brand color')).toHaveValue(hex('7a1f3d'));
    await waitFor(() => expect(previewCss()).toContain('--brand-primary-rgb: 122 31 61;'));
    // The supporting steps are present and are not the style's own.
    expect(previewCss()).toMatch(/--brand-primary-dark-rgb: \d+ \d+ \d+;/);
    expect(previewCss()).toMatch(/--brand-primary-light-rgb: \d+ \d+ \d+;/);
  });
});

describe('advanced colour settings', () => {
  it('edits per-mode overrides on a light tab and a dark tab', async () => {
    await renderBranding(PRESET_THEME);
    openAdvanced();
    expect(getByLabelText('Surface — light')).toHaveValue(hex('f7f4ee'));

    fireEvent.click(getButton('Dark mode'));
    expect(getByLabelText('Surface — dark')).toHaveValue('');
    fireEvent.change(getByLabelText('Surface — dark'), { target: { value: RUST } });
    await waitFor(() => expect(previewCss()).toContain('--brand-surface-rgb: 200 75 49;'));
  });

  it('names the pair, the mode, and the ratio inline, and keeps rendering', async () => {
    await renderBranding(PRESET_THEME);
    openAdvanced();
    // Ink at the surface's own value: nothing can read on it.
    fireEvent.change(getByLabelText('Ink — light'), { target: { value: hex('f7f4ee') } });

    await waitFor(() =>
      // Twice, and on purpose: under the control that caused it, and in the
      // stated line at the top of the bench.
      expect(
        screen.getAllByText(/Text on the page background in light mode measures 1\.\d+:1\. Use at least 4\.5:1/),
      ).toHaveLength(2),
    );
    // A draft may hold a failing value, and the frame keeps rendering it.
    expect(frame()).not.toBeNull();
    expect(previewCss()).toContain('--brand-ink-rgb: 247 244 238;');
  });

  it('clears a mode’s overrides only after stating what goes', async () => {
    await renderBranding(PRESET_THEME);
    fireEvent.change(getByLabelText('Background color'), { target: { value: hex('fffff0') } });
    openAdvanced();
    expect(getByLabelText('Surface — light')).toHaveValue(hex('f7f4ee'));

    fireEvent.click(getButton('Reset the light colors'));
    expect(screen.getByText(/background and accent choices stay in your draft/))
      .toBeInTheDocument();
    fireEvent.click(getButton('Reset these colors'));

    expect(getByLabelText('Surface — light')).toHaveValue('');
    expect(getByLabelText('Background color')).toHaveValue(hex('fffff0'));
  });
});

it('previews readable background and accent controls and publishes the existing theme roles', async () => {
  const light = { surface: hex('f7f4ee'), ink: hex('112233'), inkMuted: hex('223344') };
  await renderBranding({ ...PRESET_THEME, tokens: { light } });
  fireEvent.click(getButton('Page style'));
  const background = getByLabelText('Background color');
  const picker = colorPicker('Background color');
  const accent = getByLabelText('Accent / secondary color');
  fireEvent.change(accent, { target: { value: hex('f7f4ee') } });
  expect(screen.getByText(/This accent is hard to see on the page background \(1.00:1\)/)).toBeVisible();
  fireEvent.change(accent, { target: { value: hex('112233') } });
  expect(screen.queryByText(/This accent is hard to see/)).toBeNull();
  fireEvent.change(accent, { target: { value: '' } });
  expect(background).toBeVisible();
  fireEvent.change(background, { target: { value: hex('c0c0c0') } });
  expect(screen.getByText(/Control borders are hard to see on this color.*3:1 contrast/)).toBeVisible();
  fireEvent.change(background, { target: { value: hex('112233') } });
  expect(picker).toHaveValue(hex('112233'));
  expect(screen.getByText(/Text is hard to read on this color \(1.00:1\)/)).toBeVisible();
  await waitFor(() => expect(previewCss()).toContain('--brand-surface-alt-rgb: 17 34 51;'));

  fireEvent.change(picker, { target: { value: hex('fffff0') } });
  expect(background).toHaveValue(hex('fffff0'));
  fireEvent.click(getButton('Dark mode'));
  fireEvent.change(getByLabelText('Accent / secondary color'), { target: { value: RUST } });
  expect(colorPicker('Accent / secondary color')).toHaveValue(RUST);
  fireEvent.click(getButton('Page style'));
  fireEvent.change(getByLabelText('Where the navigation sits'), { target: { value: 'side' } });
  fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
  fireEvent.click(getButton('Publish the theme'));

  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
  expect(theme.tokens).toEqual({ light: { ...light, surfaceAlt: hex('fffff0') }, dark: { accent: RUST } });
  expect(theme.navPlacement).toBe('side');
});

describe('publishing the theme', () => {
  it('previews and publishes the hyphenation preference, which defaults on', async () => {
    await renderBranding(PRESET_THEME);
    openAdvanced();
    const checkbox = screen.getByRole('checkbox', { name: 'Hyphenate words' });
    expect(checkbox).toBeChecked();
    expect(frame()).not.toHaveAttribute('data-no-hyphenation');

    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();
    await waitFor(() => expect(frame()).toHaveAttribute('data-no-hyphenation'));
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0][1].body).theme.hyphenateWords).toBe(false);
  });

  // Typing in the brand field commits on leaving it: the brand shades clear
  // once, against the last committed valid colour.
  const commitBrand = (value) => {
    const field = getByLabelText('Main brand color');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };

  it('keeps the token overrides when the same brand colour is typed back', async () => {
    const tokens = { light: { surface: hex('f7f4ee'), primary: hex('093a46') } };
    await renderBranding({ ...PRESET_THEME, tokens });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    commitBrand(PRESET_THEME.brandColor.toUpperCase());
    fireEvent.change(getByLabelText('Primary logo'), { target: { value: 'branding/new.svg' } });
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0][1].body).theme.tokens).toEqual(tokens);
  });

  it('clears the brand shade overrides once a different brand colour is committed', async () => {
    await renderBranding({
      ...PRESET_THEME,
      tokens: {
        light: { surface: hex('f7f4ee'), primary: hex('093a46'), primaryDark: hex('001c28') },
        dark: { primaryLight: hex('093a46') },
      },
    });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    commitBrand(hex('7a1f5c'));
    expect(getByLabelText('Primary — light')).toHaveValue('');
    fireEvent.click(getButton('Publish the theme'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme.brandColor).toBe(hex('7a1f5c'));
    expect(theme.tokens).toEqual({ light: { surface: hex('f7f4ee') } });
  });

  it('commits a new brand colour submitted with Enter before the field loses focus', async () => {
    await renderBranding({ ...PRESET_THEME, tokens: { light: { surface: hex('f7f4ee'), primary: hex('093a46') } } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    const field = getByLabelText('Main brand color');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: hex('7a1f5c') } });
    fireEvent.submit(field.closest('form'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme.brandColor).toBe(hex('7a1f5c'));
    expect(theme.tokens).toEqual({ light: { surface: hex('f7f4ee') } });
  });

  it('clears the brand shade overrides when the picker closes on a different colour', async () => {
    await renderBranding({ ...PRESET_THEME, tokens: { light: { primary: hex('093a46') } } });
    const picker = colorPicker('Main brand color');
    fireEvent.focus(picker);
    fireEvent.change(picker, { target: { value: hex('7a1f5c') } });
    expect(getByLabelText('Primary — light')).toHaveValue('');
  });

  it('keeps the saved shade overrides when a picked colour is reverted before publishing', async () => {
    const tokens = { light: { primary: hex('093a46') } };
    await renderBranding({ ...PRESET_THEME, tokens });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    const picker = colorPicker('Main brand color');
    fireEvent.focus(picker);
    fireEvent.change(picker, { target: { value: hex('7a1f5c') } });
    fireEvent.click(getButton('More actions'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Discard theme changes' }));
    fireEvent.change(getByLabelText('Primary logo'), { target: { value: 'branding/new.svg' } });
    fireEvent.click(getButton('Publish the theme'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0][1].body).theme.tokens).toEqual(tokens);
  });

  it('keeps the shade overrides when an unfinished colour is later completed as the original', async () => {
    const tokens = { light: { primary: hex('093a46') } };
    await renderBranding({ ...PRESET_THEME, tokens });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    commitBrand(hex('1a'));
    commitBrand(PRESET_THEME.brandColor);
    fireEvent.change(getByLabelText('Primary logo'), { target: { value: 'branding/new.svg' } });
    fireEvent.click(getButton('Publish the theme'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0][1].body).theme.tokens).toEqual(tokens);
  });

  it('keeps a shade typed after the brand colour change through publishing', async () => {
    await renderBranding({ ...PRESET_THEME, tokens: { light: { primary: hex('093a46') } } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    commitBrand(hex('7a1f5c'));
    fireEvent.change(getByLabelText('Primary — light'), { target: { value: hex('101010') } });
    fireEvent.click(getButton('Publish the theme'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0][1].body).theme.tokens).toEqual({ light: { primary: hex('101010') } });
  });

  it('changes nothing but the style when one is picked, and gives its look only on request (issue 2055)', async () => {
    const own = {
      preset: 'zine', brandColor: hex('2f5a43'), mode: 'dark', motifSet: 'windowsill', nameplateMark: true,
      sectionBand: 'tickets', texture: 'flat', fonts: { heading: 'young-serif' }, logos: { primary: 'branding/logo.svg' },
    };
    await renderBranding(own);
    const sent = () => JSON.parse(fetch.mock.calls.at(-1)[1].body).theme;
    const publish = async (count) => {
      fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
      fireEvent.click(getButton('Publish the theme'));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(count));
    };
    fireEvent.click(getButton('Page style'));
    fireEvent.change(getByLabelText('Site style'), { target: { value: 'sketchbook' } });
    await publish(1);
    expect(sent()).toMatchObject({
      preset: 'sketchbook', movement: 'off', cards: 'ruled', motifSet: 'windowsill', nameplateMark: true,
      sectionBand: 'tickets', texture: 'flat', fonts: { heading: 'young-serif' }, brandColor: hex('2f5a43'), mode: 'dark',
    });

    fireEvent.click(getButton('Use this style’s look'));
    const list = within(document.getElementById('style-look-changes')).getByRole('list');
    expect(within(list).getByText('Movement: Gentle')).toBeInTheDocument();
    expect(within(list).getByText('Illustration set: The style’s own')).toBeInTheDocument();
    expect(within(list).getByText('Heading font: The style’s own')).toBeInTheDocument();
    // Shown, not yet in the draft.
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(getButton('Put these in the draft'));
    await publish(2);
    const look = sent();
    expect(look).toMatchObject({
      preset: 'sketchbook', movement: 'gentle', cards: 'sketch', buttons: 'offset', headlineAccent: 'handwritten', scheduleLayout: 'cards', sessionPage: 'save-first',
      nameplateMark: false, sectionBand: 'none', fonts: {}, brandColor: hex('2f5a43'), mode: 'dark',
      logos: { primary: 'branding/logo.svg' },
    });
    expect(look).not.toHaveProperty('motifSet');
    expect(look).not.toHaveProperty('texture');

    fireEvent.click(getButton('Undo'));
    await publish(3);
    expect(sent()).toMatchObject({ movement: 'off', motifSet: 'windowsill', nameplateMark: true, texture: 'flat', fonts: { heading: 'young-serif' } });
  });

  it('posts the WHOLE document: preset, picks, brand colour, tokens, motif set, mode', async () => {
    // config/theme is a whole-doc replace, so a field this form forgets to
    // send is a field the save deletes. That is how the preset pipeline
    // would quietly disappear on the first logo edit.
    await renderBranding(PRESET_THEME);
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));

    fireEvent.change(getByLabelText('Primary logo'), {
      target: { value: 'branding/new.svg' },
    });
    fireEvent.click(getButton('Publish the theme'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/updateTheme$/);
    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme.preset).toBe('broadsheet');
    expect(theme.optionPicks).toMatchObject({ headingFace: 'libre-baskerville' });
    expect(theme.tokens).toEqual({ light: { surface: hex('f7f4ee') } });
    expect(theme.motifSet).toBe('none');
    expect(theme.brandColor).toBe(hex('1a3a6e'));
    expect(theme.mode).toBe('light');
    expect(theme.header).toBe('masthead');
    expect(theme.texture).toBe('flat');
    expect(theme.radius).toBe('sharp');
    expect(theme.logos).toEqual({ primary: 'branding/new.svg' });
    // The admin colours travel too, the brand default said outright.
    expect(theme.adminScheme).toBe('brand');
    expect(await screen.findByText('Published. The new style is live.')).toBeInTheDocument();
  });

  it('posts the header logo choice and footer switch only once chosen, issue 1167', async () => {
    // Unchosen stays unwritten, so a first uploaded logo still leads the
    // header the way it always has. The description is always written, so
    // clearing it overrides the built snapshot's text.
    await renderBranding({ ...PRESET_THEME, logos: { primary: 'branding/abc/logo.png' } });
    // Nothing chosen: the control says so instead of naming a mode the
    // public header does not draw on phones.
    expect(getByLabelText('Header shows')).toHaveValue('');
    expect(within(getByLabelText('Header shows')).getAllByRole('option')).toHaveLength(4);
    expect(getByLabelText('Show the logo in the footer')).toBeChecked();
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    let { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme).not.toHaveProperty('headerLogo');
    expect(theme).not.toHaveProperty('footerLogo');
    expect(theme.logoAlt).toBe('');
    expect(theme).not.toHaveProperty('heroLogo');

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.change(getByLabelText('Header shows'), { target: { value: 'logo' } });
    fireEvent.click(getByLabelText('Show the logo in the footer'));
    fireEvent.change(getByLabelText('Logo description'), { target: { value: ' Summit logo ' } });
    fireEvent.change(getByLabelText('Homepage hero shows'), { target: { value: 'instead' } });
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    ({ theme } = JSON.parse(fetch.mock.calls[1][1].body));
    expect(theme.headerLogo).toBe('logo');
    expect(theme.footerLogo).toBe(false);
    expect(theme.logoAlt).toBe('Summit logo');
    expect(theme.heroLogo).toBe('instead');
  });

  it('stores the phone header only once it is chosen', async () => {
    // The demo snapshot under every test theme names the header it has.
    await renderBranding({ ...PRESET_THEME, phoneHeader: undefined });
    expect(getRadio('Three rows')).toBeChecked();
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0][1].body).theme).not.toHaveProperty('phoneHeader');
    fireEvent.click(getRadio('Two rows'));
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetch.mock.calls[1][1].body).theme.phoneHeader).toBe('two-rows');
  });

  it('offers three rows only to a site that has them', async () => {
    await renderBranding({ ...PRESET_THEME, phoneHeader: 'auto' });
    expect(getRadio('Automatic')).toBeChecked();
    expect(within(getGroup('Phone header')).queryByRole('radio', { name: 'Three rows' })).toBeNull();
  });

  it('says when the ticket button of the chosen phone header is not on show', async () => {
    const line = 'The ticket button shows when tickets are on sale.';
    await renderBranding({ ...PRESET_THEME, phoneHeader: 'classic' });
    expect(screen.queryByText(line)).toBeNull();
    for (const [choice, shown] of [['Automatic', true], ['One row', false], ['One row with tickets', true], ['Two rows', true]]) {
      fireEvent.click(getRadio(choice));
      expect(Boolean(screen.queryByText(line)), choice).toBe(shown);
    }
  });

  it('stores the homepage look only once it is chosen, and a site without one is plain', async () => {
    await renderBranding({ ...PRESET_THEME, homeLook: undefined });
    fireEvent.click(getButton('Look and movement'));
    expect(getRadio('Plain')).toBeChecked();
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0][1].body).theme).not.toHaveProperty('homeLook');
    fireEvent.click(getRadio('Centered cards'));
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetch.mock.calls[1][1].body).theme.homeLook).toBe('centered');
  });

  it('stores the hero layout only once it is chosen, and the fade only behind the text', async () => {
    await renderBranding(PRESET_THEME);
    expect(getRadio('Beside')).toBeChecked();
    const fadeLabel = () => screen.queryByText(/^Fade/, { selector: 'label' });
    expect(fadeLabel()).toBeNull();
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    let { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme).not.toHaveProperty('heroLayout');
    expect(theme).not.toHaveProperty('heroFade');

    fireEvent.click(getRadio('Behind'));
    fireEvent.change(fadeLabel().control, { target: { value: '20' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    ({ theme } = JSON.parse(fetch.mock.calls[1][1].body));
    expect(theme.heroLayout).toBe('image');
    expect(theme.heroFade).toBe(20);
  });

  it('says brand outright when a stored house scheme is switched back', async () => {
    // EventConfigProvider overlays the live document on the built snapshot
    // shallowly. A document that dropped the field would inherit whatever
    // scheme the snapshot names, so switching back must be a written value.
    await renderBranding({ ...PRESET_THEME, adminScheme: 'plum' });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));

    fireEvent.change(getByLabelText('Admin colors'), { target: { value: 'brand' } });
    fireEvent.click(getButton('Publish the theme'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme.adminScheme).toBe('brand');
  });

  it('reads a stored admin colour scheme back and posts the one chosen', async () => {
    await renderBranding({ ...PRESET_THEME, adminScheme: 'plum' });
    expect(getByLabelText('Admin colors')).toHaveValue('plum');
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));

    fireEvent.change(getByLabelText('Admin colors'), { target: { value: 'forest' } });
    fireEvent.click(getButton('Publish the theme'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme.adminScheme).toBe('forest');
    // Choosing the room's colours does not disturb the page's.
    expect(theme.brandColor).toBe(hex('1a3a6e'));
    expect(theme.preset).toBe('broadsheet');
  });

  it('offers the brand colour first and every house scheme by name', async () => {
    await renderBranding(PRESET_THEME);
    fireEvent.click(getButton('Workspace'));
    const options = within(getByLabelText('Admin colors'))
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(options[0]).toBe('Follow the main brand color');
    expect(options).toEqual(
      expect.arrayContaining(['Navy', 'Graphite', 'Forest', 'Oxblood', 'Teal', 'Plum']),
    );
  });

  it('carries a pre-preset deployment’s stored palette through untouched', async () => {
    await renderBranding();
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    openAdvanced();
    fireEvent.change(getByLabelText('Primary'), { target: { value: RUST } });
    fireEvent.click(getButton('Publish the theme'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(theme.colors.primary).toBe(RUST);
    expect(theme.colors.ink).toBe(hex('2c3e50'));
    expect(theme.fonts).toEqual(LEGACY_THEME.fonts);
    expect(theme.preset).toBeUndefined();
    expect(theme.logos).toEqual(LEGACY_THEME.logos);
  });

  it('surfaces the server’s rejection verbatim, against the offending control', async () => {
    await renderBranding();
    fetch.mockResolvedValueOnce(
      errorResponse(
        400,
        'bad-request',
        'theme.colors.primary: must be a hex color (#RGB or #RRGGBB), got "teal"',
      ),
    );
    openAdvanced();
    fireEvent.change(getByLabelText('Primary'), { target: { value: 'teal' } });
    fireEvent.click(getButton('Publish the theme'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Primary: must be a hex color');
    expect(getByLabelText('Primary')).toHaveAttribute('aria-invalid', 'true');
  });

  it('reveals the rejected task and the dark-mode override automatically', async () => {
    await renderBranding(PRESET_THEME);
    fetch.mockResolvedValueOnce(errorResponse(400, 'bad-request', 'theme.tokens.dark.ink: must be a hex color'));
    fireEvent.click(getButton('Publish the theme'));

    // The alert is in the document before the effect moves focus to it.
    // The publish button is disabled while the request runs, so focus is on
    // the document until that effect.
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveFocus());
    await waitFor(() => expect(getButton('Advanced'))
      .toHaveAttribute('aria-pressed', 'true'));
    expect(getByLabelText('Ink — dark')).toBeVisible();
    expect(getByLabelText('Ink — dark')).toHaveAttribute('aria-invalid', 'true');
    expect(getButton('Advanced')).toHaveAccessibleDescription(/1 to fix/);
    expect(previewIframe()).not.toBeNull();
  });

  it('marks and links the color that a contrast refusal names (issue 2622)', async () => {
    await renderBranding(PRESET_THEME);
    // The server's words: findThemeContrastFailures, which updateTheme joins with "; ".
    const [failure] = findThemeContrastFailures({ ...PRESET_THEME, tokens: { dark: { inkMuted: hex('000000') } } });
    fetch.mockResolvedValueOnce(errorResponse(400, 'bad-request', failure.message));
    fireEvent.click(getButton('Publish the theme'));

    const alert = await screen.findByRole('alert');
    fireEvent.click(await within(alert).findByRole('button', { name: /muted text on the page background in dark mode measures/ }));
    const field = getByLabelText('Ink (muted) — dark');
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('aria-invalid', 'true');
  });

  it('opens the task of a refused field in another task before a summary link focuses it (issue 2551)', async () => {
    await renderBranding(PRESET_THEME);
    fetch.mockResolvedValueOnce(errorResponse(400, 'bad-request',
      'theme.tokens.light.surfaceAlt: must be a hex color; theme.tokens.light.ink: must be a hex color'));
    fireEvent.click(getButton('Publish the theme'));

    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(getButton('Page style')).toHaveAttribute('aria-pressed', 'true'));
    const links = within(alert).getAllByRole('button');
    expect(links).toHaveLength(2);
    fireEvent.click(links[1]);
    expect(getButton('Advanced')).toHaveAttribute('aria-pressed', 'true');
    const focused = document.activeElement;
    expect(focused.closest('#admin-theme-advanced')).not.toBeNull();
    expect(focused).toHaveAttribute('aria-invalid', 'true');
    expect(focused).toBeVisible();
  });

  it('reveals an extra image slot when the server rejects it from another task', async () => {
    await renderBranding(PRESET_THEME);
    fireEvent.click(getButton('Workspace'));
    fetch.mockResolvedValueOnce(errorResponse(400, 'bad-request', 'theme.logos.favicon: must name an image'));
    fireEvent.click(getButton('Publish the theme'));

    await screen.findByRole('alert');
    await waitFor(() => expect(getByLabelText('Favicon')).toBeVisible());
    expect(getButton('Identity')).toHaveAttribute('aria-pressed', 'true');
    expect(getButton('Hide the other image slots')).toHaveAttribute('aria-expanded', 'true');
    expect(getByLabelText('Favicon')).toHaveAttribute('aria-invalid', 'true');
  });

  it('reverts to the saved theme and clears errors for the discarded draft', async () => {
    await renderBranding();
    openAdvanced();
    fireEvent.change(getByLabelText('Primary'), { target: { value: RUST } });
    await waitFor(() => expect(previewCss()).toContain('200 75 49'));

    fetch.mockResolvedValueOnce(errorResponse(400, 'bad-request', 'The draft theme could not be published.'));
    fireEvent.click(getButton('Publish the theme'));
    expect(await screen.findByText('The draft theme could not be published.')).toBeVisible();
    fireEvent.click(getButton('More actions'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Discard theme changes' }));
    await waitFor(() => expect(previewCss()).toContain('42 157 143'));
    expect(getByLabelText('Primary')).toHaveValue(TEAL);
    expect(screen.queryByText('The draft theme could not be published.')).toBeNull();
  });

  it('says why Discard waits while the theme is publishing, and keeps the edits', async () => {
    await renderBranding(PRESET_THEME);
    let finish;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.change(getByLabelText('Primary logo'), { target: { value: 'branding/new.svg' } });
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.click(getButton('More actions'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Discard theme changes' }));
    expect(screen.getByText('The theme is still publishing. Discard your theme changes once it finishes.')).toBeInTheDocument();
    expect(getByLabelText('Primary logo')).toHaveValue('branding/new.svg');
    await act(async () => finish(okResponse({ docPath: 'config/theme' })));
  });

  it('clears the wait message from Discard when the publish fails', async () => {
    await renderBranding(PRESET_THEME);
    let fail;
    fetch.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    fireEvent.change(getByLabelText('Primary logo'), { target: { value: 'branding/new.svg' } });
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.click(getButton('More actions'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Discard theme changes' }));
    expect(screen.getByText(/The theme is still publishing/)).toBeInTheDocument();
    await act(async () => fail(new TypeError('Failed to fetch')));
    await waitFor(() => expect(screen.queryByText(/The theme is still publishing/)).toBeNull());
  });

  it('sends the theme as opened and keeps the edits when someone else published first', async () => {
    await renderBranding(PRESET_THEME);
    act(() => configSubscriptions.get('theme')({ ...PRESET_THEME, logoAlt: 'Their description' }));
    fetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: {
      code: 'edit-conflict', message: 'Someone else changed this.', fields: ['logoAlt'], updatedBy: null, updatedAt: null,
    } }) });
    fireEvent.change(getByLabelText('Logo description'), { target: { value: 'My description' } });
    fireEvent.click(getButton('Publish the theme'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0][1].body).expected).toEqual(PRESET_THEME);
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(getByLabelText('Logo description')).toHaveValue('My description');
    fireEvent.click(getButton('Discard mine and load theirs'));
    expect(getByLabelText('Logo description')).toHaveValue('Their description');
  });

  it('says whether the draft is published or not, in the job line', async () => {
    await renderBranding(PRESET_THEME);
    expect(screen.getByText('Live')).toBeInTheDocument();

    fireEvent.change(getByLabelText('Site style'), { target: { value: 'zine' } });
    expect(await screen.findByText('Live with unpublished changes')).toBeInTheDocument();
  });

  it('shows the theme as live on publish and after the materialized palette arrives', async () => {
    await renderBranding(PRESET_THEME);
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.change(getByLabelText('Main brand color'), { target: { value: hex('00aa55') } });
    expect(screen.getByText('Live with unpublished changes')).toBeInTheDocument();
    fireEvent.click(getButton('Publish the theme'));
    await screen.findByText('Published. The new style is live.');
    expect(screen.getByText('Live')).toBeInTheDocument();

    const { theme } = JSON.parse(fetch.mock.calls[0][1].body);
    act(() => configSubscriptions.get('theme')({ ...theme, colors: { primary: hex('008844') } }));
    expect(screen.getByText('Live')).toBeInTheDocument();
    fireEvent.change(getByLabelText('Main brand color'), { target: { value: hex('aabbcc') } });
    expect(screen.getByText('Live with unpublished changes')).toBeInTheDocument();
  });

  it('puts the earlier theme back with Undo, checked against the published one', async () => {
    await renderBranding(PRESET_THEME);
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    // Someone else changed the logo description after the publish.
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme', saved: { ...PRESET_THEME, logoAlt: 'Theirs' } }));
    fireEvent.change(getByLabelText('Main brand color'), { target: { value: hex('00aa55') } });
    fireEvent.click(getButton('Publish the theme'));
    const undo = await screen.findByRole('button', { name: 'Undo publish' });
    fireEvent.click(undo);
    fireEvent.click(undo);
    expect(await screen.findByText('Undone. The earlier style is live again.')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    const [publish, back] = fetch.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(back).toEqual({ theme: PRESET_THEME, expected: publish.theme });
    expect(getByLabelText('Main brand color')).toHaveValue(hex('1a3a6e'));
    expect(getByLabelText('Logo description')).toHaveValue('Theirs');
    expect(screen.getByText('Live')).toBeInTheDocument();
  });

  it('takes Undo away once the form is edited again', async () => {
    await renderBranding(PRESET_THEME);
    fetch.mockResolvedValue(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    await screen.findByRole('button', { name: 'Undo publish' });
    fireEvent.change(getByLabelText('Logo description'), { target: { value: 'My description' } });
    expect(screen.queryByRole('button', { name: 'Undo publish' })).toBeNull();
    expect(screen.getByText('Published. The new style is live.')).toBeInTheDocument();
  });

  it('says an Undo was refused, also when the form was edited while it ran', async () => {
    await renderBranding(PRESET_THEME);
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/theme' }));
    fireEvent.click(getButton('Publish the theme'));
    const undo = await screen.findByRole('button', { name: 'Undo publish' });
    let refuse;
    fetch.mockReturnValueOnce(new Promise((resolve) => { refuse = () => resolve(errorResponse(409, 'edit-conflict', 'Someone else changed this.')); }));
    fireEvent.click(undo);
    fireEvent.change(getByLabelText('Logo description'), { target: { value: 'My description' } });
    expect(screen.getByText('Undoing your change…')).toBeInTheDocument();
    expect(getButton('Publish the theme')).toBeDisabled();
    await act(async () => refuse());
    expect(await screen.findByText('Someone else changed this after your save, so Undo changed nothing.')).toBeInTheDocument();
    expect(getByLabelText('Logo description')).toHaveValue('My description');
  });

  // Issue #24: each slot is an ImagePicker over the branding/ namespace. The
  // path stays editable by hand, because the four placeholders init seeds
  // have no library row.
  it('keeps every logo slot and the media picker, two of them in the workflow', async () => {
    await renderBranding();
    expect(getByLabelText('Primary logo')).toHaveValue('branding/logo.svg');
    expect(getByLabelText('Square icon')).toHaveValue('branding/mark.svg');
    // The other three are still here, one disclosure away.
    expect(screen.getByText('Favicon', { selector: 'label' }).closest('[hidden]')).not.toBeNull();
    fireEvent.click(getButton('More image slots'));
    expect(screen.getByText('Favicon', { selector: 'label' }).closest('[hidden]')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Choose or upload…' }).length).toBe(6);
  });

  // The square icon also becomes the app icon when it is a square PNG. The
  // field's description is where an operator learns that rule, so it is
  // read through the field itself, as a screen reader reads it.
  it('describes the square icon field with the app icon rule', async () => {
    await renderBranding();
    expect(getByLabelText('Square icon')).toHaveAccessibleDescription(
      'A square version for tight spaces. A square PNG from 512 to 4096 pixels on a side also becomes the app icon.',
    );
  }, 20_000);
});

describe('color picker input', () => {
  it('expands #RGB shorthand for the native picker, keeping the typed value', async () => {
    // <input type="color"> only understands #rrggbb: handed #fff it
    // sanitizes the value to black, and the next interaction would write
    // that black over a perfectly valid stored color.
    await renderBranding({ ...LEGACY_THEME, colors: { primary: hex('fff') } });
    openAdvanced();
    expect(getByLabelText('Primary')).toHaveValue(hex('fff'));
    expect(colorPicker('Primary color')).toHaveValue(hex('ffffff'));
  });

  it('hides the picker for a value it cannot represent, rather than showing black', async () => {
    await renderBranding();
    openAdvanced();
    fireEvent.change(getByLabelText('Ink'), { target: { value: 'not-a-color' } });
    await waitFor(() => expect(colorPicker('Ink color')).toBeNull());
    expect(getByLabelText('Ink')).toHaveValue('not-a-color');
  });
});

describe('room for the preview, issue 477', () => {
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

  beforeEach(() => {
    forgetLayoutMemory();
    window.localStorage.removeItem(BRANDING_SPLIT_KEY);
    window.localStorage.removeItem(COMPARE_SPLIT_KEY);
  });

  it('puts a keyboard bar between the editor and the preview from 1280px, and keeps the draft', async () => {
    const restore = wideScreen();
    try {
      const { container } = await renderBranding(PRESET_THEME);
      const draftColour = hex('336699');
      fireEvent.change(getByLabelText('Main brand color'), { target: { value: draftColour } });
      const workspace = container.querySelector('.admin-branding-workspace');
      const bar = screen.getByRole('separator', { name: 'Resize the editor and the preview' });
      expect(bar).toHaveAttribute('aria-orientation', 'vertical');
      expect(bar).toHaveAttribute('aria-valuenow', String(BRANDING_SPLIT.defaultValue));
      expect(bar).toHaveAttribute('aria-valuemin', String(BRANDING_SPLIT.min));
      expect(bar).toHaveAttribute('aria-valuemax', String(BRANDING_SPLIT.max));
      expect(bar).toHaveAttribute('aria-valuetext', 'Editor 50%, preview 50%');
      expect(bar).toHaveAttribute('aria-controls', 'admin-branding-editor');
      expect(document.getElementById('admin-branding-editor')).toContainElement(
        getByLabelText('Main brand color'),
      );
      expect(workspace).toHaveAttribute('data-split', '50');
      const reset = getButton('Reset widths');
      expect(reset).toBeDisabled();
      const iframe = previewIframe();

      bar.focus();
      fireEvent.keyDown(bar, { key: 'ArrowLeft' });
      expect(bar).toHaveAttribute('aria-valuenow', '45');
      expect(workspace.style.getPropertyValue('--admin-branding-editor-share')).toBe('45fr');
      expect(workspace.style.getPropertyValue('--admin-branding-preview-share')).toBe('55fr');
      expect(window.localStorage.getItem(BRANDING_SPLIT_KEY)).toBe('45');
      fireEvent.keyDown(bar, { key: 'Home' });
      expect(bar).toHaveAttribute('aria-valuenow', '30');

      // Resizing changes the room, never the work: the same frame, the same
      // draft, and nothing published.
      expect(previewIframe()).toBe(iframe);
      expect(getByLabelText('Main brand color')).toHaveValue(draftColour);
      expect(globalThis.fetch).not.toHaveBeenCalled();

      expect(reset).toBeEnabled();
      fireEvent.click(reset);
      expect(bar).toHaveAttribute('aria-valuenow', '50');
      expect(bar).toHaveFocus();
      expect(reset).toBeDisabled();
    } finally {
      restore();
    }
  });

  it('opens on the split this browser remembers', async () => {
    window.localStorage.setItem(BRANDING_SPLIT_KEY, '60');
    const restore = wideScreen();
    try {
      await renderBranding(PRESET_THEME);
      expect(screen.getByRole('separator', { name: 'Resize the editor and the preview' }))
        .toHaveAttribute('aria-valuenow', '60');
    } finally {
      restore();
    }
  });

  it('stacks the panes with no bar on a narrower screen', async () => {
    const { container } = await renderBranding(PRESET_THEME);
    expect(screen.queryByRole('separator', { name: 'Resize the editor and the preview' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset widths' })).toBeNull();
    expect(container.querySelector('.admin-branding-workspace')).not.toHaveAttribute('data-split');
  });

  it('resizes the light and dark frames without changing the CSS width they render at', async () => {
    // A measured column, so Fit has a real width to scale to.
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    try {
      await renderBranding(PRESET_THEME);
      fireEvent.change(getByLabelText('Mode'), { target: { value: 'compare' } });
      const light = previewIframe();
      const dark = previewIframe(PREVIEW_COMPARE_SCOPE_ID);
      const bar = screen.getByRole('separator', { name: 'Resize the light and dark previews' });
      expect(bar).toHaveAttribute('aria-valuetext', 'Light 50%, dark 50%');
      expect(document.getElementById(bar.getAttribute('aria-controls'))).toContainElement(light);
      // 1000px less the 24px bar, halved, against a 1440px page.
      expect(screen.getAllByText(/Home · light · 1440px at 34%/).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Home · dark · 1440px at 34%/).length).toBeGreaterThan(0);

      bar.focus();
      fireEvent.keyDown(bar, { key: 'ArrowRight' });
      expect(bar).toHaveAttribute('aria-valuetext', 'Light 55%, dark 45%');
      expect(window.localStorage.getItem(COMPARE_SPLIT_KEY)).toBe('55');
      expect(screen.getAllByText(/Home · light · 1440px at 37%/).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Home · dark · 1440px at 31%/).length).toBeGreaterThan(0);
      // The frames are the same documents at the same CSS width; only the
      // scale that fits them to their panes moved.
      expect(previewIframe()).toBe(light);
      expect(previewIframe(PREVIEW_COMPARE_SCOPE_ID)).toBe(dark);
      expect(light).toHaveAttribute('width', '1440');
      expect(dark).toHaveAttribute('width', '1440');
      expect(frame(PREVIEW_COMPARE_SCOPE_ID).dataset.mode).toBe('dark');

      // Actual size keeps its meaning: true scale, whatever the panes.
      fireEvent.click(getButton('Actual size'));
      expect(screen.getAllByText(/Home · light · 1440px · published theme/).length).toBeGreaterThan(0);
      fireEvent.click(getButton('Fit'));

      fireEvent.click(getButton('Reset frame widths'));
      expect(bar).toHaveAttribute('aria-valuenow', '50');
      expect(bar).toHaveFocus();
      expect(getButton('Reset frame widths')).toBeDisabled();
    } finally {
      width.mockRestore();
    }
  });
});

describe('brandColourCommitted', () => {
  const blank = { primary: '', primaryDark: '', primaryLight: '', surface: '' };
  const form = {
    brandColor: hex('7a1f5c'),
    tokens: { light: { ...blank, primary: hex('093a46'), surface: hex('f7f4ee') }, dark: { ...blank, primaryLight: hex('093a46') } },
  };

  it('clears only the brand shades when a different valid colour is committed', () => {
    const next = brandColourCommitted(form, hex('093a46'), hex('7a1f5c'));
    expect(next.tokens.light).toEqual({ ...blank, surface: hex('f7f4ee') });
    expect(next.tokens.dark).toEqual(blank);
  });

  it('changes nothing for another spelling of the same colour, an unfinished value or a blank', () => {
    expect(brandColourCommitted(form, hex('abc'), hex('AABBCC'))).toBe(form);
    expect(brandColourCommitted(form, hex('093a46'), hex('7a'))).toBe(form);
    expect(brandColourCommitted(form, hex('093a46'), '')).toBe(form);
  });
});

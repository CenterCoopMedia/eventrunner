// The shell: the header the active theme names (design brief §2.1) and the
// branding slot (issue #24 review follow-up).
//
// config/theme.logos holds two shapes and they do not resolve the same way:
// a seeded flat path also ships in the bundle and is served Hosting-relative,
// while an asset picked in the admin Branding tab exists ONLY in the bucket —
// serving that Hosting-relative (what the shell did before the media library)
// 404s the header logo. A value that is not a usable path, or an object that
// has since been deleted, must degrade to the wordmark.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import { FOCUS_RING_ATTRIBUTE } from '../lib/scrollToTop.js';
import { accountMenuHinted, rememberAccountMenu, rememberSignedIn } from '../lib/signedInHint.js';
import * as chunkReload from '../lib/chunkReload.js';
import { isRoutePrefetchPending, routePage } from '../lib/routePage.jsx';
import { IMAGE_RETRY_DELAY_MS } from '../lib/useImageRetry.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// jsdom applies no CSS, so a rule the shell depends on is asserted against
// the stylesheet itself (the device components/editorial/stamp.test.js uses).
const indexCss = fs.readFileSync(path.resolve(here, '..', 'index.css'), 'utf8');

let theme;
let eventConfig;
let page;
let features;
let pages;
let authUser;
let authLoading;
let authStalledNow;
let accountProfile;
let accountStatus;

vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({
    eventConfig,
    features,
    theme,
  }),
}));
// The shell reads the current URL's page document for the two layout
// variants it owns: which nameplate treatment the page takes, and where its
// navigation sits (brief §6.1). A route with no document keeps the shell's
// own rule, which is what these tests render unless they set one.
// The shell also reads the whole page list: the navigation IS that list
// (lib/siteNavigation.js), so a test that wants nav items supplies pages.
// The footer draws the home page's `footer` section (FooterLinkGroups.jsx),
// so the shell reads that section's blocks too. Empty unless a test sets it.
let sectionBlocks = {};
vi.mock('../contexts/ContentContext.jsx', () => ({
  useContent: () => ({
    pages,
    getPage: (key) => (page && (page.path === key || page.id === key) ? page : null),
    getSectionBlocks: (section) => sectionBlocks[section] ?? [],
  }),
}));
// The account control at the end of the nav is the one item that depends on
// who is reading (M7 issue 2), so the shell reads the auth state too.
vi.mock('@generated/siteContent.js', async (importOriginal) => ({
  ...await importOriginal(),
  imageDimensions: { 'branding/published/wide.png': { width: 480, height: 96 } },
}));
vi.mock('../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ user: authUser, loading: authLoading, authStalled: authStalledNow }),
}));
vi.mock('../contexts/ProfileContext.jsx', () => ({
  useProfile: () => ({ profile: accountProfile, status: accountStatus }),
}));

const getOwnSpeakerProfileMock = vi.fn();
vi.mock('../lib/speakerProfileApi.js', () => ({
  getOwnSpeakerProfile: (...args) => getOwnSpeakerProfileMock(...args),
}));

const renderPublicWebMcpRegistration = vi.fn();
vi.mock('../webmcp/PublicWebMcpRegistration.jsx', () => ({
  default: () => {
    renderPublicWebMcpRegistration();
    return null;
  },
}));

const { default: Layout, optionalOnDemand } = await import('./Layout.jsx');

const FIXTURE_EVENT = {
  name: '[Fixture] Example Conference 2027',
  shortName: 'EX2027',
  timezone: 'America/New_York',
  days: [{ id: 'd1', date: '2027-04-12' }, { id: 'd2', date: '2027-04-14' }],
  venue: { name: '[Fixture] Hall', city: 'Fixtureville', region: 'FX' },
  legal: {},
};

// The pages a seeded deployment ships, trimmed to what the shell reads.
const FIXTURE_PAGES = [
  { id: 'home', label: 'Home', path: '/', order: 0, visible: true, systemPage: true },
  { id: 'schedule', label: 'Schedule', path: '/schedule', order: 1, visible: true, systemPage: true },
  { id: 'travel', label: 'Travel', path: '/travel', order: 4, visible: true, systemPage: false },
  { id: 'faq', label: 'FAQ', path: '/faq', order: 5, visible: true, systemPage: false },
];

const FIXTURE_FEATURES = { schedule: true };

beforeEach(() => {
  getOwnSpeakerProfileMock.mockReset().mockResolvedValue({
    speakerId: 'rae-okonkwo',
    status: 'accepted',
  });
});

function renderShell(
  logos,
  {
    path = '/',
    event = FIXTURE_EVENT,
    pageDoc = null,
    themeDoc = null,
    header,
    pageDocs = FIXTURE_PAGES,
    featureFlags = FIXTURE_FEATURES,
    user = null,
    loading = false,
    authStalled = false,
    profile = null,
    profileStatus = user ? 'ready' : 'signed-out',
    publicLanguage = englishLanguage,
  } = {},
) {
  theme = { logos, header, ...themeDoc };
  eventConfig = event;
  page = pageDoc;
  pages = pageDocs;
  features = featureFlags;
  authUser = user;
  authLoading = loading;
  authStalledNow = authStalled;
  accountProfile = profile;
  accountStatus = profileStatus;
  return render(
    <MemoryRouter
      initialEntries={[path]}
    >
      <LanguageContext.Provider value={publicLanguage}>
        <Layout />
      </LanguageContext.Provider>
    </MemoryRouter>,
  );
}

// A logo gets one retry before its fallback (lib/useImageRetry.js), so a
// miss is an error, the retry delay, and an error on the remounted image.
function failAfterRetry(findImage) {
  vi.useFakeTimers();
  fireEvent.error(findImage());
  act(() => vi.advanceTimersByTime(IMAGE_RETRY_DELAY_MS));
  fireEvent.error(findImage());
}

afterEach(() => vi.useRealTimers());

describe('language choice in the header', () => {
  const bilingual = { ...FIXTURE_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };

  const inBar = (container) => container.querySelector('header .site-header-bar > .site-header-languages');

  it('holds its place at the end of the bar before the language code loads, and has no row of its own', async () => {
    const { container, unmount } = renderShell({}, { event: bilingual });
    expect(inBar(container)).toHaveTextContent('');
    expect(container.querySelector('header .no-print > .touch-target:not(a, button)')).toBeNull();
    expect(container.querySelector('header .site-header-bar').lastElementChild).toBe(inBar(container));
    unmount();
    const { container: later } = renderShell({}, { event: bilingual, publicLanguage: { ...englishLanguage, available: ['en', 'es'] } });
    const group = await screen.findByRole('group', { name: 'Site language' });
    expect(inBar(later)).toContainElement(group);
  });

  it('leaves no empty place on a site in one language', () => {
    const { container } = renderShell({});
    expect(inBar(container)).toBeNull();
    expect(container.querySelector('header .no-print > .touch-target:not(a, button)')).toBeNull();
  });
});

describe('Layout public model tools', () => {
  it('does not load the optional registration module when the feature is off', async () => {
    renderPublicWebMcpRegistration.mockClear();
    renderShell({});

    await waitFor(() => expect(renderPublicWebMcpRegistration).not.toHaveBeenCalled());
  });

  it('loads the optional registration module when the feature is on', async () => {
    renderPublicWebMcpRegistration.mockClear();
    renderShell({}, {
      featureFlags: { ...FIXTURE_FEATURES, webmcpPublic: true },
    });

    await waitFor(() => expect(renderPublicWebMcpRegistration).toHaveBeenCalled());
  });

  it('keeps the shell visible when optional recovery cannot reload', async () => {
    const error = new TypeError('Importing a module script failed.');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const recover = vi.spyOn(chunkReload, 'recoverChunk').mockResolvedValue(false);
    const FailedRegistration = optionalOnDemand(
      () => Promise.reject(error),
      'public model tools',
    );
    try {
      render(
        <>
          <span>Event shell</span>
          <Suspense fallback={null}><FailedRegistration /></Suspense>
        </>,
      );

      expect(screen.getByText('Event shell')).toBeInTheDocument();
      await waitFor(() => expect(warn).toHaveBeenCalledWith(
        'Optional public model tools could not load.',
        error,
      ));
      expect(recover).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Event shell')).toBeInTheDocument();
    } finally {
      recover.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('optional imports during route speculation', () => {
  let reload;
  let warn;
  let finish;
  let speculation;
  let removeListener;
  let errors;
  let recoveries;
  let entry;
  let shell;

  beforeEach(() => {
    sessionStorage.clear();
    reload = vi.fn();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    recoveries = [];
    const actualRecoverChunk = chunkReload.recoverChunk;
    vi.spyOn(chunkReload, 'recoverChunk').mockImplementation((options = {}) => {
      const recovery = actualRecoverChunk({ ...options, reload });
      recoveries.push(recovery);
      return recovery;
    });
    // A deploy: the running document names index-old.js and the no-store
    // network shell names index-new.js.
    entry = document.createElement('link');
    entry.setAttribute('data-app-entry', '');
    entry.href = '/assets/index-old.js';
    document.head.append(entry);
    shell = vi.fn(async () => ({ ok: true, text: async () => '<link data-app-entry href="/assets/index-new.js">' }));
    vi.stubGlobal('fetch', shell);
    const pending = routePage(() => new Promise((resolve) => { finish = resolve; }));
    speculation = pending.prefetch();
    removeListener = chunkReload.installChunkReload(window, { reload, isPrefetching: isRoutePrefetchPending });
    errors = [];
  });

  afterEach(async () => {
    removeListener();
    finish({ default: () => null });
    await speculation;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    entry.remove();
    sessionStorage.clear();
  });

  function failedImport() {
    return Promise.resolve().then(() => {
      const error = new Error('Unable to preload CSS for an optional chunk');
      const event = new Event('vite:preloadError', { cancelable: true });
      event.payload = error;
      errors.push(event);
      window.dispatchEvent(event);
      if (!event.defaultPrevented) throw error;
    });
  }

  it.each([false, true])('keeps its fallback and respects a spent reload budget: %s', async (spent) => {
    if (spent) {
      // Another document, still on an older cached build, after this tab
      // spent the budget for index-new.js.
      entry.href = '/assets/index-cached.js';
      sessionStorage.setItem(chunkReload.RELOAD_FLAG, 'index-new.js');
    }
    const Optional = optionalOnDemand(failedImport, 'account menu');
    render(<><p>Required shell</p><Suspense fallback={null}><Optional /></Suspense></>);
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(isRoutePrefetchPending()).toBe(true);
    expect(errors[0].defaultPrevented).toBe(false);
    expect(await Promise.all(recoveries)).toEqual([!spent]);
    expect(shell).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(spent ? 0 : 1);
    expect(sessionStorage.getItem(chunkReload.RELOAD_FLAG)).toBe('index-new.js');
    expect(screen.getByText('Required shell')).toBeVisible();
  });

  it('starts only one reload for concurrent optional failures', async () => {
    const Account = optionalOnDemand(failedImport, 'account menu');
    const Tools = optionalOnDemand(failedImport, 'public model tools');
    render(<Suspense fallback={null}><Account /><Tools /></Suspense>);
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    expect(errors.every((event) => !event.defaultPrevented)).toBe(true);
    await Promise.all(recoveries);
    expect(recoveries).toHaveLength(2);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(chunkReload.RELOAD_FLAG)).toBe('index-new.js');
  });
});

describe('Layout branding mark', () => {
  it('serves a seeded flat path from the bundle', () => {
    const { container } = renderShell({ mark: 'branding/mark.svg' });
    expect(container.querySelector('header img')).toHaveAttribute('src', '/branding/mark.svg');
  });

  it('serves an uploaded asset from Storage', () => {
    const { container } = renderShell({ mark: 'branding/abc123/mark.png' });
    const src = container.querySelector('header img').getAttribute('src');
    expect(src).toContain('firebasestorage.googleapis.com');
    expect(src).toContain(encodeURIComponent('branding/abc123/mark.png'));
  });

  it('renders no logo at all for a malformed runtime value', () => {
    const { container } = renderShell(
      { mark: { url: 'branding/mark.svg' } },
      { path: '/schedule' },
    );
    expect(container.querySelector('header img')).toBeNull();
    expect(container.querySelector('header').textContent).toContain(
      '[Fixture] Example Conference 2027',
    );
  });

  it('degrades to the wordmark when the object is gone from the bucket', () => {
    const { container } = renderShell(
      { mark: 'branding/abc123/deleted.png' },
      { path: '/schedule' },
    );
    failAfterRetry(() => container.querySelector('header img'));
    expect(container.querySelector('header img')).toBeNull();
    expect(container.querySelector('header').textContent).toContain(
      '[Fixture] Example Conference 2027',
    );
  });
});

// The nameplate mark is opt-in per event. An event saved before the switch
// existed, or one that names a motif set without it, renders as it did.
describe('Layout nameplate mark', () => {
  const markIn = (container) => container.querySelector('header [data-motif-slot="nameplate-mark"]');

  it.each([
    ['no theme fields', {}],
    ['a motif set alone', { motifSet: 'windowsill' }],
    ['a stray non-boolean value', { motifSet: 'windowsill', nameplateMark: 'true' }],
    ['the switch off', { motifSet: 'windowsill', nameplateMark: false }],
  ])('leaves the header unchanged with %s', (_label, themeDoc) => {
    const { container } = renderShell({}, { themeDoc });
    expect(markIn(container)).toBeNull();
  });

  it('draws the mark beside the name when the event turns it on', () => {
    const { container } = renderShell({}, { themeDoc: { motifSet: 'windowsill', nameplateMark: true } });
    const mark = markIn(container);
    expect(mark).not.toBeNull();
    expect(mark).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('header').textContent).toContain('[Fixture] Example Conference 2027');
  });
});

describe('Layout footer logo', () => {
  it('shows the footer slot from Storage', () => {
    const { container } = renderShell({ footer: 'branding/abc123/footer.png' });
    const src = container.querySelector('footer img').getAttribute('src');
    expect(src).toContain('firebasestorage.googleapis.com');
    expect(src).toContain(encodeURIComponent('branding/abc123/footer.png'));
  });

  it('falls back to the uploaded primary logo', () => {
    const { container } = renderShell({ primary: 'branding/abc123/logo.png', footer: 'branding/logo.svg' });
    expect(container.querySelector('footer img').getAttribute('src')).toContain(
      encodeURIComponent('branding/abc123/logo.png'),
    );
  });

  it('shows no footer logo for seeded placeholders, or once the object is gone', () => {
    const { container, unmount } = renderShell({ primary: 'branding/logo.svg', footer: 'branding/logo.svg' });
    expect(container.querySelector('footer img')).toBeNull();
    unmount();
    const gone = renderShell({ footer: 'branding/abc123/deleted.png' });
    failAfterRetry(() => gone.container.querySelector('footer img'));
    expect(gone.container.querySelector('footer img')).toBeNull();
  });
});

describe('Layout header logo, issue 1167', () => {
  const PRIMARY = 'branding/abc123/logo.png';
  const homeLink = (root) => root.querySelector('header a[href="/"]');
  const headerLogo = (root) => root.querySelector('header img.site-logo');

  it('draws the uploaded primary logo from Storage, never the stored path', () => {
    const { container } = renderShell({ primary: PRIMARY }, { themeDoc: { headerLogo: 'logo' } });
    const src = headerLogo(container).getAttribute('src');
    expect(src).toContain('firebasestorage.googleapis.com');
    expect(src).toContain(encodeURIComponent(PRIMARY));
    expect(src).not.toBe(PRIMARY);
  });

  it('keeps the earlier rule when nothing is chosen: the logo leads, the name yields on phones', () => {
    const { container } = renderShell({ primary: PRIMARY });
    expect(headerLogo(container)).not.toBeNull();
    expect(container.querySelector('.site-header-title').className).toContain('site-header-title--with-mark');
  });

  it('shows only the name for "Name only", even with an uploaded logo and an icon', () => {
    const { container } = renderShell({ primary: PRIMARY, mark: 'branding/mark.svg' }, { themeDoc: { headerLogo: 'name' } });
    expect(headerLogo(container)).toBeNull();
    const title = container.querySelector('.site-header-title');
    expect(title).toHaveTextContent(FIXTURE_EVENT.name);
    expect(title.className).not.toContain('sr-only');
    // The icon may stay beside it, but never in its place on a phone.
    expect(title.className).not.toContain('site-header-title--with-mark');
  });

  it('keeps the event name as the home link name for "Logo only"', () => {
    const { container } = renderShell({ primary: PRIMARY }, { themeDoc: { headerLogo: 'logo' } });
    expect(headerLogo(container)).toHaveAttribute('alt', '');
    const title = container.querySelector('.site-header-title');
    expect(title.className).toContain('sr-only');
    expect(homeLink(container)).toHaveAccessibleName(FIXTURE_EVENT.name);
  });

  it('shows the logo with a visible name for "Logo and name"', () => {
    const { container } = renderShell({ primary: PRIMARY }, { themeDoc: { headerLogo: 'both' } });
    expect(headerLogo(container)).not.toBeNull();
    const title = container.querySelector('.site-header-title');
    expect(title.className).not.toContain('sr-only');
    expect(title.className).not.toContain('site-header-title--with-mark');
    expect(homeLink(container)).toHaveAccessibleName(FIXTURE_EVENT.name);
  });

  it('falls back to the visible name when the logo fails or is missing', () => {
    const failed = renderShell({ primary: 'branding/abc123/deleted.png' }, { themeDoc: { headerLogo: 'logo' } });
    failAfterRetry(() => headerLogo(failed.container));
    expect(headerLogo(failed.container)).toBeNull();
    expect(failed.container.querySelector('.site-header-title').className).not.toContain('sr-only');
    expect(homeLink(failed.container)).toHaveAccessibleName(FIXTURE_EVENT.name);
    failed.unmount();
    const missing = renderShell({}, { themeDoc: { headerLogo: 'logo' } });
    expect(headerLogo(missing.container)).toBeNull();
    expect(missing.container.querySelector('.site-header-title').className).not.toContain('sr-only');
  });

  it('keeps the logo when its one retry loads, issue 1617', () => {
    vi.useFakeTimers();
    const { container } = renderShell({ primary: PRIMARY }, { themeDoc: { headerLogo: 'logo' } });
    const first = headerLogo(container);
    const src = first.getAttribute('src');
    fireEvent.error(first);
    // The failed image stays in place through the wait.
    expect(headerLogo(container)).toBe(first);
    act(() => vi.advanceTimersByTime(IMAGE_RETRY_DELAY_MS));
    const retried = headerLogo(container);
    expect(retried).not.toBe(first);
    expect(retried.getAttribute('src')).toBe(src);
    fireEvent.load(retried);
    act(() => vi.advanceTimersByTime(IMAGE_RETRY_DELAY_MS));
    expect(headerLogo(container)).toBe(retried);
    expect(container.querySelector('.site-header-title').className).toContain('sr-only');
  });

  // #1342: a logo at least twice as wide as tall runs as a banner on phones.
  it.each([
    [1250, 500, true],
    [960, 192, true],
    [399, 200, false],
    [400, 400, false],
  ])('marks a %ix%i logo as a banner: %s', (naturalWidth, naturalHeight, banner) => {
    const { container } = renderShell({ primary: PRIMARY });
    const img = headerLogo(container);
    Object.defineProperties(img, {
      naturalWidth: { value: naturalWidth },
      naturalHeight: { value: naturalHeight },
    });
    fireEvent.load(img);
    expect(headerLogo(container).classList.contains('site-logo--banner')).toBe(banner);
  });

  it('draws a published logo at its final size before the file arrives', () => {
    const { container } = renderShell({ primary: 'branding/published/wide.png' });
    const img = headerLogo(container);
    expect(img).toHaveAttribute('width', '480');
    expect(img).toHaveAttribute('height', '96');
    expect(img.classList.contains('site-logo--sized')).toBe(true);
    expect(img.classList.contains('site-logo--banner')).toBe(true);
    expect(img.style.getPropertyValue('--logo-ratio')).toBe('5');
    expect(img.style.getPropertyValue('--logo-height')).toBe('96px');
    expect(img.style.getPropertyValue('--logo-width')).toBe('480px');
  });
});

describe('Layout footer logo switch, issue 1167', () => {
  it('draws no footer logo when the organizer turns it off', () => {
    const { container } = renderShell({ footer: 'branding/abc123/footer.png' }, { themeDoc: { footerLogo: false } });
    expect(container.querySelector('footer img')).toBeNull();
  });

  it('describes the footer logo with the stored text, or the event name', () => {
    const described = renderShell({ footer: 'branding/abc123/footer.png' }, { themeDoc: { footerLogo: true, logoAlt: 'Summit logo' } });
    expect(described.container.querySelector('footer img')).toHaveAttribute('alt', 'Summit logo');
    described.unmount();
    const blank = renderShell({ footer: 'branding/abc123/footer.png' });
    expect(blank.container.querySelector('footer img')).toHaveAttribute('alt', FIXTURE_EVENT.name);
  });
});

describe('Layout header', () => {
  it('takes the base header when the theme names none', () => {
    const { container } = renderShell({});
    const header = container.querySelector('header');
    expect(header.querySelector('.nameplate')).toBeNull();
    expect(header.textContent).toContain('[Fixture] Example Conference 2027');
    expect(header.textContent).toContain('April 12–14, 2027');
    expect(header.textContent).toContain('Fixtureville, FX');
  });

  it('takes the header the theme names, on every page alike', () => {
    for (const path of ['/', '/schedule']) {
      const { container } = renderShell({}, { path, header: 'masthead' });
      expect(container.querySelector('header .site-header--masthead .site-header-bar')).not.toBeNull();
      expect(container.querySelector('header .nameplate')).toBeNull();
      expect(container.querySelector('header .event-hero')).toBeNull();
    }
  });

  it('prefers the short name only for the event bar', () => {
    const { container: bar } = renderShell({}, { header: 'compact' });
    expect(bar.querySelector('header').textContent).toContain('EX2027');

    const { container: standard } = renderShell({});
    expect(standard.querySelector('header').textContent).toContain(
      '[Fixture] Example Conference 2027',
    );
  });

  it('puts no image behind the event name, whichever header renders', () => {
    for (const header of ['standard', 'masthead', 'compact', 'minimal']) {
      const { container } = renderShell({ mark: 'branding/mark.svg' }, { header });
      expect(container.querySelector('[style*="background-image"]')).toBeNull();
    }
  });

  it('draws the icon at one size in every header treatment', () => {
    // Home states the masthead and an inner page the running header: the icon
    // keeps its box between them, so it and the name beside it stay put.
    for (const header of ['standard', 'masthead', 'compact', 'minimal']) {
      const { container } = renderShell({ mark: 'branding/mark.svg' }, { header });
      const icon = container.querySelector('header img');
      expect(icon, header).toHaveClass('h-10', 'w-10');
      expect(icon, header).toHaveAttribute('width', '40');
      expect(icon, header).toHaveAttribute('height', '40');
    }
  });

  it('keeps an uploaded logo larger under the masthead, as launched sites draw it', () => {
    const logo = (header) => renderShell({ primary: 'branding/client/logo.png' }, { header, themeDoc: { headerLogo: 'logo' } }).container.querySelector('header img.site-logo');
    expect(logo('masthead')).toHaveClass('site-logo--masthead');
    expect(logo('standard')).not.toHaveClass('site-logo--masthead');
  });

  it('leaves every page its own h1: the header identity is not a heading', () => {
    for (const path of ['/', '/schedule']) {
      const { container } = renderShell({}, { path });
      expect(container.querySelector('header h1')).toBeNull();
    }
  });

  it('marks the active nav item with weight and a rule, never a pill', () => {
    const { container } = renderShell({}, { path: '/' });
    const active = container.querySelector('nav a[aria-current="page"]');
    expect(active).toHaveClass('font-semibold', 'border-b-rule-strong');
    expect(container.querySelector('nav .rounded-full')).toBeNull();
  });

  it('renders the shell with no dateline when config/event carries no days', () => {
    const { container } = renderShell({}, { event: { shortName: 'EX2027', legal: {} } });
    expect(container.querySelector('header').textContent).toContain('EX2027');
  });
});

describe('Layout navigation (built from page documents)', () => {
  // Scoped to the main nav by its landmark label: the footer carries the
  // same page list (M7 issue 3), so a bare `nav a` would count both.
  const MAIN_NAV = 'nav[aria-label="Main"] a';
  const navLabels = (root) => [...root.querySelectorAll(MAIN_NAV)].map((a) => a.textContent);
  const MANY_PAGES = Array.from({ length: 7 }, (_, index) => ({
    id: `page-${index + 1}`,
    label: `Page ${index + 1}`,
    path: `/page-${index + 1}`,
    order: index,
    visible: true,
    systemPage: false,
  }));

  it('lists a seeded content page and leaves a hidden one out', () => {
    const { container } = renderShell(
      {},
      {
        pageDocs: [
          ...FIXTURE_PAGES,
          { id: 'draft', label: 'Draft page', path: '/draft', order: 6, visible: false },
        ],
      },
    );
    expect(navLabels(container)).toContain('Travel');
    expect(navLabels(container)).not.toContain('Draft page');
  });

  it('reads the labels and the order from the page documents', () => {
    const { container } = renderShell({});
    // The page documents in their own order. The account control the shell
    // adds (M7 issue 2) sits in the header actions, after the list.
    expect(navLabels(container)).toEqual([
      'Home',
      'Schedule',
      'Travel',
      'FAQ',
    ]);
    expect([...container.querySelectorAll(MAIN_NAV)].map((a) => a.getAttribute('href'))).toEqual([
      '/',
      '/schedule',
      '/travel',
      '/faq',
    ]);
  });

  it('keeps five page links in the top row and returns focus to More on Escape', () => {
    const view = renderShell({}, { pageDocs: MANY_PAGES });
    const mainNav = view.getByRole('navigation', { name: 'Main' });
    const topItems = [...mainNav.querySelector(':scope > ul').children];
    expect(topItems.slice(0, 5).map((item) => item.querySelector(':scope > a').textContent))
      .toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4', 'Page 5']);

    const more = within(mainNav).getByRole('button', { name: 'More' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(mainNav.querySelector('.site-nav-more__links')).toBeNull();

    fireEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    const list = mainNav.querySelector('.site-nav-more__links');
    expect(within(list).getAllByRole('link').map((link) => link.textContent))
      .toEqual(['Page 6', 'Page 7']);
    const overflowLink = within(list).getByRole('link', { name: 'Page 6' });
    overflowLink.focus();
    fireEvent.keyDown(overflowLink, { key: 'Escape' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(mainNav.querySelector('.site-nav-more__links')).toBeNull();
    expect(more).toHaveFocus();
  });

  it('closes More after route selection, while the footer and side nav keep every page', async () => {
    const top = renderShell({}, { pageDocs: MANY_PAGES });
    const mainNav = top.getByRole('navigation', { name: 'Main' });
    const more = within(mainNav).getByRole('button', { name: 'More' });
    fireEvent.click(more);
    fireEvent.click(within(mainNav).getByRole('link', { name: 'Page 7' }));
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(mainNav.querySelector('.site-nav-more__links')).toBeNull();
    expect(more).toHaveFocus();
    expect(more).toHaveClass('touch-target', 'border-b-rule-strong', 'font-semibold');
    fireEvent.click(more);
    expect(within(mainNav).getByRole('link', { name: 'Page 7' })).toHaveAttribute('aria-current', 'page');
    expect(
      within(await top.findByRole('navigation', { name: 'Site pages' }))
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(MANY_PAGES.map((item) => item.label));
    top.unmount();

    const side = renderShell({}, {
      pageDocs: MANY_PAGES,
      themeDoc: { navPlacement: 'side' },
    });
    const sideNav = side.getByRole('navigation', { name: 'Main' });
    expect(sideNav.querySelector('.site-nav-more')).toBeNull();
    expect(within(sideNav).getAllByRole('link').map((link) => link.textContent))
      .toEqual(MANY_PAGES.map((item) => item.label));
    const signIn = within(side.container.querySelector('.site-header-account-actions')).getByRole('link', {name:'Sign in'});
    expect(signIn).toHaveAttribute('href', '/signin');
    expect(side.container.querySelector('header')).toContainElement(signIn);
  });

  it('opens external navigation links in the same tab from More and the side rail', async () => {
    const pageDocs = [...MANY_PAGES, { id: 'help-desk', label: 'Help desk', url: 'https://example.org/help', order: 20,
      visible: true, systemPage: false }];
    const top = renderShell({}, { pageDocs });
    const mainNav = top.getByRole('navigation', { name: 'Main' });
    fireEvent.click(within(mainNav).getByRole('button', { name: 'More' }));
    const link = within(mainNav.querySelector('.site-nav-more__links')).getByRole('link', { name: 'Help desk' });
    expect(link).toHaveAttribute('href', 'https://example.org/help');
    expect(link).not.toHaveAttribute('target');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(within(await top.findByRole('navigation', { name: 'Site pages' })).queryByText(/Help desk/)).toBeNull();
    top.unmount();

    const side = renderShell({}, { pageDocs, themeDoc: { navPlacement: 'side' } });
    const nav = side.getByRole('navigation', { name: 'Main' });
    expect(nav.querySelector('.site-nav-more')).toBeNull();
    const sideLink = within(nav).getByRole('link', { name: 'Help desk' });
    expect(sideLink).toHaveAttribute('href', 'https://example.org/help');
    expect(sideLink).not.toHaveAttribute('target');
    expect(sideLink).toHaveAttribute('rel', 'noreferrer');
  });

  it('marks the language of custom link labels in Spanish navigation', () => {
    const link = { visible: true, systemPage: false, publicLanguage: 'en' };
    const view = renderShell({}, {
      pageDocs: [
        ...FIXTURE_PAGES,
        { ...link, id: 'directions', label: 'Directions', url: '/travel' },
        { ...link, id: 'help-desk', label: 'Help desk', url: 'https://example.org/help' },
      ],
      publicLanguage: { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish },
    });
    const nav = within(view.getByRole('navigation', { name: 'Principal' }));
    expect(nav.getByRole('link', { name: 'Directions' })).toHaveAttribute('lang', 'en');
    expect(nav.getByRole('link', { name: 'Help desk' })).toHaveAttribute('lang', 'en');
  });

  it('still gates a system page on its feature flag', () => {
    const { container } = renderShell({}, { featureFlags: {} });
    expect(navLabels(container)).not.toContain('Schedule');
    expect(navLabels(container)).toContain('Travel');
  });

  it('marks the page in view, and only that one, on a content page', () => {
    const { container } = renderShell({}, { path: '/travel' });
    const current = [...container.querySelectorAll('nav a[aria-current="page"]')];
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toBe('Travel');
    expect(current[0]).toHaveClass('font-semibold', 'border-b-rule-strong');
  });

  it('keeps a system page marked on the routes below it', () => {
    const { container } = renderShell({}, { path: '/schedule/session-1' });
    const current = container.querySelector('nav a[aria-current="page"]');
    expect(current.textContent).toBe('Schedule');
  });

  // The keyboard path is the anchor itself: a real href, in document order,
  // with no tabindex overriding it. Focus is drawn by the global
  // :focus-visible rule in index.css, so there is nothing per-item to assert
  // beyond the element still being a link.
  it('gives every item a keyboard path at the full touch target size', () => {
    const { container } = renderShell({});
    for (const link of container.querySelectorAll(MAIN_NAV)) {
      expect(link.tagName).toBe('A');
      expect(link).toHaveAttribute('href');
      expect(link.hasAttribute('tabindex')).toBe(false);
      expect(link.className).toContain('touch-target');
    }
  });

  // The nav used to disappear entirely when no page was navigable, so that a
  // deployment with every page hidden did not ship an empty landmark. The
  // account control is always in the list now, so the landmark is never
  // empty — and a visitor of a site with no visible pages can still sign in.
  it('keeps the account control when no page document is navigable', () => {
    const { container } = renderShell({}, { pageDocs: [] });
    // No empty navigation landmark; the account control stays in the header.
    expect(container.querySelector('nav[aria-label="Main"]')).toBeNull();
    expect(container.querySelector('header .site-header-account-actions a')).toHaveTextContent('Sign in');
    // The identity still links home, so the site is never a dead end.
    expect(container.querySelector('header a[href="/"]')).not.toBeNull();
  });
});

// THE ACCOUNT CONTROL (M7 issue 2, speaker routing in issue #210). One
// control in the header: sign in when nobody is signed in,
// the attendee dashboard for an attendee, and the speaker dashboard for a
// linked speaker. It stays in the header when page navigation moves aside.
describe('Layout account control', () => {
  const accountLink = (root) =>
    root.querySelector(
      '.site-header-account-actions > li:last-child > a',
    );

  it('offers sign-in to a visitor who is not signed in', () => {
    const { container } = renderShell({});
    const link = accountLink(container);
    expect(link).toHaveAttribute('href', '/signin');
    expect(link.textContent).toBe('Sign in');
    // One control, not two: a signed-out reader is never offered a dashboard.
    expect(container.querySelectorAll('nav[aria-label="Main"] a[href="/dashboard"]')).toHaveLength(0);
  });

  it('offers the dashboard to a reader who is signed in', () => {
    const { container } = renderShell({}, { user: { uid: 'u1' } });
    const link = accountLink(container);
    expect(link).toHaveAttribute('href', '/dashboard');
    expect(link.textContent).toBe('Dashboard');
    expect(container.querySelectorAll('nav[aria-label="Main"] a[href="/signin"]')).toHaveLength(0);
  });

  it('offers the speaker dashboard after the linked canonical record is eligible', async () => {
    const { container } = renderShell({}, {
      user: { uid: 'u1' },
      profile: { speakerId: 'rae-okonkwo' },
    });
    await waitFor(() => expect(accountLink(container)).toHaveAttribute('href', '/speaker/dashboard'));
    expect(accountLink(container).textContent).toBe('Dashboard');
  });

  it('keeps a linked canonical draft on the attendee dashboard route', async () => {
    getOwnSpeakerProfileMock.mockResolvedValue({
      speakerId: 'rae-okonkwo',
      status: 'draft',
    });
    const { container } = renderShell({}, {
      user: { uid: 'u1' },
      profile: { speakerId: 'rae-okonkwo' },
    });

    await waitFor(() => expect(getOwnSpeakerProfileMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      await getOwnSpeakerProfileMock.mock.results[0].value;
    });
    expect(accountLink(container)).toHaveAttribute('href', '/dashboard');
  });

  it('rechecks canonical eligibility after navigation', async () => {
    getOwnSpeakerProfileMock
      .mockResolvedValueOnce({ speakerId: 'rae-okonkwo', status: 'accepted' })
      .mockResolvedValueOnce({ speakerId: 'rae-okonkwo', status: 'draft' });
    const { container } = renderShell({}, {
      user: { uid: 'u1' },
      profile: { speakerId: 'rae-okonkwo' },
    });
    await waitFor(() => expect(accountLink(container)).toHaveAttribute('href', '/speaker/dashboard'));

    fireEvent.click(within(container.querySelector('nav[aria-label="Main"]')).getByRole('link', { name: 'Schedule' }));

    await waitFor(() => expect(getOwnSpeakerProfileMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(accountLink(container)).toHaveAttribute('href', '/dashboard'));
  });

  it('ignores a canonical response for the previous linked identity', async () => {
    let resolveFirst;
    const first = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    getOwnSpeakerProfileMock
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ speakerId: 'second-speaker', status: 'approved' });
    const view = renderShell({}, {
      user: { uid: 'u1' },
      profile: { speakerId: 'first-speaker' },
    });
    await waitFor(() => expect(getOwnSpeakerProfileMock).toHaveBeenCalledTimes(1));

    authUser = { uid: 'u2' };
    accountProfile = { speakerId: 'second-speaker' };
    view.rerender(
      <MemoryRouter
        initialEntries={['/']}
      >
        <Layout />
      </MemoryRouter>,
    );
    await waitFor(() => expect(getOwnSpeakerProfileMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(accountLink(view.container)).toHaveAttribute('href', '/speaker/dashboard'));

    await act(async () => {
      resolveFirst({ speakerId: 'first-speaker', status: 'draft' });
      await first;
    });
    expect(accountLink(view.container)).toHaveAttribute('href', '/speaker/dashboard');
  });

  it('keeps the attendee route while the linked account record is loading', () => {
    const { container } = renderShell({}, {
      user: { uid: 'u1' },
      profileStatus: 'pending-account',
    });
    expect(accountLink(container)).toHaveAttribute('href', '/dashboard');
  });

  it('holds a neutral slot, not sign-in, while the auth handshake is still in flight', () => {
    // `loading` is the wait before onAuthStateChanged has answered. A
    // signed-in reader may be restoring then, so neither answer is offered
    // (#957): the slot keeps the expected control's box and says nothing.
    const { container } = renderShell({}, { user: null, loading: true });
    const actions = container.querySelector('.site-header-account-actions');
    expect(actions.querySelector('a[href="/signin"]')).toBeNull();
    expect(actions.querySelector('a[href="/dashboard"]')).toBeNull();
    const slot = actions.querySelector('[data-account-slot]');
    expect(slot).toHaveAttribute('aria-hidden', 'true');
    expect(slot.textContent).toBe('');
  });

  // With a remembered session at load, one box for every state (#1927): the
  // slot and both answers reserve both labels, so auth answering, a stale
  // hint or a stall moves nothing.
  it.each([
    ['the wait', { user: null, loading: true }, ''],
    ['a signed-out answer', { user: null, loading: false }, 'Sign in'],
    ['a signed-in answer', { user: { uid: 'u1' }, loading: false }, 'Dashboard'],
    ['a stalled handshake', { user: null, loading: true, authStalled: true }, 'Sign in'],
  ])('draws the account control of a remembered session in the same box during %s', (_state, auth, words) => {
    rememberSignedIn(true);
    try {
      const { container } = renderShell({}, auth);
      const labels = container.querySelectorAll('.site-header-account-actions .site-account-label');
      expect(labels).toHaveLength(1);
      expect(labels[0]).toHaveAttribute('data-signed-out', 'Sign in');
      expect(labels[0]).toHaveAttribute('data-signed-in', 'Dashboard');
      expect(labels[0].textContent).toBe(words);
    } finally {
      rememberSignedIn(false);
    }
  });

  // Without one, the header keeps its width: the slot is sized for "Sign in"
  // and each answer to its own label.
  it('sizes the slot for sign-in without a remembered session', () => {
    const { container } = renderShell({}, { user: null, loading: true });
    expect(container.querySelector('[data-account-slot] [data-reserve]')).toHaveAttribute('data-reserve', 'Sign in');
    expect(container.querySelector('.site-account-label')).toBeNull();
  });

  it('sets the slot at the active weight on the sign-in page', () => {
    const { container } = renderShell({}, { path: '/signin', user: null, loading: true });
    expect(container.querySelector('[data-account-slot]')).toHaveClass('font-semibold');
  });

  it('keeps the settled control sized to its own label without a remembered session', () => {
    const { container } = renderShell({}, { user: null, loading: false });
    expect(accountLink(container).textContent).toBe('Sign in');
    expect(accountLink(container).querySelector('.site-account-label, [data-reserve]')).toBeNull();
  });

  it('holds the account menu’s place while a remembered multi-view account restores', () => {
    rememberSignedIn(true);
    rememberAccountMenu(true);
    try {
      const waiting = renderShell({}, { user: null, loading: true });
      const place = waiting.container.querySelector('.site-header-account-actions [data-account-menu-slot]');
      expect(place).toHaveAttribute('aria-hidden', 'true');
      expect(place).toHaveClass('invisible');
      expect(place).toHaveTextContent('Account');
      waiting.unmount();
      // The account record is still loading: the views have not settled.
      const loadingRecord = renderShell({}, { user: { uid: 'u1' }, profileStatus: 'pending-account' });
      expect(loadingRecord.container.querySelector('[data-account-menu-slot]')).not.toBeNull();
      loadingRecord.unmount();
      // Settled with one view: the place goes, and so does the hint.
      const settled = renderShell({}, { user: { uid: 'u1' } });
      expect(settled.container.querySelector('[data-account-menu-slot]')).toBeNull();
      expect(accountMenuHinted()).toBe(false);
    } finally {
      rememberSignedIn(false);
      rememberAccountMenu(false);
    }
  });

  it('holds no account menu place without the hint, or for a signed-out wait', () => {
    expect(renderShell({}, { user: null, loading: true }).container.querySelector('[data-account-menu-slot]')).toBeNull();
    rememberAccountMenu(true);
    try {
      // The menu hint alone, with no remembered session, expects a signed-out answer.
      expect(renderShell({}, { user: null, loading: true }).container.querySelector('[data-account-menu-slot]')).toBeNull();
    } finally {
      rememberAccountMenu(false);
    }
  });

  it('does not offer the dashboard until the handshake has actually answered', () => {
    // A user object present WHILE loading is still true is not an answer.
    const { container } = renderShell({}, { user: { uid: 'u1' }, loading: true });
    expect(container.querySelector('header a[href="/dashboard"]')).toBeNull();
    expect(container.querySelector('[data-account-slot]')).not.toBeNull();
  });

  it('offers sign-in again once a stalled handshake gives up waiting', () => {
    const { container } = renderShell({}, { user: null, loading: true, authStalled: true });
    expect(container.querySelector('[data-account-slot]')).toBeNull();
    expect(accountLink(container)).toHaveAttribute('href', '/signin');
  });

  it('follows every page in reading order', () => {
    const { container } = renderShell({});
    const links = [...container.querySelectorAll('header a')];
    const lastPage = [...container.querySelectorAll('nav[aria-label="Main"] a')].at(-1);
    expect(links.indexOf(accountLink(container))).toBeGreaterThan(links.indexOf(lastPage));
  });

  it.each(['standard', 'masthead', 'compact', 'minimal'])('%s keeps account and registration actions at the header end for either nav placement', (header) => {
    for (const navPlacement of ['top', 'side']) {
      const { container, unmount } = renderShell({}, {
        path: '/schedule', header, themeDoc: { navPlacement },
        event: { ...FIXTURE_EVENT, registration: { externalUrl: 'https://register.example.org/tickets' } },
      });
      const actions = container.querySelector('.site-header-account-actions');
      expect(container.querySelector('header')).toContainElement(actions);
      expect(container.querySelectorAll('.site-header-account-actions')).toHaveLength(1);
      const signIn = within(actions).getByRole('link', {name:'Sign in'});
      expect(signIn).toHaveAttribute('href','/signin');
      const nav = within(container).getByRole('navigation', {name:'Main'});
      expect(within(nav).getByRole('link', {name:'Schedule'})).toHaveAttribute('href','/schedule');
      const registration = container.querySelector('header a[href="https://register.example.org/tickets"]');
      expect(registration).not.toBeNull();
      expect(registration.closest('nav')).toBeNull();
      // One actions group for both placements, so the account control and
      // the ticket button share a row.
      expect(nav).not.toContainElement(actions);
      const group = actions.parentElement;
      expect(group).toHaveClass('site-header-actions', 'no-print');
      expect(group).toContainElement(registration);
      expect(actions.nextElementSibling).toBe(registration.parentElement);
      fireEvent.click(signIn);
      expect(signIn).toHaveAttribute('aria-current','page');
      unmount();
    }
  });

  it('keeps the keyboard path and the touch target size', () => {
    const { container } = renderShell({});
    const link = accountLink(container);
    expect(link.tagName).toBe('A');
    expect(link.hasAttribute('tabindex')).toBe(false);
    expect(link.className).toContain('touch-target');
  });

  it('marks the page in view with weight and a rule, never color alone', () => {
    const { container } = renderShell({}, { path: '/signin' });
    const link = accountLink(container);
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(link).toHaveClass('font-semibold', 'underline');
    // The heavier weight is the ONLY font weight in the string, so it does
    // not depend on which of two competing utilities the stylesheet happens
    // to emit last — jsdom applies no CSS and could never catch that.
    expect(link).not.toHaveClass('font-medium');
    expect(link.className.split(/\s+/).filter((c) => /^font-(?:medium|semibold|bold)$/.test(c)))
      .toEqual(['font-semibold']);

    // ...and carries neither marker anywhere else.
    const { container: elsewhere } = renderShell({}, { path: '/travel' });
    const away = accountLink(elsewhere);
    expect(away).not.toHaveAttribute('aria-current');
    expect(away).not.toHaveClass('font-semibold', 'underline');
  });

  it('marks the dashboard in view for a signed-in reader', () => {
    const { container } = renderShell({}, { path: '/dashboard', user: { uid: 'u1' } });
    expect(accountLink(container)).toHaveAttribute('aria-current', 'page');
  });

  it('marks the speaker dashboard in view for an eligible linked speaker', async () => {
    const { container } = renderShell({}, {
      path: '/speaker/dashboard',
      user: { uid: 'u1' },
      profile: { speakerId: 'rae-okonkwo' },
    });
    await waitFor(() => expect(accountLink(container)).toHaveAttribute('aria-current', 'page'));
  });

  it('stays marked on a route below the dashboard', () => {
    // The dashboard owns no children today. When it does, the control has
    // to go on saying where the reader is — the same rule SYSTEM_PAGES
    // applies to every section that owns a subtree (lib/siteNavigation.js).
    const { container } = renderShell({}, { path: '/dashboard/settings', user: { uid: 'u1' } });
    expect(accountLink(container)).toHaveAttribute('aria-current', 'page');
  });

  it('does not claim a route that merely starts with the sign-in path', () => {
    const { container } = renderShell({}, { path: '/signin/help' });
    expect(accountLink(container)).not.toHaveAttribute('aria-current');
  });
});

// THE FOOTER (M7 issue 3). The same page list the navigation carries, the
// organization that operates the event, how to reach it, and whatever social
// accounts the event has recorded — every one of them read from data, none of
// them written here.
describe('Layout footer', () => {
  const footer = (root) => root.querySelector('footer');
  // Both footer lists are navigation landmarks, told apart by their label —
  // the same way a reader's landmark list tells them apart.
  const PAGE_NAV = 'nav[aria-label="Site pages"]';
  const SOCIAL_NAV = 'nav[aria-label="Social accounts"]';
  const socialNav = (root) => footer(root).querySelector(SOCIAL_NAV);
  const socialLinks = (root) => socialNav(root).querySelectorAll('a');
  const footerLinks = (root) =>
    [...footer(root).querySelectorAll(`${PAGE_NAV} a`)].map((a) => ({
      label: a.textContent,
      href: a.getAttribute('href'),
    }));

  it('lists the same pages the navigation lists, in the same order', async () => {
    const { container } = renderShell({});
    const group = await within(footer(container)).findByRole('navigation', { name: 'Site pages' });
    expect(within(group).getByText('Site pages')).toBeInTheDocument();
    expect(footerLinks(container)).toEqual([
      { label: 'Home', href: '/' },
      { label: 'Schedule', href: '/schedule' },
      { label: 'Travel', href: '/travel' },
      { label: 'FAQ', href: '/faq' },
    ]);
  });

  it('shows the configured group heading and ordered public pages only in the footer', async () => {
    const { container } = renderShell({}, {
      event: { ...FIXTURE_EVENT, footerPageGroup: { heading: 'Plan your visit', pageIds: ['faq', 'schedule', 'travel', 'missing', 'help-desk'] } },
      pageDocs: [...FIXTURE_PAGES, {
        id: 'help-desk', label: 'Help desk', url: 'https://example.org/help', visible: true, systemPage: false,
      }],
      featureFlags: {},
    });
    const group = await within(footer(container)).findByRole('navigation', { name: 'Plan your visit' });
    expect(within(group).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/faq', '/travel']);
    expect(within(container.querySelector('header')).getByRole('link', { name: 'Home' })).toBeInTheDocument();
  });

  it('accepts an empty footer page selection', async () => {
    const standard = renderShell({});
    await within(footer(standard.container)).findByRole('navigation', { name: 'Site pages' });
    standard.unmount();
    const { container } = renderShell({}, { event: { ...FIXTURE_EVENT, footerPageGroup: { pageIds: [] } } });
    expect(within(footer(container)).queryByRole('navigation', { name: 'Site pages' })).toBeNull();
  });

  it('links to the light version only while its switch is on, and leaves the app to open it', () => {
    const name = 'Light version';
    const off = renderShell({});
    expect(within(footer(off.container)).queryByRole('link', { name })).toBeNull();
    off.unmount();
    const { container } = renderShell({}, { featureFlags: { ...FIXTURE_FEATURES, lightView: true } });
    const link = within(footer(container)).getByRole('link', { name });
    expect(link).toHaveAttribute('href', '/low-bandwidth');
    // The router leaves this click to the browser, so the server's page opens.
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.addEventListener('click', (event) => {
      expect(event.defaultPrevented).toBe(false);
      event.preventDefault();
    }, { once: true });
    link.dispatchEvent(click);
    expect.assertions(3);
  });

  it('applies the navigation’s own gates rather than a second set', async () => {
    const { container } = renderShell(
      {},
      {
        featureFlags: {},
        pageDocs: [
          ...FIXTURE_PAGES,
          { id: 'draft', label: 'Draft page', path: '/draft', order: 6, visible: false },
        ],
      },
    );
    await within(footer(container)).findByRole('navigation', { name: 'Site pages' });
    const labels = footerLinks(container).map((link) => link.label);
    // Hidden by the editor, and a system page whose feature is switched off.
    expect(labels).not.toContain('Draft page');
    expect(labels).not.toContain('Schedule');
    expect(labels).toContain('Travel');
  });

  // The seed's `footer` section is "Grouped links, text and images
  // rendered in the page footer" (scripts/lib/seed.cjs). The footer never drew it; the home body
  // drew it under a "Footer links" heading (launch rehearsal).
  describe('the home page footer section', () => {
    const HOME_DOC = {
      id: 'home', label: 'Home', path: '/', order: 0, visible: true, systemPage: true,
      sections: [{ id: 'hero', label: 'Hero' }, { id: 'footer', label: 'Footer links' }],
    };
    const link = (field, group, label, url, order = 0) => ({
      id: `footer__${field}`, section: 'footer', field, blockType: 'link_group', group, label, url, visible: true, order,
    });
    const FOOTER_NAV = 'nav[aria-label="Footer links"]';
    afterEach(() => { sectionBlocks = {}; });

    it('draws each group of links in the footer, on every page', () => {
      sectionBlocks = {
        footer: [
          link('contact', 'About', 'Contact the organizers', 'mailto:help@example.org'),
          link('travel', 'About', 'Plan your trip', '/travel', 1),
          link('press', 'Press', 'Press kit', 'https://example.org/press', 2),
        ],
      };
      // The site-pages list here names the FAQ only, so the section's own
      // /travel link is not a repeat of a site-pages link.
      const event = { ...FIXTURE_EVENT, footerPageGroup: { pageIds: ['faq'] } };
      for (const path of ['/', '/travel']) {
        const { container, unmount } = renderShell({}, { path, event, pageDoc: HOME_DOC });
        const nav = footer(container).querySelector(FOOTER_NAV);
        expect(nav).not.toBeNull();
        expect(within(nav).getByRole('list', { name: 'About' })).toBeInTheDocument();
        expect(within(nav).getByRole('link', { name: 'Contact the organizers' })).toHaveAttribute('href', 'mailto:help@example.org');
        expect(within(nav).getByRole('link', { name: 'Plan your trip' })).toHaveAttribute('href', '/travel');
        expect(within(within(nav).getByRole('list', { name: 'Press' })).getByRole('link')).toHaveAttribute('href', 'https://example.org/press');
        unmount();
      }
    });

    it('names the links in Spanish only while they keep their default name', () => {
      sectionBlocks = { footer: [link('contact', 'About', 'Contact the organizers', 'mailto:help@example.org')] };
      const publicLanguage = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };
      const nameOf = (label) => {
        const pageDoc = { ...HOME_DOC, sections: [{ id: 'footer', label }] };
        const { container, unmount } = renderShell({}, { pageDoc, publicLanguage });
        const name = within(footer(container)).getByRole('link', { name: 'Contact the organizers' }).closest('nav').getAttribute('aria-label');
        unmount();
        return name;
      };
      expect(nameOf('Footer links')).toBe('Enlaces del pie de página');
      expect(nameOf('More from us')).toBe('More from us');
    });

    it('draws no link to a section that is off, and no group left empty', () => {
      sectionBlocks = {
        footer: [
          link('program', 'Program', 'Browse the schedule', '/schedule'),
          link('contact', 'About', 'Contact the organizers', 'mailto:help@example.org'),
        ],
      };
      const { container } = renderShell({}, { pageDoc: HOME_DOC, featureFlags: { schedule: false } });
      const nav = footer(container).querySelector(FOOTER_NAV);
      expect(within(nav).queryByRole('link', { name: 'Browse the schedule' })).toBeNull();
      expect(within(nav).queryByText('Program')).toBeNull();
      expect(within(nav).getByRole('link', { name: 'Contact the organizers' })).toBeInTheDocument();
    });

    it('draws nothing when the home page states no footer section, or the section holds no link', () => {
      sectionBlocks = { footer: [link('contact', 'About', 'Contact the organizers', 'mailto:help@example.org')] };
      const deleted = renderShell({}, { pageDoc: { ...HOME_DOC, sections: [{ id: 'hero', label: 'Hero' }] } });
      expect(footer(deleted.container).querySelector(FOOTER_NAV)).toBeNull();
      deleted.unmount();
      sectionBlocks = { footer: [link('bad', 'About', 'Bad', 'javascript:alert(1)')] };
      const unsafe = renderShell({}, { pageDoc: HOME_DOC });
      expect(footer(unsafe.container).querySelector(FOOTER_NAV)).toBeNull();
    });

    // #1192: organizers add formatted text and images to the footer. Stored
    // rich text is untrusted on read, so the footer sanitizes it again.
    it('draws sanitized text and images from the footer section beside its links', async () => {
      sectionBlocks = {
        footer: [
          { id: 'footer__credit', section: 'footer', field: 'credit', blockType: 'richtext', visible: true, order: 0,
            value: '<p>Made with <strong>our funders</strong><img src="x" onerror="alert(1)"></p><script>alert(2)</script>' },
          { id: 'footer__badge', section: 'footer', field: 'badge', blockType: 'image', visible: true, order: 1,
            url: 'https://example.org/badge.png', alt: 'Funder badge' },
          link('contact', 'About', 'Contact the organizers', 'mailto:help@example.org', 2),
        ],
      };
      const { container } = renderShell({}, { pageDoc: HOME_DOC });
      const site = footer(container);
      expect(await within(site).findByText('our funders')).toBeInTheDocument();
      expect(within(site).getByRole('img', { name: 'Funder badge' })).toHaveAttribute('src', expect.stringContaining('badge.png'));
      expect(site.querySelector('script')).toBeNull();
      expect(site.querySelector('[onerror]')).toBeNull();
      expect(within(site.querySelector(FOOTER_NAV)).getByRole('link', { name: 'Contact the organizers' })).toBeInTheDocument();
    });
  });

  it('renders no page list at all when no page is navigable', () => {
    const { container } = renderShell({}, { pageDocs: [] });
    expect(footer(container).querySelector(PAGE_NAV)).toBeNull();
  });

  it('names the operator and links the support address from config/event', () => {
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          legal: { operatorName: '[Fixture] Example Trust', supportEmail: 'help@example.org' },
        },
      },
    );
    expect(footer(container).textContent).toContain('[Fixture] Example Trust');
    expect(footer(container).querySelector('a[href="mailto:help@example.org"]')).not.toBeNull();
  });

  it('renders the social accounts config/event records, and nothing else', () => {
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          social: {
            handles: [
              { platform: 'Mastodon', url: 'https://example.org/@fixture' },
              { platform: 'Bluesky', url: 'https://example.net/fixture' },
            ],
          },
        },
      },
    );
    const links = [...socialLinks(container)];
    expect(links.map((a) => a.textContent)).toEqual(['Mastodon', 'Bluesky']);
    expect(links[0]).toHaveAttribute('href', 'https://example.org/@fixture');
    // No target: the account opens in the tab the reader is already in, so
    // there is no opener to sever — rel="noreferrer" is here to withhold
    // the referrer, which is the whole of what it does on a same-tab link.
    expect(links[0]).not.toHaveAttribute('target');
    expect(links[0]).toHaveAttribute('rel', 'noreferrer');
  });

  it('renders no social block when the event sets no handles', () => {
    // The common case: config/event carries `social.handles: []` on a fresh
    // deployment, and a runtime document can drop the field entirely.
    for (const social of [undefined, {}, { handles: [] }, { handles: 'nope' }]) {
      const { container } = renderShell({}, { event: { ...FIXTURE_EVENT, social } });
      expect(socialNav(container)).toBeNull();
    }
  });

  it('drops a handle it cannot turn into a safe link', () => {
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          social: {
            handles: [
              { platform: 'Mastodon', url: 'https://example.org/@fixture' },
              { platform: 'Bad', url: 'javascript:alert(1)' },
              { platform: 'No address' },
              { url: 'https://example.org/unnamed' },
              'not an object',
            ],
          },
        },
      },
    );
    expect([...socialLinks(container)].map((a) => a.textContent)).toEqual(['Mastodon']);
  });

  it('trims a platform name and caps how long it can be', () => {
    // config/event is an unvalidated fail-soft overlay (§2.4): a runtime
    // document can carry a platform name of any length, and a footer that
    // renders it verbatim hands one bad write the whole bottom of the site.
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          social: {
            handles: [
              { platform: '  Mastodon  ', url: 'https://example.org/@fixture' },
              { platform: 'M'.repeat(400), url: 'https://example.net/fixture' },
            ],
          },
        },
      },
    );
    const labels = [...socialLinks(container)].map((a) => a.textContent);
    expect(labels[0]).toBe('Mastodon');
    expect(labels[1]).toHaveLength(40);
    expect(labels[1]).toBe('M'.repeat(40));
  });

  it('drops a platform name that is only whitespace', () => {
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          social: { handles: [{ platform: '   ', url: 'https://example.org/@fixture' }] },
        },
      },
    );
    expect(socialNav(container)).toBeNull();
  });

  it('renders one link for a handle recorded twice', () => {
    // Two identical entries are one account said twice; a repeated link is
    // noise a reader has to resolve (the rule buildNavItems already applies
    // to a duplicated route).
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          social: {
            handles: [
              { platform: 'Mastodon', url: 'https://example.org/@fixture' },
              { platform: 'Mastodon', url: 'https://example.org/@fixture' },
            ],
          },
        },
      },
    );
    expect([...socialLinks(container)]).toHaveLength(1);
  });

  it('renders one link for two spellings of one address', () => {
    // A URL is a string in the document but an address to a reader, and
    // `https://example.org` and `https://example.org/` are the same address.
    // The dedupe therefore runs on the canonical href, not on the raw text
    // an operator happened to type.
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          social: {
            handles: [
              { platform: 'Mastodon', handle: '@fixture', url: 'https://example.org' },
              { platform: 'Mastodon', handle: '@fixture', url: 'https://example.org/' },
            ],
          },
        },
      },
    );
    const links = [...socialLinks(container)];
    expect(links).toHaveLength(1);
    // And the href is the canonical form, so the check and the link agree.
    expect(links[0]).toHaveAttribute('href', 'https://example.org/');
  });

  it('names the handle beside the platform, so two accounts read apart', () => {
    // config/event records `{ platform, handle, url }`.
    // An event with two accounts on one service is the case that needs the
    // handle: without it both links read “Mastodon” and a reader cannot tell
    // which is which.
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          social: {
            handles: [
              { platform: 'Mastodon', handle: '@summit', url: 'https://example.org/@summit' },
              { platform: 'Mastodon', handle: '@newsroom', url: 'https://example.org/@newsroom' },
              // No handle recorded: the platform name stands alone.
              { platform: 'Bluesky', url: 'https://example.net/fixture' },
            ],
          },
        },
      },
    );
    expect([...socialLinks(container)].map((a) => a.textContent)).toEqual([
      'Mastodon @summit',
      'Mastodon @newsroom',
      'Bluesky',
    ]);
  });

  it('trims a handle and caps how long it can be', () => {
    // Same fail-soft rule the platform name gets (§2.4): a runtime document
    // can carry a handle of any length, and a handle that is only whitespace
    // is not a handle.
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          social: {
            handles: [
              { platform: 'Mastodon', handle: '  @fixture  ', url: 'https://example.org/a' },
              { platform: 'Bluesky', handle: '   ', url: 'https://example.org/b' },
              { platform: 'Long', handle: 'h'.repeat(400), url: 'https://example.org/c' },
              { platform: 'Wrong type', handle: 42, url: 'https://example.org/d' },
            ],
          },
        },
      },
    );
    const labels = [...socialLinks(container)].map((a) => a.textContent);
    expect(labels[0]).toBe('Mastodon @fixture');
    expect(labels[1]).toBe('Bluesky');
    expect(labels[2]).toBe(`Long ${'h'.repeat(40)}`);
    expect(labels[3]).toBe('Wrong type');
  });

  it('keeps two accounts that share one address', () => {
    // One profile page can be reached under two names, and two names can
    // point at one page. Neither half of the pair is a key on its own.
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          social: {
            handles: [
              { platform: 'Mastodon', url: 'https://example.org/@fixture' },
              { platform: 'Fediverse', url: 'https://example.org/@fixture' },
            ],
          },
        },
      },
    );
    expect([...socialLinks(container)].map((a) => a.textContent)).toEqual([
      'Mastodon',
      'Fediverse',
    ]);
  });

  it('gives every footer link a keyboard path and the footer target size', async () => {
    const { container } = renderShell(
      {},
      {
        event: {
          ...FIXTURE_EVENT,
          legal: { operatorName: '[Fixture] Example Trust', supportEmail: 'help@example.org' },
          social: { handles: [{ platform: 'Mastodon', url: 'https://example.org/@fixture' }] },
        },
      },
    );
    await within(footer(container)).findByRole('navigation', { name: 'Site pages' });
    for (const link of footer(container).querySelectorAll('a')) {
      expect(link).toHaveAttribute('href');
      expect(link.hasAttribute('tabindex')).toBe(false);
      // footer-link (index.css): a 24 px target at least, padded inside
      // the link so the rows stay short (#1168).
      expect(link.className).toContain('footer-link');
    }
  });
});

// BACK TO TOP (M7 issue 6). The shell names the top of the page and the
// footer, and mounts the control between them; BackToTop.test.jsx covers
// what the control itself does.
describe('Layout back-to-top', () => {
  const backToTop = (root) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent === 'Back to top');

  function renderScrolled() {
    window.innerHeight = 800;
    window.scrollY = 2000;
    window.scrollTo = vi.fn();
    return renderShell({});
  }

  it('names the top of the page as a focus target, outside the tab order', () => {
    const { container } = renderShell({});
    const banner = container.querySelector('header#site-top');
    expect(banner).not.toBeNull();
    expect(banner).toHaveAttribute('tabindex', '-1');
  });

  it('makes the main landmark a focus target that keeps its ring', () => {
    // The skip link and a dismissed notice bar (components/NoticeBar.jsx)
    // both land here. tabindex -1 lets it take focus outside the tab order;
    // the ring is never removed (interface guidelines), so no utility may
    // switch the outline off — focusAsDestination draws it through
    // [data-focus-ring] (adversarial review, 2026-09-24).
    const { container } = renderShell({});
    const main = container.querySelector('main#main-content');
    expect(main).toHaveAttribute('tabindex', '-1');
    expect(main.className).not.toMatch(/outline-none/u);
  });

  it('keeps the skip link first, ahead of the banner it names', () => {
    const { container } = renderShell({});
    const skip = container.querySelector('a.skip-link');
    const banner = container.querySelector('header#site-top');
    expect(skip.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
  });

  it('names the footer, so the control can withdraw over it', () => {
    const { container } = renderShell({});
    expect(container.querySelector('footer#site-footer')).not.toBeNull();
  });

  it('offers no control to a reader who has not scrolled', () => {
    const { container } = renderShell({});
    expect(backToTop(container)).toBeUndefined();
  });

  it('puts the control ahead of the footer, so a reader tabbing forward reaches it', () => {
    // Sequential order is the whole point. Behind the footer, the control
    // was unreachable by keyboard: tabbing to a footer link scrolls the
    // footer into view, and the control withdraws for the footer.
    try {
      const { container } = renderScrolled();
      const button = backToTop(container);
      expect(button).not.toBeUndefined();
      const footer = container.querySelector('footer#site-footer');
      expect(button.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING)
        .toBeTruthy();
    } finally {
      window.scrollY = 0;
    }
  });

  it('moves focus to the shell’s own banner when a reader uses it', () => {
    try {
      const { container } = renderScrolled();
      fireEvent.click(backToTop(container));
      const banner = container.querySelector('header#site-top');
      expect(document.activeElement).toBe(banner);
      expect(banner).toHaveAttribute(FOCUS_RING_ATTRIBUTE);
    } finally {
      window.scrollY = 0;
    }
  });

  // THE RING MUST NOT OVERSHOOT. tabindex="-1" makes the banner take focus
  // from a click anywhere inside it, so a rule keyed to bare :focus would
  // outline the whole header the moment a reader clicked the nameplate.
  it('does not mark the banner when a reader clicks inside the header', () => {
    const { container } = renderShell({});
    const banner = container.querySelector('header#site-top');
    fireEvent.click(banner.querySelector('a[href="/"]'));
    fireEvent.click(banner);
    expect(banner).not.toHaveAttribute(FOCUS_RING_ATTRIBUTE);
  });

  it('draws the ring on that mark rather than on the banner’s own focus', () => {
    // A property of the stylesheet, which jsdom does not apply.
    expect(indexCss).toMatch(/\[data-focus-ring\]:focus\s*\{[^}]*outline[^}]*\}/);
    expect(indexCss).not.toMatch(/#site-top:focus\s*\{/);
  });
});

describe('Layout on the stage', () => {
  // ONE FRAME, FOUR LANDMARKS. The header, the page, the footer and the
  // side rail all sit on the same stage, or the site is four widths wearing
  // one identity. jsdom measures no box, so what is asserted here is that
  // every one of them carries the class the stylesheet gives the frame —
  // and that none of them still states a width of its own beside it.
  const framed = (container) => [
    container.querySelector('header'),
    container.querySelector('#main-content'),
    container.querySelector('footer'),
  ];

  it('sets the header, the page and the footer on one stage', () => {
    const { container } = renderShell({});
    for (const landmark of framed(container)) {
      expect(landmark).not.toBeNull();
      const framedNode = landmark.classList.contains('stage') ? landmark : landmark.firstElementChild;
      expect(framedNode.classList.contains('stage'), landmark.tagName).toBe(true);
    }
  });

  it('keeps the rail on the same stage as the page it serves', () => {
    const { container } = renderShell({}, {
      pageDoc: { id: 'home', path: '/', layout: { navPlacement: 'side' } },
    });
    const main = container.querySelector('#main-content');
    expect(main.parentElement.classList.contains('stage')).toBe(true);
    expect(main.parentElement.querySelector('nav[aria-label="Main"]')).not.toBeNull();
  });

  it('states no second width beside the stage', () => {
    const { container } = renderShell({});
    for (const node of container.querySelectorAll('.stage')) {
      expect([...node.classList].filter((name) => /^max-w-/.test(name))).toEqual([]);
    }
  });

  it('runs the footer page list in columns that wrap', async () => {
    const { container } = renderShell({});
    const group = await within(container).findByRole('navigation', { name: 'Site pages' });
    const list = within(group).getByRole('list');
    expect(list.classList.contains('footer-links')).toBe(true);
    expect(indexCss).toMatch(/\.footer-links \{[^}]*repeat\(auto-fill, minmax\(/);
  });
});

describe('Layout variants (brief §6.1)', () => {
  it('takes the treatment the page states, over the shell’s own rule', () => {
    // An inner page that asks for the masthead gets its compact site bar...
    const { container: full } = renderShell(
      {},
      { path: '/schedule', pageDoc: { path: '/schedule', layout: { header: 'nameplate' } } },
    );
    expect(full.querySelector('.site-header--masthead')).not.toBeNull();
    expect(full.querySelector('.nameplate')).toBeNull();
    expect(full.querySelector('.site-masthead__identity').textContent).toContain(
      '[Fixture] Example Conference 2027',
    );

    // ...and the home page that asks for the running header gets that.
    const { container: compact } = renderShell(
      {},
      { path: '/', pageDoc: { path: '/', layout: { header: 'nameplate-compact' } } },
    );
    expect(compact.querySelector('.nameplate')).toHaveClass('nameplate--compact');
  });

  it('keeps the page’s one h1 wherever the treatment moves', () => {
    // The masthead carries the <h1> on the home page because the event is
    // that page's subject — not because of which treatment it renders.
    const { container } = renderShell(
      {},
      { path: '/schedule', pageDoc: { path: '/schedule', layout: { header: 'nameplate' } } },
    );
    expect(container.querySelector('header h1')).toBeNull();
  });

  it('ignores a header value the schema does not define', () => {
    const { container } = renderShell(
      {},
      {
        path: '/schedule',
        header: 'masthead',
        pageDoc: { path: '/schedule', layout: { header: 'none' } },
      },
    );
    // There is no `none`. A page value outside the two the schema defines is
    // not an instruction to render no header: the theme's own answer stands,
    // the same way an unrecognized theme value falls to the base rather than
    // to nothing (shared/theme resolveHeader).
    expect(container.querySelector('.site-header--masthead')).not.toBeNull();
    expect(container.querySelector('.nameplate')).toBeNull();
  });

  it('moves the nav to the leading edge without changing what it is', () => {
    const { container: top } = renderShell({}, { path: '/schedule' });
    const { container: side } = renderShell(
      {},
      { path: '/schedule', themeDoc: { navPlacement: 'side' } },
    );

    // Page links keep their landmark and order. Account actions stay in
    // the header for either placement (issue #747).
    const labels = (root) =>
      [...root.querySelectorAll('nav[aria-label="Main"] > ul:first-child a')].map((a) => a.textContent);
    expect(labels(side)).toEqual(labels(top));
    expect(side.querySelector('nav')).toHaveAttribute('aria-label', 'Main');

    // The nav still precedes the content it navigates, so reading order and
    // the skip link both hold.
    const nav = side.querySelector('nav');
    const main = side.querySelector('main');
    expect(nav.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // At narrow viewports the rail is the top nav again: every rail rule is
    // a `lg:` rule, and the hairline under it is the base state.
    expect(nav.className).toContain('border-b-hairline');
    expect(nav.className).toContain('lg:border-e-hairline');
    expect(top.querySelector('nav').className).not.toContain('lg:');
  });

  // THE SITE SETS IT FOR EVERY PAGE THAT DOES NOT SAY OTHERWISE (this
  // review). One choice is the normal case: a reader who meets a top nav on
  // the home page and a rail on the schedule by accident has been handed
  // two sites.
  it('takes the placement from config/theme on a page that states none', () => {
    const { container } = renderShell(
      {},
      { path: '/schedule', themeDoc: { navPlacement: 'side' } },
    );
    expect(container.querySelector('nav').className).toContain('lg:border-e-hairline');
  });

  // AND A PAGE MAY OVERRULE IT ON PURPOSE. The page-level value is an
  // exception an operator made in the editor's Advanced disclosure, and an
  // exception the site setting could overrule would not be an exception —
  // it would be a value the editor accepts and the shell ignores.
  it('lets a page overrule the site setting in either direction', () => {
    const { container: railed } = renderShell(
      {},
      {
        path: '/schedule',
        themeDoc: { navPlacement: 'top' },
        pageDoc: { path: '/schedule', layout: { navPlacement: 'side' } },
      },
    );
    expect(railed.querySelector('nav').className).toContain('lg:border-e-hairline');

    const { container: topped } = renderShell(
      {},
      {
        path: '/schedule',
        themeDoc: { navPlacement: 'side' },
        pageDoc: { path: '/schedule', layout: { navPlacement: 'top' } },
      },
    );
    expect(topped.querySelector('nav').className).not.toContain('lg:');
  });

  it('still honours a page that stored a placement before the setting existed', () => {
    // Deployments made before the site setting landed set it per page.
    // Refusing to read it would silently restyle their pages on upgrade,
    // which is the one thing a layout change may not do.
    const { container } = renderShell(
      {},
      { path: '/schedule', pageDoc: { path: '/schedule', layout: { navPlacement: 'side' } } },
    );
    expect(container.querySelector('nav').className).toContain('lg:border-e-hairline');
  });

  it('puts the nav across the top when neither the site nor the page says', () => {
    const { container } = renderShell({}, { path: '/schedule' });
    expect(container.querySelector('nav').className).not.toContain('lg:');
  });
});

// M7 issue 8: the event's configured registration action is a control in the
// header. It is mounted here and nowhere else in the shell, so the shell's
// own tests hold both halves of the rule — a configured destination puts one
// control in the header, and no destination puts none. A header never
// carries a register control that goes nowhere.
describe('Layout registration action (M7 issue 8)', () => {
  const withAction = (registration) => ({ ...FIXTURE_EVENT, registration });

  it('renders the configured action in the header, under the label the client set', () => {
    const { container } = renderShell(
      {},
      {
        event: withAction({
          externalUrl: 'https://register.example.org/tickets',
          actionLabel: 'Get a ticket',
        }),
      },
    );
    const link = container.querySelector('header a[href="https://register.example.org/tickets"]');
    expect(link).not.toBeNull();
    // The link's words are the client's label; the hidden half tells a
    // screen reader that the tab will change (issue 236).
    expect(link.textContent).toBe('Get a ticket (opens in a new tab)');
  });

  it('keeps its own distance from the navigation in the one row treatment', () => {
    // `minimal` puts the identity, the navigation and this control in ONE
    // header bar row, and the shell's sign-in control goes at the END of that
    // navigation — so a register control with no separation of its own
    // would sit one gap from a sign-in link and the two would read as one
    // pair. It is a sibling of the nav, never inside it, and it takes the
    // trailing edge of the row.
    const { container } = renderShell(
      {},
      {
        header: 'minimal',
        event: withAction({ externalUrl: 'https://register.example.org/tickets' }),
      },
    );
    const link = container.querySelector('header a[href="https://register.example.org/tickets"]');
    expect(link.closest('nav')).toBeNull();
    expect(link.parentElement).toHaveClass('site-header-cta');
    const row = container.querySelector('header nav').parentElement;
    expect(row).toHaveClass('site-header-bar');
    expect(row).toContainElement(link);
  });

  it('renders no control at all when no destination is configured', () => {
    for (const registration of [undefined, {}, { externalUrl: null }, { actionLabel: 'Register' }]) {
      const { container, unmount } = renderShell({}, { event: withAction(registration) });
      const header = container.querySelector('header');
      expect(header.textContent).not.toContain('Register');
      expect(header.querySelectorAll('a[target="_blank"]')).toHaveLength(0);
      unmount();
    }
  });
});

// The change request control (issue #188). A public text surface ships off,
// and a request is stored against the sign-in, so the footer offers it only
// when the event turns the flag on AND the reader is signed in.
describe('the footer change request control', () => {
  const SIGNED_IN = { uid: 'uid-ada', email: 'ada@example.org', getIdToken: async () => 'id-token' };
  const requestButton = (container) =>
    within(container.querySelector('footer')).queryByRole('button', { name: 'Request a change' });

  it('is absent while the flag is off, for a signed-in reader too', () => {
    for (const featureFlags of [FIXTURE_FEATURES, { ...FIXTURE_FEATURES, changeRequests: false }, { ...FIXTURE_FEATURES, changeRequests: 'true' }]) {
      const { container, unmount } = renderShell({}, { featureFlags, user: SIGNED_IN });
      expect(requestButton(container)).toBeNull();
      expect(container.querySelector('dialog')).toBeNull();
      unmount();
    }
  });

  it('is absent for a signed-out reader while the flag is on', () => {
    const { container } = renderShell({}, { featureFlags: { ...FIXTURE_FEATURES, changeRequests: true } });
    expect(requestButton(container)).toBeNull();
  });

  it('opens the dialog on the page the reader is on, and closes it again', async () => {
    const { container } = renderShell({}, {
      path: '/travel',
      featureFlags: { ...FIXTURE_FEATURES, changeRequests: true },
      user: SIGNED_IN,
    });
    const button = requestButton(container);
    expect(button).not.toBeNull();
    // The public quiet action, never an admin control.
    expect(button.className).not.toMatch(/admin-/);

    fireEvent.click(button);
    // The dialog loads on demand, so it arrives after the press.
    const heading = await screen.findByRole('heading', { name: 'Request a change' });
    const dialog = heading.closest('dialog');
    expect(dialog).not.toBeNull();
    expect(within(dialog).getByLabelText('Page (optional)')).toHaveValue('/travel');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('opens the feedback dialog on demand when Share feedback is pressed', async () => {
    const { container } = renderShell({}, { featureFlags: { ...FIXTURE_FEATURES, feedbackInbox: true } });
    fireEvent.click(within(container.querySelector('footer')).getByRole('button', { name: 'Share feedback' }));
    // The dialog loads on demand, so it arrives after the press.
    const dialog = (await screen.findByRole('heading', { name: 'Share feedback' })).closest('dialog');
    expect(dialog).not.toBeNull();
  });

  // Issue #330: the reader's own requests, beside the control that sends one.
  const requestsLink = (container) =>
    within(container.querySelector('footer')).queryByRole('link', { name: 'Your change requests' });

  it('links the signed-in reader to their own change requests while the flag is on', () => {
    const { container } = renderShell({}, { featureFlags: { ...FIXTURE_FEATURES, changeRequests: true }, user: SIGNED_IN });
    expect(requestsLink(container)).toHaveAttribute('href', '/profile/change-requests');
    expect(requestsLink(container).parentElement).toBe(requestButton(container).parentElement);
  });

  // Review finding 1 (#539): a reader who sent a request keeps the link to
  // its history after the flag goes off. The modal marks this browser.
  it('keeps the requests link for a reader who sent one from this browser, with the flag off', () => {
    window.localStorage.setItem('changeRequests.sent.uid-ada', '1');
    try {
      const { container, unmount } = renderShell({}, { featureFlags: FIXTURE_FEATURES, user: SIGNED_IN });
      expect(requestsLink(container)).toHaveAttribute('href', '/profile/change-requests');
      expect(requestButton(container)).toBeNull();
      unmount();
      // Another account on the same browser does not get it.
      const other = renderShell({}, { featureFlags: FIXTURE_FEATURES, user: { ...SIGNED_IN, uid: 'uid-bo' } });
      expect(requestsLink(other.container)).toBeNull();
    } finally {
      window.localStorage.removeItem('changeRequests.sent.uid-ada');
    }
  });

  it('holds the request links’ places while a remembered session restores, and for nobody else', () => {
    const flags = { featureFlags: { ...FIXTURE_FEATURES, changeRequests: true } };
    const places = ({ container }) => [...container.querySelectorAll('footer .invisible')].map((place) => place.textContent);
    rememberSignedIn(true);
    try {
      const waiting = renderShell({}, { ...flags, loading: true });
      expect(places(waiting)).toEqual(['Request a change', 'Your change requests']);
      expect(requestsLink(waiting.container)).toBeNull();
      waiting.unmount();
      const answered = renderShell({}, { ...flags, user: SIGNED_IN });
      expect(places(answered)).toEqual([]);
      answered.unmount();
      const off = renderShell({}, { featureFlags: FIXTURE_FEATURES, loading: true });
      expect(places(off)).toEqual([]);
      off.unmount();
    } finally {
      rememberSignedIn(false);
    }
    expect(places(renderShell({}, { ...flags, loading: true }))).toEqual([]);
  });

  it('offers no requests link while the flag is off or the reader is signed out', () => {
    for (const options of [
      { featureFlags: FIXTURE_FEATURES, user: SIGNED_IN },
      { featureFlags: { ...FIXTURE_FEATURES, changeRequests: true } },
    ]) {
      const { container, unmount } = renderShell({}, options);
      expect(requestsLink(container)).toBeNull();
      unmount();
    }
  });

  it('sits beside Share feedback when both are on', () => {
    const { container } = renderShell({}, {
      featureFlags: { ...FIXTURE_FEATURES, feedbackInbox: true, changeRequests: true },
      user: SIGNED_IN,
    });
    const footer = within(container.querySelector('footer'));
    const feedback = footer.getByRole('button', { name: 'Share feedback' });
    const request = footer.getByRole('button', { name: 'Request a change' });
    expect(feedback.parentElement).toBe(request.parentElement);
    expect(feedback.compareDocumentPosition(request) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('deployed historical demo shell', () => {
  it.each([true, false])('gates the multi-role Account menu when historicalDemo is %s', async (historicalDemo) => {
    const { container } = renderShell({}, {
      event: { ...FIXTURE_EVENT, historicalDemo },
      user: { uid: 'multi-role-demo' },
      profile: { registrationStatus: 'approved', speakerId: 'rae-okonkwo' },
    });
    await waitFor(() => expect(container.querySelector('.site-header-account-actions > li:last-child > a'))
      .toHaveAttribute('href', '/speaker/dashboard'));
    if (historicalDemo) {
      // The menu is a lazy chunk. Load it first so a missing gate would
      // render the menu before these negative checks run.
      await act(async () => {
        await import('./AccountMenu.jsx');
      });
      expect(screen.queryByText('Account', { exact: true })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Dashboard' })).not.toBeInTheDocument();
      expect(screen.queryByRole('navigation', { name: 'Account views', hidden: true })).not.toBeInTheDocument();
    } else {
      // The menu's place holds the word "Account" while its lazy chunk
      // loads, and Suspense replaces it, so wait for the menu's own button:
      // a text match can return the place just before it leaves (#1968).
      expect(await screen.findByRole('button', { name: 'Account' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
    }
  });

  it('hides account and support actions in a normal build', () => {
    renderShell({}, {
      event: { ...FIXTURE_EVENT, historicalDemo: true, legal: { operatorName: 'Historical demo', supportEmail: 'support@example.test' } },
    });
    expect(screen.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Contact support' })).not.toBeInTheDocument();
    expect(screen.getByText('Operated by Historical demo')).toBeInTheDocument();
  });

  it('keeps ordinary client account and support actions available', () => {
    renderShell({}, {
      event: { ...FIXTURE_EVENT, legal: { supportEmail: 'support@example.test' } },
    });
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contact support' })).toHaveAttribute('href', 'mailto:support@example.test');
  });
});

// Issue #2389: the footer credits the conference's co-organizers.
describe('Layout footer co-organizers', () => {
  const footerHtml = (event, options) => renderShell({}, { event, ...options }).container.querySelector('footer').innerHTML;
  const PARTNERS = [
    { name: 'Example Library', website: 'https://library.example.org/', logo: null },
    { name: 'Example College', website: null, logo: null },
  ];

  it('changes nothing for a missing, null or empty list', () => {
    const plain = footerHtml(FIXTURE_EVENT);
    cleanup();
    expect(footerHtml({ ...FIXTURE_EVENT, coOrganizers: null })).toBe(plain);
    cleanup();
    expect(footerHtml({ ...FIXTURE_EVENT, coOrganizers: [] })).toBe(plain);
  });

  it('names each one, links its website and keeps the operator line', () => {
    renderShell({}, { event: { ...FIXTURE_EVENT, legal: { operatorName: 'Example Trust' }, coOrganizers: PARTNERS } });
    const credit = screen.getByRole('region', { name: 'Organized with' });
    expect(within(credit).getByRole('link', { name: 'Example Library' })).toHaveAttribute('href', 'https://library.example.org/');
    expect(within(credit).getByText('Example College').closest('a')).toBeNull();
    expect(screen.getByText('Operated by Example Trust')).toBeInTheDocument();
  });

  it('has Spanish words', () => {
    renderShell({}, {
      event: { ...FIXTURE_EVENT, coOrganizers: PARTNERS },
      publicLanguage: { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish },
    });
    expect(screen.getByRole('region', { name: 'Organizado con' })).toBeInTheDocument();
  });
});

// Issue #2099: a mailto: link does nothing without a mail app, so a site
// with a contact form sends its footer links to the Contact page.
describe('Layout footer contact links', () => {
  const HOME_DOC = { id: 'home', path: '/', sections: [{ id: 'footer', label: 'Footer links' }] };
  const CONTACT_PAGE = { id: 'contact', label: 'Contact', path: '/contact', order: 7, visible: true, systemPage: false };
  const contactLink = {
    id: 'footer__contact', section: 'footer', field: 'contact', blockType: 'link_group',
    group: 'About', label: 'Contact the organizers', url: 'mailto:Help@Example.org', visible: true, order: 0,
  };
  // A site-pages list without Contact, so the other footer links can lead there.
  const withForm = (legal) => ({
    ...FIXTURE_EVENT,
    footerPageGroup: { pageIds: ['faq'] },
    legal: { contactEmail: 'help@example.org', ...legal },
  });
  const footer = (root) => root.querySelector('footer');
  const contactLinks = () => screen.queryAllByRole('link').filter((a) => a.getAttribute('href') === '/contact');
  afterEach(() => { sectionBlocks = {}; });

  it('leads the organizers link to the Contact page and drops the duplicate support link', () => {
    sectionBlocks = { footer: [contactLink] };
    renderShell({}, {
      event: withForm({ operatorName: 'Example Trust', supportEmail: 'help@example.org' }),
      pageDoc: HOME_DOC,
      pageDocs: [...FIXTURE_PAGES, CONTACT_PAGE],
    });
    expect(screen.getByRole('link', { name: 'Contact the organizers' })).toHaveAttribute('href', '/contact');
    expect(screen.queryByRole('link', { name: 'Contact support' })).not.toBeInTheDocument();
    expect(screen.getByText('Operated by Example Trust')).toBeInTheDocument();
  });

  it('draws one Contact link when the site-pages list already has the Contact page', () => {
    sectionBlocks = { footer: [contactLink] };
    renderShell({}, {
      event: { ...withForm({ supportEmail: 'help@example.org' }), footerPageGroup: { pageIds: ['faq', 'contact'] } },
      pageDoc: HOME_DOC,
      pageDocs: [...FIXTURE_PAGES, CONTACT_PAGE],
    });
    expect(within(footer(document.body)).getByRole('link', { name: 'Contact' })).toHaveAttribute('href', '/contact');
    expect(screen.queryByRole('link', { name: 'Contact the organizers' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Contact support' })).not.toBeInTheDocument();
    expect(contactLinks().filter((a) => footer(document.body).contains(a))).toHaveLength(1);
  });

  it('leads a lone support link to the Contact page', () => {
    renderShell({}, {
      event: withForm({ supportEmail: 'help@example.org' }),
      pageDocs: [...FIXTURE_PAGES, CONTACT_PAGE],
    });
    expect(screen.getByRole('link', { name: 'Contact support' })).toHaveAttribute('href', '/contact');
  });

  it('keeps mailto: links when there is no public Contact page, still drawing each address once', () => {
    sectionBlocks = { footer: [contactLink] };
    renderShell({}, {
      event: withForm({ supportEmail: 'help@example.org' }),
      pageDoc: HOME_DOC,
      pageDocs: [...FIXTURE_PAGES, { ...CONTACT_PAGE, visible: false }],
    });
    expect(screen.getByRole('link', { name: 'Contact the organizers' })).toHaveAttribute('href', 'mailto:Help@Example.org');
    expect(screen.queryByRole('link', { name: 'Contact support' })).not.toBeInTheDocument();
  });

  it('keeps a support address that is not the contact inbox as mailto:', () => {
    renderShell({}, {
      event: withForm({ supportEmail: 'platform@example.net' }),
      pageDocs: [...FIXTURE_PAGES, CONTACT_PAGE],
    });
    expect(screen.getByRole('link', { name: 'Contact support' })).toHaveAttribute('href', 'mailto:platform@example.net');
  });
});


describe('Layout mobile navigation', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('keeps the menu button hidden above the mobile breakpoint despite action display utilities', () => {
    expect(indexCss).toMatch(/\.site-header-treatment \.site-header-menu\s*\{\s*display: none;/);
    expect(indexCss).toMatch(/@media screen\s*\{\s*\.site-header-treatment \.site-header-menu\[data-mobile-visible="true"\]\s*\{\s*display: inline-flex;/);
  });
  it.each(['top', 'side'])('keeps the %s navigation and account actions in one phone disclosure with repeatable close and focus restoration', (navPlacement) => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query === '(max-width: 639px)', addEventListener() {}, removeEventListener() {} }));
    const {container} = renderShell({}, {themeDoc:{navPlacement}});
    const menu = screen.getByRole('button', { name: 'Menu' });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const actions = container.querySelector('.site-header-account-actions');
    const controlled = menu.getAttribute('aria-controls').split(' ').map(id => document.getElementById(id));
    expect(controlled).toContain(nav);
    expect(controlled.some(element => element?.contains(actions))).toBe(true);
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(nav).toHaveAttribute('data-mobile-open', 'false');
    for (let i = 0; i < 2; i += 1) {
      fireEvent.click(menu);
      expect(menu).toHaveAttribute('aria-expanded', 'true');
      const schedule = within(nav).getByRole('link', { name: 'Schedule' });
      schedule.focus();
      fireEvent.keyDown(schedule, { key: 'Escape' });
      expect(menu).toHaveFocus();
      expect(menu).toHaveAttribute('aria-expanded', 'false');
    }
    fireEvent.click(menu);
    within(nav).getByRole('link', { name: 'Schedule' }).focus();
    fireEvent.click(within(nav).getByRole('link', { name: 'Schedule' }));
    expect(menu).toHaveFocus();
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav).getByRole('link', { name: 'Schedule' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(menu);
    const signIn = within(actions).getByRole('link', {name:'Sign in'});
    signIn.focus();
    fireEvent.keyDown(signIn, {key:'Escape'});
    expect(menu).toHaveFocus();
    expect(menu).toHaveAttribute('aria-expanded','false');
    fireEvent.click(menu);
    fireEvent.click(signIn);
    expect(menu).toHaveFocus();
    expect(menu).toHaveAttribute('aria-expanded','false');
  });
});


describe('phone header (issue 2055)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const onPhone = (matches = true) => vi.stubGlobal('matchMedia', (query) => ({ matches: matches && query === '(max-width: 639px)', addEventListener() {}, removeEventListener() {} }));
  const selling = { ...FIXTURE_EVENT, registration: { externalUrl: 'https://example.org/t', actionLabel: 'Get tickets' } };
  const twoLanguages = { default: 'en', available: ['en', 'es'] };
  const both = { ...englishLanguage, available: ['en', 'es'] };
  const names = (root) => [...root.querySelectorAll('header .site-header-bar a:not([aria-hidden]), header .site-header-bar button')]
    .filter((node) => !node.closest('nav'))
    .map((node) => node.getAttribute('aria-label') ?? node.textContent.replace(' (opens in a new tab)', ''));
  const NAME = FIXTURE_EVENT.name;

  it('stays as it is on a site that chose nothing, and from 640px on every site', () => {
    onPhone();
    const { container, unmount } = renderShell({}, { event: selling });
    expect(container.querySelector('[data-phone-header]')).toBeNull();
    expect(container.querySelector('.site-header-actions .site-header-cta')).not.toBeNull();
    unmount();
    onPhone(false);
    const { container: wide } = renderShell({}, { event: selling, themeDoc: { phoneHeader: 'auto' } });
    expect(wide.querySelector('[data-phone-header]')).toBeNull();
    expect(wide.querySelector('.site-header-actions .site-header-cta')).not.toBeNull();
  });

  it('Automatic on one language: a short ticket button, then the menu', () => {
    onPhone();
    const { container } = renderShell({}, { event: selling, themeDoc: { phoneHeader: 'auto' } });
    expect(container.querySelector('[data-phone-header]')).toHaveAttribute('data-phone-header', 'row-tickets');
    expect(names(container)).toEqual([NAME, 'Tickets', 'Menu']);
  });

  it.each(['Reserve a place', 'constructor'])('keeps the words staff wrote on the short button: %s', (actionLabel) => {
    onPhone();
    const { container } = renderShell({}, { event: { ...selling, registration: { ...selling.registration, actionLabel } }, themeDoc: { phoneHeader: 'row-tickets' } });
    expect(names(container)).toEqual([NAME, actionLabel, 'Menu']);
  });

  it('Automatic on two languages: tickets and the languages under the menu', async () => {
    onPhone();
    const { container } = renderShell({}, { event: { ...selling, contentLanguages: twoLanguages }, publicLanguage: both, themeDoc: { phoneHeader: 'auto' } });
    const spanish = await screen.findByRole('button', { name: 'ES, español' });
    expect(spanish).toHaveTextContent('ES');
    expect(spanish).toHaveAttribute('lang', 'es');
    expect(names(container)).toEqual([NAME, 'Menu', 'Get tickets', 'EN, English', 'ES, español']);
    expect(screen.getAllByRole('group', { name: 'Site language' })).toHaveLength(1);
  });

  it('with no tickets the languages stand beside the menu, and one language leaves the menu alone', async () => {
    onPhone();
    const { container, unmount } = renderShell({}, { event: { ...FIXTURE_EVENT, contentLanguages: twoLanguages }, publicLanguage: both, themeDoc: { phoneHeader: 'two-rows' } });
    await screen.findByRole('button', { name: 'ES, español' });
    expect(names(container)).toEqual([NAME, 'EN, English', 'ES, español', 'Menu']);
    expect(container.querySelector('.site-header-second-row')).toBeNull();
    unmount();
    const { container: alone } = renderShell({}, { themeDoc: { phoneHeader: 'auto' } });
    expect(names(alone)).toEqual([NAME, 'Menu']);
  });

  it('One row puts the languages first and the tickets last in the menu, before the account', async () => {
    onPhone();
    const { container } = renderShell({}, { event: { ...selling, contentLanguages: twoLanguages }, publicLanguage: both, themeDoc: { phoneHeader: 'row' } });
    expect(names(container)).toEqual([NAME, 'Menu']);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    const nav = screen.getByRole('navigation', { name: 'Main' });
    await within(nav).findByRole('button', { name: 'Español' });
    expect([...nav.querySelectorAll('a, button')].map((node) => node.textContent.replace(' (opens in a new tab)', '')))
      .toEqual(['English', 'Español', 'Home', 'Schedule', 'Travel', 'FAQ', 'Get tickets', 'Sign in']);
  });

  it('says in the menu that some text is English when the short switch shows Spanish', () => {
    onPhone();
    renderShell({}, { event: { ...selling, contentLanguages: twoLanguages }, publicLanguage: { ...both, language: 'es', text: (_en, es) => es }, themeDoc: { phoneHeader: 'auto' } });
    expect(within(screen.getByRole('navigation', { name: 'Principal' })).getByText('Puede haber textos en inglés.')).toBeInTheDocument();
  });

  it.each(['row', 'row-tickets', 'two-rows'])('%s keeps the event name on show beside the icon', (phoneHeader) => {
    onPhone();
    const { container } = renderShell({ mark: 'branding/mark.svg' }, { themeDoc: { phoneHeader } });
    expect(container.querySelector('.site-header-title')).not.toHaveClass('site-header-title--with-mark');
  });
});

describe('compact page navigation', () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each(['top', 'side'])('lists all pages before the account action in the %s compact menu', (navPlacement) => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query === '(max-width: 639px)', addEventListener() {}, removeEventListener() {} }));
    const { container } = renderShell({}, { themeDoc: { navPlacement }, pageDocs: [...FIXTURE_PAGES,
      { id: 'about', label: 'About', path: '/about', order: 6, visible: true },
      { id: 'contact', label: 'Contact', path: '/contact', order: 7, visible: true },
    ] });
    const menu = screen.getByRole('button', { name: 'Menu' });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    fireEvent.click(menu);
    expect(within(nav).queryByText('More')).toBeNull();
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Home', 'Schedule', 'Travel', 'FAQ', 'About', 'Contact', 'Sign in',
    ]);
    expect(container.querySelectorAll('.site-header-account-actions')).toHaveLength(1);
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    const contact = within(nav).getByRole('link', { name: 'Contact' });
    contact.focus();
    fireEvent.keyDown(contact, { key: 'Escape' });
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(menu).toHaveFocus();
  });
});


describe('mobile Menu focus across breakpoints', () => {
  function viewport(initialWidth) {
    let width = initialWidth;
    const listeners = new Set();
    vi.stubGlobal('matchMedia', (query) => ({
      get matches() { return query === '(max-width: 639px)' && width <= 639; },
      addEventListener: (_, listener) => listeners.add(listener),
      removeEventListener: (_, listener) => listeners.delete(listener),
    }));
    return (nextWidth) => act(() => {
      width = nextWidth;
      listeners.forEach((listener) => listener({ matches: width <= 639 }));
    });
  }
  afterEach(() => vi.unstubAllGlobals());

  it('hands focused Menu to the current desktop link when a phone header gives way to the wide one', () => {
    const resize = viewport(639);
    renderShell({}, { themeDoc: { phoneHeader: 'auto' } });
    screen.getByRole('button', { name: 'Menu' }).focus();
    resize(640);
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Home' })).toHaveFocus();
  });

  it.each(['row-tickets', 'two-rows'])('keeps focus on the ticket button and the languages when the width crosses the %s header', async (phoneHeader) => {
    const resize = viewport(390);
    renderShell({}, {
      event: { ...FIXTURE_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] }, registration: { externalUrl: 'https://example.org/t', actionLabel: 'Get tickets' } },
      publicLanguage: { ...englishLanguage, available: ['en', 'es'] },
      themeDoc: { phoneHeader },
    });
    await screen.findByRole('button', { name: /español/i, hidden: true });
    const tickets = () => screen.getByRole('link', { name: /tickets/i });
    tickets().focus();
    resize(1280);
    expect(tickets()).toHaveFocus();
    resize(390);
    expect(tickets()).toHaveFocus();
    if (phoneHeader === 'row-tickets') return;
    screen.getByRole('button', { name: 'ES, español' }).focus();
    resize(1280);
    expect(screen.getByRole('button', { name: 'ES, español' })).toHaveFocus();
  });

  it('hands focused Menu to the current desktop link before hiding the button', () => {
    const resize = viewport(639);
    renderShell({}, { path: '/schedule' });
    const menu = screen.getByRole('button', { name: 'Menu' });
    menu.focus();
    const setAttribute = Element.prototype.setAttribute;
    const hideSpy = vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (name, value) {
      setAttribute.call(this, name, value);
      if (this === menu && name === 'data-mobile-visible' && value === 'false' && document.activeElement === menu) menu.blur();
    });
    resize(640);
    hideSpy.mockRestore();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Schedule' })).toHaveFocus();
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(menu).toHaveAttribute('data-mobile-visible', 'false');
  });

  it('uses the closed More button when the current page is in its list', () => {
    const resize = viewport(485);
    renderShell({}, { path: '/contact', pageDocs: [...FIXTURE_PAGES,
      { id: 'about', label: 'About', path: '/about', order: 6, visible: true },
      { id: 'contact', label: 'Contact', path: '/contact', order: 7, visible: true },
    ] });
    screen.getByRole('button', { name: 'Menu' }).focus();
    resize(1165);
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'More' })).toHaveFocus();
  });

  it('returns More closed after the phone layout removes it', () => {
    const resize = viewport(1280);
    renderShell({}, { pageDocs: [...FIXTURE_PAGES,
      { id: 'about', label: 'About', path: '/about', order: 6, visible: true },
      { id: 'contact', label: 'Contact', path: '/contact', order: 7, visible: true },
    ] });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    fireEvent.click(within(nav).getByRole('button', { name: 'More' }));
    expect(nav.querySelector('.site-nav-more__links')).not.toBeNull();
    resize(390);
    resize(1280);
    expect(within(nav).getByRole('button', { name: 'More' })).toHaveAttribute('aria-expanded', 'false');
    expect(nav.querySelector('.site-nav-more__links')).toBeNull();
  });

  it('does not steal focus from another control when the viewport expands', () => {
    const resize = viewport(485);
    renderShell({});
    screen.getByRole('button', { name: 'Menu' }).focus();
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    skip.focus();
    resize(1165);
    expect(skip).toHaveFocus();
  });

  it.each(['top', 'side'])('keeps focus when the %s header replaces a desktop control on phones', (navPlacement) => {
    const resize = viewport(1280);
    renderShell({}, { themeDoc: { navPlacement }, pageDocs: [...FIXTURE_PAGES,
      { id: 'about', label: 'About', path: '/about', order: 6, visible: true },
      { id: 'contact', label: 'Contact', path: '/contact', order: 7, visible: true },
    ] });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const control = navPlacement === 'top'
      ? within(nav).getByRole('button', { name: 'More' })
      : screen.getByRole('link', { name: 'Sign in' });
    control.focus();
    resize(390);
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveFocus();
  });

  it.each(['top', 'side'])('restores a replaced %s phone link at desktop width', (navPlacement) => {
    const resize = viewport(390);
    renderShell({}, { themeDoc: { navPlacement }, pageDocs: [...FIXTURE_PAGES,
      { id: 'about', label: 'About', path: '/about', order: 6, visible: true },
      { id: 'contact', label: 'Contact', path: '/contact', order: 7, visible: true },
    ] });
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    const nav = screen.getByRole('navigation', { name: 'Main' });
    within(nav).getByRole('link', { name: navPlacement === 'top' ? 'Contact' : 'Sign in' }).focus();
    resize(1280);
    expect(navPlacement === 'top'
      ? within(nav).getByRole('button', { name: 'More' })
      : screen.getByRole('link', { name: 'Sign in' })).toHaveFocus();
  });
});

describe('the look stylesheet (issue 2055)', () => {
  afterEach(() => { document.head.querySelectorAll('link[data-site-look]').forEach((link) => link.remove()); });

  it('alone lets a coming-soon picture take the scrollbar gutter, so a site without the look keeps it', () => {
    const lookCss = fs.readFileSync(path.resolve(here, 'siteLook.css'), 'utf8');
    expect(indexCss).toMatch(/:root \{ scrollbar-gutter: stable; \}/);
    expect(indexCss).not.toContain('coming-soon--behind');
    expect(lookCss).toMatch(/@media \(min-width: 76rem\) \{\s*:root:has\(\.coming-soon--behind\.coming-soon--look\) \{ scrollbar-gutter: auto; \}/);
  });

  it('is never asked for by a site that keeps today\'s look', () => {
    renderShell({}, { themeDoc: { cards: 'ruled', buttons: 'flat', texture: 'paper' } });
    expect(document.head.querySelector('link[data-site-look]')).toBeNull();
  });

  it('is linked once when a look option is on', () => {
    renderShell({}, { themeDoc: { cards: 'sketch' } });
    const links = document.head.querySelectorAll('link[data-site-look][rel="stylesheet"]');
    // Its address is the built file's; the test environment stubs CSS.
    expect(links).toHaveLength(1);
  });

  it.each(['listings', 'playbill'])('brings the sheet of %s after its own, and of no other style (issue 550)', (preset) => {
    renderShell({}, { themeDoc: { preset } });
    const sheets = () => [...document.head.querySelectorAll('link[data-site-look]')].map((link) => link.dataset.siteLook);
    expect(sheets()).toEqual(['', preset]);
    document.head.querySelectorAll('link[data-site-look]').forEach((link) => link.remove());
    renderShell({}, { themeDoc: { preset: 'mosaic' } });
    expect(sheets()).toEqual(['', 'mosaic']);
    document.head.querySelectorAll('link[data-site-look]').forEach((link) => link.remove());
    renderShell({}, { themeDoc: { preset: 'gallery' } });
    expect(sheets()).toEqual(['']);
  });
});

// Smoke test: the app shell renders end to end from the committed historical
// snapshot — providers nest, routes resolve, and the snapshot content
// reaches the DOM with no Firebase connection (the first-paint path).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import EventRouter from './EventRouter.jsx';
import { publicRoutes } from './routes.jsx';

let delayedRemaps;
vi.mock('./lib/presetRemaps.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    loadPresetRemaps: () => delayedRemaps ?? actual.loadPresetRemaps(),
    presetRemapsLoaded: () => !delayedRemaps && actual.presetRemapsLoaded(),
  };
});

let renderFailure = null;
vi.mock('./pages/Home.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, default: (props) => {
    if (renderFailure === 'home') throw new Error('Synthetic home render failure');
    return <actual.default {...props} />;
  } };
});
let scheduleAttempt;
vi.mock('./pages/Schedule.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  const { useContext } = await import('react');
  const { RouteLoadingContext } = await import('./lib/routeLoading.jsx');
  function ScheduleProbe(props) {
    if (renderFailure === 'schedule') throw new Error('Synthetic schedule render failure');
    scheduleAttempt = useContext(RouteLoadingContext);
    return <actual.default {...props} />;
  }
  return { ...actual, default: ScheduleProbe };
});
vi.mock('./components/Layout.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, default: (props) => {
    if (renderFailure === 'layout') throw new Error('Synthetic layout render failure');
    return <actual.default {...props} />;
  } };
});

// The smoke test needs no Firebase env or network (credential-free
// CI): stub the two provider seams that would otherwise initialize the SDK.
// EventConfigProvider subscribes to config docs through configSource.js —
// capture each docId's callback so a test can fire a live config/features
// write and drive the feature-gated route tests below.
const configSubscriptions = new Map();
const configSettled = new Map();
vi.mock('./lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext, onStatus, onSettled) => {
    configSubscriptions.set(docId, onNext);
    configSettled.set(docId, onSettled);
    return () => configSubscriptions.delete(docId);
  },
}));
// ContentProvider's one seam to Firebase — capture each collection's
// subscription so the preview/sign-out tests below can inspect which
// readSource App asked for, and fire fake snapshots.
const contentSubscriptions = new Map();
vi.mock('./lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: vi.fn((name, readSource, onNext) => {
    contentSubscriptions.set(name, { readSource, onNext });
    return () => {
      const current = contentSubscriptions.get(name);
      if (current && current.readSource === readSource) contentSubscriptions.delete(name);
    };
  }),
  // speakers_public has no draft revision, so it takes no readSource.
  subscribeSpeakersPublic: vi.fn((onNext) => {
    contentSubscriptions.set('speakers_public', { readSource: 'published', onNext });
    return () => contentSubscriptions.delete('speakers_public');
  }),
}));
// … and AuthProvider imports firebase.js at module scope, whose getAuth()
// throws without a real API key. Stub the instances plus the auth entry
// points AuthProvider touches on mount. onAuthStateChanged's callback is
// captured so a test can drive sign-in/sign-out; starts signed out.
let authStateCallback = null;
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  onAuthStateChanged: (_auth, next) => {
    authStateCallback = next;
    next(null);
    return () => {};
  },
  signInWithCustomToken: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
}));
// AuthProvider's isAdmin probe (see AuthContext.jsx) does one getDocs read;
// resolving means "admin" (rules would allow the drafts read), rejecting
// means "not admin". Default to resolving so a signed-in user is treated as
// admin unless a test overrides it.
let adminProbeShouldSucceed = true;
const sdkSubscriptions = new Map();
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, ...path) => ({ path: path.join('/') })),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(() =>
    adminProbeShouldSucceed
      ? Promise.resolve({ docs: [], metadata: { fromCache: false } })
      : Promise.reject(new Error('permission denied')),
  ),
  // Record ancillary public listeners too: announcements and bookmark counts
  // are outside the providers' original 11-stream budget.
  doc: vi.fn((_db, ...path) => ({ path: path.join('/') })),
  onSnapshot: vi.fn((reference) => {
    sdkSubscriptions.set(reference, reference.path);
    return () => sdkSubscriptions.delete(reference);
  }),
}));
// ProfileProvider's one seam to Firebase (issue #17): capture the own-profile
// subscription so a test can push an account document, and keep the directory
// listener inert unless a test drives it.
const profileSubscriptions = new Map();
const directoryCalls = [];
vi.mock('./lib/profileSource.js', () => ({
  subscribeOwnProfile: (uid, onNext) => {
    profileSubscriptions.set(uid, onNext);
    return () => profileSubscriptions.delete(uid);
  },
  subscribeDirectory: (options, onNext) => {
    directoryCalls.push({ options, onNext });
    onNext([]);
    return () => {};
  },
  fetchPublicProfile: () => Promise.resolve(null),
  saveOwnProfile: () => Promise.resolve(),
}));
import App from './App.jsx';
import { collection, doc, where } from 'firebase/firestore';
import { reloadPage } from './lib/pageReload.js';
import { resetOldCopyForTest } from './lib/oldCopy.js';
import { eventConfig, theme as snapshotTheme } from '@generated/eventConfig.js';
import siteContent from '@generated/siteContent.js';
import pagesData from '@generated/pagesData.js';

function renderAt(path) {
  return render(
    <MemoryRouter
      initialEntries={[path]}
    >
      <ErrorBoundary title="The site could not be shown"><App /></ErrorBoundary>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  renderFailure = null;
  contentSubscriptions.clear();
  configSubscriptions.clear();
  sdkSubscriptions.clear();
  directoryCalls.length = 0;
  vi.mocked(reloadPage).mockClear();
  adminProbeShouldSucceed = true;
});

describe('app shell', () => {
  it.each([
    ['/', siteContent.hero__title.value, ['cmsContent', 'cmsPages', 'cmsOrganizations', 'cmsTimeline'], ['announcements_public/current', 'config/pitch_call'], 10],
    ['/speakers', 'Speakers', ['cmsContent', 'cmsPages', 'speakers_public'], ['announcements_public/current'], 8],
    ['/schedule', 'Program', ['cmsContent', 'cmsPages', 'cmsSchedule', 'speakers_public'], ['announcements_public/current', 'sessionBookmarks'], 10],
  ])('scopes a direct anonymous visit to %s, including existing shell and route listeners', async (path, heading, expected, sdkNames, total) => {
    renderAt(path);
    await screen.findByRole('heading', { level: 1, name: heading });
    // A lazy route can commit its heading before its passive listeners attach.
    await waitFor(() => expect([...sdkSubscriptions.values()].sort()).toEqual(sdkNames));
    expect([...configSubscriptions.keys()].sort()).toEqual(['event', 'features', 'launch', 'theme']);
    expect([...contentSubscriptions.keys()].sort()).toEqual(expected.sort());
    expect(configSubscriptions.size + contentSubscriptions.size + sdkSubscriptions.size).toBe(total);
    expect(total).toBeLessThan(11);
  });

  for (const [failure, path] of [['home', '/'], ['schedule', '/schedule']]) {
    it(`keeps the header and recovers through navigation after a ${failure} render failure`, async () => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        renderFailure = failure;
        renderAt(path);
        const panel = await screen.findByRole('alert');
        expect(panel).toHaveTextContent('This page could not be shown');
        expect(panel).not.toHaveTextContent(/admin/i);
        expect(screen.getByRole('banner')).toBeInTheDocument();
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Partners', exact: true }));
        // The loading frame has this heading too, and the page then replaces it.
        await waitFor(() => expect(screen.getByRole('heading', { name: 'Partners', exact: true })).toBeInTheDocument());
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      } finally {
        quiet.mockRestore();
      }
    });
  }

  it('shows a provider-independent root panel when the layout cannot render', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderFailure = 'layout';
      renderAt('/');
      expect(screen.getByRole('heading', { name: 'The site could not be shown' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reload the page' })).toBeInTheDocument();
    } finally {
      quiet.mockRestore();
    }
  });

  it.each(['content', 'settings'])('holds a page with an old copy (%s) until the live documents answer (issue 2253)', async (value) => {
    const meta = Object.assign(document.createElement('meta'), { name: 'eventrunner-old-copy', content: value });
    document.head.append(meta);
    try {
      renderAt('/');
      const title = () => screen.queryByRole('heading', { level: 1, name: siteContent.hero__title.value });
      expect(title()).toBeNull();
      // After a settings change the header waits too.
      expect(screen.queryByRole('banner') === null).toBe(value === 'settings');
      await act(async () => { for (const id of ['event', 'features', 'theme']) configSettled.get(id)(); });
      if (value === 'settings') {
        expect(title()).toBeNull();
        await act(async () => { configSettled.get('launch')(); });
      }
      await waitFor(() => expect(title()).toBeInTheDocument());
    } finally {
      meta.remove();
      resetOldCopyForTest();
    }
  });

  it('renders the home page from the snapshot', () => {
    renderAt('/');
    // Hero title comes from the generated snapshot, not hardcoded copy. The
    // page owns its own <h1> (design brief §2.1); the shell's header carries
    // the running site identity beside it.
    expect(
      screen.getByRole('heading', { level: 1, name: siteContent.hero__title.value }),
    ).toBeInTheDocument();
    // Event days render from eventConfig.
    for (const day of eventConfig.days) {
      expect(screen.getByRole('heading', { name: day.label })).toBeInTheDocument();
    }
    // The skip link is the first focusable element in the shell.
    expect(screen.getByText('Skip to main content')).toHaveAttribute(
      'href',
      '#main-content',
    );
    // EventConfigProvider owns the runtime theme style element (ADR 0001, decision 10).
    expect(document.getElementById('event-theme-runtime')).not.toBeNull();
    expect(document.title).toBe(`${siteContent.hero__title.value} · ${eventConfig.name}`);
  });

  it('keeps the Spanish homepage title after the app loads', async () => {
    const title = 'Cumbre de noticias locales';
    const expected = `${title} · ${eventConfig.name}`;
    const event = { ...eventConfig, contentLanguages: { default: 'en', available: ['en', 'es'] } };
    document.title = expected;
    renderAt('/?lang=es');
    expect(document.title).toBe(expected);
    document.title = 'Pending fixture title';
    act(() => {
      configSubscriptions.get('event')(event);
      contentSubscriptions.get('cmsContent').onNext([
        { ...siteContent.hero__title, id: 'hero__title', translations: { es: { value: title } } },
        { ...siteContent.hero__subtitle, id: 'hero__subtitle', translations: { es: { value: 'Conoce a las redacciones.' } } },
      ]);
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument());
    expect(document.title).toBe(expected);
  });

  it('renders the schedule from the snapshot with sessions grouped by day', async () => {
    // Load the lazy module before measuring the rendered route.
    await import('./pages/Schedule.jsx');
    renderAt('/schedule');
    expect(await screen.findByRole('heading', { level: 1, name: 'Program' })).toBeInTheDocument();
    // The page carries two views of the day — the screen one and the
    // printed programme, which lists every day and prints only on paper.
    // This asserts the one a reader is looking at (Schedule.test.jsx).
    const onScreen = within(document.querySelector('.schedule-screen'));
    expect(onScreen.getByText('Keynote: NC’s AI Crossroads: Innovation, Investigation & the Public Interest.')).toBeInTheDocument();
  });

  it('gives a public route its navigation attempt, so the wait on the page continues it (issue 957)', async () => {
    scheduleAttempt = undefined;
    renderAt('/schedule');
    await screen.findByRole('heading', { level: 1, name: 'Program' });
    expect(scheduleAttempt).toEqual(expect.objectContaining({ clock: expect.objectContaining({ startedAt: expect.any(Number) }) }));
  });

  it('renders a designed empty state on unknown routes', async () => {
    renderAt('/definitely-not-a-page');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toBeInTheDocument();
  });

  it('gates the /speakers route behind config/features.speakers, not just the nav link', async () => {
    renderAt('/speakers');
    // Snapshot enables speakers, so direct navigation renders the page.
    expect(await screen.findByRole('heading', { level: 1, name: 'Speakers' })).toBeInTheDocument();

    act(() => {
      configSubscriptions.get('features')({ speakers: false });
    });
    expect(screen.queryByRole('heading', { level: 1, name: 'Speakers' })).toBeNull();
    expect(
      screen.getByRole('heading', {
        name: 'This event doesn’t have a public speaker directory',
      }),
    ).toBeInTheDocument();
  });

  it('gates the /sponsors route behind config/features.sponsors, not just the nav link', async () => {
    renderAt('/sponsors');
    expect(await screen.findByRole('heading', { level: 1, name: 'Partners' })).toBeInTheDocument();

    act(() => {
      configSubscriptions.get('features')({ sponsors: false });
    });
    expect(screen.queryByRole('heading', { level: 1, name: 'Partners' })).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'This event doesn’t have public sponsors' }),
    ).toBeInTheDocument();
  });

  it('gates the /attendees route and its nav link behind config/features.attendeeDirectory', async () => {
    renderAt('/attendees');
    // Join the lazy imports started by the direct visit before asserting their gates.
    await act(() => Promise.all([
      publicRoutes.find(({ path }) => path === 'attendees').prefetch(),
      import('./components/FooterPageLinks.jsx'),
    ]));
    // The historical demo disables attendance. Enable a normal client
    // directory with an isolated live page/config before checking both gates.
    expect(screen.getByRole('heading', {
      name: 'This event doesn’t have an attendee directory',
    })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Site pages' })).toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Attendees' })).toHaveLength(0);
    act(() => {
      contentSubscriptions.get('cmsPages').onNext([
        { id: 'home', label: 'Home', path: '/', order: 0, visible: true, systemPage: true, sections: [] },
        { id: 'attendees', label: 'Attendees', path: '/attendees', order: 1, visible: true, systemPage: true, sections: [] },
      ]);
      configSubscriptions.get('features')({ attendeeDirectory: true });
    });
    expect(
      await screen.findByRole('heading', { name: 'Sign in to see who’s attending' }),
    ).toBeInTheDocument();
    // Twice: the navigation and the footer list share one gate (M7 issue 3).
    expect(screen.queryAllByRole('link', { name: 'Attendees' })).toHaveLength(2);

    act(() => {
      configSubscriptions.get('features')({ attendeeDirectory: false });
    });
    expect(
      screen.getByRole('heading', { name: 'This event doesn’t have an attendee directory' }),
    ).toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Attendees' })).toHaveLength(0);
  });

  it('?preview=1 alone (signed out) does not select the draft read source', async () => {
    render(
      <MemoryRouter
        initialEntries={['/?preview=1']}
      >
        <App />
      </MemoryRouter>,
    );
    // Signed-out is the default auth state from the mock — no admin probe
    // resolves true, so App must not have asked for drafts.
    for (const [name, { readSource }] of contentSubscriptions.entries()) {
      // speakers_public has no draft revision (ADR 0001, decision 8), so it stays on
      // the published subscription in every mode.
      if (name === 'speakers_public') continue;
      expect(readSource).toBe('published');
    }
  });

  it('signing out with ?preview=1 still in the URL immediately discards draft overlays and re-subscribes to published', async () => {
    render(
      <MemoryRouter
        initialEntries={['/?preview=1']}
      >
        <App />
      </MemoryRouter>,
    );

    // Sign in as an admin: the isAdmin probe (mocked to succeed) loads and
    // resolves asynchronously inside AuthProvider's effect.
    await act(async () => {
      authStateCallback({ uid: 'admin-1' });
    });
    await waitFor(() => {
      for (const [name, { readSource }] of contentSubscriptions.entries()) {
        // speakers_public has no draft revision (ADR 0001, decision 8), so it stays on
        // the published subscription in every mode.
        if (name === 'speakers_public') continue;
        expect(readSource).toBe('draft');
      }
    });
    // Push a draft-only headline through the live draft overlay.
    act(() => {
      contentSubscriptions.get('cmsContent').onNext([
        {
          id: 'hero__title',
          section: 'hero',
          field: 'title',
          blockType: 'text',
          value: 'Draft-only headline',
          visible: true,
          order: 0,
        },
      ]);
    });
    // The stored hero title is the home page's own <h1> (design brief §2.1).
    expect(
      screen.getByRole('heading', { level: 1, name: 'Draft-only headline' }),
    ).toBeInTheDocument();

    // Sign out — ?preview=1 is still in the URL, but authorization is gone.
    await act(async () => {
      authStateCallback(null);
      await Promise.resolve();
    });

    // App must have re-subscribed to published, discarding the draft
    // overlay: the draft-only headline is gone from the rendered output,
    // and any new subscription for the collection asks for 'published'.
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Draft-only headline' }),
    ).toBeNull();
    for (const [name, { readSource }] of contentSubscriptions.entries()) {
      // speakers_public has no draft revision (ADR 0001, decision 8), so it stays on
      // the published subscription in every mode.
      if (name === 'speakers_public') continue;
      expect(readSource).toBe('published');
    }
    // The snapshot's real hero title is back (overlay reset to null on
    // resubscribe, so the committed snapshot stands until a fresh published
    // result arrives).
    expect(
      screen.getByRole('heading', { level: 1, name: siteContent.hero__title.value }),
    ).toBeInTheDocument();
  });

  it('a signed-in admin can still use ?preview=1 to see draft content', async () => {
    render(
      <MemoryRouter
        initialEntries={['/?preview=1']}
      >
        <App />
      </MemoryRouter>,
    );
    await act(async () => {
      authStateCallback({ uid: 'admin-1' });
      await Promise.resolve();
      await Promise.resolve();
    });
    for (const [name, { readSource }] of contentSubscriptions.entries()) {
      // speakers_public has no draft revision (ADR 0001, decision 8), so it stays on
      // the published subscription in every mode.
      if (name === 'speakers_public') continue;
      expect(readSource).toBe('draft');
    }
    act(() => {
      contentSubscriptions.get('cmsContent').onNext([
        {
          id: 'hero__title',
          section: 'hero',
          field: 'title',
          blockType: 'text',
          value: 'Draft-only headline',
          visible: true,
          order: 0,
        },
      ]);
    });
    expect(
      screen.getByRole('heading', { level: 1, name: 'Draft-only headline' }),
    ).toBeInTheDocument();
  });
});

describe('direct entry while the preset remaps load', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  afterEach(() => {
    delayedRemaps = undefined;
    history.replaceState(null, '', '/');
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(['/', '/events/workshop/'])('keeps the update readable under %s and applies the complete live style', async (base) => {
    const remaps = Promise.withResolvers();
    delayedRemaps = remaps.promise;
    vi.stubEnv('BASE_URL', base);
    history.replaceState(null, '', `${base}updates/arrival`);
    render(<EventRouter><App /></EventRouter>);
    act(() => {
      configSubscriptions.get('theme')({ preset: 'zine' });
      contentSubscriptions.get('cmsUpdates').onNext([{ id: 'arrival', title: 'Workshop arrival', visible: true }]);
    });

    const heading = await screen.findByRole('heading', { level: 1, name: 'Workshop arrival' });
    const root = document.documentElement;
    const runtimeStyle = document.getElementById('event-theme-runtime');
    expect(root.dataset.theme).toBe(snapshotTheme.preset);
    expect(runtimeStyle.textContent).toBe('');
    expect(screen.getByRole('link', { name: /Back to updates/ })).toHaveAttribute('href', `${base}updates`);

    await act(async () => {
      delayedRemaps = undefined;
      remaps.resolve();
    });
    await waitFor(() => expect(root.dataset.theme).toBe('zine'));
    expect(runtimeStyle.textContent).toContain('--callout-angle: -2.5deg;');
    expect(heading).toBeInTheDocument();
  });

  it('holds the Admin route until the remaps load', async () => {
    const remaps = Promise.withResolvers();
    delayedRemaps = remaps.promise;
    renderAt('/admin/branding');
    expect(screen.getByText('Loading admin…')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: /sign in/i })).not.toBeInTheDocument();

    await act(async () => {
      delayedRemaps = undefined;
      remaps.resolve();
    });
    expect(await screen.findByRole('heading', { level: 1, name: /sign in/i })).toBeInTheDocument();
  });
});

// The section edit links (issue #198) through the real providers: the link
// reads the same admin probe the admin gate does, so the whole app decides
// who sees it, not a stubbed context.
describe('section edit links on the public site', () => {
  const home = pagesData.find((page) => page.id === 'home');
  const details = home.sections.find((section) => section.id === 'details');

  it('shows none to a signed-out reader', () => {
    renderAt('/');
    expect(screen.getByRole('heading', { name: details.label })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Edit section/ })).toBeNull();
  });

  it('shows a signed-in admin one link per section, each to that section’s editor', async () => {
    renderAt('/');
    await act(async () => {
      authStateCallback({ uid: 'admin-1' });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      await screen.findByRole('link', { name: `Edit section: ${details.label}` }),
    ).toHaveAttribute('href', '/admin/pages/home?section=details');
    // Never more links than the page has sections.
    expect(screen.getAllByRole('link', { name: /^Edit section/ }).length).toBeLessThanOrEqual(
      home.sections.length,
    );
  });

  it('shows none to a signed-in account the admin probe refuses', async () => {
    adminProbeShouldSucceed = false;
    renderAt('/');
    await act(async () => {
      authStateCallback({ uid: 'reader-1' });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: details.label })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Edit section/ })).toBeNull();
  });
});

// Issue 1017: a sign-out reloads the page, so the next account starts with
// an empty Firestore cache. Until the reload replaces the document, the
// signed-out page must read only public queries and show none of the
// account's rows.
describe('sign-out before the reload', () => {
  // Collections whose reads depend on the reader's account or grants.
  const GATED = /^(users|schedule_shares|social_posts|social_reports|session_materials_public|sessionBookmarks|admin_logs|feedback|change_requests|session_pitches|ticket_answers|cms\w*_drafts)(\/|$)/;

  it('reads no attendee- or grant-gated query and shows none of the signed-out account’s rows', async () => {
    renderAt('/attendees');
    act(() => {
      contentSubscriptions.get('cmsPages').onNext([
        { id: 'home', label: 'Home', path: '/', order: 0, visible: true, systemPage: true, sections: [] },
        { id: 'attendees', label: 'Attendees', path: '/attendees', order: 1, visible: true, systemPage: true, sections: [] },
      ]);
      configSubscriptions.get('features')({ attendeeDirectory: true, publicAttendeeProfiles: true, liveUpdates: true });
    });
    adminProbeShouldSucceed = false;
    await act(async () => {
      authStateCallback({ uid: 'ada', email: 'ada@example.test', emailVerified: true });
      await Promise.resolve();
    });
    await waitFor(() => expect(profileSubscriptions.has('ada')).toBe(true));
    act(() => profileSubscriptions.get('ada')({ uid: 'ada', registrationStatus: 'approved', approvalSource: 'admin' }));
    // The page is a lazy route: wait for its full directory query.
    await waitFor(() => expect(directoryCalls.some((call) => call.options.includeAttendeesOnly)).toBe(true));
    const full = directoryCalls.filter((call) => call.options.includeAttendeesOnly).at(-1);
    act(() => full.onNext([{ id: 'cy', displayName: 'Cy Attendees Only', profileVisibility: 'attendees_only' }]));
    expect(await screen.findByText('Cy Attendees Only')).toBeInTheDocument();

    const since = {
      collection: vi.mocked(collection).mock.calls.length,
      doc: vi.mocked(doc).mock.calls.length,
      where: vi.mocked(where).mock.calls.length,
      directory: directoryCalls.length,
    };
    await act(async () => {
      authStateCallback(null);
      await Promise.resolve();
    });

    expect(reloadPage).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Cy Attendees Only')).not.toBeInTheDocument();
    expect(profileSubscriptions.size).toBe(0);
    const paths = [
      ...vi.mocked(collection).mock.calls.slice(since.collection),
      ...vi.mocked(doc).mock.calls.slice(since.doc),
    ].map(([, ...path]) => path.join('/'));
    expect(paths.filter((path) => GATED.test(path))).toEqual([]);
    // Live updates are read signed out only for everyone.
    for (const [field, , value] of vi.mocked(where).mock.calls.slice(since.where)) {
      if (field === 'audience') expect(value).toEqual(['everyone']);
    }
    for (const call of directoryCalls.slice(since.directory)) {
      expect(call.options.includeAttendeesOnly).toBe(false);
    }
  });
});

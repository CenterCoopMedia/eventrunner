import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChunkReload } from './chunkReload.js';

vi.unmock('./firebaseLoader.js');
vi.unmock('./firebaseSettings.js');

let imported;
let appChecks;

beforeEach(() => {
  vi.resetModules();
  imported = 0;
  appChecks = 0;
  history.replaceState(null, '', '/');
  localStorage.clear();
  vi.stubGlobal('requestAnimationFrame', (callback) => { callback(0); return 0; });
  vi.doMock('../firebase.js', () => {
    imported += 1;
    return { auth: {}, db: {}, startAppCheck: () => { appChecks += 1; }, appCheckHeaders: async () => ({ 'X-Firebase-AppCheck': 'test-attestation' }) };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
  history.replaceState(null, '', '/');
});

describe('Firebase startup', () => {
  it('waits for a code-split page to commit, then opens without a hero', async () => {
    const { createElement, Suspense, act } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { routePage } = await import('./routePage.jsx');
    const { firebaseReady, isFirebaseLoading, loadFirebase } = await import('./firebaseLoader.js');
    let arrive;
    const page = routePage(() => new Promise((resolve) => { arrive = resolve; }));
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(Suspense, { fallback: null }, createElement(page.Component))));
    const ready = firebaseReady();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(isFirebaseLoading()).toBe(false);
    await act(async () => arrive({ default: () => createElement('p', null, 'Schedule') }));
    await ready;
    expect(imported).toBe(1);
    expect(loadFirebase()).toBe(loadFirebase());
    act(() => root.unmount());
  });

  it('opens at once for a page held for its live documents, with no App Check', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const { firebaseReady, startFirebaseNow } = await import('./firebaseLoader.js');
    const waiting = firebaseReady();
    startFirebaseNow();
    await waiting;
    expect([imported, appChecks]).toEqual([1, 0]);

    vi.resetModules();
    const again = await import('./firebaseLoader.js');
    again.startFirebaseNow();
    await again.firebaseReady();
    expect(appChecks).toBe(0);
  });

  it('waits for the shown page to paint before it opens', async () => {
    const frames = [];
    vi.stubGlobal('requestAnimationFrame', (callback) => { frames.push(callback); return frames.length; });
    const { firebaseReady, isFirebaseLoading } = await import('./firebaseLoader.js');
    const ready = firebaseReady();
    expect(frames).toHaveLength(1);
    frames.shift()(0);
    expect(isFirebaseLoading()).toBe(false);
    frames.shift()(16);
    await ready;
    expect(imported).toBe(1);
  });

  it('opens when a code-split page fails to load', async () => {
    const { Component, createElement, Suspense, act } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { routePage } = await import('./routePage.jsx');
    const { firebaseReady } = await import('./firebaseLoader.js');
    class Boundary extends Component {
      static getDerivedStateFromError() { return { failed: true }; }
      state = { failed: false };
      render() { return this.state.failed ? null : this.props.children; }
    }
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = routePage(() => Promise.reject(new Error('offline')));
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(Boundary, null,
      createElement(Suspense, { fallback: null }, createElement(page.Component)))));
    await firebaseReady();
    expect(imported).toBe(1);
    act(() => root.unmount());
  });

  describe('a loading hero image', () => {
    afterEach(() => { document.body.replaceChildren(); });

    function hero({ loading, visible = true } = {}) {
      const img = document.createElement('img');
      img.setAttribute('fetchpriority', 'high');
      if (loading) img.loading = loading;
      Object.defineProperty(img, 'complete', { configurable: true, value: false });
      img.checkVisibility = () => visible;
      document.body.append(img);
      return img;
    }
    async function settle() { for (let i = 0; i < 5; i += 1) await Promise.resolve(); }

    it.each(['load', 'error'])('holds the SDK until the hero fires %s, with no timer', async (event) => {
      const img = hero();
      const { firebaseReady } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      await settle();
      expect(imported).toBe(0);
      img.dispatchEvent(new Event(event));
      await ready;
      expect(imported).toBe(1);
    });

    it('waits for a hero whose source is not set yet', async () => {
      const img = document.createElement('img');
      img.setAttribute('fetchpriority', 'high');
      img.checkVisibility = () => true;
      document.body.append(img);
      expect(img.complete).toBe(true);
      const { firebaseReady, isFirebaseLoading } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      await settle();
      expect(isFirebaseLoading()).toBe(false);
      img.setAttribute('src', 'https://storage.example.test/hero.webp');
      img.dispatchEvent(new Event('load'));
      await ready;
      expect(imported).toBe(1);
    });

    it('waits for every high-priority image', async () => {
      const first = hero();
      const second = hero();
      const { firebaseReady } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      first.dispatchEvent(new Event('load'));
      await settle();
      expect(imported).toBe(0);
      second.dispatchEvent(new Event('error'));
      await ready;
      expect(imported).toBe(1);
    });

    it('releases the wait when the hero is removed before it settles', async () => {
      const img = hero();
      const { firebaseReady } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      await settle();
      expect(imported).toBe(0);
      img.replaceWith(document.createElement('img'));
      await ready;
      expect(imported).toBe(1);
    });

    it('waits for a loading hero that replaces the first one', async () => {
      const first = hero();
      const { firebaseReady } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      const next = hero();
      first.remove();
      await settle();
      expect(imported).toBe(0);
      next.dispatchEvent(new Event('load'));
      await ready;
      expect(imported).toBe(1);
    });

    it('holds the App Check request headers until the hero settles', async () => {
      vi.stubEnv('VITE_FIREBASE_APP_CHECK_SITE_KEY', 'public-site-key');
      const img = hero();
      const { appCheckHeaders } = await import('./firebaseLoader.js');
      const headers = appCheckHeaders();
      await settle();
      expect(imported).toBe(0);
      img.dispatchEvent(new Event('load'));
      await expect(headers).resolves.toEqual({ 'X-Firebase-AppCheck': 'test-attestation' });
      expect(imported).toBe(1);
    });

    it('does not wait for a lazy hero, one in a hidden parent, or one below the first screen', async () => {
      hero({ loading: 'lazy' });
      hero({ visible: false });
      // A list's first photo can sit far down the page (#1938).
      hero().getBoundingClientRect = () => ({ top: window.innerHeight + 400 });
      const { firebaseReady } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      await ready;
      expect(imported).toBe(1);
    });

    it('attaches subscribers when another caller starts the SDK under a stalled hero', async () => {
      hero();
      const { loadFirebase, subscribeToFirebase } = await import('./firebaseLoader.js');
      const attach = vi.fn();
      subscribeToFirebase(attach);
      await settle();
      expect(attach).not.toHaveBeenCalled();
      await loadFirebase();
      await settle();
      expect(attach).toHaveBeenCalledTimes(1);
      expect(imported).toBe(1);
    });

    it('does not wait when the SDK started before startup was asked for', async () => {
      hero();
      const { firebaseReady, loadFirebase } = await import('./firebaseLoader.js');
      await loadFirebase();
      await firebaseReady();
    });

    it.each([
      ['scroll', () => window.dispatchEvent(new Event('scroll'))],
      ['pointerdown', () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))],
      ['keydown', () => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }))],
    ])('starts live updates on the first %s under a stalled hero', async (_, interact) => {
      hero();
      const { firebaseReady, subscribeToFirebase } = await import('./firebaseLoader.js');
      const attach = vi.fn();
      subscribeToFirebase(attach);
      await settle();
      expect(imported).toBe(0);
      interact();
      await firebaseReady();
      await settle();
      expect(attach).toHaveBeenCalledTimes(1);
    });

    it('releases once and stops listening after it settles', async () => {
      const img = hero();
      const removed = vi.spyOn(window, 'removeEventListener');
      const { firebaseReady } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      img.dispatchEvent(new Event('load'));
      await ready;
      window.dispatchEvent(new Event('scroll'));
      img.dispatchEvent(new Event('error'));
      await settle();
      expect(imported).toBe(1);
      expect(removed.mock.calls.map(([type]) => type).sort()).toEqual(['keydown', 'pointerdown', 'scroll']);
    });

    it('waits for the hero when storage is refused', async () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused'); });
      const img = hero();
      const { firebaseReady } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      await settle();
      expect(imported).toBe(0);
      img.dispatchEvent(new Event('load'));
      await ready;
      expect(imported).toBe(1);
    });

    it('does not wait on a signed-in route', async () => {
      hero();
      history.replaceState(null, '', '/profile');
      const { firebaseReady } = await import('./firebaseLoader.js');
      await firebaseReady();
      expect(imported).toBe(1);
    });
  });

  it.each(['/admin', '/profile', '/dashboard', '/tickets/mine', '/signin'])('loads immediately on %s', async (path) => {
    history.replaceState(null, '', path);
    const { firebaseReady } = await import('./firebaseLoader.js');
    await firebaseReady();
    expect(imported).toBe(1);
  });

  it('uses a non-authoritative signed-in hint and clears it on sign-out', async () => {
    const { firebaseReady, rememberSignedIn } = await import('./firebaseLoader.js');
    rememberSignedIn(true);
    await firebaseReady();
    rememberSignedIn(false);
    expect(localStorage.getItem('eventrunner:signed-in')).toBeNull();
  });

  it('does not attach an obsolete subscription after the SDK arrives', async () => {
    const { subscribeToFirebase, firebaseReady } = await import('./firebaseLoader.js');
    const attach = vi.fn();
    const stop = subscribeToFirebase(attach);
    stop();
    await firebaseReady();
    expect(attach).not.toHaveBeenCalled();
  });

  it('attaches once and detaches the live listener on cleanup', async () => {
    const { subscribeToFirebase, firebaseReady } = await import('./firebaseLoader.js');
    const detach = vi.fn();
    const attach = vi.fn(() => detach);
    const stop = subscribeToFirebase(attach);
    await firebaseReady();
    expect(attach).toHaveBeenCalledTimes(1);
    stop();
    expect(detach).toHaveBeenCalledTimes(1);
  });

  it('reports an SDK failure without reloading a snapshot reader', async () => {
    const error = new Error('Failed to fetch dynamically imported module');
    vi.doMock('../firebase.js', () => { throw error; });
    const { firebaseReady, isFirebaseLoading, subscribeToFirebase } = await import('./firebaseLoader.js');
    const reload = vi.fn();
    const remove = installChunkReload(window, { reload, isPrefetching: isFirebaseLoading });
    const onError = vi.fn();
    const attach = vi.fn();
    subscribeToFirebase(attach, onError);
    await Promise.resolve();
    expect(isFirebaseLoading()).toBe(true);
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    const failure = await firebaseReady().catch((error) => error);
    expect(failure.cause || failure).toBe(error);
    await Promise.resolve();
    expect(onError).toHaveBeenCalledWith(failure);
    expect(attach).not.toHaveBeenCalled();
    expect(isFirebaseLoading()).toBe(false);
    remove();
  });

  it('waits for the configured attestation before returning protected request headers', async () => {
    vi.stubEnv('VITE_FIREBASE_APP_CHECK_SITE_KEY', 'public-site-key');
    const { appCheckHeaders } = await import('./firebaseLoader.js');
    const headers = appCheckHeaders();
    await expect(headers).resolves.toEqual({ 'X-Firebase-AppCheck': 'test-attestation' });
    expect(imported).toBe(1);
  });

  it('starts App Check with the SDK on a signed-in route, and not for an anonymous public page', async () => {
    vi.stubEnv('VITE_FIREBASE_APP_CHECK_SITE_KEY', 'public-site-key');
    const { firebaseReady } = await import('./firebaseLoader.js');
    await firebaseReady();
    await Promise.resolve();
    expect(imported).toBe(1);
    expect(appChecks).toBe(0);

    vi.resetModules();
    history.replaceState(null, '', '/profile');
    const signedIn = await import('./firebaseLoader.js');
    await signedIn.firebaseReady();
    await Promise.resolve();
    expect(appChecks).toBe(1);
  });

  it('starts App Check from a sign-in form before the first attested request', async () => {
    vi.stubEnv('VITE_FIREBASE_APP_CHECK_SITE_KEY', 'public-site-key');
    const { prepareAppCheck } = await import('./firebaseLoader.js');
    prepareAppCheck();
    await vi.waitFor(() => expect(appChecks).toBe(1));
  });

  it('needs no SDK when App Check is not configured', async () => {
    const { appCheckHeaders } = await import('./firebaseLoader.js');
    await expect(appCheckHeaders()).resolves.toEqual({});
    expect(imported).toBe(0);
  });

  it('keeps the unattested fallback when the configured SDK cannot load', async () => {
    vi.stubEnv('VITE_FIREBASE_APP_CHECK_SITE_KEY', 'public-site-key');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.doMock('../firebase.js', () => { throw new Error('SDK unavailable'); });
    const { appCheckHeaders } = await import('./firebaseLoader.js');
    const headers = appCheckHeaders();
    await expect(headers).resolves.toEqual({});
    expect(warn).toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChunkReload } from './chunkReload.js';

vi.unmock('./firebaseLoader.js');
vi.unmock('./firebaseSettings.js');

let frames;
let imported;

beforeEach(() => {
  vi.resetModules();
  frames = [];
  imported = 0;
  history.replaceState(null, '', '/');
  localStorage.clear();
  vi.stubGlobal('requestAnimationFrame', (callback) => { frames.push(callback); return frames.length; });
  vi.doMock('../firebase.js', () => {
    imported += 1;
    return { auth: {}, db: {}, appCheckHeaders: async () => ({ 'X-Firebase-AppCheck': 'test-attestation' }) };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
  history.replaceState(null, '', '/');
});

function paint() { frames.shift()(0); frames.shift()(16); }

describe('Firebase startup', () => {
  it('starts after a painted frame without advancing a timer and shares one load', async () => {
    const { firebaseReady, loadFirebase } = await import('./firebaseLoader.js');
    const ready = firebaseReady();
    expect(imported).toBe(0);
    frames.shift()(0);
    expect(imported).toBe(0);
    frames.shift()(16);
    await ready;
    expect(imported).toBe(1);
    expect(loadFirebase()).toBe(loadFirebase());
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
      paint();
      await settle();
      expect(imported).toBe(0);
      img.dispatchEvent(new Event(event));
      await ready;
      expect(imported).toBe(1);
    });

    it('waits for every high-priority image', async () => {
      const first = hero();
      const second = hero();
      const { firebaseReady } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      paint();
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
      paint();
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
      paint();
      const next = hero();
      first.remove();
      await settle();
      expect(imported).toBe(0);
      next.dispatchEvent(new Event('load'));
      await ready;
      expect(imported).toBe(1);
    });

    it('does not wait for a lazy hero or one in a hidden parent', async () => {
      hero({ loading: 'lazy' });
      hero({ visible: false });
      const { firebaseReady } = await import('./firebaseLoader.js');
      const ready = firebaseReady();
      paint();
      await ready;
      expect(imported).toBe(1);
    });

    it('attaches subscribers when another caller starts the SDK under a stalled hero', async () => {
      hero();
      const { loadFirebase, subscribeToFirebase } = await import('./firebaseLoader.js');
      const attach = vi.fn();
      subscribeToFirebase(attach);
      paint();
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
      expect(frames).toHaveLength(0);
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
      paint();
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
      paint();
      img.dispatchEvent(new Event('load'));
      await ready;
      window.dispatchEvent(new Event('scroll'));
      img.dispatchEvent(new Event('error'));
      await settle();
      expect(imported).toBe(1);
      expect(removed.mock.calls.map(([type]) => type).sort()).toEqual(['keydown', 'pointerdown', 'scroll']);
    });

    it('does not wait on a signed-in route', async () => {
      hero();
      history.replaceState(null, '', '/profile');
      const { firebaseReady } = await import('./firebaseLoader.js');
      await firebaseReady();
      expect(frames).toHaveLength(0);
      expect(imported).toBe(1);
    });
  });

  it.each(['/admin', '/profile', '/dashboard', '/tickets/mine', '/signin'])('loads immediately on %s', async (path) => {
    history.replaceState(null, '', path);
    const { firebaseReady } = await import('./firebaseLoader.js');
    await firebaseReady();
    expect(frames).toHaveLength(0);
    expect(imported).toBe(1);
  });

  it('uses a non-authoritative signed-in hint and clears it on sign-out', async () => {
    const { firebaseReady, rememberSignedIn } = await import('./firebaseLoader.js');
    rememberSignedIn(true);
    await firebaseReady();
    expect(frames).toHaveLength(0);
    rememberSignedIn(false);
    expect(localStorage.getItem('eventrunner:signed-in')).toBeNull();
  });

  it('takes the after-paint path when storage is refused', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused'); });
    const { firebaseReady } = await import('./firebaseLoader.js');
    const ready = firebaseReady();
    expect(frames).toHaveLength(1);
    paint();
    await ready;
  });

  it('does not attach an obsolete subscription after the SDK arrives', async () => {
    const { subscribeToFirebase, firebaseReady } = await import('./firebaseLoader.js');
    const attach = vi.fn();
    const stop = subscribeToFirebase(attach);
    stop();
    paint();
    await firebaseReady();
    expect(attach).not.toHaveBeenCalled();
  });

  it('attaches once and detaches the live listener on cleanup', async () => {
    const { subscribeToFirebase, firebaseReady } = await import('./firebaseLoader.js');
    const detach = vi.fn();
    const attach = vi.fn(() => detach);
    const stop = subscribeToFirebase(attach);
    paint();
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
    paint();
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
    await expect(appCheckHeaders()).resolves.toEqual({ 'X-Firebase-AppCheck': 'test-attestation' });
    expect(imported).toBe(1);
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
    await expect(appCheckHeaders()).resolves.toEqual({});
    expect(warn).toHaveBeenCalled();
  });
});

// The Firebase App Check library itself, with the reCAPTCHA scripts and the
// token exchange as the only stand-ins: what a lost script does to a request.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp } from 'firebase/app';
import { getToken, initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';

let app;
let appCheck;
const scripts = () => [...document.querySelectorAll('script[src*="/recaptcha/"]')];
const settled = async (promise) => {
  let state = 'waiting';
  promise.then(() => { state = 'token'; }, () => { state = 'failed'; });
  await vi.advanceTimersByTimeAsync(0);
  return () => state;
};

/** The first script arrives: it defines `ready` and adds the second one. */
function firstArrives(script = scripts().at(-1)) {
  const waiting = [];
  globalThis.grecaptcha = { enterprise: { ready: (run) => waiting.push(run) } };
  const second = document.createElement('script');
  second.src = 'https://www.gstatic.com/recaptcha/releases/fixture/recaptcha__en.js';
  document.head.append(second);
  script.onload();
  return { second, arrives() {
    globalThis.grecaptcha.enterprise = {
      ready: (run) => run(),
      render: (_box, { callback }) => { globalThis.__verified = callback; return 1; },
      execute: async () => { globalThis.__verified(); return 'fixture-answer'; },
    };
    waiting.forEach((run) => run());
  } };
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('indexedDB', undefined);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ token: 'fixture-token', ttl: '3600s' }))));
  const { recaptchaProvider } = await import('./appCheckProvider.js');
  app = initializeApp({ apiKey: 'fixture', appId: 'fixture', projectId: 'fixture' }, `app-${Math.random()}`);
  appCheck = initializeAppCheck(app, { provider: recaptchaProvider(ReCaptchaEnterpriseProvider, 'fixture-key'), isTokenAutoRefreshEnabled: false });
});

afterEach(async () => {
  await deleteApp(app);
  scripts().forEach((script) => script.remove());
  delete globalThis.grecaptcha;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('App Check with a lost reCAPTCHA script', () => {
  it('starts the script at once, and gives a token when it arrives', async () => {
    expect(scripts()).toHaveLength(1);
    const answer = getToken(appCheck);
    firstArrives().arrives();
    await expect(answer).resolves.toEqual({ token: 'fixture-token' });
    expect(scripts()).toHaveLength(2);
  });

  it('ends the request when the script is lost, and loads it again for the next one', async () => {
    const lost = await settled(getToken(appCheck));
    scripts()[0].dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(0);
    expect(lost()).toBe('failed');
    expect(fetch).not.toHaveBeenCalled();
    expect(scripts()).toHaveLength(0);

    const next = getToken(appCheck);
    await vi.advanceTimersByTimeAsync(0);
    expect(scripts()).toHaveLength(1);
    firstArrives().arrives();
    await expect(next).resolves.toEqual({ token: 'fixture-token' });
  });

  it('does the same when only the second script is lost', async () => {
    const lost = await settled(getToken(appCheck));
    firstArrives().second.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(0);
    expect(lost()).toBe('failed');
    const next = getToken(appCheck);
    await vi.advanceTimersByTimeAsync(0);
    firstArrives().arrives();
    await expect(next).resolves.toEqual({ token: 'fixture-token' });
  });

  it('ends the request after ten seconds on a network that never answers', async () => {
    const stalled = await settled(getToken(appCheck));
    await vi.advanceTimersByTimeAsync(9_900);
    expect(stalled()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(200);
    expect(stalled()).toBe('failed');
  });

  it('lets a slow script go on, holds no later request for it, and uses it when it arrives', async () => {
    const first = await settled(getToken(appCheck));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(first()).toBe('failed');
    const second = await settled(getToken(appCheck));
    await vi.advanceTimersByTimeAsync(0);
    expect(second()).toBe('failed');
    expect(scripts()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(10_000);
    firstArrives().arrives();
    await expect(getToken(appCheck)).resolves.toEqual({ token: 'fixture-token' });
    // The one download and the script that it adds.
    expect(scripts()).toHaveLength(2);
  });

  it('keeps a token that comes after the limit for the next request', async () => {
    firstArrives().arrives();
    const answer = () => new Response(JSON.stringify({ token: 'fixture-token', ttl: '3600s' }));
    fetch.mockImplementation(() => new Promise((resolve) => { setTimeout(() => resolve(answer()), 12_000); }));
    const first = await settled(getToken(appCheck));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(first()).toBe('failed');
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(getToken(appCheck)).resolves.toEqual({ token: 'fixture-token' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('is not disturbed by another script that fails', async () => {
    const waiting = await settled(getToken(appCheck));
    const other = document.head.appendChild(document.createElement('script'));
    other.src = 'https://example.org/other.js';
    other.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting()).toBe('waiting');
    other.remove();
  });
});

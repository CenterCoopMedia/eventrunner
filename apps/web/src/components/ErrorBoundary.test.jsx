// A stale entry bundle asking for a replaced admin chunk must not blank the
// page: one automatic reload, then a retry panel (App.jsx lazy boundary).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { Suspense, lazy, useEffect, useState } from 'react';
import ErrorBoundary, { AsyncChunkRecovery } from './ErrorBoundary.jsx';
import { lazyPage } from '../lib/routePage.jsx';
import { resetErrorReportingStateForTest } from '../lib/clientErrorReport.js';
import {
  RELOAD_FLAG,
  installChunkReload,
  isChunkLoadError,
  reloadOnce,
} from '../lib/chunkReload.js';

function Boom({ error }) {
  throw error;
}

const safariMissingLazyModuleMessage = "undefined is not an object (evaluating 'e._result.default')";
const chromeDefaultPropertyMessage = "Cannot read properties of undefined (reading 'default')";

const firefoxMissingLazyModuleMessage = 'can\'t access property "default", e is undefined';

// A React.lazy whose module read throws `message`, as a stale build's absent
// module does in each browser: the boundary sees React's own Lazy frame
// under Suspense.
function LazyMissingModule({ message }) {
  const Missing = lazy(() => Promise.resolve({ get default() { throw new TypeError(message); } }));
  return <Suspense fallback={<p>Loading</p>}><Missing /></Suspense>;
}

function renderBoundary(children, props = {}) {
  return render(<MemoryRouter><ErrorBoundary {...props}>{children}</ErrorBoundary></MemoryRouter>);
}

function captureReports() {
  resetErrorReportingStateForTest();
  vi.stubEnv('VITE_ENABLE_CLIENT_ERROR_REPORTING', 'true');
  vi.stubEnv('VITE_FUNCTIONS_ORIGIN', 'https://telemetry.example.test');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const isShellRequest = (url) => String(url).endsWith('/app-shell.html');

// The running document names `current` in its entry link; the no-store
// network shell names `build.served`. Other requests go to `fetch` and
// resolve to undefined, as captureReports leaves them.
function serveBuild({ current = 'index-old.js', served = 'index-new.js', fetch = vi.fn() } = {}) {
  const entry = document.createElement('link');
  entry.setAttribute('data-app-entry', '');
  entry.href = `/assets/${current}`;
  document.head.append(entry);
  const build = { served };
  const shell = vi.fn(async () => ({
    ok: true,
    text: async () => `<link data-app-entry href="/assets/${build.served}">`,
  }));
  fetch.mockImplementation(async (url, init) => (isShellRequest(url) ? shell(url, init) : undefined));
  vi.stubGlobal('fetch', fetch);
  return { entry, shell, build };
}

const reportsSent = (fetch) => fetch.mock.calls.filter(([url]) => !isShellRequest(url));

// The shell stub resolves in microtasks, so one macrotask turn lets every
// started recovery finish.
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

let consoleError;

beforeEach(() => {
  sessionStorage.clear();
  // React logs every error a boundary catches; the test asserts on the
  // rendered fallback instead, so the noise is not useful here.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.head.querySelectorAll('link[data-app-entry]').forEach((link) => link.remove());
});

describe('isChunkLoadError', () => {
  it('recognizes the browsers wordings for a missing module', () => {
    expect(isChunkLoadError(new Error('Failed to fetch dynamically imported module: /assets/admin-a1b2.js'))).toBe(true);
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 42 failed.'))).toBe(true);
    expect(isChunkLoadError(Object.assign(new Error('nope'), { name: 'ChunkLoadError' }))).toBe(true);
  });

  it('does not claim an ordinary application error', () => {
    expect(isChunkLoadError(new Error('permission-denied'))).toBe(false);
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'title')"))).toBe(false);
    expect(isChunkLoadError(new TypeError("undefined is not an object (evaluating 'event.default')"))).toBe(false);
    expect(isChunkLoadError(new TypeError(chromeDefaultPropertyMessage))).toBe(false);
    expect(isChunkLoadError(new Error(safariMissingLazyModuleMessage))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  it('recognizes the React-specific Safari missing-module signal', () => {
    expect(isChunkLoadError(new TypeError(safariMissingLazyModuleMessage))).toBe(true);
  });
});

describe('reloadOnce', () => {
  it('reloads once and then refuses, so a broken deploy cannot loop', () => {
    const reload = vi.fn();
    expect(reloadOnce({ storage: sessionStorage, reload })).toBe(true);
    expect(reloadOnce({ storage: sessionStorage, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('1');
  });

  it('refuses when there is nowhere to record the attempt', () => {
    const reload = vi.fn();
    expect(reloadOnce({ storage: null, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

});

describe('installChunkReload', () => {
  it('starts one reload per build and leaves every preload error to reject its import', async () => {
    const { entry, shell } = serveBuild();
    const target = new EventTarget();
    const reload = vi.fn();
    const remove = installChunkReload(target, { reload });

    const first = new Event('vite:preloadError', { cancelable: true });
    first.payload = new TypeError('Importing a module script failed.');
    target.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(false);

    const second = new Event('vite:preloadError', { cancelable: true });
    second.payload = first.payload;
    target.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);

    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-new.js');

    // The reload loads the served entry.
    entry.href = '/assets/index-new.js';
    const third = new Event('vite:preloadError', { cancelable: true });
    third.payload = first.payload;
    target.dispatchEvent(third);
    await vi.waitFor(() => expect(shell).toHaveBeenCalledTimes(2));
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
    remove();
  });
});

describe('reload budgets across documents', () => {
  // Each import stands for a new document in one tab.
  const loadPage = async () => { vi.resetModules(); return import('../lib/chunkReload.js'); };
  const failure = new TypeError('Importing a module script failed.');

  it('keeps the reload for a later deploy after a same-entry answer', async () => {
    const { build } = serveBuild({ current: 'index-old.js', served: 'index-old.js' });
    const reload = vi.fn();
    const page = await loadPage();
    expect(await page.recoverChunk({ reload })).toBe(false);
    expect(page.chunkRecoveryFailureMessage(failure)).toBeNull();
    build.served = 'index-new.js';
    expect(await page.recoverChunk({ reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-new.js');
  });

  it('reports a second same-entry answer and never reloads for it', async () => {
    serveBuild({ current: 'index-old.js', served: 'index-old.js' });
    const reload = vi.fn();
    const first = await loadPage();
    expect(await first.recoverChunk({ reload })).toBe(false);
    expect(first.chunkRecoveryFailureMessage(failure)).toBeNull();
    const second = await loadPage();
    expect(await second.recoverChunk({ reload })).toBe(false);
    expect(second.chunkRecoveryFailureMessage(failure)).toBe(
      'A page file still failed to load. File unknown. Build index-old.js.',
    );
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBeNull();
  });

  it('counts failures that share one shell answer once and reads the shell again later', async () => {
    const { shell } = serveBuild({ current: 'index-old.js', served: 'index-old.js' });
    const page = await loadPage();
    expect(await Promise.all([page.recoverChunk(), page.recoverChunk()])).toEqual([false, false]);
    expect(shell).toHaveBeenCalledTimes(1);
    expect(page.chunkRecoveryFailureMessage(failure)).toBeNull();
    expect(await page.recoverChunk()).toBe(false);
    expect(shell).toHaveBeenCalledTimes(2);
    expect(page.chunkRecoveryFailureMessage(failure)).toBe(
      'A page file still failed to load. File unknown. Build index-old.js.',
    );
  });

  it('records and reports nothing when the shell does not answer', async () => {
    const { shell } = serveBuild({ current: 'index-old.js', served: 'index-old.js' });
    const page = await loadPage();
    expect(await page.recoverChunk()).toBe(false);
    shell.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await page.recoverChunk()).toBe(false);
    expect(page.chunkRecoveryFailureMessage(failure)).toBeNull();
  });

  it('keeps a build spent across more chunks, a new deploy and a return to the older build', async () => {
    const { entry, build } = serveBuild();
    const reload = vi.fn();

    async function failChunk(running, served, asset) {
      entry.href = `/assets/${running}`;
      build.served = served;
      const page = await loadPage();
      const target = new EventTarget();
      page.installChunkReload(target, { reload });
      const event = new Event('vite:preloadError', { cancelable: true });
      event.payload = new TypeError(`Failed to fetch dynamically imported module: /assets/${asset}`);
      expect(target.dispatchEvent(event)).toBe(true);
      await settle();
    }

    await failChunk('index-one.js', 'index-two.js', 'schedule.js');
    expect(reload).toHaveBeenCalledTimes(1);
    await failChunk('index-one.js', 'index-two.js', 'admin.js');
    expect(reload).toHaveBeenCalledTimes(1);
    await failChunk('index-two.js', 'index-three.js', 'schedule.js');
    expect(reload).toHaveBeenCalledTimes(2);
    await failChunk('index-one.js', 'index-two.js', 'feedback.js');
    expect(reload).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-two.js\nindex-three.js');
  });

  it('checks the network once for concurrent failures and reserves the new entry', async () => {
    const { entry, shell } = serveBuild();
    const reload = vi.fn();
    const page = await loadPage();
    expect(await Promise.all([page.recoverChunk({ reload }), page.recoverChunk({ reload })])).toEqual([true, true]);
    expect(shell).toHaveBeenCalledExactlyOnceWith(new URL('/app-shell.html', location.origin), {
      cache: 'no-store', redirect: 'error',
    });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-new.js');
    // A later failure in the same document finds the reload still pending.
    expect(await page.recoverChunk({ reload })).toBe(true);
    expect(shell).toHaveBeenCalledTimes(1);

    entry.href = '/assets/index-new.js';
    expect(await (await loadPage()).recoverChunk({ reload })).toBe(false);
    shell.mockRejectedValueOnce(new TypeError('Network unavailable'));
    expect(await (await loadPage()).recoverChunk({ reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-new.js');
  });

  it('does not reload when storage access throws', async () => {
    const reload = vi.fn();
    const page = await loadPage();
    const storage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    expect(page.reloadOnce({ storage, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

it.each([
  ['the network serves the same entry', () => {}],
  ['the shell request fails', (shell) => shell.mockRejectedValue(new TypeError('Network unavailable'))],
  ['the shell response is not ok', (shell) => shell.mockResolvedValue({ ok: false })],
])('offers a reload for an unhandled chunk failure without replacing the page when %s', async (_case, answer) => {
  const { shell } = serveBuild({ current: 'index-same.js', served: 'index-same.js' });
  answer(shell);
  render(<><h1>Working page</h1><AsyncChunkRecovery /></>);
  const rejection = new Event('unhandledrejection');
  rejection.reason = new TypeError('Importing a module script failed.');
  fireEvent(window, rejection);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('A page file did not load.');
  expect(screen.getByRole('heading', { name: 'Working page' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Reload the page' })).toBeVisible();
  expect(shell).toHaveBeenCalledTimes(1);
  // reloadOnce reserves the budget before every reload it starts.
  expect(sessionStorage.getItem(RELOAD_FLAG)).toBeNull();
});

it('keeps the reload control when the recovery reload does not complete', async () => {
  // A newer build starts a reload, which an unsaved-changes prompt can cancel.
  serveBuild();
  render(<><h1>Working page</h1><AsyncChunkRecovery /></>);
  const rejection = new Event('unhandledrejection');
  rejection.reason = new TypeError('Importing a module script failed.');
  fireEvent(window, rejection);
  expect(await screen.findByRole('alert')).toHaveTextContent('A page file did not load.');
  expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-new.js');
  expect(screen.getByRole('button', { name: 'Reload the page' })).toBeVisible();
});

describe('ErrorBoundary', () => {
  it('does not report when Vite has started a recovery reload', async () => {
    const fetch = captureReports();
    serveBuild({ fetch });
    const reload = vi.fn();
    const remove = installChunkReload(window, { reload });
    // Safari's stack contains frames without the error name, so the benign
    // filter cannot identify the synthetic missing-module error by its stack.
    const stack = vi.spyOn(Error, 'prepareStackTrace').mockImplementation(
      (_error, frames) => frames.map(String).join('\n'),
    );
    const Page = lazyPage(async () => {
      const error = new TypeError('Importing a module script failed.');
      const event = new Event('vite:preloadError', { cancelable: true });
      event.payload = error;
      if (window.dispatchEvent(event)) throw error;
    }, 'AdminOverview');
    try {
      renderBoundary(<Suspense fallback={null}><Page /></Suspense>, { reload });
      expect(await screen.findByRole('alert')).toHaveTextContent('A page file did not load.');
      await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      await settle();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(reportsSent(fetch)).toEqual([]);
    } finally {
      remove();
      stack.mockRestore();
    }
  });

  // Issue 1420. Every CMS publish redeploys Hosting with new chunk names. A
  // reload that reached build new1 can leave its attempt stored when the
  // landing page clears nothing. A later deploy then removes new1's chunks.
  it('reloads again after a later deploy removes the chunks of the build an earlier reload reached', async () => {
    const fetch = captureReports();
    serveBuild({ current: 'index-new1.js', served: 'index-new2.js', fetch });
    sessionStorage.setItem(RELOAD_FLAG, 'index-new1.js');
    const reload = vi.fn();
    const remove = installChunkReload(window, { reload });
    // Vite's preload helper: a removed chunk rejects its import, and the
    // import resolves without a module when a listener starts a reload.
    const removedChunk = () => {
      const error = new TypeError('Importing a module script failed.');
      const event = new Event('vite:preloadError', { cancelable: true });
      event.payload = error;
      if (window.dispatchEvent(event)) return Promise.reject(error);
      return Promise.resolve(undefined);
    };
    try {
      const Page = lazyPage(removedChunk, 'AdminTicketing');
      renderBoundary(<Suspense fallback={null}><Page /></Suspense>, { reload });
      expect(await screen.findByRole('alert')).toHaveTextContent('A page file did not load.');
      await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      await settle();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-new1.js\nindex-new2.js');
      expect(reportsSent(fetch)).toEqual([]);
    } finally {
      remove();
    }
  });

  it('reports the page chunk and build when Safari omits the asset URL after reload', async () => {
    const fetch = captureReports();
    const entry = document.createElement('link');
    entry.setAttribute('data-app-entry', '');
    entry.href = '/assets/index-telemetry.js';
    document.head.append(entry);
    sessionStorage.setItem(RELOAD_FLAG, 'index-telemetry.js AdminOverview');
    fetch.mockResolvedValueOnce(new Response(entry.outerHTML));
    const reload = vi.fn();
    const Page = lazyPage(() => Promise.reject(new TypeError('Importing a module script failed.')), 'AdminOverview');
    try {
      renderBoundary(<Suspense fallback={null}><Page /></Suspense>, { reload });
      expect(await screen.findByRole('alert')).toHaveTextContent('A page file did not load.');
      expect(reload).not.toHaveBeenCalled();
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      expect(JSON.parse(fetch.mock.calls[1][1].body).message).toBe(
        'A page file still failed to load. File AdminOverview. Build index-telemetry.js.',
      );
    } finally {
      entry.remove();
    }
  });

  it('reports the original application error when a lazy module throws during evaluation', async () => {
    const fetch = captureReports();
    const reload = vi.fn();
    const remove = installChunkReload(window, { reload });
    const Page = lazyPage(async () => {
      const error = new ReferenceError('A required feature is undefined');
      const event = new Event('vite:preloadError', { cancelable: true });
      event.payload = error;
      if (window.dispatchEvent(event)) throw error;
    }, 'AdminOverview');
    try {
      renderBoundary(<Suspense fallback={null}><Page /></Suspense>, { reload });
      expect(await screen.findByRole('alert')).toHaveTextContent('Reload the page to try again.');
      expect(reload).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
        message: 'A required feature is undefined',
        stack: expect.stringContaining('ReferenceError: A required feature is undefined'),
      });
    } finally {
      remove();
    }
  });

  it('renders its children when nothing fails', () => {
    renderBoundary(<p>admin</p>);
    expect(screen.getByText('admin')).toBeTruthy();
  });

  it('reloads once on a missing chunk when a newer build is served instead of leaving a blank page', async () => {
    serveBuild();
    const reload = vi.fn();
    renderBoundary(<Boom error={new Error('Failed to fetch dynamically imported module: /assets/admin-a1b2.js')} />, { reload });

    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeTruthy();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-new.js');
  });

  it('recovers once from the Safari missing-module signal', async () => {
    const { entry, shell } = serveBuild();
    const reload = vi.fn();
    const { unmount } = renderBoundary(<Boom error={new TypeError(safariMissingLazyModuleMessage)} />, { reload });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-new.js');
    unmount();
    // The reload loads the served entry.
    entry.href = '/assets/index-new.js';

    renderBoundary(<Boom error={new TypeError(safariMissingLazyModuleMessage)} />, { reload });
    await vi.waitFor(() => expect(shell).toHaveBeenCalledTimes(2));
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('A page file did not load.');
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeTruthy();
  });

  it('does not reload for an ordinary Chrome default-property render error', () => {
    const reload = vi.fn();
    renderBoundary(<Boom error={new TypeError(chromeDefaultPropertyMessage)} />, { reload });
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Reload the page to try again.');
  });

  it.each([
    ['Chrome', chromeDefaultPropertyMessage],
    ['Firefox', firefoxMissingLazyModuleMessage],
    ['Safari', safariMissingLazyModuleMessage],
  ])('reloads once when a lazy module is missing in %s and a newer build is served (issue 1024)', async (_browser, message) => {
    const { entry, shell } = serveBuild();
    const reload = vi.fn();
    const first = renderBoundary(<LazyMissingModule message={message} />, { reload });
    expect(await screen.findByRole('alert')).toHaveTextContent('A page file did not load.');
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(RELOAD_FLAG)).toBe('index-new.js');
    first.unmount();
    // The reload loads the served entry.
    entry.href = '/assets/index-new.js';

    renderBoundary(<LazyMissingModule message={message} />, { reload });
    expect(await screen.findByRole('alert')).toHaveTextContent('A page file did not load.');
    await vi.waitFor(() => expect(shell).toHaveBeenCalledTimes(2));
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload for the Firefox default-property wording outside a lazy module', () => {
    const reload = vi.fn();
    renderBoundary(<Suspense fallback={null}><Boom error={new TypeError(firefoxMissingLazyModuleMessage)} /></Suspense>, { reload });
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Reload the page to try again.');
  });

  it('offers a retry rather than reloading again when the reload did not help', () => {
    sessionStorage.setItem(RELOAD_FLAG, '1 admin-a1b2.js');
    const reload = vi.fn();
    renderBoundary(<Boom error={new Error('Failed to fetch dynamically imported module: /assets/admin-a1b2.js')} />, { reload });

    expect(reload).not.toHaveBeenCalled();
    screen.getByRole('button', { name: 'Reload the page' }).click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload for an error a reload cannot fix', () => {
    const reload = vi.fn();
    renderBoundary(<Boom error={new Error('permission-denied')} />, { reload });

    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText('This page could not be shown')).toBeTruthy();
  });

  it('clears a failed route on navigation while the surrounding navigation stays usable', () => {
    render(
      <MemoryRouter initialEntries={['/broken']}>
        <Link to="/working">Working page</Link>
        <ErrorBoundary>
          <Routes>
            <Route path="/broken" element={<Boom error={new Error('render failed')} />} />
            <Route path="/working" element={<h1>Working page content</h1>} />
          </Routes>
        </ErrorBoundary>
      </MemoryRouter>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('This page could not be shown');
    fireEvent.click(screen.getByRole('link', { name: 'Working page' }));
    expect(screen.getByRole('heading', { name: 'Working page content' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps a healthy stepper mounted with its answers across step navigation', () => {
    const mounted = vi.fn();
    function Stepper() {
      const [answer, setAnswer] = useState('');
      useEffect(() => { mounted(); }, [mounted]);
      return <input aria-label="Answer" value={answer} onChange={(event) => setAnswer(event.target.value)} />;
    }
    render(
      <MemoryRouter initialEntries={['/steps/first']}>
        <Link to="/steps/second">Next step</Link>
        <ErrorBoundary>
          <Routes><Route path="/steps/:step" element={<Stepper />} /></Routes>
        </ErrorBoundary>
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer' }), { target: { value: 'Keep my answer' } });
    fireEvent.click(screen.getByRole('link', { name: 'Next step' }));
    expect(screen.getByRole('textbox', { name: 'Answer' })).toHaveValue('Keep my answer');
    expect(mounted).toHaveBeenCalledTimes(1);
  });

  it('uses admin tokens for the admin panel and a form-specific line for a modal', () => {
    const { unmount } = renderBoundary(<Boom error={new Error('render failed')} />, {
      appearance: 'admin', title: 'This admin page could not be shown',
    });
    const panel = screen.getByRole('alert');
    expect(panel).toHaveClass('admin-room');
    expect(panel.querySelector('[class*="text-body"], [class*="font-heading"], [class*="bg-accent"]')).toBeNull();
    unmount();
    renderBoundary(<Boom error={new Error('render failed')} />, {
      appearance: 'inline', title: 'The feedback form could not open', description: 'Reload to try again.',
    });
    expect(screen.getByRole('alert')).toHaveTextContent('The feedback form could not open. Reload to try again.');
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});

describe('a page file that is missing with no connection', () => {
  const failure = new Error('Failed to fetch dynamically imported module: /assets/page-a1.js');
  let onLine;
  beforeEach(() => { onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.head.querySelectorAll('[data-app-entry]').forEach((entry) => entry.remove()); });
  const comeBack = () => { onLine.mockReturnValue(true); fireEvent(window, new Event('online')); };

  it('offers no reload, and loads the page when the site answers again', async () => {
    serveBuild({ served: 'index-old.js' });
    const reload = vi.fn();
    renderBoundary(<Boom error={failure} />, { reload });
    expect(screen.getByRole('alert')).toHaveTextContent('This page loads when the signal is back.');
    expect(screen.queryByRole('button')).toBeNull();
    comeBack();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('offers no reload for a part that did not load until the signal is back', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    render(<><h1>Working page</h1><AsyncChunkRecovery /></>);
    const rejection = new Event('unhandledrejection');
    rejection.reason = failure;
    fireEvent(window, rejection);
    expect(await screen.findByRole('alert')).toHaveTextContent('You have no connection. Part of this page did not load.');
    expect(screen.queryByRole('button')).toBeNull();
    comeBack();
    expect(await screen.findByRole('button', { name: 'Reload the page' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Working page' })).toBeVisible();
  });

  it('keeps the page and offers the reload when the new network does not reach the site', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const reload = vi.fn();
    renderBoundary(<Boom error={failure} />, { reload });
    comeBack();
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
    expect(await screen.findByRole('button', { name: 'Reload the page' })).toBeVisible();
    expect(reload).not.toHaveBeenCalled();
  });
});

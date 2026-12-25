// Where a route change puts the reader (M7 issue 6): the top of a new page,
// the element a fragment names — including one that does not exist yet —
// and the reader's own place when the move was never a forward navigation.
//
// jsdom has no layout, so window.scrollTo and Element.scrollIntoView are the
// seams: these assert what the shell ASKS the browser for, including that it
// never asks for an animation.
import { Suspense, lazy, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import ScrollReset, { FRAGMENT_WINDOW_MS } from './ScrollReset.jsx';

let scrollTo;
let scrollIntoView;
const originalScrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  scrollTo = vi.fn();
  window.scrollTo = scrollTo;
  // jsdom implements no layout, so the element method does not exist at all.
  scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  Element.prototype.scrollIntoView = originalScrollIntoView;
  delete document.documentElement.scrollHeight;
  window.scrollY = 0;
  vi.useRealTimers();
});

/**
 * Layout moves the page to `y` and gives it a new scroll height, and the
 * browser dispatches the scroll before any observer runs, as WebKit does for
 * a clamp.
 */
function layoutScrolls(y, height) {
  Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: height });
  window.scrollY = y;
  fireEvent.scroll(window);
}

/**
 * The reset, the moves a reader can make from one page, and three fragment
 * targets that are present from the start: one that invites focus, one that
 * is a heading, and one that is neither.
 */
function renderAt(path) {
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <ScrollReset />
      <Link to="/travel">Another page</Link>
      <Link to="/travel#rooms">Another page, at a heading</Link>
      <Link to="/travel#panel">Another page, at a focus target</Link>
      <Link to="/travel#wrapper">Another page, at a plain element</Link>
      <Link to="/travel#gone">Another page, at a fragment naming nothing</Link>
      <Link to="/travel#a%20room">Another page, at an encoded fragment</Link>
      <Link to="/faq#late">This page, at a fragment</Link>
      <Link to="/faq?q=parking">This page, filtered</Link>
      <h2 id="rooms">Rooms</h2>
      <section id="panel" tabIndex={-1}>
        Panel
      </section>
      <div id="wrapper">Wrapper</div>
      <div id="a room">Encoded</div>
    </MemoryRouter>,
  );
  // The mount itself resets; these tests are about what a NAVIGATION does.
  scrollTo.mockClear();
  scrollIntoView.mockClear();
  return view;
}

describe('ScrollReset, with no fragment', () => {
  it('starts a new page at the top', () => {
    renderAt('/faq');
    fireEvent.click(screen.getByText('Another page'));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
  });

  it('never asks for an animation, so there is none to switch off', () => {
    renderAt('/faq');
    fireEvent.click(screen.getByText('Another page'));
    expect(scrollTo.mock.calls[0][0].behavior).toBe('instant');
    expect(scrollTo.mock.calls[0][0].behavior).not.toBe('smooth');
  });
});

describe('ScrollReset, at a fragment that is already there', () => {
  it('drops the fragment landing when the reader leaves while fonts load', async () => {
    let finishFonts;
    const ready = new Promise((resolve) => { finishFonts = resolve; });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready, status: 'loading' } });
    try {
      renderAt('/faq');
      fireEvent.click(screen.getByText('Another page, at a heading'));
      expect(scrollIntoView).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Another page'));
      await act(async () => { finishFonts(); });
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      delete document.fonts;
    }
  });

  it('respects a focus move while waiting for a fragment’s fonts', async () => {
    let finishFonts;
    const ready = new Promise((resolve) => { finishFonts = resolve; });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready, status: 'loading' } });
    try {
      renderAt('/faq');
      fireEvent.click(screen.getByText('Another page, at a heading'));
      const focused = screen.getByText('This page, filtered');
      focused.focus();
      await act(async () => { finishFonts(); });
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(focused).toHaveFocus();
    } finally {
      delete document.fonts;
    }
  });

  it('lands at most once if fonts outlast the fragment window', async () => {
    vi.useFakeTimers();
    let finishFonts;
    const ready = new Promise((resolve) => { finishFonts = resolve; });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready, status: 'loading' } });
    const scrollY = window.scrollY;
    try {
      renderAt('/faq');
      fireEvent.click(screen.getByText('Another page, at a heading'));
      // Layout can move the viewport while the browser is loading fonts.
      layoutScrolls(100, 2400);
      act(() => { vi.advanceTimersByTime(FRAGMENT_WINDOW_MS); });
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      await act(async () => { finishFonts(); });
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      window.scrollY = scrollY;
      delete document.fonts;
    }
  });

  it('drops the pending landing when the reader wheels the page', async () => {
    let finishFonts;
    const ready = new Promise((resolve) => { finishFonts = resolve; });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready, status: 'loading' } });
    try {
      renderAt('/faq');
      fireEvent.click(screen.getByText('Another page, at a heading'));
      fireEvent.wheel(document.body);
      await act(async () => { finishFonts(); });
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      delete document.fonts;
    }
  });

  it('drops the pending landing when the reader drags the scrollbar', async () => {
    let finishFonts;
    const ready = new Promise((resolve) => { finishFonts = resolve; });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready, status: 'loading' } });
    try {
      renderAt('/faq');
      fireEvent.click(screen.getByText('Another page, at a heading'));
      window.scrollY = 400;
      fireEvent.scroll(window);
      await act(async () => { finishFonts(); });
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      delete document.fonts;
    }
  });

  it('takes the reader to the element the fragment names', () => {
    // React Router performs a client navigation, so nothing else in the
    // stack resolves the fragment — without this the reader would stay at
    // the previous page's offset.
    renderAt('/faq');
    fireEvent.click(screen.getByText('Another page, at a heading'));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('rooms'));
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'instant', block: 'start' });
    // ...and not to the top as well.
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('resolves a percent-encoded fragment against the id in the document', () => {
    renderAt('/faq');
    fireEvent.click(screen.getByText('Another page, at an encoded fragment'));
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('a room'));
  });

  it('moves focus to a target that already invites it', () => {
    renderAt('/faq');
    fireEvent.click(screen.getByText('Another page, at a focus target'));
    expect(document.activeElement).toBe(document.getElementById('panel'));
  });

  it('moves focus to a heading, which is a place a reader is meant to land', () => {
    renderAt('/faq');
    fireEvent.click(screen.getByText('Another page, at a heading'));
    const heading = document.getElementById('rooms');
    expect(document.activeElement).toBe(heading);
    // -1 keeps it out of the tab order, so accepting focus is all it gains.
    expect(heading).toHaveAttribute('tabindex', '-1');
  });

  it('leaves focus alone for a fragment naming an ordinary element', () => {
    const { container } = renderAt('/faq');
    const link = screen.getByText('Another page, at a plain element');
    link.focus();
    fireEvent.click(link);
    // Still on the link the reader used, not parked on a <div>.
    expect(document.activeElement).toBe(link);
    expect(container.querySelector('#wrapper')).not.toHaveAttribute('tabindex');
    // The scroll still happened; only the focus move was declined.
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('wrapper'));
  });
});

// THE CASE THE REAL APP ACTUALLY HAS. Every content route is React.lazy and
// ContentPage's `#section-<id>` anchors exist only after the chunk loads and
// the content renders, so a fragment target is normally ABSENT at the moment
// the navigation happens. A lookup done once, then, finds nothing.
describe('ScrollReset, at a fragment the page has not drawn yet', () => {
  /** A footer held back (display: none) until the page arrives, as index.css does. */
  function renderHeldFooter() {
    let drawn = false;
    let draw;
    function App() {
      const [arrived, setArrived] = useState(false);
      draw = () => { drawn = true; setArrived(true); };
      return (
        <MemoryRouter initialEntries={['/faq']}>
          <ScrollReset />
          <Link to="/travel#site-footer">Travel, at the footer</Link>
          {arrived ? <p>Travel</p> : null}
          <footer id="site-footer" ref={(node) => { if (node) node.checkVisibility = () => drawn; }}>Footer</footer>
        </MemoryRouter>
      );
    }
    render(<App />);
    scrollTo.mockClear();
    scrollIntoView.mockClear();
    return { draw: () => act(async () => draw()) };
  }

  it('lands on the target once the page draws it, not before', async () => {
    vi.useFakeTimers();
    const { draw } = renderHeldFooter();
    fireEvent.click(screen.getByText('Travel, at the footer'));
    expect(scrollIntoView).not.toHaveBeenCalled();
    await draw();
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('site-footer'));
    act(() => vi.advanceTimersByTime(FRAGMENT_WINDOW_MS));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('stops waiting at the reader\'s first input, and moves them nowhere after', async () => {
    vi.useFakeTimers();
    const { draw } = renderHeldFooter();
    fireEvent.click(screen.getByText('Travel, at the footer'));
    scrollTo.mockClear();
    fireEvent.wheel(document);
    await draw();
    act(() => vi.advanceTimersByTime(FRAGMENT_WINDOW_MS));
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('stops waiting when the reader drags the scrollbar, which sends no input event', async () => {
    vi.useFakeTimers();
    const { draw } = renderHeldFooter();
    fireEvent.click(screen.getByText('Travel, at the footer'));
    scrollTo.mockClear();
    // A scroll that leaves the page where it was is not the reader's.
    fireEvent.scroll(window);
    window.scrollY = 400;
    fireEvent.scroll(window);
    await draw();
    act(() => vi.advanceTimersByTime(FRAGMENT_WINDOW_MS));
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('keeps waiting when a shorter page clamps the offset the reader came from', async () => {
    const { draw } = renderHeldFooter();
    window.scrollY = 1200;
    fireEvent.click(screen.getByText('Travel, at the footer'));
    // A placeholder gives way to a shorter block, and the offset clamps.
    layoutScrolls(300, 1100);
    await draw();
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('site-footer'));
  });

  it('stops waiting at one scroll event after the page grew below the reader', async () => {
    const { draw } = renderHeldFooter();
    fireEvent.click(screen.getByText('Travel, at the footer'));
    // A block below the reader loads: the page grows and nothing scrolls.
    await act(async () => {
      Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 4000 });
      document.body.append(document.createElement('div'));
    });
    window.scrollY = 400;
    fireEvent.scroll(window);
    await draw();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('keeps waiting when scroll anchoring moves the offset', async () => {
    const { draw } = renderHeldFooter();
    window.scrollY = 1200;
    fireEvent.click(screen.getByText('Travel, at the footer'));
    // An image above the reader loads, and anchoring keeps their place.
    layoutScrolls(1500, 3300);
    await draw();
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('site-footer'));
  });
});

describe('ScrollReset, at a fragment that has not rendered yet', () => {
  /** A route whose chunk resolves only when the test says so. */
  function lateRoute() {
    let resolveChunk;
    const chunk = new Promise((resolve) => {
      resolveChunk = () =>
        resolve({
          default: () => (
            <h2 id="section-rooms" tabIndex={-1}>
              Rooms
            </h2>
          ),
        });
    });
    return { Page: lazy(() => chunk), arrive: resolveChunk };
  }

  function renderLazyApp() {
    const { Page, arrive } = lateRoute();
    render(
      <MemoryRouter initialEntries={['/faq']}>
        <ScrollReset />
        <Link to="/travel#section-rooms">Travel, at a section</Link>
        <Link to="/travel?lang=es#section-rooms" state={{ languageSwitch: true }} replace>Keep the travel language</Link>
        <Link to="/faq">Back to the FAQ</Link>
        <Routes>
          <Route path="/faq" element={<p>FAQ</p>} />
          <Route
            path="/travel"
            element={
              <Suspense fallback={<p>Loading…</p>}>
                <Page />
              </Suspense>
            }
          />
        </Routes>
      </MemoryRouter>,
    );
    scrollTo.mockClear();
    scrollIntoView.mockClear();
    return { arrive };
  }

  it('waits for the target instead of calling it missing', async () => {
    const { arrive } = renderLazyApp();
    fireEvent.click(screen.getByText('Travel, at a section'));

    // The chunk has not resolved: the target does not exist, and the reader
    // has NOT been sent to the top on the strength of that.
    expect(document.getElementById('section-rooms')).toBeNull();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(scrollIntoView).not.toHaveBeenCalled();

    await act(async () => {
      arrive();
    });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('section-rooms'));
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'instant', block: 'start' });
    // Never both: the reader is moved once for one navigation.
    expect(scrollTo).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.getElementById('section-rooms'));
  });

  it('opens the page at its top after the window closes', () => {
    vi.useFakeTimers();
    renderLazyApp();
    fireEvent.click(screen.getByText('Travel, at a section'));
    expect(scrollTo).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(FRAGMENT_WINDOW_MS);
    });
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
  });

  /** The page opens at its top, `meanwhile` happens, then the target is drawn. */
  async function arriveLate(meanwhile = () => {}) {
    vi.useFakeTimers();
    const { arrive } = renderLazyApp();
    fireEvent.click(screen.getByText('Travel, at a section'));
    act(() => { vi.advanceTimersByTime(FRAGMENT_WINDOW_MS); });
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
    await act(async () => { meanwhile(); });
    act(() => { vi.advanceTimersByTime(FRAGMENT_WINDOW_MS * 20); });
    // The page's code arrives through promises, and jsdom reports a change to
    // the document in one more.
    await act(async () => { arrive(); });
    await act(async () => { await Promise.resolve(); });
    expect(document.getElementById('section-rooms')).not.toBeNull();
  }

  it('still lands when a slow phone draws the target after the page opened at the top', async () => {
    await arriveLate();
    expect(scrollIntoView.mock.instances).toEqual([document.getElementById('section-rooms')]);
    expect(document.getElementById('section-rooms')).toHaveFocus();
  });

  it('leaves a reader who touched the page at the top where they are', async () => {
    await arriveLate(() => { fireEvent.touchStart(document.body); });
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('stops looking once the page has its content and not the target', async () => {
    try {
      await arriveLate(() => { document.documentElement.dataset.liveData = 'ready'; });
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      delete document.documentElement.dataset.liveData;
    }
  });

  it('keeps looking while a loading state stands in for the page', async () => {
    const wait = document.createElement('div');
    wait.dataset.pageLoad = '';
    document.body.append(wait);
    try {
      await arriveLate(() => { document.documentElement.dataset.liveData = 'ready'; });
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      wait.remove();
      delete document.documentElement.dataset.liveData;
    }
  });

  it('finds a late fragment after the URL is replaced with the selected language', async () => {
    const { arrive } = renderLazyApp();
    fireEvent.click(screen.getByText('Travel, at a section'));
    fireEvent.click(screen.getByText('Keep the travel language'));
    await act(async () => { arrive(); });
    const heading = await screen.findByRole('heading', { name: 'Rooms' });
    expect(heading).toHaveFocus();
    expect(scrollIntoView.mock.instances).toContain(heading);
  });

  it('stops waiting when the reader navigates again', () => {
    vi.useFakeTimers();
    renderLazyApp();
    fireEvent.click(screen.getByText('Travel, at a section'));
    // A second navigation, this one to another page with no fragment: it
    // resets to the top on its own account, and the abandoned wait must not
    // fire behind it and move the reader a second time.
    fireEvent.click(screen.getByText('Back to the FAQ'));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    scrollTo.mockClear();
    act(() => {
      vi.advanceTimersByTime(FRAGMENT_WINDOW_MS * 2);
    });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('answers now on a host with no MutationObserver', () => {
    const original = globalThis.MutationObserver;
    delete globalThis.MutationObserver;
    try {
      renderLazyApp();
      fireEvent.click(screen.getByText('Travel, at a section'));
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
    } finally {
      globalThis.MutationObserver = original;
    }
  });
});

// BACK AND FORWARD ARE NOT NAVIGATIONS TO THE TOP. The browser restores the
// position the reader left, and this must not throw it away.
describe('ScrollReset, on a POP navigation', () => {
  function Stepper() {
    const navigate = useNavigate();
    return (
      <>
        <button type="button" onClick={() => navigate(-1)}>
          Back
        </button>
        <button type="button" onClick={() => navigate(1)}>
          Forward
        </button>
      </>
    );
  }

  function renderHistory(entries, index) {
    render(
      <MemoryRouter initialEntries={entries} initialIndex={index}>
        <ScrollReset />
        <Stepper />
        <Link to="/travel">Another page</Link>
        <h2 id="rooms">Rooms</h2>
      </MemoryRouter>,
    );
    scrollTo.mockClear();
    scrollIntoView.mockClear();
  }

  it('keeps the restored position when the reader goes back', () => {
    renderHistory(['/faq'], 0);
    fireEvent.click(screen.getByText('Another page'));
    expect(scrollTo).toHaveBeenCalledTimes(1);

    scrollTo.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('keeps the restored position when the reader goes forward again', () => {
    renderHistory(['/faq'], 0);
    fireEvent.click(screen.getByText('Another page'));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    scrollTo.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('still resolves a fragment the reader went back to', () => {
    // A URL that names a place names it whichever way the reader arrived,
    // and the browser has no fragment handling on a client POP either.
    renderHistory(['/travel#rooms', '/faq'], 1);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('rooms'));
  });
});

describe('ScrollReset, after a history step the router folds away', () => {
  // React Router commits in a transition, so Back, Forward and Back in quick
  // succession can end on the location the reader started from, with its
  // key and type unchanged. The browser still reports each step (#2047).
  let shownKey;
  function KeyProbe() {
    shownKey = useLocation().key;
    return null;
  }
  function renderFolded(path) {
    render(
      <MemoryRouter initialEntries={[path]}>
        <ScrollReset />
        <KeyProbe />
        <Link to="/travel">Another page</Link>
        <h2 id="rooms">Rooms</h2>
      </MemoryRouter>,
    );
    scrollTo.mockClear();
    scrollIntoView.mockClear();
  }
  // The browser is on `key`'s entry, as React Router records it.
  function browserStep(key) {
    window.history.replaceState({ key }, '');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
  }
  afterEach(() => window.history.replaceState(null, ''));

  it('lands on the fragment the router still shows', () => {
    renderFolded('/travel#rooms');
    browserStep(shownKey);
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('rooms'));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('leaves a step the router has not committed to that commit', () => {
    renderFolded('/travel#rooms');
    browserStep('another-entry');
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('keeps a landing that waits for its target through a step on the first entry', async () => {
    // The first entry has no key in history.state, and the router calls it
    // 'default'. The step must not cancel the wait for a target not drawn yet.
    function Late() {
      const [shown, setShown] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setShown(true)}>Draw</button>
          {shown ? <h2 id="late">Late</h2> : null}
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={['/travel#late']}>
        <ScrollReset />
        <Late />
      </MemoryRouter>,
    );
    scrollIntoView.mockClear();
    window.history.replaceState({ idx: 0 }, '');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    fireEvent.click(screen.getByRole('button', { name: 'Draw' }));
    await waitFor(() => expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('late')));
  });

  it('never takes the reader to the top, even after a forward navigation', () => {
    renderFolded('/faq');
    fireEvent.click(screen.getByText('Another page'));
    scrollTo.mockClear();
    browserStep(shownKey);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('ScrollReset, on a move within one page', () => {
  it('takes the reader to a fragment on the page they are already on', () => {
    // A hash-only move is still a navigation the router performs and the
    // browser does not resolve. Reacting to the pathname alone left the
    // reader where they were, which is the one thing the link did not ask
    // for.
    renderAt('/travel');
    fireEvent.click(screen.getByText('Another page, at a heading'));
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('rooms'));
    // ...and not to the top as well: the page under them has not changed.
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('keeps the reader’s place when the new fragment names nothing', () => {
    // The top reset belongs to arriving somewhere new. On the page the
    // reader is already reading there is nothing to reset.
    renderAt('/faq');
    fireEvent.click(screen.getByText('This page, at a fragment'));
    expect(scrollTo).not.toHaveBeenCalled();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('keeps the reader’s place when only the query string changes', () => {
    renderAt('/faq');
    fireEvent.click(screen.getByText('This page, filtered'));
    expect(scrollTo).not.toHaveBeenCalled();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('drops a fragment still waiting when the reader moves to another', () => {
    // The stale window was the bug: /travel#gone starts the three second
    // wait, a link to /travel#rooms takes the reader to Rooms, and the
    // timer that belonged to the abandoned fragment then yanked them to the
    // top of the page they were reading.
    vi.useFakeTimers();
    renderAt('/faq');
    fireEvent.click(screen.getByText('Another page, at a fragment naming nothing'));
    fireEvent.click(screen.getByText('Another page, at a heading'));
    expect(scrollIntoView.mock.instances[0]).toBe(document.getElementById('rooms'));
    act(() => {
      vi.advanceTimersByTime(FRAGMENT_WINDOW_MS * 2);
    });
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('ScrollReset itself', () => {
  it('renders nothing of its own', () => {
    const { container } = render(
      <MemoryRouter>
        <ScrollReset />
      </MemoryRouter>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('stays up in a host with no scroller at all', () => {
    delete window.scrollTo;
    expect(() =>
      render(
        <MemoryRouter>
          <ScrollReset />
        </MemoryRouter>,
      ),
    ).not.toThrow();
  });
});

describe('an admin side panel over its list', () => {
  it('keeps the list where it was when a panel opens or closes', () => {
    render(
      <MemoryRouter initialEntries={['/admin/speakers']}>
        <ScrollReset />
        <Link to="/admin/speakers/rae" state={{ keepScroll: true }}>Open Rae</Link>
        <Link to="/admin/speakers" state={{ keepScroll: true }}>Close</Link>
        <Link to="/admin/sessions">Sessions</Link>
      </MemoryRouter>,
    );
    scrollTo.mockClear();
    fireEvent.click(screen.getByText('Open Rae'));
    fireEvent.click(screen.getByText('Close'));
    expect(scrollTo).not.toHaveBeenCalled();
    // Any other page still opens at its top.
    fireEvent.click(screen.getByText('Sessions'));
    expect(scrollTo).toHaveBeenCalled();
  });
});

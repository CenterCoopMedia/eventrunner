import { lazy, useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import DeferredPage from './DeferredPage.jsx';
import { useRouteResult, useRouteSignIn } from '../lib/routeResult.js';
import ErrorBoundary from './ErrorBoundary.jsx';
import LoadingState from './LoadingState.jsx';

const waitStatus = () => screen.queryByRole('status');

describe('DeferredPage', () => {
  it('shows the operation and renders a fast route without changing the live region', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let finish;
    const Route = lazy(
      () => new Promise((resolve) => { finish = () => resolve({ default: () => <h1>Schedule</h1> }); }),
    );
    const { container, unmount } = render(<DeferredPage component={Route} label="schedule" shape="schedule" />);
    const status = screen.getByRole('status');
    const mutations = new MutationObserver(() => {});
    mutations.observe(status, { childList: true, characterData: true, subtree: true });
    try {
      expect(status).toBeEmptyDOMElement();
      expect(screen.getByText('Loading schedule…').closest('[aria-hidden="true"]')).toBeInTheDocument();
      expect(container.querySelector('.loading-state')).toHaveAttribute('data-loading-shape', 'schedule');
      act(() => vi.advanceTimersByTime(300));
      expect(status).toBeEmptyDOMElement();
      expect(mutations.takeRecords()).toHaveLength(0);
      await act(async () => finish());
      expect(screen.getByRole('heading', { name: 'Schedule' })).toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      mutations.disconnect();
      unmount();
      vi.useRealTimers();
    }
  });

  it('routes a rejected import through the existing recovery boundary', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Route = lazy(() => Promise.reject(new Error('route failed')));
    render(<MemoryRouter><ErrorBoundary><DeferredPage component={Route} label="schedule" /></ErrorBoundary></MemoryRouter>);
    expect(
      await screen.findByRole('heading', { name: 'This page could not be shown' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeInTheDocument();
  });

  it('replaces a stalled route placeholder and renders the page if the import finishes later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let finish;
    const Route = lazy(() => new Promise((resolve) => { finish = () => resolve({ default: () => <h1>Schedule</h1> }); }));
    const view = render(<DeferredPage component={Route} label="schedule" shape="schedule" recover />);
    try {
      const status = screen.getByRole('status');
      act(() => vi.advanceTimersByTime(59_999));
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
      expect(status).toBeVisible();
      expect(status).toHaveTextContent('This is taking longer than a minute.');
      expect(view.container.querySelector('.loading-state__placeholder')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    await act(async () => finish());
    expect(await screen.findByRole('heading', { name: 'Schedule' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('drops an abandoned route clock and paints a fast replacement without a ring', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let abandoned;
    let finish;
    const Slow = lazy(() => new Promise((resolve) => { abandoned = () => resolve({ default: () => <h1>Old page</h1> }); }));
    const Fast = lazy(() => new Promise((resolve) => { finish = () => resolve({ default: () => <h1>New page</h1> }); }));
    const view = render(<DeferredPage component={Slow} label="old page" routeKey="/old" />);
    try {
      act(() => vi.advanceTimersByTime(9_999));
      expect(waitStatus().closest('.loading-status')).toHaveAttribute('data-loading-stage', 'active');
      view.rerender(<DeferredPage component={Fast} label="new page" routeKey="/new" />);
      act(() => vi.advanceTimersByTime(300));
      expect(screen.getByText('Loading new page…')).toBeVisible();
      expect(waitStatus()).toBeEmptyDOMElement();
      expect(view.container.querySelector('.held-figure')).toBeNull();
      await act(async () => finish());
      expect(screen.getByRole('heading', { name: 'New page' })).toBeInTheDocument();
      expect(waitStatus()).toBeNull();
      expect(document.querySelector('[data-route-result]')).toBeEmptyDOMElement();
      expect(vi.getTimerCount()).toBe(0);
      await act(async () => abandoned());
      expect(screen.queryByRole('heading', { name: 'Old page' })).toBeNull();
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it('settles a cached route that showed no wait, so a wait the reader starts later begins at zero (issue 957)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let finish;
    const Panel = lazy(() => new Promise((resolve) => { finish = () => resolve({ default: () => <p>Panel</p> }); }));
    // The route's chunk is cached: the page renders at once, with no route wait.
    function Cached() {
      const [open, setOpen] = useState(false);
      return <><h1>Cached page</h1><button type="button" onClick={() => setOpen(true)}>Open the panel</button>{open ? <Panel /> : null}</>;
    }
    const view = render(<DeferredPage component={Cached} label="cached page" routeKey="/cached" recover />);
    try {
      expect(screen.getByRole('heading', { name: 'Cached page' })).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(61_000));
      fireEvent.click(screen.getByRole('button', { name: 'Open the panel' }));
      const status = waitStatus();
      expect(status.closest('.loading-state')).toHaveAttribute('data-loading-stage', 'initial');
      expect(status).toBeEmptyDOMElement();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      act(() => vi.advanceTimersByTime(1000));
      expect(status.closest('.loading-state')).toHaveAttribute('data-loading-stage', 'active');
      await act(async () => finish());
      expect(screen.getByText('Panel')).toBeInTheDocument();
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it('says a held route finished loading once, and only for content (issue 957)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let finish;
    let content = true;
    function Page() {
      useRouteResult(content);
      return <h1>{content ? 'Speakers' : 'Page not found'}</h1>;
    }
    const Route = lazy(() => new Promise((resolve) => { finish = () => resolve({ default: Page }); }));
    const view = render(<DeferredPage component={Route} label="speakers" routeKey="/speakers" />);
    const route = document.querySelector('[data-route-result]');
    try {
      act(() => vi.advanceTimersByTime(12_000));
      await act(async () => finish());
      expect(route).toHaveTextContent('Finished loading speakers.');
      // A new navigation that ends on a not-found page says nothing.
      content = false;
      let next;
      const Missing = lazy(() => new Promise((resolve) => { next = () => resolve({ default: Page }); }));
      view.rerender(<DeferredPage component={Missing} label="speakers" routeKey="/speakers/nobody" />);
      act(() => vi.advanceTimersByTime(12_000));
      await act(async () => next());
      expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
      expect(document.querySelector('[data-route-result]')).toBeEmptyDOMElement();
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  describe('a route that ends on a way to sign in says so (issue 957)', () => {
    const held = async (Page, routeKey, holdMs = 12_000) => {
      let finish;
      const Route = lazy(() => new Promise((resolve) => { finish = () => resolve({ default: Page }); }));
      const view = render(<DeferredPage component={Route} label="your tickets" routeKey={routeKey} />);
      act(() => vi.advanceTimersByTime(holdMs));
      await act(async () => finish());
      return view;
    };

    it('says the sign-in line after a wait the reader heard', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      function Page() {
        useRouteResult(false);
        useRouteSignIn(true);
        return <h1>Your tickets</h1>;
      }
      const view = await held(Page, '/tickets/mine');
      try {
        expect(document.querySelector('[data-route-result]')).toHaveTextContent(/^Sign-in options are ready\.$/);
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });

    it("says the page's own words when it gives them", async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      function Page() {
        useRouteSignIn(true, 'Sign in to see your dashboard.');
        return <h1>Dashboard</h1>;
      }
      const view = await held(Page, '/dashboard');
      try {
        expect(document.querySelector('[data-route-result]')).toHaveTextContent(/^Sign in to see your dashboard\.$/);
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });

    it('lets content win over a sign-in form on the same page', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      function Page() {
        useRouteResult(true, 'Ticket information is ready.');
        useRouteSignIn(true);
        return <h1>Get tickets</h1>;
      }
      const view = await held(Page, '/tickets');
      try {
        expect(document.querySelector('[data-route-result]')).toHaveTextContent(/^Ticket information is ready\.$/);
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });

    it('says nothing when the reader heard no wait', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      function Page() {
        useRouteSignIn(true);
        return <h1>Your tickets</h1>;
      }
      const view = await held(Page, '/tickets/mine', 200);
      try {
        expect(document.querySelector('[data-route-result]')).toBeEmptyDOMElement();
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });

    it("says it after the page's own wait spoke, as the auth gate's does", async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      let answer;
      function SignedOut() {
        useRouteSignIn(true);
        return <h1>Sign in to continue</h1>;
      }
      function Page() {
        const [loading, setLoading] = useState(true);
        answer = () => setLoading(false);
        useRouteResult(false);
        return loading ? <LoadingState pageLoad label="Checking your sign-in…" rows={0} /> : <SignedOut />;
      }
      const view = render(<DeferredPage component={Page} label="speaker profile" routeKey="/speaker/profile" />);
      try {
        act(() => vi.advanceTimersByTime(3_000));
        expect(screen.getByRole('status')).toHaveTextContent('Checking your sign-in…');
        act(() => answer());
        await act(async () => { await Promise.resolve(); });
        act(() => vi.advanceTimersByTime(1_000));
        expect(screen.getByRole('heading', { name: 'Sign in to continue' })).toBeInTheDocument();
        expect(document.querySelector('[data-route-result]')).toHaveTextContent(/^Sign-in options are ready\.$/);
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });
  });

  describe('a page with two waits says its result once, where the reader heard the wait (issue 957)', () => {
    // Two page-level waits on the navigation's clock. Each is in its own
    // section so its live region can be read apart from the other's.
    let set;
    function TwoWaits() {
      const [waits, setWaits] = useState({ a: { active: true }, b: { active: false } });
      set = (name, value) => act(() => setWaits((current) => ({ ...current, [name]: value })));
      return (
        <>
          <h1>Two waits</h1>
          {['a', 'b'].map((name) => (
            <section key={name} aria-label={`Wait ${name}`}>
              <LoadingState pageLoad active={waits[name].active} completion={waits[name].completion} label={`Loading ${name}…`} rows={0} />
            </section>
          ))}
        </>
      );
    }
    const region = (name) => within(screen.getByRole('region', { name: `Wait ${name}` })).getByRole('status');
    const route = () => document.querySelector('[data-route-result]');
    const advance = (ms) => act(() => vi.advanceTimersByTime(ms));

    async function start() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const view = render(<DeferredPage component={TwoWaits} label="two waits" routeKey="/two" />);
      // A says its label at 1 s. B starts after that on the same clock, so it
      // shows the label without saying it, and ends before the next stage.
      advance(1100);
      expect(region('a')).toHaveTextContent('Loading a…');
      set('b', { active: true });
      advance(400);
      return view;
    }

    it('waits for the whole route when the wait that spoke ends first', async () => {
      const view = await start();
      try {
        set('a', { active: false, completion: 'Two waits are ready.' });
        advance(400);
        // B is still open: nothing says the page is ready yet.
        expect(region('a')).toBeEmptyDOMElement();
        expect(route()).toBeEmptyDOMElement();
        set('b', { active: false, completion: 'Two waits are ready.' });
        await act(async () => {});
        expect(region('a')).toHaveTextContent('Two waits are ready.');
        expect(region('b')).toBeEmptyDOMElement();
        expect(route()).toBeEmptyDOMElement();
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });

    it('says it where the reader heard the wait when the other wait ends first', async () => {
      const view = await start();
      try {
        set('b', { active: false, completion: 'Two waits are ready.' });
        advance(400);
        expect(region('b')).toBeEmptyDOMElement();
        expect(route()).toBeEmptyDOMElement();
        set('a', { active: false, completion: 'Two waits are ready.' });
        await act(async () => {});
        expect(region('a')).toHaveTextContent('Two waits are ready.');
        expect(region('b')).toBeEmptyDOMElement();
        expect(route()).toBeEmptyDOMElement();
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });

    it('lets the wait that spoke last say it when both spoke', async () => {
      const view = await start();
      try {
        // A says the long-wait line at 10 s while B is still open, so both
        // spoke and A spoke last.
        advance(8600);
        expect(region('a')).toHaveTextContent('This is taking longer than usual.');
        set('b', { active: false, completion: 'Two waits are ready.' });
        advance(100);
        set('a', { active: false, completion: 'Two waits are ready.' });
        await act(async () => {});
        expect(region('a')).toHaveTextContent('Two waits are ready.');
        expect(region('b')).toBeEmptyDOMElement();
        expect(route()).toBeEmptyDOMElement();
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });

    it('says nothing when the second wait fails after the first spoke', async () => {
      const view = await start();
      try {
        set('a', { active: false, completion: 'Two waits are ready.' });
        advance(400);
        // An empty completion is a failure the page's own alert reports.
        set('b', { active: false, completion: '' });
        await act(async () => {});
        advance(1000);
        expect(region('a')).toBeEmptyDOMElement();
        expect(region('b')).toBeEmptyDOMElement();
        expect(route()).toBeEmptyDOMElement();
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });
  });
});

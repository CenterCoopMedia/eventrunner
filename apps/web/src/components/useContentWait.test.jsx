import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import ContentContext from '../contexts/ContentContext.jsx';
import { RouteWaitContext } from '../lib/routeLoading.jsx';
import { useContentWait } from './useContentWait.jsx';

function Page() {
  const waiting = useContentWait('cmsPages', 'cmsContent');
  return waiting ?? <p>Nothing here yet</p>;
}

function renderPage(pending, wait) {
  const retry = vi.fn();
  render(
    <ContentContext.Provider value={{ isPending: (name) => pending.includes(name), retry }}>
      <RouteWaitContext.Provider value={wait}>
        <Page />
      </RouteWaitContext.Provider>
    </ContentContext.Provider>,
  );
  return retry;
}

describe('useContentWait', () => {
  it('draws the route’s own wait while a stream is pending, and retries only the pending ones', () => {
    const wait = vi.fn((words, more) => (
      <button type="button" onClick={more.onRetry}>{words === null ? 'route wait' : words}</button>
    ));
    const retry = renderPage(['cmsContent'], wait);

    expect(screen.queryByText('Nothing here yet')).toBeNull();
    expect(wait).toHaveBeenCalledWith(null, expect.objectContaining({ recover: true }));
    screen.getByRole('button', { name: 'route wait' }).click();
    expect(retry.mock.calls).toEqual([['cmsContent']]);
  });

  it('draws the page once every stream has answered', () => {
    const wait = vi.fn(() => <p>route wait</p>);
    renderPage([], wait);
    expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
    expect(wait).not.toHaveBeenCalled();
  });

  it('waits only on the streams a page names', () => {
    const wait = vi.fn(() => <p>route wait</p>);
    function NotFound() {
      return useContentWait('cmsPages') ?? <p>Page not found</p>;
    }
    render(
      <ContentContext.Provider value={{ isPending: (name) => name === 'cmsContent', retry: vi.fn() }}>
        <RouteWaitContext.Provider value={wait}><NotFound /></RouteWaitContext.Provider>
      </ContentContext.Provider>,
    );
    expect(screen.getByText('Page not found')).toBeInTheDocument();
  });

  it('reads its streams again when the connection drops', () => {
    let offline = false;
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => !offline);
    try {
      // A saved copy's streams stop waiting offline (contentSource.streamAnswers).
      const isPending = () => !offline;
      render(
        <ContentContext.Provider value={{ isPending, retry: vi.fn() }}>
          <RouteWaitContext.Provider value={() => <p>route wait</p>}><Page /></RouteWaitContext.Provider>
        </ContentContext.Provider>,
      );
      expect(screen.getByText('route wait')).toBeInTheDocument();
      offline = true;
      act(() => { globalThis.dispatchEvent(new Event('offline')); });
      expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
    } finally {
      onLine.mockRestore();
    }
  });

  it('draws the page outside a route', () => {
    renderPage(['cmsPages'], null);
    expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
  });
});

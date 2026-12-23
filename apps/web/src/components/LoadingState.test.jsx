import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import LoadingState, { LoadingStateView } from './LoadingState.jsx';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function advance(milliseconds) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

describe('LoadingState', () => {
  it('states the task immediately and delays decorative activity for one second', () => {
    const { container } = render(<LoadingState label="Loading the schedule…" />);
    const status = screen.getByRole('status');
    const copy = screen.getByText('Loading the schedule…');
    expect(copy.closest('[aria-hidden="true"]')).toBeInTheDocument();
    expect(status).toBeEmptyDOMElement();
    expect(container.querySelector('.held-figure')).toBeNull();
    advance(999);
    expect(status).toBeEmptyDOMElement();
    expect(container.querySelector('.held-figure')).toBeNull();
    advance(1);
    const activity = container.querySelector('.held-figure');
    expect(activity).toHaveAttribute('aria-hidden', 'true');
    expect(copy.closest('[aria-hidden="true"]')).toBeNull();
    expect(status).not.toContainElement(activity);
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toBe('Loading the schedule…');
  });

  it('says a late wait in Spanish on a Spanish page', () => {
    render(<LanguageContext.Provider value={{ ...englishLanguage, language: 'es', text: (_en, es) => es }}>
      <LoadingState label="Cargando…" rows={0} />
    </LanguageContext.Provider>);
    advance(1000);
    advance(9000);
    expect(screen.getByRole('status')).toHaveTextContent('Esto está tardando más de lo habitual.');
    expect(document.body).not.toHaveTextContent('longer than usual');
  });

  it('says the current stage in the new language after a language switch', () => {
    const spanish = { ...englishLanguage, language: 'es', text: (_en, es) => es };
    const view = (language, label) => (
      <LanguageContext.Provider value={language}><LoadingState label={label} rows={0} /></LanguageContext.Provider>
    );
    const { rerender } = render(view(englishLanguage, 'Loading…'));
    advance(1000);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    rerender(view(spanish, 'Cargando…'));
    expect(screen.getByRole('status')).toHaveTextContent('Cargando…');
    advance(9000);
    expect(screen.getByRole('status')).toHaveTextContent('Esto está tardando más de lo habitual.');
    rerender(view(englishLanguage, 'Loading…'));
    expect(screen.getByRole('status')).toHaveTextContent('This is taking longer than usual.');
    expect(screen.getByRole('status')).not.toHaveTextContent('Esto');
  });

  it('drops the block padding for a status that stands in its result line', () => {
    const { container, rerender } = render(<LoadingStateView label="Checking submissions…" rows={0} />);
    expect(container.querySelector('.loading-state')).toHaveClass('py-xl');
    rerender(<LoadingStateView inline label="Checking submissions…" rows={0} />);
    expect(container.querySelector('.loading-state')).not.toHaveClass('py-xl');
  });

  it('updates the same polite status after ten seconds and after a minute', () => {
    const { container } = render(<LoadingState label="Loading the schedule…" />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveAttribute('aria-atomic', 'true');
    const mutations = new MutationObserver(() => {});
    mutations.observe(status, { childList: true, characterData: true, subtree: true });
    expect(status).toBeEmptyDOMElement();
    for (const [elapsed, message] of [
      [1000, 'Loading the schedule…'],
      [9000, 'This is taking longer than usual. We’re still waiting for a response.'],
      [50000, 'We haven’t received a result after a minute. You can keep waiting.'],
    ]) {
      advance(elapsed - 1);
      expect(mutations.takeRecords()).toHaveLength(0);
      advance(1);
      expect(screen.getByRole('status')).toBe(status);
      expect(status.textContent).toBe(message);
      expect(mutations.takeRecords()).toHaveLength(1);
    }
    mutations.disconnect();
    expect(container.querySelector('.loading-status')).toHaveAttribute('data-loading-stage', 'prolonged');
    expect(container.querySelector('.loading-status__label').closest('[aria-hidden="true"]')).toBeNull();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(status.textContent).not.toContain('%');
  });

  it('offers retry only when a caller explicitly supplies it, and starts a new wait', () => {
    const onRetry = vi.fn();
    const { container } = render(<LoadingState label="Loading the schedule…" onRetry={onRetry} />);
    advance(59999);
    expect(screen.queryByRole('button', { name: 'Try loading again' })).not.toBeInTheDocument();
    advance(1);
    fireEvent.click(screen.getByRole('button', { name: 'Try loading again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Try loading again' })).not.toBeInTheDocument();
    expect(container.querySelector('.held-figure')).toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    advance(1000);
    expect(container.querySelector('.held-figure')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Loading the schedule…');
  });

  it('keeps waiting without suggesting an implicit reload when no retry is supplied', () => {
    render(<LoadingState label="Loading the schedule…" />);
    advance(60000);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('You can keep waiting.');
  });

  it('keeps a reserved block silent until recovery without taking the visible figure', () => {
    const heldUp = vi.fn();
    globalThis.addEventListener('eventrunner:held-up', heldUp);
    try {
      const { container } = render(<LoadingState placeholder={<div data-testid="reserved-block" />} recover onRetry={() => {}} />);
      advance(10_000);
      expect(screen.getByTestId('reserved-block')).toBeInTheDocument();
      expect(container.querySelector('.held-figure')).toBeNull();
      expect(heldUp).not.toHaveBeenCalled();

      advance(50_000);
      expect(screen.queryByTestId('reserved-block')).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent('This is taking longer than a minute.');
      expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
      expect(heldUp).not.toHaveBeenCalled();
    } finally {
      globalThis.removeEventListener('eventrunner:held-up', heldUp);
    }
  });

  it('clears every scheduled update when content replaces the loader', () => {
    const { rerender, container } = render(<LoadingState label="Loading the schedule…" />);
    expect(vi.getTimerCount()).toBe(3);
    advance(1000);
    expect(container.querySelector('.held-figure')).toBeInTheDocument();
    rerender(<h2>The schedule</h2>);
    expect(vi.getTimerCount()).toBe(0);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(container.querySelector('.held-figure')).toBeNull();
  });

  it('clears a settled result when the current result changes without a new wait', () => {
    const empty = 'You have no tickets for this account.';
    const { rerender } = render(<LoadingState label="Loading your tickets…" completion="" />);
    const status = screen.getByRole('status');
    advance(400);
    rerender(<LoadingState active={false} label="Loading your tickets…" completion={empty} />);
    expect(status).toHaveTextContent(empty);
    rerender(<LoadingState active={false} label="Loading your tickets…" completion="Your tickets are ready." />);
    expect(status).toBeEmptyDOMElement();
    rerender(<LoadingState active={false} label="Loading your tickets…" completion={empty} />);
    expect(status).toBeEmptyDOMElement();
  });

  it('marks only a page load, and only while it waits, so an action leaves the footer', () => {
    const { container, rerender } = render(<LoadingState pageLoad label="Loading the page…" />);
    expect(container.querySelector('[data-loading-stage]')).toHaveAttribute('data-page-load');
    rerender(<LoadingState pageLoad active={false} label="Loading the page…" />);
    expect(container.querySelector('[data-page-load]')).toBeNull();
    rerender(<LoadingState label="Downloading the schedule…" rows={0} />);
    expect(container.querySelector('[data-loading-stage]')).not.toHaveAttribute('data-page-load');
  });

  it.each(['rows', 'schedule', 'directory'])('keeps %s placeholders decorative and reserves the requested rows', (shape) => {
    const { container } = render(<LoadingState label="Loading the schedule…" shape={shape} rows={3} />);
    const reserved = container.querySelector('.loading-state__placeholder');
    expect(reserved).toHaveAttribute('data-loading-shape', shape);
    expect(reserved).toHaveAttribute('aria-hidden', 'true');
    expect(reserved.querySelectorAll('.loading-state__row')).toHaveLength(3);
    expect(reserved.textContent).toBe('');
    expect(reserved.querySelector('a, button, input, [tabindex]')).toBeNull();
    expect(screen.getByRole('status')).not.toContainElement(reserved);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('can render only the task label without reserving content space', () => {
    const { container } = render(<LoadingState label="Loading the schedule…" rows={0} />);
    expect(container.querySelector('.loading-state__placeholder')).toBeNull();
    expect(screen.getByText('Loading the schedule…')).toBeVisible();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('previews the same layout and late explanation without starting request timers', () => {
    const { container } = render(<LoadingStateView label="Loading the schedule…" shape="directory" stage="prolonged" still />);
    expect(container.querySelector('.loading-state')).toHaveAttribute('data-loading-shape', 'directory');
    expect(screen.getByText(/after a minute/)).toBeVisible();
    expect(screen.queryByRole('status')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('two page-level waits on one route (PR 1874 review)', () => {
  it('retrying one keeps the other on its clock, and the route stays open and settles once', async () => {
    const { createRouteAttempt, RouteLoadingContext } = await import('../lib/routeLoading.jsx');
    const { createLoadingClock } = await import('../lib/useLoadingStage.js');
    const attempt = createRouteAttempt(createLoadingClock());
    attempt.committed = true;
    attempt.onSettle = vi.fn();
    const page = (directory, feed) => (
      <RouteLoadingContext.Provider value={attempt}>
        <div data-testid="directory"><LoadingState pageLoad active={directory} label="Loading the directory…" recover onRetry={() => {}} /></div>
        <div data-testid="feed"><LoadingState pageLoad active={feed} label="Loading the feed…" recover onRetry={() => {}} /></div>
      </RouteLoadingContext.Provider>
    );
    const { rerender } = render(page(true, true));
    advance(60_000);
    const directory = screen.getByTestId('directory');
    const feed = screen.getByTestId('feed');
    expect(directory.querySelector('button')).toHaveTextContent('Try again');
    expect(feed.querySelector('button')).toHaveTextContent('Try again');

    fireEvent.click(directory.querySelector('button'));
    // The page renders again, as it does when the retried read starts.
    rerender(page(true, true));
    // The retried wait starts again; the feed, not retried, keeps its stalled state.
    expect(directory).not.toHaveTextContent('Try again');
    expect(feed.querySelector('button')).toHaveTextContent('Try again');
    expect(screen.getByTestId('directory').querySelector('[data-loading-stage]')).toHaveAttribute('data-loading-stage', 'initial');
    expect(feed.querySelector('[data-loading-stage]')).toHaveAttribute('data-loading-stage', 'prolonged');
    // Both waits still hold the route open.
    expect(attempt.open).toBe(2);
    expect(attempt.settled).toBe(false);

    rerender(page(false, true));
    await act(async () => {});
    expect(attempt.settled).toBe(false);
    rerender(page(false, false));
    await act(async () => {});
    expect(attempt.settled).toBe(true);
    expect(attempt.onSettle).toHaveBeenCalledTimes(1);
  });
});

describe('a page-level wait across navigations (PR 1874 review)', () => {
  it('starts on the new route attempt’s clock when the reader navigates while it is still open', async () => {
    const { createRouteAttempt, RouteLoadingContext } = await import('../lib/routeLoading.jsx');
    const { createLoadingClock } = await import('../lib/useLoadingStage.js');
    const first = createRouteAttempt(createLoadingClock());
    first.committed = true;
    const page = (attempt) => (
      <RouteLoadingContext.Provider value={attempt}>
        <LoadingState pageLoad label="Loading the profile…" recover onRetry={() => {}} />
      </RouteLoadingContext.Provider>
    );
    const { rerender, container } = render(page(first));
    advance(50_000);
    expect(container.querySelector('[data-loading-stage]')).toHaveAttribute('data-loading-stage', 'slow');
    const second = createRouteAttempt(createLoadingClock());
    second.committed = true;
    rerender(page(second));
    expect(container.querySelector('[data-loading-stage]')).toHaveAttribute('data-loading-stage', 'initial');
    advance(10_000);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

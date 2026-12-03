import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { AdminLoadingState } from './adminChrome.jsx';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('AdminLoadingState', () => {
  it('uses the shared delayed activity and stable explanation without a reload action', () => {
    const { container, unmount } = render(<AdminLoadingState label="Loading event figures…" />);
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    expect(screen.getByText('Loading event figures…')).toBeVisible();
    expect(container.querySelector('.loading-status__activity')).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    expect(container.querySelector('.loading-status__activity')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('status')).toBe(status);
    act(() => vi.advanceTimersByTime(9000));
    expect(status).toHaveTextContent('longer than usual');
    act(() => vi.advanceTimersByTime(50000));
    expect(status).toHaveTextContent('after a minute');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])('keeps the keyboard focus in the loading state after Try again (quiet %s)', (quiet) => {
    const onRetry = vi.fn();
    render(<AdminLoadingState label="Loading event figures…" quiet={quiet} onRetry={onRetry} />);
    act(() => vi.advanceTimersByTime(10000));
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    act(() => retry.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toHaveTextContent('Loading event figures…');
    expect(document.activeElement).toHaveClass('admin-loading-state');
    expect(document.activeElement).not.toHaveClass('sr-only');
    expect(document.activeElement).toHaveAttribute('data-focus-ring');
  });

  it('keeps a quiet state hidden after a pointer press on Try again', () => {
    const { container } = render(<AdminLoadingState label="Loading event figures…" quiet onRetry={() => {}} />);
    act(() => vi.advanceTimersByTime(10000));
    act(() => screen.getByRole('button', { name: 'Try again' }).click());
    expect(container).toBeEmptyDOMElement();
  });

  it('leaves the focus alone when Try again is pressed without it', () => {
    render(<><button type="button">Elsewhere</button><AdminLoadingState label="Loading event figures…" onRetry={() => {}} /></>);
    act(() => vi.advanceTimersByTime(10000));
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    act(() => screen.getByRole('button', { name: 'Try again' }).click());
    expect(document.activeElement).toBe(elsewhere);
  });
});

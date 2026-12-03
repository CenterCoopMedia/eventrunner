// The unpublished count mark (PendingChangesCount.jsx): the view drawn
// without the shell's count document, and the shell mark on each route.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { subscribePendingCounts } from '../pendingCountsSource.js';
import { PendingChangesProvider } from '../PendingChangesContext.jsx';
import PendingChangesCount, { PendingChangesCountView } from './PendingChangesCount.jsx';

const { call } = vi.hoisted(() => ({ call: vi.fn(async () => ({ ok: true })) }));
vi.mock('../adminApi.js', () => ({ useAdminApi: () => call }));

const draw = (props) => render(<MemoryRouter><PendingChangesCountView {...props} /></MemoryRouter>);

describe('the unpublished count mark', () => {
  it('keeps an empty slot at zero', () => {
    const { container } = draw({ total: 0 });
    expect(container.querySelector('.admin-pending-count')).not.toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('names the count as a sentence, shows the number, and opens the list', () => {
    draw({ total: 3 });
    const link = screen.getByRole('link', { name: '3 unpublished changes' });
    expect(link).toHaveAttribute('href', '/admin/unpublished');
    expect(link).toHaveTextContent('3');
    draw({ total: 1 });
    expect(screen.getByRole('link', { name: '1 unpublished change' })).toBeInTheDocument();
  });

  it('shows 99+ for a large count and still names the exact figure', () => {
    draw({ total: 140 });
    const link = screen.getByRole('link', { name: '140 unpublished changes' });
    expect(link).toHaveTextContent('99+');
  });

  it('shows the words in a tooltip on focus and hides them on Escape', () => {
    draw({ total: 12 });
    fireEvent.focus(screen.getByRole('link', { name: '12 unpublished changes' }));
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('12 unpublished changes');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull();
  });

  it('keeps the tooltip while the pointer moves onto it', () => {
    vi.useFakeTimers();
    try {
      draw({ total: 4 });
      const link = screen.getByRole('link', { name: '4 unpublished changes' });
      fireEvent.pointerEnter(link);
      fireEvent.pointerLeave(link);
      const tooltip = screen.getByRole('tooltip', { hidden: true });
      fireEvent.pointerEnter(tooltip);
      act(() => { vi.advanceTimersByTime(500); });
      expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('4 unpublished changes');
      fireEvent.pointerLeave(tooltip);
      act(() => { vi.advanceTimersByTime(500); });
      expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

});

describe('the shell mark on each route', () => {
  let listener;
  beforeEach(() => {
    vi.mocked(subscribePendingCounts).mockClear().mockImplementation((initialize, onNext) => {
      listener = onNext;
      return () => {};
    });
  });

  function drawAt(path) {
    const view = render(
      <MemoryRouter initialEntries={[path]}>
        <PendingChangesProvider><PendingChangesCount /></PendingChangesProvider>
      </MemoryRouter>,
    );
    act(() => listener({ cmsContent: 1, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0 }));
    return view;
  }
  const mark = () => screen.queryByRole('link', { name: '1 unpublished change' });

  it('has no mark on the Unpublished changes page under every spelling the router serves', () => {
    for (const path of [
      '/admin/unpublished',
      '/admin/unpublished/',
      '/admin/Unpublished',
      '/ADMIN/UNPUBLISHED',
      '/admin/%75npublished',
      '/admin/%75npublished/',
      '/%41dmin/%75npublished',
    ]) {
      const { unmount } = drawAt(path);
      expect(mark(), path).toBeNull();
      unmount();
    }
  });

  it('shows the mark on other pages, an encoded slash and a bad escape', () => {
    for (const path of ['/admin/pages', '/admin/%70ages', '/admin/unpublished%2F', '/admin/%E0%A4%A']) {
      const { unmount } = drawAt(path);
      expect(mark(), path).not.toBeNull();
      unmount();
    }
  });
});

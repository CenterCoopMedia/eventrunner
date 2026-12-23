import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AnnouncementBanners from './AnnouncementBanners.jsx';

let report = () => {};
vi.mock('../lib/announcementsSource.js', () => ({
  subscribeAnnouncements: vi.fn((onNext) => {
    report = onNext;
    return () => {};
  }),
}));

describe('AnnouncementBanners', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-02T14:00:00.000Z'));
  });

  it('shows every active row, sanitizes stored text and links, and excludes inactive rows', () => {
    render(<AnnouncementBanners />);
    act(() => report([
      {
        id: 'active',
        message: '<script>Use the east entrance.</script>',
        level: 'urgent',
        startsAt: '2026-10-02T13:00:00.000Z',
        endsAt: '2026-10-02T15:00:00.000Z',
        link: { url: 'https://example.org/details', label: '<b>Read details</b>' },
      },
      {
        id: 'future',
        message: 'Later',
        level: 'info',
        startsAt: '2026-10-02T16:00:00.000Z',
        endsAt: '2026-10-02T17:00:00.000Z',
      },
      {
        id: 'unsafe-link',
        message: 'Registration update',
        level: 'info',
        startsAt: '2026-10-02T13:00:00.000Z',
        endsAt: '2026-10-02T15:00:00.000Z',
        link: { url: 'javascript:alert(1)', label: 'Unsafe' },
      },
    ]));

    expect(screen.getByRole('alert')).toHaveTextContent('Use the east entrance.');
    expect(screen.getByRole('alert')).not.toHaveTextContent('script');
    expect(screen.getByRole('link', { name: /Read details/ })).toHaveAttribute(
      'href',
      'https://example.org/details',
    );
    expect(screen.getByText('Registration update')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Unsafe' })).toBeNull();
    expect(screen.queryByText('Later')).toBeNull();
  });

  it('keeps its height free at the end of the page, and gives it back', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(150);
    vi.stubGlobal('requestAnimationFrame', (run) => { run(); return 0; });
    let resize;
    vi.stubGlobal('ResizeObserver', class { constructor(run) { resize = run; } observe() {} disconnect() {} });
    const kept = () => document.documentElement.style.getPropertyValue('--window-notices-height');
    const late = { id: 'late', message: 'Late notice', level: 'info', startsAt: '2026-10-02T13:00:00.000Z', endsAt: '2026-10-02T15:00:00.000Z' };
    const { container } = render(<AnnouncementBanners />);
    expect(container).toBeEmptyDOMElement();
    act(() => report([late]));
    expect(kept()).toBe('150px');
    height.mockReturnValue(0);
    act(() => resize());
    expect(kept()).toBe('0px');
    act(() => report([]));
    expect(kept()).toBe('');

    // A browser that cannot watch an element's size measures a notice on arrival.
    vi.stubGlobal('ResizeObserver', undefined);
    height.mockReturnValue(120);
    act(() => report([late]));
    expect(kept()).toBe('120px');
    vi.unstubAllGlobals();
    height.mockRestore();
  });

  it('stays dismissed in this browser while another active row remains visible', () => {
    render(<AnnouncementBanners />);
    act(() => report([
      {
        id: 'first', message: 'First notice', level: 'info',
        startsAt: '2026-10-02T13:00:00.000Z', endsAt: '2026-10-02T15:00:00.000Z',
      },
      {
        id: 'second', message: 'Second notice', level: 'info',
        startsAt: '2026-10-02T13:30:00.000Z', endsAt: '2026-10-02T15:00:00.000Z',
      },
    ]));
    const firstBar = screen.getByText('First notice').closest('[role="status"]');
    fireEvent.click(firstBar.querySelector('button'));
    expect(screen.queryByText('First notice')).toBeNull();
    expect(screen.getByText('Second notice')).toBeInTheDocument();
    expect(localStorage.length).toBe(1);
  });

  it('shows an edited announcement while the unchanged revision stays dismissed', () => {
    const original = {
      id: 'same-record', message: 'Use the east entrance.', level: 'info',
      startsAt: '2026-10-02T13:00:00.000Z', endsAt: '2026-10-02T15:00:00.000Z',
      link: null,
    };
    render(<AnnouncementBanners />);
    act(() => report([original]));
    fireEvent.click(screen.getByText(original.message).closest('[role="status"]').querySelector('button'));

    act(() => report([{ ...original }]));
    expect(screen.queryByText(original.message)).toBeNull();

    act(() => report([{
      ...original,
      message: 'Use the west entrance.',
      level: 'urgent',
    }]));
    expect(screen.getByRole('alert')).toHaveTextContent('Use the west entrance.');
  });
});

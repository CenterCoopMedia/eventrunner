import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import AdminClosedSiteNotice from './AdminClosedSiteNotice.jsx';

const launch = vi.hoisted(() => ({ snapshot: false, live: false }));
vi.mock('../../lib/launchSource.js', () => ({
  snapshotComingSoon: () => launch.snapshot,
  useLaunchState: () => ({ comingSoon: launch.live, updatedAt: null, answered: true }),
}));

const CLOSED = /Your site is still closed\. Visitors see only the coming-soon page/;
const show = (path = '/admin/events') => render(<MemoryRouter initialEntries={[path]}><AdminClosedSiteNotice /></MemoryRouter>);

describe('AdminClosedSiteNotice', () => {
  beforeEach(() => { launch.snapshot = false; launch.live = false; });

  it('says that a closed site shows visitors nothing published, and leads to the page that opens it', () => {
    launch.snapshot = true;
    launch.live = true;
    show();
    expect(screen.getByText(CLOSED).querySelector('a')).toHaveAttribute('href', '/admin/unpublished');
    expect(screen.getByRole('link', { name: 'Open the site' })).toBeInTheDocument();
  });

  it('goes once the live document says the site is open', () => {
    launch.snapshot = true;
    show();
    expect(screen.queryByText(CLOSED)).not.toBeInTheDocument();
  });

  it('does not appear after the first frame when only the live document says closed', () => {
    launch.live = true;
    show();
    expect(screen.queryByText(CLOSED)).not.toBeInTheDocument();
  });

  it('stays off the page that has the Open the site button', () => {
    launch.snapshot = true;
    launch.live = true;
    show('/admin/unpublished');
    expect(screen.queryByText(CLOSED)).not.toBeInTheDocument();
  });
});

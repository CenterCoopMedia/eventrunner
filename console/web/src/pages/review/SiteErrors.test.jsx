import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callApi } from '../../api.js';
import { renderPage } from '../../test/renderPage.jsx';
import SiteErrors from './SiteErrors.jsx';

vi.mock('../../api.js', () => ({ callApi: vi.fn() }));
const site = (overrides = {}) => ({ id: 'event-one', appId: 'a1', name: 'Local Summit', state: 'ok', late: false,
  triedAt: '2026-12-23T12:00:00Z', checkedAt: '2026-12-23T12:00:00Z', open: 120, newInLastDay: 2, listed: 100,
  groups: [{ kind: 'client-error', route: '/admin/*', count: 100, lastSeenAt: '2026-12-23T11:00:00Z', resolve: { state: 'open' } }], ...overrides });
const neverRead = { checkedAt: null, open: undefined, newInLastDay: undefined, listed: undefined, groups: undefined };
const page = () => renderPage(<SiteErrors />, { path: '/review/site-errors', route: '/review/site-errors' });
const card = async (name) => (await screen.findByRole('heading', { name })).closest('li');
beforeEach(() => { callApi.mockResolvedValue({ sites: [site()], waiting: false }); });
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('SiteErrors', () => {
  it('shows the counts, the check time and the errors by kind and page', async () => {
    page();
    const row = within(await card('Local Summit'));
    expect(row.getByRole('link', { name: 'Local Summit' })).toHaveAttribute('href', '/review/a1');
    expect(row.getByText('2 errors new in 24 hours')).toBeInTheDocument();
    expect(row.getByText(/120 open/)).toBeInTheDocument();
    expect(row.getByText(/^Checked 23 December 2026/)).toBeInTheDocument();
    expect(row.getByText('Counts cover the newest 100 open errors.')).toBeInTheDocument();
    expect(row.getByText(/100 × client-error on \/admin\/\* · Last seen/)).toBeInTheDocument();
  });

  it('keeps the last good numbers beside a failed check', async () => {
    callApi.mockResolvedValue({ sites: [site({ state: 'no-answer', triedAt: '2026-12-23T12:30:00Z' })], waiting: false });
    page();
    const row = within(await card('Local Summit'));
    expect(row.getByText(/Could not check this site\. Last tried .* The numbers below are from the last check that worked\./)).toBeInTheDocument();
    expect(row.getByText('2 errors new in 24 hours')).toBeInTheDocument();
  });

  it.each([['too-old', /Not available: this site needs a newer version\./], ['no-answer', /Could not check this site\./]])(
    'never shows a count for a site that was never read (%s)', async (state, text) => {
      callApi.mockResolvedValue({ sites: [site({ ...neverRead, state })], waiting: false });
      page();
      const row = await card('Local Summit');
      expect(row).toHaveTextContent(text);
      expect(row).not.toHaveTextContent(/No new errors|open|numbers below/);
    },
  );

  it('says when the check itself has stopped', async () => {
    callApi.mockResolvedValue({ sites: [site({ late: true, newInLastDay: 0 })], waiting: false });
    page();
    expect(await screen.findByText(/The check has not run since 23 December 2026/)).toBeInTheDocument();
  });

  it('starts one check for a double press and clears the notice when the new numbers are in', async () => {
    vi.useFakeTimers();
    page();
    await act(async () => {});
    callApi.mockImplementation(async (name) => (name === 'listSiteErrors' ? { sites: [site()], waiting: true } : { requested: true }));
    const button = screen.getByRole('button', { name: 'Check now' });
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(callApi.mock.calls.filter(([name]) => name === 'checkSiteErrors')).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByRole('status')).toHaveTextContent('Checking the sites.');
    callApi.mockResolvedValue({ sites: [site({ newInLastDay: 0 })], waiting: false });
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByText(/No new errors in 24 hours/)).toBeInTheDocument();
  });

  it('shows why a check did not start and keeps the numbers', async () => {
    callApi.mockImplementation(async (name) => {
      if (name === 'checkSiteErrors') throw new Error('The check did not start now. The next one runs within 10 minutes.');
      return { sites: [site()], waiting: false };
    });
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The next one runs within 10 minutes.');
    expect(screen.getByText(/120 open/)).toBeInTheDocument();
  });

  const withGroup = (resolve) => ({ sites: [site({ groups: [{ kind: 'client-error', route: '/schedule', count: 3, lastSeenAt: '2026-12-23T11:00:00Z', resolve }] })], waiting: false });

  it('asks before it resolves, sends what the page showed once, and shows that it waits', async () => {
    callApi.mockResolvedValue(withGroup({ state: 'open' }));
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Resolve client-error on /schedule for Local Summit' }));
    const confirm = within(screen.getByRole('group', { name: 'Resolve client-error on /schedule' }));
    expect(confirm.getByText(/Mark every open client-error on \/schedule up to 23 December 2026.* as resolved on Local Summit\? Later ones stay open\./)).toBeInTheDocument();
    expect(callApi).not.toHaveBeenCalledWith('resolveSiteErrors', expect.anything());
    callApi.mockImplementation(async (name) => (name === 'listSiteErrors' ? { ...withGroup({ state: 'waiting' }), waiting: true } : { requested: true }));
    const button = confirm.getByRole('button', { name: 'Resolve' });
    expect(button).toHaveFocus();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText(/Waiting for the site to resolve these/)).toBeInTheDocument();
    expect(callApi.mock.calls.filter(([name]) => name === 'resolveSiteErrors')).toEqual([
      ['resolveSiteErrors', { site: 'event-one', route: '/schedule', seenAt: '2026-12-23T12:00:00Z' }],
    ]);
    expect(screen.queryByRole('button', { name: /^Resolve/ })).not.toBeInTheDocument();
  });

  it('keeps the errors when the answer is no, and returns the focus', async () => {
    callApi.mockResolvedValue(withGroup({ state: 'open' }));
    page();
    fireEvent.click(await screen.findByRole('button', { name: /^Resolve client-error/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep open' }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /^Resolve client-error/ })).toHaveFocus());
    expect(callApi).not.toHaveBeenCalledWith('resolveSiteErrors', expect.anything());
  });

  it('says when resolved errors came back and when a site cannot resolve from here', async () => {
    callApi.mockResolvedValue(withGroup({ state: 'open', cameBackAfter: '2026-12-22T10:00:00Z' }));
    const { unmount } = page();
    expect(await screen.findByText(/New since the errors up to 22 December 2026.* were resolved\./)).toBeInTheDocument();
    unmount();
    callApi.mockResolvedValue(withGroup({ state: 'refused' }));
    page();
    expect(await screen.findByText(/could not be resolved from here: this site needs a newer version/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Resolve client-error/ })).toBeInTheDocument();
  });

  it('gives an alert about one thing on the site no Resolve button', async () => {
    callApi.mockResolvedValue({ sites: [site({ groups: [{ kind: 'warning', route: null, count: 1, lastSeenAt: null }] })], waiting: false });
    page();
    expect(await screen.findByText(/An error with no Resolve button is about one thing on the site/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Resolve/ })).not.toBeInTheDocument();
  });
});

// The shell's unpublished count (PendingChangesContext.jsx): one count
// document listener, owned and closed by the provider.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { subscribeDirtyDrafts } from './pendingChangesSource.js';
import { subscribePendingCounts } from './pendingCountsSource.js';
import { PendingChangesProvider, resetPendingCountReportForTest, usePendingChanges } from './PendingChangesContext.jsx';
import { isClientErrorReportingEnabled } from '../lib/errorReporting.js';
import { reportClientError } from '../lib/clientErrorReport.js';

vi.mock('../lib/errorReporting.js', () => ({
  isClientErrorReportingEnabled: vi.fn(() => true),
}));
vi.mock('../lib/clientErrorReport.js', () => ({
  reportClientError: vi.fn(async () => true),
}));

const { call } = vi.hoisted(() => ({ call: vi.fn(async () => ({ ok: true })) }));
vi.mock('./adminApi.js', () => ({ useAdminApi: () => call }));

const ALL = ['cmsContent', 'cmsPages', 'cmsSchedule', 'cmsOrganizations', 'cmsUpdates', 'cmsTimeline', 'cmsEvents'];
const counts = (values = {}) => Object.fromEntries(ALL.map((id) => [id, values[id] ?? 0]));
let listener;
const detach = vi.fn();

beforeEach(() => {
  resetPendingCountReportForTest();
  vi.mocked(reportClientError).mockClear();
  vi.mocked(isClientErrorReportingEnabled).mockReturnValue(true);
  listener = null;
  detach.mockClear();
  call.mockClear();
  vi.mocked(subscribeDirtyDrafts).mockClear();
  vi.mocked(subscribePendingCounts).mockClear().mockImplementation((initialize, onNext, onError) => {
    listener = { initialize, onNext, onError };
    return detach;
  });
});

function Probe() {
  const value = usePendingChanges();
  return <output data-ready={String(value.ready)} data-total={value.total}>{value.sentence}</output>;
}

describe('the shell count', () => {
  it('opens one subscription, supplies an authenticated initializer, and closes it', async () => {
    const { unmount } = render(<PendingChangesProvider><Probe /></PendingChangesProvider>);
    expect(subscribePendingCounts).toHaveBeenCalledTimes(1);
    await listener.initialize();
    expect(call).toHaveBeenCalledWith('cmsEnsurePendingCounts', {});
    unmount();
    expect(detach).toHaveBeenCalledTimes(1);
  });

  it('is never ready outside a provider', () => {
    const { container } = render(<Probe />);
    expect(container.querySelector('output')).toHaveAttribute('data-ready', 'false');
    expect(container.querySelector('output')).toHaveAttribute('data-total', '0');
  });

  it('is ready only after the document arrives, without holding full rows', () => {
    const { container } = render(<PendingChangesProvider><Probe /></PendingChangesProvider>);
    const output = container.querySelector('output');
    expect(output).toHaveAttribute('data-ready', 'false');
    act(() => listener.onNext(counts({ cmsPages: 2001, cmsSchedule: 3 })));
    expect(output).toHaveAttribute('data-ready', 'true');
    expect(output).toHaveAttribute('data-total', '2004');
    expect(subscribeDirtyDrafts).not.toHaveBeenCalled();
  });

  it('reports a count that keeps failing once per session, and shows the organizer nothing', () => {
    const { container, unmount } = render(<PendingChangesProvider><Probe /></PendingChangesProvider>);
    const failure = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
    act(() => listener.onError(failure));
    // One failure can be a blip the retry heals.
    expect(reportClientError).not.toHaveBeenCalled();
    act(() => listener.onError(failure));
    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportClientError).mock.calls[0][0]).toMatchObject({
      context: { source: 'pending-count', code: 'permission-denied' },
    });
    expect(container.querySelector('output')).toHaveAttribute('data-ready', 'false');
    act(() => listener.onError(failure));
    unmount();
    render(<PendingChangesProvider><Probe /></PendingChangesProvider>);
    act(() => listener.onError(failure));
    act(() => listener.onError(failure));
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it('reports the next lasting failure when a report did not arrive, and not one in flight', async () => {
    let deliver;
    vi.mocked(reportClientError)
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(() => new Promise((resolve) => { deliver = resolve; }));
    render(<PendingChangesProvider><Probe /></PendingChangesProvider>);
    const failure = new Error('unavailable');
    act(() => listener.onError(failure));
    act(() => listener.onError(failure));
    expect(reportClientError).toHaveBeenCalledTimes(1);
    // The report was not delivered: the next failure in the run reports again.
    await act(async () => {});
    act(() => listener.onError(failure));
    expect(reportClientError).toHaveBeenCalledTimes(2);
    // While that report is in flight, and after it arrives, nothing more is sent.
    act(() => listener.onError(failure));
    expect(reportClientError).toHaveBeenCalledTimes(2);
    await act(async () => { deliver(true); });
    act(() => listener.onError(failure));
    expect(reportClientError).toHaveBeenCalledTimes(2);
  });

  it('starts counting failures again after a count arrives', () => {
    render(<PendingChangesProvider><Probe /></PendingChangesProvider>);
    act(() => listener.onError(new Error('blip')));
    act(() => listener.onNext(counts({ cmsPages: 1 })));
    act(() => listener.onError(new Error('blip')));
    expect(reportClientError).not.toHaveBeenCalled();
  });
});

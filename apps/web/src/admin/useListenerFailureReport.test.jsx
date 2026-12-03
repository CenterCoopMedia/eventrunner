import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('../lib/errorReporting.js', () => ({
  isClientErrorReportingEnabled: () => true,
}));
vi.mock('../lib/clientErrorReport.js', () => ({
  reportClientError: vi.fn(() => Promise.resolve(true)),
}));

const { reportClientError } = await import('../lib/clientErrorReport.js');
const {
  LISTENER_REPORT_DELAY_MS,
  nothingToPublishMessage,
  resetListenerFailureReportsForTest,
  useListMayBeStale,
  useListenerFailureReport,
} = await import('./useListenerFailureReport.js');
const { isServerDelivery, noteAdminWrite, readStamp } = await import('./adminWriteClock.js');

function renderReport(source, initial) {
  return renderHook((props) => useListenerFailureReport(source, props), { initialProps: initial });
}

describe('useListenerFailureReport', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reportClientError.mockClear();
    resetListenerFailureReportsForTest();
  });
  afterEach(() => vi.useRealTimers());

  it('shows nothing while rows are on screen and reports a second failure in a row once', () => {
    const { result, rerender } = renderReport('sessions-listener', { error: null, hasRows: true });
    rerender({ error: new Error('one'), hasRows: true });
    expect(result.current).toBe(false);
    expect(reportClientError).not.toHaveBeenCalled();
    rerender({ error: new Error('two'), hasRows: true });
    rerender({ error: new Error('three'), hasRows: true });
    expect(result.current).toBe(false);
    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(reportClientError.mock.calls[0][0].context.source).toBe('sessions-listener');
  });

  it('does not report a single failure that recovers from the server', () => {
    const { rerender } = renderReport('feedback-listener', { error: new Error('blip'), hasRows: true, lastServerRead: readStamp() });
    rerender({ error: null, hasRows: true, lastServerRead: readStamp() });
    rerender({ error: new Error('another blip'), hasRows: true, lastServerRead: readStamp() });
    act(() => { vi.advanceTimersByTime(LISTENER_REPORT_DELAY_MS - 1); });
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it('reports a failure that keeps coming back after cached retries', () => {
    const read = readStamp();
    const { rerender } = renderReport('pitches-listener', { error: new Error('denied'), hasRows: true, lastServerRead: read });
    // The retry delivers cached rows (no new server read), then fails again.
    rerender({ error: null, hasRows: true, lastServerRead: read });
    rerender({ error: new Error('denied again'), hasRows: true, lastServerRead: read });
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it('reports a failure that lasts', () => {
    renderReport('pitch-call-config', { error: true, hasRows: true });
    act(() => { vi.advanceTimersByTime(LISTENER_REPORT_DELAY_MS); });
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it('asks for a notice when no rows ever arrived', () => {
    const { result } = renderReport('attendees-listener', { error: new Error('down'), hasRows: false });
    expect(result.current).toBe('blocked');
  });

  it('reports each source once per session', () => {
    for (const source of ['a-listener', 'a-listener', 'b-listener']) {
      const { rerender, unmount } = renderReport(source, { error: new Error('1'), hasRows: true });
      rerender({ error: new Error('2'), hasRows: true });
      unmount();
    }
    expect(reportClientError.mock.calls.map(([report]) => report.context.source)).toEqual(['a-listener', 'b-listener']);
  });

  it('reports the source again after a report the server did not accept', async () => {
    reportClientError.mockResolvedValueOnce(false);
    const first = renderReport('pages-listener', { error: new Error('1'), hasRows: true });
    first.rerender({ error: new Error('2'), hasRows: true });
    first.unmount();
    await act(async () => {});
    const second = renderReport('pages-listener', { error: new Error('3'), hasRows: true });
    second.rerender({ error: new Error('4'), hasRows: true });
    second.unmount();
    await act(async () => {});
    const third = renderReport('pages-listener', { error: new Error('5'), hasRows: true });
    third.rerender({ error: new Error('6'), hasRows: true });
    expect(reportClientError).toHaveBeenCalledTimes(2);
  });

  it('shows a failure after the organizer writes until a server read after the write, even through a cached redelivery', () => {
    const before = readStamp();
    const { result, rerender } = renderHook((props) => useListenerFailureReport('announcements-listener', props), {
      initialProps: { error: null, hasRows: true, lastServerRead: before },
    });
    act(() => { noteAdminWrite(); });
    // A healthy list shows nothing while it catches up.
    expect(result.current).toBe(false);
    rerender({ error: new Error('down'), hasRows: true, lastServerRead: before });
    expect(result.current).toBe('behind');
    // A cached redelivery clears the error but not the warning.
    rerender({ error: null, hasRows: true, lastServerRead: before });
    expect(result.current).toBe('behind');
    // A server read after the write carries it.
    rerender({ error: null, hasRows: true, lastServerRead: readStamp() });
    expect(result.current).toBe(false);
  });

  it('warns after a write when the list failed and came back only from its cache before it', () => {
    const served = readStamp();
    const { result, rerender } = renderHook((props) => useListenerFailureReport('representatives-listener', props), {
      initialProps: { error: null, hasRows: true, lastServerRead: served },
    });
    rerender({ error: new Error('down'), hasRows: true, lastServerRead: served });
    // A cached retry clears the error; no server read yet.
    rerender({ error: null, hasRows: true, lastServerRead: served });
    expect(result.current).toBe(false);
    act(() => { noteAdminWrite(); });
    expect(result.current).toBe('behind');
    rerender({ error: null, hasRows: true, lastServerRead: readStamp() });
    expect(result.current).toBe(false);
  });

  it('warns after a write while a list says one of its listeners is still stale, though its merged read moved', () => {
    const first = readStamp();
    const { result, rerender } = renderHook((props) => useListenerFailureReport('pages-listener', props), {
      initialProps: { error: new Error('both down'), hasRows: true, lastServerRead: first, stale: true },
    });
    // Both came back from their caches; one then came from the server.
    rerender({ error: null, hasRows: true, lastServerRead: readStamp(), stale: true });
    act(() => { noteAdminWrite(); });
    expect(result.current).toBe('behind');
    // The other listener comes from the server after the write.
    rerender({ error: null, hasRows: true, lastServerRead: readStamp(), stale: false });
    expect(result.current).toBe(false);
  });

  it('keeps counting failures until the list says no listener is stale', () => {
    const read = readStamp();
    const { rerender } = renderReport('timeline-listener', { error: new Error('down'), hasRows: true, lastServerRead: read, stale: true });
    // One listener recovers from the server: the merged read moves, but the list is still stale.
    rerender({ error: null, hasRows: true, lastServerRead: readStamp(), stale: true });
    rerender({ error: new Error('down again'), hasRows: true, lastServerRead: readStamp(), stale: true });
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it('keeps the warning while the rows move to a read that still predates the write', () => {
    const older = readStamp();
    const newer = readStamp();
    const { result, rerender } = renderHook((props) => useListenerFailureReport('records-listener', props), {
      initialProps: { error: null, hasRows: true, lastServerRead: newer },
    });
    act(() => { noteAdminWrite(); });
    rerender({ error: new Error('down'), hasRows: true, lastServerRead: older });
    expect(result.current).toBe('behind');
    // Errors cleared and the merged read moved, but not past the write.
    rerender({ error: null, hasRows: true, lastServerRead: newer });
    expect(result.current).toBe('behind');
    rerender({ error: null, hasRows: true, lastServerRead: readStamp() });
    expect(result.current).toBe(false);
  });

  it('counts a list with no server read as older than every write, one made before the page opened included', () => {
    act(() => { noteAdminWrite(); });
    const { result, rerender } = renderHook((props) => useListenerFailureReport('feedback-listener', props), {
      initialProps: { error: null, hasRows: true },
    });
    // Cached rows may be older than the write.
    rerender({ error: new Error('down'), hasRows: true });
    expect(result.current).toBe('behind');
  });

  it('does not count a read that started before the write and answered after it', () => {
    const started = readStamp();
    const { result, rerender } = renderHook((props) => useListenerFailureReport('access-list-refresh', props), {
      initialProps: { error: null, hasRows: true, lastServerRead: undefined },
    });
    act(() => { noteAdminWrite(); });
    // The read that was in flight lands now, stamped with when it started.
    rerender({ error: new Error('reload failed'), hasRows: true, lastServerRead: started });
    expect(result.current).toBe('behind');
  });

  it('counts only a server delivery with nothing pending as a server read', () => {
    expect(isServerDelivery({ fromCache: false, hasPendingWrites: false })).toBe(true);
    expect(isServerDelivery({ fromCache: true, hasPendingWrites: false })).toBe(false);
    expect(isServerDelivery({ fromCache: false, hasPendingWrites: true })).toBe(false);
    expect(isServerDelivery(undefined)).toBe(false);
  });
});

describe('useListMayBeStale', () => {
  it('holds from a failure, through a cached redelivery, until the next server read', () => {
    const served = readStamp();
    const { result, rerender } = renderHook((props) => useListMayBeStale(props), {
      initialProps: { error: null, lastServerRead: served },
    });
    expect(result.current).toBe(false);
    rerender({ error: new Error('down'), lastServerRead: served });
    expect(result.current).toBe(true);
    rerender({ error: null, lastServerRead: served });
    expect(result.current).toBe(true);
    rerender({ error: null, lastServerRead: readStamp() + 1 });
    expect(result.current).toBe(false);
  });

  it('follows the stale flag a list gives over its merged read, for an export or an empty Publish all (issue 1705)', () => {
    const { result, rerender } = renderHook((props) => useListMayBeStale(props), {
      initialProps: { error: new Error('both down'), lastServerRead: readStamp(), stale: true },
    });
    rerender({ error: null, lastServerRead: readStamp() + 1, stale: true });
    expect(result.current).toBe(true);
    rerender({ error: null, lastServerRead: readStamp() + 2, stale: false });
    expect(result.current).toBe(false);
  });

  it('words an empty Publish all as unsure while the list may be stale', () => {
    expect(nothingToPublishMessage(false)).toBe('Nothing is waiting to be published.');
    expect(nothingToPublishMessage(true)).toMatch(/^No draft in this list is waiting to be published\. .*Reload the page to check\.$/);
  });
});

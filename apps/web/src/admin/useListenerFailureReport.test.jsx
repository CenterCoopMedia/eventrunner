import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('../lib/errorReporting.js', () => ({
  isClientErrorReportingEnabled: () => true,
  reportClientError: vi.fn(() => Promise.resolve(true)),
}));

const { reportClientError } = await import('../lib/errorReporting.js');
const {
  LISTENER_REPORT_DELAY_MS,
  resetListenerFailureReportsForTest,
  useCatchUp,
  useListenerFailureReport,
} = await import('./useListenerFailureReport.js');

function renderReport(source, initial) {
  return renderHook(({ error, hasRows }) => useListenerFailureReport(source, { error, hasRows }), { initialProps: initial });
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

  it('does not report a single failure that recovers', () => {
    const { rerender } = renderReport('feedback-listener', { error: new Error('blip'), hasRows: true });
    rerender({ error: null, hasRows: true });
    rerender({ error: new Error('another blip'), hasRows: true });
    act(() => { vi.advanceTimersByTime(LISTENER_REPORT_DELAY_MS - 1); });
    expect(reportClientError).not.toHaveBeenCalled();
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

  it('asks for a notice when a failure leaves the rows behind a change the organizer made, until the next delivery', () => {
    const first = [{ id: 'a' }];
    const { result, rerender } = renderHook(({ rows, error }) => {
      const [behind, noteWrite] = useCatchUp(rows);
      return { noteWrite, shown: useListenerFailureReport('announcements-listener', { error, hasRows: true, behind }) };
    }, { initialProps: { rows: first, error: null } });
    act(() => { result.current.noteWrite(); });
    // A healthy listener shows nothing while it catches up.
    expect(result.current.shown).toBe(false);
    rerender({ rows: first, error: new Error('down') });
    expect(result.current.shown).toBe('behind');
    // The next delivery carries the change.
    rerender({ rows: [...first, { id: 'b' }], error: null });
    rerender({ rows: [...first, { id: 'b' }], error: new Error('down again') });
    expect(result.current.shown).toBe(false);
  });
});

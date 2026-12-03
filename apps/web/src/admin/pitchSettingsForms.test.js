// The pitch settings save bar: the order it saves the forms in.
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { usePitchSettingsForms } from './pitchSettingsForms.js';

/** Registers forms in page order, each with one change, and returns their calls. */
function page(results) {
  const { result } = renderHook(() => usePitchSettingsForms());
  const calls = [];
  const focused = [];
  act(() => {
    for (const [key, ok] of Object.entries(results)) {
      result.current.control.register(key, {
        save: vi.fn(async () => { calls.push(key); return ok; }),
        discard: vi.fn(),
        focus: () => focused.push(key),
        reveal: vi.fn(),
      });
      result.current.control.report(key, { count: 1, busy: false });
    }
  });
  return { result, calls, focused };
}

describe('usePitchSettingsForms', () => {
  it('saves the call form last, so a refused options save leaves intake as it was', async () => {
    const { result, calls } = page({ call: true, options: false, emails: true });
    let saved;
    await act(async () => { saved = await result.current.saveAll(); });
    expect(saved).toBe(false);
    expect(calls).toEqual(['options']);
  });

  it('saves the other forms in page order before the call form, then focuses the first form on the page', async () => {
    const { result, calls, focused } = page({ call: true, options: true, emails: true });
    let saved;
    await act(async () => { saved = await result.current.saveAll(); });
    expect(saved).toBe(true);
    expect(calls).toEqual(['options', 'emails', 'call']);
    expect(focused).toEqual(['call']);
  });
});

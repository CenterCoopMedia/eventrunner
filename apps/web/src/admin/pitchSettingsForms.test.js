// The pitch settings save bar: the order it saves the forms in.
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { usePitchSettingsForms } from './pitchSettingsForms.js';

/** Registers forms in page order, each with one change, and returns their calls. */
function page(forms) {
  const { result } = renderHook(() => usePitchSettingsForms());
  const calls = [];
  const focused = [];
  act(() => {
    for (const [key, { ok, saveLast = false }] of Object.entries(forms)) {
      result.current.control.register(key, {
        save: vi.fn(async () => { calls.push(key); return ok; }),
        discard: vi.fn(),
        focus: () => focused.push(key),
        reveal: vi.fn(),
      });
      result.current.control.report(key, { count: 1, busy: false, saveLast });
    }
  });
  return { result, calls, focused };
}

async function saveAll(result) {
  let saved;
  await act(async () => { saved = await result.current.saveAll(); });
  return saved;
}

describe('usePitchSettingsForms', () => {
  it('saves a form that asks to go last after the others, and stops before it when one refuses', async () => {
    const { result, calls } = page({ call: { ok: true, saveLast: true }, options: { ok: false }, emails: { ok: true } });
    expect(await saveAll(result)).toBe(false);
    expect(calls).toEqual(['options']);
  });

  it('saves the other forms in page order before the last one, then focuses the first form on the page', async () => {
    const { result, calls, focused } = page({ call: { ok: true, saveLast: true }, options: { ok: true }, emails: { ok: true } });
    expect(await saveAll(result)).toBe(true);
    expect(calls).toEqual(['options', 'emails', 'call']);
    expect(focused).toEqual(['call']);
  });

  it('saves a closing call first, so a refused options save does not keep it open', async () => {
    const { result, calls } = page({ call: { ok: true }, options: { ok: false }, emails: { ok: true } });
    expect(await saveAll(result)).toBe(false);
    expect(calls).toEqual(['call', 'options']);
  });
});

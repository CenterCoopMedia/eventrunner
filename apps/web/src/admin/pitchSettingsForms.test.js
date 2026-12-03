// The pitch settings save bar: the order it saves the forms in.
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { usePitchSettingsForms } from './pitchSettingsForms.js';

/** Registers forms in the given order, each with one change, and returns their calls. */
function page(forms) {
  const { result } = renderHook(() => usePitchSettingsForms());
  const calls = [];
  const focused = [];
  act(() => {
    for (const [key, { ok, phase }] of forms) {
      result.current.control.register(key, {
        save: vi.fn(async () => { calls.push(key); return ok; }),
        discard: vi.fn(),
        focus: () => focused.push(key),
        reveal: vi.fn(),
      });
      result.current.control.report(key, { count: 1, busy: false, phase });
    }
  });
  return { result, calls, focused };
}

async function saveAll(result) {
  let saved;
  await act(async () => { saved = await result.current.saveAll(); });
  return saved;
}

// The forms mount as their data arrives, so each case runs in page order and reversed.
const orders = [['page order', (forms) => forms], ['reverse registration', (forms) => [...forms].reverse()]];

describe.each(orders)('usePitchSettingsForms, registered in %s', (_, order) => {
  it('saves an opening call after the options and emails, and stops before it when one refuses', async () => {
    const { result, calls } = page(order([['call', { ok: true, phase: 'last' }], ['options', { ok: false }], ['emails', { ok: true }]]));
    expect(await saveAll(result)).toBe(false);
    expect(calls).toEqual(['options']);
  });

  it('saves the others in page order before an opening call, then focuses the first form on the page', async () => {
    const { result, calls, focused } = page(order([['call', { ok: true, phase: 'last' }], ['options', { ok: true }], ['emails', { ok: true }]]));
    expect(await saveAll(result)).toBe(true);
    expect(calls).toEqual(['options', 'emails', 'call']);
    expect(focused).toEqual(['call']);
  });

  it('saves a closing call first, so a refused email save does not keep it open', async () => {
    const { result, calls } = page(order([['call', { ok: true, phase: 'first' }], ['options', { ok: true }], ['emails', { ok: false }]]));
    expect(await saveAll(result)).toBe(false);
    expect(calls).toEqual(['call', 'options', 'emails']);
  });
});

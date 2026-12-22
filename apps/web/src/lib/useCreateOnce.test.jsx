import { expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useCreateOnce } from './useCreateOnce.js';

const fail = (code) => vi.fn(async () => { throw Object.assign(new Error(code), { code }); });
async function idOf(send, run) {
  await run(send).catch(() => {});
  return send.mock.calls.at(-1)[0];
}

it('keeps the id for changed content until the server refuses it, then for a new change makes another', async () => {
  const { result } = renderHook(() => useCreateOnce());
  const lost = await idOf(fail('unconfirmed'), (send) => result.current('a', send));
  // The first press may be stored, so the server decides about the change.
  expect(await idOf(fail('already-created'), (send) => result.current('b', send))).toBe(lost);
  expect(await idOf(fail('already-created'), (send) => result.current('b', send))).toBe(lost);
  expect(await idOf(fail('unconfirmed'), (send) => result.current('c', send))).not.toBe(lost);
});

it('makes a new id when the form adds to another record', async () => {
  const { result, rerender } = renderHook(({ scope }) => useCreateOnce(scope), { initialProps: { scope: 's1' } });
  const first = await idOf(fail('unconfirmed'), (send) => result.current('a', send));
  rerender({ scope: 's2' });
  expect(await idOf(fail('unconfirmed'), (send) => result.current('a', send))).not.toBe(first);
});

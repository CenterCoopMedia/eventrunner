import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FONT_WAIT_MS, withAdminFont } from './adminFont.js';

let load;
beforeEach(() => {
  vi.useFakeTimers();
  load = vi.fn();
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
  document.documentElement.style.setProperty('--admin-font-ui', "'Admin Face', sans-serif");
});
afterEach(() => {
  vi.useRealTimers();
  delete document.fonts;
  document.documentElement.style.removeProperty('--admin-font-ui');
});

async function settled(promise) {
  let value = 'waiting';
  promise.then((result) => { value = result; });
  await vi.advanceTimersByTimeAsync(0);
  return () => value;
}

it('asks for the font before the code has arrived, and waits for both', async () => {
  let fontArrives;
  let codeArrives;
  load.mockReturnValue(new Promise((resolve) => { fontArrives = resolve; }));
  const value = await settled(withAdminFont(new Promise((resolve) => { codeArrives = resolve; })));
  expect(load).toHaveBeenCalledWith(expect.stringContaining("'Admin Face'"));
  codeArrives('admin');
  await vi.advanceTimersByTimeAsync(FONT_WAIT_MS - 1);
  expect(value()).toBe('waiting');
  fontArrives();
  await vi.advanceTimersByTimeAsync(0);
  expect(value()).toBe('admin');
});

it('opens without the font when it is too slow, fails, or cannot be asked for', async () => {
  load.mockReturnValue(new Promise(() => {}));
  const slow = await settled(withAdminFont(Promise.resolve('admin')));
  await vi.advanceTimersByTimeAsync(FONT_WAIT_MS);
  expect(slow()).toBe('admin');

  load.mockReturnValue(Promise.reject(new Error('NetworkError')));
  expect((await settled(withAdminFont(Promise.resolve('admin'))))()).toBe('admin');

  delete document.fonts;
  expect((await settled(withAdminFont(Promise.resolve('admin'))))()).toBe('admin');
});

it('passes on a failed code load, so the page can recover from it', async () => {
  load.mockReturnValue(new Promise(() => {}));
  await expect(withAdminFont(Promise.reject(new Error('ChunkLoadError')))).rejects.toThrow('ChunkLoadError');
});

import { afterEach, expect, it, vi } from 'vitest';
import { REQUEST_LIMIT_MS } from './timeLimit.js';
vi.mock('./firebaseLoader.js', () => ({ appCheckHeaders: async () => ({}), loadFirebase: vi.fn() }));
vi.mock('./firebaseSettings.js', () => ({ functionsOrigin: () => 'https://fn.example' }));
vi.mock('../contexts/AuthContext.jsx', () => ({ SIGN_IN_WAIT_MS: 1000 }));
import { postJson } from './signInRequests.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('ends a code request that gets no answer, so the button works again', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  })));
  const settled = vi.fn();
  postJson('sendOtpCode', {}).catch(settled);
  await vi.advanceTimersByTimeAsync(REQUEST_LIMIT_MS);
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({ code: 'network' }));
});

it('still reads an answer that is not JSON', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('no JSON'); } })));
  await expect(postJson('sendOtpCode', {})).rejects.toMatchObject({ code: 'unknown', status: 502 });
});

it('has the Spanish words for a request that the security check refused', async () => {
  const error = { code: 'security-check', message: 'A blocker or the network stopped a security check.' };
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ error }) })));
  await expect(postJson('sendOtpCode', {})).rejects.toMatchObject({ ...error, spanish: expect.stringMatching(/^Un bloqueador o la red/) });
});

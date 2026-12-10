// The public seam for submitChangeRequest (issue #188). No network: fetch is
// injected, and demo mode is a module constant, so the demo case loads the
// module again under a mocked demoMode.js.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./demoMode.js', () => ({ IS_DEMO: false, default: false }));

import { CHANGE_REQUEST_TIMEOUT_MS, listMyChangeRequests, submitChangeRequest } from './changeRequestApi.js';

const ENV = { VITE_FUNCTIONS_ORIGIN: 'https://functions.example.test/' };
const PAYLOAD = { message: 'The travel page lists the wrong hotel.', page: '/travel', submissionKey: 'key0000000000001' };
const user = { getIdToken: vi.fn(async () => 'id-token-1') };

function respond(status, body) {
  return vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('./demoMode.js');
});

describe('submitChangeRequest', () => {
  it('posts the payload with the bearer token to the endpoint', async () => {
    const fetchImpl = respond(201, { id: 'key0000000000001', ok: true });
    const result = await submitChangeRequest(PAYLOAD, { user, env: ENV, fetchImpl });

    expect(result).toEqual({ ok: true, id: 'key0000000000001' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://functions.example.test/submitChangeRequest');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer id-token-1');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual(PAYLOAD);
  });

  it('passes the server’s own words through on a refusal', async () => {
    const fetchImpl = respond(429, { error: { code: 'rate-limited', message: 'Too many change requests. Try again in 12 minutes.' } });
    expect(await submitChangeRequest(PAYLOAD, { user, env: ENV, fetchImpl })).toEqual({
      ok: false,
      error: 'Too many change requests. Try again in 12 minutes.',
    });
  });

  it('states a plain failure when the refusal has no readable body', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 502, json: async () => { throw new Error('html'); } }));
    expect(await submitChangeRequest(PAYLOAD, { user, env: ENV, fetchImpl })).toEqual({
      ok: false,
      error: 'The server did not confirm your change request. It may have been sent. Send it again: the same request is stored only once.',
    });
  });

  it('turns a network failure into a message, never a throw', async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    expect(await submitChangeRequest(PAYLOAD, { user, env: ENV, fetchImpl })).toEqual({
      ok: false,
      error: 'The server did not confirm your change request. It may have been sent. Send it again: the same request is stored only once.',
    });
  });

  it('ends a stalled token lookup and never posts when the token arrives late', async () => {
    vi.useFakeTimers();
    let resolveToken;
    const slowUser = { getIdToken: () => new Promise((resolve) => { resolveToken = resolve; }) };
    const fetchImpl = respond(201, { id: 'late' });
    const pending = submitChangeRequest(PAYLOAD, { user: slowUser, env: ENV, fetchImpl });

    await vi.advanceTimersByTimeAsync(CHANGE_REQUEST_TIMEOUT_MS);
    expect(await pending).toEqual({ ok: false, error: 'The server did not confirm your change request. It may have been sent. Send it again: the same request is stored only once.' });
    resolveToken('late-token');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['transport', 'response body'])('settles and aborts a stalled %s', async (stall) => {
    vi.useFakeTimers();
    // As in a browser, the abort ends the stalled request or body read.
    const never = (signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
    const fetchImpl = stall === 'transport'
      ? vi.fn((url, init) => never(init.signal))
      : vi.fn(async (url, init) => ({ ok: true, json: () => never(init.signal) }));
    const pending = submitChangeRequest(PAYLOAD, { user, env: ENV, fetchImpl });
    await vi.advanceTimersByTimeAsync(CHANGE_REQUEST_TIMEOUT_MS - 1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const { signal } = fetchImpl.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: false, error: 'The server did not confirm your change request. It may have been sent. Send it again: the same request is stored only once.' });
    expect(signal.aborted).toBe(true);
  });

  it('sends nothing without a signed-in user, or when the token cannot be read', async () => {
    const fetchImpl = respond(201, {});
    expect(await submitChangeRequest(PAYLOAD, { user: null, env: ENV, fetchImpl })).toEqual({
      ok: false,
      error: 'Sign in to send a change request.',
    });
    const expired = { getIdToken: vi.fn(async () => { throw new Error('token revoked'); }) };
    expect(await submitChangeRequest(PAYLOAD, { user: expired, env: ENV, fetchImpl })).toEqual({
      ok: false,
      error: 'Your session has expired. Sign in again.',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses in the read-only demo and sends nothing', async () => {
    vi.resetModules();
    vi.doMock('./demoMode.js', () => ({ IS_DEMO: true, default: true }));
    const { submitChangeRequest: demoSubmit } = await import('./changeRequestApi.js');
    const fetchImpl = respond(201, {});
    expect(await demoSubmit(PAYLOAD, { user, env: ENV, fetchImpl })).toEqual({
      ok: false,
      error: 'Change requests are off in this read-only demo.',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

// Issue #330: the requester's own requests.
describe('listMyChangeRequests', () => {
  const ROWS = [{ id: 'k1', message: 'Fix it.', page: null, status: 'new', createdAt: '2026-10-20T10:00:00.000Z', history: [], outcome: null }];

  it('posts an empty body with the bearer token to the endpoint and answers the rows', async () => {
    const fetchImpl = respond(200, { requests: ROWS });
    const result = await listMyChangeRequests({ user, env: ENV, fetchImpl });
    expect(result).toEqual({ ok: true, requests: ROWS });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://functions.example.test/listMyChangeRequests');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer id-token-1');
    expect(JSON.parse(init.body)).toEqual({});
  });

  it('answers an empty list for a body with no rows, and the server’s words on a refusal', async () => {
    expect(await listMyChangeRequests({ user, env: ENV, fetchImpl: respond(200, {}) })).toEqual({ ok: true, requests: [] });
    const refused = respond(403, { error: { code: 'forbidden', message: 'Sign in with a verified email address to see your change requests.' } });
    expect(await listMyChangeRequests({ user, env: ENV, fetchImpl: refused })).toEqual({
      ok: false,
      error: 'Sign in with a verified email address to see your change requests.',
    });
  });

  it('sends nothing without a signed-in user, and never throws on a network failure', async () => {
    const fetchImpl = respond(200, { requests: [] });
    expect(await listMyChangeRequests({ user: null, env: ENV, fetchImpl })).toEqual({ ok: false, error: 'Sign in to see your change requests.' });
    expect(fetchImpl).not.toHaveBeenCalled();
    const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    expect(await listMyChangeRequests({ user, env: ENV, fetchImpl: offline })).toEqual({
      ok: false,
      error: 'Your change requests could not be loaded. Check your connection and try again.',
    });
  });

  it('refuses in the read-only demo and sends nothing', async () => {
    vi.resetModules();
    vi.doMock('./demoMode.js', () => ({ IS_DEMO: true, default: true }));
    const { listMyChangeRequests: demoList } = await import('./changeRequestApi.js');
    const fetchImpl = respond(200, {});
    expect(await demoList({ user, env: ENV, fetchImpl })).toEqual({ ok: false, error: 'Change requests are off in this read-only demo.' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

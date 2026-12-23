// The three outcomes of an authenticated write (#1525).
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIRMED, REFUSED, UNCONFIRMED,
  isUnconfirmedError, isUnconfirmedFirestoreError, noConnection, postAuthed, postAuthedOrThrow, responseOutcome,
} from './authedWrite.js';
import { REQUEST_LIMIT_MS } from './timeLimit.js';

describe('responseOutcome', () => {
  it('confirms a 2xx', () => {
    expect(responseOutcome(200, null)).toBe(CONFIRMED);
    expect(responseOutcome(201, { ok: true })).toBe(CONFIRMED);
  });

  it('reads a 4xx as the server refusing', () => {
    expect(responseOutcome(400, { error: { code: 'bad-request' } })).toBe(REFUSED);
    expect(responseOutcome(404, null)).toBe(REFUSED);
    expect(responseOutcome(409, { error: { code: 'conflict' } })).toBe(REFUSED);
  });

  it('cannot confirm a timeout, an uncoded 5xx or the server catch-all', () => {
    expect(responseOutcome(408, null)).toBe(UNCONFIRMED);
    expect(responseOutcome(502, null)).toBe(UNCONFIRMED);
    expect(responseOutcome(504, { message: 'gateway' })).toBe(UNCONFIRMED);
    expect(responseOutcome(500, { error: { code: 'internal', message: 'x' } })).toBe(UNCONFIRMED);
  });

  it('keeps a server-coded 5xx as the server’s own answer', () => {
    expect(responseOutcome(502, { error: { code: 'delivery-unknown' } })).toBe(REFUSED);
    expect(responseOutcome(500, { error: { code: 'publish-failed' } })).toBe(REFUSED);
  });
});

describe('postAuthed', () => {
  it('sends the token and body and returns the parsed answer', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ status: 200, json: async () => ({ saved: true }) });
    const result = await postAuthed('https://fn.example/save', { token: 't', body: { a: 1 }, fetchImpl });
    expect(result).toEqual({ outcome: CONFIRMED, status: 200, body: { saved: true } });
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer t');
    expect(JSON.parse(init.body)).toEqual({ a: 1 });
  });

  it('reports a request that got no answer as unconfirmed instead of throwing', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const intent = { sleep: async () => {} };
    await expect(postAuthed('https://fn.example/save', { token: 't', fetchImpl, intent }))
      .resolves.toEqual({ outcome: UNCONFIRMED, status: 0, body: null });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('confirms a 2xx whose body is not JSON', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ status: 204, json: async () => { throw new Error('empty'); } });
    await expect(postAuthed('https://fn.example/save', { token: 't', fetchImpl }))
      .resolves.toEqual({ outcome: CONFIRMED, status: 204, body: null });
  });
});

describe('postAuthedOrThrow on a bad signal', () => {
  const save = (fetchImpl) => postAuthedOrThrow('https://fn.example/save', {
    token: 't', fetchImpl, toError: (fields) => Object.assign(new Error(fields.message), fields), refusal: 'Refused.', unconfirmed: 'It may be saved.',
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('sends nothing with no connection, and says so at once', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const fetchImpl = vi.fn();
    const error = await save(fetchImpl).catch((failure) => failure);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(error.code).toBe('offline');
    expect(noConnection(error)[0]).toBe(error.message);
    expect(isUnconfirmedError(error)).toBe(false);
  });

  it('ends a request that gets no answer, with no more tries after the limit', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason));
    }));
    const settled = vi.fn();
    save(fetchImpl).catch(settled);
    await vi.advanceTimersByTimeAsync(REQUEST_LIMIT_MS);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ code: 'unconfirmed', message: 'It may be saved.' }));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not take a body cut off by the limit for a finished write', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async (_url, { signal }) => ({
      status: 200, json: () => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }),
    }));
    const settled = vi.fn();
    save(fetchImpl).catch(settled);
    await vi.advanceTimersByTimeAsync(REQUEST_LIMIT_MS);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ code: 'unconfirmed' }));
  });
});

describe('error checks', () => {
  it('names the Firestore codes that leave a commit unknown', () => {
    expect(isUnconfirmedFirestoreError({ code: 'unavailable' })).toBe(true);
    expect(isUnconfirmedFirestoreError({ code: 'firestore/deadline-exceeded' })).toBe(true);
    expect(isUnconfirmedFirestoreError({ code: 'permission-denied' })).toBe(false);
    expect(isUnconfirmedFirestoreError(new Error('x'))).toBe(false);
  });

  it('treats unconfirmed and network errors as unconfirmed', () => {
    expect(isUnconfirmedError({ code: 'unconfirmed' })).toBe(true);
    expect(isUnconfirmedError({ code: 'network' })).toBe(true);
    expect(isUnconfirmedError({ code: 'forbidden' })).toBe(false);
    expect(isUnconfirmedError(null)).toBe(false);
  });
});

// The custom badge report call and the run-time report address
// (ADR 0011 section 6). Synthetic accounts only.
import { describe, expect, it, vi } from 'vitest';

vi.mock('./firebaseSettings.js', () => ({ functionsOrigin: () => 'https://functions.example.test' }));
vi.mock('./demoMode.js', () => ({ IS_DEMO: false }));

const { reportCustomBadge } = await import('./customBadgeReportSource.js');
const { badgeReportContact } = await import('./badgeReportContact.js');

const user = { getIdToken: vi.fn(async () => 'id-token') };
const noSleep = async () => {};

function reply(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('reportCustomBadge', () => {
  it('posts only the attendee and the badge, with the ID token', async () => {
    const fetchImpl = vi.fn(async () => reply(202, { reported: true }));
    const result = await reportCustomBadge({ user, uid: 'u1', badge: 'News nerd', fetchImpl, sleep: noSleep });
    expect(result).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://functions.example.test/reportCustomBadge');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer id-token');
    expect(JSON.parse(init.body)).toEqual({ uid: 'u1', badge: 'News nerd' });
  });

  it('retries a network failure or a server error with the same body, a bounded number of times', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(reply(503, { error: { message: 'Unavailable.' } }))
      .mockResolvedValueOnce(reply(202, { reported: true }));
    const sleep = vi.fn(noSleep);
    const result = await reportCustomBadge({ user, uid: 'u1', badge: 'News nerd', fetchImpl, sleep });
    expect(result).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(new Set(fetchImpl.mock.calls.map(([, init]) => init.body)).size).toBe(1);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([600, 1800]);
  });

  it('gives up after the last retry with the last problem', async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError('offline'); });
    const result = await reportCustomBadge({ user, uid: 'u1', badge: 'News nerd', fetchImpl, sleep: noSleep });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/could not reach the server/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('never retries a refusal and states the server’s sentence', async () => {
    const fetchImpl = vi.fn(async () => reply(429, { error: { code: 'rate-limited', message: 'Too many reports. Try again later.' } }));
    const result = await reportCustomBadge({ user, uid: 'u1', badge: 'News nerd', fetchImpl, sleep: noSleep });
    expect(result).toEqual({ ok: false, error: 'Too many reports. Try again later.' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('asks a signed-out viewer to sign in without calling the server', async () => {
    const fetchImpl = vi.fn();
    expect(await reportCustomBadge({ user: null, uid: 'u1', badge: 'x', fetchImpl })).toEqual({
      ok: false, error: 'Sign in to report a badge.',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('badgeReportContact', () => {
  it('prefers the conduct contact, falls back to support, and is null when both are empty', () => {
    expect(badgeReportContact({ conductEmail: ' conduct@example.test ', supportEmail: 'help@example.test' }))
      .toBe('conduct@example.test');
    expect(badgeReportContact({ conductEmail: '  ', supportEmail: 'help@example.test' })).toBe('help@example.test');
    expect(badgeReportContact({ conductEmail: null, supportEmail: '' })).toBeNull();
    expect(badgeReportContact({})).toBeNull();
    expect(badgeReportContact(null)).toBeNull();
    expect(badgeReportContact({ conductEmail: 7, supportEmail: ['x'] })).toBeNull();
  });
});

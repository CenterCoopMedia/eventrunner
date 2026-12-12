// The admin endpoint seam: what it sends, and what it preserves from a
// failure. The message-splitting is exercised through the forms; this pins
// the parts a UI test cannot see.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSiteReadCall } from 'shared/siteReadCalls';
import { AdminApiError, callAdminEndpoint, fieldErrorsOf, warmAdminEndpoints } from './adminApi.js';
import { lastAdminWrite } from './adminWriteClock.js';
import { reloadPage } from '@/lib/pageReload.js';

const getIdToken = async () => 'id-token';

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

// A write with no answer is retried with the same key before it is reported.
async function afterRetries(call) {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    let done = false;
    const settled = call().catch((caught) => caught).finally(() => { done = true; });
    while (!done) {
      await new Promise((resolve) => { globalThis.setImmediate(resolve); });
      vi.advanceTimersByTime(5000);
    }
    return await settled;
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('callAdminEndpoint', () => {
  it('sends the ID token as a bearer credential', async () => {
    fetch.mockResolvedValueOnce(response(200, { ok: true }));
    await callAdminEndpoint('cmsSavePage', { page: {} }, getIdToken);
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer id-token');
    expect(fetch.mock.calls[0][1].method).toBe('POST');
  });

  it('a write whose answer was lost and that already ran reloads the page, and settles as unconfirmed if the page stays', async () => {
    reloadPage.mockClear();
    fetch.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response(409, { error: { code: 'already-done', message: 'This request already ran.' } }));
    const body = { text: 'Doors open, already-done case' };
    // A beforeunload guard answered with Stay keeps the page, so the calls
    // still end: as possibly saved, never as not saved.
    const answers = await afterRetries(() => Promise.allSettled([
      callAdminEndpoint('saveLiveUpdate', body, getIdToken),
      callAdminEndpoint('saveLiveUpdate', body, getIdToken),
    ]));
    expect(reloadPage).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const answer of answers) expect(answer.reason).toMatchObject({ name: 'AdminApiError', code: 'unconfirmed' });
  });

  it('a write still running after every check is reported as possibly saved, not as refused', async () => {
    fetch.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(response(409, { error: { code: 'request-in-progress', message: 'Still running.' } }));
    const error = await afterRetries(() => callAdminEndpoint('saveLiveUpdate', { text: 'Doors open, slow case' }, getIdToken));
    expect(error).toMatchObject({ name: 'AdminApiError', code: 'unconfirmed' });
  });

  it('retries a write the server could not check the sign-in for with the same key, and shows nothing until it runs', async () => {
    fetch.mockResolvedValueOnce(response(503, { error: { code: 'auth-unavailable', message: 'Sign-in could not be checked. Try again.' } }))
      .mockResolvedValueOnce(response(200, { ok: true }));
    expect(await afterRetries(() => callAdminEndpoint('saveLiveUpdate', { text: 'Doors open, auth case' }, getIdToken))).toEqual({ ok: true });
    const keys = fetch.mock.calls.map(([, init]) => init.headers['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it('reports a write that already ran to a caller that reads its result back', async () => {
    reloadPage.mockClear();
    fetch.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response(409, { error: { code: 'already-done', message: 'This request already ran.' } }));
    const caught = await afterRetries(() => callAdminEndpoint('cmsSavePage', { page: { id: 'p' } }, getIdToken, { alreadyDone: 'report' }));
    expect(caught).toMatchObject({
      name: 'AdminApiError', code: 'already-done',
      message: 'This was already saved. Reload to see the latest version before publishing.',
    });
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('answers a write that already ran as unconfirmed to a caller whose own recovery reads it back', async () => {
    reloadPage.mockClear();
    fetch.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response(409, { error: { code: 'already-done', message: 'This request already ran.' } }));
    const caught = await afterRetries(() => callAdminEndpoint('profilePhotoUpload', { contentType: 'image/png', data: 'AA==' }, getIdToken, { alreadyDone: 'unconfirmed' }));
    expect(caught).toMatchObject({ name: 'AdminApiError', code: 'unconfirmed' });
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('sends one key per write intent and retries a lost answer with it; a read carries none', async () => {
    fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(response(409, { error: { code: 'request-in-progress' } }))
      .mockResolvedValueOnce(response(200, { ok: true }));
    expect(await afterRetries(() => callAdminEndpoint('saveLiveUpdate', { text: 'Doors open' }, getIdToken))).toEqual({ ok: true });
    const keys = fetch.mock.calls.map(([, init]) => init.headers['Idempotency-Key']);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(new Set(keys).size).toBe(1);
    fetch.mockResolvedValueOnce(response(200, { ok: true }));
    await callAdminEndpoint('saveLiveUpdate', { text: 'Doors open' }, getIdToken);
    expect(fetch.mock.calls[3][1].headers['Idempotency-Key']).not.toBe(keys[0]);
    fetch.mockResolvedValueOnce(response(200, { items: [] }));
    await callAdminEndpoint('listSentEmails', {}, getIdToken);
    expect(fetch.mock.calls[4][1].headers['Idempotency-Key']).toBeUndefined();
  });

  it('never carries a key past its call, so a later press cannot get an answer a change in between made untrue', async () => {
    fetch.mockRejectedValue(new Error('offline'));
    await afterRetries(() => callAdminEndpoint('setScheduleVisibility', { visibility: 'private' }, getIdToken));
    const first = fetch.mock.calls[0][1].headers['Idempotency-Key'];
    fetch.mockReset();
    fetch.mockResolvedValue(response(200, { ok: true }));
    await callAdminEndpoint('setScheduleVisibility', { visibility: 'public' }, getIdToken);
    await callAdminEndpoint('setScheduleVisibility', { visibility: 'private' }, getIdToken);
    expect(fetch.mock.calls[1][1].headers['Idempotency-Key']).not.toBe(first);
  });

  it('sends a double click of one write once and gives both callers its answer', async () => {
    let answer;
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const first = callAdminEndpoint('saveLiveUpdate', { text: 'Lunch' }, getIdToken);
    const second = callAdminEndpoint('saveLiveUpdate', { text: 'Lunch' }, getIdToken);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    answer(response(200, { id: 'one' }));
    expect(await Promise.all([first, second])).toEqual([{ id: 'one' }, { id: 'one' }]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('never shares one account\'s pending write with another account\'s identical write', async () => {
    let answer;
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }))
      .mockResolvedValueOnce(response(200, { id: 'two' }));
    const first = callAdminEndpoint('saveLiveUpdate', { text: 'Dinner' }, async () => 'token-a');
    const second = callAdminEndpoint('saveLiveUpdate', { text: 'Dinner' }, async () => 'token-b');
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    answer(response(200, { id: 'one' }));
    expect(await Promise.all([first, second])).toEqual([{ id: 'one' }, { id: 'two' }]);
  });

  it('stamps the write clock after a confirmed write, and not after a read or a failure', async () => {
    fetch.mockResolvedValueOnce(response(200, { ok: true }));
    await callAdminEndpoint('listAdminAccess', {}, getIdToken);
    const afterRead = lastAdminWrite();
    fetch.mockResolvedValueOnce(response(400, { error: { code: 'invalid', message: 'No.' } }));
    await expect(callAdminEndpoint('cmsSavePage', { page: {} }, getIdToken)).rejects.toBeInstanceOf(AdminApiError);
    expect(lastAdminWrite()).toBe(afterRead);
    fetch.mockResolvedValueOnce(response(200, { ok: true }));
    await callAdminEndpoint('cmsSavePage', { page: {} }, getIdToken);
    expect(lastAdminWrite()).toBeGreaterThan(afterRead);
  });

  it('preserves a part-way publish’s queueId on the error', async () => {
    // functions/src/cms/publish.cjs answers a mid-publish failure with the
    // error body PLUS a top-level queueId; resuming with { queueId } is what
    // stops committed chunks from being published a second time.
    fetch.mockResolvedValueOnce(
      response(500, {
        error: { code: 'publish-failed', message: 'Publish failed part-way. Re-run with { queueId } to resume.' },
        queueId: 'queue-42',
      }),
    );
    await expect(
      callAdminEndpoint('cmsPublish', { collection: 'cmsPages', docIds: ['a'] }, getIdToken),
    ).rejects.toMatchObject({
      name: 'AdminApiError',
      code: 'publish-failed',
      queueId: 'queue-42',
    });
  });

  it('carries an edit conflict’s fields and last save on the error', async () => {
    fetch.mockResolvedValueOnce(response(409, { error: {
      code: 'edit-conflict', message: 'title: changed since you opened it.',
      fields: ['title'], updatedBy: 'staff@example.org', updatedAt: '2026-12-02T19:14:00.000Z',
    } }));
    await expect(callAdminEndpoint('cmsSaveUpdate', {}, getIdToken)).rejects.toMatchObject({
      status: 409,
      code: 'edit-conflict',
      conflict: { fields: ['title'], updatedBy: 'staff@example.org', updatedAt: '2026-12-02T19:14:00.000Z' },
    });
    fetch.mockResolvedValueOnce(response(409, { error: { code: 'stale-confirmation', message: 'm' } }));
    await expect(callAdminEndpoint('cmsSaveUpdate', {}, getIdToken)).rejects.toMatchObject({ conflict: null });
  });

  it('preserves a deletion reported by an edit conflict', async () => {
    fetch.mockResolvedValueOnce(response(409, { error: { code: 'edit-conflict', deleted: true } }));
    await expect(callAdminEndpoint('saveAnnouncement', {}, getIdToken)).rejects.toMatchObject({
      conflict: { deleted: true },
    });
  });

  it('leaves queueId null for failures that carry none', async () => {
    fetch.mockResolvedValueOnce(response(400, { error: { code: 'bad-request', message: 'nope' } }));
    await expect(callAdminEndpoint('cmsPublish', {}, getIdToken)).rejects.toMatchObject({
      queueId: null,
    });
  });

  it('reports a request with no answer as unconfirmed, never as not saved', async () => {
    fetch.mockRejectedValue(new Error('offline'));
    const error = await afterRetries(() => callAdminEndpoint('cmsSavePage', {}, getIdToken));
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(error).toMatchObject({ name: 'AdminApiError', code: 'unconfirmed', status: 0 });
    expect(error.message).toMatch(/may or may not have gone through/);
    expect(error.message).toMatch(/new tab/);
    expect(error.message).not.toMatch(/not saved|nothing changed/i);
    expect(error.message).not.toMatch(/not saved/i);
  });

  it('reports a gateway error or the server catch-all as unconfirmed', async () => {
    fetch.mockResolvedValue({ ok: false, status: 504, json: async () => { throw new Error('html'); } });
    expect(await afterRetries(() => callAdminEndpoint('cmsSavePage', {}, getIdToken))).toMatchObject({ code: 'unconfirmed', status: 504 });
    fetch.mockClear();
    fetch.mockResolvedValue(response(500, { error: { code: 'internal', message: 'The request could not be completed.' } }));
    expect(await afterRetries(() => callAdminEndpoint('cmsSavePage', {}, getIdToken))).toMatchObject({ code: 'unconfirmed', status: 500 });
    // The server answered, so the write is not sent again.
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports a read with no answer as a load failure, not an unconfirmed change', async () => {
    fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(callAdminEndpoint('invoiceAdmin', { action: 'settings' }, getIdToken))
      .rejects.toMatchObject({ code: 'unreachable', status: 0, message: expect.stringMatching(/could not connect/) });
    for (const action of ['orders', 'tickets', 'promoCodes', 'promoRedemptions']) {
      fetch.mockRejectedValueOnce(new Error('offline'));
      await expect(callAdminEndpoint('ticketingCommerceAdmin', { action }, getIdToken)).rejects.toMatchObject({ code: 'unreachable' });
    }
    fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(callAdminEndpoint('invoiceAdmin', { action: 'previewSend' }, getIdToken)).rejects.toMatchObject({ code: 'unreachable' });
    for (const name of ['listSentEmails', 'getTicketingStatus', 'getOwnSpeakerProfile', 'exportAttendees', 'cmsGetVersionHistory']) {
      fetch.mockRejectedValueOnce(new Error('offline'));
      await expect(callAdminEndpoint(name, {}, getIdToken)).rejects.toMatchObject({ code: 'unreachable' });
    }
    fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(callAdminEndpoint('sendSessionPitchNotice', { preview: true }, getIdToken)).rejects.toMatchObject({ code: 'unreachable' });
    fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(callAdminEndpoint('sendSessionConfirmation', { preview: true }, getIdToken)).rejects.toMatchObject({ code: 'unreachable' });
    fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(callAdminEndpoint('importRecordsCsv', { dryRun: true }, getIdToken)).rejects.toMatchObject({ code: 'unreachable' });
    fetch.mockRejectedValue(new Error('offline'));
    expect(await afterRetries(() => callAdminEndpoint('sendSessionPitchNotice', {}, getIdToken))).toMatchObject({ code: 'unconfirmed' });
    fetch.mockRejectedValue(new Error('offline'));
    expect(await afterRetries(() => callAdminEndpoint('webAddress', { action: 'check' }, getIdToken))).toMatchObject({ code: 'unconfirmed' });
    fetch.mockRejectedValue(new Error('offline'));
    expect(await afterRetries(() => callAdminEndpoint('ticketingCommerceAdmin', { action: 'saveCatalog' }, getIdToken))).toMatchObject({ code: 'unconfirmed' });
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => { throw new Error('html'); } });
    await expect(callAdminEndpoint('invoiceAdmin', { action: 'get' }, getIdToken)).rejects.toMatchObject({ code: 'unknown', status: 504 });
  });

  it('keeps a server-coded 5xx as the server said it', async () => {
    fetch.mockResolvedValueOnce(response(502, { error: { code: 'delivery-unknown', message: 'We do not know if the email went out.' } }));
    await expect(callAdminEndpoint('decidePitch', {}, getIdToken)).rejects.toMatchObject({
      code: 'delivery-unknown',
      message: 'We do not know if the email went out.',
    });
  });
});

describe('fieldErrorsOf', () => {
  it('splits the server’s joined message into per-field segments', () => {
    expect(
      fieldErrorsOf("Invalid page: path: must start with '/'; label: must be a non-empty string"),
    ).toEqual([
      { field: 'path', message: "Path: must start with '/'" },
      { field: 'label', message: 'Label: must be a non-empty string' },
    ]);
  });

  it('keeps a segment that names no field rather than dropping it', () => {
    expect(fieldErrorsOf('Admin access required.')).toEqual([
      { field: null, message: 'Admin access required.' },
    ]);
  });

  it('is attached to every AdminApiError', () => {
    const error = new AdminApiError({ code: 'bad-request', status: 400, message: 'id: nope' });
    expect(error.fieldErrors).toEqual([{ field: 'id', message: 'Id: nope' }]);
  });
});

describe('warmAdminEndpoints', () => {
  it('asks each endpoint to start with a beacon that carries no token and no data', () => {
    const sendBeacon = vi.fn(() => true);
    warmAdminEndpoints(['cmsDeletePage', 'cmsSavePage'], sendBeacon);
    expect(sendBeacon.mock.calls.map((args) => [new URL(args[0]).pathname + new URL(args[0]).search, args.length]))
      .toEqual([['/cmsDeletePage?warmup=1', 1], ['/cmsSavePage?warmup=1', 1]]);
  });

  it('never throws when a warm-up cannot be sent', () => {
    expect(() => warmAdminEndpoints(['cmsDeletePage'], () => { throw new TypeError('blocked'); })).not.toThrow();
    expect(() => warmAdminEndpoints(['cmsDeletePage'], undefined)).not.toThrow();
  });

  it('a screen that warms its endpoints warms every write it makes', () => {
    const adminDir = path.dirname(fileURLToPath(import.meta.url));
    const files = readdirSync(adminDir, { recursive: true })
      .filter((file) => /\.jsx?$/.test(file) && !/\.test\.jsx?$/.test(file))
      .map((file) => [file, readFileSync(path.join(adminDir, file), 'utf8')])
      .filter(([, source]) => /useAdminApi\(\{ warm:/.test(source));
    expect(files.length).toBeGreaterThan(10);
    for (const [file, source] of files) {
      const warmed = source.match(/useAdminApi\(\{ warm: \[([^\]]*)\]/)[1];
      const writes = [...source.matchAll(/call\('([A-Za-z]+)'/g)].map(([, name]) => name)
        .filter((name) => !isSiteReadCall(name, {}));
      for (const name of writes) expect(warmed, `${file} calls ${name}`).toContain(`'${name}'`);
    }
  });
});

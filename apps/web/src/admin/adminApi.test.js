// The admin endpoint seam: what it sends, and what it preserves from a
// failure. The message-splitting is exercised through the forms; this pins
// the parts a UI test cannot see.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApiError, callAdminEndpoint, fieldErrorsOf } from './adminApi.js';
import { lastAdminWrite } from './adminWriteClock.js';

const getIdToken = async () => 'id-token';

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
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
    fetch.mockRejectedValueOnce(new Error('offline'));
    const error = await callAdminEndpoint('cmsSavePage', {}, getIdToken).catch((caught) => caught);
    expect(error).toMatchObject({ name: 'AdminApiError', code: 'unconfirmed', status: 0 });
    expect(error.message).toMatch(/may or may not have gone through/);
    expect(error.message).toMatch(/new tab/);
    expect(error.message).not.toMatch(/not saved|nothing changed/i);
    expect(error.message).not.toMatch(/not saved/i);
  });

  it('reports a gateway error or the server catch-all as unconfirmed', async () => {
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => { throw new Error('html'); } });
    await expect(callAdminEndpoint('cmsSavePage', {}, getIdToken)).rejects.toMatchObject({ code: 'unconfirmed', status: 504 });
    fetch.mockResolvedValueOnce(response(500, { error: { code: 'internal', message: 'The request could not be completed.' } }));
    await expect(callAdminEndpoint('cmsSavePage', {}, getIdToken)).rejects.toMatchObject({ code: 'unconfirmed', status: 500 });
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
    fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(callAdminEndpoint('sendSessionPitchNotice', {}, getIdToken)).rejects.toMatchObject({ code: 'unconfirmed' });
    fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(callAdminEndpoint('webAddress', { action: 'check' }, getIdToken)).rejects.toMatchObject({ code: 'unconfirmed' });
    fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(callAdminEndpoint('ticketingCommerceAdmin', { action: 'saveCatalog' }, getIdToken)).rejects.toMatchObject({ code: 'unconfirmed' });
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

// lib/schedulePdf.js — the control behind features.schedulePdf (issue #166).
import { afterEach, describe, expect, it, vi } from 'vitest';

const { downloadMySchedulePdf, downloadSchedulePdf, SchedulePdfError } = await import('./schedulePdf.js');

function fakeDocument() {
  const anchor = { href: '', download: '', click: vi.fn(), remove: vi.fn() };
  return {
    anchor,
    createElement: vi.fn(() => anchor),
    body: { appendChild: vi.fn() },
  };
}

function okResponse(blob) {
  return { ok: true, blob: async () => blob };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('downloadSchedulePdf', () => {
  it('fetches the endpoint and hands the bytes to a download anchor', async () => {
    const blob = new Blob(['pdf-bytes']);
    const createObjectURL = vi.fn(() => 'blob:fake');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    const fetchImpl = vi.fn(async () => okResponse(blob));
    const doc = fakeDocument();

    await downloadSchedulePdf({ origin: 'https://functions.example', fetchImpl, documentRef: doc });

    expect(fetchImpl).toHaveBeenCalledWith('https://functions.example/buildSchedulePdf', { signal: undefined });
    expect(doc.anchor.download).toBe('schedule.pdf');
    expect(doc.anchor.click).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledWith(blob);
  });

  it('states its failures in the language of the page', async () => {
    const spanish = { text: (english, spanishText) => spanishText, documentRef: fakeDocument(), origin: 'https://functions.example' };
    await expect(downloadSchedulePdf({ ...spanish, fetchImpl: async () => ({ ok: false, status: 404 }) })).rejects.toThrow('El PDF del programa no está disponible para este evento.');
    await expect(downloadSchedulePdf({ ...spanish, fetchImpl: async () => { throw new TypeError('x'); } })).rejects.toThrow('No pudimos conectar con el servidor.');
    await expect(downloadMySchedulePdf({ ...spanish, user: null, fetchImpl: vi.fn() })).rejects.toThrow('Inicia sesión para descargar tu programa.');
  });

  it.each([
    ['the event schedule', downloadSchedulePdf],
    ['my schedule', downloadMySchedulePdf],
  ])('says when the download of %s stopped partway', async (_name, download) => {
    const doc = fakeDocument();
    const fetchImpl = async () => ({ ok: true, blob: async () => { throw new TypeError('network error'); } });
    await expect(download({
      origin: 'https://functions.example', user: { getIdToken: async () => 'token' }, fetchImpl, documentRef: doc,
    })).rejects.toThrow('The download stopped before the file finished. Try again.');
    expect(doc.anchor.click).not.toHaveBeenCalled();
  });

  describe.each([
    ['the event schedule', downloadSchedulePdf],
    ['my schedule', downloadMySchedulePdf],
  ])('a refused request for %s', (_name, download) => {
    const OFF = ['The schedule PDF is not available for this event.', 'El PDF del programa no está disponible para este evento.'];
    const NOT_READY = ['The PDF is not ready. Try again in a few minutes.', 'El PDF no está listo. Vuelve a intentarlo en unos minutos.'];
    const UNREACHABLE = [
      'We could not reach the server. Try again in a few minutes, and check your connection if it keeps failing.',
      'No pudimos conectar con el servidor. Vuelve a intentarlo en unos minutos y revisa tu conexión si sigue fallando.',
    ];
    const answer = (status) => async () => ({ ok: false, status });
    it.each([
      ['404', answer(404), OFF],
      ['429', answer(429), NOT_READY],
      ['500 with CORS headers', answer(500), NOT_READY],
      ['503 with CORS headers', answer(503), NOT_READY],
      // The browser hides an answer that has no CORS headers.
      ['500 or 503 without CORS headers', async () => { throw new TypeError('Failed to fetch'); }, UNREACHABLE],
    ])('%s', async (_answer, fetchImpl, messages) => {
      const options = { origin: 'https://functions.example', user: { getIdToken: async () => 'token' }, fetchImpl, documentRef: fakeDocument() };
      await expect(download(options)).rejects.toMatchObject({ name: 'SchedulePdfError', message: messages[0] });
      await expect(download({ ...options, text: (_english, spanish) => spanish })).rejects.toMatchObject({ message: messages[1] });
    });
  });

  it('a refusal from the server reads as an error the page can state', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false }));
    await expect(
      downloadSchedulePdf({ origin: 'https://functions.example', fetchImpl, documentRef: fakeDocument() }),
    ).rejects.toBeInstanceOf(SchedulePdfError);
  });

  it('a failed fetch, such as a busy server refused before CORS, says to try again', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(
      downloadSchedulePdf({ origin: 'https://functions.example', fetchImpl, documentRef: fakeDocument() }),
    ).rejects.toMatchObject({ name: 'SchedulePdfError', message: expect.stringMatching(/^We could not reach the server\. Try again in a few minutes/) });
  });

  it('never hands a superseded download to the browser when its bytes arrive late', async () => {
    const controller = new AbortController();
    let receiveBytes;
    let readingBody;
    const bodyStarted = new Promise((resolve) => { readingBody = resolve; });
    const pendingBody = new Promise((resolve) => { receiveBytes = resolve; });
    const fetchImpl = async () => ({ ok: true, blob() { readingBody(); return pendingBody; } });
    const doc = fakeDocument();
    const request = downloadSchedulePdf({ origin: 'https://functions.example', fetchImpl, documentRef: doc, signal: controller.signal });

    await bodyStarted;
    controller.abort();
    receiveBytes(new Blob(['late-pdf-bytes']));
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(doc.anchor.click).not.toHaveBeenCalled();
  });
});

it('transports the selected locale in the public URL and the owner POST body', async () => {
  const origin = 'https://functions.example.org';
  const fetchImpl = vi.fn().mockResolvedValue({ ok: false });
  const options = { origin, language: 'es', fetchImpl, documentRef: {} };
  await expect(downloadSchedulePdf(options)).rejects.toBeInstanceOf(SchedulePdfError);
  const user = { getIdToken: async () => 'fixture-token' };
  await expect(downloadMySchedulePdf({ ...options, user })).rejects.toBeInstanceOf(SchedulePdfError);
  expect(fetchImpl.mock.calls).toEqual([
    ['https://functions.example.org/buildSchedulePdf?lang=es', { signal: undefined }],
    ['https://functions.example.org/buildMySchedulePdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token' },
      body: '{"lang":"es"}',
    }],
  ]);
});

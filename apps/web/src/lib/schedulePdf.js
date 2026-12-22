// The public schedule PDF (issue #166).
//
// The programme is public, so `buildSchedulePdf` is an unauthenticated GET
// — the same correctness the schedule page itself rests on. The response is
// a PDF document; it reaches the browser through a throwaway download
// anchor, the way downloadIcs and downloadSessionMaterialFile hand over
// bytes. This is the control the flag gates: features.schedulePdf off means
// the endpoint answers 404 and no button renders anywhere.

// Both PDF functions cap their instances. A request over the cap is refused
// before CORS headers are added, so the browser reports it as a failed fetch.
const UNREACHABLE_MESSAGE = [
  'We could not reach the server. Try again in a few minutes, and check your connection if it keeps failing.',
  'No pudimos conectar con el servidor. Vuelve a intentarlo en unos minutos y revisa tu conexión si sigue fallando.',
];
const NOT_READY_MESSAGE = [
  'The PDF is not ready. Try again in a few minutes.',
  'El PDF no está listo. Vuelve a intentarlo en unos minutos.',
];
const OFF_MESSAGE = ['The schedule PDF is not available for this event.', 'El PDF del programa no está disponible para este evento.'];
const FAILED_MESSAGE = ['The schedule PDF could not be generated.', 'No se pudo generar el PDF del programa.'];
const INCOMPLETE_MESSAGE = [
  'The download stopped before the file finished. Try again.',
  'La descarga se detuvo antes de terminar el archivo. Inténtalo de nuevo.',
];
const english = (en) => en;

/** Thrown by {@link downloadSchedulePdf} when the server refuses or fails. */
export class SchedulePdfError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SchedulePdfError';
  }
}

/**
 * What a refused request means to a reader. Only 404 says the event has no
 * PDF. 429 (the PDF is being made again) and any 5xx pass with time.
 */
function refusalMessage(status, otherwise) {
  if (status === 404) return OFF_MESSAGE;
  return status === 429 || status >= 500 ? NOT_READY_MESSAGE : otherwise;
}

/** Read the PDF and hand it to the browser through a download anchor. */
async function savePdf(response, filename, { doc, text, signal }) {
  let blob;
  try {
    blob = await response.blob();
  } catch {
    throw new SchedulePdfError(text(...INCOMPLETE_MESSAGE));
  }
  signal?.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Deferred: revoking immediately can race the browser's own read of the
  // blob URL in some engines.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Download the whole-event schedule PDF.
 *
 * @param {{
 *   origin: string,
 *   language?: 'en'|'es',
 *   text?: (english: string, spanish: string) => string,
 *   fetchImpl?: typeof fetch,
 *   documentRef?: Document,
 *   signal?: AbortSignal,
 * }} args
 * @returns {Promise<void>}
 */
export async function downloadSchedulePdf({ origin, language, text = english, fetchImpl, documentRef, signal }) {
  const doFetch = fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  const doc = documentRef ?? (typeof document === 'undefined' ? null : document);
  if (!doFetch || !doc) {
    throw new SchedulePdfError(text(...FAILED_MESSAGE));
  }
  let response;
  try {
    const query = language ? `?${new URLSearchParams({ lang: language })}` : '';
    response = await doFetch(`${origin}/buildSchedulePdf${query}`, { signal });
  } catch {
    throw new SchedulePdfError(text(...UNREACHABLE_MESSAGE));
  }
  if (!response.ok) {
    throw new SchedulePdfError(text(...refusalMessage(response.status, FAILED_MESSAGE)));
  }
  await savePdf(response, 'schedule.pdf', { doc, text, signal });
}

/**
 * Download the signed-in caller's OWN schedule PDF (issue #171).
 *
 * The endpoint reads the caller's bookmarks from the verified token and
 * refuses a body that names another uid — the client passes none anyway.
 * The Authorization header rides on a POST, the same shape the other
 * authenticated endpoints use (fetchSessionMaterialUrl, bookmarkSession),
 * so the CORS preflight is the one those already answer.
 *
 * @param {{
 *   origin: string,
 *   user: import('firebase/auth').User,
 *   language?: 'en'|'es',
 *   text?: (english: string, spanish: string) => string,
 *   fetchImpl?: typeof fetch,
 *   documentRef?: Document,
 * }} args
 * @returns {Promise<void>}
 */
export async function downloadMySchedulePdf({ origin, user, language, text = english, fetchImpl, documentRef }) {
  const doFetch = fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  const doc = documentRef ?? (typeof document === 'undefined' ? null : document);
  if (!doFetch || !doc) {
    throw new SchedulePdfError(text(...FAILED_MESSAGE));
  }
  if (!user) {
    throw new SchedulePdfError(text('Sign in to download your schedule.', 'Inicia sesión para descargar tu programa.'));
  }
  let response;
  try {
    response = await doFetch(`${origin}/buildMySchedulePdf`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${await user.getIdToken()}`,
      },
      body: JSON.stringify({ lang: language }),
    });
  } catch {
    throw new SchedulePdfError(text(...UNREACHABLE_MESSAGE));
  }
  if (!response.ok) {
    throw new SchedulePdfError(text(...refusalMessage(response.status, [
      'Your schedule PDF is not available right now.', 'El PDF de tu programa no está disponible en este momento.',
    ])));
  }
  await savePdf(response, 'my-schedule.pdf', { doc, text });
}

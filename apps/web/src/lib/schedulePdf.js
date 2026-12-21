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
  'We could not reach the server. Try again in a minute, and check your connection if it keeps failing.',
  'No pudimos conectar con el servidor. Vuelve a intentarlo en un minuto y revisa tu conexión si sigue fallando.',
];
const FAILED_MESSAGE = ['The schedule PDF could not be generated.', 'No se pudo generar el PDF del programa.'];
const english = (en) => en;

/** Thrown by {@link downloadSchedulePdf} when the server refuses or fails. */
export class SchedulePdfError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SchedulePdfError';
  }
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
    throw new SchedulePdfError(text('The schedule PDF is not available for this event.', 'El PDF del programa no está disponible para este evento.'));
  }
  const blob = await response.blob();
  signal?.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = 'schedule.pdf';
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Deferred: revoking immediately can race the browser's own read of the
  // blob URL in some engines.
  setTimeout(() => URL.revokeObjectURL(url), 0);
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
    throw new SchedulePdfError(text('Your schedule PDF is not available right now.', 'El PDF de tu programa no está disponible en este momento.'));
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = 'my-schedule.pdf';
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

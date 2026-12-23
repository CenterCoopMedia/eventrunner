// The Spanish for a feedback or change request that was not sent or loaded.
// These answers carry an English sentence and often no code, so the sentence
// is the key: lib/feedbackApi.js, lib/changeRequestApi.js and the endpoints
// behind them (functions/src/admin/feedback.cjs, changeRequests.cjs). A
// sentence with no Spanish here reads as a general one, never as English.

const GENERAL = 'No pudimos completar la solicitud. Inténtalo de nuevo.';
const TOO_MANY = 'Hiciste demasiados envíos. Inténtalo más tarde.';
const OPEN_AGAIN = 'Este envío ya se usó. Abre el formulario de nuevo.';


const WORDS = new Map([
  ['Feedback is disabled in this read-only demo.', 'Los comentarios están desactivados en esta demostración.'],
  ['This browser cannot send feedback right now.', 'Este navegador no puede enviar comentarios en este momento.'],
  ['Feedback could not be sent. Try again later.', 'No se pudieron enviar tus comentarios. Inténtalo más tarde.'],
  ['We could not confirm your feedback was received. Check your connection and try again. Your message is still here.',
    'No pudimos confirmar que recibimos tus comentarios. Comprueba tu conexión e inténtalo de nuevo. Tu mensaje sigue aquí.'],
  ['We could not confirm your feedback was received. Please try again.', 'No pudimos confirmar que recibimos tus comentarios. Inténtalo de nuevo.'],
  ['Your feedback could not be saved. Try again.', 'No se pudieron guardar tus comentarios. Inténtalo de nuevo.'],
  ['Feedback is too large.', 'Tus comentarios ocupan demasiado. Quita alguna captura e inténtalo de nuevo.'],
  ['message is required.', 'Escribe un mensaje.'],
  ['email must be a valid address.', 'Escribe un correo electrónico válido.'],
  ['Too many submissions. Try again later.', TOO_MANY],
  ['submissionKey: already used. Open the form again.', OPEN_AGAIN],
  ['This event is not collecting screenshots.', 'Este evento no recibe capturas de pantalla. Quítalas e inténtalo de nuevo.'],
  ['This historical demo is read-only. Account, feedback, and email actions are disabled.', 'Esta demostración es de solo lectura. No se puede enviar nada.'],
  ['Event configuration is unavailable. Try again later.', 'La configuración del evento no está disponible. Inténtalo más tarde.'],
  ['A screenshot could not be opened. Remove it and choose it again.', 'No se pudo abrir una captura. Quítala y elígela de nuevo.'],
  ['This screenshot could not be read. Choose a still PNG, JPEG, or WebP, or try a smaller image.', 'No se pudo leer esta captura. Elige una imagen PNG, JPEG o WebP sin animación, o una más pequeña.'],
  ['Choose up to 3 screenshots.', 'Elige hasta 3 capturas.'],
  ['Change requests are off in this read-only demo.', 'Las solicitudes de cambio están desactivadas en esta demostración.'],
  ['Your session has expired. Sign in again.', 'Tu sesión venció. Inicia sesión de nuevo.'],
  ['Sign in to send a change request.', 'Inicia sesión para pedir un cambio.'],
  ['Sign in with a verified email address to send a change request.', 'Inicia sesión con un correo verificado para pedir un cambio.'],
  ['This browser cannot send a change request right now.', 'Este navegador no puede enviar solicitudes de cambio en este momento.'],
  ['Your request could not be sent. Try again later.', 'No se pudo enviar tu solicitud. Inténtalo más tarde.'],
  ['The server did not confirm your change request. It may have been sent. Send it again: the same request is stored only once.',
    'El servidor no confirmó tu solicitud. Es posible que se haya enviado. Envíala de nuevo: la misma solicitud se guarda una sola vez.'],
  ['Your change request could not be sent. Try again.', 'No se pudo enviar tu solicitud. Inténtalo de nuevo.'],
  ['Change requests are not enabled for this event.', 'Este evento no recibe solicitudes de cambio.'],
  ['Your account was not found. Sign in again to send a change request.', 'No encontramos tu cuenta. Inicia sesión de nuevo para pedir un cambio.'],
  ['Your request could not be saved. Try again.', 'No se pudo guardar tu solicitud. Inténtalo de nuevo.'],
  ['The request is too large.', 'La solicitud ocupa demasiado. Quita alguna captura e inténtalo de nuevo.'],
  ['message: is required.', 'Escribe qué hay que cambiar.'],
  ['Sign in to see your change requests.', 'Inicia sesión para ver tus solicitudes de cambio.'],
  ['Sign in with a verified email address to see your change requests.', 'Inicia sesión con un correo verificado para ver tus solicitudes de cambio.'],
  ['This browser cannot load your change requests right now.', 'Este navegador no puede cargar tus solicitudes de cambio en este momento.'],
  ['Your change requests could not be loaded. Try again later.', 'No se pudieron cargar tus solicitudes de cambio. Inténtalo más tarde.'],
  ['Your change requests could not be loaded. Check your connection and try again.', 'No se pudieron cargar tus solicitudes de cambio. Comprueba tu conexión e inténtalo de nuevo.'],
  ['Your change requests could not be loaded. Try again.', 'No se pudieron cargar tus solicitudes de cambio. Inténtalo de nuevo.'],
]);

// The sentences that hold a number.
const NUMBERED = [
  [/^Too many change requests\. Try again in (\d+) minutes?\.$/, (n) => `Enviaste demasiadas solicitudes de cambio. Inténtalo de nuevo en ${n} ${n === '1' ? 'minuto' : 'minutos'}.`],
  [/^Choose PNG, JPEG, or WebP images up to (\d+) MiB each\.$/, (n) => `Elige imágenes PNG, JPEG o WebP de hasta ${n} MiB cada una.`],
  [/^Choose screenshots up to (\d+) MiB in total\.$/, (n) => `Elige capturas de hasta ${n} MiB en total.`],
];

/** An answer's English sentence, as [English, Spanish]. */
export function requestRefusalWords(english) {
  let spanish = WORDS.get(english);
  for (const [pattern, words] of NUMBERED) {
    const found = pattern.exec(english ?? '');
    if (found) spanish = words(found[1]);
  }
  return [english, spanish ?? GENERAL];
}

// The Spanish for a post, reply or report that was not sent. These answers carry
// an English sentence and often no code, so the sentence is the key:
// components/PostComposer.jsx, lib/socialPostSource.js, lib/socialFeedSource.js
// and functions/src/social/feed.cjs. A sentence with no Spanish here reads as a
// general one, never as English.

const POST_GENERAL = 'No se pudo publicar. Revisa el texto e inténtalo de nuevo.';
const REPORT_GENERAL = 'No se pudo enviar el reporte. Inténtalo de nuevo.';
const KEPT = 'Tu texto sigue aquí.';
const UPDATING = ['Access updating. Try again in a few minutes.', 'Tu acceso se está actualizando. Vuelve a intentarlo en unos minutos.'];
const NOT_INCLUDED = ['Your ticket does not include the attendee feed.', 'Tu entrada no incluye el muro de asistentes.'];

const POST_WORDS = new Map([
  ['Write something before you send.', 'Escribe algo antes de enviar.'],
  ['This text is too large to send. Shorten it.', 'Este texto es demasiado grande. Acórtalo.'],
  ['Enter a post.', 'Escribe una publicación.'],
  ['Posting is off in this read-only demo.', 'No se puede publicar en esta demostración de solo lectura.'],
  ['Sign in to post.', 'Inicia sesión para publicar.'],
  ['Posting is not available right now. Your text is kept. Try again later.', `No se puede publicar en este momento. ${KEPT} Inténtalo más tarde.`],
  ['Your session has expired. Sign in again to post.', 'Tu sesión venció. Inicia sesión de nuevo para publicar.'],
  ['Your post was not confirmed. Check your connection, then select the button again. Your text is kept, and sending it again does not post it twice.',
    `No pudimos confirmar tu publicación. Comprueba tu conexión y selecciona el botón de nuevo. ${KEPT} Si lo envías otra vez, no se publica dos veces.`],
  [`${UPDATING[0]} Your text is kept.`, `${UPDATING[1]} ${KEPT}`],
  [`${NOT_INCLUDED[0]} Your text is kept.`, `${NOT_INCLUDED[1]} ${KEPT}`],
  ['Posting is open to approved attendees and speakers.', 'Pueden publicar los asistentes con inscripción aprobada y los ponentes.'],
  ['Replies are closed right now. Your text was not sent.', 'Las respuestas están cerradas en este momento. Tu texto no se envió.'],
  ['The attendee feed is closed right now. Your text was not sent.', 'El muro de asistentes está cerrado en este momento. Tu texto no se envió.'],
  ['This send did not match your earlier one. Your text is kept. Select the button again to send it as a new post.',
    `Este envío no coincide con el anterior. ${KEPT} Selecciona el botón de nuevo para enviarlo como una publicación nueva.`],
  ['Event staff removed the post you sent earlier, so it was not sent again. Your text is kept. Edit it, or select the button again to send it as a new post.',
    `El equipo del evento eliminó la publicación que enviaste antes, así que no se envió de nuevo. ${KEPT} Edítalo o selecciona el botón de nuevo para enviarlo como una publicación nueva.`],
  ['You are posting too fast. Try again in a minute. Your text is kept.', `Publicas demasiado rápido. Inténtalo de nuevo en un minuto. ${KEPT}`],
]);
const TOO_LONG = /^Shorten the text to ([\d,]+) characters or fewer\. It has ([\d,]+)\.$/;

const REPORT_WORDS = new Map([
  UPDATING,
  NOT_INCLUDED,
  ['The server did not confirm the report. It may have been sent. You can send it again: a post takes one report from each person.',
    'El servidor no confirmó el reporte. Es posible que se haya enviado. Puedes enviarlo de nuevo: cada persona cuenta una sola vez por publicación.'],
  ['Reports are off in this read-only demo.', 'Los reportes están desactivados en esta demostración.'],
  ['Sign in to report a post.', 'Inicia sesión para reportar una publicación.'],
  ['Reports are not available right now. Try again later.', 'Los reportes no están disponibles en este momento. Inténtalo más tarde.'],
  ['Your session has expired. Sign in again.', 'Tu sesión venció. Inicia sesión de nuevo.'],
  ['The attendee feed is not available for this event.', 'Este evento no tiene un muro de asistentes.'],
  ['Attendee access is required to report a post.', 'Necesitas acceso de asistente para reportar una publicación.'],
  ['This post is not available.', 'Esta publicación no está disponible.'],
]);

/** A post or reply refusal's English sentence, as [English, Spanish]. */
export function postRefusalWords(english) {
  const long = TOO_LONG.exec(english ?? '');
  if (long) return [english, `Acorta el texto a ${long[1]} caracteres o menos. Tiene ${long[2]}.`];
  return [english, POST_WORDS.get(english) ?? POST_GENERAL];
}

/** A report refusal's English sentence, as [English, Spanish]. */
export const reportRefusalWords = (english) => [english, REPORT_WORDS.get(english) ?? REPORT_GENERAL];

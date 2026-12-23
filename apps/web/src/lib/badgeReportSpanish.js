// The Spanish for a custom badge report that was not sent. The answers carry an
// English sentence, so the sentence is the key: lib/customBadgeReportSource.js
// and functions/src/admin/customBadgeReports.cjs. A sentence with no Spanish
// here reads as a general one, never as English.

const GENERAL = 'No se pudo enviar el reporte. Inténtalo de nuevo.';

const WORDS = new Map([
  ['Reports are off in this read-only demo.', 'Los reportes están desactivados en esta demostración.'],
  ['Sign in to report a badge.', 'Inicia sesión para reportar una insignia.'],
  ['Reports are not available right now. Try again later.', 'Los reportes no están disponibles en este momento. Inténtalo más tarde.'],
  ['Your session has expired. Sign in again.', 'Tu sesión venció. Inicia sesión de nuevo.'],
  ['We could not reach the server. Check your connection and try again.', 'No pudimos conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo.'],
  ['The report could not be prepared. Check your connection and try again.', 'No se pudo preparar el reporte. Comprueba tu conexión e inténtalo de nuevo.'],
  ['Custom badges are not available for this event.', 'Este evento no tiene insignias personalizadas.'],
  ['Your account is not set up yet. Try again in a moment.', 'Tu cuenta todavía no está lista. Inténtalo de nuevo en un momento.'],
  ['Too many reports. Try again later.', 'Hiciste demasiados reportes. Inténtalo más tarde.'],
]);

/** An answer's English sentence, as [English, Spanish]. */
export const badgeReportRefusalWords = (english) => [english, WORDS.get(english) ?? GENERAL];

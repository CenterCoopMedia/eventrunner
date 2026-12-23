// The Spanish for a refused session material. The server answers in English
// (functions/src/materials); a refusal with no Spanish here reads as a
// general sentence.
import { ticketAccessState, ticketAccessText } from './ticketAccess.js';

const REFUSALS = Object.freeze({
  network: 'No pudimos conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo.',
  unauthenticated: 'Tu sesión venció. Inicia sesión de nuevo.',
  incomplete: 'La descarga se detuvo antes de terminar el archivo. Inténtalo de nuevo.',
  forbidden: 'Este material todavía no está disponible.',
  'not-found': 'Este material ya no está disponible.',
  'too-large': 'Este archivo es demasiado grande para descargarlo aquí.',
});

/** Why a material did not open, as [English, Spanish]. */
export function materialRefusalWords(error) {
  const access = ticketAccessState(error?.code);
  return [
    error?.message || 'The material could not be opened. Try again.',
    (access && ticketAccessText(access, 'session', (_english, spanish) => spanish))
      || (error?.code && Object.hasOwn(REFUSALS, error.code) && REFUSALS[error.code])
      || 'No se pudo abrir el material. Inténtalo de nuevo.',
  ];
}

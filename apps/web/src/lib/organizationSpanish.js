// The Spanish for a representative's edit that was refused or not confirmed
// (functions/src/cms/organizationRepresentatives.cjs, admin/adminApi.js). The
// code names the refusal; one with no Spanish here reads as a general sentence.
import { REPRESENTATIVE_LIMITS } from './organizationProfileForm.js';

const EXPIRED = 'Tu sesión venció. Inicia sesión de nuevo.';
const REFUSALS = Object.freeze({
  unconfirmed: 'El servidor no confirmó tus cambios. Es posible que se hayan enviado. Abre esta página en otra pestaña para comprobarlo antes de enviarlos de nuevo.',
  unreachable: 'No pudimos conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo.',
  unauthenticated: EXPIRED,
  unauthorized: EXPIRED,
  'not-representative': 'Esta cuenta no representa a una organización. Pide acceso al equipo del evento.',
  'not-published': 'Tu organización todavía no está en el sitio. El equipo del evento la publica primero.',
  'other-edit-waiting': 'Otra persona que representa a tu organización tiene un cambio en revisión. Envía el tuyo cuando el equipo del evento lo revise.',
});
const GENERAL = Object.freeze({
  load: 'No se pudo cargar tu organización. Inténtalo de nuevo en un momento.',
  send: 'No se pudieron enviar tus cambios. Inténtalo de nuevo.',
});

/** Why a load or a send failed, as [English, Spanish]. */
export function organizationRefusalWords(error, action = 'send') {
  const code = typeof error?.code === 'string' ? error.code : '';
  return [error?.message || 'Try again in a moment.', Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : GENERAL[action]];
}

/** What is wrong with one field, as [English, Spanish]. */
export function organizationFieldWords(field, english) {
  if (/characters/i.test(english) && !/control/i.test(english) && Object.hasOwn(REPRESENTATIVE_LIMITS, field)) {
    return [english, `Usa ${REPRESENTATIVE_LIMITS[field]} caracteres o menos.`];
  }
  return [english, field === 'url' ? 'Escribe un enlace que empiece por http:// o https://.' : 'Revisa este texto e inténtalo de nuevo.'];
}

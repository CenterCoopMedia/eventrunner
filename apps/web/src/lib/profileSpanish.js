// The Spanish for custom badge refusals, which the shared check and the server
// give in English (shared/customBadgeSave, functions/src/admin/customBadges.cjs).
// A refusal with no Spanish here reads as a general sentence.
import { MAX_CUSTOM_BADGE_LENGTH, MAX_CUSTOM_BADGES } from 'shared/badges';
import { customBadgeProblemMessage } from 'shared/customBadgeSave';

const PROBLEMS = Object.freeze({
  'too-long': (which) => `${which} tiene más de ${MAX_CUSTOM_BADGE_LENGTH} caracteres. Acórtala y guarda de nuevo.`,
  characters: (which) => `${which} solo puede tener letras, números, espacios, apóstrofos, guiones y puntos. Cámbiala y guarda de nuevo.`,
  blocked: (which) => `${which} usa una palabra que este evento no permite en las insignias. Cámbiala o bórrala y guarda de nuevo.`,
  removed: (which) => `El equipo del evento quitó de tu perfil lo que escribiste en ${which}, así que no se puede agregar de nuevo. Elige otra insignia o bórrala y guarda de nuevo.`,
  duplicate: (which) => `${which} repite otra de tus insignias. Cámbiala o bórrala y guarda de nuevo.`,
  'too-many': () => `Puedes tener hasta ${MAX_CUSTOM_BADGES} insignias personalizadas. Borra una y guarda de nuevo.`,
});
const EMPTY = (which) => `${which} está vacía o no es texto. Escribe una insignia o bórrala y guarda de nuevo.`;

/** Why one custom badge was refused, as [English, Spanish]. */
export function badgeProblemWords(reason, index) {
  const spanish = Object.hasOwn(PROBLEMS, reason) ? PROBLEMS[reason] : EMPTY;
  return [customBadgeProblemMessage(reason, index), spanish(`Insignia personalizada ${index + 1}`)];
}

export const BADGES_OFF = [
  'Custom badges are turned off for this event. You can remove saved badges, but not add or change them.',
  'Las insignias personalizadas están desactivadas para este evento. Puedes quitar las que guardaste, pero no agregar ni cambiar insignias.',
];

const REFUSALS = Object.freeze({
  unconfirmed: 'El servidor no confirmó tus insignias personalizadas. Es posible que estén guardadas. Recarga la página para comprobarlo antes de guardar de nuevo.',
  unauthorized: 'Inicia sesión de nuevo para guardar tus insignias personalizadas.',
  'not-found': 'Tu cuenta todavía no está lista. Inténtalo de nuevo en un momento.',
  'public-profiles-off': 'Este evento no ofrece perfiles públicos. Elige otra opción de quién puede ver tu perfil y guarda de nuevo.',
  'custom-badges-off': BADGES_OFF[1],
  'policy-unavailable': 'No pudimos comprobar tus insignias personalizadas en este momento. Inténtalo más tarde.',
});

/** A refused or unconfirmed save of the custom badges, as [English, Spanish]. */
export function badgeSaveWords(error) {
  const reason = typeof error?.code === 'string' && error.code.startsWith('custom-badge-') ? error.code.slice('custom-badge-'.length) : null;
  return [
    (typeof error?.message === 'string' && error.message) || 'Your custom badges could not be saved. Try again.',
    (reason && badgeProblemWords(reason, error.index ?? 0)[1])
      || (error?.code && Object.hasOwn(REFUSALS, error.code) && REFUSALS[error.code])
      || 'No se pudieron guardar tus insignias personalizadas. Inténtalo de nuevo.',
  ];
}

// The Spanish for a refused bookmark (functions/src/schedule/bookmarks.cjs)
// that needs more than "try again". Undefined for any other code.
const REFUSALS = new Map([
  ['session-cancelled', 'Esta sesión está cancelada, así que no se puede guardar.'],
  ['session-unavailable', 'Esta sesión ya no está disponible.'],
  ['forbidden', 'Tu cuenta no tiene acceso de asistente.'],
  ['visibility-changed', 'Cambió quién puede ver tu programa. Revísalo antes de agregar las sesiones de este navegador.'],
]);

export function bookmarkRefusalSpanish(error) {
  return REFUSALS.get(error?.code);
}

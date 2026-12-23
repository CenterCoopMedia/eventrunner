// The Spanish of the session pitch form. Its default wording, its checks
// (shared/pitchForm) and the endpoint's refusals (functions/src/sessions/
// pitches.cjs) are English. Wording that a site saved shows as written. The
// consent statement has no Spanish here: it stays in English until its
// Spanish is approved.
import { AUDIENCE_LEVELS, pitchText } from 'shared/pitchForm';

export const WORDING = Object.freeze({
  sessionStep: 'Tu sesión',
  titleLabel: 'Título de la sesión',
  summaryLabel: 'Resumen en una línea (opcional)',
  summaryHelp: 'Una frase que los organizadores puedan leer de un vistazo.',
  descriptionLabel: 'Descripción de la sesión',
  descriptionHelp: 'Describe el tema, para quién es, qué va a aprender la gente y cómo va a participar.',
  formatStep: 'Formato',
  formatLabel: 'Formato',
  lengthMinutesLabel: 'Duración',
  trackLabel: 'Eje temático',
  audienceLevelLabel: '¿Para quién es? (opcional)',
  presentersStep: 'Ponentes',
  leadNameLabel: 'Tu nombre',
  leadRoleLabel: 'Tu cargo (opcional)',
  leadRoleHelp: 'Por ejemplo, periodista o dirección ejecutiva.',
  organizationLabel: 'Tu organización (opcional)',
  accessStep: 'Accesibilidad y notas',
  accessNeedsLabel: 'Necesidades de accesibilidad (opcional)',
  accessNeedsHelp: 'Por ejemplo, un escenario sin escalones, subtítulos o un asiento en el panel. Solo lo ven los organizadores.',
  notesLabel: 'Notas para los organizadores (opcional)',
  notesHelp: 'Cualquier otra cosa que los organizadores deban saber, como los días que no puedes asistir.',
  reviewStep: 'Revisar y enviar',
});

/** One wording of the form in the page's language; a site's own text stays as written. */
export function pitchWords(options, key, text) {
  const english = pitchText(options, key);
  return options?.wording?.[key] || !WORDING[key] ? english : text(english, WORDING[key]);
}

const LEVELS = Object.freeze({
  everyone: 'Todo el público',
  beginner: 'Personas nuevas en el tema',
  intermediate: 'Personas con algo de experiencia',
  advanced: 'Profesionales con experiencia',
});

/** The audience levels, as { id, label } in the page's language. */
export function audienceLevels(text) {
  return AUDIENCE_LEVELS.map(({ id, label }) => ({ id, label: text(label, LEVELS[id] ?? label) }));
}

const CHECKS = new Map([
  ['Enter a session title.', 'Escribe el título de la sesión.'],
  ['Describe your session idea.', 'Describe tu idea para la sesión.'],
  ['Enter your name.', 'Escribe tu nombre.'],
  ['Choose one of the listed formats.', 'Elige uno de los formatos de la lista.'],
  ['Choose one of the listed tracks.', 'Elige uno de los ejes temáticos de la lista.'],
  ['Choose one of the listed lengths.', 'Elige una de las duraciones de la lista.'],
  ['Choose one of the listed audience levels.', 'Elige una de las opciones de la lista.'],
  ['This call takes one presenter per pitch.', 'Esta convocatoria admite una sola persona por propuesta.'],
  ['Enter the co-presenter’s name.', 'Escribe el nombre de esta persona.'],
  ['Enter the co-presenter’s email address.', 'Escribe el correo electrónico de esta persona.'],
  ['Enter an email address like name@example.org.', 'Escribe un correo electrónico como nombre@example.org.'],
  ['This address is already on the pitch.', 'Este correo ya está en la propuesta.'],
  ['Agree to organizer review before submitting.', 'Marca la casilla para aceptar antes de enviar.'],
]);
const NUMBERED = [
  [/^Use at most (\d+) characters\.$/, (n) => `Usa ${n} caracteres como máximo.`],
  [/^Add at most (\d+) co-presenters\.$/, (n) => `Puedes agregar ${n} ${n === '1' ? 'ponente' : 'ponentes'} como máximo.`],
];

/** The Spanish of one message of shared/pitchForm checkPitch. */
export function pitchCheckSpanish(english) {
  for (const [pattern, words] of NUMBERED) {
    const found = pattern.exec(english);
    if (found) return words(found[1]);
  }
  return CHECKS.get(english) ?? 'Revisa esta respuesta.';
}

// By error code; `forbidden` covers an unverified address and a deleted account.
const REFUSALS = new Map([
  ['unauthenticated', 'Tu sesión venció. Inicia sesión de nuevo.'],
  ['unauthorized', 'Inicia sesión para enviar una propuesta.'],
  ['forbidden', 'Inicia sesión de nuevo con un correo verificado para enviar una propuesta.'],
  ['payload-too-large', 'La propuesta es demasiado larga.'],
  ['bad-request', 'Falta una respuesta o hay que corregirla.'],
  ['not-found', 'La convocatoria está cerrada.'],
  ['form-changed', 'Los organizadores cambiaron el formulario. Vuelve a cargar la página y revisa tus respuestas.'],
  ['conflict', 'Cambiaste tus respuestas después de enviar.'],
  ['rate-limited', 'Enviaste varias propuestas en poco tiempo. Espera 15 minutos e inténtalo de nuevo.'],
  ['unconfirmed', 'El servidor no confirmó tu propuesta. Es posible que esté guardada.'],
  ['already-done', 'Es posible que tu propuesta ya esté guardada.'],
]);

/** The Spanish for a pitch that was not sent. */
export function pitchRefusalSpanish(error) {
  return REFUSALS.get(error?.code) ?? 'No se pudo guardar la propuesta.';
}

// The Spanish for what a speaker's own pages could not load, save or send
// (functions/src/speakers, functions/src/materials, admin/adminApi.js). The
// code names the refusal; one with no Spanish here reads as a general sentence.
const EXPIRED = 'Tu sesión venció. Inicia sesión de nuevo.';
const REFUSALS = Object.freeze({
  unconfirmed: 'El servidor no confirmó el cambio. Es posible que se haya guardado. Abre esta página en otra pestaña para comprobarlo antes de intentarlo de nuevo.',
  unreachable: 'No pudimos conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo.',
  unauthenticated: EXPIRED,
  unauthorized: EXPIRED,
  forbidden: 'Esta cuenta no tiene permiso para hacer esto. Escribe al equipo del evento.',
  'not-found': 'No encontramos este registro. Escribe al equipo del evento.',
  'already-done': 'Esto ya se guardó. Abre esta página en otra pestaña para ver la versión más reciente.',
  'already-created': 'Esto ya se agregó, y lo que está guardado es distinto de este formulario. No se cambió nada. Búscalo en la lista y edítalo ahí.',
  'photo-in-use': 'Esa foto se quitó. Súbela de nuevo para usarla.',
  'photo-upload-limit': 'Llegaste al límite de fotos que puedes subir. Escribe al equipo del evento.',
  'too-large': 'Ese archivo pesa demasiado. El límite es de 9 MB.',
});
const FIELDS = Object.freeze({
  firstName: 'Nombre',
  lastName: 'Apellido',
  pronouns: 'Pronombres',
  organization: 'Organización',
  jobTitle: 'Cargo',
  bio: 'Biografía',
  headshotPath: 'Foto',
  socialHandles: 'Enlaces',
  travel: 'Viaje',
  accessNeeds: 'Necesidades de accesibilidad',
  avNeeds: 'Necesidades de audio y video',
});
// Refusals that the server tells apart by their sentence alone.
const SENTENCES = Object.freeze([
  [/already been reviewed/, 'El equipo del evento ya revisó este material. Pídele que lo cambie.'],
  [/^url:? must be an http/i, 'Escribe un enlace que empiece por http:// o https://.'],
  [/^filename: must be .*?(\d+) characters/i, (limit) => `El nombre debe tener entre 1 y ${limit} caracteres, sin caracteres de control. Cámbialo e inténtalo de nuevo.`],
  [/already has the maximum of (\d+) materials/, (limit) => `Esta sesión ya tiene el máximo de ${limit} materiales.`],
]);

function fieldWords({ field, message }) {
  if (!field || !Object.hasOwn(FIELDS, field.replace(/^logistics\./, ''))) return null;
  const name = FIELDS[field.replace(/^logistics\./, '')];
  const limit = /at most (\d+) (characters|entries)/.exec(message);
  if (!limit) return `Revisa este dato: ${name}.`;
  return limit[2] === 'entries' ? `${name}: agrega ${limit[1]} como máximo.` : `${name}: usa ${limit[1]} caracteres o menos.`;
}

/** Why a request failed, as [English, Spanish]. The two sentences are for a failure with no words of its own. */
export function speakerRefusalWords(error, english, spanish) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const words = () => {
    if (error?.spanish) return error.spanish;
    for (const [pattern, sentence] of SENTENCES) {
      const match = pattern.exec(message);
      if (match) return typeof sentence === 'string' ? sentence : sentence(match[1]);
    }
    if (typeof error?.code === 'string' && Object.hasOwn(REFUSALS, error.code)) return REFUSALS[error.code];
    return (error?.fieldErrors ?? []).map(fieldWords).filter(Boolean).join(' ') || spanish;
  };
  return [message || english, words()];
}

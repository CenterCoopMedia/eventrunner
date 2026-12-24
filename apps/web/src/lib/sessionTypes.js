// Session formats on the session-card schedule (#2055). A format is CMS
// vocabulary (ADR 0001, decision 10): the page presents the word, it never
// invents one. The cards give each format its own color and a drawn icon so
// a reader scanning a hallway screen can pick out the keynotes and the
// breaks. Color is never the only signal: the chip always prints the word.
//
// Colors are six slots, `--session-type-1` to `--session-type-6`, which the
// style sheet sets for light and dark mode separately. A format takes the
// slot of its place in the event's own list of formats, so the same format
// keeps the same color on every day and in the filter bar. A seventh format
// shares slot one; the word still tells them apart.

/** The number of color slots the style sheet defines. */
export const SESSION_TYPE_SLOTS = 6;

// A drawn icon for formats whose word says what happens. Matched on whole
// words, so "Lightning talks" and "Keynote address" find theirs, and a word
// with no icon gets the plain mark.
const ICON_WORDS = [
  ['keynote', ['keynote', 'plenary', 'opening', 'closing', 'welcome']],
  ['workshop', ['workshop', 'training', 'lab', 'clinic', 'hands-on']],
  ['panel', ['panel', 'discussion', 'roundtable', 'conversation', 'fireside']],
  ['lightning', ['lightning', 'pitch', 'pitches', 'showcase']],
  ['break', ['break', 'lunch', 'breakfast', 'coffee', 'meal', 'check-in', 'registration']],
  ['social', ['social', 'reception', 'happy', 'party', 'networking', 'dinner']],
];

/** The icon name for a format word, or 'session' when none fits. */
export function sessionTypeIcon(format) {
  const words = String(format ?? '').toLowerCase().split(/[^a-z-]+/).filter(Boolean);
  for (const [icon, names] of ICON_WORDS) {
    if (words.some((word) => names.includes(word))) return icon;
  }
  return 'session';
}

/** False for a break, a meal and check-in: on the schedule, but no session. */
export function isSessionType(format) {
  return sessionTypeIcon(format) !== 'break' && !/\b(dinner|brunch|supper)\b/i.test(format ?? '');
}

/**
 * Format → color slot (1 to SESSION_TYPE_SLOTS), in the order of `formats`.
 *
 * @param {string[]} formats the event's formats, in a stable order
 * @returns {Map<string, number>}
 */
export function sessionTypeSlots(formats) {
  const slots = new Map();
  for (const format of formats) {
    if (!slots.has(format)) slots.set(format, (slots.size % SESSION_TYPE_SLOTS) + 1);
  }
  return slots;
}

// The everyday format words, in Spanish. Only a format that is one of these
// words and nothing more: "Workshop" reads "Taller", and "Data workshop" is
// the organizer's own name for it and stays as typed.
const SPANISH = new Map(Object.entries({
  keynote: 'Conferencia principal', plenary: 'Plenaria', workshop: 'Taller', training: 'Capacitación', panel: 'Panel',
  discussion: 'Conversación', roundtable: 'Mesa redonda', session: 'Sesión', talk: 'Charla', presentation: 'Presentación',
  'lightning talk': 'Charla relámpago', 'lightning talks': 'Charlas relámpago', break: 'Pausa', lunch: 'Almuerzo',
  breakfast: 'Desayuno', dinner: 'Cena', reception: 'Recepción', social: 'Encuentro social', 'check-in': 'Acreditación', registration: 'Registro',
}));
const sessionTypeSpanish = (format) => SPANISH.get(format.trim().toLowerCase()) ?? null;

/** A format as the plain tag says it: as stored, or its Spanish. */
export function sessionFormatWord(format, language) {
  return (language === 'es' && sessionTypeSpanish(format)) || format;
}

/**
 * A format as a chip says it, in sentence case ("Break", "Lightning talk"):
 * an all-lowercase format has its first letter raised; a format the
 * organizer cased themselves ("iOS workshop") is kept exactly as typed.
 */
export function sessionTypeLabel(format, language = 'en') {
  if (typeof format !== 'string' || !format) return '';
  const spanish = language === 'es' ? sessionTypeSpanish(format) : null;
  if (spanish) return spanish;
  if (format !== format.toLocaleLowerCase(language)) return format;
  return format.charAt(0).toLocaleUpperCase(language) + format.slice(1);
}

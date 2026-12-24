'use strict';

// The Spanish of the words a new site is set up with (scripts/lib/seed.cjs):
// page names, section headings and a few labels (#2055). A record is read in
// Spanish here only while its English is still the word it was set up with. An
// organizer's own Spanish comes first, and an organizer's own English stays as
// typed. scripts/lib/builtInSpanish.test.cjs fails when a seeded name has no
// Spanish here.
//
// This is display only. A site with nothing but these words has no Spanish of
// its own, so they do not send a visitor to Spanish or list a Spanish address:
// those questions ask resolveContentVariant.

const { contentLanguages, resolveContentVariant } = require('./contentLanguages.cjs');

const NAMES = Object.freeze({
  Home: 'Inicio',
  Schedule: 'Programa',
  Speakers: 'Ponentes',
  Sponsors: 'Patrocinadores',
  Travel: 'Cómo llegar',
  FAQ: 'Preguntas',
  'Frequently asked questions': 'Preguntas frecuentes',
  Conduct: 'Conducta',
  'Code of conduct': 'Código de conducta',
  Contact: 'Contacto',
  Privacy: 'Privacidad',
  'Privacy policy': 'Política de privacidad',
  Terms: 'Términos',
  'Terms of service': 'Términos del servicio',
  Attendees: 'Asistentes',
  Updates: 'Novedades',
  Recap: 'Resumen',
  Guidelines: 'Guía para ponentes',
  'City guide': 'Guía de la ciudad',
  Hero: 'Portada',
  'Key facts': 'Datos clave',
  Details: 'Detalles',
  Highlights: 'Lo más destacado',
  'By the numbers': 'En cifras',
  History: 'Historia',
  'Footer links': 'Enlaces del pie de página',
  'Sponsorship packages': 'Paquetes de patrocinio',
  'Page header': 'Encabezado de la página',
  Venue: 'Sede',
  'Venue map': 'Mapa de la sede',
  Lodging: 'Alojamiento',
  'Getting here': 'Cómo llegar',
  Shuttle: 'Transporte del evento',
  'Around the venue': 'Cerca de la sede',
  'Travel help': 'Ayuda con el viaje',
  Introduction: 'Introducción',
  'Questions and answers': 'Preguntas y respuestas',
  'What we expect': 'Qué esperamos',
  'Ways to reach us': 'Cómo contactarnos',
  'What we collect': 'Qué datos recopilamos',
  'Who we share it with': 'Con quién los compartimos',
  'How long we keep it': 'Cuánto tiempo los conservamos',
  'Your choices': 'Tus opciones',
  Accounts: 'Cuentas',
  Registration: 'Inscripción',
  Disclaimers: 'Avisos legales',
  Summary: 'Resumen',
  'Photos and recordings': 'Fotos y grabaciones',
  'More from the event': 'Más del evento',
  Feedback: 'Comentarios',
  'Session formats': 'Formatos de sesión',
  Deadlines: 'Fechas límite',
  'On-site setup': 'Equipo en la sala',
  'Sharing your materials': 'Cómo compartir tus materiales',
  Questions: 'Preguntas',
  'Places to eat': 'Dónde comer',
  'Things to see': 'Qué ver',
  'Getting around': 'Cómo moverse',
});

// On any other section this word is about journalism.
const CONDUCT_REPORTING = Object.freeze({ Reporting: 'Cómo denunciar un problema' });

// The seeded blocks whose label is finished text, not an instruction.
const BLOCK_LABELS = Object.freeze({
  'info.when': { When: 'Cuándo' },
  'info.where': { Where: 'Dónde' },
  'info.who': { Who: 'Para quién' },
  'footer.contact_link': { 'Contact the organizers': 'Contactar con la organización' },
  'contact_channels.support': { 'Email the organizers': 'Escribir a la organización' },
});
const LINK_GROUPS = Object.freeze({ About: 'Acerca del evento', Email: 'Correo electrónico' });

const own = (table, key) => (typeof key === 'string' && Object.hasOwn(table, key.trim()) ? table[key.trim()] : null);

function builtInNames(record, fields) {
  const spanish = {};
  for (const field of fields) {
    if (typeof record[field] !== 'string' || !record[field].trim()) continue;
    const word = own(NAMES, record[field])
      ?? (record.id === 'conduct_reporting' ? own(CONDUCT_REPORTING, record[field]) : null);
    // One coherent unit, as in resolveContentVariant.
    if (!word) return null;
    spanish[field] = word;
  }
  return Object.keys(spanish).length ? spanish : null;
}

function builtInBlock(block) {
  // A note is the organizer's own text, and a block has one language mark.
  if (block.blockType === 'fact' && block.note && block.seeded !== true) return null;
  const label = own(BLOCK_LABELS[`${block.section}.${block.field}`] ?? {}, block.label);
  return label ? { label } : null;
}

/**
 * resolveContentVariant for text on the screen: where the organizer has no
 * Spanish, the words the site was set up with read in Spanish.
 *
 * @returns {{ value: object, language: 'en'|'es' }}
 */
function resolveDisplayVariant(record, kind, requestedLanguage, event = {}) {
  const variant = resolveContentVariant(record, kind, requestedLanguage, event);
  if (!record || variant.requestedLanguage !== 'es' || !contentLanguages(event).available.includes('es')) return variant;
  let { value, language } = variant;
  if (language !== 'es') {
    const spanish = kind === 'page' ? builtInNames(record, record.systemPage === true ? ['label'] : ['label', 'title'])
      : kind === 'section' ? builtInNames(record, ['label'])
        : kind === 'block' ? builtInBlock(record) : null;
    if (spanish) {
      value = { ...record, ...spanish };
      language = 'es';
    }
  }
  // Links are grouped by this word, so every link under it changes together.
  const group = kind === 'block' && record.blockType === 'link_group' ? own(LINK_GROUPS, record.group) : null;
  if (group) value = { ...value, group };
  return { ...variant, value, language, fallback: language !== 'es' };
}

module.exports = { resolveDisplayVariant };

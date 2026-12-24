'use strict';

// The Spanish of the words a new site is set up with (scripts/lib/seed.cjs):
// page names, section headings and a few labels (#2055). A record is read in
// Spanish here only while it is one that setup made, by its id, and its English
// is still the word that record was set up with. An organizer's own Spanish
// comes first, and an organizer's own English stays as typed. scripts/lib/builtInSpanish.test.cjs fails when a seeded name has no
// Spanish here.
//
// This is display only. A site with nothing but these words has no Spanish of
// its own, so they do not send a visitor to Spanish or list a Spanish address:
// those questions ask resolveContentVariant.

const { contentLanguages, resolveContentVariant } = require('./contentLanguages.cjs');

// Each record has its own words: the same word on another record, or on one an
// organizer added, is theirs. "Guidelines" as the name of the travel page may
// be for attendees.
const PAGE_NAMES = Object.freeze({
  home: { Home: 'Inicio' },
  schedule: { Schedule: 'Programa' },
  speakers: { Speakers: 'Ponentes' },
  sponsors: { Sponsors: 'Patrocinadores' },
  travel: { Travel: 'Cómo llegar' },
  faq: { FAQ: 'Preguntas', 'Frequently asked questions': 'Preguntas frecuentes' },
  conduct: { Conduct: 'Conducta', 'Code of conduct': 'Código de conducta' },
  contact: { Contact: 'Contacto' },
  privacy: { Privacy: 'Privacidad', 'Privacy policy': 'Política de privacidad' },
  terms: { Terms: 'Términos', 'Terms of service': 'Términos del servicio' },
  attendees: { Attendees: 'Asistentes' },
  updates: { Updates: 'Novedades' },
  recap: { Recap: 'Resumen' },
  guidelines: { Guidelines: 'Guía para ponentes' },
  city_guide: { 'City guide': 'Guía de la ciudad' },
});
const SECTION_NAMES = Object.freeze({
  hero: { Hero: 'Portada' },
  info: { 'Key facts': 'Datos clave' },
  details: { Details: 'Detalles' },
  highlights: { Highlights: 'Lo más destacado' },
  stats: { 'By the numbers': 'En cifras' },
  history: { History: 'Historia' },
  sponsors: { Sponsors: 'Patrocinadores' },
  footer: { 'Footer links': 'Enlaces del pie de página' },
  sponsor_packages: { 'Sponsorship packages': 'Paquetes de patrocinio' },
  travel_header: { 'Page header': 'Encabezado de la página' },
  travel_venue: { Venue: 'Sede' },
  travel_map: { 'Venue map': 'Mapa de la sede' },
  travel_lodging: { Lodging: 'Alojamiento' },
  travel_transit: { 'Getting here': 'Cómo llegar' },
  travel_shuttle: { Shuttle: 'Transporte del evento' },
  travel_local: { 'Around the venue': 'Cerca de la sede' },
  travel_help: { 'Travel help': 'Ayuda con el viaje' },
  faq_intro: { Introduction: 'Introducción' },
  faq_items: { 'Questions and answers': 'Preguntas y respuestas' },
  conduct_intro: { Introduction: 'Introducción' },
  conduct_expectations: { 'What we expect': 'Qué esperamos' },
  conduct_reporting: { Reporting: 'Cómo denunciar un problema' },
  contact_intro: { Introduction: 'Introducción' },
  contact_channels: { 'Ways to reach us': 'Cómo contactarnos' },
  privacy_intro: { Introduction: 'Introducción' },
  privacy_data: { 'What we collect': 'Qué datos recopilamos' },
  privacy_sharing: { 'Who we share it with': 'Con quién los compartimos' },
  privacy_retention: { 'How long we keep it': 'Cuánto tiempo los conservamos' },
  privacy_rights: { 'Your choices': 'Tus opciones' },
  privacy_contact: { Contact: 'Contacto' },
  terms_intro: { Introduction: 'Introducción' },
  terms_accounts: { Accounts: 'Cuentas' },
  terms_registration: { Registration: 'Inscripción' },
  terms_conduct: { Conduct: 'Conducta' },
  terms_liability: { Disclaimers: 'Avisos legales' },
  terms_contact: { Contact: 'Contacto' },
  recap_summary: { Summary: 'Resumen' },
  recap_stats: { 'By the numbers': 'En cifras' },
  recap_highlights: { Highlights: 'Lo más destacado' },
  recap_media: { 'Photos and recordings': 'Fotos y grabaciones' },
  recap_next: { 'More from the event': 'Más del evento' },
  recap_survey: { Feedback: 'Comentarios' },
  guidelines_intro: { Introduction: 'Introducción' },
  guidelines_formats: { 'Session formats': 'Formatos de sesión' },
  guidelines_deadlines: { Deadlines: 'Fechas límite' },
  guidelines_av: { 'On-site setup': 'Equipo en la sala' },
  guidelines_sharing: { 'Sharing your materials': 'Cómo compartir tus materiales' },
  guidelines_help: { Questions: 'Preguntas' },
  city_guide_intro: { Introduction: 'Introducción' },
  city_guide_eat: { 'Places to eat': 'Dónde comer' },
  city_guide_see: { 'Things to see': 'Qué ver' },
  city_guide_around: { 'Getting around': 'Cómo moverse' },
});

// The seeded blocks whose label is finished text, not an instruction.
const BLOCK_LABELS = Object.freeze({
  'info.when': { When: 'Cuándo' },
  'info.where': { Where: 'Dónde' },
  'info.who': { Who: 'Para quién' },
  'footer.contact_link': { 'Contact the organizers': 'Contactar con la organización' },
  'contact_channels.support': { 'Email the organizers': 'Escribir a la organización' },
});
// By section: another section's "About" group is the organizer's.
const LINK_GROUPS = Object.freeze({
  footer: { About: 'Acerca del evento' },
  contact_channels: { Email: 'Correo electrónico' },
});

const own = (table, key) => (table && typeof key === 'string' && Object.hasOwn(table, key.trim()) ? table[key.trim()] : null);

function builtInNames(names, record, fields) {
  const spanish = {};
  for (const field of fields) {
    if (typeof record[field] !== 'string' || !record[field].trim()) continue;
    const word = own(names, record[field]);
    // One coherent unit, as in resolveContentVariant.
    if (!word) return null;
    spanish[field] = word;
  }
  return Object.keys(spanish).length ? spanish : null;
}

/**
 * resolveContentVariant for text on the screen: where the organizer has no
 * Spanish, the words the site was set up with read in Spanish. A fact's value
 * and note are the organizer's, so only its label changes: `labelLanguage`
 * marks it. `groupLabel` is what a link group's name says; `group` stays the
 * key, so two groups never become one.
 *
 * @returns {{ value: object, language: 'en'|'es' }}
 */
function resolveDisplayVariant(record, kind, requestedLanguage, event = {}) {
  const variant = resolveContentVariant(record, kind, requestedLanguage, event);
  if (!record || variant.requestedLanguage !== 'es' || !contentLanguages(event).available.includes('es')) return variant;
  let { value, language } = variant;
  // A Spanish name the organizer started and did not finish keeps the English
  // the editor promises, never a third wording.
  const started = ['label', 'title'].some((field) => typeof record.translations?.es?.[field] === 'string' && record.translations.es[field].trim());
  if (language !== 'es' && !started) {
    const spanish = kind === 'page' ? builtInNames(own(PAGE_NAMES, record.id), record, record.systemPage === true ? ['label'] : ['label', 'title'])
      : kind === 'section' ? builtInNames(own(SECTION_NAMES, record.id), record, ['label']) : null;
    const label = kind === 'block' ? own(own(BLOCK_LABELS, `${record.section}.${record.field}`), record.label) : null;
    if (label && record.blockType === 'fact') {
      value = { ...record, label, labelLanguage: 'es' };
    } else if (spanish || label) {
      value = { ...record, ...(spanish ?? { label }) };
      language = 'es';
    }
  }
  const group = kind === 'block' && record.blockType === 'link_group' ? own(own(LINK_GROUPS, record.section), record.group) : null;
  if (group) value = { ...value, groupLabel: group };
  return { ...variant, value, language, fallback: language !== 'es' };
}

module.exports = { resolveDisplayVariant };

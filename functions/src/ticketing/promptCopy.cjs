'use strict';

// The registration prompt wording the providers ship, in each attendee
// language. A provider returns one of these pairs; a label staff typed in
// the ticket settings stays a plain string and is sent as written.
const PROMPT_COPY = Object.freeze({
  claim: Object.freeze({ en: 'Claim your ticket', es: 'Reclama tu entrada' }),
  getTicket: Object.freeze({ en: 'Get your ticket', es: 'Consigue tu entrada' }),
  chooseTickets: Object.freeze({ en: 'Choose tickets', es: 'Elige tus entradas' }),
  register: Object.freeze({ en: 'Register for the event', es: 'Regístrate para el evento' }),
  contactOrganizers: Object.freeze({ en: 'Contact the organizers', es: 'Escribe a los organizadores' }),
  organizerConfirms: Object.freeze({
    en: 'An organizer will confirm your registration.',
    es: 'Un organizador confirmará tu registro.',
  }),
});

/** The text of a prompt value in `language`: a shipped pair or a staff string. */
function promptText(value, language) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return value[language] ?? value.en ?? '';
}

module.exports = { PROMPT_COPY, promptText };

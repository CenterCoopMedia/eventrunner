'use strict';

const { contentLanguages } = require('shared/contentLanguages');

function registrationLanguage(event, requested) {
  return contentLanguages(event).available.includes(requested) ? requested : null;
}

/** The language a person used in a form, else the one of their first sign-in, else the event default. */
function attendeeLanguage(registration, event) {
  return [registration?.registrationLanguage, registration?.signInLanguage]
    .find((saved) => saved === 'en' || saved === 'es') ?? contentLanguages(event).default;
}

/** The language a request names when the event offers it, else the event default. */
function requestLanguage(event, requested) {
  return registrationLanguage(event, requested) ?? contentLanguages(event).default;
}

module.exports = { registrationLanguage, attendeeLanguage, requestLanguage };

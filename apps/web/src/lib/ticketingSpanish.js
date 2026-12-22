// The Spanish for ticketing messages that arrive in English: the server's
// refusals, the public catalog's closed reasons and the shared answer checks.
// The server answers English only, so a message with no Spanish here reads as
// a general sentence, never as English on a Spanish page.

import { answerText } from 'shared/registrationForm';
import { paymentStatusLabel, refundStateLabel, ticketStatusLabel } from './ticketingDetails.js';

const REVIEW = 'Los organizadores tienen que revisar este pedido. Comunícate con ellos.';
const NOT_CONFIGURED = 'La venta de entradas no está configurada. Inténtalo más tarde.';
const GENERAL = 'No pudimos completar la solicitud. Inténtalo de nuevo o comunícate con los organizadores.';

// By error code. A code that covers more than one refusal has words that fit each.
const REFUSALS = Object.freeze({
  network: 'No pudimos conectar con la venta de entradas. Comprueba tu conexión e inténtalo de nuevo.',
  unauthenticated: 'Tu sesión venció. Inicia sesión de nuevo.',
  unauthorized: 'Inicia sesión para comprar o ver tus entradas.',
  'email-unverified': 'Verifica tu correo antes de comprar o ver entradas.',
  'not-found': 'Este pedido no está disponible en esta cuenta. Inicia sesión con el correo verificado de quien hizo la compra o comunícate con los organizadores.',
  'payment-link': 'No se pudo verificar el enlace de pago. Consulta el estado de tu pedido o comunícate con los organizadores.',
  'rate-limited': 'Hiciste demasiados intentos. Espera un momento e inténtalo de nuevo.',
  'read-only-demo': 'La compra de entradas está desactivada en esta demostración.',
  'config-unavailable': 'La configuración del evento no está disponible. Inténtalo más tarde.',
  'ticketing-unavailable': 'La venta de entradas no está disponible en este momento. Inténtalo más tarde.',
  'account-not-ready': 'Tu cuenta todavía se está preparando. Espera un momento e inténtalo de nuevo.',
  'catalog-changed': 'Los precios o las condiciones de las entradas cambiaron. Revísalos antes de continuar.',
  'invalid-checkout': 'Revisa las entradas y los datos de cada asistente e inténtalo de nuevo.',
  'idempotency-conflict': 'Esta solicitud ya pertenece a otro pedido. Reanuda el pedido original.',
  'sales-closed': 'La venta de entradas está cerrada en este momento.',
  'sold-out': 'No quedan suficientes entradas o extras para este pedido.',
  'ticket-unavailable': 'Un tipo de entrada que elegiste no está disponible.',
  'quantity-out-of-range': 'La cantidad de entradas no está dentro de los límites del pedido.',
  'amount-out-of-range': 'Este pedido supera el importe máximo de pago.',
  'amount-too-small': 'Este pedido no alcanza el importe mínimo para pagar con tarjeta.',
  'add-on-unavailable': 'Un extra que elegiste no está disponible para su entrada.',
  'add-on-acknowledgement-required': 'Confirma las condiciones de cada extra para cada asistente que lo agrega.',
  'email-ending-required': 'Una entrada que elegiste es solo para ciertos correos electrónicos. Revisa el correo de cada asistente.',
  'duplicate-free-recipient': 'Cada entrada gratuita necesita un correo distinto, y un correo de este pedido está repetido o ya tiene una entrada gratuita.',
  'free-seat-limit': 'Llegaste al límite de entradas gratuitas para este evento. Comunícate con los organizadores.',
  'promo-invalid': 'Este código no es válido.',
  'promo-not-applicable': 'Este código no se aplica a las entradas que elegiste.',
  'promo-order-limit': 'Este código no se puede usar para tantas entradas o extras en un mismo pedido.',
  'promo-exhausted': 'Este código ya no tiene usos disponibles.',
  'inventory-invalid': REVIEW,
  'inventory-event-mismatch': REVIEW,
  'inventory-released': REVIEW,
  'order-scope-mismatch': REVIEW,
  'attempt-unavailable': REVIEW,
});

/** A failed ticketing request as [English, Spanish]. */
export function refusalWords(error) {
  return [
    error?.message || 'Checkout could not be opened. Retry the saved request.',
    (error?.code && Object.hasOwn(REFUSALS, error.code) && REFUSALS[error.code]) || GENERAL,
  ];
}

// The states an attendee sees, by the stored value (shared/ticketCommerce).
const TICKET_STATES = Object.freeze({
  valid: 'Válida', cancelled: 'Cancelada', refunded: 'Reembolsada', pending_info: 'Faltan los datos de la persona',
});
const PAYMENT_STATES = Object.freeze({
  unpaid: 'Sin pagar', pending: 'Confirmando el pago', succeeded: 'Pagado', failed: 'El pago falló', expired: 'Vencido',
});
const REFUND_STATES = Object.freeze({
  none: 'Sin reembolso', pending: 'Reembolso pendiente', partial: 'Reembolso parcial', full: 'Reembolso total',
  failed: 'El reembolso falló', requires_action: 'Los organizadores deben revisarlo',
});
const stateWords = (english, spanish) => (state, text) => text(english(state), (Object.hasOwn(spanish, state) && spanish[state]) || 'No disponible');

export const ticketStateWords = stateWords(ticketStatusLabel, TICKET_STATES);
export const paymentStateWords = stateWords(paymentStatusLabel, PAYMENT_STATES);
export const refundStateWords = stateWords(refundStateLabel, REFUND_STATES);

const CLOSED = Object.freeze({
  'Ticket sales are not configured.': NOT_CONFIGURED,
  'Ticket sales are paused.': 'La venta de entradas está en pausa.',
  'This event is sold out.': 'Las entradas para este evento están agotadas.',
  'Ticket purchases are disabled in this historical demo.': REFUSALS['read-only-demo'],
});

/** Why the catalog sells nothing now, as [English, Spanish]. */
export function closedReasonWords(reason) {
  return [
    reason || 'The organizers are not accepting new ticket orders right now.',
    (reason && Object.hasOwn(CLOSED, reason) && CLOSED[reason]) || 'Los organizadores no aceptan pedidos nuevos en este momento.',
  ];
}

// Why the server did not save registration answers (functions/src/ticketing/ticketAnswers.cjs).
const NOT_SAVED = Object.freeze({
  'answers-changed': 'Tus respuestas guardadas cambiaron. Recarga la página para revisarlas antes de guardar de nuevo.',
  unauthorized: 'Tu sesión venció. Inicia sesión de nuevo.',
  forbidden: 'Solo puedes responder por una entrada que tienes.',
  'not-found': 'Esa entrada no existe.',
  'ticket-not-valid': 'Esta entrada no es válida, así que no acepta respuestas.',
  'account-answers-unavailable': 'Este evento usa entradas, así que las respuestas se guardan con tu entrada. Recarga la página.',
  'payload-too-large': 'Las respuestas son demasiado largas.',
});

/** Why the answers were not saved, as [English, Spanish]. */
export function notSavedWords(error) {
  return [
    `${error?.message || 'Your answers could not be saved.'} Your answers are still here.`,
    `${(error?.code && Object.hasOwn(NOT_SAVED, error.code) && NOT_SAVED[error.code]) || 'No se pudieron guardar tus respuestas.'} Tus respuestas siguen aquí.`,
  ];
}

// The reasons checkAnswers gives (shared/registrationForm), in its own words,
// and the one the registration page adds.
const ANSWERS = Object.freeze({
  'Answer this question.': 'Responde esta pregunta.',
  'Enter text.': 'Escribe tu respuesta.',
  'Choose yes or no.': 'Elige sí o no.',
  'Choose one of the listed answers.': 'Elige una de las respuestas de la lista.',
  'Choose from the listed answers.': 'Elige entre las respuestas de la lista.',
  'Choose how you appear in the directory.': 'Elige cómo apareces en el directorio.',
  'Choose your dietary needs.': 'Elige tus necesidades alimentarias.',
  'Describe your other dietary need.': 'Describe tu otra necesidad alimentaria.',
  'This question is no longer asked.': 'Esta pregunta ya no está en el formulario.',
  'The organizers changed this question. Choose your answer again.': 'Los organizadores cambiaron esta pregunta. Elige tu respuesta de nuevo.',
  'This question cannot be answered.': 'Esta pregunta no se puede responder.',
  'Enter a phone number with 7 to 15 digits. You can use +, spaces, parentheses, dots and hyphens, and an extension such as x123.':
    'Escribe un número de teléfono de 7 a 15 dígitos. Puedes usar +, espacios, paréntesis, puntos y guiones, y una extensión como x123.',
});

/** Why an answer was refused, in the page's language. */
export function answerRefusal(reason, text) {
  const longest = /^Use at most (\d+) characters\.$/.exec(reason);
  if (longest) return text(reason, `Usa como máximo ${longest[1]} caracteres.`);
  return text(reason, (Object.hasOwn(ANSWERS, reason) && ANSWERS[reason]) || 'Revisa esta respuesta.');
}

// The default words of the standard questions. Wording that staff wrote stays
// as written. Photo consent and the directory listing are consents, stored
// with the words the person saw, so their Spanish waits for approval (#2216).
const DEFAULT_WORDS = Object.freeze({
  organization: { Organization: 'Organización' },
  jobTitle: { 'Job title': 'Cargo' },
  phone: {
    'Phone number': 'Número de teléfono',
    'Private to event staff. Include the country code for an international number.': 'Solo lo ve el equipo del evento. Incluye el código de país si el número es internacional.',
  },
  dietary: {
    'Dietary needs': 'Necesidades alimentarias',
    'Choose any that apply. Choose Other to describe something else.': 'Elige todas las que correspondan. Elige Otra para describir algo más.',
  },
  accessNeeds: {
    'Access needs': 'Necesidades de accesibilidad',
    'Anything the organizers should arrange so you can take part.': 'Lo que los organizadores deban preparar para que puedas participar.',
  },
});
const DIETARY = Object.freeze({
  Vegetarian: 'Vegetariana', Vegan: 'Vegana', Halal: 'Halal', Kosher: 'Kosher', 'Gluten-free': 'Sin gluten',
  'Dairy-free': 'Sin lácteos', 'Nut allergy': 'Alergia a los frutos secos', Other: 'Otra',
});
const translated = (words, english, text) => text(english, Object.hasOwn(words, english) ? words[english] : english);

/** A question's label or help in the page's language, when it is that standard question's own default. */
export const questionWords = (question, words, text) => (
  question.standard && Object.hasOwn(DEFAULT_WORDS, question.id) ? translated(DEFAULT_WORDS[question.id], words, text) : words
);

/** A dietary choice in the page's language. The stored value stays English. */
export const dietaryWords = (choice, text) => translated(DIETARY, choice, text);

/** An answer as text in the page's language, where the words are the site's own. */
export function answerWords(question, value, text, answered = null) {
  const { kind } = answered ?? question;
  if (kind === 'yes_no' && value === true) return text('Yes', 'Sí');
  if (kind === 'dietary' && Array.isArray(value?.choices)) {
    return value.choices.map((choice) => `${dietaryWords(choice, text)}${choice === 'Other' && value.other ? `: ${value.other}` : ''}`).join('; ');
  }
  return answerText(question, value, answered);
}

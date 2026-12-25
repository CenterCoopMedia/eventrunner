'use strict';

const { buildGlobalTokens, formatEventDates, render } = require('./render.cjs');
const { TEXT_FOOTER_ES, codeHtml, wrap } = require('./templates/layout.cjs');
const { paragraphSlots, withWords, withoutReplaced, writtenWords } = require('./words.cjs');

function spanish({ subject, title, html, text, slots, preheader = '' }) {
  return {
    subject,
    title,
    slots,
    html: wrap(html.join('\n'), { language: 'es', preheader }),
    text: [...text, '', TEXT_FOOTER_ES].join('\n'),
  };
}

function changeNotice(subject, lead) {
  const link = 'Consulta el estado en tu página de solicitudes de cambio:';
  return spanish({
    subject,
    html: [
      '<p>Hola:</p>', `<p>${lead}</p>`,
      `{{#if requests_url}}<p>${link}<br><a href="{{requests_url}}">{{requests_url}}</a></p>{{/if}}`,
      '<p>No hace falta responder a este correo.</p>',
    ],
    text: ['Hola:', '', lead, '', `{{#if requests_url}}${link}\n{{requests_url}}\n\n{{/if}}No hace falta responder a este correo.`],
  });
}

/** The Spanish form of ./templates/eventNotice.cjs. */
function eventNotice(subject, lead, cancel, notice) {
  const leadHtml = `<p>${lead.replace('{{event_title}}', '<a href="{{event_url}}">{{event_title}}</a>')}</p>`;
  const cancelHtml = `<p>${cancel} <a href="{{cancel_url}}">cancela esta inscripción</a>.</p>`;
  const cancelText = `${cancel} cancela esta inscripción: {{cancel_url}}`;
  return {
    notice: { join: 'Participar en línea', page: 'Página del evento', cancel: 'Cancelar mi inscripción', ...notice },
    ...spanish({
    subject,
    slots: {
      opening: { html: leadHtml, text: lead, rest: { html: '<p><a href="{{event_url}}">Página del evento</a></p>' } },
      closing: { html: cancelHtml, text: cancelText, rest: { html: cancelHtml, text: cancelText } },
    },
    html: [
      leadHtml,
      '<p><strong>Cuándo:</strong> {{event_when}}{{#if event_where}}<br><strong>Dónde:</strong> {{event_where}}{{/if}}{{#if event_organizers}}<br>{{event_organizers}}{{/if}}</p>',
      '{{#if join_url}}<p><a href="{{join_url}}">Participa en línea</a></p><p>Si el enlace no funciona, copia esta dirección en tu navegador:<br>{{join_url}}</p>{{/if}}',
      '{{#if join_notes}}<p style="white-space:pre-line;">{{join_notes}}</p>{{/if}}',
      cancelHtml,
    ],
    text: [
      lead, '',
      'Cuándo: {{event_when}}{{#if event_where}}\nDónde: {{event_where}}{{/if}}{{#if event_organizers}}\n{{event_organizers}}{{/if}}',
      'Página del evento: {{event_url}}', '',
      `{{#if join_url}}Participa en línea: {{join_url}}\n\n{{/if}}{{#if join_notes}}{{join_notes}}\n\n{{/if}}${cancelText}`,
    ],
    }),
  };
}

const SPANISH = {
  'announcement.email': spanish({
    subject: '{{announcement_subject}}',
    html: [
      '{{announcement_body}}',
      '{{#if cta_url}}<p><a href="{{cta_url}}">{{cta_label}}</a></p><p>Si el enlace no funciona, copia esta dirección en tu navegador:<br>{{cta_url}}</p>{{/if}}',
      '{{#if unsubscribe_url}}<p>Este es un aviso de {{event_name}}. <a href="{{unsubscribe_url}}">Dejar de recibir avisos</a>.</p>{{/if}}',
    ],
    text: [
      '{{announcement_body}}', '{{#if cta_url}}\n{{cta_label}}: {{cta_url}}\n{{/if}}',
      '{{#if unsubscribe_url}}Este es un aviso de {{event_name}}.\nDejar de recibir avisos: {{unsubscribe_url}}\n{{/if}}',
    ],
  }),
  'attendee.approved': spanish({
    subject: 'Ya tienes tu registro para {{event_name}}',
    html: [
      '<p>Hola{{#if attendee_name}}, {{attendee_name}}{{/if}}:</p>',
      '<p>El equipo del evento aprobó tu registro para {{event_name}}.</p>',
      '<p><a href="{{dashboard_url}}">Abre tu panel</a></p>',
      '{{#if registration_url}}<p>Si todavía no has respondido las preguntas de registro, <a href="{{registration_url}}">respóndelas aquí</a>.</p>{{/if}}',
      '<p>¿Tienes preguntas? Responde a este mensaje.</p>',
    ],
    text: [
      'Hola{{#if attendee_name}}, {{attendee_name}}{{/if}}:', '', 'El equipo del evento aprobó tu registro para {{event_name}}.', '',
      'Abre tu panel: {{dashboard_url}}', '',
      '{{#if registration_url}}Si todavía no has respondido las preguntas de registro, respóndelas aquí:\n{{registration_url}}\n\n{{/if}}¿Tienes preguntas? Responde a este mensaje.',
    ],
  }),
  'ticket.order_confirmation': spanish({
    subject: 'Tu pedido de entradas para {{event_name}}',
    title: 'Gracias por tu pedido',
    slots: paragraphSlots(
      'Tu pedido para {{event_name}} está confirmado.',
      'Cada asistente debe iniciar sesión con el correo asociado a su entrada para reclamarla. Si hubo un pago, Stripe envía el recibo por separado.',
    ),
    html: [
      '<p>Tu pedido para {{event_name}} está confirmado.</p>',
      '<p>Pedido: {{order_reference}}<br>Entradas: {{ticket_count}}{{#if add_ons}}<br>Extras: {{add_ons}}{{/if}}<br>Total: {{total_amount}}</p>',
      '{{#if ticket_days}}<p>{{ticket_days}}</p>{{/if}}',
      '<p><a href="{{cta_url}}">Consulta el pedido y tus entradas</a></p>',
      '<p>Cada asistente debe iniciar sesión con el correo asociado a su entrada para reclamarla. Si hubo un pago, Stripe envía el recibo por separado.</p>',
      '{{#if profile_url}}<p>Después de reclamar su entrada, cada asistente puede crear su perfil para que los demás asistentes sepan quién es. <a href="{{profile_url}}">Crea tu perfil de asistente</a></p>{{/if}}',
    ],
    text: [
      'Tu pedido para {{event_name}} está confirmado.', '', 'Pedido: {{order_reference}}',
      'Entradas: {{ticket_count}}{{#if add_ons}}\nExtras: {{add_ons}}{{/if}}', 'Total: {{total_amount}}{{#if ticket_days}}\n\n{{ticket_days}}{{/if}}', '', 'Consulta el pedido y tus entradas: {{cta_url}}', '',
      'Cada asistente debe iniciar sesión con el correo asociado a su entrada para reclamarla. Si hubo un pago, Stripe envía el recibo por separado.',
      '{{#if profile_url}}\nDespués de reclamar su entrada, cada asistente puede crear su perfil para que los demás asistentes sepan quién es.\nCrea tu perfil de asistente: {{profile_url}}{{/if}}',
    ],
  }),
  'ticket.payment_processing': spanish({
    subject: 'Tu pago bancario para {{event_name}} está en proceso',
    html: [
      '<p>Recibimos tu pedido para {{event_name}}. Tu pago bancario está en proceso y puede tardar hasta cuatro días hábiles.</p>',
      '<p>Pedido: {{order_reference}}<br>Entradas: {{ticket_count}}<br>Total: {{total_amount}}</p>',
      '<p>Reservamos tus lugares mientras se confirma el pago. Te escribiremos de nuevo cuando emitamos tus entradas. Si el banco rechaza el pago, te avisaremos.</p>',
      '<p><a href="{{cta_url}}">Consulta tu pedido</a></p>',
    ],
    text: [
      'Recibimos tu pedido para {{event_name}}. Tu pago bancario está en proceso y puede tardar hasta cuatro días hábiles.', '',
      'Pedido: {{order_reference}}', 'Entradas: {{ticket_count}}', 'Total: {{total_amount}}', '',
      'Reservamos tus lugares mientras se confirma el pago. Te escribiremos de nuevo cuando emitamos tus entradas. Si el banco rechaza el pago, te avisaremos.', '',
      'Consulta tu pedido: {{cta_url}}',
    ],
  }),
  'ticket.payment_failed': spanish({
    subject: 'Tu pago bancario para {{event_name}} no se completó',
    html: [
      '<p>Tu banco no completó el pago de {{total_amount}} del pedido {{order_reference}} para {{event_name}}. No se emitieron entradas y se liberaron los lugares reservados para este pedido.</p>',
      '{{#if sales_open}}<p>Para asistir, haz un pedido nuevo y paga con tarjeta, Link o cuenta bancaria.</p>{{/if}}',
      '{{#if sales_closed}}<p>La inscripción cerró, así que no puedes hacer un pedido nuevo. Para preguntar por una entrada, escribe a {{support_email}}.</p>{{/if}}',
      '<p><a href="{{cta_url}}">{{#if sales_open}}Elige tus entradas{{/if}}{{#if sales_closed}}Consulta tu pedido{{/if}}</a></p>',
    ],
    text: [
      'Tu banco no completó el pago de {{total_amount}} del pedido {{order_reference}} para {{event_name}}. No se emitieron entradas y se liberaron los lugares reservados para este pedido.', '',
      '{{#if sales_open}}Para asistir, haz un pedido nuevo y paga con tarjeta, Link o cuenta bancaria.{{/if}}{{#if sales_closed}}La inscripción cerró, así que no puedes hacer un pedido nuevo. Para preguntar por una entrada, escribe a {{support_email}}.{{/if}}', '',
      '{{#if sales_open}}Elige tus entradas{{/if}}{{#if sales_closed}}Consulta tu pedido{{/if}}: {{cta_url}}',
    ],
  }),
  'ticket.attendee_confirmation': spanish({
    subject: 'Tienes una entrada para {{event_name}}',
    html: [
      '<p>Hola{{#if first_name}}, {{first_name}}{{/if}}:</p>',
      '<p>Entradas para {{event_name}} asignadas a este correo: {{ticket_count}}.{{#if add_ons}} Extras: {{add_ons}}.{{/if}}</p>',
      '{{#if ticket_days}}<p>{{ticket_days}}</p>{{/if}}',
      '<p><a href="{{cta_url}}">Inicia sesión y reclama tu entrada</a></p>',
      '<p>Referencia del pedido: {{order_reference}}. Usa este correo para iniciar sesión. La referencia por sí sola no da acceso a tu entrada.</p>',
      '<p>Después de reclamarla, abre Mis entradas para ver o imprimir tu entrada.</p>',
      '{{#if profile_url}}<p>Luego crea tu perfil para que los demás asistentes sepan quién eres. <a href="{{profile_url}}">Crea tu perfil de asistente</a></p>{{/if}}',
    ],
    text: [
      'Hola{{#if first_name}}, {{first_name}}{{/if}}:', '', 'Entradas para {{event_name}} asignadas a este correo: {{ticket_count}}.{{#if add_ons}} Extras: {{add_ons}}.{{/if}}{{#if ticket_days}}\n\n{{ticket_days}}{{/if}}', '',
      'Inicia sesión y reclama tu entrada: {{cta_url}}', '', 'Referencia del pedido: {{order_reference}}.',
      'Usa este correo para iniciar sesión. La referencia por sí sola no da acceso a tu entrada.',
      'Después de reclamarla, abre Mis entradas para ver o imprimir tu entrada.',
      '{{#if profile_url}}\nLuego crea tu perfil para que los demás asistentes sepan quién eres.\nCrea tu perfil de asistente: {{profile_url}}{{/if}}',
    ],
  }),
  'auth.otp': spanish({
    subject: '{{code}} es tu código para iniciar sesión en {{event_name}}',
    preheader: 'Tu código para iniciar sesión en {{event_short_name}} vence en {{expiry_minutes}} minutos.',
    html: codeHtml({
      intro: 'Escribe este código en la página de inicio de sesión para continuar.',
      label: 'Tu código para iniciar sesión',
      expires: 'Vence en {{expiry_minutes}} minutos',
      ignore: 'Si no pediste este código, puedes ignorar este correo.',
    }),
    text: [
      'Tu código para iniciar sesión en {{event_name}}:', '', '{{code}}', '',
      'Escribe este código en la página de inicio de sesión para continuar.', '',
      'Este código vence en {{expiry_minutes}} minutos.', '',
      'Si no pediste este código, puedes ignorar este correo.', '',
      '¿Tienes preguntas? Escribe a {{support_email}}.',
    ],
  }),
  'account.welcome': spanish({
    subject: 'Te damos la bienvenida a {{event_name}}',
    html: [
      '<p>Hola{{#if first_name}}, {{first_name}}{{/if}}:</p>',
      '<p>Te damos la bienvenida a {{event_name}}. Tu cuenta está lista.</p>',
      '<p><a href="{{login_url}}">Inicia sesión</a></p>',
      '<p>Próximos pasos:</p>',
      '<ul>{{#if schedule_url}}<li><a href="{{schedule_url}}">Consulta el programa</a></li>{{/if}}{{#if profile_url}}<li><a href="{{profile_url}}">Completa tu perfil</a></li>{{/if}}</ul>',
      '{{#if profile_url}}<p>Puedes actualizar tus datos cuando quieras en <a href="{{profile_url}}">tu perfil</a>.</p>{{/if}}',
    ],
    text: [
      'Hola{{#if first_name}}, {{first_name}}{{/if}}:', '', 'Te damos la bienvenida a {{event_name}}. Tu cuenta está lista.', '',
      'Inicia sesión: {{login_url}}', '',
      '{{#if schedule_url}}Consulta el programa: {{schedule_url}}\n{{/if}}{{#if profile_url}}Completa tu perfil: {{profile_url}}\n\nPuedes actualizar tus datos cuando quieras en tu perfil.{{/if}}',
    ],
  }),
  'ticket.get_ticket': spanish({
    subject: 'Completa tu registro para {{event_name}}',
    html: [
      '<p>Hola{{#if first_name}}, {{first_name}}{{/if}}:</p>',
      '<p>Te inscribiste en {{event_name}} ({{event_dates}}), pero tu registro todavía no está completo.</p>',
      '{{#if provider_note}}<p>{{provider_note}}</p>{{/if}}',
      '{{#if cta_url}}<p><a href="{{cta_url}}">{{cta_label}}</a></p><p>Si el enlace no funciona, copia esta dirección en tu navegador:<br>{{cta_url}}</p>{{/if}}',
      '{{#if registration_closes}}<p>El registro cierra el {{registration_closes}}.</p>{{/if}}',
      '<p>Lugar: {{venue_name}}, {{venue_address}}. Consulta los <a href="{{site_url}}/travel">detalles del lugar y del viaje</a> para saber cómo llegar y dónde alojarte.</p>',
    ],
    text: [
      'Hola{{#if first_name}}, {{first_name}}{{/if}}:', '', 'Te inscribiste en {{event_name}} ({{event_dates}}), pero tu registro todavía no está completo.', '',
      '{{#if provider_note}}{{provider_note}}\n\n{{/if}}{{#if cta_url}}{{cta_label}}:\n{{cta_url}}\n\n{{/if}}{{#if registration_closes}}El registro cierra el {{registration_closes}}.\n\n{{/if}}Lugar: {{venue_name}}, {{venue_address}}. Detalles del lugar y del viaje: {{site_url}}/travel',
    ],
  }),
  'ticket.claim_prompt': spanish({
    subject: 'Reclama tu entrada para {{event_name}}',
    html: [
      '<p>Hola{{#if first_name}}, {{first_name}}{{/if}}:</p>',
      '<p>Hay una entrada para {{event_name}} ({{event_dates}}) esperando a que la reclames con este correo{{#if ticket_class}} ({{ticket_class}}){{/if}}.</p>',
      '{{#if provider_note}}<p>{{provider_note}}</p>{{/if}}',
      '{{#if cta_url}}<p><a href="{{cta_url}}">{{cta_label}}</a></p><p>Si el enlace no funciona, copia esta dirección en tu navegador:<br>{{cta_url}}</p>{{/if}}',
    ],
    text: [
      'Hola{{#if first_name}}, {{first_name}}{{/if}}:', '',
      'Hay una entrada para {{event_name}} ({{event_dates}}) esperando a que la reclames con este correo{{#if ticket_class}} ({{ticket_class}}){{/if}}.', '',
      '{{#if provider_note}}{{provider_note}}\n\n{{/if}}{{#if cta_url}}{{cta_label}}:\n{{cta_url}}{{/if}}',
    ],
  }),
  'feedback.confirmation': spanish({
    subject: 'Recibimos tus comentarios sobre {{event_name}}',
    html: [
      '<p>Hola:</p>',
      '<p>Gracias por tu mensaje sobre {{event_name}}. Lo recibimos y el equipo te escribirá si necesita una respuesta.</p>',
      '<p>Si quieres agregar algo, responde a este correo.</p>',
    ],
    text: [
      'Hola:', '', 'Gracias por tu mensaje sobre {{event_name}}. Lo recibimos y el equipo te escribirá si necesita una respuesta.', '',
      'Si quieres agregar algo, responde a este correo.',
    ],
  }),
  'ticket.cancelled': spanish({
    subject: 'Se canceló tu entrada para {{event_name}}',
    html: [
      '<p>Hola{{#if first_name}}, {{first_name}}{{/if}}:</p>',
      '<p>Se canceló tu entrada{{#if ticket_type}} {{ticket_type}}{{/if}} para {{event_name}} (pedido {{order_reference}}). Ya no te da acceso al evento.</p>',
      '{{#if refunded}}<p>Se reembolsó el pago de esta entrada. Tu banco puede tardar unos días en mostrarlo.</p>{{/if}}',
      '<p>Si crees que es un error, responde a este correo.</p>',
      '<p><a href="{{cta_url}}">Consulta tus entradas</a></p>',
    ],
    text: [
      'Hola{{#if first_name}}, {{first_name}}{{/if}}:', '',
      'Se canceló tu entrada{{#if ticket_type}} {{ticket_type}}{{/if}} para {{event_name}} (pedido {{order_reference}}). Ya no te da acceso al evento.', '',
      '{{#if refunded}}Se reembolsó el pago de esta entrada. Tu banco puede tardar unos días en mostrarlo.\n\n{{/if}}Si crees que es un error, responde a este correo.', '',
      'Consulta tus entradas: {{cta_url}}',
    ],
  }),
  'event.signup_confirmation': eventNotice('Tienes tu lugar: {{event_title}}', 'Tienes tu lugar en {{event_title}}.', 'Si no puedes asistir, o si no te inscribiste,', { kicker: 'Tienes tu lugar en', lead: 'Tienes tu lugar.' }),
  'event.reminder': eventNotice('Recordatorio: {{event_title}}', '{{event_title}} empieza {{event_start}}.', 'Si no puedes asistir,', { kicker: 'Empieza {{event_start}}', lead: 'Empieza {{event_start}}.' }),
  'event.changed': eventNotice('Cambios: {{event_title}}', 'Cambiaron los datos de {{event_title}}. Este correo tiene los actuales, y el archivo de calendario reemplaza al anterior.', 'Si ya no puedes asistir,', {
    kicker: 'Cambiaron los datos',
    lead: 'Cambiaron los datos. Este correo tiene los actuales, y el archivo de calendario reemplaza al anterior.',
    leadInTicket: true,
  }),
  'event.cancelled': spanish({
    subject: 'Cancelado: {{event_title}}',
    html: [
      '<p>Se canceló {{event_title}}. Estaba previsto para el {{event_when}}.{{#if event_organizers}}<br>{{event_organizers}}{{/if}}</p>',
      '<p>No tienes que hacer nada. Responde a este correo si tienes alguna pregunta.</p>',
    ],
    text: [
      'Se canceló {{event_title}}. Estaba previsto para el {{event_when}}.{{#if event_organizers}}\n{{event_organizers}}{{/if}}', '',
      'No tienes que hacer nada. Responde a este correo si tienes alguna pregunta.',
    ],
  }),
  'event.email_confirmation': spanish({
    subject: 'Confirma tu correo: eventos de {{event_name}}',
    html: [
      '<p>Alguien pidió que {{event_name}} envíe correos sobre sus eventos a esta dirección.</p>',
      '<p><a href="{{confirm_url}}">Confirmar mi correo</a></p>',
      '<p>Si el enlace no funciona, copia esta dirección en tu navegador:<br>{{confirm_url}}</p>',
      '<p>El enlace sirve durante 7 días. Si no lo pediste, no hagas nada: no te agregaremos a la lista.</p>',
    ],
    text: [
      'Alguien pidió que {{event_name}} envíe correos sobre sus eventos a esta dirección.', '',
      'Confirmar mi correo: {{confirm_url}}', '',
      'El enlace sirve durante 7 días. Si no lo pediste, no hagas nada: no te agregaremos a la lista.',
    ],
  }),
  'changeRequest.received': changeNotice('Recibimos tu solicitud de cambio para {{event_name}}', 'Recibimos tu solicitud de cambio. El equipo del evento la revisará.'),
  'changeRequest.done': changeNotice('Se completó tu solicitud de cambio para {{event_name}}', 'El equipo del evento marcó tu solicitud de cambio como completada.'),
  'changeRequest.declined': changeNotice('Novedades sobre tu solicitud de cambio para {{event_name}}', 'El equipo del evento leyó tu solicitud de cambio y no tiene previsto hacer este cambio.'),
};

function spanishTemplateVariant(id) {
  return Object.hasOwn(SPANISH, id) ? SPANISH[id] : undefined;
}

// Spanish mail also needs Spanish dates and links that open the site in
// Spanish. A value the sender passed wins over these defaults.
function spanishTokens(tokenValues, config) {
  const globals = buildGlobalTokens(config);
  const event = config?.event || {};
  const dates = formatEventDates(event, 'es');
  return {
    event_dates: dates,
    event_details: [dates, event.venue?.name].filter(Boolean).join(' · '),
    login_url: attendeeUrl(globals.login_url, 'es'),
    schedule_url: attendeeUrl(globals.schedule_url, 'es'),
    ...tokenValues,
  };
}

/**
 * The language of the body that will be sent. A saved English override keeps
 * its unit: HTML and text are a pair, so either one keeps the body English.
 */
function attendeeBodyLanguage({ template, override, language }) {
  const variant = language === 'es' ? spanishTemplateVariant(template.id) : null;
  return variant && typeof override?.html !== 'string' && typeof override?.text !== 'string' ? 'es' : 'en';
}

function renderAttendeeTemplate({ template, override, language, tokenValues = {}, ...context }) {
  const words = writtenWords(template.id, context.config?.email, language);
  if (words) override = withoutReplaced(override, words);
  const variant = language === 'es' ? spanishTemplateVariant(template.id) : null;
  const spanishBody = attendeeBodyLanguage({ template, override, language }) === 'es';
  let localized = spanishBody ? { ...template, ...variant } : { ...template, subject: variant?.subject ?? template.subject };
  if (words) localized = withWords(localized, words);
  if (spanishBody) tokenValues = spanishTokens(tokenValues, context.config);
  if (!spanishBody) {
    const nameToken = { 'attendee.approved': 'attendee_name', 'ticket.attendee_confirmation': 'first_name' }[template.id];
    if (nameToken && !tokenValues[nameToken]) tokenValues = { ...tokenValues, [nameToken]: 'there' };
  }
  return render({ template: localized, override, tokenValues, ...context });
}

/** First word of a display name, never guessed from the email. With no name, a Spanish body says "Hola:" and an English one "Hi there,". */
function greetingName(displayName, bodyLanguage) {
  const trimmed = typeof displayName === 'string' ? displayName.trim() : '';
  if (trimmed) return trimmed.split(/\s+/)[0];
  return bodyLanguage === 'es' ? '' : 'there';
}

function attendeeUrl(url, language) {
  if (!url || language !== 'es') return url;
  try {
    const target = new URL(url);
    target.searchParams.set('lang', 'es');
    return target.href;
  } catch {
    return url;
  }
}

module.exports = { renderAttendeeTemplate, attendeeBodyLanguage, attendeeUrl, greetingName, spanishTemplateVariant, spanishTokens };

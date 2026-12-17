'use strict';

const { render } = require('./render.cjs');
const { TEXT_FOOTER_ES, wrap } = require('./templates/layout.cjs');

function spanish({ subject, html, text }) {
  return {
    subject,
    html: wrap(html.join('\n'), { language: 'es' }),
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
    html: [
      '<p>Tu pedido para {{event_name}} está confirmado.</p>',
      '<p>Pedido: {{order_reference}}<br>Entradas: {{ticket_count}}{{#if add_ons}}<br>Extras: {{add_ons}}{{/if}}<br>Total: {{total_amount}}</p>',
      '<p><a href="{{cta_url}}">Consulta el pedido y tus entradas</a></p>',
      '<p>Cada asistente debe iniciar sesión con el correo asociado a su entrada para reclamarla. Si hubo un pago, Stripe envía el recibo por separado.</p>',
      '{{#if profile_url}}<p>Después de reclamar su entrada, cada asistente puede crear su perfil para que los demás asistentes sepan quién es. <a href="{{profile_url}}">Crea tu perfil de asistente</a></p>{{/if}}',
    ],
    text: [
      'Tu pedido para {{event_name}} está confirmado.', '', 'Pedido: {{order_reference}}',
      'Entradas: {{ticket_count}}{{#if add_ons}}\nExtras: {{add_ons}}{{/if}}', 'Total: {{total_amount}}', '', 'Consulta el pedido y tus entradas: {{cta_url}}', '',
      'Cada asistente debe iniciar sesión con el correo asociado a su entrada para reclamarla. Si hubo un pago, Stripe envía el recibo por separado.',
      '{{#if profile_url}}\nDespués de reclamar su entrada, cada asistente puede crear su perfil para que los demás asistentes sepan quién es.\nCrea tu perfil de asistente: {{profile_url}}{{/if}}',
    ],
  }),
  'ticket.payment_processing': spanish({
    subject: 'Tu pago bancario para {{event_name}} está en proceso',
    html: [
      '<p>Recibimos tu pedido para {{event_name}}. Tu pago bancario está en proceso y puede tardar hasta cuatro días hábiles.</p>',
      '<p>Pedido: {{order_reference}}<br>Entradas: {{ticket_count}}<br>Total: {{total_amount}}</p>',
      '<p>Reservamos tus lugares mientras se confirma el pago. Te escribiremos de nuevo cuando emitamos tus entradas. Si el banco rechaza el pago, te avisaremos para que pagues de otra forma.</p>',
      '<p><a href="{{cta_url}}">Consulta tu pedido</a></p>',
    ],
    text: [
      'Recibimos tu pedido para {{event_name}}. Tu pago bancario está en proceso y puede tardar hasta cuatro días hábiles.', '',
      'Pedido: {{order_reference}}', 'Entradas: {{ticket_count}}', 'Total: {{total_amount}}', '',
      'Reservamos tus lugares mientras se confirma el pago. Te escribiremos de nuevo cuando emitamos tus entradas. Si el banco rechaza el pago, te avisaremos para que pagues de otra forma.', '',
      'Consulta tu pedido: {{cta_url}}',
    ],
  }),
  'ticket.payment_failed': spanish({
    subject: 'Tu pago bancario para {{event_name}} no se completó',
    html: [
      '<p>Tu banco no completó el pago de {{total_amount}} del pedido {{order_reference}} para {{event_name}}. No se emitieron entradas y se liberaron los lugares reservados para este pedido.</p>',
      '<p>Para asistir, haz un pedido nuevo y paga con tarjeta, Link o cuenta bancaria.</p>',
      '<p><a href="{{cta_url}}">Elige tus entradas</a></p>',
    ],
    text: [
      'Tu banco no completó el pago de {{total_amount}} del pedido {{order_reference}} para {{event_name}}. No se emitieron entradas y se liberaron los lugares reservados para este pedido.', '',
      'Para asistir, haz un pedido nuevo y paga con tarjeta, Link o cuenta bancaria.', '',
      'Elige tus entradas: {{cta_url}}',
    ],
  }),
  'ticket.attendee_confirmation': spanish({
    subject: 'Tienes una entrada para {{event_name}}',
    html: [
      '<p>Hola{{#if first_name}}, {{first_name}}{{/if}}:</p>',
      '<p>Entradas para {{event_name}} asignadas a este correo: {{ticket_count}}.{{#if add_ons}} Extras: {{add_ons}}.{{/if}}</p>',
      '<p><a href="{{cta_url}}">Inicia sesión y reclama tu entrada</a></p>',
      '<p>Referencia del pedido: {{order_reference}}. Usa este correo para iniciar sesión. La referencia por sí sola no da acceso a tu entrada.</p>',
      '<p>Después de reclamarla, abre Mis entradas para ver o imprimir tu entrada.</p>',
      '{{#if profile_url}}<p>Luego crea tu perfil para que los demás asistentes sepan quién eres. <a href="{{profile_url}}">Crea tu perfil de asistente</a></p>{{/if}}',
    ],
    text: [
      'Hola{{#if first_name}}, {{first_name}}{{/if}}:', '', 'Entradas para {{event_name}} asignadas a este correo: {{ticket_count}}.{{#if add_ons}} Extras: {{add_ons}}.{{/if}}', '',
      'Inicia sesión y reclama tu entrada: {{cta_url}}', '', 'Referencia del pedido: {{order_reference}}.',
      'Usa este correo para iniciar sesión. La referencia por sí sola no da acceso a tu entrada.',
      'Después de reclamarla, abre Mis entradas para ver o imprimir tu entrada.',
      '{{#if profile_url}}\nLuego crea tu perfil para que los demás asistentes sepan quién eres.\nCrea tu perfil de asistente: {{profile_url}}{{/if}}',
    ],
  }),
  'changeRequest.received': changeNotice('Recibimos tu solicitud de cambio para {{event_name}}', 'Recibimos tu solicitud de cambio. El equipo del evento la revisará.'),
  'changeRequest.done': changeNotice('Se completó tu solicitud de cambio para {{event_name}}', 'El equipo del evento marcó tu solicitud de cambio como completada.'),
  'changeRequest.declined': changeNotice('Novedades sobre tu solicitud de cambio para {{event_name}}', 'El equipo del evento leyó tu solicitud de cambio y no tiene previsto hacer este cambio.'),
};

function spanishTemplateVariant(id) {
  return Object.hasOwn(SPANISH, id) ? SPANISH[id] : undefined;
}

function renderAttendeeTemplate({ template, override, language, tokenValues = {}, ...context }) {
  const variant = language === 'es' ? spanishTemplateVariant(template.id) : null;
  // A saved English override keeps its unit. Treat HTML and text as a pair.
  const spanishBody = variant && typeof override?.html !== 'string' && typeof override?.text !== 'string';
  const localized = spanishBody ? { ...template, ...variant } : { ...template, subject: variant?.subject ?? template.subject };
  if (!spanishBody) {
    const nameToken = { 'attendee.approved': 'attendee_name', 'ticket.attendee_confirmation': 'first_name' }[template.id];
    if (nameToken && !tokenValues[nameToken]) tokenValues = { ...tokenValues, [nameToken]: 'there' };
  }
  return render({ template: localized, override, tokenValues, ...context });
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

module.exports = { renderAttendeeTemplate, attendeeUrl, spanishTemplateVariant };

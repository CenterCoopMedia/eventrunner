'use strict';

/**
 * The speaker emails in Spanish, in the words Joe approved on Dec. 23, 2026
 * (#2216). A changed word goes back to him before it ships.
 *
 * A speaker gets these when they accepted the invitation, or last sent their
 * profile, from a page in Spanish, and the site still offers Spanish. The
 * invitation goes to a person who has not used the site yet, so on a site that
 * offers Spanish it carries both languages, the site's main language first.
 * Wording staff changed is English and stays English.
 */

const { contentLanguages } = require('shared/contentLanguages');
const { formatEventDates } = require('../render.cjs');
const { TEXT_FOOTER, TEXT_FOOTER_ES, wrap } = require('./layout.cjs');
const { speakerWordingBody } = require('./speakerWordingFields.cjs');
const { attendeeUrl, spanishTokens } = require('../attendeeTemplates.cjs');

const P = '<p style="margin:0 0 16px 0;">';
const LAST = '<p style="margin:0;">';
const SMALL = '<p style="margin:0 0 16px 0;font-size:13px;color:#777777;">';
const button = (url, label) => [
  '<p style="margin:0 0 16px 0;text-align:center;">',
  `<a href="{{${url}}}" style="display:inline-block;padding:12px 24px;background-color:{{brand_primary}};color:#ffffff;font-family:Helvetica,Arial,sans-serif;font-weight:bold;text-decoration:none;">${label}</a>`,
  '</p>',
].join('\n');
const contact = (lead) => `${LAST}${lead} <a href="mailto:{{admin_contact_email}}">{{admin_contact_email}}</a>.</p>`;

/** The role in the invitation: Spanish names the task, so it needs no gender. */
const INVITE_TYPE_ES = Object.freeze({
  speaker: 'dar una charla',
  panelist: 'participar en un panel',
  moderator: 'moderar una sesión',
  'workshop leader': 'dirigir un taller',
});

const BACKUP_LINK = 'Si el botón no funciona, pega esta dirección en tu navegador:';

// The invitation's Spanish half. {{invite_type_es}}, {{event_dates_es}} and
// {{invite_url_es}} are its own values, so it can sit beside the English half.
const INVITE = Object.freeze({
  subject: 'Te invitamos a participar en {{event_name}}',
  html: [
    `${P}Hola, {{speaker_name}}:</p>`,
    `${P}Te invitamos a {{invite_type_es}} en {{event_name}} ({{event_dates_es}}).</p>`,
    `${P}Usa el enlace de abajo para aceptar. Te pediremos que inicies sesión, con Google o con un código que te enviaremos por correo, para vincular esta invitación con tu cuenta.</p>`,
    button('invite_url_es', 'Acepta tu invitación'),
    `${SMALL}${BACKUP_LINK}<br>{{invite_url_es}}</p>`,
    contact('¿Tienes preguntas, o no eres la persona indicada? Responde a este mensaje o escribe a'),
  ].join('\n'),
  text: [
    'Hola, {{speaker_name}}:',
    'Te invitamos a {{invite_type_es}} en {{event_name}} ({{event_dates_es}}).',
    'Usa el enlace de abajo para aceptar. Te pediremos que inicies sesión, con Google o con un código que te enviaremos por correo, para vincular esta invitación con tu cuenta.',
    'Acepta tu invitación:\n{{invite_url_es}}',
    '¿Tienes preguntas, o no eres la persona indicada? Responde a este mensaje o escribe a {{admin_contact_email}}.',
  ].join('\n\n'),
});

const SPANISH = Object.freeze({
  'speaker.accepted': {
    subject: 'Tu participación en {{event_name}} está confirmada',
    html: [
      `${P}Hola, {{speaker_name}}:</p>`,
      `${P}Gracias. Tu lugar en {{event_name}} está confirmado, y esta invitación ya está vinculada con tu cuenta.</p>`,
      `${P}Ahora escribe tu perfil de ponente para el programa público: tu biografía, tu foto y tu organización.</p>`,
      button('profile_wizard_url', 'Escribe tu perfil de ponente'),
      `${LAST}Tu perfil de ponente aparece en el sitio cuando alguien del equipo organizador lo revisa.</p>`,
    ],
    text: [
      'Hola, {{speaker_name}}:',
      'Gracias. Tu lugar en {{event_name}} está confirmado, y esta invitación ya está vinculada con tu cuenta.',
      'Ahora escribe tu perfil de ponente para el programa público: tu biografía, tu foto y tu organización.\n{{profile_wizard_url}}',
      'Tu perfil de ponente aparece en el sitio cuando alguien del equipo organizador lo revisa.',
    ],
  },
  'speaker.confirmation': {
    subject: 'Tu sesión en {{event_name}} está confirmada: {{session_title}}',
    html: [
      `${P}Hola, {{speaker_name}}:</p>`,
      `${P}Tu sesión en {{event_name}} está confirmada:</p>`,
      '<p style="margin:0 0 16px 0;padding:12px 16px;background-color:#f4f4f4;">',
      '<strong>{{session_title}}</strong><br>',
      '{{session_time}}<br>',
      '{{session_room}}',
      '</p>',
      contact('¿Tienes preguntas, o algo no está bien? Responde a este mensaje o escribe a'),
    ],
    text: [
      'Hola, {{speaker_name}}:',
      'Tu sesión en {{event_name}} está confirmada:',
      '{{session_title}}\n{{session_time}}\n{{session_room}}',
      '¿Tienes preguntas, o algo no está bien? Responde a este mensaje o escribe a {{admin_contact_email}}.',
    ],
  },
  'speaker.profile_received': {
    subject: 'Recibimos tu perfil de ponente para {{event_name}}',
    html: [
      `${P}Hola, {{speaker_name}}:</p>`,
      `${P}Gracias. Recibimos tu perfil de ponente para {{event_name}}. Alguien del equipo organizador lo revisa antes de que aparezca en el programa público.</p>`,
      `${P}Todavía puedes cambiarlo:</p>`,
      button('profile_url', 'Abre tu perfil de ponente'),
      contact('¿Tienes preguntas? Responde a este mensaje o escribe a'),
    ],
    text: [
      'Hola, {{speaker_name}}:',
      'Gracias. Recibimos tu perfil de ponente para {{event_name}}. Alguien del equipo organizador lo revisa antes de que aparezca en el programa público.',
      'Todavía puedes cambiarlo:\n{{profile_url}}',
      '¿Tienes preguntas? Responde a este mensaje o escribe a {{admin_contact_email}}.',
    ],
  },
  'speaker.reminder': {
    subject: 'Lo que aún necesitamos para {{event_name}}',
    html: [
      `${P}Hola, {{speaker_name}}:</p>`,
      `${P}Gracias por participar como ponente en {{event_name}}. Todavía necesitamos esto de tu parte:</p>`,
      '<ul style="margin:0 0 16px 0;padding-left:20px;">',
      '{{#if sign_in_email}}<li>Inicia sesión una vez como {{sign_in_email}}, con Google o con un código que te enviaremos por correo. Así se abre tu panel de ponente.</li>{{/if}}',
      '{{#if needs_bio}}<li>Agrega una biografía breve a tu perfil de ponente.</li>{{/if}}',
      '{{#if needs_headshot}}<li>Agrega una foto tuya a tu perfil de ponente.</li>{{/if}}',
      '{{#if description_sessions}}<li>Envíanos una descripción para: {{description_sessions}}.</li>{{/if}}',
      '{{#if materials_sessions}}<li>Envía tus diapositivas u otros materiales para: {{materials_sessions}}.</li>{{/if}}',
      '</ul>',
      `{{#if due_date}}${P}Envíalos a más tardar el {{due_date}}.</p>{{/if}}`,
      button('dashboard_url', 'Abre tu panel de ponente'),
      `${SMALL}${BACKUP_LINK}<br>{{dashboard_url}}</p>`,
      contact('¿Tienes preguntas? Responde a este mensaje o escribe a'),
    ],
    text: [
      'Hola, {{speaker_name}}:',
      'Gracias por participar como ponente en {{event_name}}. Todavía necesitamos esto de tu parte:',
      [
        '{{#if sign_in_email}}- Inicia sesión una vez como {{sign_in_email}}, con Google o con un código que te enviaremos por correo. Así se abre tu panel de ponente.\n',
        '{{/if}}{{#if needs_bio}}- Agrega una biografía breve a tu perfil de ponente.\n',
        '{{/if}}{{#if needs_headshot}}- Agrega una foto tuya a tu perfil de ponente.\n',
        '{{/if}}{{#if description_sessions}}- Envíanos una descripción para: {{description_sessions}}.\n',
        '{{/if}}{{#if materials_sessions}}- Envía tus diapositivas u otros materiales para: {{materials_sessions}}.\n',
        '{{/if}}',
      ].join(''),
      '{{#if due_date}}Envíalos a más tardar el {{due_date}}.\n\n{{/if}}Abre tu panel de ponente:\n{{dashboard_url}}',
      '¿Tienes preguntas? Responde a este mensaje o escribe a {{admin_contact_email}}.',
    ],
  },
});

/** The language of a speaker's emails: the one they last used the site in, when the site still offers it. */
function speakerEmailLanguage(speaker, event) {
  const { available, default: main } = contentLanguages(event);
  const saved = speaker?.emailLanguage;
  return available.includes(saved) ? saved : main;
}

/** The Spanish form of one shipped speaker template, keeping its id, tokens and checks. */
function spanishSpeakerTemplate(template) {
  const words = SPANISH[template.id];
  return {
    ...template,
    subject: words.subject,
    html: wrap(words.html.join('\n'), { language: 'es' }),
    text: `${words.text.join('\n\n')}\n\n${TEXT_FOOTER_ES}`,
  };
}

/**
 * Render one speaker email in the speaker's language. Spanish only replaces
 * the shipped wording: with staff wording saved, the email stays as staff
 * wrote it. Links in a Spanish email open the site in Spanish.
 */
function renderSpeakerEmail({ render, template, override, tokenValues, config, language, links = [] }) {
  if (language !== 'es' || override || !Object.hasOwn(SPANISH, template.id)) {
    return render({ template, override, tokenValues, config });
  }
  const values = spanishTokens({ ...tokenValues }, config);
  for (const name of links) values[name] = attendeeUrl(values[name], 'es');
  return render({ template: spanishSpeakerTemplate(template), override: null, tokenValues: values, config });
}

function withLang(url, language) {
  if (!url) return url;
  try {
    const target = new URL(url);
    target.searchParams.set('lang', language);
    return target.href;
  } catch {
    return url;
  }
}

/**
 * The invitation. On a site that offers Spanish, one email in both languages
 * with the site's main language first, each half with its own button.
 * Elsewhere, or with staff wording saved, the English invitation as before.
 */
function renderInvite({ render, template, override, tokenValues, config }) {
  const { available, default: main } = contentLanguages(config?.event);
  if (override || !available.includes('es')) return render({ template, override, tokenValues, config });
  const shipped = speakerWordingBody('speaker.invite');
  // A design's date block reads {{event_dates}} in the main language. On a
  // Spanish-first site the English half reads its dates from its own token.
  const english = main === 'es'
    ? Object.fromEntries(Object.entries(shipped).map(([key, value]) => [key, typeof value === 'string' ? value.replaceAll('{{event_dates}}', '{{event_dates_en}}') : value]))
    : shipped;
  const halves = main === 'es'
    ? [{ ...INVITE, lang: 'es' }, { ...english, lang: 'en' }]
    : [{ ...english, lang: 'en' }, { ...INVITE, lang: 'es' }];
  const [first, second] = halves;
  const bilingual = {
    ...template,
    tokens: [...template.tokens, 'invite_type_es', 'event_dates_es', 'invite_url_es', ...(main === 'es' ? ['event_dates_en'] : [])],
    subject: `${first.subject} / ${second.subject}`,
    html: wrap([
      first.html,
      '<hr style="margin:24px 0;border:0;border-top:1px solid #dddddd;">',
      `<div lang="${second.lang}">`, second.html, '</div>',
    ].join('\n'), { language: main }),
    text: `${first.text}\n\n----------\n\n${second.text}\n\n${main === 'es' ? TEXT_FOOTER_ES : TEXT_FOOTER}`,
  };
  // The footer and the date block follow the main language. The English half
  // keeps its English dates. Each button names its language, so a saved
  // Spanish preference cannot open the English button in Spanish and store
  // Spanish as the speaker's language.
  const spanishGlobals = main === 'es' ? spanishTokens({}, config) : null;
  const values = {
    ...(spanishGlobals ? {
      event_details: spanishGlobals.event_details,
      event_dates: spanishGlobals.event_dates,
      event_dates_en: formatEventDates(config?.event || {}),
    } : {}),
    ...tokenValues,
    invite_url: withLang(tokenValues.invite_url, 'en'),
    invite_type_es: INVITE_TYPE_ES[tokenValues.invite_type] ?? INVITE_TYPE_ES.speaker,
    event_dates_es: formatEventDates(config?.event || {}, 'es'),
    invite_url_es: attendeeUrl(tokenValues.invite_url, 'es'),
  };
  return render({ template: bilingual, override: null, tokenValues: values, config });
}

module.exports = { INVITE_TYPE_ES, speakerEmailLanguage, spanishSpeakerTemplate, renderSpeakerEmail, renderInvite };

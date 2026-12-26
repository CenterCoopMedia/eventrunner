'use strict';

/**
 * One sample email in a design the organizer is looking at (#2343), saved or
 * not. Endpoint `emailDesignSample`, staff tier, like the
 * announcements and the wording of the emails:
 *
 *   preview  the subject and the html, the colors of each design, whether a
 *            logo and a header picture were found, and the shipped words of an
 *            email that the organizer can write
 *   list     the names and addresses a test can go to (testRecipients.cjs)
 *   test     the same email, sent to one of those people
 *
 * A sample is built with the templates and helpers the real sends use, so
 * words that an organizer saved show here too. Only its people, order and
 * event are made up. updateEmailDesign (config.cjs) saves the choice, which
 * the request carries whole, as `email`; an empty one is a site that has not
 * chosen a design.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { eventPageUrl } = require('../core/config.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { renderAttendeeTemplate, spanishTemplateVariant } = require('../email/attendeeTemplates.cjs');
const { resolveTemplateSource } = require('../email/render.cjs');
const { NOT_ON_TEAM, listTeam, testRecipient } = require('./testRecipients.cjs');
const { shippedWords, writtenWords } = require('../email/words.cjs');
const { requestLanguage } = require('../email/attendeeLanguage.cjs');
const { loadEmailImages } = require('../email/images.cjs');
const { emailLook } = require('../email/look.cjs');
const { transactionalStream } = require('../email/stream.cjs');
const { loadTemplate } = require('../email/templates.cjs');
const { withTestNote } = require('../email/templates/testNote.cjs');
const { announcementFrom, renderAnnouncement, personalize } = require('../announcements/compose.cjs');
const { testUnsubscribeUrl } = require('../announcements/suppression.cjs');
const { cancelUrl, eventEmailFrom, eventTokens, frameTokens } = require('../events/eventEmail.cjs');
const { validateEmailDesign } = require('shared/emailDesign');

const SUBMISSION_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
const HOUR_MS = 60 * 60 * 1000;

const WORDS = Object.freeze({
  en: {
    title: 'How to read a city budget',
    news: { subject: 'The program is ready', message: 'You can now read about every event and choose the ones you want.\n\nSeats are limited, so choose yours soon.', label: 'See the program' },
    test: 'Test',
  },
  es: {
    title: 'Cómo leer el presupuesto de una ciudad',
    news: { subject: 'El programa está listo', message: 'Ya puedes leer sobre cada evento y elegir los que quieras.\n\nLos lugares son limitados, así que elige pronto.', label: 'Ver el programa' },
    test: 'Prueba',
  },
});

/** The samples whose words the organizer can write (shared/emailDesign EMAIL_WORDS). */
const WRITABLE = Object.freeze({ signup: 'event.signup_confirmation', order: 'ticket.order_confirmation' });

/**
 * What a blank field sends in each language. A site can have wording saved
 * earlier for the whole order email. Its subject is then what a blank subject
 * sends. Its text has no opening or closing part to show, and it is sent
 * while both of those are blank (email/words.cjs withoutReplaced); `earlier`
 * says so.
 */
async function blankWords(db, sample, email) {
  if (!Object.hasOwn(WRITABLE, sample)) return null;
  const { template, override } = await loadTemplate({ db, id: WRITABLE[sample] });
  const saved = sample === 'order' && override && !resolveTemplateSource(template, override).usedFallback ? override : {};
  const earlier = saved.html !== undefined || saved.text !== undefined;
  const inLanguage = (language, shipped) => {
    const written = writtenWords(template.id, email, language);
    const subject = saved.subject ?? shipped.subject;
    return earlier && !written?.opening && !written?.closing ? { subject, opening: '', closing: '' } : { ...shipped, subject };
  };
  return { en: inLanguage('en', shippedWords(template)), es: inLanguage('es', shippedWords(spanishTemplateVariant(template.id))), earlier };
}

/** One rendering function per sample. `from` is there where the real email names a sender of its own. */
const SAMPLES = Object.freeze({
  async signup({ db, config, language, nowMs }) {
    const { template } = await loadTemplate({ db, id: 'event.signup_confirmation' });
    const start = Math.ceil(nowMs / HOUR_MS) * HOUR_MS + 14 * 24 * HOUR_MS;
    const event = {
      title: WORDS[language].title, startsAt: new Date(start).toISOString(), endsAt: new Date(start + HOUR_MS).toISOString(),
      timezone: config?.event?.timezone || 'UTC', format: 'online',
    };
    const meeting = { joinUrl: eventPageUrl(config, '/events'), joinNotes: null };
    const rendered = renderAttendeeTemplate({
      template, override: null, config, language, now: () => new Date(nowMs),
      tokenValues: {
        ...await frameTokens(config, event),
        ...eventTokens({ config, eventId: 'sample', event, meeting, language, nowMs }),
        cancel_url: cancelUrl(config, 'sample', 'sample', language) ?? '',
      },
    });
    return { ...rendered, from: eventEmailFrom(config) };
  },
  order: (context) => savedOrShipped(context, 'ticket.order_confirmation', {
    order_reference: 'SAMPLE', ticket_count: '2', add_ons: '', ticket_days: '', total_amount: '$90.00',
    cta_url: eventPageUrl(context.config, '/tickets') ?? '', profile_url: eventPageUrl(context.config, '/profile') ?? '',
  }),
  code: (context) => savedOrShipped(context, 'auth.otp', { code: '123456', expiry_minutes: '10' }),
  async announcement({ config, language }) {
    const { subject, message, label } = WORDS[language].news;
    const url = eventPageUrl(config, '/');
    const rendered = renderAnnouncement({ config, language, mode: 'app', draft: { subject, message, link: url ? { url, label } : null } });
    return { ...rendered, ...personalize(rendered, testUnsubscribeUrl(config)), from: announcementFrom(config) };
  },
});

async function savedOrShipped({ db, config, language, nowMs }, id, tokenValues) {
  const { template, override } = await loadTemplate({ db, id });
  return renderAttendeeTemplate({ template, override, config, language, now: () => new Date(nowMs), tokenValues });
}

// The actions a viewer may call. An action that is not here refuses a viewer.
const READ_ACTIONS = new Set(['preview', 'list']);

/**
 * @param {{ db, auth, getConfig: () => Promise<object>, sendEmail: Function,
 *           getBucket: () => object, now?: () => number, log?: Console }} deps `getConfig` reads fresh,
 *   so a theme published a moment ago shows
 */
function createEmailDesignSampleHandler({ db, auth, getConfig, sendEmail, getBucket, now = Date.now, log = console }) {
  return async function emailDesignSample(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view: READ_ACTIONS.has(req.body?.action) });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const { action, email, sample, submissionKey, to } = req.body ?? {};
    if (action === 'list') {
      try {
        const people = await listTeam({ db, auth, now });
        return res.status(200).json({ people: people.filter((person) => person.email !== gate.email) });
      } catch (err) {
        log.error('emailDesignSample list failed', err);
        return internal(res, 'The list of people did not load. Try again.');
      }
    }
    if (!['preview', 'test'].includes(action)) return badRequest(res, 'action: must be preview, list or test');
    const verdict = email && typeof email === 'object' && !Array.isArray(email) ? validateEmailDesign(email) : { errors: ['email: must be an email design'] };
    if (!verdict.ok) return badRequest(res, verdict.errors.join('; '));
    if (!Object.hasOwn(SAMPLES, sample)) return badRequest(res, `sample: must be one of ${Object.keys(SAMPLES).join(', ')}`);
    if (action === 'test' && !(typeof submissionKey === 'string' && SUBMISSION_KEY_RE.test(submissionKey))) {
      return badRequest(res, 'submissionKey: must be 8 to 64 letters, digits, - or _');
    }

    let result;
    let recipient;
    try {
      const site = await getConfig();
      const config = { ...site, email, ...await loadEmailImages({ db, theme: site.theme, email, getBucket }) };
      const language = requestLanguage(config.event, req.body.language);
      const rendered = await SAMPLES[sample]({ db, config, language, nowMs: now() });
      if (action === 'preview') {
        // The footer the send adds to saved wording that has none shows here too.
        const { withLegalFooter } = require('../email/send.cjs');
        const { html } = withLegalFooter(rendered, config);
        return res.status(200).json({
          subject: rendered.subject, html, look: emailLook(config.theme, email),
          words: await blankWords(db, sample, email),
          found: { logo: Boolean(config.emailLogo), picture: Boolean(config.emailPicture) },
        });
      }

      const policy = await checkDemoWrites({ db });
      if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);
      const channel = transactionalStream(config);
      if (!channel.ok) return sendError(res, 409, 'transactional-stream', 'Email is not set up to send this test. Contact support for help.');
      recipient = await testRecipient({ db, auth, now }, gate, to);
      if (!recipient) return sendError(res, 409, 'not-on-team', NOT_ON_TEAM);
      const bodies = withTestNote(rendered, recipient.sentBy, language);
      result = await sendEmail({
        to: recipient.email,
        ...(rendered.from ? { from: rendered.from } : {}),
        subject: `${WORDS[language].test}: ${rendered.subject}`,
        html: bodies.html,
        text: bodies.text,
        hasLegalFooterHtml: rendered.hasLegalFooterHtml,
        hasLegalFooterText: rendered.hasLegalFooterText,
        tag: 'email.design_test',
        source: 'email-design-test',
        // A repeated or concurrent request with this key sends nothing more.
        onceKey: `email-design-test:${gate.uid}:${submissionKey}`,
        ...(channel.stream ? { messageStream: channel.stream } : {}),
      }, { reportPreviousFailure: true });
    } catch (err) {
      log.error(`emailDesignSample ${action} failed`, err);
      return internal(res, action === 'test' ? 'The test email could not be sent. Try again.' : 'The preview could not be made. Try again.');
    }
    if (result.accepted === false) return sendError(res, 409, 'send-pending', 'The test email is still on its way out. Look in the inbox in a minute.');
    // The provider may have accepted it before the connection failed.
    if (result.ambiguous || result.uncertain) {
      return sendError(res, 409, 'send-uncertain', 'We could not tell if the test email was sent. Look in the inbox before you send another.');
    }
    if (result.status !== 'sent') return sendError(res, 502, 'send-failed', 'The test email was not sent. Try again in a minute.');
    if (!result.skipped) {
      await logAdminAction({
        db, action: 'emailDesignTest', docPath: 'config/email', actor: { uid: gate.uid, email: gate.email }, now, log,
        details: { sentTo: recipient.email },
      });
    }
    return res.status(200).json({ sentTo: recipient.email });
  };
}

/** Deployable export: emailDesignSample. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withEventCors } = require('../core/http.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const secrets = (SEND_SECRETS_BY_PROVIDER[(process.env.EVENT_EMAIL_PROVIDER || '').trim()] || []).map(defineSecret);
  return {
    emailDesignSample: onRequest({ region, secrets }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const { getEventConfig } = require('../core/config.cjs');
      const db = getDb();
      const getConfig = () => getEventConfig({ db, forceRefresh: true });
      const sendEmail = (...args) => {
        const { createEmailCore } = require('../email/send.cjs');
        const { getEmailProvider } = require('../email/providers/index.cjs');
        return createEmailCore({ db, provider: getEmailProvider(), getConfig }).send(...args);
      };
      const getBucket = () => require('../core/storage.cjs').getBucket();
      await createEmailDesignSampleHandler({ db, auth: getAuth(), getConfig, sendEmail, getBucket })(req, res);
    })),
  };
}

module.exports = {
  createEmailDesignSampleHandler,
  get handlers() { return buildHandlers(); },
  internals: { SAMPLES },
};

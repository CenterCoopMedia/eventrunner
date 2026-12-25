'use strict';

/**
 * The registration prompt a brand-new account gets, decided entirely by the
 * configured ticketing provider (ADR 0001, decision 6;
 * issue #33).
 *
 * This module — not `users/lifecycle.cjs` — owns the send. §9's porting-map
 * row is explicit: the unconditional "buy on Eventbrite" mail
 * (`notifyNewUserSignup` → `sendGetTicketEmail`) is rewritten so that
 * `TicketingProvider.getRegistrationPrompt()` owns the CTA label, URL,
 * action, and the decision to suppress the message, and "the caller
 * (`users/lifecycle.cjs`) contains no ticketing knowledge at all" (§3.5).
 * Literally: `users/lifecycle.cjs` has no `require('../ticketing/...')` and
 * this file has no `require('../users/lifecycle.cjs')` beyond reading the
 * `users/{uid}` document shape it already owns (§4.1) — the two modules
 * share a collection, not an import edge.
 *
 * **Wiring: a second `users/{uid}` trigger, not a call from
 * `onUserCreated`.** Two ways to reach "run this after the account document
 * is seeded" were on the table:
 *
 *   1. `users/lifecycle.cjs`'s `onUserCreated` calls into this module
 *      directly after `create()` succeeds.
 *   2. This module registers its OWN `onDocumentCreated('users/{uid}', …)`
 *      Firestore trigger — the same shape `ticketing/entitlement.cjs` uses
 *      for `onTicketWritten` and `users/projection.cjs` uses for
 *      `syncUserPublic`, both cross-module triggers on a collection they do
 *      not own.
 *
 *   (2) is what §3.5 is actually asking for: "contains no ticketing
 *   knowledge AT ALL" is a statement about `lifecycle.cjs`'s import graph,
 *   and a direct call from `createOnUserCreated` would put a
 *   `require('../ticketing/...')` right there, however thin. A second
 *   trigger keeps the account-seeding write and the registration-mail send
 *   as two independent Cloud Functions that both react to the same
 *   document, matching the crash-recovery model the rest of the ticketing
 *   module already relies on: `onDocumentCreated` is at-least-once, this
 *   handler is naturally idempotent (`onceKey` on the send, and a repeat
 *   delivery just re-reads the same `users/{uid}` and re-decides the same
 *   answer), and a mail failure here can never roll back or block the
 *   account document `onUserCreated` already committed.
 *
 * **Scope: `trigger: 'account_created'` only.** §3.5's table has a second
 * column, "Ticket exists, unclaimed" (`trigger: 'ticket_unclaimed'`,
 * template `ticket.claim_prompt`) — the manual and Eventbrite adapters
 * already implement that branch of `getRegistrationPrompt`, but
 * nothing yet calls it with that trigger value. It fires from a DIFFERENT
 * event than "an account was just created" — a ticket getting imported or
 * synced for an address that already has an account, sometime after
 * sign-up. Both adapters already point that branch's `ctaUrl` at
 * `/ticket/claim` (or null when no public URL is configured). Building that
 * second trigger is future work; this module's job per the issue is the
 * new-account prompt, and `sendRegistrationPrompt` below is written so a
 * future caller CAN pass `trigger: 'ticket_unclaimed'` with an
 * `onceKey`-worthy `ticketExternalId` — the function does not hardcode
 * `account_created`.
 */

const { getEventPhase } = require('shared/config');
const { resolveLocalInstant } = require('shared/reminderSchedule');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const TICKETS = require('./index.cjs').internals.TICKETS;
const USERS = 'users';

/** Links under this event's public address open in the reader's language; any other link, including another event on the same host, is left alone. */
function siteLink(url, config, language) {
  const { attendeeUrl } = require('../email/attendeeTemplates.cjs');
  try {
    const base = new URL(config?.tierA?.publicUrl);
    const target = new URL(url);
    const basePath = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
    if (target.origin !== base.origin || !`${target.pathname}/`.startsWith(basePath)) return url;
  } catch {
    return url;
  }
  return attendeeUrl(url, language);
}

/** The moment registration closes, or null with no closing date. The stored date and time are on the event's clock. */
function registrationCloses(event) {
  const [date, time] = String(event?.registration?.closesAt ?? '').split('T');
  return resolveLocalInstant(date, time, event?.timezone);
}

/**
 * Why a prompt no longer helps, or null: the event is over, or registration has
 * closed. A person who has a ticket can still claim it after registration
 * closes. Visitors can use a site with no announced date, so its days count too.
 */
function promptOver(templateId, event, at) {
  if (templateId !== 'ticket.get_ticket' && templateId !== 'ticket.claim_prompt') return null;
  if (['ended', 'archived'].includes(getEventPhase({ ...event, announcedAt: '1970-01-01T00:00' }, at))) return 'event-over';
  const closes = registrationCloses(event);
  return templateId === 'ticket.get_ticket' && closes && closes <= at ? 'registration-closed' : null;
}

/**
 * Whether `uid` has ever claimed a ticket — the second universal skip every
 * provider's `getRegistrationPrompt` applies (§3.5). A `limit(1)` existence
 * probe, the same shape `entitlement.cjs`'s `recomputeEntitlement` uses for
 * `hasValidTicket`/`hasUndecidedTicket` — this is a coarser question ("ever
 * claimed anything", any status) so a refunded or cancelled claim still
 * counts: the account has already been through registration once, whatever
 * its ticket's current standing.
 *
 * @param {{ db: object, uid: string }} args
 */
async function hasClaimedTicket({ db, uid }) {
  const snap = await db.collection(TICKETS).where('claimedByUid', '==', uid).limit(1).get();
  return snap.empty === false;
}

/**
 * Build the RegistrationPromptContext (§3.5) for one account.
 *
 * @param {{ uid: string, userDoc: object, hasClaimedTicket: boolean,
 *           trigger: 'account_created'|'ticket_unclaimed'|'admin_resend' }} args
 * @returns {object} RegistrationPromptContext
 */
function buildContext({ uid, userDoc, hasClaimedTicket: claimed, trigger }) {
  const speakerId = userDoc?.speakerId;
  return {
    user: {
      uid,
      email: typeof userDoc?.email === 'string' ? userDoc.email : null,
      displayName: typeof userDoc?.displayName === 'string' && userDoc.displayName ? userDoc.displayName : null,
    },
    registrationStatus: typeof userDoc?.registrationStatus === 'string' ? userDoc.registrationStatus : 'pending',
    isSpeaker: typeof speakerId === 'string' && speakerId.length > 0,
    hasClaimedTicket: claimed === true,
    trigger,
  };
}

/**
 * The one entry point: decide whether to send, and send it (ADR 0001, decision 6).
 *
 * @param {{ db: object, provider: object, sendEmail: Function,
 *           getConfig: () => Promise<object>, uid: string,
 *           trigger?: 'account_created'|'ticket_unclaimed'|'admin_resend',
 *           ticketExternalId?: string|null, now?: () => Date, log?: object }} deps
 * @returns {Promise<{ sent: boolean, reason: string, templateId?: string|null }>}
 */
async function sendRegistrationPrompt({
  db, provider, sendEmail, getConfig, uid, trigger = 'account_created',
  ticketExternalId = null, now = () => new Date(), log = console,
}) {
  if (typeof uid !== 'string' || uid.length === 0) {
    return { sent: false, reason: 'no-uid' };
  }

  // Delayed/retried deliveries and manually seeded users can bypass auth
  // seeding. Apply the same policy before provider/template work as well.
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return { sent: false, reason: policy.code };

  const userSnap = await db.collection(USERS).doc(uid).get();
  if (!userSnap.exists) {
    // A retried trigger delivery after the account was since deleted, or a
    // delivery that raced ahead of the document write — the create() this
    // trigger reacts to has already committed by the time Firestore invokes
    // it, so this is the "deleted before we got to it" case, not a race.
    return { sent: false, reason: 'no-user' };
  }
  const userDoc = userSnap.data() || {};

  if (!userDoc.email) {
    // No address to send to (e.g. a Google account whose provider omitted
    // one — rare, but not impossible). Nothing this module can do.
    return { sent: false, reason: 'no-email' };
  }

  // Whoever runs the site does not register for it, so a first sign-in by an
  // Owner or an Editor gets no prompt. The lists are seeded before any account exists.
  if (trigger === 'account_created') {
    const { listedAdminTier, loadBootstrap } = require('../core/auth.cjs');
    if (listedAdminTier(await loadBootstrap({ db }), userDoc.email)) return { sent: false, reason: 'site-team' };
    // No ticket prompt while the coming-soon page shows, before launch or
    // after an admin closes the site again (cms/launch.cjs). A skipped prompt
    // is not sent later when the site opens.
    const { isComingSoon } = require('../cms/launch.cjs');
    if (await isComingSoon({ db, log })) return { sent: false, reason: 'coming-soon' };
  }

  const claimed = await hasClaimedTicket({ db, uid });
  const context = buildContext({ uid, userDoc, hasClaimedTicket: claimed, trigger });

  const prompt = await provider.getRegistrationPrompt(context);
  if (!prompt?.send || !prompt.templateId) {
    return { sent: false, reason: 'suppressed' };
  }

  const { renderAttendeeTemplate, attendeeBodyLanguage } = require('../email/attendeeTemplates.cjs');
  const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
  const { getDefaultTemplate, loadTemplate } = require('../email/templates.cjs');
  const { formatEventTime } = require('../email/render.cjs');

  const config = await getConfig();
  const over = promptOver(prompt.templateId, config?.event, now());
  if (over) return { sent: false, reason: over };

  const template = getDefaultTemplate(prompt.templateId);
  if (!template) {
    // A provider returning a templateId this deployment does not ship is a
    // provider bug, not a runtime condition to paper over.
    log.error(`registration prompt: unknown templateId "${prompt.templateId}" from provider "${provider.name}"`);
    return { sent: false, reason: 'unknown-template' };
  }
  const { override } = await loadTemplate({ db, id: prompt.templateId, now });

  const { promptText } = require('./promptCopy.cjs');
  const { greetingName } = require('../email/attendeeTemplates.cjs');
  const language = attendeeLanguage(userDoc, config?.event);
  // Provider wording goes into the body, so it follows the body's language.
  const bodyLanguage = attendeeBodyLanguage({ template, override, language });
  const tokenValues = {
    first_name: greetingName(userDoc.displayName, bodyLanguage),
    cta_label: promptText(prompt.ctaLabel, bodyLanguage),
    cta_url: siteLink(prompt.ctaUrl || '', config, bodyLanguage),
    provider_note: promptText(prompt.bodyNote, bodyLanguage),
  };
  if (prompt.templateId === 'ticket.get_ticket') {
    const closes = registrationCloses(config?.event);
    tokenValues.registration_closes = closes
      ? formatEventTime(closes, config.event.timezone, bodyLanguage === 'es' ? 'es-US' : 'en-US') : '';
  }
  if (prompt.templateId === 'ticket.claim_prompt') {
    // Not carried on RegistrationPrompt (§3.5) — a ticket's class is a fact
    // about the TICKET, and this caller (account_created) never resolves
    // one. A future ticket_unclaimed caller would pass it in; there is none
    // yet (see module doc).
    tokenValues.ticket_class = '';
  }

  const rendered = renderAttendeeTemplate({ template, override, language, tokenValues, config, now });

  // onceKey shapes are the ADR's send-once table (§3.1), verbatim.
  const onceKey = prompt.templateId === 'ticket.claim_prompt'
    ? `claim-prompt:${ticketExternalId || uid}`
    : `get-ticket:${uid}`;

  const result = await sendEmail({
    to: userDoc.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    tag: prompt.templateId,
    source: 'ticketing-registration-prompt',
    onceKey,
    storeRendered: rendered.storeRendered,
    hasLegalFooterHtml: rendered.hasLegalFooterHtml,
    hasLegalFooterText: rendered.hasLegalFooterText,
  });

  // Policy may have changed since the trigger's first read. An intentional
  // refusal at the final send boundary is still a non-retrying demo skip.
  if (result.error === 'read-only-demo') return { sent: false, reason: 'read-only-demo' };
  if (result.status !== 'sent') {
    log.error(`registration prompt: send failed for ${uid}`, result.error);
    return { sent: false, reason: 'send-failed', templateId: prompt.templateId };
  }
  return { sent: true, reason: result.skipped ? 'already-sent' : 'sent', templateId: prompt.templateId };
}

/**
 * Core of the `onUserRegistrationPromptCreated` trigger.
 *
 * @param {{ db: object, provider: object, sendEmail: Function,
 *           getConfig: () => Promise<object>, now?: () => Date, log?: object }} deps
 * @returns {(event: { uid: string }) => Promise<object>}
 */
function createOnUserRegistrationPromptCreated({ db, auth, provider, sendEmail, getConfig, now = () => new Date(), log = console }) {
  return async function onUserRegistrationPromptCreated({ uid }) {
    // A new account first takes the speaker record (#1778) and the tickets
    // (#1775) already waiting for its verified address. Sign-in can run before this document
    // exists, so this event is where that first link lands. The prompt
    // below then sees the claim instead of offering a ticket.
    const email = auth ? (await db.collection(USERS).doc(uid).get()).data()?.email : null;
    if (email) {
      const { linkTicketsForEmail } = require('./registration.cjs');
      const { linkSpeakerForEmail } = require('../speakers/accountLink.cjs');
      await linkSpeakerForEmail({ db, auth, email, now });
      await linkTicketsForEmail({ db, auth, email, now });
    }
    return sendRegistrationPrompt({ db, provider, sendEmail, getConfig, uid, trigger: 'account_created', now, log });
  };
}

/** Deployable exports: onUserRegistrationPromptCreated. */
function buildHandlers() {
  const { onDocumentCreated } = require('firebase-functions/v2/firestore');
  const { defineSecret } = require('firebase-functions/params');
  const { internals: { SEND_SECRETS_BY_PROVIDER } } = require('../email/send.cjs');
  const { ticketingSecretNames } = require('./providers/index.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const emailProvider = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secretNames = new Set(SEND_SECRETS_BY_PROVIDER[emailProvider] || []);
  // Eventbrite currently validates both credentials in its constructor.
  // Stripe/manual/none registration prompts perform no provider API call.
  if ((process.env.EVENT_TICKETING_PROVIDER || '').trim() === 'eventbrite') {
    for (const name of ticketingSecretNames(process.env)) secretNames.add(name);
  }

  return {
    onUserRegistrationPromptCreated: onDocumentCreated({
      region,
      secrets: [...secretNames].map(defineSecret),
      document: 'users/{uid}',
      // At-least-once, like every other cross-module users/{uid} trigger
      // (users/projection.cjs syncUserPublic, ticketing/entitlement.cjs
      // onTicketWritten). Idempotent by construction: onceKey makes a
      // repeat delivery a no-op send, and everything else this handler
      // reads is re-read from the live document, never taken from the
      // event snapshot.
      retry: true,
    }, async (event) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getEventConfig } = require('../core/config.cjs');
      const { getTicketingProvider } = require('./providers/index.cjs');
      const { createEmailCore } = require('../email/send.cjs');
      const { getEmailProvider } = require('../email/providers/index.cjs');

      const db = getDb();
      const getConfig = () => getEventConfig({ db });
      const provider = getTicketingProvider({ env: process.env, db, getConfig });
      const emailCore = createEmailCore({ db, provider: getEmailProvider({ env: process.env }), getConfig });

      const { getAuth } = require('firebase-admin/auth');
      await createOnUserRegistrationPromptCreated({
        db, auth: getAuth(), provider, sendEmail: emailCore.send, getConfig,
      })({ uid: event.params.uid });
    }),
  };
}

module.exports = {
  promptOver,
  sendRegistrationPrompt,
  createOnUserRegistrationPromptCreated,
  get handlers() {
    return buildHandlers();
  },
  internals: { buildContext, hasClaimedTicket, siteLink, USERS },
};

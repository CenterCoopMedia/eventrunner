'use strict';

/**
 * Mail to the site's own address, `hello@<site>.eventrunner.org`.
 *
 *   receiveSiteMail POST: Postmark's inbound webhook, one email per call. It
 *     sends one new email to each person in `config/mail.recipients`, with the
 *     sender as Reply-To, so an answer goes from their own mailbox straight to
 *     the sender. With an empty list, or when Postmark refuses every address
 *     on it, the email goes to the site's Owners.
 *   siteMailCheck: raises one operator alert for each email that Postmark could
 *     not hand to this site. Postmark sends no event for its last failure.
 *
 * Any answer other than 200 makes Postmark send the email again, up to 10
 * times in about 10 hours. A send-once claim for each person keeps a repeat
 * from reaching anyone twice.
 *
 * The site stores no text, subject or file name of an email, and its log holds
 * no address.
 */

const crypto = require('node:crypto');
const { isBareEmailAddress, normalizeEmail } = require('shared/email');
const { ownersOf } = require('../maintenance/deletionNotices.cjs');
const { internals: { claimIdForOnceKey, isAlreadyExists } } = require('./send.cjs');

/** On every email this module sends. One that comes back with it is a loop. */
const FORWARD_HEADER = 'X-Event-Runner-Forwarded';
/** On a contact form message, the one email from the site itself that a person must get. */
const CONTACT_HEADER = 'X-Event-Runner-Contact';

const TIMEOUT_SECONDS = 110; // Under the 2 minutes Postmark waits for an answer.
/** Under Postmark's 10 MB for a whole request, files in base64, and under the adapter's 7 MB of files. */
const MAX_BYTES = 9.3 * 1024 * 1024;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const sizeOf = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const escapeHtml = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** One line of a mail header: no control character, and a length a mail client shows. */
const oneLine = (value, max) => [...value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()].slice(0, max).join('');
const hostOf = (address) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

/** A plain address from a Reply-To header that names one mailbox, or ''. */
function singleAddress(value) {
  const address = (/<([^<>]*)>\s*$/.exec(value)?.[1] ?? value).trim();
  return isBareEmailAddress(address) ? address : '';
}

/**
 * Why an email is not for a person, or null. A bounce, an automatic reply and
 * the site's own mail would each start a loop.
 */
function ignoredBecause(message) {
  const has = (name, test = () => true) => message.headers.some((header) => header.name === name && test(header.value));
  if (has(FORWARD_HEADER.toLowerCase())) return 'forwarded before';
  if (!/^hello(\+[^@]*)?@/.test(message.to)) return 'another address';
  if (hostOf(message.from.email) === hostOf(message.to)) return has(CONTACT_HEADER.toLowerCase()) ? null : 'own mail';
  if (/^(mailer-daemon|postmaster)@/i.test(message.from.email) || has('return-path', (value) => value === '<>')) return 'bounce';
  if (has('auto-submitted', (value) => /^auto-replied\b/i.test(value)) || has('x-autoreply') || has('x-autorespond')) return 'automatic reply';
  return null;
}

/** The new email, without a recipient. `withFiles` is false after Postmark refused the files. */
function buildForward(message, { config, withFiles }) {
  const event = config?.event || {};
  const host = hostOf(message.to);
  const replyTo = singleAddress(message.replyTo);
  const own = hostOf(message.from.email) === host;
  // The contact form writes from the site, for the visitor in its Reply-To.
  const writer = own && replyTo ? { email: replyTo, name: '' } : message.from;
  const answerTo = replyTo && hostOf(replyTo) !== host ? replyTo : singleAddress(writer.email);
  const name = oneLine(writer.name, 80);

  const notes = [
    `${name ? `${name} (${writer.email})` : writer.email} wrote to ${message.to}. ${!answerTo ? 'It has no address to answer' : `Reply to this email to answer${answerTo === writer.email ? '' : ` at ${answerTo}`}`}.`,
  ];
  if (message.headers.some((header) => header.name === 'x-spam-status' && /^yes/i.test(header.value))) {
    notes.push('Warning: this email looks like spam.');
  }
  if (message.headers.some((header) => header.name === 'received-spf' && /^(fail|softfail)/i.test(header.value))) {
    notes.push('Warning: the sender could not be confirmed. Somebody else may have written this email.');
  }

  let { text, html } = message;
  if (sizeOf(html) > MAX_BODY_BYTES) {
    html = '';
    notes.push('The formatted version of this email was too large to forward.');
  }
  if (sizeOf(text) > MAX_BODY_BYTES) {
    text = text.slice(0, MAX_BODY_BYTES / 8);
    notes.push('This email was too long to forward, so the end is missing.');
  }

  let room = MAX_BYTES - sizeOf(html) - sizeOf(text);
  const files = [];
  const left = [];
  for (const file of message.files) {
    const filename = oneLine(file.filename, 200) || 'file';
    const bytes = file.content.length + 500;
    if (withFiles && bytes <= room) {
      room -= bytes;
      files.push({ ...file, filename, contentType: oneLine(file.contentType, 200) || 'application/octet-stream' });
    } else left.push(filename);
  }
  if (left.length) {
    const names = left.slice(0, 20).join(', ') + (left.length > 20 ? ` and ${left.length - 20} more` : '');
    notes.push(`${left.length === 1 ? 'One file' : `${left.length} files`} could not be forwarded: ${names}. Ask the sender for another way to get ${left.length === 1 ? 'it' : 'them'}.`);
  }

  const banner = `<p style="margin:0 0 16px;padding:0 0 0 12px;border-left:4px solid;font:14px/1.5 sans-serif">${notes.map(escapeHtml).join('<br>')}</p>`;
  const bodyTag = /<body\b[^>]*>/i.exec(html);
  const at = bodyTag ? bodyTag.index + bodyTag[0].length : 0;
  return {
    from: { email: event.sender?.email, name: `${name || writer.email} via ${oneLine(event.name || event.shortName || host, 80)}` },
    ...(answerTo ? { replyTo: answerTo } : {}),
    subject: oneLine(message.subject, 900) || '(no subject)',
    text: `${notes.join('\n')}\n\n${text}`,
    ...(html ? { html: html.slice(0, at) + banner + html.slice(at) } : {}),
    headers: { [FORWARD_HEADER]: '1' },
    attachments: files,
    forwarded: true,
    // A person's email, so the site's postal address does not go under it.
    hasLegalFooterHtml: true,
    hasLegalFooterText: true,
    storeRendered: false,
    logSubject: 'Email to the site address',
    tag: 'site.mail',
    source: 'site-mail',
  };
}

/**
 * @param {{ db: FirebaseFirestore.Firestore, provider: object, getConfig: () => Promise<object>,
 *           sendEmail: (message: object, options?: object) => Promise<object>,
 *           now?: () => number, log?: Pick<Console, 'info'|'warn'|'error'> }} deps
 */
function createReceiveSiteMailHandler({ db, provider, getConfig, sendEmail, now = Date.now, log = console }) {
  /** @returns {Promise<'sent'|'refused'|'later'>} 'later' when Postmark must send the email again */
  async function sendTo(to, message, config) {
    const person = crypto.createHash('sha256').update(to).digest('hex').slice(0, 16);
    let withFiles = true;
    for (let attempt = 0; ; attempt += 1) {
      const result = await sendEmail({
        ...buildForward(message, { config, withFiles }), to, onceKey: `site-mail:${message.id}:${person}:${attempt}`,
      }, { reportPreviousFailure: true, onReadOnlySite: true });
      if (result.skipped) {
        if (result.status === 'sent' && result.accepted) return 'sent';
        // Another call may still be sending. One that is older than a call can
        // run was cut off, and a second copy is better than a lost email.
        if (result.status === 'sent' && !(now() - result.claimedAtMs > TIMEOUT_SECONDS * 1000)) return 'later';
        continue;
      }
      if (result.status === 'sent') return 'sent';
      // Postmark's code 411 is a file type it does not send.
      if (withFiles && message.files.length && (result.providerStatus === 413 || /^411\b/.test(result.error))) {
        withFiles = false;
        continue;
      }
      return result.providerStatus === 422 ? 'refused' : 'later';
    }
  }

  async function sendToEach(people, message, config) {
    const results = [];
    // One at a time: each request can hold 10 MB.
    for (const to of people) results.push(await sendTo(to, message, config));
    return results;
  }

  return async function receiveSiteMail(req, res) {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST');
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'Use POST.' } });
      return;
    }
    if (!provider.parseInboundMessage || !provider.verifyDeliveryWebhook(req.rawBody, req.headers || {})) {
      res.status(401).json({ error: { code: 'unauthorized', message: 'Verification failed.' } });
      return;
    }
    const message = provider.parseInboundMessage(req.body);
    if (!message) {
      res.status(400).json({ error: { code: 'bad-request', message: 'Unrecognized payload.' } });
      return;
    }
    const ignored = ignoredBecause(message);
    if (ignored) {
      log.info('receiveSiteMail: not forwarded', { reason: ignored });
      res.status(200).json({ forwarded: 0, reason: ignored });
      return;
    }

    let results;
    try {
      const [config, mail, bootstrap] = await Promise.all([
        getConfig(), ...['mail', 'bootstrap'].map(async (id) => (await db.collection('config').doc(id).get()).data()),
      ]);
      const people = (list) => [...new Set((Array.isArray(list) ? list : []).map(normalizeEmail))]
        .filter((address) => isBareEmailAddress(address) && hostOf(address) !== hostOf(message.to));
      const listed = people(mail?.recipients);
      results = await sendToEach(listed, message, config);
      if (results.every((result) => result === 'refused')) {
        const owners = people(ownersOf(bootstrap)).filter((address) => !listed.includes(address));
        results.push(...await sendToEach(owners, message, config));
      }
    } catch (err) {
      log.error('receiveSiteMail failed', { code: err?.code ?? null });
      results = [];
    }
    const forwarded = results.filter((result) => result === 'sent').length;
    if (!forwarded || results.includes('later')) {
      log.warn('receiveSiteMail: asking for the email again', { forwarded, people: results.length });
      res.status(503).json({ error: { code: 'not-forwarded', message: 'The email did not reach everyone. Send it again later.' } });
      return;
    }
    if (results.includes('refused')) log.warn('receiveSiteMail: an address on the list takes no mail', { refused: results.length - forwarded });
    res.status(200).json({ forwarded });
  };
}

/** One system error, and so one operator alert (systemErrors.cjs), for each email Postmark still holds. */
async function checkSiteMail({ db, provider, now = Date.now }) {
  if (!provider.listUndeliveredInbound) return 0;
  let added = 0;
  for (const { id, status } of await provider.listUndeliveredInbound()) {
    try {
      await db.collection('system_errors').doc(`site-mail-${claimIdForOnceKey(id).slice(0, 32)}`).create({
        kind: 'site-mail-failed',
        message: status === 'blocked'
          ? 'Postmark blocked an email to the site address because of its spam score. Read it under Inbound in this site\'s Postmark server, and select Bypass if a person wrote it.'
          : 'An email to the site address reached nobody after every retry. Find it under Inbound in this site\'s Postmark server, fix the cause in the function log, and select Retry.',
        stack: null, url: null, userAgent: null, context: `postmark:${id}`, ipHash: null,
        resolved: false, alertedAt: null, createdAt: new Date(now()),
      });
      added += 1;
    } catch (err) {
      if (!isAlreadyExists(err)) throw err;
    }
  }
  return added;
}

/** Deployable exports: receiveSiteMail and siteMailCheck. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { onSchedule } = require('firebase-functions/v2/scheduler');
  const { defineSecret } = require('firebase-functions/params');
  const { INGEST_SECRETS_BY_PROVIDER, SEND_SECRETS_BY_PROVIDER } = require('./send.cjs').internals;
  const { getEmailProvider } = require('./providers/index.cjs');
  const { getDb } = require('../core/firestore.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const providerName = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secretsOf = (names) => (names[providerName] || []).map(defineSecret);
  return {
    receiveSiteMail: onRequest({
      region, secrets: secretsOf(INGEST_SECRETS_BY_PROVIDER), timeoutSeconds: TIMEOUT_SECONDS, memory: '1GiB', cpu: 1, concurrency: 2,
    }, async (req, res) => {
      const { getEventConfig } = require('../core/config.cjs');
      const { createEmailCore } = require('./send.cjs');
      const db = getDb();
      const provider = getEmailProvider({ env: process.env });
      const getConfig = () => getEventConfig({ db });
      const { send } = createEmailCore({ db, provider, getConfig });
      await createReceiveSiteMailHandler({ db, provider, getConfig, sendEmail: send })(req, res);
    }),
    siteMailCheck: onSchedule({ region, schedule: 'every 6 hours', secrets: secretsOf(SEND_SECRETS_BY_PROVIDER) }, async () => {
      await checkSiteMail({ db: getDb(), provider: getEmailProvider({ env: process.env }) });
    }),
  };
}

module.exports = {
  CONTACT_HEADER,
  checkSiteMail,
  createReceiveSiteMailHandler,
  get handlers() { return buildHandlers(); },
  internals: { FORWARD_HEADER, TIMEOUT_SECONDS, buildForward, ignoredBecause },
};

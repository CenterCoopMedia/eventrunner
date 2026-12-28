'use strict';

/**
 * The one send path (ADR 0001, decision 7). Deliberately minimal: no queue collection,
 * no scheduler, no chunking, no pacing. A managed transactional provider
 * owns queuing, retry shaping, and suppression.
 *
 * Core responsibilities live here, not in adapters:
 *   - resolve from/replyTo from config/event.sender
 *   - bounded retry on adapter-REPORTED retryable statuses only
 *   - send-once claims (onceKey) in email_claims, marked `acceptedAt` (and
 *     the provider's message ID) once a claimed message is sent
 *   - exactly one sent_emails audit row per permitted send() call
 */

const crypto = require('node:crypto');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { internals: renderInternals } = require('./render.cjs');
const { isBareEmailAddress } = require('shared/email');

const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [500, 2000];
const BODY_STORE_LIMIT = 100 * 1024; // 100 KB, per body (ADR 0001, decision 6)

/**
 * Attachments (the invoice PDF and an event's calendar file). An attachment is
 * `{ filename, contentType, content }` with `content` in base64. Only these
 * types are sent; the list grows with a caller that needs another.
 */
const ATTACHMENT_TYPES = new Set(['application/pdf', 'text/calendar']);
const ATTACHMENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** What a provider says it can carry. @param {object} provider @param {'attachments'|'cc'} name */
function providerCan(provider, name) {
  return provider?.capabilities?.[name] === true;
}

/** Decoded size of a base64 string. @param {string} content */
function base64Bytes(content) {
  return Buffer.from(content, 'base64').length;
}

/**
 * Why a message's attachments and copy address cannot be sent with this
 * provider, or null. Checked before any claim, audit-only refusal or
 * provider request, so a provider that would drop an attachment never gets
 * the message.
 * @param {object} message @param {object} provider
 * @returns {string|null} an error code
 */
function extrasProblem(message, provider) {
  if (message.cc !== undefined && message.cc !== null) {
    if (!providerCan(provider, 'cc')) return 'cc-unsupported';
    const cc = typeof message.cc === 'string' ? message.cc : message.cc?.email;
    if (!isBareEmailAddress(cc)) return 'invalid-cc';
  }
  if (message.attachments === undefined || message.attachments === null) return null;
  if (!Array.isArray(message.attachments)) return 'invalid-attachment';
  if (message.attachments.length === 0) return null;
  if (!providerCan(provider, 'attachments')) return 'attachments-unsupported';
  let total = 0;
  for (const attachment of message.attachments) {
    if (!attachment || typeof attachment !== 'object'
      || typeof attachment.filename !== 'string'
      // A forwarded email keeps the files its sender chose.
      || (message.forwarded !== true
        && (!ATTACHMENT_NAME_RE.test(attachment.filename) || !ATTACHMENT_TYPES.has(attachment.contentType)))
      || typeof attachment.content !== 'string' || attachment.content.length === 0
      || attachment.content.length % 4 !== 0 || !BASE64_RE.test(attachment.content)) {
      return 'invalid-attachment';
    }
    total += base64Bytes(attachment.content);
  }
  const max = provider?.attachmentLimits?.maxBytes;
  if (Number.isFinite(max) && total > max) return 'attachments-too-large';
  return null;
}

/** The name, type and size of each attachment, for the audit row. Never the content. */
function attachmentSummary(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return null;
  // A refused, malformed attachment is summarised too, so this never throws.
  return attachments.map((attachment) => ({
    filename: typeof attachment?.filename === 'string' ? attachment.filename.slice(0, 100) : null,
    contentType: typeof attachment?.contentType === 'string' ? attachment.contentType.slice(0, 100) : null,
    bytes: typeof attachment?.content === 'string' ? base64Bytes(attachment.content) : 0,
  }));
}

/** @param {string} onceKey */
function claimIdForOnceKey(onceKey) {
  return crypto.createHash('sha256').update(onceKey, 'utf8').digest('hex');
}

/**
 * Retry ONLY on adapter-reported retryable statuses: 5xx, and 429 with a
 * provider-supplied retry hint. Never a thrown exception — a throw is
 * ambiguous about whether the message was accepted (ADR 0001, decision 6).
 * @param {{ status: string, providerStatus?: number, retryAfterMs?: number }} result
 */
function isRetryable(result) {
  if (!result || result.status !== 'failed') return false;
  const status = result.providerStatus;
  if (typeof status !== 'number') return false;
  if (status >= 500 && status <= 599) return true;
  if (status === 429 && typeof result.retryAfterMs === 'number') return true;
  return false;
}

/** @param {string|undefined} body @returns {{ value: string|null, truncated: boolean }} */
function truncateForAudit(body) {
  if (typeof body !== 'string') return { value: null, truncated: false };
  if (Buffer.byteLength(body, 'utf8') <= BODY_STORE_LIMIT) {
    return { value: body, truncated: false };
  }
  // Truncate on a byte budget without splitting a code point.
  const buf = Buffer.from(body, 'utf8').subarray(0, BODY_STORE_LIMIT);
  return { value: buf.toString('utf8').replace(/�+$/, ''), truncated: true };
}

/** Firestore ALREADY_EXISTS is gRPC code 6. @param {Error & {code?: number|string}} err */
function isAlreadyExists(err) {
  return err?.code === 6 || err?.code === 'already-exists' ||
    /ALREADY_EXISTS/i.test(String(err?.message || ''));
}

/**
 * The html and text bodies with the configured legal block appended to any
 * body that does not already carry it (footer resolution is a
 * core duty). Exported so a staff preview shows the bodies send() hands the
 * provider, footer included.
 *
 * @param {{ html?: string, text?: string, hasLegalFooterHtml?: boolean,
 *           hasLegalFooterText?: boolean }} message
 * @param {object} config
 * @returns {{ html: string|undefined, text: string|undefined }}
 */
function withLegalFooter(message, config) {
  let { html, text } = message;
  const postalHtml = config?.event?.legal?.postalAddressHtml;
  if (typeof postalHtml === 'string' && postalHtml) {
    if (typeof html === 'string' && !message.hasLegalFooterHtml) {
      html += `\n<hr>\n<p>${postalHtml}</p>`;
    }
    if (typeof text === 'string' && !message.hasLegalFooterText) {
      text += `\n\n--\n${renderInternals.stripHtmlToText(postalHtml)}`;
    }
  }
  return { html, text };
}

/**
 * The adapter-bound form of one message: sender, reply-to, stream and the
 * legal footer resolved from config. Shared by send() and sendBatch() so a
 * batch entry is resolved exactly as a single send is.
 *
 * @param {object} message EmailMessage
 * @param {object} config loaded event config
 * @returns {object} the message the adapter receives
 */
function resolveMessage(message, config) {
  const sender = config?.event?.sender || {};
  const fullMessage = {
    ...message,
    // The original string-or-EmailAddress form reaches the adapter so a
    // display name survives; toEmail is for validation and the audit row.
    to: message.to,
    from: message.from || { email: sender.email, name: sender.name },
    replyTo: message.replyTo || sender.replyTo || undefined,
    // Tier B stream selection (config/providers.email.messageStream)
    // reaches the adapter here; a per-message value wins.
    messageStream: message.messageStream
      ?? config?.providers?.email?.messageStream
      ?? undefined,
  };

  // Footer resolution is a core duty (ADR 0001, decision 6). Rendered mail carries
  // per-body flags derived from the effective template source; any body
  // that does not already carry the footer — an override that dropped
  // the token, the operator email sink, ad-hoc callers — gets the
  // configured legal block appended here.
  Object.assign(fullMessage, withLegalFooter(message, config));
  return fullMessage;
}

/** The recipient address of a message, or null. @param {object} message */
function recipientEmail(message) {
  const to = typeof message?.to === 'string' ? message.to : message?.to?.email;
  return typeof to === 'string' && to ? to : null;
}

/** A batch refused before any claim, audit row, or provider request. */
class EmailBatchError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'EmailBatchError';
    this.code = code;
  }
}

/**
 * Build the email core around injected dependencies so tests drive it with
 * fakes and no emulator.
 *
 * @param {{
 *   db: FirebaseFirestore.Firestore,
 *   provider: import('./providers/index.cjs').EmailProvider,
 *   getConfig: () => Promise<object>,
 *   sleep?: (ms: number) => Promise<void>,
 *   log?: Pick<Console, 'warn'|'error'|'info'>,
 * }} deps
 */
function createEmailCore({ db, provider, getConfig, sleep, log = console }) {
  const wait = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  /**
   * @param {object} message EmailMessage (ADR 0001, decision 6): { to, from?, replyTo?,
   *   subject, text?, html?, headers?, tag?, onceKey?, idempotencyKey?,
   *   source?, storeRendered?, logSubject?, auditRedact?, cc?, attachments?,
   *   sendId? }.
   *   Private mail omits provider failure details from the audit;
   *   core validation errors remain visible. `logSubject` is what the audit
   *   row of private mail shows as its subject: words with no secret and
   *   nothing that a visitor typed. `auditRedact` is a list of
   *   { find, replace } pairs applied to the bodies the audit row stores,
   *   never to the mail sent: a per-recipient secret such as a signed
   *   unsubscribe link stays out of the admin-readable log. `cc` is one
   *   plain address; `attachments` is a list of { filename, contentType,
   *   content (base64) }. Either one needs a provider that declares it in
   *   `capabilities`, or the message is refused before any claim. `sendId`
   *   names the announcement send a message belongs to; only the audit row
   *   keeps it. `forwarded: true` marks an email that a person sent to the
   *   site: its attachments can have any type and name (siteMail.cjs).
   * @returns {Promise<object>} EmailSendResult
   */
  /**
   * One sent_emails row per permitted send() call, whatever the outcome.
   * @returns {Promise<boolean>} whether the row was written
   */
  async function writeAuditRow(message, fromEmail, toEmail, outcome, providerError = false) {
    const bodyStored = message.storeRendered !== false;
    const redact = (body) => (typeof body === 'string' && Array.isArray(message.auditRedact)
      ? message.auditRedact.reduce((out, { find, replace }) => (find ? out.split(find).join(replace ?? '') : out), body)
      : body);
    const html = bodyStored ? truncateForAudit(redact(message.html)) : { value: null, truncated: false };
    const text = bodyStored ? truncateForAudit(redact(message.text)) : { value: null, truncated: false };
    try {
      await db.collection('sent_emails').add({
        to: toEmail,
        from: fromEmail,
        // The bearer-secret rule covers the subject too: a valid auth.otp
        // override may reference {{code}} there, and sent_emails is
        // admin-readable. templateId still identifies the mail.
        subject: (bodyStored ? message.subject : message.logSubject) || null,
        templateId: message.tag || null,
        providerMessageId: outcome.providerMessageId,
        status: outcome.status,
        providerStatus: outcome.providerStatus ?? null,
        // Private mail can carry bearer credentials or submitted prose.
        // Providers and relays
        // may echo request content in a refusal, so its raw error belongs to
        // the caller's immediate result only, never the admin-readable audit.
        error: !bodyStored && providerError && outcome.error != null
          ? 'Private message failure details omitted.'
          : outcome.error ?? null,
        retries: outcome.retries,
        bodyStored,
        html: html.value,
        text: text.value,
        bodyTruncated: html.truncated || text.truncated,
        source: message.source || null,
        // A copy address and the attachments' names and sizes, when the
        // message had them. The file content never reaches this row.
        ...(message.cc ? { cc: typeof message.cc === 'string' ? message.cc : message.cc.email ?? null } : {}),
        // A forwarded email's file names are its sender's words, so they stay out.
        ...(!message.forwarded && attachmentSummary(message.attachments) ? { attachments: attachmentSummary(message.attachments) } : {}),
        ...(typeof message.sendId === 'string' && message.sendId ? { sendId: message.sendId } : {}),
        // A second record of a send-once message's acceptance, besides its claim.
        ...(message.onceKey ? { onceKey: message.onceKey } : {}),
        sentAt: new Date(),
      });
      return true;
    } catch (err) {
      // The audit row must not turn a delivered mail into a caller-visible
      // failure; log and continue. sendBatch reports it as `auditFailed`.
      log.error('sent_emails audit write failed', err);
      return false;
    }
  }

  /**
   * `onReadOnlySite`: only for mail that a closed site still owes its team, the
   * notice before a deletion and the mail that people send to the site.
   */
  async function send(message, { reportPreviousFailure = false, onReadOnlySite = false } = {}) {
    // The final boundary protects every mail caller, including delayed
    // triggers. Refusal must not itself create claims or audit records.
    const policy = await checkDemoWrites({ db });
    // Preserve retryable background-trigger semantics for a transient read
    // failure, rather than acknowledging mail that never reached a provider.
    throwIfDemoPolicyUnavailable(policy);
    if (!policy.ok && !(onReadOnlySite && policy.code === 'read-only-demo')) {
      return { providerMessageId: null, status: 'failed', error: policy.code, retries: 0 };
    }

    const config = await getConfig();

    const toEmail = typeof message.to === 'string' ? message.to : message.to?.email;
    if (!toEmail) {
      // Even a caller integration bug leaves an audit record — an invisible
      // failed send is how operators lose mail-delivery incidents.
      const outcome = { providerMessageId: null, status: 'failed', error: 'no recipient', retries: 0 };
      await writeAuditRow(message, null, null, outcome);
      return outcome;
    }

    // An attachment or a copy address this provider cannot carry, or a
    // malformed one, is refused before the claim: no claim, no request.
    const extras = extrasProblem(message, provider);
    if (extras) {
      const outcome = { providerMessageId: null, status: 'failed', error: extras, retries: 0 };
      await writeAuditRow(message, null, toEmail, outcome);
      return outcome;
    }

    // Send-once claim, written BEFORE the send and never rolled back —
    // a rolled-back claim plus repeated webhook deliveries is how a
    // recipient gets the same message a dozen times (ADR 0001, decision 6).
    let claimRef;
    if (message.onceKey) {
      claimRef = db.collection('email_claims').doc(claimIdForOnceKey(message.onceKey));
      try {
        await claimRef.create({
          onceKey: message.onceKey,
          source: message.source || null,
          createdAt: new Date(),
        });
      } catch (err) {
        if (isAlreadyExists(err)) {
          const claim = reportPreviousFailure ? (await claimRef.get()).data() : undefined;
          return claimedResult(claim);
        }
        throw err;
      }
    }

    const fullMessage = resolveMessage(message, config);

    let result = null;
    let attempts = 0;
    let ambiguous = false;
    while (attempts < MAX_ATTEMPTS) {
      attempts += 1;
      try {
        result = await provider.send(fullMessage);
      } catch (err) {
        // Never retry a throw: ambiguous about acceptance.
        ambiguous = true;
        result = {
          providerMessageId: null,
          status: 'failed',
          error: String(err?.message || err),
        };
        break;
      }
      if (!isRetryable(result) || attempts >= MAX_ATTEMPTS) break;
      await wait(BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]);
    }

    const retries = attempts - 1;
    const outcome = {
      providerMessageId: result.providerMessageId ?? null,
      status: result.status === 'sent' ? 'sent' : 'failed',
      providerStatus: result.providerStatus,
      error: result.error,
      retries,
      // A caller that offers its own retry must not treat this as a refusal:
      // the provider may have accepted the message before the throw.
      ...(ambiguous ? { ambiguous: true } : {}),
    };

    // The claim records the provider's acceptance and its message ID when it
    // gives one, so a later check can prove this send-once message went out
    // (orderEmailCheck).
    if (claimRef && outcome.status === 'sent') {
      try {
        await claimRef.update({ acceptedAt: new Date(), ...(outcome.providerMessageId ? { providerMessageId: outcome.providerMessageId } : {}) });
      } catch (err) {
        log.warn('email_claims acceptance record failed', { code: err?.code });
      }
    }
    // Ticket confirmations need to distinguish a claimed failure from a
    // successful skip when an organizer retries the same request.
    if (claimRef && reportPreviousFailure && outcome.status === 'failed') {
      try {
        // Provider errors can echo private message content.
        await claimRef.update({ failure: { uncertain: ambiguous } });
      } catch (err) {
        log.warn('email_claims failure record failed', { code: err?.code });
      }
    }
    // Audit what was actually handed to the adapter (footer included).
    await writeAuditRow(fullMessage, fullMessage.from?.email || null, toEmail, outcome, true);
    return outcome;
  }

  /**
   * Batch send (issue #201, ADR §3.1): one provider batch call for many
   * single-recipient messages, one audit row per newly attempted recipient.
   *
   * Every entry needs its own stable `onceKey`. The claims are the replay
   * guard: the provider keeps no idempotency key, so a repeat of the same
   * batch, or a concurrent one, skips every key that already holds a claim.
   * A skipped result says an earlier call claimed the key. It does not prove
   * that the earlier call delivered the message. A failure is recorded on its
   * claim, and a skipped result for that key carries the failure again
   * (`status: 'failed'`, `skipped: true`), so a caller that lost the first
   * answer can still offer a retry.
   *
   * Refusals that are the caller's to fix (no batch support, a malformed
   * batch, a batch over the provider's limits) throw EmailBatchError before
   * any claim, audit row, or provider request. The demo policy refusal
   * returns one failed result per entry and writes nothing, as send() does.
   *
   * Retry follows send(): only an adapter-reported 5xx, or a 429 with a
   * retry hint, and at most MAX_ATTEMPTS requests. A retry carries only the
   * entries that came back retryable. An entry the provider accepted is
   * never sent again. A throw, or a response the adapter cannot match to an
   * entry, is uncertain: no retry, the claim stays, and the result carries
   * `uncertain: true`.
   *
   * A result whose audit row could not be written carries
   * `auditFailed: true`. Its status is still the provider's answer. The
   * claim keeps the mark, so a skipped result for that key carries it too.
   *
   * @param {object[]} messages EmailMessage[], one recipient each
   * @returns {Promise<object[]>} one EmailSendResult per entry, in input order
   */
  async function sendBatch(messages) {
    if (!Array.isArray(messages)) {
      throw new EmailBatchError('invalid-batch', 'A batch must be a list of messages.');
    }
    if (messages.length === 0) return [];
    if (typeof provider.sendBatch !== 'function') {
      throw new EmailBatchError(
        'batch-unsupported',
        `The ${provider.name || 'configured'} email provider has no batch send.`,
      );
    }
    const limits = provider.batchLimits || {};
    if (Number.isInteger(limits.maxMessages) && messages.length > limits.maxMessages) {
      throw new EmailBatchError(
        'batch-too-large',
        `A batch may hold at most ${limits.maxMessages} messages; this one holds ${messages.length}.`,
      );
    }
    const seenKeys = new Set();
    messages.forEach((message, index) => {
      if (!recipientEmail(message)) {
        throw new EmailBatchError('invalid-batch', `Message ${index + 1} has no recipient.`);
      }
      if (typeof message.onceKey !== 'string' || message.onceKey.trim() === '') {
        throw new EmailBatchError('invalid-batch', `Message ${index + 1} has no send-once key.`);
      }
      if (seenKeys.has(message.onceKey)) {
        throw new EmailBatchError('invalid-batch', `Message ${index + 1} repeats a send-once key.`);
      }
      seenKeys.add(message.onceKey);
      const extras = extrasProblem(message, provider);
      if (extras) {
        throw new EmailBatchError(extras, `Message ${index + 1} has an attachment or a copy address this provider cannot send (${extras}).`);
      }
    });

    const policy = await checkDemoWrites({ db });
    throwIfDemoPolicyUnavailable(policy);
    if (!policy.ok) {
      return messages.map(() => ({ providerMessageId: null, status: 'failed', error: policy.code, retries: 0 }));
    }

    const config = await getConfig();
    const resolved = messages.map((message) => resolveMessage(message, config));
    if (typeof provider.checkBatch === 'function') {
      const verdict = provider.checkBatch(resolved);
      if (verdict && verdict.ok === false) {
        throw new EmailBatchError('batch-too-large', verdict.error || 'The batch is over the provider limit.');
      }
    }

    // Claims first, never rolled back (as in send()). A key another call
    // already holds is skipped here and never reaches the provider.
    const results = new Array(messages.length).fill(null);
    const claimed = [];
    await Promise.all(messages.map(async (message, index) => {
      const ref = db.collection('email_claims').doc(claimIdForOnceKey(message.onceKey));
      try {
        await ref.create({ onceKey: message.onceKey, source: message.source || null, createdAt: new Date() });
        claimed.push(index);
      } catch (err) {
        if (isAlreadyExists(err)) {
          results[index] = await skippedResult(ref);
          return;
        }
        // A claim that may or may not exist cannot be sent safely.
        results[index] = {
          providerMessageId: null,
          status: 'failed',
          uncertain: true,
          error: `send-once claim failed: ${String(err?.message || err)}`,
          retries: 0,
        };
      }
    }));
    claimed.sort((a, b) => a - b);

    const attemptsOf = new Map();
    const providerErrors = new Set();
    let pending = claimed;
    let attempt = 0;
    while (pending.length > 0 && attempt < MAX_ATTEMPTS) {
      attempt += 1;
      let answer;
      try {
        answer = await provider.sendBatch(pending.map((index) => resolved[index]));
      } catch (err) {
        for (const index of pending) {
          attemptsOf.set(index, attempt);
          providerErrors.add(index);
          results[index] = {
            providerMessageId: null,
            status: 'failed',
            uncertain: true,
            error: String(err?.message || err),
          };
        }
        pending = [];
        break;
      }
      const retry = [];
      pending.forEach((index, position) => {
        attemptsOf.set(index, attempt);
        providerErrors.delete(index);
        const result = Array.isArray(answer) ? answer[position] : undefined;
        if (!result || typeof result !== 'object') {
          results[index] = {
            providerMessageId: null,
            status: 'failed',
            uncertain: true,
            error: 'The provider response has no result for this message.',
          };
          return;
        }
        results[index] = result;
        providerErrors.add(index);
        if (isRetryable(result) && attempt < MAX_ATTEMPTS) retry.push(index);
      });
      pending = retry;
      if (pending.length > 0) {
        const hint = Math.max(0, ...pending.map((index) => results[index].retryAfterMs ?? 0));
        await wait(Math.max(hint, BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)]));
      }
    }

    // One audit row per newly attempted recipient, after its last attempt.
    const outcomes = await Promise.all(claimed.map(async (index) => {
      const result = results[index];
      const outcome = {
        providerMessageId: result.providerMessageId ?? null,
        status: result.status === 'sent' ? 'sent' : 'failed',
        providerStatus: result.providerStatus,
        error: result.error,
        retries: (attemptsOf.get(index) || 1) - 1,
        ...(result.uncertain ? { uncertain: true } : {}),
      };
      const message = resolved[index];
      // A lost audit row never changes the provider's answer; the caller
      // reports the gap (issue #497).
      if (!await writeAuditRow(message, message.from?.email || null, recipientEmail(message), outcome, providerErrors.has(index))) {
        outcome.auditFailed = true;
      }
      return [index, outcome];
    }));
    for (const [index, outcome] of outcomes) results[index] = outcome;

    // A failure, and a lost audit row, are kept on the claim, so a replay of
    // the batch can report them (skippedResult) even when the caller lost
    // the first answer.
    await Promise.all(outcomes.map(async ([index, outcome]) => {
      if (outcome.status === 'sent' && !outcome.auditFailed) return;
      const patch = outcome.auditFailed ? { auditFailed: true } : {};
      if (outcome.status !== 'sent') {
        patch.failure = {
          providerStatus: outcome.providerStatus ?? null,
          uncertain: outcome.uncertain === true,
          error: outcome.error == null ? null : String(outcome.error).slice(0, 300),
        };
      }
      try {
        await db.collection('email_claims').doc(claimIdForOnceKey(messages[index].onceKey)).update(patch);
      } catch (err) {
        log.warn('email_claims failure record failed', err);
      }
    }));
    return results;
  }

  /**
   * The result for a key an earlier call claimed. A failure that call
   * recorded is reported again, marked `skipped`, so a caller that lost the
   * first answer still sees it. Otherwise the earlier call sent the message
   * or is sending it now. A read error leaves the result uncertain.
   */
  async function skippedResult(ref) {
    try {
      return claimedResult((await ref.get()).data());
    } catch (err) {
      log.warn('email_claims read failed', { code: err?.code });
      return {
        providerMessageId: null,
        status: 'failed',
        skipped: true,
        uncertain: true,
        error: 'The earlier send result could not be read.',
        retries: 0,
      };
    }
  }

  function claimedResult(claim) {
    const failure = claim?.failure;
    const gap = claim?.auditFailed === true ? { auditFailed: true } : {};
    // `accepted` false: the earlier call holds the claim but its provider has
    // not accepted the message yet, so it may still fail.
    if (!failure) {
      const acceptance = !claim ? {} : claim.acceptedAt ? { accepted: true }
        // When the claim was made, so a caller can tell a send in flight from one that was cut off.
        : { accepted: false, claimedAtMs: (claim.createdAt?.toDate?.() ?? claim.createdAt)?.getTime() };
      return { providerMessageId: null, status: 'sent', skipped: true, ...acceptance, retries: 0, ...gap };
    }
    return {
      providerMessageId: null,
      status: 'failed',
      skipped: true,
      retries: 0,
      ...gap,
      providerStatus: typeof failure.providerStatus === 'number' ? failure.providerStatus : undefined,
      error: failure.error ?? 'An earlier attempt failed.',
      ...(failure.uncertain ? { uncertain: true } : {}),
    };
  }

  return { send, sendBatch };
}

/**
 * How long an event for a message with no sent_emails row is answered with
 * a retryable 503. The sender writes the row after the provider answers
 * (after every batch retry, in sendBatch), so a fast bounce or delivery can
 * arrive first. Postmark retries a 5xx after 1, 5 and 10 minutes; an event
 * older than this window, or dated far ahead, is acknowledged and dropped,
 * so mail this deployment never sent is not retried for ever.
 */
const UNMATCHED_RETRY_MS = 15 * 60 * 1000;

/** What happened to the message, by Postmark's reason for suppressing its address. */
const SUPPRESSED_AFTER = new Map([['HardBounce', 'bounced'], ['SpamComplaint', 'complained']]);

/**
 * Delivery-event ingest (ADR 0001, decision 6): authenticates through the adapter,
 * parses events, and patches matching sent_emails rows. Writes nothing
 * else except the announcement opt-out it mirrors into
 * `email_suppressions` (issue #490). Returns 401 on a failed check and never
 * falls back to accepting unauthenticated deliveries. A recent event whose
 * message has no row yet gets 503 with Retry-After (UNMATCHED_RETRY_MS);
 * the events that matched are applied first, and applying one again on the
 * retry changes nothing. An opt-out that could not be saved gets the same
 * answer, however old it is: a 200 would lose it, because the provider does
 * not send it again.
 *
 * @param {{ db: FirebaseFirestore.Firestore, provider: object,
 *           now?: () => number, log?: Pick<Console, 'warn'|'error'> }} deps
 * @returns {(req: any, res: any) => Promise<void>}
 */
function createDeliveryWebhookHandler({ db, provider, now = Date.now, log = console }) {
  return async function emailDeliveryWebhook(req, res) {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST');
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'Use POST.' } });
      return;
    }
    const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    const headers = req.headers || {};
    if (typeof provider.verifyDeliveryWebhook !== 'function' ||
        !provider.verifyDeliveryWebhook(rawBody, headers)) {
      res.status(401).json({ error: { code: 'unauthorized', message: 'Verification failed.' } });
      return;
    }

    let events = null;
    try {
      events = provider.parseDeliveryEvent ? provider.parseDeliveryEvent(req.body, headers) : null;
    } catch (err) {
      log.warn('parseDeliveryEvent threw', err);
    }
    if (!Array.isArray(events)) {
      res.status(400).json({ error: { code: 'bad-request', message: 'Unrecognized payload.' } });
      return;
    }

    let patched = 0;
    let waiting = 0;
    let optOutsNotSaved = 0;
    for (const event of events) {
      if (!event?.providerMessageId) continue;
      const snap = await db
        .collection('sent_emails')
        .where('providerMessageId', '==', event.providerMessageId)
        .limit(1)
        .get();
      if (snap.empty) {
        const age = now() - Date.parse(event.occurredAt);
        if (Math.abs(age) < UNMATCHED_RETRY_MS) waiting += 1;
        continue;
      }
      const { ref } = snap.docs[0];
      const row = snap.docs[0].data();
      // Postmark uses the same message ID for To and Cc callbacks. The audit
      // row shows delivery status for its To address.
      if (typeof row.to !== 'string' || typeof event.recipient !== 'string'
          || row.to.trim().toLowerCase() !== event.recipient.trim().toLowerCase()) continue;
      // A provider-side opt-out from an announcement (a Postmark broadcast
      // stream with Postmark unsubscribe handling, issue #490) becomes the
      // application's suppression record too, so the next audience leaves
      // the address out. Transactional rows never write one.
      // A repeat of a saved opt-out is skipped: staff may have restored the
      // address since. The delivery status cannot tell, because rows from
      // before `optOutSavedAt` have it for an opt-out that was never saved.
      const isOptOut = event.type === 'suppressed' && row.source === 'announcement';
      const repeated = Date.parse(row.optOutSavedAt) === Date.parse(event.occurredAt);
      if (isOptOut && !repeated) {
        const { recordSuppression, suppressionIdFor } = require('../announcements/suppression.cjs');
        try {
          await recordSuppression({ db, id: suppressionIdFor(event.recipient), via: 'provider', at: Date.parse(event.occurredAt) || undefined });
        } catch (err) {
          log.error('announcement opt-out was not saved; asking for a retry', err);
          // The row stays as it is, so the retry is not taken for a repeat.
          optOutsNotSaved += 1;
          continue;
        }
      }
      const occurredAt = event.occurredAt || new Date().toISOString();
      // Postmark also puts a bounced address on its suppression list and
      // reports that as a second, later event. The row keeps what happened to
      // the message, or a bounce would stop counting as a failed email.
      const deliveryStatus = (provider.name === 'postmark' && event.type === 'suppressed' && SUPPRESSED_AFTER.get(event.reason)) || event.type;
      // Providers retry and deliver out of order; a replayed older event
      // must not overwrite a newer bounce/complaint. The compare-and-set
      // runs in a transaction so two concurrent deliveries cannot
      // interleave between read and write.
      const applied = await db.runTransaction(async (tx) => {
        const doc = await tx.get(ref);
        const existing = doc.data()?.deliveryUpdatedAt;
        // Compare as instants — ISO strings with different offsets do not
        // order lexically. An unparseable incoming timestamp is skipped;
        // an unparseable stored one is overwritten.
        const incomingMs = Date.parse(occurredAt);
        const existingMs = typeof existing === 'string' ? Date.parse(existing) : NaN;
        if (Number.isNaN(incomingMs)) return false;
        // Also on a row whose delivery status is not older than this event.
        if (isOptOut && !repeated) tx.update(ref, { optOutSavedAt: occurredAt });
        if (!Number.isNaN(existingMs) && existingMs >= incomingMs) return false;
        tx.update(ref, {
          deliveryStatus,
          deliveryUpdatedAt: occurredAt,
          bounceReason: event.reason || null,
        });
        return true;
      });
      if (applied) patched += 1;
    }
    if (optOutsNotSaved > 0) {
      res.set('Retry-After', '60');
      res.status(503).json({
        error: { code: 'opt-out-not-saved', message: 'The opt-out was not saved. Retry later.' },
        processed: events.length,
        patched,
      });
      return;
    }
    if (waiting > 0) {
      log.warn('delivery event for a message with no sent_emails row yet; asking for a retry', { waiting });
      res.set('Retry-After', '60');
      res.status(503).json({
        error: { code: 'not-recorded-yet', message: 'The message is not recorded yet. Retry later.' },
        processed: events.length,
        patched,
      });
      return;
    }
    res.status(200).json({ processed: events.length, patched });
  };
}

/**
 * Secrets by provider, split by duty (ADR 0001, decision 2): binding a secret the
 * deployment never created would fail the deploy, so each function binds
 * only what its own runtime path reads. EMAIL_WEBHOOK_BASIC_AUTH exists
 * only for postmark deployments WITH delivery ingest enabled — it belongs
 * to the ingest endpoint, never to send-only functions.
 */
const SEND_SECRETS_BY_PROVIDER = {
  postmark: ['EMAIL_PROVIDER_API_KEY'],
  webhook: ['EMAIL_WEBHOOK_URL', 'EMAIL_WEBHOOK_SECRET'],
  console: [],
};
const INGEST_SECRETS_BY_PROVIDER = {
  postmark: ['EMAIL_PROVIDER_API_KEY', 'EMAIL_WEBHOOK_BASIC_AUTH'],
  webhook: ['EMAIL_WEBHOOK_URL', 'EMAIL_WEBHOOK_SECRET'],
  console: [],
};

/** Deployable exports: emailDeliveryWebhook only. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const providerName = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secrets = (INGEST_SECRETS_BY_PROVIDER[providerName] || []).map(defineSecret);
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  return {
    emailDeliveryWebhook: onRequest({ region, secrets }, async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getEmailProvider } = require('./providers/index.cjs');
      const handler = createDeliveryWebhookHandler({
        db: getDb(),
        provider: getEmailProvider({ env: process.env }),
      });
      await handler(req, res);
    }),
  };
}

module.exports = {
  createEmailCore,
  withLegalFooter,
  createDeliveryWebhookHandler,
  EmailBatchError,
  // Lazily built so requiring this module in tests never pulls in
  // firebase-functions.
  get handlers() {
    return buildHandlers();
  },
  internals: {
    isRetryable,
    truncateForAudit,
    extrasProblem,
    claimIdForOnceKey,
    isAlreadyExists,
    resolveMessage,
    UNMATCHED_RETRY_MS,
    MAX_ATTEMPTS,
    BACKOFF_MS,
    BODY_STORE_LIMIT,
    SEND_SECRETS_BY_PROVIDER,
    INGEST_SECRETS_BY_PROVIDER,
  },
};

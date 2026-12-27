'use strict';

/**
 * Postmark adapter (ADR 0001, decision 6): the reference client-facing provider.
 * One REST call per send or per batch, synchronous MessageID, real
 * verifySenderDomain.
 *
 * Postmark delivers delivery webhooks UNSIGNED, so verifyDeliveryWebhook is
 * HTTP Basic credentials set on the registered webhook,
 * constant-time-compared against EMAIL_WEBHOOK_BASIC_AUTH (ADR 0001, decision 6).
 *
 * No retries here — the core owns retry policy.
 */

const { safeEqual, header, retryAfterMsFrom } = require('./httpHelpers.cjs');

const API_BASE = 'https://api.postmarkapp.com';
const TEST_MESSAGE_ID = '00000000-0000-0000-0000-000000000000';
/** Postmark reports these replies as bounces, but a mailbox that replies has the message. */
const REPLY_TYPES = new Set(['AutoResponder', 'Subscribe', 'Unsubscribe', 'AddressChange']);

/**
 * Postmark's batch endpoint limits (developer docs, "Send batch emails"):
 * at most 500 messages and 50 MB per request, attachments included.
 */
const BATCH_MAX_MESSAGES = 500;
const BATCH_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Postmark accepts a message of at most 10 MB, attachments included, and an
 * attachment travels as base64, a third larger. 7 MB of files is about
 * 9.3 MB of base64 and leaves room for the bodies. Postmark needs no
 * setting for attachments on a transactional stream; it refuses some file
 * types, and PDF is not one of them.
 */
const MAX_ATTACHMENT_BYTES = 7 * 1024 * 1024;

/**
 * 'Name <email>' when name present. A display name outside plain
 * atom/space characters is quoted per RFC 5322 mailbox syntax — an
 * unquoted comma ('Doe, Jane') reads as a recipient-list delimiter.
 * @param {string|{email:string,name?:string}|undefined} addr
 */
function formatAddress(addr) {
  if (!addr) return undefined;
  if (typeof addr === 'string') return addr;
  if (!addr.email) return undefined;
  if (!addr.name) return addr.email;
  const name = /^[A-Za-z0-9 !#$%&'*+/=?^_`{|}~.-]*$/.test(addr.name) && !addr.name.includes(',')
    ? addr.name
    : `"${addr.name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return `${name} <${addr.email}>`;
}

/** EmailMessage → Postmark /email payload (ADR 0001, decision 6). @param {object} message */
function toPostmarkPayload(message) {
  const payload = {
    From: formatAddress(message.from),
    To: formatAddress(message.to),
    Subject: message.subject,
  };
  if (message.cc) payload.Cc = formatAddress(message.cc);
  if (message.html) payload.HtmlBody = message.html;
  if (message.text) payload.TextBody = message.text;
  if (message.replyTo) payload.ReplyTo = message.replyTo;
  if (message.tag) payload.Tag = message.tag;
  if (message.tag === 'auth.otp') {
    payload.TrackLinks = 'None';
    payload.TrackOpens = false;
  }
  if (message.headers && Object.keys(message.headers).length > 0) {
    payload.Headers = Object.entries(message.headers)
      .map(([Name, Value]) => ({ Name, Value: String(Value) }));
  }
  if (message.messageStream) payload.MessageStream = message.messageStream;
  if (Array.isArray(message.attachments) && message.attachments.length > 0) {
    payload.Attachments = message.attachments.map((attachment) => ({
      Name: attachment.filename,
      Content: attachment.content,
      ContentType: attachment.contentType,
      ...(attachment.contentId ? { ContentID: `cid:${attachment.contentId}` } : {}),
    }));
  }
  return payload;
}

/** @param {boolean|undefined} flag @returns {'pass'|'fail'|'unknown'} */
function passFail(flag) {
  if (flag === true) return 'pass';
  if (flag === false) return 'fail';
  return 'unknown';
}

/**
 * @param {{ env?: Record<string, string|undefined>,
 *           fetchImpl?: typeof fetch }} deps
 */
function createPostmarkProvider({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const serverToken = env.EMAIL_PROVIDER_API_KEY;
  if (!serverToken) throw new Error('postmark email provider requires EMAIL_PROVIDER_API_KEY');

  /**
   * A thrown fetch error propagates — the core treats throws as
   * non-retryable (acceptance is ambiguous).
   * @param {object} message EmailMessage @returns {Promise<object>} EmailSendResult
   */
  async function send(message) {
    const response = await fetchImpl(`${API_BASE}/email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-Postmark-Server-Token': serverToken,
      },
      body: JSON.stringify(toPostmarkPayload(message)),
    });

    const providerStatus = response.status;
    let body = null;
    try {
      body = await response.json();
    } catch {
      // Non-JSON body (e.g. a 5xx from a proxy); mapped below by status.
    }

    // Postmark contractually returns 200, but an intermediary 202/204 still
    // means the request left our hands — mapping any 2xx to 'failed' is the
    // one direction that produces a false-failure audit row and a duplicate
    // admin resend.
    if (providerStatus >= 200 && providerStatus <= 299) {
      return {
        providerMessageId: body?.MessageID || null,
        status: 'sent',
        providerStatus,
      };
    }

    const parts = [body?.ErrorCode, body?.Message].filter((v) => v != null && v !== '');
    const detail = parts.length > 0 ? parts.join(': ') : `postmark responded ${providerStatus}`;
    const result = { providerMessageId: null, status: 'failed', providerStatus, error: detail };
    if (providerStatus === 429) {
      const retryAfterMs = retryAfterMsFrom(response.headers?.get?.('retry-after'));
      if (retryAfterMs !== undefined) result.retryAfterMs = retryAfterMs;
    }
    return result;
  }

  /**
   * The provider-limit check the core runs on resolved messages before it
   * takes any claim: the final serialized payload must fit one request.
   * @param {object[]} messages resolved EmailMessages
   * @returns {{ ok: boolean, error?: string }}
   */
  function checkBatch(messages) {
    if (messages.length > BATCH_MAX_MESSAGES) {
      return { ok: false, error: `Postmark accepts at most ${BATCH_MAX_MESSAGES} messages per batch.` };
    }
    const bytes = Buffer.byteLength(JSON.stringify(messages.map(toPostmarkPayload)), 'utf8');
    if (bytes > BATCH_MAX_BYTES) {
      return { ok: false, error: 'The batch is larger than the 50 MB Postmark accepts in one request.' };
    }
    return { ok: true };
  }

  /**
   * One POST /email/batch for every message given (issue #201). Postmark
   * answers in request order, and an HTTP 200 can hold failed entries:
   * ErrorCode 0 is accepted, any other code is a final rejection of that
   * entry with no retry hint. A whole-request failure maps onto every entry
   * with the HTTP status, so the core's retry rule applies to the set.
   * A 2xx body that is not a list, or is short, leaves the missing entries
   * uncertain; HTTP status alone never marks the batch sent. A thrown fetch
   * error propagates: the core treats it as uncertain.
   *
   * @param {object[]} messages resolved EmailMessages
   * @returns {Promise<object[]>} one EmailSendResult per message, in order
   */
  async function sendBatch(messages) {
    const response = await fetchImpl(`${API_BASE}/email/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-Postmark-Server-Token': serverToken,
      },
      body: JSON.stringify(messages.map(toPostmarkPayload)),
    });
    const providerStatus = response.status;
    let body = null;
    try {
      body = await response.json();
    } catch {
      // Non-JSON body; mapped below by status.
    }

    if (providerStatus < 200 || providerStatus > 299) {
      const parts = [body?.ErrorCode, body?.Message].filter((v) => v != null && v !== '');
      const detail = parts.length > 0 ? parts.join(': ') : `postmark responded ${providerStatus}`;
      const retryAfterMs = providerStatus === 429
        ? retryAfterMsFrom(response.headers?.get?.('retry-after'))
        : undefined;
      return messages.map(() => ({
        providerMessageId: null,
        status: 'failed',
        providerStatus,
        error: detail,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      }));
    }

    const entries = Array.isArray(body) ? body : [];
    return messages.map((_, index) => {
      const entry = entries[index];
      if (!entry || typeof entry !== 'object' || typeof entry.ErrorCode !== 'number') {
        return {
          providerMessageId: null,
          status: 'failed',
          uncertain: true,
          providerStatus,
          error: 'Postmark returned no result for this message; acceptance is unknown.',
        };
      }
      if (entry.ErrorCode === 0) {
        return { providerMessageId: entry.MessageID || null, status: 'sent', providerStatus };
      }
      return {
        providerMessageId: null,
        status: 'failed',
        providerStatus,
        error: [entry.ErrorCode, entry.Message].filter((v) => v != null && v !== '').join(': '),
      };
    });
  }

  /**
   * Read one message stream with the server token (issue #490). Answers
   * the fields the announcement preflight checks, or `found: false`.
   * @param {string} streamId
   * @returns {Promise<{ found: boolean, id?: string, type?: string|null,
   *   archived?: boolean, unsubscribeHandling?: string|null, status?: number }>}
   */
  async function getMessageStream(streamId) {
    const response = await fetchImpl(`${API_BASE}/message-streams/${encodeURIComponent(streamId)}`, {
      method: 'GET',
      headers: { 'Accept': 'application/json', 'X-Postmark-Server-Token': serverToken },
    });
    if (response.status !== 200) return { found: false, status: response.status };
    let body = null;
    try {
      body = await response.json();
    } catch {
      return { found: false, status: response.status };
    }
    const handling = body?.SubscriptionManagementConfiguration?.UnsubscribeHandlingType;
    return {
      found: true,
      id: typeof body?.ID === 'string' ? body.ID : streamId,
      type: typeof body?.MessageStreamType === 'string' ? body.MessageStreamType : null,
      archived: body?.ArchivedAt != null,
      unsubscribeHandling: typeof handling === 'string' ? handling : null,
    };
  }

  /**
   * What Postmark counted for this server since a date, on every stream: the
   * numbers it holds against its limits (issue #671).
   * @param {{ fromDate: string }} args YYYY-MM-DD, inclusive
   * @returns {Promise<{ sent: number, bounced: number, complaints: number }>} throws when the answer is unclear
   */
  async function getDeliveryCounts({ fromDate }) {
    const response = await fetchImpl(`${API_BASE}/stats/outbound?${new URLSearchParams({ fromdate: fromDate })}`, {
      method: 'GET',
      headers: { 'Accept': 'application/json', 'X-Postmark-Server-Token': serverToken },
      signal: AbortSignal.timeout(5000),
    });
    const body = response.status === 200 ? await response.json() : null;
    const counts = { sent: body?.Sent, bounced: body?.Bounced, complaints: body?.SpamComplaints };
    if (!Object.values(counts).every(Number.isInteger)) throw new Error(`postmark stats answered ${response.status}`);
    return counts;
  }

  /**
   * Take one address off a stream's suppression list (#2323). Postmark keeps
   * this list itself, and refuses every message to an address on it. A spam
   * complaint is never taken off: the list is read first, and Postmark's
   * answer to the delete does not name the reason.
   * `askedAt` is when the person asked for the emails. An opt-out after that
   * is their latest word, so it stays, and `at` is its time.
   * @param {string} streamId @param {string} email @param {{ askedAt?: number }} [options]
   * @returns {Promise<{ outcome: 'removed'|'none'|'refused'|'newer', at?: number }>} throws when the answer is unclear
   */
  async function removeSuppression(streamId, email, { askedAt = Infinity } = {}) {
    const list = `${API_BASE}/message-streams/${encodeURIComponent(streamId)}/suppressions`;
    const headers = { 'Accept': 'application/json', 'Content-Type': 'application/json', 'X-Postmark-Server-Token': serverToken };
    const ask = async (url, init) => {
      // A person waits for this answer on a page.
      const response = await fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(5000) });
      const rows = response.status === 200 ? (await response.json())?.Suppressions : null;
      if (!Array.isArray(rows)) throw new Error(`postmark suppressions answered ${response.status}`);
      return rows.filter((row) => String(row?.EmailAddress).toLowerCase() === email.toLowerCase());
    };
    const found = await ask(`${list}/dump?${new URLSearchParams({ EmailAddress: email })}`, { method: 'GET' });
    if (found.length === 0) return { outcome: 'none' };
    if (found.some((row) => row.SuppressionReason === 'SpamComplaint')) return { outcome: 'refused' };
    if (askedAt !== Infinity) {
      const at = Math.max(...found.map((row) => Date.parse(row.CreatedAt)));
      if (Number.isNaN(at)) throw new Error('postmark suppressions gave no time');
      if (at > askedAt) return { outcome: 'newer', at };
    }
    const [result] = await ask(`${list}/delete`, { method: 'POST', body: JSON.stringify({ Suppressions: [{ EmailAddress: email }] }) });
    if (!result) throw new Error('postmark suppressions gave no result for the address');
    return { outcome: result.Status === 'Deleted' ? 'removed' : 'refused' };
  }

  /**
   * Decode Authorization: Basic and constant-time-compare user:pass against
   * EMAIL_WEBHOOK_BASIC_AUTH; false when either side is absent (ADR 0001, decision 6).
   * @param {Buffer|string} rawBody @param {Record<string,string>} headers
   */
  function verifyDeliveryWebhook(rawBody, headers) {
    const expected = env.EMAIL_WEBHOOK_BASIC_AUTH;
    const auth = header(headers, 'authorization');
    if (!expected || typeof auth !== 'string') return false;
    const match = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(auth.trim());
    if (!match) return false;
    let decoded;
    try {
      decoded = Buffer.from(match[1], 'base64').toString('utf8');
    } catch {
      return false;
    }
    return safeEqual(decoded, expected);
  }

  /**
   * Postmark posts ONE JSON object per delivery. Returns a one-element
   * DeliveryEvent array, or null when unrecognized.
   * @param {unknown} body @returns {object[]|null}
   */
  function parseDeliveryEvent(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const record = /** @type {Record<string, any>} */ (body);
    const providerMessageId = record.MessageID;
    // A manual suppression or reactivation has no message, so nothing here can
    // record it, and Postmark already keeps its own suppression list.
    if (record.RecordType === 'SubscriptionChange' && providerMessageId === null) return [];
    if (typeof providerMessageId !== 'string' || !providerMessageId) return null;
    // Postmark's own test of the address, which must answer 200.
    if (providerMessageId === TEST_MESSAGE_ID) return [];

    let event = null;
    switch (record.RecordType) {
      case 'Delivery':
        event = {
          type: 'delivered',
          recipient: record.Recipient,
          occurredAt: record.DeliveredAt,
        };
        break;
      case 'Bounce':
        if (REPLY_TYPES.has(record.Type)) return [];
        event = {
          type: 'bounced',
          recipient: record.Email,
          occurredAt: record.BouncedAt,
          reason: record.Description || record.Name || undefined,
        };
        break;
      case 'SpamComplaint':
        event = {
          type: 'complained',
          recipient: record.Email,
          occurredAt: record.BouncedAt,
          reason: record.Description || record.Name || undefined,
        };
        break;
      case 'SubscriptionChange':
        // A resubscribe (SuppressSending false) is a recognized record with
        // nothing to patch: an empty list answers 200, so the broadcast
        // stream's webhook can carry SubscriptionChange (issue #490).
        if (record.SuppressSending === false) return [];
        if (record.SuppressSending !== true) return null;
        event = {
          type: 'suppressed',
          recipient: record.Recipient,
          occurredAt: record.ChangedAt,
          reason: record.SuppressionReason || undefined,
        };
        break;
      default:
        return null;
    }

    if (typeof event.recipient !== 'string' || !event.recipient) return null;
    const out = {
      providerMessageId,
      type: event.type,
      recipient: event.recipient,
      // DeliveryEvent requires an ISO occurredAt; a payload missing its
      // timestamp gets ingest time rather than a contract-violating ''.
      occurredAt: typeof event.occurredAt === 'string' && event.occurredAt
        ? event.occurredAt
        : new Date().toISOString(),
    };
    if (typeof event.reason === 'string') out.reason = event.reason;
    return [out];
  }

  /**
   * One email that arrived at the site's own address, from Postmark's inbound
   * webhook. Null when the payload is not one.
   * @param {any} body
   */
  function parseInboundMessage(body) {
    const { MessageID: id, OriginalRecipient: to, FromFull: from } = body || {};
    if (typeof id !== 'string' || !id || typeof to !== 'string' || typeof from?.Email !== 'string') return null;
    const text = (value) => (typeof value === 'string' ? value : '');
    return {
      id,
      to: to.trim().toLowerCase(),
      from: { email: from.Email.trim(), name: text(from.Name) },
      replyTo: text(body.ReplyTo),
      subject: text(body.Subject),
      text: text(body.TextBody),
      html: text(body.HtmlBody),
      headers: (Array.isArray(body.Headers) ? body.Headers : [])
        .map((entry) => ({ name: text(entry?.Name).toLowerCase(), value: text(entry?.Value).trim() })),
      files: (Array.isArray(body.Attachments) ? body.Attachments : [])
        .filter((file) => text(file?.Content))
        .map((file) => ({
          filename: text(file.Name), contentType: text(file.ContentType), content: file.Content.replace(/\s/g, ''),
          contentId: text(file.ContentID).replace(/^<|>$/g, '').replace(/^cid:/i, ''),
        })),
    };
  }

  /**
   * The mail to this site that Postmark holds and did not deliver to the site:
   * `failed` after its last retry, `blocked` for a very high spam score.
   * @returns {Promise<Array<{ id: string, status: string }>>} throws when the answer is unclear
   */
  async function listUndeliveredInbound() {
    const found = [];
    for (const status of ['failed', 'blocked']) {
      let more = true;
      // Postmark answers at most 500 rows, and none after the first 10,000.
      for (let offset = 0; more && offset < 10_000; offset += 500) {
        const response = await fetchImpl(`${API_BASE}/messages/inbound?${new URLSearchParams({ count: '500', offset: String(offset), status })}`, {
          method: 'GET',
          headers: { 'Accept': 'application/json', 'X-Postmark-Server-Token': serverToken },
          signal: AbortSignal.timeout(10_000),
        });
        const rows = response.status === 200 ? (await response.json())?.InboundMessages : null;
        if (!Array.isArray(rows)) throw new Error(`postmark inbound messages answered ${response.status}`);
        found.push(...rows.map((row) => ({ id: String(row.MessageID), status })));
        more = rows.length === 500;
      }
    }
    return found;
  }

  /**
   * Postmark's domains API needs the ACCOUNT token, which the deploy-time env
   * set does not include — without EMAIL_ACCOUNT_API_KEY this reports
   * unknown rather than guessing.
   * @param {string} domain @returns {Promise<object>} SenderDomainStatus
   */
  async function verifySenderDomain(domain) {
    const accountToken = env.EMAIL_ACCOUNT_API_KEY;
    if (!accountToken) {
      return {
        domain,
        verified: false,
        spf: 'unknown',
        dkim: 'unknown',
        returnPath: 'unknown',
        detail: 'EMAIL_ACCOUNT_API_KEY not configured',
      };
    }

    const headersForAccount = {
      'Accept': 'application/json',
      'X-Postmark-Account-Token': accountToken,
    };
    const listResponse = await fetchImpl(`${API_BASE}/domains?count=500&offset=0`, {
      method: 'GET',
      headers: headersForAccount,
    });
    if (listResponse.status !== 200) {
      return {
        domain,
        verified: false,
        spf: 'unknown',
        dkim: 'unknown',
        returnPath: 'unknown',
        detail: `postmark domains list responded ${listResponse.status}`,
      };
    }
    const list = await listResponse.json();
    const entry = (Array.isArray(list?.Domains) ? list.Domains : [])
      .find((d) => typeof d?.Name === 'string' && d.Name.toLowerCase() === domain.toLowerCase());
    if (!entry) {
      return {
        domain,
        verified: false,
        spf: 'unknown',
        dkim: 'unknown',
        returnPath: 'unknown',
        detail: `domain not found in postmark account`,
      };
    }

    const detailResponse = await fetchImpl(`${API_BASE}/domains/${entry.ID}`, {
      method: 'GET',
      headers: headersForAccount,
    });
    if (detailResponse.status !== 200) {
      return {
        domain,
        verified: false,
        spf: 'unknown',
        dkim: 'unknown',
        returnPath: 'unknown',
        detail: `postmark domain detail responded ${detailResponse.status}`,
      };
    }
    const detail = await detailResponse.json();
    // SPF is reported but NOT gated on: Postmark's current Domains API
    // deprecates SPFVerified, and their guidance no longer asks clients to
    // publish a separate SPF record — SPF is satisfied through the
    // Return-Path CNAME. The field is deprecated, not removed, so it stays
    // in the reported detail as informational; when it is absent, passFail
    // maps undefined to 'unknown' and nothing fails on it (issue #93).
    const spf = passFail(detail?.SPFVerified);
    const dkim = passFail(detail?.DKIMVerified);
    const returnPath = passFail(detail?.ReturnPathDomainVerified);
    return {
      domain,
      verified: dkim === 'pass' && returnPath === 'pass',
      spf,
      dkim,
      returnPath,
    };
  }

  return {
    name: 'postmark',
    send,
    sendBatch,
    checkBatch,
    batchLimits: { maxMessages: BATCH_MAX_MESSAGES, maxBytes: BATCH_MAX_BYTES },
    capabilities: { attachments: true, cc: true },
    attachmentLimits: { maxBytes: MAX_ATTACHMENT_BYTES },
    getMessageStream,
    getDeliveryCounts,
    removeSuppression,
    verifyDeliveryWebhook,
    parseDeliveryEvent,
    parseInboundMessage,
    listUndeliveredInbound,
    verifySenderDomain,
  };
}

module.exports = {
  createPostmarkProvider,
  internals: { toPostmarkPayload, formatAddress, passFail, API_BASE, BATCH_MAX_MESSAGES, BATCH_MAX_BYTES, MAX_ATTACHMENT_BYTES },
};

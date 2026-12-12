'use strict';

/**
 * Generic webhook adapter (ADR 0001, decision 6): signed JSON POST to an
 * operator-configured URL. This is the only expression of the operator's
 * private relay anywhere in the repo — no hostname, no service name, no
 * identifying comment.
 *
 * Auth on both directions is the same shape: Bearer secret plus
 * `X-Signature: sha256=<hmac-sha256>` over the exact raw body, keyed by
 * EMAIL_WEBHOOK_SECRET. No retries here — the core owns retry policy and
 * treats a throw as non-retryable.
 */

const crypto = require('node:crypto');
const { safeEqual, header, retryAfterMsFrom } = require('./httpHelpers.cjs');


/** @param {string} secret @param {string|Buffer} rawBody @returns {string} hex */
function signBody(secret, rawBody) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

const EVENT_TYPES = new Set(['delivered', 'bounced', 'complained', 'suppressed']);

/** DeliveryEvent shape check (ADR 0001, decision 6). @param {any} entry */
function isDeliveryEvent(entry) {
  return Boolean(
    entry && typeof entry === 'object' &&
    typeof entry.providerMessageId === 'string' && entry.providerMessageId &&
    EVENT_TYPES.has(entry.type) &&
    typeof entry.recipient === 'string' && entry.recipient &&
    typeof entry.occurredAt === 'string' && entry.occurredAt
  );
}

/** @param {any} entry @returns {object} DeliveryEvent */
function toDeliveryEvent(entry) {
  const event = {
    providerMessageId: entry.providerMessageId,
    type: entry.type,
    recipient: entry.recipient,
    occurredAt: entry.occurredAt,
  };
  if (typeof entry.reason === 'string') event.reason = entry.reason;
  return event;
}

/**
 * @param {{ env?: Record<string, string|undefined>,
 *           fetchImpl?: typeof fetch }} deps
 */
function createWebhookProvider({ env = process.env, fetchImpl = globalThis.fetch, log = console } = {}) {
  const url = env.EMAIL_WEBHOOK_URL;
  const secret = env.EMAIL_WEBHOOK_SECRET;
  if (!url) throw new Error('webhook email provider requires EMAIL_WEBHOOK_URL');
  if (!secret) throw new Error('webhook email provider requires EMAIL_WEBHOOK_SECRET');

  /**
   * A thrown fetch error propagates — the core treats throws as
   * non-retryable (acceptance is ambiguous).
   * @param {object} message EmailMessage @returns {Promise<object>} EmailSendResult
   */
  async function send(message) {
    const rawBody = JSON.stringify(message);
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${secret}`,
        'X-Signature': `sha256=${signBody(secret, rawBody)}`,
      },
      body: rawBody,
    });

    const providerStatus = response.status;
    if (providerStatus >= 200 && providerStatus <= 299) {
      let id = null;
      try {
        const body = await response.json();
        if (typeof body?.id === 'string' && body.id) id = body.id;
      } catch {
        // 2xx with a non-JSON body: accepted, but no id to record.
      }
      if (id === null) {
        // Accepted but untrackable: delivery-event ingest matches rows by
        // providerMessageId, so a relay that never returns an id silently
        // disables delivery tracking. Say so once per send.
        log.warn('email webhook relay returned 2xx without an id; delivery events cannot be matched');
      }
      return { providerMessageId: id, status: 'sent', providerStatus };
    }

    let error = `webhook relay responded ${providerStatus}`;
    try {
      const text = await response.text();
      if (text) error = `${error}: ${text.slice(0, 500)}`;
    } catch {
      // Body unreadable; keep the status-only error.
    }
    const result = { providerMessageId: null, status: 'failed', providerStatus, error };
    if (providerStatus === 429) {
      const retryAfterMs = retryAfterMsFrom(response.headers?.get?.('retry-after'));
      if (retryAfterMs !== undefined) result.retryAfterMs = retryAfterMs;
    }
    return result;
  }

  /**
   * Inbound requests must carry the same Bearer-plus-HMAC pair this adapter
   * sends outbound: constant-time-compare Authorization: Bearer <secret>
   * AND the X-Signature hmac over the raw body (ADR 0001, decision 6). Both checks
   * must pass; there is no signature-only acceptance.
   * @param {Buffer|string} rawBody @param {Record<string,string>} headers
   */
  function verifyDeliveryWebhook(rawBody, headers) {
    const authorization = header(headers, 'authorization');
    if (typeof authorization !== 'string' || !safeEqual(authorization, `Bearer ${secret}`)) {
      return false;
    }
    const provided = header(headers, 'x-signature');
    if (typeof provided !== 'string' || rawBody == null) return false;
    return safeEqual(provided, `sha256=${signBody(secret, rawBody)}`);
  }

  /**
   * Accept an array (or single object) of DeliveryEvent-shaped JSON; filter
   * invalid entries; null for unrecognized payloads.
   * @param {unknown} body @returns {object[]|null}
   */
  function parseDeliveryEvent(body) {
    if (Array.isArray(body)) {
      return body.filter(isDeliveryEvent).map(toDeliveryEvent);
    }
    if (isDeliveryEvent(body)) return [toDeliveryEvent(body)];
    return null;
  }

  // No `capabilities`: whether the operator's relay can deliver an
  // attachment or a copy address is not known here, so the email core
  // refuses a message with either one rather than let the relay drop it.
  return { name: 'webhook', send, verifyDeliveryWebhook, parseDeliveryEvent };
}

module.exports = { createWebhookProvider };

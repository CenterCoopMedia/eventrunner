'use strict';

/**
 * OperatorNotifier core (ADR 0001, decision 6). Replaces every direct alert/telegram
 * call site: product code never learns which sink is configured.
 *
 * Core responsibilities live here, not in sinks:
 *   - sink selection from EVENT_OPERATOR_NOTIFIER ('webhook'|'email'|'none')
 *   - title prefixed with config/event.shortName
 *   - 5-minute in-memory dedupe window keyed by dedupeKey (per container,
 *     matching the existing errorAlertRateLimit Map semantics)
 *   - never throws — alerting is not the operation the caller was performing
 */

const { createHash } = require('node:crypto');
const { createWebhookSink } = require('./sinks/webhook.cjs');
const { createEmailSink } = require('./sinks/email.cjs');
const { eventPageUrl } = require('../core/config.cjs');
const { buildSubmissionAlert } = require('shared/operatorAlert');

const DEDUPE_WINDOW_MS = 5 * 60 * 1000;
const SINK_NAMES = new Set(['webhook', 'email', 'none']);
const CLIENT_KINDS = new Set(['ticket-order', 'approval-required', 'stripe-connection-open', 'stripe-connection-waiting', 'reminders-paused']);

/** dedupeKey -> last-attempt ms; per container, pruned on every check. */
const dedupeSeen = new Map();

/**
 * True when the key was attempted within the window; records this attempt
 * otherwise. Stale entries are pruned so the Map cannot grow unbounded.
 * @param {string} key @param {number} nowMs
 */
function isDuplicate(key, nowMs) {
  for (const [seenKey, seenAt] of dedupeSeen) {
    if (nowMs - seenAt >= DEDUPE_WINDOW_MS) dedupeSeen.delete(seenKey);
  }
  if (dedupeSeen.has(key)) return true;
  dedupeSeen.set(key, nowMs);
  return false;
}

/** Test hook: drop the per-container dedupe state. */
function resetDedupeForTest() {
  dedupeSeen.clear();
}

/**
 * @param {{
 *   env?: Record<string, string|undefined>,
 *   getConfig: () => Promise<object>,
 *   sendEmail?: (message: object) => Promise<object>,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 *   log?: Pick<Console, 'warn'>,
 * }} deps
 * @returns {{ name: 'webhook'|'email'|'none',
 *   notify: (event: object) => Promise<{ delivered: boolean, sink: string, error?: string }> }}
 */
function createOperatorNotifier({
  env = process.env,
  getConfig,
  sendEmail,
  fetchImpl,
  now = Date.now,
  log = console,
}) {
  // The notifier is the operator's error channel: a typo'd sink value that
  // silently became 'none' would be invisible exactly when it matters.
  const raw = typeof env.EVENT_OPERATOR_NOTIFIER === 'string' ? env.EVENT_OPERATOR_NOTIFIER.trim() : '';
  const name = SINK_NAMES.has(raw) ? raw : 'none';
  if (raw && !SINK_NAMES.has(raw)) {
    log.warn(`EVENT_OPERATOR_NOTIFIER "${raw}" is not one of webhook|email|none; operator alerts are disabled`);
  }

  /**
   * @param {object} event OperatorEvent (ADR 0001, decision 6): { kind, title, summary,
   *   fields?, url?, dedupeKey?, errorId? }. `told` tracks completed
   *   deliveries for reminder pauses across scheduler runs. `owner` holds the
   *   plain words for the Owners of the site: { title, paragraphs, path,
   *   linkText }. The operator's copy and the webhook never carry it.
   * @returns {Promise<{ delivered: boolean, sink: string, error?: string, told?: string[] }>}
   */
  async function notify({ told, owner, ...event } = {}) {
    const pause = event.kind === 'reminders-paused';
    if (name === 'none' && !pause) return { delivered: false, sink: 'none' };

    try {
      const nowMs = now();
      if (event?.dedupeKey && isDuplicate(event.dedupeKey, nowMs)) {
        return { delivered: false, sink: name, error: 'suppressed-duplicate' };
      }

      const config = await getConfig();
      const shortName = config?.event?.shortName;
      const title = shortName ? `[${shortName}] ${event.title}` : event.title;

      const payload = {
        ...event,
        title,
        deployment: env.EVENT_SLUG || null,
        projectId: env.EVENT_FIREBASE_PROJECT_ID || null,
        timestamp: new Date(nowMs).toISOString(),
      };

      const deliverWebhook = () => createWebhookSink({ env, fetchImpl }).deliver(payload);
      if (name === 'webhook' && !pause) return await deliverWebhook();
      const sink = createEmailSink({ sendEmail });
      const { operatorEmail } = config?.providers?.notifier || {};
      const normalize = (list) => (Array.isArray(list) ? list : [])
        .filter((email) => typeof email === 'string').map((email) => email.trim().toLowerCase()).filter(Boolean);
      const support = new Set(normalize(config?.bootstrap?.supportAdminEmails));
      const ownerEmails = normalize(config?.bootstrap?.adminEmails).filter((email) => !support.has(email));
      const operators = name === 'email' ? normalize([operatorEmail]) : [];
      const recipients = [...new Set([...operators, ...(CLIENT_KINDS.has(event.kind) ? ownerEmails : [])])];
      const ownerTitle = owner?.title || event.title;
      const ownerMail = {
        title: event.title,
        summary: event.summary,
        owner,
        url: owner ? eventPageUrl(config, owner.path, env) : event.url || eventPageUrl(config, '/admin', env),
        eventName: config?.event?.name || shortName,
        postalAddressHtml: config?.event?.legal?.postalAddressHtml,
        subject: shortName ? `${shortName}: ${ownerTitle}` : ownerTitle,
      };
      // An Owner who is also the operator gets the operator's copy only.
      const mailTo = (email) => sink.deliver(payload, { operatorEmail: email, ...(operators.includes(email) ? {} : { ownerMail }) });
      if (pause) {
        const delivered = new Set(told);
        const deliveries = recipients.map((email) => [
          createHash('sha256').update(email).digest('hex'),
          () => mailTo(email),
        ]);
        if (name === 'webhook') deliveries.push(['webhook', async () => {
          try {
            return await deliverWebhook();
          } catch (err) {
            log.warn('operator webhook setup failed', err);
            return { delivered: false };
          }
        }]);
        await Promise.all(deliveries.map(async ([key, deliver]) => {
          if (!delivered.has(key) && (await deliver()).delivered) delivered.add(key);
        }));
        return { delivered: deliveries.every(([key]) => delivered.has(key)), sink: name, told: [...delivered] };
      }
      if (!recipients.length) return await sink.deliver(payload);
      const outcomes = await Promise.all(recipients.map(mailTo));
      return { delivered: outcomes.every((result) => result.delivered), sink: name,
        ...(outcomes.some((result) => !result.delivered) ? { error: 'email send failed' } : {}) };
    } catch (err) {
      // A notifier failure is logged and swallowed (ADR 0001, decision 6).
      log.warn('operator notify failed', err);
      return { delivered: false, sink: name, error: String(err?.message || err) };
    }
  }

  return { name, notify };
}

function createSubmissionNotifier({ getConfig, sendEmail, env = process.env, log = console, ...deps }) {
  const notifier = createOperatorNotifier({ getConfig, sendEmail, env, log, ...deps });
  if (notifier.name === 'none') return null;
  return async ({ kind, id, page, screenshotCount }) => {
    try {
      const config = await getConfig();
      const target = kind === 'feedback' ? '/admin/feedback' : '/admin/change-requests';
      const address = eventPageUrl(config, target, env);
      const alert = buildSubmissionAlert({
        kind, id, page, screenshotCount,
        site: config?.tierA?.projectId || config?.tierA?.slug,
        link: address ? `${address}?request=${encodeURIComponent(id)}` : null,
        allowLoopback: env.FUNCTIONS_EMULATOR === 'true',
      });
      if (!alert) {
        log.warn('The submission alert is missing a valid site address or record ID.');
        return;
      }
      const result = await notifier.notify(alert);
      if (!result.delivered && result.error !== 'suppressed-duplicate') {
        log.warn('The submission alert could not be delivered.', { kind, id, sink: result.sink });
      }
    } catch {
      log.warn('The submission alert could not be delivered.');
    }
  };
}

module.exports = {
  createOperatorNotifier,
  createSubmissionNotifier,
  internals: { CLIENT_KINDS, resetDedupeForTest, DEDUPE_WINDOW_MS, isDuplicate },
};

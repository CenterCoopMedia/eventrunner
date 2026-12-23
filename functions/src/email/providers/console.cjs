'use strict';

/**
 * Console adapter (ADR 0001, decision 6): writes the rendered message to console.log
 * and reports success. Default under the emulator; the factory REFUSES to
 * load in production unless explicitly selected, so a misconfigured
 * deployment cannot silently swallow client mail.
 *
 * No verifyDeliveryWebhook — with this adapter active the delivery-ingest
 * endpoint refuses every request (ADR 0001, decision 6).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');

/**
 * @param {{ env?: Record<string, string|undefined>,
 *           log?: Pick<Console, 'log'>,
 *           appendFileSync?: typeof fs.appendFileSync }} deps
 * @returns {{ name: 'console', send: (message: object) => Promise<object>,
 *   sendBatch: (messages: object[]) => Promise<object[]> }}
 */
function createConsoleProvider({
  env = process.env,
  log = console,
  appendFileSync = fs.appendFileSync,
} = {}) {
  if (env.FUNCTIONS_EMULATOR !== 'true' && (env.EVENT_EMAIL_PROVIDER || '').trim() !== 'console') {
    throw new Error(
      'console email provider refuses to load outside the emulator unless ' +
      'EVENT_EMAIL_PROVIDER=console is set explicitly'
    );
  }

  // Test-observability sink (e2e only, opt-in). The e2e suite needs to read
  // the OTP codes and invite tokens that exist nowhere else server-side (one
  // is a scrypt hash, the other a SHA-256 digest), and scraping them back out
  // of the emulator's stdout proved unreliable: under `emulators:exec`
  // firebase-tools re-prints every captured line with a "> " prefix that is
  // ANSI-colorized whenever it thinks the terminal supports color (it does in
  // GitHub Actions), which interleaves escape sequences into the middle of the
  // pretty-printed JSON blob below and makes it unparseable. Writing one
  // self-delimiting JSON line per message straight to a file removes that
  // whole channel from the test path. Strictly gated on E2E_MAIL_FILE, which
  // only scripts/dev/run-e2e.sh ever sets.
  //
  // The stdout log omits the message body unless this is the local emulator
  // and that file is unset. When storeRendered is false, that log also omits
  // the subject, because a sign-in or invite subject can hold the same secret.
  // login-smoke still reads the emulator log.
  const mailFile = typeof env.E2E_MAIL_FILE === 'string' ? env.E2E_MAIL_FILE.trim() : '';

  // Mail to this domain is refused while the e2e suite captures mail, so a
  // browser test can prove what a failed email shows.
  const REFUSED_DOMAIN = '@refused.example.test';

  /** @param {object} message EmailMessage @returns {Promise<object>} EmailSendResult */
  async function send(message) {
    if (mailFile && String(message.to?.email ?? message.to).endsWith(REFUSED_DOMAIN)) {
      return { providerMessageId: null, status: 'failed', providerStatus: 422, error: 'The test mail provider refuses this domain.' };
    }
    const captured = {
      to: message.to,
      from: message.from,
      replyTo: message.replyTo,
      subject: message.subject,
      tag: message.tag,
      text: message.text,
      html: message.html,
      // Headers and stream reach the captured file so a test can read the
      // List-Unsubscribe pair an announcement carries.
      ...(message.headers && Object.keys(message.headers).length > 0 ? { headers: message.headers } : {}),
      ...(message.messageStream ? { messageStream: message.messageStream } : {}),
      // A copy address and each attachment, content included, so a test can
      // read the invoice PDF a send carried (#208, part 4).
      ...(message.cc ? { cc: message.cc } : {}),
      ...(Array.isArray(message.attachments) && message.attachments.length > 0 ? { attachments: message.attachments } : {}),
    };
    // The log names each file and its size, never its content.
    const attachmentNames = (captured.attachments ?? []).map((attachment) => ({
      filename: attachment.filename,
      contentType: attachment.contentType,
      bytes: typeof attachment.content === 'string' ? Buffer.from(attachment.content, 'base64').length : 0,
    }));
    // Local smoke reads the body from the emulator log. Everywhere else the
    // body stays out of stdout. A bearer-secret template can put the secret
    // in the subject too, and the audit row already drops that subject when
    // storeRendered is false, so the log drops it on the same sends.
    const logBody = env.FUNCTIONS_EMULATOR === 'true' && !mailFile;
    const { attachments: _content, ...withoutContent } = captured;
    const files = attachmentNames.length > 0 ? { attachments: attachmentNames } : {};
    const logged = logBody
      ? { ...withoutContent, ...files }
      : {
          to: captured.to,
          ...(captured.cc ? { cc: captured.cc } : {}),
          from: captured.from,
          replyTo: captured.replyTo,
          ...(message.storeRendered === false ? {} : { subject: captured.subject }),
          tag: captured.tag,
          ...files,
        };
    log.log('[email:console]', JSON.stringify(logged, null, 2));
    if (mailFile) {
      // Synchronous + append-only + one line per message: no buffering to be
      // lost if the emulator is killed mid-run, and a reader polling by byte
      // offset can never observe a torn record (a single write() of a line
      // under the pipe-buffer size is atomic for O_APPEND).
      appendFileSync(mailFile, `${JSON.stringify(captured)}\n`);
    }
    return {
      providerMessageId: `console-${crypto.randomUUID()}`,
      status: 'sent',
      providerStatus: 200,
    };
  }

  /**
   * The console equivalent of the Postmark batch endpoint (issue #201): one
   * result per message, in order, each logged and captured exactly as
   * send() would. No HTTP is involved, so this loop is not a loop of
   * provider requests.
   * @param {object[]} messages @returns {Promise<object[]>}
   */
  async function sendBatch(messages) {
    log.log('[email:console] batch of', messages.length);
    const results = [];
    for (const message of messages) results.push(await send(message));
    return results;
  }

  // The console provider carries attachments and a copy address into the
  // captured mail, so tests and local runs exercise the invoice email.
  return {
    name: 'console',
    send,
    sendBatch,
    batchLimits: { maxMessages: 500 },
    capabilities: { attachments: true, cc: true },
  };
}

module.exports = { createConsoleProvider };

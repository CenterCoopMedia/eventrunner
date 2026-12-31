'use strict';

/**
 * The console's mail. Every function that sends mail takes a `mailer`
 * with this interface, so tests pass a fake and make no network call:
 *
 *   mailer.sendInvite({ to, organizationName, inviterEmail, role, link, expiresInDays })
 *   mailer.sendSignupLink({ to, organizationName, link, expiresInDays })
 *   mailer.sendStatusChange({ to, organizationName, eventName, status, link, note })
 *     to a client Owner, when the status of a request changes (ADR 0007)
 *     `status` can also be 'build-reconnect' when setup needs an Owner
 *   mailer.sendOperatorNotice({ to, organizationName, eventName, link, kind, problem })
 *     to the hosting team. Build alerts carry the record, step, attempt and run
 *   mailer.sendReportReceived({ to, category, url, description, reference })
 *     to the person who sent a problem report, when it arrives
 *   mailer.sendReportOutcome({ to, outcome, category, url, description, duplicate, note })
 *     to the person who sent a problem report, when its issue closes
 *   mailer.sendAgreementCopy({ to, organizationName, eventName, title, version, body, sha256, typedName, legalName, signerTitle, acceptedAt, link })
 *     to the person who accepted the agreement, with a PDF of the text attached
 *
 * Each resolves to `{ messageId }`, the provider's acceptance ID, and
 * rejects when the provider refuses the message or answers without an ID.
 * `link` may be '' when the console address is not set; the
 * message then has no link.
 *
 * The real mailer is Postmark. Its server token is the console project's
 * own secret, CONSOLE_POSTMARK_TOKEN, never a client project's.
 */

const { hostName } = require('./hostName.cjs');
const { agreementPdf, formatAcceptedAt } = require('./agreementPdf.cjs');
const { retryHttp, transportError } = require('./retryHttp.cjs');
const { button, detailsTable, fineprint, heading, kicker, note, paragraph, wrapConsoleEmail } = require('./emailLayout.cjs');
const { renderOperatorMail } = require('shared/operatorAlert');

const POSTMARK_URL = 'https://api.postmarkapp.com/email';
const SUPPRESSIONS_URL = 'https://api.postmarkapp.com/message-streams/outbound/suppressions/dump';
const ROLE_WORDS = Object.freeze({ owner: 'Owner', editor: 'Editor' });

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** @returns {{ subject: string, text: string, html: string }} */
function inviteMessage({ organizationName, inviterEmail, role, link, expiresInDays }) {
  const roleWord = ROLE_WORDS[role] || 'Editor';
  const subject = `Join ${organizationName} on Event Runner`;
  const lines = [
    `${inviterEmail} invited you to join ${organizationName} as an ${roleWord}.`,
    'Open this link to accept the invite:',
    link,
    `The link works once and expires in ${expiresInDays} days.`,
    'If you did not expect this email, you can ignore it.',
  ];
  const text = `${lines[0]}\n\n${lines[1]}\n${lines[2]}\n\n${lines[3]}\n${lines[4]}\n`;
  const html = wrapConsoleEmail([
    heading(escapeHtml(subject)),
    paragraph(escapeHtml(lines[0])),
    button(escapeHtml(link), 'Accept the invite'),
    fineprint(`${escapeHtml(lines[3])}<br>${escapeHtml(lines[4])}`),
  ].join('\n'), { preheader: escapeHtml(lines[0]) });
  return { subject, text, html };
}

/**
 * What the client reads for each status (ADR 0007). The first
 * line is the status as the status page says it.
 */
const STATUS_WORDS = Object.freeze({
  approved: { subject: 'We started building your site', line: 'An Owner accepted the agreement, and we started building your site. We will email you when it is ready, or if it needs anything from you.' },
  ready: { subject: 'Your site is ready', line: 'Your site is ready.' },
  launched: { subject: 'Your site is open to the public', line: 'Your site is open to the public.' },
  withdrawn: { subject: 'Your request was withdrawn', line: 'An Owner withdrew your request. We will not build this site.' },
  declined: { subject: 'We cannot build this site', line: 'We cannot build this site. Read the note for the reason.' },
  'build-reconnect': { subject: 'Reconnect your ticket account', line: 'Open your request and select Reconnect to update your ticket account. If you use Eventbrite, check that you selected the correct event. Then select Retry to continue setup.' },
});

const breaks = (text) => escapeHtml(text).replace(/\n/g, '<br>');

/**
 * Text and branded HTML from paragraphs, with an optional link. A paragraph
 * may be `{ note }`, a note from the host: "Note from ...:" and the note in
 * the text, a quoted panel in the HTML. `context` is a small line above
 * the heading and, unless `contextInText` is false, the first text
 * paragraph. The heading is `title`.
 */
function compose(subject, paragraphs, link, linkText, { title = subject, context = '', contextInText = true } = {}) {
  const noteLabel = () => `Note from ${hostName()}`;
  const textParts = [...(context && contextInText ? [context] : []), ...paragraphs.map((p) => (typeof p === 'string' ? p : `${noteLabel()}:\n${p.note}`))];
  if (link) textParts.push(`${linkText}:\n${link}`);
  const first = paragraphs.find((p) => typeof p === 'string') || '';
  // A line that only repeats the heading ("Your site is ready.") is left out of the HTML.
  const body = paragraphs.filter((p, i) => !(i === 0 && p === `${title}.`));
  const html = wrapConsoleEmail([
    context ? kicker(escapeHtml(context)) : '',
    heading(escapeHtml(title)),
    ...body.map((p, i) => (typeof p === 'string'
      ? paragraph(breaks(p), i === body.length - 1 && !link)
      : note(escapeHtml(noteLabel()), breaks(p.note)))),
    link ? button(escapeHtml(link), escapeHtml(linkText)) : '',
  ].filter(Boolean).join('\n'), { preheader: escapeHtml(first) });
  return { subject, text: `${textParts.join('\n\n')}\n`, html };
}

/** @returns {{ subject: string, text: string, html: string }} */
function statusChangeMessage({ organizationName, eventName, status, link, note, adminLink }) {
  const words = STATUS_WORDS[status];
  if (!words) throw new TypeError(`statusChangeMessage: unknown status ${status}`);
  const paragraphs = [words.line];
  if (note) paragraphs.push({ note });
  const shape = { title: words.subject, context: `${organizationName}: ${eventName}` };
  if (adminLink) {
    paragraphs.push('Sign in to your admin panel with this email address. The setup checklist there shows what is left before you open the site to the public.');
    return compose(`${words.subject}: ${eventName}`, paragraphs, adminLink, 'Open your admin panel', shape);
  }
  return compose(`${words.subject}: ${eventName}`, paragraphs, link, 'Open your request', shape);
}

const BUILD_NOTICE_WORDS = Object.freeze({
  'build-waiting': ['BUILD_NEEDS_AGENT', 'Waiting for the web address',
    'The web address needs more time. Setup is paused. Open Deployments and select Retry the build to check the address again.'],
  'build-failed': ['BUILD_NEEDS_AGENT', 'The build did not start',
    'The agreement stands and the request stays approved. Read the function logs and fix the cause, then select Retry the build in Deployments.'],
  'build-run-failed': ['BUILD_NEEDS_AGENT', 'The build stopped',
    'Open Deployments to read the build record and fix the cause, then select Retry the build. The steps that finished are kept.'],
  'mail-not-receiving': ['BUILD_NEEDS_AGENT', 'The site address cannot receive mail',
    'The build goes on without it, and nobody can use the address for replies. Fix the cause, then run Provision client with site_mail: apply for this request.'],
  'build-retrying': ['BUILD_RETRYING', 'Retrying setup', 'The system is trying again. Watch the run for the result.'],
  'build-recovered': ['BUILD_RECOVERED', 'Setup resumed', 'The retry succeeded and setup can continue.'],
  'build-step-slow': ['BUILD_NEEDS_AGENT', 'Check the running build step', 'The build keeps running. Open the run to follow its progress.'],
});

const BILLING_NOTICE_WORDS = Object.freeze({
  'billing-capacity-full': ['Free a project slot in Cloud Billing', 'The client’s answers are saved. They can accept the agreement when a slot is free.'],
  'billing-capacity-low': ['Cloud Billing has one project slot left', 'This site build can use the last slot.'],
  'billing-capacity-unreadable': ['Check the site build limits', 'The preflight could not confirm room with the providers below. Check those limits. The build can proceed.'],
});

/** @returns {{ subject: string, text: string, html: string }} */
function operatorNoticeMessage({
  organizationName, eventName, link, kind = 'started', problem = '',
  site, appId, failedStep, attempt = 1, attempts = 1, runUrl,
}) {
  const who = `${eventName} from ${organizationName}`;
  if (Object.hasOwn(BILLING_NOTICE_WORDS, kind)) {
    const [title, next] = BILLING_NOTICE_WORDS[kind];
    return compose(title, [problem, next], link, 'Open Console settings', { title, context: who });
  }
  if (Object.hasOwn(BUILD_NOTICE_WORDS, kind)) {
    const [severity, title, next] = BUILD_NOTICE_WORDS[kind];
    const slow = kind === 'build-step-slow';
    return renderOperatorMail({
      deployment: /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(site || '') ? site : 'console',
      kind: severity,
      title,
      summary: [problem.replace(/\s+/g, ' ').trim(), next].filter(Boolean).join('\n'),
      fields: {
        record: appId || 'Unavailable',
        [slow ? 'step' : 'failed step']: failedStep || 'setup',
        ...(!slow && { attempt: `${attempt} of ${attempts}` }),
        'run URL': runUrl || 'Unavailable', ...(link ? { Deployments: link } : {}),
      },
      url: runUrl || link,
    });
  }
  const words = {
    started: [`Build started: ${who}`, [`${organizationName} accepted the agreement for ${eventName}. The build is starting.`]],
    'site-unavailable': [`Site needs attention: ${who}`, [problem, 'Open Deployments in the console to check the site and its recent runs.']],
  }[kind];
  return compose(words[0], words[1], link, kind === 'started' ? 'Open the request' : 'Open Deployments', { title: words[0].slice(0, words[0].length - who.length - 2), context: who, contextInText: false });
}

const REPORT_KINDS = Object.freeze({ bug: 'Something is broken', suggestion: 'An idea or a change', question: 'A question' });

/**
 * What a reporter gets when their problem report arrives
 * (problemReports.cjs). It repeats what they wrote and the reference.
 * @returns {{ subject: string, text: string, html: string }}
 */
function reportReceivedMessage({ category, url, description, reference }) {
  const title = 'We received your report';
  return compose(title, [
    'Thank you for telling us about this. We read every report, and we will email you again when we have an update.',
    `Your report: ${REPORT_KINDS[category] || 'A report'}\nPage: ${url}\nReference: ${reference}`,
    `You wrote:\n${String(description).trim()}`,
    'You do not need to reply to this email.',
  ], '', '', { title });
}

/**
 * What a reporter gets when the issue filed from their problem report
 * closes (problemReportOutcome.cjs). `outcome` is 'fixed' or 'closed';
 * `duplicate` adds that another report covers it. The words never say
 * the report was refused. `note` is the closer's line for the reporter.
 * @returns {{ subject: string, text: string, html: string }}
 */
function reportOutcomeMessage({ outcome, category, url, description, duplicate = false, note = '' }) {
  const firstLine = String(description).split('\n').find((line) => line.trim())?.trim() || '';
  const quoted = firstLine.length > 120 ? `${firstLine.slice(0, 119)}…` : firstLine;
  const report = `Your report: ${REPORT_KINDS[category] || 'A report'}\nPage: ${url}\nYou wrote: "${quoted}"`;
  const fixed = outcome === 'fixed';
  const paragraphs = fixed
    ? ['Thank you for telling us about this. We made a change for your report. It can take a day or two to reach the page.', report]
    : [`Thank you for telling us about this. We looked at your report and are not changing anything for it right now.${duplicate ? ' It matches another report we are already working from.' : ''}`, report];
  if (note) paragraphs.push({ note });
  paragraphs.push('You do not need to reply to this email.');
  const title = fixed ? 'We made a change for your report' : 'We looked at your report';
  return compose(fixed ? 'We made a change for your report' : 'An update on your report', paragraphs,
    fixed ? url : '', 'Open the page', { title });
}

/**
 * The signer's note: what they accepted, when, and which version. The full
 * text and its SHA-256 are in the attached PDF (agreementPdf.cjs).
 * @returns {{ subject: string, text: string, html: string }}
 */
function agreementCopyMessage({ eventName, title, version, typedName, legalName, signerTitle, acceptedAt, link }) {
  const when = formatAcceptedAt(acceptedAt);
  const intro = `You accepted the agreement on behalf of ${legalName} for ${eventName}.`;
  const attached = 'Your copy of the agreement is attached as a PDF. Keep it for your records.';
  const rows = [
    ['Agreement', title],
    ['Version', String(version)],
    ['Accepted by', `${typedName}, ${signerTitle}`],
    ['Date', when],
  ];
  const text = [
    'Agreement accepted',
    intro,
    rows.map(([label, value]) => `${label}: ${value}`).join('\n'),
    attached,
    ...(link ? [`Open your request:\n${link}`] : []),
  ].join('\n\n');
  const html = wrapConsoleEmail([
    '<h1 style="margin:0 0 12px 0;font-size:22px;line-height:1.3;">Agreement accepted</h1>',
    `<p style="margin:0 0 24px 0;">${escapeHtml(intro)}</p>`,
    detailsTable(rows.map(([label, value]) => [escapeHtml(label), escapeHtml(value)])),
    `<p style="margin:0 0 24px 0;">${escapeHtml(attached)}</p>`,
    link ? button(escapeHtml(link), 'Open your request') : '',
  ].filter(Boolean).join('\n'), { preheader: escapeHtml(`Version ${version}, accepted ${when}. Your copy is attached.`) });
  return { subject: `Your copy of the agreement: ${eventName}`, text: `${text}\n`, html };
}

/** The PDF file the signer's note carries, as a Postmark attachment. */
async function agreementAttachment(copy) {
  const pdf = await agreementPdf(copy);
  return {
    Name: `Event Runner agreement, version ${copy.version}.pdf`,
    Content: Buffer.from(pdf).toString('base64'),
    ContentType: 'application/pdf',
  };
}

/**
 * Each request to Postmark stops after `timeoutMs`, so a send always ends
 * inside the calling function's own time limit and its result is recorded.
 * @param {{ token: string, from: string, fetch: typeof globalThis.fetch, sleep?: (ms: number) => Promise<void>, timeoutMs?: number }} deps
 */
function createPostmarkMailer({ token, from, fetch, sleep, timeoutMs = 10000 }) {
  if (typeof token !== 'string' || !token) throw new TypeError('createPostmarkMailer: token is required');
  if (typeof from !== 'string' || !from) throw new TypeError('createPostmarkMailer: from is required');

  async function send(to, message, tag, what, { attachments = [], retryAmbiguous = false } = {}) {
    const request = {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Postmark-Server-Token': token,
      },
      body: JSON.stringify({
        From: from,
        To: to,
        Subject: message.subject,
        TextBody: message.text,
        HtmlBody: message.html,
        MessageStream: 'outbound',
        Tag: tag,
        TrackLinks: 'None',
        TrackOpens: false,
        ...(attachments.length ? { Attachments: attachments } : {}),
      }),
    };
    const response = await retryHttp(() => fetch(POSTMARK_URL, { ...request, signal: AbortSignal.timeout(timeoutMs) }), {
      sleep,
      // A throttled request was refused. Other failures may still deliver the email.
      retryStatus: (status) => status === 429 || (retryAmbiguous && status >= 500 && status < 600),
      retryError: (err) => retryAmbiguous && transportError(err),
    });
    if (!response.ok) {
      const provider = await response.json().catch(() => null);
      const code = typeof provider?.ErrorCode === 'number' ? ` (code ${provider.ErrorCode})` : '';
      throw new Error(`Postmark refused the ${what} email: HTTP ${response.status}${code}`);
    }
    // The provider's ID is the proof it accepted the message.
    const messageId = await response.json().then((answer) => answer?.MessageID, () => undefined);
    if (typeof messageId !== 'string' || !messageId) {
      throw new Error(`Postmark answered the ${what} email with HTTP ${response.status} and no MessageID`);
    }
    return { messageId };
  }

  /** True when the outbound stream's suppression list holds `address`; throws when Postmark does not answer with the list. */
  async function isSuppressed(address) {
    const response = await retryHttp(() => fetch(`${SUPPRESSIONS_URL}?EmailAddress=${encodeURIComponent(address)}`, {
      method: 'GET',
      headers: { Accept: 'application/json', 'X-Postmark-Server-Token': token },
      signal: AbortSignal.timeout(timeoutMs),
    }), { sleep });
    if (!response.ok) throw new Error(`Postmark answered the suppression lookup with HTTP ${response.status}`);
    const answer = await response.json().catch(() => null);
    if (!Array.isArray(answer?.Suppressions)) throw new Error('Postmark answered the suppression lookup without a list');
    const wanted = address.trim().toLowerCase();
    return answer.Suppressions.some((entry) => String(entry?.EmailAddress || '').trim().toLowerCase() === wanted);
  }

  return {
    isSuppressed,
    sendInvite: (invite) => send(invite.to, inviteMessage(invite), 'console-invite', 'invite'),
    sendSignupLink: ({ to, organizationName, link, expiresInDays }) => send(to, compose(
      `Start your Event Runner site for ${organizationName}`,
      [`Use this link to start setup for ${organizationName}.`, `The link works once and expires in ${expiresInDays} days.`],
      link, 'Start setup',
    ), 'console-signup', 'signup link'),
    sendStatusChange: (change) => send(change.to, statusChangeMessage(change), 'console-status', 'status'),
    sendOperatorNotice: (notice) => send(notice.to, operatorNoticeMessage(notice), 'console-operator', 'operator notice'),
    sendSubmissionAlert: ({ to, message }) => send(to, renderOperatorMail(message), 'operator.notify', 'submission alert'),
    sendReportReceived: (receipt) => send(receipt.to, reportReceivedMessage(receipt), 'console-report-received', 'report received'),
    sendReportOutcome: (update) => send(update.to, reportOutcomeMessage(update), 'console-report-outcome', 'report outcome'),
    sendAgreementCopy: async (copy) => send(copy.to, agreementCopyMessage(copy), 'console-agreement', 'agreement copy', {
      attachments: [await agreementAttachment(copy)], retryAmbiguous: true,
    }),
  };
}

module.exports = {
  agreementCopyMessage,
  createPostmarkMailer,
  inviteMessage,
  operatorNoticeMessage,
  reportOutcomeMessage,
  reportReceivedMessage,
  statusChangeMessage,
  STATUS_WORDS,
};

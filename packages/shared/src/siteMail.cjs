'use strict';

/**
 * Who gets the mail that arrives at a site's own address (`hello@<site>`),
 * stored in `config/mail`. The document is for the site's team only: it holds
 * people's own addresses, and `config/event` is public.
 */

const { isBareEmailAddress, normalizeEmail } = require('./email.cjs');

/** Every Event Runner site gets its address under this domain. No person has a mailbox there. */
const SITE_MAIL_DOMAIN = 'eventrunner.org';
const MAX_MAIL_RECIPIENTS = 10;

/** Whether `address` is on the host of a site, where mail would come back to a site. */
function onSiteHost(address) {
  return normalizeEmail(address).endsWith(`.${SITE_MAIL_DOMAIN}`);
}

/**
 * @param {unknown} mail `config/mail` without its stamps: { recipients: string[] }.
 *   An empty list sends the mail to every Owner of the site.
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateSiteMail(mail) {
  if (!mail || typeof mail !== 'object' || Array.isArray(mail)) return { ok: false, errors: ['mail: must be an object'] };
  const errors = Object.keys(mail).filter((key) => key !== 'recipients').map((key) => `${key}: unknown config/mail field`);
  const { recipients } = mail;
  if (!Array.isArray(recipients)) return { ok: false, errors: [...errors, 'recipients: must be a list of email addresses'] };
  if (recipients.length > MAX_MAIL_RECIPIENTS) errors.push(`recipients: use at most ${MAX_MAIL_RECIPIENTS} addresses`);
  for (const address of recipients) {
    if (!isBareEmailAddress(address)) errors.push(`recipients: ${JSON.stringify(address)} is not an email address`);
    else if (onSiteHost(address)) errors.push(`recipients: ${address} is the address of a site. Enter a person's own address`);
  }
  if (new Set(recipients.map(normalizeEmail)).size < recipients.length) errors.push('recipients: an address is on the list twice');
  return { ok: errors.length === 0, errors };
}

module.exports = { MAX_MAIL_RECIPIENTS, SITE_MAIL_DOMAIN, onSiteHost, validateSiteMail };

'use strict';

/**
 * Whether the host of an email address can receive mail, by its MX records.
 *
 * Server only: it needs node:dns. A new site's own address looks like a good
 * reply address, but mail to it is lost when its host has no MX record.
 *
 * A host with an address record and no MX record counts as unable to receive.
 * RFC 5321 lets a sender try the address record, but here that record is
 * nearly always a website, and mail to it is lost without a word.
 */

const { Resolver } = require('node:dns/promises');
const { domainToASCII } = require('node:url');
const { isEmailAddress } = require('./email.cjs');

// Bounds the one DNS question behind a save. No answer in time is 'unknown',
// which never refuses the address.
const DNS_TIMEOUT_MS = 2000;

/** The answers that say "no such mail host". Any other failure says nothing about the host. */
const NO_MAIL_HOST = new Set(['ENODATA', 'ENOTFOUND', 'EBADNAME']);

/** The settings that hold an address people write to, by config document. */
const MAIL_SETTINGS = Object.freeze({
  event: Object.freeze(['sender.replyTo', 'legal.supportEmail', 'legal.conductEmail', 'legal.contactEmail']),
  organizer: Object.freeze(['contactEmail']),
});

function resolveMx(host) {
  return new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 }).resolveMx(host);
}

/** The host part of an address, lowercase and in its DNS form. '' when it has none. */
function mailHost(address) {
  return isEmailAddress(address) ? domainToASCII(address.trim().split('@')[1]).replace(/\.$/, '') : '';
}

/**
 * @param {string} address one email address
 * @param {{ resolveMx?: (host: string) => Promise<Array<{ exchange: string }>> }} [dns]
 * @returns {Promise<'yes'|'no'|'unknown'>} 'unknown' when DNS did not answer
 */
async function receivesMail(address, dns = { resolveMx }) {
  const host = mailHost(address);
  if (!host) return 'no';
  try {
    // The final dot stops a search-domain lookup of a name that does not exist.
    const records = await dns.resolveMx(`${host}.`);
    // A record with no mail server is a host that says it takes no mail (RFC 7505).
    return records.some(({ exchange }) => exchange && exchange !== '.') ? 'yes' : 'no';
  } catch (err) {
    return NO_MAIL_HOST.has(err.code) ? 'no' : 'unknown';
  }
}

/**
 * What to tell a person who enters an address that cannot receive mail.
 * @returns {Promise<string|null>} null when it can, or when DNS did not answer
 */
async function mailAddressProblem(address, dns) {
  if (await receivesMail(address, dns) !== 'no') return null;
  return `Mail to this address cannot arrive, because ${mailHost(address) || 'its domain'} does not receive email. `
    + 'Enter an address where you already get mail.';
}

module.exports = { MAIL_SETTINGS, mailAddressProblem, mailHost, receivesMail };

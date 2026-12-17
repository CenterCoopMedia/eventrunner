// Where a visitor goes to write to the organizers (issue #2099).
//
// A bare mailto: link does nothing in a browser with no mail app. An event
// that sets `legal.contactEmail` gets a form on its Contact page, and every
// footer mailto: link to that address leads to the page instead. An event
// without it keeps its links as they are.
import { leadsToNoPublicPage } from './linkTargets.js';

/** The Contact page the seed creates, and the one place the form is drawn. */
export const CONTACT_PATH = '/contact';

/** The inbox the contact form sends to, or null when the event has none. */
export function contactInbox(eventConfig) {
  const value = eventConfig?.legal?.contactEmail;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The route that holds the contact form, or null when there is none: no
 * inbox configured, or no public Contact page to put the form on.
 *
 * @param {{ eventConfig: object|null, pages: object[]|null|undefined, features: object|null }} args
 * @returns {string|null}
 */
export function contactFormRoute({ eventConfig, pages, features }) {
  if (!contactInbox(eventConfig)) return null;
  return leadsToNoPublicPage(CONTACT_PATH, pages, features) ? null : CONTACT_PATH;
}

/** The address a mailto: URL writes to, lowercased, or null for any other URL. */
export function mailtoAddress(url) {
  if (typeof url !== 'string' || !/^mailto:/i.test(url.trim())) return null;
  const address = url.trim().slice('mailto:'.length).split('?')[0];
  try {
    return decodeURIComponent(address).trim().toLowerCase() || null;
  } catch {
    return address.trim().toLowerCase() || null;
  }
}

/**
 * The URL a link should use: the contact route in place of a mailto: link
 * to the contact inbox, otherwise the URL unchanged.
 *
 * @param {string} url
 * @param {{ inbox: string|null, route: string|null }} contact
 */
export function contactLinkUrl(url, { inbox, route }) {
  if (!inbox || !route) return url;
  return mailtoAddress(url) === inbox.toLowerCase() ? route : url;
}

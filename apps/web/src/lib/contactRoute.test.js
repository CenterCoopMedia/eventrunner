import { describe, expect, it } from 'vitest';
import { contactFormRoute, contactLinkUrl, mailtoAddress } from './contactRoute.js';

const CONTACT = { id: 'contact', path: '/contact', visible: true, systemPage: false };

describe('contactRoute', () => {
  it('names the Contact page only for an event with an inbox and a public Contact page', () => {
    const withInbox = { legal: { contactEmail: 'org@example.org' } };
    expect(contactFormRoute({ eventConfig: withInbox, pages: [CONTACT], features: {} })).toBe('/contact');
    expect(contactFormRoute({ eventConfig: withInbox, pages: [{ ...CONTACT, visible: false }], features: {} })).toBeNull();
    expect(contactFormRoute({ eventConfig: withInbox, pages: [], features: {} })).toBeNull();
    expect(contactFormRoute({ eventConfig: { legal: { supportEmail: 'org@example.org' } }, pages: [CONTACT], features: {} })).toBeNull();
  });

  it('reads the address of a mailto: URL', () => {
    expect(mailtoAddress('mailto:Org@Example.org?subject=Hi')).toBe('org@example.org');
    expect(mailtoAddress('MAILTO:org%40example.org')).toBe('org@example.org');
    expect(mailtoAddress('https://example.org')).toBeNull();
  });

  it('replaces only mailto: links to the contact inbox', () => {
    const contact = { inbox: 'org@example.org', route: '/contact' };
    expect(contactLinkUrl('mailto:ORG@example.org', contact)).toBe('/contact');
    expect(contactLinkUrl('mailto:press@example.org', contact)).toBe('mailto:press@example.org');
    expect(contactLinkUrl('/travel', contact)).toBe('/travel');
    expect(contactLinkUrl('mailto:org@example.org', { inbox: 'org@example.org', route: null })).toBe('mailto:org@example.org');
  });
});

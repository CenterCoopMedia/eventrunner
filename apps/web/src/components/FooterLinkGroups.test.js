import { describe, expect, it } from 'vitest';
import { footerHrefKey } from './FooterLinkGroups.jsx';

describe('footerHrefKey', () => {
  it('treats an in-site path with and without its trailing slash as one destination', () => {
    expect(footerHrefKey('/travel/')).toBe(footerHrefKey('/travel'));
    expect(footerHrefKey('/faq/#parking')).toBe('/faq#parking');
    expect(footerHrefKey('/')).toBe('/');
  });

  it('keeps every outside URL whole', () => {
    expect(footerHrefKey('https://partner.example/guide/')).not.toBe(footerHrefKey('https://partner.example/guide'));
    expect(footerHrefKey('https://partner.example/?file=agenda/')).not.toBe(footerHrefKey('https://partner.example/?file=agenda'));
  });

  it('reads a mailto: address in lower case', () => {
    expect(footerHrefKey('mailto:Help@Example.org')).toBe(footerHrefKey('mailto:help@example.org'));
  });
});

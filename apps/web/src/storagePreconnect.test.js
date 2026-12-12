import { describe, expect, it } from 'vitest';
import { STORAGE_ORIGIN, storagePreconnectTags } from '../storagePreconnect.js';

const hero = { hero__image: { blockType: 'image', section: 'hero', url: 'cms-images/abc/hero.jpg' } };
const logo = { logos: { primary: 'branding/abc/logo.png' } };
const hrefs = (input) => storagePreconnectTags(input).map((tag) => tag.attrs.href);

describe('storagePreconnectTags', () => {
  it('connects early only when the first screen draws a Storage image', () => {
    expect(hrefs({ siteContent: hero, theme: {}, bucket: 'b' })).toEqual([STORAGE_ORIGIN]);
    expect(hrefs({ siteContent: {}, theme: logo, bucket: 'b' })).toEqual([STORAGE_ORIGIN]);
    expect(hrefs({ siteContent: {}, theme: { logos: { primary: 'branding/logo.png' } }, bucket: 'b' })).toEqual([]);
    expect(hrefs({ siteContent: {}, theme: { ...logo, headerLogo: 'name' }, bucket: 'b' })).toEqual([]);
    expect(hrefs({ siteContent: { hero__image: { ...hero.hero__image, url: 'https://example.org/a.jpg' } }, theme: {}, bucket: 'b' })).toEqual([]);
    expect(hrefs({ siteContent: hero, theme: logo, bucket: '' })).toEqual([]);
  });

  it('opens a no-cors connection, the kind an image request uses', () => {
    expect(storagePreconnectTags({ siteContent: hero, theme: {}, bucket: 'b' })[0].attrs).toEqual({ rel: 'preconnect', href: STORAGE_ORIGIN });
  });
});

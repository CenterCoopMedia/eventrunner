import { afterEach, describe, expect, it, vi } from 'vitest';
import { heroPictureLinks, heroPreloadTags } from './heroPreload.js';

const ORIGIN = 'https://firebasestorage.googleapis.com';
const DAY = 'cms-images/hero-1/opening.jpg';
const NIGHT = 'cms-images/hero-2/opening-dark.jpg';
const SIZES = {
  [DAY]: { width: 2400, generation: '1700000000000001', sizes: [{ width: 320, target: 320 }, { width: 640, target: 640 }, { width: 1280, target: 1280 }] },
  [NIGHT]: { width: 2000, generation: '1700000000000002', sizes: [{ width: 640, target: 640 }] },
};

vi.mock('@generated/siteContent.js', async (original) => ({ ...await original(), imageSizes: SIZES }));
vi.mock('./src/lib/firebaseSettings.js', async (original) => ({
  ...await original(), storageBucketName: 'fixture-bucket.appspot.com', storageDownloadOrigin: ORIGIN,
}));

const hero = (fields = {}) => ({ hero__art: { section: 'hero', field: 'art', blockType: 'image', url: DAY, alt: 'The opening session', order: 0, visible: true, ...fields } });
const build = (overrides = {}) => ({
  siteContent: hero(), pages: [], imageSizes: SIZES, bucket: 'fixture-bucket.appspot.com', storageOrigin: ORIGIN, base: '/',
  eventConfig: { features: { schedule: true }, theme: {}, launch: { comingSoon: false } }, ...overrides,
});

afterEach(() => {
  document.head.querySelectorAll('link[rel="preload"][as="image"]').forEach((link) => link.remove());
});

describe('the hero picture the page asks for', () => {
  it('is the srcset the app draws, candidate for candidate', async () => {
    const { peekImageSizeSrcSet } = await import('./src/lib/mediaSource.js');
    const [[srcset, media]] = heroPictureLinks(build());
    expect(srcset).toBe(peekImageSizeSrcSet(DAY));
    expect(srcset).toContain('_sizes%2F1700000000000001%2F640.webp?alt=media 640w');
    expect(media).toBeNull();
  });

  it.each([
    ['no alt text, so no picture is drawn', { siteContent: hero({ alt: ' ' }) }],
    ['a hidden picture', { siteContent: hero({ visible: false }) }],
    ['starter text left in the block', { siteContent: hero({ alt: '[Replace] Describe the picture.' }) }],
    ['sizes the publish did not read', { imageSizes: {} }],
    ['an address outside the media library', { siteContent: hero({ url: 'https://example.org/opening.jpg' }) }],
    ['the hero section switched off', { pages: [{ id: 'home', path: '/', visible: true, sections: [{ id: 'hero', visible: false }] }] }],
  ])('is nothing for %s', (_case, overrides) => {
    const tags = heroPreloadTags(build(overrides));
    expect(tags).toEqual([]);
  });

  it('follows the dark picture when the site is always dark', () => {
    const links = heroPictureLinks(build({ siteContent: hero({ darkUrl: NIGHT }), theme: { mode: 'dark' } }));
    expect(links).toHaveLength(1);
    expect(links[0][0]).toContain('opening-dark.jpg');
    expect(links[0][1]).toBeNull();
  });

  it('names each picture by color scheme when the site follows the system', () => {
    const links = heroPictureLinks(build({ siteContent: hero({ darkUrl: NIGHT }), theme: { mode: 'system' } }));
    expect(links.map(([, media]) => media)).toEqual(['not all and (prefers-color-scheme: dark)', '(prefers-color-scheme: dark)']);
  });

  it('keeps the day picture alone on a light site', () => {
    const links = heroPictureLinks(build({ siteContent: hero({ darkUrl: NIGHT }), theme: { mode: 'light' } }));
    expect(links).toHaveLength(1);
    expect(links[0][0]).not.toContain('opening-dark');
  });
});

describe('the pages that ask for it', () => {
  const run = (tags, pathname) => {
    // The tag runs as the page's head script does, against this address.
    new Function('location', tags[0].children)({ pathname });
    return [...document.head.querySelectorAll('link[rel="preload"][as="image"]')];
  };

  it.each([['/', 1], ['/schedule', 1], ['/schedule/', 1], ['/speakers', 0], ['/schedule/mine', 0]])('%s asks for %i picture', (pathname, count) => {
    const links = run(heroPreloadTags(build()), pathname);
    expect(links).toHaveLength(count);
    if (count) {
      expect(links[0].getAttribute('imagesrcset')).toBe(heroPictureLinks(build())[0][0]);
      expect(links[0].getAttribute('imagesizes')).toBe('100vw');
      // Default priority: measured the same as high, and it competes less with the page's own files.
      expect(links[0].hasAttribute('fetchpriority')).toBe(false);
    }
  });

  it('reads the address under the site mount', () => {
    const tags = heroPreloadTags(build({ base: '/summit/' }));
    expect(run(tags, '/summit/')).toHaveLength(1);
    document.head.querySelectorAll('link[rel="preload"]').forEach((link) => link.remove());
    expect(run(tags, '/summit/schedule')).toHaveLength(1);
  });

  it('leaves out an organization site, and the schedule address of a site without a schedule', () => {
    expect(heroPreloadTags(build({ eventConfig: { features: { events: true, schedule: true } } }))).toEqual([]);
    const tags = heroPreloadTags(build({ eventConfig: { features: { schedule: false } } }));
    expect(run(tags, '/schedule')).toHaveLength(0);
    expect(run(tags, '/')).toHaveLength(1);
  });

  it.each([
    ['the coming-soon page', { eventConfig: { features: { schedule: true }, launch: { comingSoon: true } } }],
    ['a demo build', { demo: true }],
    ['a build without a bucket', { bucket: '' }],
  ])('is not written for %s', (_case, overrides) => {
    expect(heroPreloadTags(build(overrides))).toEqual([]);
  });
});

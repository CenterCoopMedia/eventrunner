import { afterEach, describe, expect, it } from 'vitest';
import { criticalFontFiles, criticalFontTags } from '../criticalFonts.js';

describe('snapshot font preload hints', () => {
  it('selects only heading/body/data families and deduplicates their files', () => {
    const css = `:root { --font-heading: 'Reading', serif; --font-body: 'Reading', serif;
      --font-data: 'Labels', sans-serif; --font-mono: 'Numbers', monospace; }
      @font-face { font-family: 'Reading'; src: url('/fonts/reading-400.woff2'); }
      @font-face { font-family: 'Reading'; src: url('/fonts/reading-700.woff2'); }
      @font-face { font-family: 'Labels'; src: url('/fonts/labels.woff2'); }
      @font-face { font-family: 'Numbers'; src: url('/fonts/numbers.woff2'); }
      @font-face { font-family: 'Unused'; src: url('/fonts/unused.woff2'); }`;
    expect(criticalFontTags(css).map((tag) => tag.attrs)).toEqual([
      { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: '', href: '/fonts/reading-400.woff2' },
      { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: '', href: '/fonts/reading-700.woff2' },
      { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: '', href: '/fonts/labels.woff2' },
    ]);
  });

  it('does not fetch a font for a system stack or an unresolved role alias', () => {
    expect(criticalFontTags(':root { --font-body: system-ui, sans-serif; --font-data: var(--font-body); }')).toEqual([]);
  });

  describe('the handwritten accent face', () => {
    const css = `:root { --font-body: 'Reading', serif; }
      @font-face { font-family: 'Reading'; src: url('/fonts/reading.woff2'); }
      @font-face { font-family: 'Caveat'; src: url('/fonts/caveat-latin.woff2'); }`;
    const theme = { headlineAccent: 'handwritten' };
    /** Runs the head script at an address and gives the files it asks for. */
    function askedAt(address, base, launch) {
      window.history.replaceState(null, '', address);
      const script = criticalFontTags(css, { theme, launch, base }).find((tag) => tag.tag === 'script').children;
      window.eval(script);
      return [...document.head.querySelectorAll('link[rel=preload][as=font]')].map((link) => link.getAttribute('href'));
    }
    afterEach(() => { document.head.replaceChildren(); window.history.replaceState(null, '', '/'); });

    it('is asked for only when the theme turns the accent on', () => {
      expect(criticalFontTags(css)).toHaveLength(1);
      expect(criticalFontTags(css, { theme: { headlineAccent: 'none' } })).toHaveLength(1);
      expect(criticalFontFiles(css, theme)).toEqual({ everyPage: ['/fonts/reading.woff2'], headline: ['/fonts/caveat-latin.woff2'] });
    });

    it.each([
      ['/', '/', ['/fonts/caveat-latin.woff2']],
      ['/?lang=es', '/', ['/fonts/caveat-latin.woff2']],
      ['/schedule/', '/', ['/fonts/caveat-latin.woff2']],
      ['/schedule/opening', '/', []],
      ['/tickets', '/', []],
      ['/conference/', '/conference/', ['/conference/fonts/caveat-latin.woff2']],
      ['/conference/tickets', '/conference/', []],
    ])('is asked for early only where the first screen draws it: %s', (address, base, files) => {
      expect(askedAt(address, base)).toEqual(files);
    });

    it.each([['/', 1], ['/schedule', 1], ['/speakers', 1], ['/tickets', 0], ['/ticket/claim', 0], ['/signin', 0]])('on a site that opens as coming soon, %s asks for %i', (address, count) => {
      expect(askedAt(address, '/', { comingSoon: true })).toHaveLength(count);
    });

    it('is asked for once when it is a page face too', () => {
      const both = css.replace("'Reading', serif", "'Caveat', cursive");
      expect(criticalFontTags(both, { theme }).map((tag) => tag.attrs?.href)).toEqual(['/fonts/caveat-latin.woff2']);
    });
  });
});

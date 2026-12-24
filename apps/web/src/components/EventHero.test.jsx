// The event hero's artwork (issue #333). A picture picked from the media
// library is a Storage path: it resolves to the bucket and offers the
// display sizes the function wrote. Alt text and focal point stay.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRouter } from 'react-router';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import EventHero from './EventHero.jsx';
import { NIGHT_EDGE_CSS } from './eventHeroNight.js';
import { renderToString } from 'react-dom/server';
import { readyManifest, stubManifests, TEST_GENERATION } from '../test/imageSizeManifests.js';
import { resetImageSizeCacheForTest } from '../lib/mediaSource.js';
import { IMAGE_RETRY_DELAY_MS } from '../lib/useImageRetry.js';

const IMAGE = {
  blockType: 'image',
  url: 'cms-images/a1b2c3/hall.jpg',
  alt: 'The hall before doors open',
  focalX: 10,
  focalY: 90,
};

describe('EventHero artwork', () => {
  beforeEach(() => {
    resetImageSizeCacheForTest();
    stubManifests({ [IMAGE.url]: readyManifest(IMAGE.url, 2400) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([false, true])('preserves picked artwork and its caption with compact=%s', async (compact) => {
    render(<EventHero name="Summit" compact={compact} image={{ ...IMAGE, caption: 'The registration hall.' }} />);
    await waitFor(() => expect(screen.getByAltText(IMAGE.alt)).toHaveAttribute('srcset'));
    const img = screen.getByAltText(IMAGE.alt);
    expect(img.getAttribute('src')).toContain('firebasestorage.googleapis.com');
    expect(img.getAttribute('srcset')).toContain(
      `${encodeURIComponent(`cms-images/a1b2c3/_sizes/${TEST_GENERATION}/1920.webp`)}?alt=media 1920w`,
    );
    expect(img.getAttribute('srcset')).toContain(' 2400w');
    expect(img).toHaveAttribute('sizes', '100vw');
    expect(img).toHaveAttribute('fetchpriority', 'high');
    expect(img).toHaveStyle({ objectPosition: '10% 90%' });
    expect(screen.getByText('The registration hall.')).toHaveClass('event-hero__caption');
  });

  it('hangs a wall label beside the picture that repeats the event for the eye only (issue 550)', () => {
    const hero = (props) => render(<EventHero name="River Summit" dates="March 15–16" place="Millbrook" tagline="Come along" image={IMAGE} form="wall-label" {...props}><button>Get tickets</button></EventHero>).container;
    const label = hero().querySelector('.event-hero--label .event-hero__label');
    expect(label).toContainElement(screen.getByRole('button', { name: 'Get tickets' }));
    expect(label).toContainElement(screen.getByText('Come along'));
    expect(label.querySelector('[aria-hidden="true"]')).toHaveTextContent('River SummitMarch 15–16Millbrook');
    // A logo in the name's place takes the name off the label too.
    expect(hero({ logo: '/logo.svg', logoPlacement: 'instead' }).querySelector('.event-hero__label [aria-hidden="true"]').textContent).toBe('March 15–16Millbrook');
    // A picture placed elsewhere in Branding keeps that layout.
    expect(hero({ layout: 'banner' }).querySelector('.event-hero__label')).toBeNull();
  });

  it('marks the page’s own hero for tiles, and no other hero (issue 1903)', () => {
    const tiles = (props) => render(<EventHero name="River Summit" image={IMAGE} form="tiles" {...props} />).container.querySelector('.event-hero--tiles');
    expect(tiles()).not.toBeNull();
    expect(tiles({ image: null })).not.toBeNull();
    // A picture placed elsewhere in Branding keeps that layout, and a Banner block has no form.
    expect(tiles({ layout: 'banner' })).toBeNull();
    expect(tiles({ form: null })).toBeNull();
  });

  it('sets the name in lines at the picture’s foot and the rest under it (issue 550)', () => {
    const hero = (props) => render(<EventHero name="River Summit" dates="March 15–16" tagline="Come along" image={IMAGE} form="lower-third" {...props}><button>Get tickets</button></EventHero>).container;
    const third = hero().querySelector('.event-hero--third');
    // Each line of the name has its own plate, so the name is one inline box.
    expect(third.querySelector('.event-hero__title > span')).toHaveTextContent('River Summit');
    expect(third.querySelector('.event-hero__under')).toContainElement(screen.getByRole('button', { name: 'Get tickets' }));
    expect(third.querySelector('.event-hero__under')).toHaveTextContent('Come along');
    // Without a picture the plates stand on the page.
    expect(hero({ image: null }).querySelector('.event-hero--third .event-hero__title > span')).not.toBeNull();
    // A picture placed elsewhere in Branding keeps that layout.
    expect(hero({ layout: 'banner' }).querySelector('.event-hero--third')).toBeNull();
  });

  it('sets all the words on a title page beside the picture (issue 550)', () => {
    const hero = (props) => render(<EventHero name="River Summit" dates="March 15–16" tagline="Come along" image={IMAGE} form="title-page" {...props}><button>Get tickets</button></EventHero>).container;
    const page = hero().querySelector('.event-hero--page .event-hero__copy');
    expect(page).toHaveTextContent('River SummitMarch 15–16Come along');
    expect(page).toContainElement(screen.getByRole('button', { name: 'Get tickets' }));
    expect(hero({ image: null }).querySelector('.event-hero--page')).not.toBeNull();
    // A picture placed elsewhere in Branding keeps that layout.
    expect(hero({ layout: 'banner' }).querySelector('.event-hero--page')).toBeNull();
  });

  describe('a picture made for dark (issue 2055)', () => {
    const NIGHT = 'cms-images/d4e5f6/hall-night.jpg';
    beforeEach(() => {
      stubManifests({ [IMAGE.url]: readyManifest(IMAGE.url, 2400), [NIGHT]: readyManifest(NIGHT, 2400) });
    });

    it.each([
      ['system', '(prefers-color-scheme: dark)'],
      ['dark', 'all'],
    ])('names it in a source for a %s site, after both sizes are known', async (modePolicy, media) => {
      const { container } = render(<EventHero name="Summit" modePolicy={modePolicy} image={{ ...IMAGE, darkUrl: NIGHT }} />);
      const img = screen.getByAltText(IMAGE.alt);
      // Neither picture is asked for before its display sizes are read.
      expect(img).not.toHaveAttribute('src');
      expect(img).not.toHaveAttribute('srcset');
      expect(container.querySelector('source')).not.toHaveAttribute('srcset');
      await waitFor(() => {
        expect(container.querySelector('source')).toHaveAttribute('srcset');
        // The figure redraws once it has read the library caption, so the
        // picture is found again rather than held.
        expect(screen.getByAltText(IMAGE.alt)).toHaveAttribute('srcset');
      });
      const source = container.querySelector('source');
      expect(source.parentElement.tagName).toBe('PICTURE');
      expect(source).toHaveAttribute('media', media);
      expect(source.getAttribute('srcset')).toContain(encodeURIComponent('cms-images/d4e5f6/_sizes/'));
      expect(screen.getByAltText(IMAGE.alt).getAttribute('srcset')).toContain(encodeURIComponent('cms-images/a1b2c3/_sizes/'));
      expect(container.querySelector('.event-hero')).toHaveClass('event-hero--night');
    });

    it.each([
      ['system', NIGHT, IMAGE.url],
      ['dark', IMAGE.url, NIGHT],
    ])('shows a %s site\'s picture while the other mode\'s sizes never arrive', async (modePolicy, stalled, shownPath) => {
      const ready = stubManifests({ [IMAGE.url]: readyManifest(IMAGE.url, 2400), [NIGHT]: readyManifest(NIGHT, 2400) });
      const stalledDir = encodeURIComponent(stalled.slice(0, stalled.lastIndexOf('/')));
      vi.stubGlobal('fetch', vi.fn((url) => (String(url).includes(stalledDir) ? new Promise(() => {}) : ready(url))));
      const { container } = render(<EventHero name="Summit" modePolicy={modePolicy} image={{ ...IMAGE, darkUrl: NIGHT }} />);
      const shownDir = encodeURIComponent(`${shownPath.slice(0, shownPath.lastIndexOf('/'))}/_sizes/`);
      // jsdom's system scheme is light, so a system site shows the day picture.
      await waitFor(() => {
        const named = [screen.getByAltText(IMAGE.alt).getAttribute('srcset'), container.querySelector('source')?.getAttribute('srcset')];
        expect(named.filter(Boolean).join(' ')).toContain(shownDir);
      });
      expect(screen.getByAltText(IMAGE.alt).style.visibility).not.toBe('hidden');
    });

    it.each([['light'], [undefined]])('is never named for a %s site, nor without one', async (modePolicy) => {
      const { container } = render(<EventHero name="Summit" modePolicy={modePolicy} image={{ ...IMAGE, darkUrl: NIGHT }} />);
      await waitFor(() => expect(screen.getByAltText(IMAGE.alt)).toHaveAttribute('srcset'));
      expect(container.querySelector('picture, source')).toBeNull();
      expect(container.querySelector('.event-hero--night')).toBeNull();
      const plain = render(<EventHero name="Summit" modePolicy="dark" image={IMAGE} />);
      expect(plain.container.querySelector('picture, source')).toBeNull();
    });

    it('carries its edge rules in one style element only when it draws a night picture', () => {
      const night = render(<EventHero name="Summit" modePolicy="system" image={{ ...IMAGE, darkUrl: NIGHT }} />);
      const styles = night.container.querySelectorAll('style');
      expect(styles).toHaveLength(1);
      expect(styles[0].textContent).toBe(NIGHT_EDGE_CSS);
      expect(NIGHT_EDGE_CSS).toContain(':root[data-mode=dark] .event-hero--night .event-hero__art { border: 0 }');
      expect(NIGHT_EDGE_CSS).toContain('.event-hero--band .event-hero__art { -webkit-mask-image');
      expect(NIGHT_EDGE_CSS).toContain('@media (max-width: 639px)');
      // The server render escapes none of it, so the prerendered text and the client's match.
      expect(NIGHT_EDGE_CSS).not.toMatch(/[<>&"'/]/);
      expect(renderToString(<EventHero name="Summit" modePolicy="system" image={{ ...IMAGE, darkUrl: NIGHT }} />))
        .toContain(`<style>${NIGHT_EDGE_CSS}</style>`);
      const light = render(<EventHero name="Summit" modePolicy="light" image={{ ...IMAGE, darkUrl: NIGHT }} />);
      expect(light.container.querySelector('style')).toBeNull();
      const compact = render(<EventHero compact modePolicy="dark" image={{ ...IMAGE, darkUrl: NIGHT }} />);
      expect(compact.container.querySelector('style')).toBeNull();
    });
  });

  it('falls back to the original when a size fails to load', async () => {
    render(<EventHero name="Summit" image={IMAGE} />);
    await waitFor(() => expect(screen.getByAltText(IMAGE.alt)).toHaveAttribute('srcset'));
    fireEvent.error(screen.getByAltText(IMAGE.alt));
    expect(screen.getByAltText(IMAGE.alt)).not.toHaveAttribute('srcset');
  });

  it('keeps a site path as it was, with no sizes', () => {
    render(<EventHero name="Summit" image={{ ...IMAGE, url: '/hero/newsroom.webp' }} />);
    const img = screen.getByAltText(IMAGE.alt);
    expect(img).toHaveAttribute('src', '/hero/newsroom.webp');
    expect(img).not.toHaveAttribute('srcset');
  });

  it('draws no artwork without alt text', () => {
    const { container } = render(<EventHero name="Summit" image={{ ...IMAGE, alt: ' ' }} />);
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('EventHero full-image layout', () => {
  beforeEach(() => {
    resetImageSizeCacheForTest();
    stubManifests({ [IMAGE.url]: readyManifest(IMAGE.url, 2400) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('draws the split hero, with its veil, unless the image layout is chosen', () => {
    const { container } = render(<EventHero name="Summit" image={IMAGE} />);
    expect(container.querySelector('.event-hero')).not.toHaveClass('event-hero--image');
    expect(container.querySelector('.event-hero__veil')).not.toBeNull();
    expect(container.querySelector('.event-hero__scrim')).toBeNull();
  });

  it('puts the photo behind the copy under an opaque layer until the page colors are read', () => {
    const { container } = render(<EventHero name="Summit" image={IMAGE} layout="image" fade={0} />);
    expect(container.querySelector('.event-hero')).toHaveClass('event-hero--image');
    expect(container.querySelector('.event-hero__veil')).toBeNull();
    // Opaque is the starting point that always reads at AA.
    expect(container.querySelector('.event-hero__scrim')).toHaveStyle({ opacity: '1' });
  });

  it.each(['banner', 'stacked'])('draws the %s layout as a band with no veil or layer', (layout) => {
    const { container } = render(<EventHero name="Summit" image={IMAGE} layout={layout} />);
    expect(container.querySelector('.event-hero')).toHaveClass(`event-hero--${layout}`);
    expect(container.querySelector('.event-hero__veil, .event-hero__scrim')).toBeNull();
  });

  it('draws no layer without a picture, and none for the compact artwork', () => {
    const plain = render(<EventHero name="Summit" layout="image" />);
    expect(plain.container.querySelector('.event-hero--image, .event-hero__scrim')).toBeNull();
    plain.unmount();
    const compact = render(<EventHero name="Summit" image={IMAGE} layout="image" compact />);
    expect(compact.container.querySelector('.event-hero--image, .event-hero__scrim')).toBeNull();
  });
});

describe('EventHero logo, issue 1167', () => {
  const LOGO = 'https://firebasestorage.googleapis.com/v0/b/x/o/branding%2Fa1%2Flogo.png?alt=media';
  const heading = () => screen.getByRole('heading', { level: 1, name: 'Summit' });

  it('draws no logo by default', () => {
    const { container } = render(<EventHero name="Summit" nameAs="h1" logo={LOGO} />);
    expect(container.querySelector('.event-hero__logo')).toBeNull();
  });

  it('puts the logo above a visible event name', () => {
    const { container } = render(<EventHero name="Summit" nameAs="h1" logo={LOGO} logoPlacement="above" />);
    expect(container.querySelector('.event-hero__logo')).toHaveAttribute('src', LOGO);
    expect(heading()).not.toHaveClass('sr-only');
  });

  it('keeps the event name as the h1 when the logo replaces it, until the logo fails', () => {
    const { container } = render(<EventHero name="Summit" nameAs="h1" logo={LOGO} logoPlacement="instead" />);
    const logo = container.querySelector('.event-hero__logo');
    expect(logo).toHaveAttribute('alt', '');
    expect(heading()).toHaveClass('sr-only');
    // One retry first (lib/useImageRetry.js): error, wait, error again.
    vi.useFakeTimers();
    try {
      fireEvent.error(logo);
      act(() => vi.advanceTimersByTime(IMAGE_RETRY_DELAY_MS));
      fireEvent.error(container.querySelector('.event-hero__logo'));
    } finally {
      vi.useRealTimers();
    }
    expect(container.querySelector('.event-hero__logo')).toBeNull();
    expect(heading()).not.toHaveClass('sr-only');
  });
});

describe('the hero in dark mode', () => {
  const css = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.css'),
    'utf8',
  );
  it('is a printed plate: no veil, and a hairline control-border edge', () => {
    expect(css).toMatch(/:root\[data-mode='dark'\] \.event-hero \{ --hero-veil-background: none; \}/);
    expect(css).toMatch(
      /:root\[data-mode='dark'\] \.event-hero__art \{\s*border: var\(--rule-hairline-width\) solid rgb\(var\(--color-border-control-rgb\)\);\s*\}/,
    );
  });
  it('keeps the light fade: no light-mode rule touches the veil or the art edge', () => {
    expect(css).not.toMatch(/data-mode='light'\][^{]*\.event-hero/);
    expect(css).toMatch(/\.event-hero__veil \{[^}]*background: var\(--hero-veil-background\);/);
  });
  it('leaves a banner block its saved gradient in dark', () => {
    const banner = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'blocks', 'banner.css'),
      'utf8',
    );
    expect(banner).toMatch(
      /:root\[data-mode='dark'\] \.banner-block \.event-hero \{\s*--hero-veil-background: inherit;\s*\}/,
    );
    // The hairline edge belongs to the page hero's plate, not a banner.
    expect(banner).toMatch(
      /:root\[data-mode='dark'\] \.banner-block \.event-hero__art \{\s*border: 0;\s*\}/,
    );
  });
});


describe('EventHero site style (issue 2055)', () => {
  it('draws the name as it was when the site never chose', () => {
    const { container } = render(<EventHero name="Collaborative Summit" nameAs="h1" />);
    expect(container.querySelector('.word-reveal__word')).toBeNull();
    expect(container.querySelector('.site-specks')).toBeNull();
  });

  it('splits the name into words with movement on, keeping its accessible name', async () => {
    const { container, findByRole } = render(
      <MemoryRouter><EventHero name="Collaborative Summit 2026" nameAs="h1" siteStyle={{ movement: 'lively', headlineAccent: 'handwritten' }} scrollCueTarget="next" /></MemoryRouter>,
    );
    expect(await findByRole('heading', { level: 1, name: 'Collaborative Summit 2026' })).toBeInTheDocument();
    const words = [...container.querySelectorAll('.word-reveal__word')];
    expect(words.map((word) => word.textContent)).toEqual(['Collaborative', 'Summit', '2026']);
    expect(words.map((word) => Boolean(word.closest('.headline-accent')))).toEqual([false, false, true]);
    await waitFor(() => expect(container.querySelector('.site-specks[aria-hidden="true"]')).not.toBeNull());
    expect(await findByRole('link', { name: /Read on/ })).toHaveAttribute('href', '/#next');
  });

  it('says the scroll cue in the reader\'s language', async () => {
    const spanish = { ...englishLanguage, language: 'es', text: (en, es) => es };
    const { findByRole } = render(
      <LanguageContext.Provider value={spanish}>
        <MemoryRouter><EventHero name="Cumbre" nameAs="h1" siteStyle={{ movement: 'gentle' }} scrollCueTarget="next" /></MemoryRouter>
      </LanguageContext.Provider>,
    );
    expect(await findByRole('link', { name: /Sigue leyendo/ })).toHaveAttribute('href', '/#next');
  });

  it('stops growing the word stagger, so a long headline\'s last word is not held back', () => {
    const name = 'One two three four five six seven eight nine ten eleven twelve';
    const { container } = render(<EventHero name={name} nameAs="h1" siteStyle={{ movement: 'lively' }} />);
    const steps = [...container.querySelectorAll('.word-reveal__word')].map((word) => word.style.getPropertyValue('--word-index'));
    expect(steps).toEqual(['0', '1', '2', '3', '4', '5', '6', '6', '6', '6', '6', '6']);
  });

  it('draws the named words as one handwritten phrase, leaving the heading text alone', async () => {
    const { container, findByRole } = render(
      <EventHero name="Harbor Valley Open Press Day" nameAs="h1" accentWords="harbor valley" siteStyle={{ movement: 'off', headlineAccent: 'handwritten' }} />,
    );
    expect(await findByRole('heading', { level: 1, name: 'Harbor Valley Open Press Day' })).toBeInTheDocument();
    const accents = container.querySelectorAll('.headline-accent');
    expect(accents).toHaveLength(1);
    expect(accents[0].textContent).toBe('Harbor Valley');
    const words = [...container.querySelectorAll('.word-reveal__word')];
    expect(words.map((word) => Boolean(word.closest('.headline-accent')))).toEqual([true, true, false, false, false]);
  });

  it('puts words that start the name on a line of their own inside the one heading', async () => {
    const style = { movement: 'off', headlineAccent: 'handwritten' };
    const { container, findByRole, rerender } = render(
      <EventHero name="Harbor Valley Open Press Day" nameAs="h1" accentWords="Harbor Valley" siteStyle={style} />,
    );
    expect(await findByRole('heading', { level: 1, name: 'Harbor Valley Open Press Day' })).toBeInTheDocument();
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(container.querySelector('.headline-accent').className).toBe('headline-accent headline-accent--line headline-accent--lead');
    // A phrase in the middle stays in the line unless the organizer asks.
    rerender(<EventHero name="Harbor Valley Open Press Day" nameAs="h1" accentWords="Open Press" siteStyle={style} />);
    expect(container.querySelector('.headline-accent').className).toBe('headline-accent');
    rerender(<EventHero name="Harbor Valley Open Press Day" nameAs="h1" accentWords="Open Press" accentOwnLine siteStyle={style} />);
    expect(container.querySelector('.headline-accent').className).toBe('headline-accent headline-accent--line headline-accent--lead');
    expect(container.querySelector('h1').textContent).toBe('Harbor Valley Open Press Day');
  });

  it('sizes the title to its longest line when the words take their own line', () => {
    const style = { movement: 'off', headlineAccent: 'handwritten' };
    const { container, rerender } = render(
      <EventHero name="Harbor Valley Open Press Day" nameAs="h1" accentWords="Harbor Valley" siteStyle={style} />,
    );
    const title = container.querySelector('h1');
    expect(title).toHaveClass('event-hero__title--fit-line');
    expect(title.style.getPropertyValue('--hero-title-line-chars')).toBe('14');
    rerender(<EventHero name="Harbor Valley Open Press Day" nameAs="h1" accentWords="Open Press" siteStyle={style} />);
    expect(container.querySelector('h1')).not.toHaveClass('event-hero__title--fit-line');
    expect(container.querySelector('h1').style.getPropertyValue('--hero-title-line-chars')).toBe('');
  });

  it('falls back to the last word when the named words are not in the name', async () => {
    const { container } = render(
      <EventHero name="Harbor Valley Open Press Day" nameAs="h1" accentWords="Brooklyn" siteStyle={{ movement: 'off', headlineAccent: 'handwritten' }} />,
    );
    await waitFor(() => expect(container.querySelector('.headline-accent')?.textContent).toBe('Day'));
  });
});

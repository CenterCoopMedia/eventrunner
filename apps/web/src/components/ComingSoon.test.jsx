import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const state = vi.hoisted(() => ({ eventConfig: {}, features: {}, theme: {}, pitchOpen: true }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: state.eventConfig, features: state.features, theme: state.theme }) }));
vi.mock('../lib/useRegistrationLink.js', () => ({ useRegistrationLink: () => ({ href: '/tickets', label: 'Get tickets' }) }));
vi.mock('../lib/usePitchCallOpen.js', () => ({ usePitchCallOpen: () => state.pitchOpen }));
vi.mock('./RegistrationAction.jsx', () => ({
  RegistrationLink: ({ action }) => <a href={action.href}>{action.label}</a>,
}));
import ComingSoon from './ComingSoon.jsx';
import { readyManifest, stubManifests, TEST_GENERATION } from '../test/imageSizeManifests.js';
import { resetImageSizeCacheForTest } from '../lib/mediaSource.js';

const EVENT = { name: 'Example Summit', venue: { name: 'Main Hall', city: 'Newark' } };

function page() {
  return render(<MemoryRouter><ComingSoon /></MemoryRouter>);
}

// The picture renders hidden until it has loaded (#1997); jsdom never loads
// one, so a test fires the load itself.
async function loadedImage(alt) {
  const img = await waitFor(() => {
    const found = screen.getByAltText(alt);
    expect(found).toHaveAttribute('src');
    return found;
  });
  fireEvent.load(img);
  return screen.findByRole('img', { name: alt });
}

describe('ComingSoon', () => {
  beforeEach(() => {
    state.eventConfig = { ...EVENT };
    state.features = {};
    state.theme = {};
    state.pitchOpen = true;
    resetImageSizeCacheForTest();
    stubManifests({
      'cms-images/asset1/hall.jpg': readyManifest('cms-images/asset1/hall.jpg', 2400),
      'cms-images/a1/hall.jpg': readyManifest('cms-images/a1/hall.jpg', 2400),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.head.querySelectorAll('link[data-site-look]').forEach((link) => link.remove());
  });

  it('shows the built-in page on a site nobody edited', () => {
    page();
    expect(screen.getByText('Coming soon')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Example Summit' })).toBeInTheDocument();
    expect(screen.getByText('The full event site is on its way. Check back here for the schedule, speakers and travel details.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get tickets' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pitch a session' })).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('shows no conference button on a site that runs only small events, also with old settings', () => {
    state.features = { events: true };
    state.eventConfig = { ...EVENT, comingSoonPage: { showRegistration: true, showPitch: true } };
    page();
    expect(screen.getByRole('heading', { level: 1, name: 'Example Summit' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Get tickets|Pitch a session/ })).toBeNull();
  });

  it('draws the label at a medium size, as a leaning accent tag, or not at all (issue 2090)', () => {
    const { unmount } = page();
    expect(screen.getByText('Coming soon')).toHaveClass('text-body', 'text-text-secondary');
    unmount();
    state.eventConfig = { ...EVENT, comingSoonPage: { labelStyle: 'tag', labelSize: 'large', labelTilt: 'left' } };
    const tagged = page();
    expect(screen.getByText('Coming soon')).toHaveClass('bg-accent', 'text-surface');
    expect(screen.getByText('Coming soon').style.rotate).toBe('-2deg');
    expect(screen.getByText('Coming soon').parentElement).toHaveClass('text-lead');
    tagged.unmount();
    state.eventConfig = { ...EVENT, comingSoonPage: { labelStyle: 'hidden' } };
    page();
    expect(screen.queryByText('Coming soon')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Example Summit' })).toBeInTheDocument();
  });

  it('draws the dates and place line at the size the organizer chose, lead by default', () => {
    const { unmount } = page();
    expect(screen.getByText('Main Hall, Newark').parentElement).toHaveClass('text-lead');
    unmount();
    state.eventConfig = { ...EVENT, comingSoonPage: { dateSize: 'xlarge' } };
    page();
    expect(screen.getByText('Main Hall, Newark').parentElement).toHaveClass('text-h2');
  });

  it('shows the saved label, headline, message and image, and hides the buttons turned off', async () => {
    state.eventConfig = {
      ...EVENT,
      comingSoonPage: {
        label: 'Opening in spring',
        headline: 'See you in May',
        message: '<p>Tickets go on sale <strong>March 1</strong>.</p>',
        image: 'cms-images/asset1/hall.jpg',
        alt: 'The main hall',
        showRegistration: false,
        showPitch: false,
      },
    };
    page();
    // A page with an image loads its layout on demand.
    expect(await loadedImage('The main hall')).toBeInTheDocument();
    expect(screen.getByText('Opening in spring')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'See you in May' })).toHaveAttribute('style', expect.stringContaining('text-wrap: balance'));
    expect(screen.getByText('March 1').tagName).toBe('STRONG');
    expect(screen.queryByText(/The full event site is on its way/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Get tickets' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Pitch a session' })).not.toBeInTheDocument();
    expect(screen.getByText('Main Hall, Newark')).toBeInTheDocument();
  });

  it('puts the buttons after the message by default, and under the dates when the organizer puts them first (issue 2006)', () => {
    const message = '<p>One.</p><p>Two.</p><p>Three.</p><p>Four.</p>';
    for (const [actionsFirst, before] of [[undefined, false], [true, true]]) {
      state.eventConfig = { ...EVENT, comingSoonPage: { message, actionsFirst } };
      const { unmount } = page();
      const tickets = screen.getByRole('link', { name: 'Get tickets' });
      const first = screen.getByText('One.');
      expect(Boolean(tickets.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(before);
      // One row of buttons, whichever place: no duplicate and no empty slot.
      expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(1);
      expect(screen.getAllByRole('link', { name: 'Pitch a session' })).toHaveLength(1);
      unmount();
    }
    state.eventConfig = { ...EVENT, comingSoonPage: { actionsFirst: true, showRegistration: false, showPitch: false } };
    const { container } = page();
    expect(container.querySelector('main .flex-wrap.gap-sm')).toBeNull();
  });

  it('keeps the pitch button hidden while the call is closed, whatever the setting', () => {
    state.pitchOpen = false;
    state.eventConfig = { ...EVENT, comingSoonPage: { showPitch: true } };
    page();
    expect(screen.queryByRole('link', { name: 'Pitch a session' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get tickets' })).toBeInTheDocument();
  });

  it('sets the picture beside the text, first in reading order, on the chosen side', async () => {
    for (const [layout, order] of [['left', false], ['right', true]]) {
      state.eventConfig = { ...EVENT, comingSoonPage: { image: 'cms-images/a1/hall.jpg', alt: 'The hall', imageLayout: layout, imageFocusX: 10, imageFocusY: 90 } };
      const { container, unmount } = page();
      // Beside the text it is the main picture, so it paints as it loads.
      await waitFor(() => expect(screen.getByAltText('The hall')).toHaveAttribute('src'));
      expect(screen.getByAltText('The hall')).not.toHaveStyle({ opacity: '0' });
      await waitFor(() => expect(screen.getByAltText('The hall')).toHaveAttribute('sizes', '(min-width: 768px) max(50vw, 62.5vw), max(100vw, 56.3vw)'));
      const img = await loadedImage('The hall');
      expect(img.parentElement.className).toContain('md:grid-cols-2');
      expect(img.parentElement.firstElementChild).toBe(img);
      expect(img.className.includes('md:order-last')).toBe(order);
      expect(img.style.objectPosition).toBe('10% 90%');
      expect(container.querySelector('.coming-soon').className).not.toContain('isolate');
      unmount();
    }
  });

  it('draws a background picture behind the page under a surface-colored layer', async () => {
    state.eventConfig = { ...EVENT, comingSoonPage: { image: 'cms-images/a1/hall.jpg', alt: 'The hall', imageLayout: 'background', imageFade: 0 } };
    const { container } = page();
    const img = await loadedImage('The hall');
    expect(container.querySelector('.coming-soon').className).toContain('relative isolate');
    expect(img.className).toContain('absolute inset-0 -z-10');
    const layer = img.nextElementSibling;
    expect(layer.className).toContain('bg-surface');
    // With no readable theme colors the layer stays opaque, so text never drops below AA.
    expect(layer.style.opacity).toBe('1');
  });

  // The look sheet lets this page take the scrollbar gutter (issue 2055). Only a
  // theme that uses the look marks the page, so the sheet alone (as Branding
  // leaves it) never moves a stock site's gutter.
  it('marks a background page for the look only when the theme uses it', async () => {
    state.eventConfig = { ...EVENT, comingSoonPage: { image: 'cms-images/a1/hall.jpg', alt: 'The hall', imageLayout: 'background' } };
    const { container, unmount } = page();
    await loadedImage('The hall');
    expect(container.querySelector('.coming-soon').classList).not.toContain('coming-soon--look');
    unmount();
    state.theme = { cards: 'sketch' };
    const drawn = page();
    await loadedImage('The hall');
    expect(drawn.container.querySelector('.coming-soon').classList).toContain('coming-soon--look');
  });

  it('shows the picture made for dark on a dark page, in the same place (issue 2055)', async () => {
    const night = 'cms-images/a2/hall-night.jpg';
    stubManifests({ 'cms-images/a1/hall.jpg': readyManifest('cms-images/a1/hall.jpg', 2400), [night]: readyManifest(night, 2400) });
    for (const [imageLayout, mode, media] of [['right', 'system', '(prefers-color-scheme: dark)'], ['background', 'dark', 'all']]) {
      state.theme = { mode };
      state.eventConfig = { ...EVENT, comingSoonPage: { image: 'cms-images/a1/hall.jpg', imageDark: night, alt: 'The hall', imageLayout } };
      const { container, unmount } = page();
      await loadedImage('The hall');
      const source = container.querySelector('picture > source');
      expect(source).toHaveAttribute('media', media);
      expect(source.getAttribute('srcset')).toContain(encodeURIComponent('cms-images/a2/_sizes/'));
      unmount();
    }
    // An always-light site never names it.
    state.theme = { mode: 'light' };
    const { container } = page();
    await loadedImage('The hall');
    expect(container.querySelector('picture, source')).toBeNull();
  });

  it('loads the library sizes, not the original, and shows the picture only once loaded', async () => {
    state.eventConfig = { ...EVENT, comingSoonPage: { image: 'cms-images/a1/hall.jpg', alt: 'The hall', imageLayout: 'background' } };
    page();
    await waitFor(() => expect(screen.getByAltText('The hall')).toHaveAttribute('srcset'));
    const img = screen.getByAltText('The hall');
    expect(img.getAttribute('srcset')).toContain(
      `${encodeURIComponent(`cms-images/a1/_sizes/${TEST_GENERATION}/1920.webp`)}?alt=media 1920w`,
    );
    // With a copy 1280 px or wider, the 2400 px original is not a candidate;
    // it stays the src for when no size loads.
    expect(img.getAttribute('srcset')).not.toContain(' 2400w');
    expect(img.getAttribute('src')).toContain(encodeURIComponent('cms-images/a1/hall.jpg'));
    // Cover: the square test picture needs the screen's height in width too.
    expect(img).toHaveAttribute('sizes', 'max(100vw, 100.0vh)');
    // A fetch priority would hold back the Firebase SDK and live launch updates.
    expect(img).not.toHaveAttribute('fetchpriority');
    expect(img).toHaveStyle({ opacity: '0' });
    fireEvent.load(img);
    await waitFor(() => expect(img).not.toHaveStyle({ opacity: '0' }));
  });

  it('shows the page without its image when the image layout fails to load', async () => {
    vi.resetModules();
    vi.doMock('./ComingSoonImageLayout.jsx', () => { throw new Error('chunk failed'); });
    const { default: Fresh } = await import('./ComingSoon.jsx');
    state.eventConfig = { ...EVENT, comingSoonPage: { image: 'cms-images/a1/hall.jpg', alt: 'The hall', headline: 'See you in May' } };
    render(<MemoryRouter><Fresh /></MemoryRouter>);
    expect(await screen.findByRole('heading', { level: 1, name: 'See you in May' })).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    vi.doUnmock('./ComingSoonImageLayout.jsx');
  });
});

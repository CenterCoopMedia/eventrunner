// Registry contract tests: every BLOCK_TYPES id in shared/blockTypes has a
// frontend renderer, and unknown ids hit the
// UnknownBlock fallback (labeled box in dev, nothing in production).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { BLOCK_TYPES } from 'shared/blockTypes';
import BlockRenderer, { BLOCK_RENDERERS, loadBlockRenderers, rendererFor, UnknownBlock } from './registry.jsx';
import ContentContext from '../../contexts/ContentContext.jsx';
import { stubManifests } from '../../test/imageSizeManifests.js';

// No picture here has a size manifest.
beforeEach(() => { stubManifests({}); });

const venue = {
  name: 'Test Hall & Annex',
  addressLine1: '100 Main Street',
  city: 'Somerville',
  region: 'NJ',
  postalCode: '08876',
  country: 'US',
  mapUrl: 'https://maps.app.goo.gl/test-hall',
};
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig: { venue } }),
}));

// One renderable sample block per backend block type.
const SAMPLE_BLOCKS = {
  text: { blockType: 'text', value: 'Sample text' },
  richtext: { blockType: 'richtext', value: '<p>Sample <strong>rich</strong> text</p>' },
  image: { blockType: 'image', url: 'https://example.org/i.png', alt: 'Sample image', caption: 'Caption' },
  map: {
    blockType: 'map',
    embedUrl: 'https://www.google.com/maps/embed?pb=fixture',
    label: 'Map of Test Hall',
    address: '1 Test Way',
  },
  cta: { blockType: 'cta', label: 'Register now', url: 'https://example.org/register', external: true },
  stat: { blockType: 'stat', value: '450', label: 'Attendees expected' },
  fact: { blockType: 'fact', label: 'Where', value: 'Test Hall', note: '1 Test Way' },
  quote: { blockType: 'quote', text: 'Decide who checks sources first.', attribution: 'A speaker' },
  list_item: { blockType: 'list_item', text: 'Sample list entry' },
  faq_item: { blockType: 'faq_item', question: 'Sample question?', answer: '<p>Sample answer.</p>' },
  link_group: { blockType: 'link_group', group: 'About', label: 'Contact the organizers', url: 'mailto:hi@example.org' },
  gallery: { blockType: 'gallery', layout: 'grid', images: [{ url: 'cms-images/a1/crowd.webp', alt: 'The main hall' }] },
  latest_updates: { blockType: 'latest_updates', updates: [{ id: 'program', title: 'The program is out' }] },
  sponsor_package: { blockType: 'sponsor_package', name: 'Coffee break', price: 'Illustrative', limit: 2, benefits: '<p>Signs</p>' },
  timeline: { blockType: 'timeline' },
  banner: { blockType: 'banner', heading: 'Join us', text: 'Two days of talks.', background: 'brand' },
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('block renderer registry', () => {
  it('covers every backend BLOCK_TYPES id, with no extras', () => {
    expect(Object.keys(BLOCK_RENDERERS).sort()).toEqual(
      Object.keys(BLOCK_TYPES).sort(),
    );
  });

  it.each(Object.keys(BLOCK_TYPES))('renders content for %s', async (id) => {
    const sample = SAMPLE_BLOCKS[id];
    // A new backend block type must gain a sample here alongside its renderer.
    expect(sample, `missing sample block for '${id}'`).toBeTruthy();
    const content = { timeline: [{ id: 'edition', year: 2024, title: 'First edition' }] };
    const { container } = render(
      <ContentContext.Provider value={content}><BlockRenderer block={sample} /></ContentContext.Provider>,
      { wrapper: MemoryRouter },
    );
    await waitFor(() => {
      expect(container.firstElementChild).toBeInTheDocument();
      expect(container.firstElementChild).not.toHaveAttribute('aria-hidden', 'true');
    });
  });

  it('routes unknown and prototype-name ids to UnknownBlock', () => {
    expect(rendererFor('mystery_widget')).toBe(UnknownBlock);
    expect(rendererFor('toString')).toBe(UnknownBlock);
    expect(rendererFor(undefined)).toBe(UnknownBlock);
    expect(rendererFor('text')).not.toBe(UnknownBlock);
  });

  it('renders the titled sandboxed map and an address search link', async () => {
    const { map } = SAMPLE_BLOCKS;
    render(<BlockRenderer block={map} />);
    const frame = await screen.findByTitle(map.label);
    expect(frame).toHaveAttribute('src', map.embedUrl);
    expect(frame).toHaveAttribute('loading', 'lazy');
    expect(frame).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin');
    expect(screen.getByText(map.address)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open in Google Maps' })).toHaveAttribute(
      'href', 'https://www.google.com/maps/search/?api=1&query=1+Test+Way',
    );
  });

  it('links to the published map when its street address is blank', async () => {
    const map = { ...SAMPLE_BLOCKS.map, label: 'Map of the convention center', address: ' ' };
    render(<BlockRenderer block={map} />);
    expect(await screen.findByTitle(map.label)).toHaveAttribute('src', map.embedUrl);
    expect(screen.getByRole('link', { name: 'Open in Google Maps' })).toHaveAttribute('href', map.embedUrl);
  });

  it('renders nothing for an invalid, unlabeled or starter map', async () => {
    const { map } = SAMPLE_BLOCKS;
    const { container, rerender } = render(<BlockRenderer block={map} />);
    await screen.findByTitle(map.label);
    rerender(<BlockRenderer block={{ ...map, embedUrl: 'https://www.google.com/maps/search?q=fixture' }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BlockRenderer block={{ ...map, label: '' }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BlockRenderer block={{ ...map, embedUrl: 'https://www.google.com/maps/embed?pb=[Replace]' }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('embeds the venue name and address and links directly to the saved short URL', async () => {
    const label = 'Test event map';
    render(<BlockRenderer block={{ blockType: 'map', useEventVenue: true, label }} />);
    const frame = await screen.findByTitle(label);
    const src = new URL(frame.getAttribute('src'));
    expect(src.origin).toBe('https://www.google.com');
    expect(src.pathname).toBe('/maps');
    expect([...src.searchParams]).toEqual([
      ['q', 'Test Hall & Annex, 100 Main Street, Somerville, NJ 08876 US'],
      ['output', 'embed'],
    ]);
    expect(screen.getByText('100 Main Street, Somerville, NJ 08876 US')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open in Google Maps' })).toHaveAttribute('href', venue.mapUrl);
  });

  it('renders a labeled box for unknown blocks in dev', () => {
    render(<BlockRenderer block={{ blockType: 'mystery_widget' }} />);
    expect(screen.getByRole('note')).toHaveTextContent('mystery_widget');
  });

  it('renders nothing for unknown blocks in production', () => {
    vi.stubEnv('DEV', false);
    const { container } = render(
      <BlockRenderer block={{ blockType: 'mystery_widget' }} />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('waits for no code for main-bundle blocks or a latest updates block', () => {
    expect(loadBlockRenderers(['text', 'richtext', 'image', 'cta', 'stat', 'fact', 'list_item', 'latest_updates', 'mystery_widget'])).toBeNull();
  });

  it('starts a lazy renderer once and draws its blocks at once after it arrives', async () => {
    vi.resetModules();
    const fresh = await import('./registry.jsx');
    const wait = fresh.loadBlockRenderers(['quote', 'quote', 'text']);
    expect(wait).toBeInstanceOf(Promise);
    const [first, second] = await wait;
    expect(first).toMatchObject({ status: 'fulfilled' });
    expect(second.value).toBe(first.value);
    expect(fresh.loadBlockRenderers(['quote'])).toBeNull();
    render(<fresh.default block={{ blockType: 'quote', text: 'Said at once', attribution: 'A reader' }} />);
    expect(screen.getByText('Said at once')).toBeInTheDocument();
  });

  it('ends the wait when a renderer fails to load, alongside one that loads', async () => {
    vi.resetModules();
    vi.doMock('./BannerBlock.jsx', () => { throw new Error('chunk failed'); });
    try {
      const fresh = await import('./registry.jsx');
      const results = await fresh.loadBlockRenderers(['banner', 'quote']);
      expect(results.map((result) => result.status)).toEqual(['rejected', 'fulfilled']);
    } finally {
      vi.doUnmock('./BannerBlock.jsx');
    }
  });

  it('loads a renderer again after an earlier load failed', async () => {
    vi.resetModules();
    let fail = true;
    vi.doMock('./QuoteBlock.jsx', async (original) => {
      if (fail) throw new Error('chunk failed');
      return original();
    });
    try {
      const fresh = await import('./registry.jsx');
      expect((await fresh.loadBlockRenderers(['quote']))[0].status).toBe('rejected');
      fail = false;
      vi.resetModules();
      render(<fresh.default block={{ blockType: 'quote', text: 'Said after a retry', attribution: 'A reader' }} />);
      expect(await screen.findByText('Said after a retry')).toBeInTheDocument();
    } finally {
      vi.doUnmock('./QuoteBlock.jsx');
    }
  });

  it('makes a route import wait for the renderers its snapshot page uses', async () => {
    vi.resetModules();
    const fresh = await import('./registry.jsx');
    const page = { default: () => null };
    const module = await fresh.withPageBlocks(() => Promise.resolve(page), 'faq')();
    expect(module).toBe(page);
    expect(fresh.loadBlockRenderers(['faq_item'])).toBeNull();
    expect(fresh.loadBlockRenderers(['quote'])).toBeInstanceOf(Promise);
  });

  it('reads the catch-all route\'s page from the address it opens at', async () => {
    vi.resetModules();
    const fresh = await import('./registry.jsx');
    window.history.pushState({}, '', '/faq');
    try {
      await fresh.withPageBlocks(() => Promise.resolve({ default: () => null }), '*')();
      expect(fresh.loadBlockRenderers(['faq_item'])).toBeNull();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('draws a block type that only live content has with its placeholder, after a route open that did not wait for it', async () => {
    vi.resetModules();
    const fresh = await import('./registry.jsx');
    const page = { default: () => null };
    await expect(fresh.withPageBlocks(() => Promise.resolve(page), 'faq')()).resolves.toBe(page);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { container } = render(<fresh.default block={{ blockType: 'quote', text: 'Added after the build', attribution: 'An organizer' }} />);
      expect(screen.queryByText('Added after the build')).toBeNull();
      expect(container.innerHTML).not.toBe('');
      expect(await screen.findByText('Added after the build')).toBeInTheDocument();
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  it('reads the demo catch-all route\'s page from the hash route', async () => {
    vi.resetModules();
    vi.doMock('../../lib/demoMode.js', () => ({ IS_DEMO: true }));
    window.history.pushState({}, '', '/#/faq?from=home');
    try {
      const fresh = await import('./registry.jsx');
      await fresh.withPageBlocks(() => Promise.resolve({ default: () => null }), '*')();
      expect(fresh.loadBlockRenderers(['faq_item'])).toBeNull();
      // A named route reads no address: the demo's snapshot renderer has none.
      vi.stubGlobal('location', undefined);
      await expect(fresh.withPageBlocks(() => Promise.resolve({ default: () => null }), 'sponsors')()).resolves.toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
      vi.doUnmock('../../lib/demoMode.js');
      window.history.pushState({}, '', '/');
    }
  });

  it('opens the route when one of its renderers fails to load', async () => {
    vi.resetModules();
    vi.doMock('./FaqItemBlock.jsx', () => { throw new Error('chunk failed'); });
    try {
      const fresh = await import('./registry.jsx');
      const page = { default: () => null };
      await expect(fresh.withPageBlocks(() => Promise.resolve(page), 'faq')()).resolves.toBe(page);
    } finally {
      vi.doUnmock('./FaqItemBlock.jsx');
    }
  });
});

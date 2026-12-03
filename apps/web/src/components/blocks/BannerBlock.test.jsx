// BannerBlock draws the home hero's look inside any page section (#1453).
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import BannerBlock from './BannerBlock.jsx';

// The Button block reads the site theme for its secondary color (issue #1668).
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({}) }));

const BANNER = {
  blockType: 'banner',
  heading: 'Join us this spring',
  text: 'Two days of talks and workshops.',
  background: 'picture',
  image: 'cms-images/abc/hall.jpg',
  alt: 'The main hall before the opening session',
  buttonLabel: 'Register',
  buttonUrl: '/register',
};

const draw = (block) => render(<MemoryRouter><BannerBlock block={block} /></MemoryRouter>);

describe('BannerBlock', () => {
  it('sets the heading, text and button in the hero composition, with the picture beside them', () => {
    const { container } = draw(BANNER);
    expect(screen.getByRole('heading', { level: 3, name: 'Join us this spring' })).toHaveClass('event-hero__title');
    expect(screen.getByText('Two days of talks and workshops.')).toHaveClass('event-hero__tagline');
    expect(screen.getByRole('link', { name: 'Register' })).toHaveClass('bg-accent');
    expect(container.querySelector('.event-hero')).toHaveClass('event-hero--illustrated');
    // Below the fold, so the picture waits instead of competing with the page's first paint.
    expect(container.querySelector('img.event-hero__art')).toHaveAttribute('loading', 'lazy');
  });

  it('puts the text and a light button on the brand color', () => {
    const { container } = draw({ ...BANNER, background: 'brand' });
    expect(container.querySelector('.banner-block')).toHaveClass('banner-block--brand');
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('link', { name: 'Register' })).toHaveClass('bg-surface', 'text-accent-strong');
  });

  it('puts the text and the same light button on the brand gradient', () => {
    const { container } = draw({ ...BANNER, background: 'gradient' });
    expect(container.querySelector('.banner-block')).toHaveClass('banner-block--gradient');
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('link', { name: 'Register' })).toHaveClass('bg-surface', 'text-accent-strong');
  });

  it('falls back to the band when the picture cannot be drawn, and drops a half-made button', () => {
    const { container } = draw({ ...BANNER, alt: ' ', buttonUrl: '' });
    expect(container.querySelector('.banner-block')).toHaveClass('banner-block--band');
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('keeps the gradient beside the picture unless the block turns it off', () => {
    const { container, unmount } = draw(BANNER);
    expect(container.querySelector('.banner-block')).not.toHaveClass('banner-block--no-gradient');
    expect(container.querySelector('.event-hero__veil')).not.toBeNull();
    unmount();
    const off = draw({ ...BANNER, gradient: false });
    expect(off.container.querySelector('.banner-block')).toHaveClass('banner-block--no-gradient');
  });

  it('keeps the site style picture width and side unless the block sets them', () => {
    const { container, unmount } = draw(BANNER);
    const plain = container.querySelector('.banner-block');
    expect(plain.className).not.toMatch(/banner-block--size-|banner-block--image-start/);
    unmount();
    const set = draw({ ...BANNER, imageSize: 'large', imageSide: 'start' });
    expect(set.container.querySelector('.banner-block')).toHaveClass('banner-block--size-large', 'banner-block--image-start');
    set.unmount();
    const odd = draw({ ...BANNER, imageSize: 'huge', imageSide: 'top' });
    expect(odd.container.querySelector('.banner-block').className).not.toMatch(/banner-block--size-|banner-block--image-start/);
  });

  it('draws nothing without a heading', () => {
    const { container } = draw({ ...BANNER, heading: '  ' });
    expect(container).toBeEmptyDOMElement();
  });
});

// AssetImage: what a missing object says, and to whom.
//
// The admin sentence ("This image could not load. Try again.") is written for
// somebody who owns the library and can fix it. On the public site the same
// sentence reaches a visitor who cannot act on it, about a file they were
// never meant to think about — a sponsor's logo, whose organization is
// already named directly under the mark. `decorative` is the caller saying
// the image carries no information of its own, and a miss is then silent
// while still holding its space in the layout.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { BRAND_UTILITY_PREFIX } from '../../test/retiredUtilityNames.js';

// The display size lookup: a speaker photo has a manifest with two copies;
// every other path has none. Real widths come from the manifest
// (lib/mediaSource.js imageSizeSrcSet).
const srcSetFor = (path) =>
  typeof path === 'string' && path.startsWith('speaker-photos/')
    ? `https://cdn.example.org/${path}-320.webp 320w, https://cdn.example.org/${path}-640.webp 640w, https://cdn.example.org/${path} 1254w`
    : null;
// The publish read one photo's manifest (scripts/generate-content.cjs).
const PUBLISHED = 'speaker-photos/spk-2/d4e5f6/lead.jpg';
const imageSizeSrcSetMock = vi.fn(async (path) => srcSetFor(path));
vi.mock('../../lib/mediaSource.js', () => ({
  assetUrl: (path) => (typeof path === 'string' && path ? `https://cdn.example.org/${path}` : null),
  formatImageSizeSrcSet: (path, read) => (read ? srcSetFor(path) : null),
  imageSizeSrcSet: (path) => imageSizeSrcSetMock(path),
  peekImageSizeSrcSet: () => undefined,
}));
vi.mock('@generated/siteContent.js', async (importOriginal) => ({
  ...await importOriginal(),
  imageSizes: { [PUBLISHED]: { width: 1254, generation: '7', copies: [[320, 320]] } },
}));

const { default: AssetImage } = await import('./AssetImage.jsx');
const { IMAGE_RETRY_DELAY_MS } = await import('../../lib/useImageRetry.js');

// The original gets one retry before it is a miss (lib/useImageRetry.js):
// an error, the retry delay, and an error on the remounted image.
function failAfterRetry(container) {
  vi.useFakeTimers();
  fireEvent.error(container.querySelector('img'));
  act(() => vi.advanceTimersByTime(IMAGE_RETRY_DELAY_MS));
  fireEvent.error(container.querySelector('img'));
}

afterEach(() => vi.useRealTimers());

describe('AssetImage', () => {
  it('renders the image for a path that resolves', () => {
    const { container } = render(<AssetImage path="branding/mark.svg" alt="A mark" />);
    const img = container.querySelector('img');
    expect(img).toHaveAttribute('src', 'https://cdn.example.org/branding/mark.svg');
    expect(img).toHaveAttribute('alt', 'A mark');
  });

  it('waits to load unless the caller names it the page\'s first visible image (issue 1938)', () => {
    const { container } = render(
      <>
        <AssetImage path="branding/first.svg" alt="" priority />
        <AssetImage path="branding/second.svg" alt="" />
      </>,
    );
    const [first, second] = container.querySelectorAll('img');
    expect(first).toHaveAttribute('fetchpriority', 'high');
    expect(first).not.toHaveAttribute('loading');
    expect(second).toHaveAttribute('loading', 'lazy');
    expect(second).not.toHaveAttribute('fetchpriority');
  });

  it('applies a size the caller states, so the box is held before the image loads', () => {
    const style = { width: 'min(600px, 100%)', aspectRatio: '600 / 200' };
    const { container } = render(<AssetImage path="branding/mark.svg" alt="" decorative style={style} />);
    const img = container.querySelector('img');
    expect(img.style.width).toBe('min(600px, 100%)');
    expect(img.style.aspectRatio).toBe('600 / 200');
  });

  it('tells an operator when the object cannot be resolved', () => {
    const { container } = render(<AssetImage path={null} alt="A mark" />);
    expect(container.textContent).toContain('This image could not load. Try again.');
  });

  it('reads the tier 2 role tokens, not the old compatibility names (issue 247)', () => {
    const { container } = render(<AssetImage path={null} alt="A mark" />);
    const missing = container.firstChild;
    expect(missing).toHaveClass('bg-surface-alt');
    expect(missing).toHaveClass('text-text-secondary');
    expect(missing.className).not.toMatch(BRAND_UTILITY_PREFIX);
  });

  it('tells an operator when the object is gone from the bucket', () => {
    const { container } = render(<AssetImage path="branding/gone.png" alt="A mark" />);
    failAfterRetry(container);
    expect(container.textContent).toContain('This image could not load. Try again.');
  });

  it('says nothing at all for a decorative miss, and keeps the space', () => {
    for (const props of [{ path: null }, { path: '' }]) {
      const { container, unmount } = render(<AssetImage {...props} alt="" decorative />);
      expect(container.textContent).toBe('');
      // The slot is still in the document — the layout around it sizes the
      // box, so collapsing to nothing would pull the wall together.
      const slot = container.firstChild;
      expect(slot).not.toBeNull();
      expect(slot).toHaveAttribute('aria-hidden', 'true');
      unmount();
    }
  });

  it('says nothing when a decorative image fails to load either', () => {
    const { container } = render(<AssetImage path="branding/gone.png" alt="" decorative />);
    failAfterRetry(container);
    expect(container.textContent).toBe('');
    expect(container.firstChild).toHaveAttribute('aria-hidden', 'true');
  });

  // Issue #333: a caller that states the slot's size gets the display
  // sizes, each listed at its real width. The original stays the src.
  describe('display sizes', () => {
    const PHOTO = 'speaker-photos/spk-1/a1b2c3/face.jpg';
    const sized = async (container) => {
      await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('srcset'));
      return container.querySelector('img');
    };

    it('offers the sizes with the slot width the caller states', async () => {
      const { container } = render(<AssetImage path={PHOTO} alt="" sizes="14rem" />);
      const img = await sized(container);
      expect(img).toHaveAttribute('src', `https://cdn.example.org/${PHOTO}`);
      expect(img).toHaveAttribute('sizes', '14rem');
      expect(img.getAttribute('srcset')).toContain(' 320w');
      expect(img.getAttribute('srcset')).toContain(`${PHOTO} 1254w`);
    });

    it('starts no download until it knows the sizes', () => {
      // A src before the srcset would fetch the full original first.
      const { container } = render(<AssetImage path={PHOTO} alt="Rae" sizes="14rem" />);
      const img = container.querySelector('img');
      expect(img).not.toHaveAttribute('src');
      expect(img).toHaveAttribute('alt', 'Rae');
    });

    it('starts the download at the first render when the publish read the sizes', () => {
      // #1938: the first visible photo must not wait for a manifest round trip.
      imageSizeSrcSetMock.mockClear();
      const { container } = render(<AssetImage path={PUBLISHED} alt="" sizes="14rem" priority />);
      const img = container.querySelector('img');
      expect(img).toHaveAttribute('src', `https://cdn.example.org/${PUBLISHED}`);
      expect(img.getAttribute('srcset')).toContain(' 320w');
      expect(img).toHaveAttribute('fetchpriority', 'high');
      expect(img.style.visibility).toBe('');
      expect(imageSizeSrcSetMock).not.toHaveBeenCalled();
    });

    it('offers no sizes when the caller states no slot width', () => {
      // An editor preview shows an upload seconds old, before its sizes
      // exist, so the default stays the original alone.
      const { container } = render(<AssetImage path={PHOTO} alt="" />);
      const img = container.querySelector('img');
      expect(img).toHaveAttribute('src', `https://cdn.example.org/${PHOTO}`);
      expect(img).not.toHaveAttribute('srcset');
      expect(img).not.toHaveAttribute('sizes');
    });

    it('shows the original when a path has no sizes', async () => {
      const { container } = render(<AssetImage path="branding/a/mark.png" alt="" sizes="10rem" />);
      await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src'));
      expect(container.querySelector('img')).not.toHaveAttribute('srcset');
    });

    it('falls back to the original when a size fails to load', async () => {
      const { container } = render(<AssetImage path={PHOTO} alt="" sizes="14rem" decorative />);
      fireEvent.error(await sized(container));
      const img = container.querySelector('img');
      expect(img).not.toBeNull();
      expect(img).not.toHaveAttribute('srcset');
      expect(img).toHaveAttribute('src', `https://cdn.example.org/${PHOTO}`);
    });

    it('reports a miss only when the original fails too', async () => {
      const { container } = render(<AssetImage path={PHOTO} alt="Rae" sizes="14rem" />);
      fireEvent.error(await sized(container));
      failAfterRetry(container);
      expect(container.querySelector('img')).toBeNull();
      expect(container.textContent).toContain('This image could not load. Try again.');
    });

    it('tries the sizes again for a new path', async () => {
      const { container, rerender } = render(<AssetImage path={PHOTO} alt="" sizes="14rem" />);
      fireEvent.error(await sized(container));
      rerender(<AssetImage path="speaker-photos/spk-1/d4e5f6/face.jpg" alt="" sizes="14rem" />);
      await waitFor(() => expect(container.querySelector('img').getAttribute('srcset')).toContain('d4e5f6'));
    });
  });
});

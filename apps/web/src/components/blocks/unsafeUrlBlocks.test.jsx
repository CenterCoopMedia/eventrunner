// Regression test for the CMS url-field XSS gap: cta, link_group, and image
// blocks all render a CMS-authored `url` field into an href/src. Nothing
// server-side validates the scheme (functions/src/cms/content.cjs only
// rejects reserved keys), so each renderer must refuse to render an unsafe
// scheme itself, the same way sanitizeHtml.js already does for richtext
// links.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { readyManifest, stubManifests } from '../../test/imageSizeManifests.js';
import { resetImageSizeCacheForTest } from '../../lib/mediaSource.js';
import { MemoryRouter } from 'react-router';
import CtaBlock from './CtaBlock.jsx';
import LinkGroupBlock from './LinkGroupBlock.jsx';
import ImageBlock from './ImageBlock.jsx';

// The Button block reads the site theme for its secondary color (issue #1668).
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({}) }));

const UNSAFE_URLS = ['javascript:alert(1)', ' JAVASCRIPT:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)'];

vi.mock('@generated/siteContent.js', async (importOriginal) => ({
  ...await importOriginal(),
  imageDimensions: { 'cms-images/fixture/hall.jpg': { width: 1200, height: 800 } },
}));

describe('CtaBlock', () => {
  it('renders nothing for an unsafe url', () => {
    for (const url of UNSAFE_URLS) {
      const { container, unmount } = render(<CtaBlock block={{ url, label: 'Go' }} />);
      expect(container.innerHTML).toBe('');
      unmount();
    }
  });

  it('renders a link for a safe url', () => {
    const { getByRole } = render(<CtaBlock block={{ url: 'https://example.org', label: 'Go' }} />);
    expect(getByRole('link')).toHaveAttribute('href', 'https://example.org');
  });

  it('renders an external link with rel="noreferrer" even when not marked external', () => {
    const { getByRole } = render(<CtaBlock block={{ url: 'https://example.org', label: 'Go' }} />);
    const link = getByRole('link');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(link).not.toHaveAttribute('target');
  });

  it('opens a new tab only when the block is marked external', () => {
    const { getByRole } = render(
      <CtaBlock block={{ url: 'https://example.org', label: 'Go', external: true }} />,
    );
    const link = getByRole('link');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });

  it('renders an in-app route through the router Link, not a page-reloading anchor', () => {
    // The regression this covers: the public click-through demo runs
    // under HashRouter (main.jsx), where a raw href="/schedule" 404s
    // instead of navigating within the app.
    const { getByRole } = render(
      <MemoryRouter>
        <CtaBlock block={{ url: '/schedule', label: 'See the schedule' }} />
      </MemoryRouter>,
    );
    const link = getByRole('link');
    expect(link).toHaveAttribute('href', '/schedule');
    // A router Link, unlike a plain anchor pointed at the same path, never
    // sets target or rel — there is no new tab and no window.opener to sever.
    expect(link).not.toHaveAttribute('target');
    expect(link).not.toHaveAttribute('rel');
  });
});

describe('LinkGroupBlock', () => {
  it('renders nothing for an unsafe url', () => {
    for (const url of UNSAFE_URLS) {
      const { container, unmount } = render(
        <ul>
          <LinkGroupBlock block={{ url, label: 'Go' }} />
        </ul>,
      );
      expect(container.querySelector('a')).toBeNull();
      unmount();
    }
  });

  it('renders a link for a safe url', () => {
    const { getByRole } = render(
      <ul>
        <LinkGroupBlock block={{ url: 'mailto:hi@example.org', label: 'Mail us' }} />
      </ul>,
    );
    expect(getByRole('link')).toHaveAttribute('href', 'mailto:hi@example.org');
  });

  it('marks an external anchor rel="noreferrer"', () => {
    const { getByRole } = render(
      <ul>
        <LinkGroupBlock block={{ url: 'https://example.org/photos', label: 'Photos' }} />
      </ul>,
    );
    expect(getByRole('link')).toHaveAttribute('rel', 'noreferrer');
  });

  it('renders an in-app route through the router Link, not a page-reloading anchor', () => {
    const { getByRole } = render(
      <MemoryRouter>
        <ul>
          <LinkGroupBlock block={{ url: '/schedule', label: 'Browse the schedule' }} />
        </ul>
      </MemoryRouter>,
    );
    const link = getByRole('link');
    expect(link).toHaveAttribute('href', '/schedule');
    expect(link).not.toHaveAttribute('rel');
  });
});

describe('ImageBlock', () => {
  it('resolves bundled demo images under a nested deployment base', () => {
    vi.stubEnv('BASE_URL', '/eventrunner/');
    try {
      const { getByRole } = render(<ImageBlock block={{ url: 'demo/summit-gathering.webp', alt: 'Summit' }} />);
      expect(getByRole('img')).toHaveAttribute('src', '/eventrunner/demo/summit-gathering.webp');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('renders nothing for an unsafe url', () => {
    for (const url of UNSAFE_URLS) {
      const { container, unmount } = render(<ImageBlock block={{ url, alt: 'x' }} />);
      expect(container.innerHTML).toBe('');
      unmount();
    }
  });

  it('renders an image for a safe url', () => {
    const { getByRole } = render(<ImageBlock block={{ url: 'https://example.org/i.png', alt: 'x' }} />);
    expect(getByRole('img')).toHaveAttribute('src', 'https://example.org/i.png');
    expect(getByRole('img')).not.toHaveAttribute('height');
  });

  it('reserves the snapshot dimensions before the manifest resolves and through original fallback', async () => {
    const url = 'cms-images/fixture/hall.jpg';
    resetImageSizeCacheForTest();
    stubManifests({ [url]: { ...readyManifest(url, 1200), height: 800 } });
    try {
      const { container, getByRole, rerender } = render(<ImageBlock block={{ url, alt: 'Hall', size: 'small' }} />);
      const pendingImage = container.querySelector('img');
      expect(pendingImage).not.toHaveAttribute('src');
      expect(pendingImage).toHaveAttribute('width', '1200');
      expect(pendingImage).toHaveAttribute('height', '800');
      expect(pendingImage.style.aspectRatio).toBe('1200 / 800');
      await waitFor(() => expect(getByRole('img', { name: 'Hall' })).toHaveAttribute('srcset'));

      const img = getByRole('img', { name: 'Hall' });
      fireEvent.error(img);
      expect(img).not.toHaveAttribute('srcset');
      expect(img.getAttribute('src')).toContain(encodeURIComponent(url));
      expect(img).toHaveAttribute('height', '800');
      expect(img).toHaveAttribute('loading', 'lazy');

      rerender(<ImageBlock block={{ url: 'https://example.org/replacement.jpg', alt: 'Replacement' }} />);
      expect(getByRole('img', { name: 'Replacement' })).not.toHaveAttribute('height');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The picker stores this shape (admin/components/media/ImagePicker.jsx);
  // as a relative src it fetched the site's HTML, not the picture.
  it('resolves a library path to the bucket', async () => {
    resetImageSizeCacheForTest();
    stubManifests({ 'cms-images/a1b2c3/hall.jpg': readyManifest('cms-images/a1b2c3/hall.jpg', 1500) });
    try {
      const { getByRole } = render(<ImageBlock block={{ url: 'cms-images/a1b2c3/hall.jpg', alt: 'x' }} />);
      await waitFor(() => expect(getByRole('img', { name: 'x' })).toHaveAttribute('srcset'));
      const img = getByRole('img', { name: 'x' });
      expect(img).toHaveAttribute('sizes', '100vw');
      expect(img.getAttribute('src')).toContain('firebasestorage.googleapis.com');
      expect(img.getAttribute('src')).toContain(encodeURIComponent('cms-images/a1b2c3/hall.jpg'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['small', 320], ['medium', 640], ['large', 1280], ['full', 1920],
  ])('uses the %s figure cap and responsive slot width', async (size, width) => {
    const url = 'cms-images/a1b2c3/hall.jpg';
    resetImageSizeCacheForTest();
    stubManifests({ [url]: readyManifest(url, 2400) });
    try {
      const { getByRole, getByText } = render(<ImageBlock block={{ url, size, alignment: 'right', alt: 'Hall', caption: 'Main hall' }} />);
      await waitFor(() => expect(getByRole('img', { name: 'Hall' })).toHaveAttribute('srcset'));
      // The caption module can replace the Suspense fallback while waitFor resolves.
      const img = getByRole('img', { name: 'Hall' });
      const figure = img.closest('figure');
      expect(figure.style.maxWidth).toBe(`min(100%, ${width}px)`);
      expect(figure).toHaveClass('ml-auto');
      expect(getByText('Main hall').closest('figure')).toBe(figure);
      expect(img).toHaveAttribute('sizes', `(max-width: ${width}px) 100vw, ${width}px`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('aligns the image within its figure when the original has no responsive copies', () => {
    const { getByRole } = render(<ImageBlock block={{
      url: 'https://example.org/small.png', size: 'large', alignment: 'right', alt: 'Hall', caption: 'A wide caption',
    }} />);
    const img = getByRole('img', { name: 'Hall' });
    expect(img).not.toHaveAttribute('srcset');
    expect(img).toHaveClass('ml-auto');
    expect(img.closest('figure')).toHaveClass('ml-auto', 'wrap-anywhere');
  });
});

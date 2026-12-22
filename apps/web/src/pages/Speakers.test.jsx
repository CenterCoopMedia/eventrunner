// The public speaker directory renders the `speakers_public` projection
// (ADR 0001, decision 8; issue #20): the snapshot the bundle ships holds only the
// public-safe fields, and a speaker who is not `approved` has no document
// there at all — so there is no visibility filter for this page to apply,
// and no private field for it to accidentally render.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { readyManifest, stubManifests, TEST_GENERATION } from '../test/imageSizeManifests.js';
import { resetImageSizeCacheForTest } from '../lib/mediaSource.js';
import { MemoryRouter } from 'react-router';

const here = path.dirname(fileURLToPath(import.meta.url));
// jsdom applies no CSS, so the portrait's own shape is asserted against the
// stylesheet (the device components/editorial/stamp.test.js uses).
const indexCss = fs.readFileSync(path.resolve(here, '..', 'index.css'), 'utf8');

let speakers;
let pageDoc = null;
vi.mock('../contexts/ContentContext.jsx', () => ({
  // The page shell reads the cmsPages document for its layout and its
  // slot sections (components/SystemPage.jsx); this directory states no
  // sections, and states a layout only where a test sets one.
  useContent: () => ({ speakers, getPage: () => pageDoc, getSectionBlocks: () => [] }),
}));
let features = { speakers: true };
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features }),
}));

import Speakers from './Speakers.jsx';

function renderSpeakers() {
  return render(
    <MemoryRouter>
      <Speakers />
    </MemoryRouter>,
  );
}

const PROJECTED = {
  id: 'rae-okonkwo',
  firstName: 'Rae',
  lastName: 'Okonkwo',
  displayName: 'Rae Okonkwo',
  slug: 'rae-okonkwo',
  bio: 'Community reporter.',
  headshotPath: 'speakers/rae.jpg',
  organization: '[Demo] Cooperative',
  jobTitle: 'Editor',
  socialHandles: {},
};

describe('Speakers', () => {
  it('renders the projected display name, affiliation, and bio', () => {
    speakers = [PROJECTED];
    renderSpeakers();
    expect(screen.getByRole('heading', { level: 2, name: 'Rae Okonkwo' })).toBeInTheDocument();
    expect(screen.getByText('Editor, [Demo] Cooperative')).toBeInTheDocument();
    expect(screen.getByText('Community reporter.')).toBeInTheDocument();
  });

  it('shows each speaker pronouns under the name, outside the heading', () => {
    speakers = [{ ...PROJECTED, pronouns: 'they/them' }];
    renderSpeakers();
    expect(screen.getByRole('heading', { level: 2, name: 'Rae Okonkwo' })).toBeInTheDocument();
    expect(screen.getByText('they/them')).toBeInTheDocument();
  });

  it('renders a speaker with no affiliation or bio without empty lines', () => {
    speakers = [{ ...PROJECTED, organization: '', jobTitle: '', bio: '' }];
    const { container } = renderSpeakers();
    expect(screen.getByRole('heading', { level: 2, name: 'Rae Okonkwo' })).toBeInTheDocument();
    expect(container.querySelectorAll('li p')).toHaveLength(0);
  });

  it('renders the same entries in columns when the page states a grid', () => {
    // `arrangement` changes the shape of the directory, never what it holds
    // (brief §6.1). Every entry is still a hairline-opened row, and no cell
    // becomes a card.
    speakers = [PROJECTED, { ...PROJECTED, id: 'second', slug: 'second', displayName: 'Second' }];
    pageDoc = { id: 'speakers', layout: { arrangement: 'grid' } };
    const { container } = renderSpeakers();
    pageDoc = null;
    expect(container.querySelector('ul').className).toContain('sm:grid-cols-2');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    for (const row of container.querySelectorAll('li')) {
      // The rule between entries is the plate's own, read from the directory
      // contract (components/editorial: the `directory` contract).
      expect(row.className).toContain('portrait-shelf__plate');
      expect(row.className).not.toContain('rounded');
    }
  });

  it('runs the shelf three across at lg and four at xl', () => {
    // The shelf is set on the stage (2026-09-10 vocabulary expansion), and
    // the stage is wide enough for a fourth plate at xl. Below those two
    // steps it is two across and then one.
    speakers = [PROJECTED];
    pageDoc = { id: 'speakers', layout: { arrangement: 'grid' } };
    const { container } = renderSpeakers();
    pageDoc = null;
    const shelf = container.querySelector('ul').className;
    expect(shelf).toContain('lg:grid-cols-3');
    expect(shelf).toContain('xl:grid-cols-4');
  });

  it('sets the reading list on the stage', () => {
    speakers = [PROJECTED];
    const { container } = renderSpeakers();
    expect(container.querySelector('ul').className).toBe('portrait-shelf mt-lg portrait-shelf--beside');
  });

  it('draws initials in the frame of a speaker with no headshot beside one who has a photo (issue 1737)', () => {
    speakers = [
      { ...PROJECTED, headshotPath: null },
      { ...PROJECTED, id: 'with-photo', slug: 'with-photo', displayName: 'With Photo', headshotPath: 'speakers/with.jpg' },
    ];
    const { container } = renderSpeakers();
    const rows = [...container.querySelectorAll('li')];
    const missing = rows.find((row) => row.textContent.includes('Rae Okonkwo'));
    const present = rows.find((row) => row.textContent.includes('With Photo'));
    expect(missing.querySelector('.portrait-shelf__frame')).toHaveTextContent('RO');
    expect(missing.querySelector('.portrait-shelf__frame')).toHaveAttribute('aria-hidden', 'true');
    expect(missing.querySelector('img')).toBeNull();
    expect(missing.className).toBe(present.className);
    expect(screen.getByRole('link', { name: 'Rae Okonkwo' })).toHaveAttribute('href', '/speakers/rae-okonkwo');
    expect(present.querySelector('.portrait-shelf__frame')).not.toBeNull();
    expect(container.querySelector('.portrait-shelf')).toHaveClass('portrait-shelf--beside');
  });

  it('draws no frame on a shelf where nobody has a photo (issue 449)', () => {
    speakers = [{ ...PROJECTED, headshotPath: null }];
    const { container } = renderSpeakers();
    expect(container.querySelector('.portrait-shelf__frame')).toBeNull();
    expect(container.querySelector('.portrait-shelf').className).toBe('portrait-shelf mt-lg');
  });

  it('loads the first photo at once and leaves the rest lazy (issue 1938)', () => {
    speakers = [
      { ...PROJECTED, headshotPath: null },
      { ...PROJECTED, id: 'first-photo', slug: 'first-photo', headshotPath: 'speakers/first.jpg' },
      { ...PROJECTED, id: 'second-photo', slug: 'second-photo', headshotPath: 'speakers/second.jpg' },
    ];
    const { container } = renderSpeakers();
    const [first, second] = container.querySelectorAll('.portrait-shelf__frame img');
    expect(first).toHaveAttribute('fetchpriority', 'high');
    expect(first).not.toHaveAttribute('loading');
    expect(second).toHaveAttribute('loading', 'lazy');
    expect(container.querySelectorAll('img[fetchpriority="high"]')).toHaveLength(1);
  });

  it('frames a portrait square, never a circle', () => {
    // interface guidelines, User interface: a portrait is square on the
    // brand radius. The size comes from the stylesheet, so that is where
    // the shape is asserted.
    speakers = [PROJECTED];
    const { container } = renderSpeakers();
    expect(container.querySelector('.portrait-shelf__frame')).not.toBeNull();
    // The proportion is the directory contract's token, square by default
    // (design/tokens/components.json).
    expect(indexCss).toMatch(/\.portrait-shelf__frame \{[^}]*aspect-ratio: var\(--directory-portrait-aspect\);/);
    expect(indexCss).not.toMatch(/\.portrait-shelf__frame \{[^}]*border-radius: 50%/);
  });

  // Issue #333: a portrait offers the display sizes at the width its
  // plate takes, so a phone does not download the full upload.
  describe('display sizes', () => {
    const SIZED = 'speaker-photos/rae-okonkwo/a1b2c3/face.jpg';
    afterEach(() => vi.unstubAllGlobals());

    it('offers display sizes at the reading list width', async () => {
      resetImageSizeCacheForTest();
      stubManifests({ [SIZED]: readyManifest(SIZED, 1254) });
      speakers = [{ ...PROJECTED, headshotPath: SIZED }];
      const { container } = renderSpeakers();
      const img = container.querySelector('.portrait-shelf__frame img');
      await waitFor(() => expect(img).toHaveAttribute('srcset'));
      expect(img).toHaveAttribute('sizes', '(min-width: 40rem) 14rem, 6rem');
      expect(img.getAttribute('srcset')).toContain(
        `${encodeURIComponent(`speaker-photos/rae-okonkwo/a1b2c3/_sizes/${TEST_GENERATION}/320.webp`)}?alt=media 320w`,
      );
      expect(img.getAttribute('src')).toContain(encodeURIComponent(SIZED));
    });

    it('offers display sizes at the shelf column width', async () => {
      resetImageSizeCacheForTest();
      stubManifests({ [SIZED]: readyManifest(SIZED, 1254) });
      speakers = [{ ...PROJECTED, headshotPath: SIZED }];
      pageDoc = { id: 'speakers', layout: { arrangement: 'grid' } };
      const { container } = renderSpeakers();
      pageDoc = null;
      const img = container.querySelector('.portrait-shelf__frame img');
      await waitFor(() => expect(img).toHaveAttribute('srcset'));
      expect(img).toHaveAttribute(
        'sizes',
        '(min-width: 80rem) 17rem, (min-width: 64rem) 33vw, (min-width: 40rem) 50vw, 6rem',
      );
    });
  });

  it('runs one entry per row by default', () => {
    speakers = [PROJECTED];
    const { container } = renderSpeakers();
    expect(container.querySelector('ul').className).not.toContain('grid-cols');
  });

  it('shows the not-announced empty state when the projection is empty', () => {
    speakers = [];
    renderSpeakers();
    expect(screen.getByText('Speakers have not been announced yet')).toBeInTheDocument();
  });

  it('renders a ruled directory, not a profile-card grid', () => {
    // Design brief §2.1: a rule replaces a card border, and the public
    // directory is a hairline-separated list rather than a grid of boxes.
    speakers = [PROJECTED];
    const { container } = renderSpeakers();
    const entry = container.querySelector('li');
    // The rule between entries is drawn by the plate's own rule, which reads
    // the directory contract, so no border utility sits on the element.
    expect(entry).toHaveClass('portrait-shelf__plate');
    expect(indexCss).toMatch(/\.portrait-shelf__plate \{[^}]*border-block-start: var\(--directory-rule-width\)/);
    expect(entry.className).not.toContain('rounded-brand-lg');
    expect(container.querySelector('ul').className).not.toContain('sm:grid-cols-2');
  });

  it('sets the name in the heading face and the affiliation in the data face', () => {
    speakers = [PROJECTED];
    renderSpeakers();
    expect(screen.getByRole('heading', { level: 2, name: 'Rae Okonkwo' })).toHaveClass(
      'font-heading',
    );
    // The credit line is a specimen label (brief §4.5) — a ruled block in
    // Field Guide, the same plain caption line everywhere else — so the
    // data face sits on the field, and the value is the text inside it.
    expect(screen.getByText('Editor, [Demo] Cooperative').closest('p')).toHaveClass(
      'specimen-label__field',
      'font-data',
    );
  });

  it('gates on the speakers feature flag', () => {
    speakers = [PROJECTED];
    features = { speakers: false };
    renderSpeakers();
    expect(screen.getByText('This event doesn’t have a public speaker directory')).toBeInTheDocument();
    features = { speakers: true };
  });
});

// SponsorWall and SponsorStrip (M7 issue 10).
//
// The wall itself is the one the sponsors page has always drawn — its own
// rules are held by src/pages/Sponsors.test.jsx, which renders this
// component through that page. What is new, and what this file holds, is
// the home page's strip around it: the same wall, the same published
// organizations, and the three ways it must render nothing at all rather
// than a heading over an empty acknowledgement.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { render as testingRender, screen, waitFor, within } from '@testing-library/react';
import { readyManifest, stubManifests, TEST_GENERATION } from '../test/imageSizeManifests.js';
import { resetImageSizeCacheForTest } from '../lib/mediaSource.js';

import { MemoryRouter } from 'react-router';

// jsdom applies no CSS, so the mark's fill is asserted on the stylesheet.
const indexCss = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.css'),
  'utf8',
);

const render = (ui) => testingRender(<MemoryRouter>{ui}</MemoryRouter>);

let organizationsData;

vi.mock('../contexts/ContentContext.jsx', () => ({
  useContent: () => ({ organizationsData }),
}));

const { SponsorStrip, default: SponsorWall, groupByTier, visibleOrganizations } = await import(
  './SponsorWall.jsx'
);
const { NEW_TAB_NOTE } = await import('./ExternalLink.jsx');

const org = (id, name, tier, extra = {}) => ({
  id,
  name,
  tier,
  url: `https://${id}.example.org`,
  visible: true,
  ...extra,
});

// Two tiers in the operator's own order: the first tier listed is the one
// whose marks are drawn largest, whatever its name happens to be.
const PUBLISHED = [
  org('one', 'First Supporter', 'Presenting'),
  org('two', 'Second Supporter', 'Presenting'),
  org('three', 'Third Supporter', 'Partner'),
];

describe('visibleOrganizations', () => {
  it('keeps only what an operator has published, and survives a missing list', () => {
    expect(visibleOrganizations([...PUBLISHED, org('four', 'Hidden', 'Partner', { visible: false })]))
      .toHaveLength(3);
    expect(visibleOrganizations(undefined)).toEqual([]);
  });

  // The committed snapshot arrives sorted by `order`; the runtime listener
  // does not — Firestore hands the documents back in its own query order.
  // The wall reads position as standing, so an unsorted list would regroup
  // the tiers and resize the marks behind the operator's back.
  it('puts the organizations back in the operator’s order, whatever order they arrive in', () => {
    const reversed = [
      org('two', 'Second Supporter', 'Partner', { order: 2 }),
      org('one', 'First Supporter', 'Presenting', { order: 1 }),
    ];
    expect(visibleOrganizations(reversed).map((o) => o.id)).toEqual(['one', 'two']);
  });

  it('breaks a tie on the id, so an unset order is still a stable order', () => {
    const tied = [org('c', 'C', 'Gold'), org('a', 'A', 'Gold'), org('b', 'B', 'Gold', { order: 0 })];
    expect(visibleOrganizations(tied).map((o) => o.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('groupByTier', () => {
  it('groups in the order the operator listed them, keeping their exact labels', () => {
    expect(groupByTier(PUBLISHED).map((g) => [g.tier, g.members.length])).toEqual([
      ['Presenting', 2],
      ['Partner', 1],
    ]);
    // "Gold" and "gold" are two labels somebody typed differently, and
    // folding them together would silently rewrite one of them.
    expect(groupByTier([org('a', 'A', 'Gold'), org('b', 'B', 'gold')])).toHaveLength(2);
  });

  it('heads an untiered group rather than leaving it nameless', () => {
    expect(groupByTier([org('a', 'A', null)])[0].tier).toBe('Supporters');
  });
});

describe('SponsorWall', () => {
  // The step VALUES are set for the stage and may be retuned with it; what
  // must hold is that the mark is built from the spacing scale and that a
  // higher tier gets a bigger mark. Pinning the literals made a retune a
  // test failure rather than a design decision.
  /** @param {Element} wall @returns {number} the mark's multiple of the scale */
  const markStep = (wall) => {
    const value = wall.style.getPropertyValue('--logo-wall-mark-size');
    const found = /^calc\(var\(--space-3xl\) \* ([\d.]+)\)$/.exec(value);
    expect(found, value).not.toBeNull();
    return Number(found[1]);
  };

  it('sizes each tier group by its rank in the operator’s own order', () => {
    const { container } = render(<SponsorWall organizations={PUBLISHED} />);
    const walls = [...container.querySelectorAll('.logo-wall')];
    expect(walls).toHaveLength(2);
    expect(markStep(walls[0])).toBeGreaterThan(markStep(walls[1]));
  });

  it('loads the first logo at once only on the page the wall opens (issue 1938)', () => {
    // The first tier has no logo, so the first logo is in the next tier.
    const logos = [
      org('bare', 'No Logo', 'Presenting'),
      org('first', 'First Logo', 'Partner', { logoPath: 'branding/first.png' }),
      org('second', 'Second Logo', 'Partner', { logoPath: 'branding/second.png' }),
    ];
    const page = render(<SponsorWall organizations={logos} leadsPage />).container;
    const [first, second] = page.querySelectorAll('.logo-wall__mark img');
    expect(first).toHaveAttribute('fetchpriority', 'high');
    expect(first).not.toHaveAttribute('loading');
    expect(second).toHaveAttribute('loading', 'lazy');

    const strip = render(<SponsorWall organizations={logos} />).container;
    expect(strip.querySelectorAll('img[fetchpriority]')).toHaveLength(0);
    expect(strip.querySelectorAll('img[loading="lazy"]')).toHaveLength(2);
  });

  it('takes the heading level and the id namespace its caller states', () => {
    const { container } = render(
      <SponsorWall organizations={PUBLISHED} level={3} idPrefix="home-tier" />,
    );
    expect(container.querySelector('#home-tier-0').tagName).toBe('H3');
    // A name sits UNDER its tier in the outline, so it follows the tier's
    // level rather than being fixed at one. The heading's text now ends in
    // the link's hidden new-tab sentence, so the visible name is its start.
    expect(container.querySelector('.logo-wall h4').textContent).toBe(
      `First Supporter (${NEW_TAB_NOTE})`,
    );
  });

  // A mark is decorative: the organization's name is printed directly under
  // it and links to the same place. So a logo file that has gone from the
  // bucket must not print the media library's own miss sentence onto a
  // public page — that sentence is addressed to an operator, and a visitor
  // can do nothing with it. The frame keeps its size, so the wall does not
  // pull together around the gap.
  it('says nothing to a visitor when a mark’s file is gone, and keeps the frame', () => {
    organizationsData = undefined;
    const { container } = render(
      <SponsorWall
        organizations={[org('one', 'First Supporter', 'Presenting', { logoPath: 'gone/mark.png' })]}
      />,
    );
    expect(container.textContent).not.toContain('missing from storage');
    const frame = container.querySelector('.logo-wall__mark');
    expect(frame).not.toBeNull();
    expect(frame.textContent).toBe('');
    // The name is still there — the acknowledgement survives the lost file.
    // The name is a prefix match because the link's own name now carries
    // the new-tab sentence after it (components/ExternalLink.jsx).
    expect(screen.getByRole('link', { name: /^First Supporter\b/ })).toBeInTheDocument();
  });

  it('keeps an empty box for a name with no logo only beside logos, and not where large marks stack', () => {
    const { container } = render(<SponsorWall organizations={[
      org('one', 'First', 'Presenting'),
      org('two', 'Second', 'Partner', { logoPath: 'branding/two.png' }),
      org('three', 'Third', 'Partner'),
      org('four', 'Fourth', 'Supporter', { logoPath: 'branding/four.png' }),
      org('five', 'Fifth', 'Supporter'),
    ]} />);
    const marks = [...container.querySelectorAll('.logo-wall > li')].map((item) => item.querySelector('.logo-wall__mark')?.className ?? null);
    expect(marks).toEqual([null, 'logo-wall__mark', 'logo-wall__mark max-[416px]:hidden', 'logo-wall__mark', 'logo-wall__mark']);
  });

  // Issue #333: a mark offers the display sizes at its tier's width, so a
  // wall of logos does not download every original upload.
  it('offers each mark the display sizes at its tier width', async () => {
    organizationsData = undefined;
    resetImageSizeCacheForTest();
    stubManifests({
      'cms-images/a1b2c3/one.png': readyManifest('cms-images/a1b2c3/one.png', 2060),
      'cms-images/d4e5f6/two.png': readyManifest('cms-images/d4e5f6/two.png', 800),
    });
    const { container } = render(
      <SponsorWall
        organizations={[
          org('one', 'First Supporter', 'Presenting', { logoPath: 'cms-images/a1b2c3/one.png' }),
          org('two', 'Second Supporter', 'Partner', { logoPath: 'cms-images/d4e5f6/two.png' }),
        ]}
      />,
    );
    const [first, second] = [...container.querySelectorAll('.logo-wall__mark img')];
    await waitFor(() => expect(second).toHaveAttribute('srcset'));
    expect(first.getAttribute('srcset')).toContain(
      `${encodeURIComponent(`cms-images/a1b2c3/_sizes/${TEST_GENERATION}/320.webp`)}?alt=media 320w`,
    );
    expect(second.getAttribute('srcset')).toContain(' 800w');
    expect(second.getAttribute('srcset')).not.toContain('1280w');
    expect(first).toHaveAttribute('sizes', '15rem');
    expect(second).toHaveAttribute('sizes', '12rem');
    vi.unstubAllGlobals();
  });

  it('fits each mark inside its box, whatever size file it loads', () => {
    // A display size can be smaller than the srcset width it is listed at,
    // when the upload itself was smaller. Sizing the mark by its box, not
    // by the file, draws every logo the same way either way. A max- bound
    // alone is not enough, so the plain properties are what is asserted.
    expect(indexCss).not.toMatch(/\.logo-wall__mark > img \{[^}]*max-inline-size/);
    expect(indexCss).toMatch(
      /\.logo-wall__mark > img \{[^}]*\s\sinline-size: 100%;[^}]*\s\sblock-size: 100%;[^}]*object-fit: contain;/,
    );
  });

  // The wall is the one place a reader meets a run of outbound links one
  // after another, so a silent change of context is hardest to recover
  // from here: a reader who has followed three of them and presses Back
  // is three tabs deep with no history in any of them (issue 236).
  it('says that a supporter’s link opens a new tab', () => {
    render(<SponsorWall organizations={PUBLISHED} />);
    const link = screen.getByRole('link', { name: /^First Supporter\b/ });
    expect(link).toHaveAccessibleName(`First Supporter (${NEW_TAB_NOTE})`);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });
});

describe('SponsorStrip', () => {
  it('draws the tiered wall under the section’s own heading', () => {
    organizationsData = PUBLISHED;
    render(<SponsorStrip id="section-sponsors" title="Sponsors" lede="Thank you." />);
    const section = screen.getByRole('region', { name: 'Sponsors' });
    expect(within(section).getByText('Thank you.')).toBeInTheDocument();
    // Tier order is the operator's order, and every published
    // organization is acknowledged.
    const tiers = within(section)
      .getAllByRole('heading', { level: 3 })
      .map((node) => node.textContent);
    expect(tiers).toEqual(['Presenting', 'Partner']);
    for (const name of ['First Supporter', 'Second Supporter', 'Third Supporter']) {
      expect(
        within(section).getByRole('link', { name: new RegExp(`^${name}\\b`) }),
      ).toBeInTheDocument();
    }
  });

  // The strip reads whatever the runtime listener last handed the context,
  // and that is Firestore's query order, not the operator's. The tier heads
  // and the mark sizes both come out of position, so this is the difference
  // between "Presenting" being the largest wall and it being the second one.
  it('draws the operator’s order even when the runtime documents arrive reversed', () => {
    organizationsData = [
      org('three', 'Third Supporter', 'Partner', { order: 3 }),
      org('two', 'Second Supporter', 'Presenting', { order: 2 }),
      org('one', 'First Supporter', 'Presenting', { order: 1 }),
    ];
    const { container } = render(<SponsorStrip id="section-sponsors" title="Sponsors" />);
    const section = screen.getByRole('region', { name: 'Sponsors' });
    expect(
      within(section)
        .getAllByRole('heading', { level: 3 })
        .map((node) => node.textContent),
    ).toEqual(['Presenting', 'Partner']);
    // The first group is the operator's first, so it is the one drawn largest.
    expect(
      container.querySelector('.logo-wall').style.getPropertyValue('--logo-wall-mark-size'),
    ).toBe('calc(var(--space-3xl) * 2.5)');
    expect(
      [...container.querySelectorAll('.logo-wall h4')].map((node) => node.textContent),
    ).toEqual(
      ['First Supporter', 'Second Supporter', 'Third Supporter'].map(
        (name) => `${name} (${NEW_TAB_NOTE})`,
      ),
    );
  });

  it('is the acknowledgement wall: marks and names, never the descriptions', () => {
    organizationsData = [org('one', 'First Supporter', 'Presenting', { description: 'A paragraph.' })];
    render(<SponsorStrip id="section-sponsors" title="Sponsors" />);
    expect(screen.queryByText('A paragraph.')).toBeNull();
  });

  // The home page hands the strip its section's edit link (issue #198).
  it('draws its action in the section head, after the heading', () => {
    organizationsData = PUBLISHED;
    render(
      <SponsorStrip
        id="section-sponsors"
        title="Sponsors"
        action={<a href="/admin/content/home/sponsors">Edit section</a>}
      />,
    );
    const head = screen.getByRole('heading', { level: 2, name: 'Sponsors' }).parentElement;
    expect(head.lastElementChild).toBe(screen.getByRole('link', { name: 'Edit section' }));
  });

  it('renders nothing at all when there is nothing to acknowledge', () => {
    for (const list of [[], undefined, [org('one', 'Hidden', 'Partner', { visible: false })]]) {
      organizationsData = list;
      const { container, unmount } = render(<SponsorStrip id="section-sponsors" title="Sponsors" />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });
});


it('preserves draft preview in sponsor name and read-more links', () => {
  testingRender(<MemoryRouter initialEntries={['/sponsors?preview=1']}><SponsorWall organizations={[org('one', 'Beacon', 'Presenting', { bio: 'Biography.' })]} /></MemoryRouter>);
  expect(screen.getByRole('link', { name: 'Beacon' })).toHaveAttribute('href', '/sponsors/one?preview=1');
  expect(screen.getByRole('link', { name: 'Read more about Beacon' })).toHaveAttribute('href', '/sponsors/one?preview=1');
});

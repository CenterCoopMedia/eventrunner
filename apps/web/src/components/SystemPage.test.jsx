// The hybrid page shell: slot order, the default slot, and stated density
// (design brief §6.1, §6.2).
//
// The order down the page is the contract — nameplate, `above`, core,
// `main`, `below` — so these tests read the rendered document in order
// rather than asserting that each piece exists somewhere on the page.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import AuthContext from '../contexts/AuthContext.jsx';

let page;
let blocksBySection;
let pages;
vi.mock('../contexts/ContentContext.jsx', () => ({
  useContent: () => ({
    pages,
    getPage: (key) => (page && (page.id === key || page.path === key) ? page : null),
    getSectionBlocks: (id) => blocksBySection[id] ?? [],
  }),
}));
// The shell reads the flags to leave out a link to a section that is off
// (lib/linkTargets.js). Every section is on unless a test says otherwise.
let features = { schedule: true, speakers: true, sponsors: true, updates: true, attendeeDirectory: true };
// Records when the quote renderer's code is first requested, so a test can
// see who started it without starting it itself.
const quoteRequested = vi.hoisted(() => vi.fn());
vi.mock('./blocks/QuoteBlock.jsx', async (importOriginal) => {
  quoteRequested();
  return importOriginal();
});
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features }),
}));

const { default: SystemPage } = await import('./SystemPage.jsx');

/** A section that carries one text block, so it renders. */
function section(id, slot) {
  return { id, label: `${id} label`, ...(slot ? { slot } : null) };
}

function textBlock(id) {
  return { section: id, field: 'body', blockType: 'text', value: `${id} body`, order: 0 };
}

function quoteBlock(id, text) {
  return { id: `${id}__quote`, section: id, field: 'quote', blockType: 'quote', text, order: 0 };
}

function renderPage(props = {}) {
  return render(
    <MemoryRouter>
      <SystemPage pageId="schedule" {...props}>
        <h1>Core</h1>
      </SystemPage>
    </MemoryRouter>,
  );
}

/** The page's visible headings and block copy, in document order. */
function readingOrder(container) {
  return [...container.querySelectorAll('h1, h2, p')]
    .map((el) => el.textContent.trim())
    .filter(Boolean);
}

describe('SystemPage', () => {
  it('renders nameplate → above → core → main → below', () => {
    page = {
      id: 'schedule',
      sections: [
        section('below-one', 'below'),
        section('main-one', 'main'),
        section('above-one', 'above'),
      ],
    };
    blocksBySection = {
      'below-one': [textBlock('below-one')],
      'main-one': [textBlock('main-one')],
      'above-one': [textBlock('above-one')],
    };
    const { container } = renderPage();
    expect(readingOrder(container)).toEqual([
      'above-one label',
      'above-one body',
      'Core',
      'main-one label',
      'main-one body',
      'below-one label',
      'below-one body',
    ]);
  });

  it('draws a loading shape’s above sections only when their blocks draw at full height from its first frame', async () => {
    page = { id: 'schedule', sections: [section('above-one', 'above'), section('main-one', 'main')] };
    blocksBySection = { 'above-one': [quoteBlock('above-one', 'Lead quote')], 'main-one': [textBlock('main-one')] };
    const shape = renderPage({ aboveOnly: true });
    expect(readingOrder(shape.container)).toEqual(['Core']);
    // The shape itself started the withheld section's code.
    await vi.waitFor(() => expect(quoteRequested).toHaveBeenCalled());
    const { loadBlockRenderers } = await import('./blocks/registry.jsx');
    await loadBlockRenderers(['quote']);
    shape.rerender(<MemoryRouter><SystemPage pageId="schedule" aboveOnly><h1>Core</h1></SystemPage></MemoryRouter>);
    expect(readingOrder(shape.container)).toEqual(['Core']);
    shape.unmount();
    const next = renderPage({ aboveOnly: true });
    expect(readingOrder(next.container).slice(0, 1)).toEqual(['above-one label']);
    expect(readingOrder(next.container).at(-1)).toBe('Core');
  });

  it('reads a section with no slot as `main`, so stored data keeps its place', () => {
    page = { id: 'schedule', sections: [section('legacy'), section('below-one', 'below')] };
    blocksBySection = { legacy: [textBlock('legacy')], 'below-one': [textBlock('below-one')] };
    const { container } = renderPage();
    expect(readingOrder(container)).toEqual([
      'Core',
      'legacy label',
      'legacy body',
      'below-one label',
      'below-one body',
    ]);
  });

  it('keeps each slot in the page’s own section order', () => {
    page = {
      id: 'schedule',
      sections: [section('second', 'above'), section('first', 'above')],
    };
    blocksBySection = { second: [textBlock('second')], first: [textBlock('first')] };
    const { container } = renderPage();
    expect(readingOrder(container)).toEqual([
      'second label',
      'second body',
      'first label',
      'first body',
      'Core',
    ]);
  });

  it('renders nothing for a section with no visible blocks', () => {
    page = { id: 'schedule', sections: [section('empty', 'above')] };
    blocksBySection = {};
    renderPage();
    expect(screen.queryByText('empty label')).not.toBeInTheDocument();
  });

  it('leaves out a section the core renders itself', () => {
    page = { id: 'schedule', sections: [section('hero', 'above'), section('rest', 'main')] };
    blocksBySection = { hero: [textBlock('hero')], rest: [textBlock('rest')] };
    renderPage({ exclude: ['hero'] });
    expect(screen.queryByText('hero label')).not.toBeInTheDocument();
    expect(screen.getByText('rest label')).toBeInTheDocument();
  });

  it('renders the core and no sections where the page has no document', () => {
    page = null;
    blocksBySection = {};
    const { container } = renderPage();
    expect(readingOrder(container)).toEqual(['Core']);
  });

  it('marks the subtree with the density the page states, and only then', () => {
    // A page that never chose a density must not override the preset's own
    // (brief §4, §6.1) — so the attribute is absent, not `comfortable`.
    page = { id: 'schedule', sections: [] };
    blocksBySection = {};
    const { container, unmount } = renderPage();
    expect(container.querySelector('article').dataset.density).toBeUndefined();
    unmount();

    page = { id: 'schedule', layout: { density: 'tight' }, sections: [] };
    const second = renderPage();
    expect(second.container.querySelector('article').dataset.density).toBe('tight');
  });

  it('hands the core the layout it renders under', () => {
    page = { id: 'schedule', layout: { arrangement: 'grid' }, sections: [] };
    blocksBySection = {};
    render(
      <MemoryRouter>
        <SystemPage pageId="schedule">
          {(layout) => <p>{`arrangement: ${layout.arrangement}`}</p>}
        </SystemPage>
      </MemoryRouter>,
    );
    expect(screen.getByText('arrangement: grid')).toBeInTheDocument();
  });

  it('sets a section body on the stage in either arrangement', () => {
    // The head runs to the stage — a section boundary is the width of the
    // page it opens — and the body under it fills the same width, so text
    // ends where the rule ends (issue #1469).
    for (const arrangement of ['list', 'grid']) {
      page = { id: 'schedule', layout: { arrangement }, sections: [section('one')] };
      blocksBySection = { one: [textBlock('one')] };
      const { container, unmount } = renderPage();
      // The head is the first child of the section; the body is the last.
      const body = container.querySelector(
        'section[aria-labelledby="section-one"] > div:last-child',
      );
      expect(body.className, arrangement).toBe('mt-md');
      unmount();
    }
  });

  it('finds the page by path where the id is not the key', () => {
    page = { id: 'landing', path: '/', sections: [section('one', 'above')] };
    blocksBySection = { one: [textBlock('one')] };
    render(
      <MemoryRouter>
        <SystemPage pageId={['home', '/']}>
          <h1>Core</h1>
        </SystemPage>
      </MemoryRouter>,
    );
    expect(screen.getByText('one label')).toBeInTheDocument();
  });
});

// A page may draw one of its own sections itself (M7 issue 10: the home
// page's sponsor strip reads a different collection entirely). The point of
// `renderSection` over excluding the section and rendering it in the core
// is that the section STAYS IN THE ORDER — an operator who drags it in the
// admin, or moves it to another slot, moves it on the page.
describe('SystemPage renderSection', () => {
  const custom = (section) =>
    section.id === 'custom' ? <p>{`custom: ${section.label}`}</p> : undefined;

  it('draws the section in its own place in the order, not at a fixed point', () => {
    page = { id: 'schedule', sections: [section('one'), section('custom'), section('two')] };
    blocksBySection = { one: [textBlock('one')], two: [textBlock('two')] };
    const first = renderPage({ renderSection: custom });
    expect(readingOrder(first.container)).toEqual([
      'Core',
      'one label',
      'one body',
      'custom: custom label',
      'two label',
      'two body',
    ]);
    first.unmount();

    // The same page with the section moved: the page moves with it.
    page = { id: 'schedule', sections: [section('custom'), section('one'), section('two')] };
    const moved = renderPage({ renderSection: custom });
    expect(readingOrder(moved.container)).toEqual([
      'Core',
      'custom: custom label',
      'one label',
      'one body',
      'two label',
      'two body',
    ]);
  });

  it('honours the slot the section states', () => {
    page = { id: 'schedule', sections: [section('custom', 'above'), section('one')] };
    blocksBySection = { one: [textBlock('one')] };
    const { container } = renderPage({ renderSection: custom });
    expect(readingOrder(container)).toEqual([
      'custom: custom label',
      'Core',
      'one label',
      'one body',
    ]);
  });

  it('draws a custom section that stores no blocks at all', () => {
    // Its content does not come from the section's blocks, so the
    // empty-section skip must not reach it.
    page = { id: 'schedule', sections: [section('custom')] };
    blocksBySection = {};
    const { container } = renderPage({ renderSection: custom });
    expect(readingOrder(container)).toEqual(['Core', 'custom: custom label']);
  });

  it('draws nothing for every falsy answer, not only null', () => {
    // React renders all of them as nothing anyway, and a renderer that
    // ends a `&&` chain on a falsy left side means "nothing here" — so
    // only `undefined` is special, and it is the one that means "not mine".
    for (const answer of [null, false, '', 0]) {
      page = { id: 'schedule', sections: [section('custom'), section('one')] };
      blocksBySection = { custom: [textBlock('custom')], one: [textBlock('one')] };
      const { container, unmount } = renderPage({ renderSection: () => answer });
      expect(readingOrder(container)).toEqual(['Core']);
      unmount();
    }
  });

  it('leaves every other section exactly as it was', () => {
    page = { id: 'schedule', sections: [section('one'), section('empty')] };
    blocksBySection = { one: [textBlock('one')] };
    const { container } = renderPage({ renderSection: custom });
    // The generic section still renders, and the empty one still does not.
    expect(readingOrder(container)).toEqual(['Core', 'one label', 'one body']);
  });

  // One pull quote per page at most (expansion record §3.1), and the page is
  // what enforces it: the first quote in READING order takes the device,
  // whatever the operator's section order says.
  it('sets the first quote in reading order as the page’s pull quote and the rest plain', async () => {
    page = {
      id: 'schedule',
      sections: [section('main-one', 'main'), section('above-one', 'above')],
    };
    blocksBySection = {
      'main-one': [quoteBlock('main-one', 'The second quote, further down the page.')],
      'above-one': [quoteBlock('above-one', 'The first quote a reader meets.')],
    };
    const { container } = renderPage();
    await screen.findByText('The first quote a reader meets.');
    const pulled = container.querySelectorAll('figure.pull-quote');
    expect(pulled).toHaveLength(1);
    expect(pulled[0].textContent).toContain('The first quote a reader meets.');
    const plain = container.querySelectorAll('figure.quote-plain');
    expect(plain).toHaveLength(1);
    expect(plain[0].textContent).toContain('The second quote, further down the page.');
  });
});

// One edit link per drawn section, for a signed-in admin only (issue #198).
// The link opens the section's blocks, so it is per section and never per
// block, and a section the page does not draw has none.
describe('SystemPage section edit links', () => {
  function renderAs(auth, props = {}) {
    return render(
      <MemoryRouter>
        <AuthContext.Provider value={auth}>
          <SystemPage pageId="schedule" {...props}>
            <h1>Core</h1>
          </SystemPage>
        </AuthContext.Provider>
      </MemoryRouter>,
    );
  }

  const editLinks = (container) =>
    [...container.querySelectorAll('a')].filter((link) => link.textContent.startsWith('Edit section'));

  it('gives each drawn section in every slot exactly one link to its own editor, and an empty one none', () => {
    page = {
      id: 'schedule',
      sections: [
        section('above-one', 'above'),
        section('main-one'),
        section('empty-one'),
        section('below-one', 'below'),
      ],
    };
    blocksBySection = {
      'above-one': [textBlock('above-one'), { ...textBlock('above-one'), field: 'more' }],
      'main-one': [textBlock('main-one')],
      'below-one': [textBlock('below-one')],
    };
    const { container } = renderAs({ adminStatus: 'admin' });
    // Three drawn sections, four blocks: one link per section, not per block.
    expect(editLinks(container).map((link) => link.getAttribute('href'))).toEqual([
      '/admin/pages/schedule?section=above-one',
      '/admin/pages/schedule?section=main-one',
      '/admin/pages/schedule?section=below-one',
    ]);
    for (const id of ['above-one', 'main-one', 'below-one']) {
      const head = screen.getByRole('heading', { name: `${id} label` }).parentElement;
      expect(within(head).getByRole('link', { name: `Edit section: ${id} label` })).toBeInTheDocument();
    }
  });

  it('hands a custom draw the link as its third argument', () => {
    page = { id: 'schedule', sections: [section('custom'), section('one')] };
    blocksBySection = { one: [textBlock('one')] };
    const renderSection = vi.fn((sectionDoc, _blocks, editLink) =>
      sectionDoc.id === 'custom' ? <div><p>custom</p>{editLink}</div> : undefined,
    );
    const { container } = renderAs({ adminStatus: 'admin' }, { renderSection });
    expect(renderSection).toHaveBeenCalledWith(page.sections[0], [], expect.anything());
    expect(editLinks(container).map((link) => link.getAttribute('href'))).toEqual([
      '/admin/pages/schedule?section=custom',
      '/admin/pages/schedule?section=one',
    ]);
  });

  it('draws no link for a signed-out reader or a non-admin, and leaves the reading order as it was', () => {
    page = { id: 'schedule', sections: [section('above-one', 'above'), section('main-one')] };
    blocksBySection = { 'above-one': [textBlock('above-one')], 'main-one': [textBlock('main-one')] };
    const plain = renderPage();
    const expected = readingOrder(plain.container);
    plain.unmount();
    for (const auth of [null, { adminStatus: 'unknown' }, { adminStatus: 'denied' }]) {
      const { container, unmount } = renderAs(auth);
      expect(editLinks(container)).toHaveLength(0);
      expect(readingOrder(container)).toEqual(expected);
      unmount();
    }
    // An admin's links add no heading or paragraph to the order either.
    const admin = renderAs({ adminStatus: 'admin' });
    expect(readingOrder(admin.container)).toEqual(expected);
  });
});

// A cta or link_group that leads to a section that is off, or to a page
// that is not public, opens a dead end. The shell leaves it out, and a
// section left with nothing draws no heading.
describe('SystemPage links that lead nowhere', () => {
  it('leaves out a link to a section that is off or to a hidden page, and keeps the rest', async () => {
    features = { schedule: false, speakers: true };
    pages = [{ id: 'travel', path: '/travel', visible: true }, { id: 'guidelines', path: '/guidelines', visible: false }];
    page = { id: 'schedule', sections: [section('links'), section('dead')] };
    const link = (sectionId, field, label, url) => ({
      section: sectionId, field, blockType: 'link_group', group: 'More', label, url, order: 0,
    });
    blocksBySection = {
      links: [link('links', 'a', 'Browse the schedule', '/schedule'), link('links', 'b', 'Plan your trip', '/travel')],
      dead: [link('dead', 'c', 'Speaker guidelines', '/guidelines')],
    };
    try {
      renderPage();
      expect(await screen.findByRole('link', { name: 'Plan your trip' })).toHaveAttribute('href', '/travel');
      expect(screen.queryByRole('link', { name: 'Browse the schedule' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Speaker guidelines' })).toBeNull();
      expect(screen.queryByRole('heading', { name: 'dead label' })).toBeNull();
    } finally {
      features = { schedule: true, speakers: true, sponsors: true, updates: true, attendeeDirectory: true };
      pages = undefined;
    }
  });
  // A hidden section title is not a heading nobody can see (issue #2018).
  // Issue 2039.
  it('moves rich-text headings up a level in a hidden-title section, with the same look', async () => {
    const { loadBlockRenderers } = await import('./blocks/registry.jsx');
    await loadBlockRenderers(['richtext']);
    page = { id: 'schedule', sections: [{ ...section('hidden', 'main'), hideLabel: true }, section('shown', 'main')] };
    blocksBySection = {
      hidden: [{ section: 'hidden', field: 'body', blockType: 'richtext', value: '<h3>Getting here</h3><p>By train.</p>', order: 0 }],
      shown: [{ section: 'shown', field: 'body', blockType: 'richtext', value: '<h3>Parking</h3><p>Lot B.</p>', order: 0 }],
    };
    renderPage();
    const lifted = screen.getByRole('heading', { name: 'Getting here' });
    expect(lifted.tagName).toBe('H2');
    expect(lifted).toHaveAttribute('data-size', 'h3');
    // Under a visible section title the authored level stays.
    const kept = screen.getByRole('heading', { name: 'Parking' });
    expect(kept.tagName).toBe('H3');
    expect(kept).not.toHaveAttribute('data-size');
  });

  it('names a hidden-title section by its title without a heading, with a leading banner as its h2', async () => {
    const { loadBlockRenderers } = await import('./blocks/registry.jsx');
    await loadBlockRenderers(['banner', 'sponsor_package']);
    page = {
      id: 'schedule',
      sections: [
        { ...section('promo', 'main'), hideLabel: true },
        { ...section('packages', 'main'), hideLabel: true },
      ],
    };
    blocksBySection = {
      promo: [
        { section: 'promo', field: 'banner', blockType: 'banner', heading: 'Sponsor the summit', text: 'Reach every attendee.', order: 0 },
        { section: 'promo', field: 'silver', blockType: 'sponsor_package', name: 'Silver', order: 1 },
      ],
      packages: [{ section: 'packages', field: 'gold', blockType: 'sponsor_package', name: 'Gold', order: 0 }],
    };
    renderPage();
    expect(screen.queryByRole('heading', { name: 'promo label' })).not.toBeInTheDocument();
    const banner = screen.getByRole('heading', { name: 'Sponsor the summit' });
    expect(banner.tagName).toBe('H2');
    // The hidden title names the section, also before a lazy banner draws.
    const promo = screen.getByRole('region', { name: 'promo label' });
    expect(promo).toContainElement(banner);
    // The section is the #section link's focus target.
    expect(promo).toHaveAttribute('id', 'section-promo');
    // The name's id is not built from the section id, so it cannot repeat another section's anchor.
    expect(promo.getAttribute('aria-labelledby')).not.toMatch(/^section-/);
    expect(promo).toHaveAttribute('tabindex', '-1');
    // Later blocks stay a level under the leading banner.
    expect(within(promo).getByRole('heading', { name: 'Silver' }).tagName).toBe('H3');

    expect(screen.queryByRole('heading', { name: 'packages label' })).not.toBeInTheDocument();
    const packages = screen.getByRole('region', { name: 'packages label' });
    expect(packages).toHaveAttribute('id', 'section-packages');
    expect(packages).toHaveAttribute('tabindex', '-1');
    expect(within(packages).getByRole('heading', { name: 'Gold' }).tagName).toBe('H2');
  });

  // A banner above the page title is not a heading, so the page's h1 opens
  // the outline (issue #2018).
  it('draws a banner above the page title as visible text, and the h1 stays the first heading', async () => {
    const { loadBlockRenderers } = await import('./blocks/registry.jsx');
    await loadBlockRenderers(['banner']);
    page = {
      id: 'schedule',
      sections: [{ ...section('promo', 'above'), hideLabel: true }, { ...section('later', 'main'), hideLabel: true }],
    };
    blocksBySection = {
      promo: [{ section: 'promo', field: 'banner', blockType: 'banner', heading: 'Sponsor the summit', text: 'Reach every attendee.', order: 0 }],
      later: [{ section: 'later', field: 'banner', blockType: 'banner', heading: 'Meet the sponsors', order: 0 }],
    };
    const { container } = renderPage();
    const above = screen.getByText('Sponsor the summit');
    expect(above.tagName).toBe('P');
    expect(above).toHaveClass('event-hero__title');
    expect(screen.queryByRole('heading', { name: 'Sponsor the summit' })).not.toBeInTheDocument();
    // The section keeps its name.
    expect(screen.getByRole('region', { name: 'promo label' })).toContainElement(above);
    // One h1, and it is the page's first heading.
    const headings = [...container.querySelectorAll('h1, h2, h3, h4, h5, h6')];
    expect(headings.filter((h) => h.tagName === 'H1')).toHaveLength(1);
    expect(headings[0].tagName).toBe('H1');
    // A banner after the page title is still a heading.
    expect(screen.getByRole('heading', { name: 'Meet the sponsors' }).tagName).toBe('H2');
  });

  it('gives the blocks after a banner above the page title h2 headings, with no skipped level', async () => {
    const { loadBlockRenderers } = await import('./blocks/registry.jsx');
    await loadBlockRenderers(['banner', 'sponsor_package']);
    page = { id: 'schedule', sections: [{ ...section('promo', 'above'), hideLabel: true }] };
    blocksBySection = {
      promo: [
        { section: 'promo', field: 'banner', blockType: 'banner', heading: 'Sponsor the summit', order: 0 },
        { section: 'promo', field: 'silver', blockType: 'sponsor_package', name: 'Silver', order: 1 },
      ],
    };
    renderPage();
    expect(screen.getByText('Sponsor the summit').tagName).toBe('P');
    expect(screen.getByRole('heading', { name: 'Silver' }).tagName).toBe('H2');
  });

  it('keeps a visible section title as the heading and its blocks a level under it', async () => {
    const { loadBlockRenderers } = await import('./blocks/registry.jsx');
    await loadBlockRenderers(['banner']);
    page = { id: 'schedule', sections: [section('promo', 'main')] };
    blocksBySection = {
      promo: [{ section: 'promo', field: 'banner', blockType: 'banner', heading: 'Sponsor the summit', order: 0 }],
    };
    renderPage();
    expect(screen.getByRole('region', { name: 'promo label' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'promo label' }).tagName).toBe('H2');
    expect(screen.getByRole('heading', { name: 'Sponsor the summit' }).tagName).toBe('H3');
  });
});

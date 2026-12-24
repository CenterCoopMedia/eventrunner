// The four public headers (design brief §2.1).
//
// One contract, four treatments. Every one of them draws the site identity
// and the navigation, none of them is a heading, and none of them puts text
// over an image.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { THEME_HEADERS } from 'shared/theme';
import Header from './Header.jsx';

const PROPS = {
  name: '[Fixture] Harbour Summit',
  dates: 'October 14–16, 2026',
  place: 'Fixtureville, FX',
};

function renderHeader(props = {}) {
  return render(
    <MemoryRouter>
      <Header {...PROPS} {...props}>
        <nav aria-label="Main">
          <a href="/schedule">Schedule</a>
        </nav>
      </Header>
    </MemoryRouter>,
  );
}

describe('Header, every treatment', () => {
  it.each([...THEME_HEADERS])('%s carries the identity and the navigation', (variant) => {
    renderHeader({ variant });
    expect(screen.getByRole('link', { name: /Harbour Summit/ })).toHaveAttribute('href', '/');
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  it.each([...THEME_HEADERS])('%s leaves the page its own h1', (variant) => {
    renderHeader({ variant });
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it.each([...THEME_HEADERS])('%s never puts text over an image', (variant) => {
    const { container } = renderHeader({
      variant,
      mark: <img src="/branding/mark.svg" alt="" />,
    });
    expect(container.querySelector('[style*="background-image"]')).toBeNull();
  });
});

describe('Header treatments', () => {
  it('standard states the name, the dates, and the place, at normal weight', () => {
    const { container } = renderHeader({ variant: 'standard' });
    expect(screen.getByText('[Fixture] Harbour Summit')).toBeInTheDocument();
    expect(container.textContent).toContain('October 14–16, 2026');
    expect(container.textContent).toContain('Fixtureville, FX');
    // Neutral by default: no nameplate device, and the name is not bolded.
    expect(container.querySelector('.nameplate')).toBeNull();
    expect(container.querySelector('.font-semibold')).toBeNull();
  });

  it('masthead keeps the identity and navigation in the shared site bar', () => {
    const { container } = renderHeader({ variant: 'masthead' });
    const bar = container.querySelector('.site-header--masthead .site-header-bar');
    expect(bar).not.toBeNull();
    expect(bar.querySelector('.site-masthead__identity')).not.toBeNull();
    expect(bar.querySelector('nav[aria-label="Main"]')).not.toBeNull();
    expect(container.querySelector('.nameplate')).toBeNull();
    expect(container.textContent).not.toContain('October 14–16, 2026');
    expect(container.textContent).not.toContain('Fixtureville, FX');
  });

  it('compact draws the nameplate device at running-header size', () => {
    const { container } = renderHeader({ variant: 'compact' });
    const plate = container.querySelector('.nameplate');
    expect(plate).not.toBeNull();
    expect(plate.classList.contains('nameplate--compact')).toBe(true);
    expect(plate.textContent).toContain('October 14–16, 2026');
  });

  it('minimal shows the mark and the navigation, and nothing else', () => {
    const { container } = renderHeader({
      variant: 'minimal',
      mark: <img src="/branding/mark.svg" alt="" />,
    });
    expect(container.querySelector('img')).not.toBeNull();
    // The dates are not part of this treatment.
    expect(container.textContent).not.toContain('October 14–16, 2026');
    // The name is still announced, so the link is never an unlabelled image.
    expect(screen.getByRole('link', { name: '[Fixture] Harbour Summit' })).toBeInTheDocument();
  });

  it('minimal falls back to the name where a deployment has no mark', () => {
    const { container } = renderHeader({ variant: 'minimal' });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('[Fixture] Harbour Summit')).toBeInTheDocument();
  });

  it('renders the base header for a value the theme should never have stored', () => {
    // config/theme is a fail-soft overlay (ADR 0001, decision 4): a bad live write must
    // not leave a page with no header at all.
    const { container } = renderHeader({ variant: 'letterpress' });
    expect(container.querySelector('.nameplate')).toBeNull();
    expect(screen.getByRole('link', { name: /Harbour Summit/ })).toBeInTheDocument();
    expect(container.textContent).toContain('October 14–16, 2026');
  });

  it.each([...THEME_HEADERS])('%s keeps the full home link name beside a logo', (variant) => {
    renderHeader({ variant, name: '2027 NC News & Information Summit', mark: <img src="/branding/mark.svg" alt="" /> });
    expect(screen.getByRole('link', { name: '2027 NC News & Information Summit', exact: true })).toHaveAttribute('href', '/');
  });

  it.each(['standard', 'masthead'])('%s centres the icon on the name', (variant) => {
    // The icon is centred on the header name, however many lines it takes. #252's start alignment is for a name that wraps,
    // which only the page's own Nameplate does (Nameplate.test.jsx).
    // jsdom lays flex out only through the class, so the classes are what is
    // asserted; e2e/public-header.spec.js measures the rendered boxes.
    // With no date line the icon shares the name's row (with one, the
    // standard header stacks the two lines beside it; test below).
    const { container } = renderHeader({ variant, markKind: 'icon', identity: 'name', dates: null, place: null, mark: <img src="/branding/mark.svg" alt="" /> });
    const row = container.querySelector('span.inline-flex');
    expect(row, 'the wordmark is not one flex row').toBeTruthy();
    expect(row.className).toContain('items-center');
    expect(row.className).not.toContain('items-start');
    expect(row.querySelector('.site-header-title')).toBeTruthy();
  });

  it.each([...THEME_HEADERS].filter((variant) => variant !== 'minimal'))('%s keeps the mark beside the first line when the wordmark wraps', (variant) => {
    // `items-start`, not `items-center` (issue #252): centring aligned the
    // mark with the middle of the whole row, so a wrapped name stranded it
    // beside a later line. The minimal treatment hides the name behind the
    // mark and has no wrapping wordmark row, so it is not in this list.
    // jsdom lays flex out only through the class, so the alignment class is
    // what is asserted — the same shape the nameplate's own test pins.
    // A mark with no kind stated is an uploaded logo (Header's default).
    const { container } = renderHeader({ variant, mark: <img src="/branding/mark.svg" alt="" /> });
    const row = container.querySelector('span.inline-flex');
    expect(row, 'the wordmark is not one flex row').toBeTruthy();
    expect(row.className).toContain('items-start');
    expect(row.className).not.toContain('items-center');
  });

  it.each([...THEME_HEADERS])('%s keeps an uploaded logo start-aligned, as launched sites draw it', (variant) => {
    const { container } = renderHeader({ variant, markKind: 'logo', identity: 'both', mark: <img src="/branding/logo.png" alt="" /> });
    const row = container.querySelector('.site-header-wordmark--both');
    expect(row.className).toContain('items-start');
    expect(row.className).not.toContain('items-center');
  });

  it('stacks the name and the date line beside the icon in the standard header', () => {
    const { container } = renderHeader({ variant: 'standard', markKind: 'icon', identity: 'name', mark: <img src="/branding/mark.svg" alt="" /> });
    const block = container.querySelector('.site-header-identity-block');
    expect(block).toHaveClass('flex', 'items-center');
    const [iconLink, column] = block.children;
    expect(iconLink.querySelector('img')).toBeTruthy();
    expect(iconLink).toHaveAttribute('aria-hidden', 'true');
    expect(iconLink).toHaveAttribute('tabindex', '-1');
    // The date starts at the name's edge: both sit in the column beside it.
    expect(column.querySelector('.site-header-title')).toBeTruthy();
    expect(column.querySelector('.site-header-dateline')).toBeTruthy();
    expect(column.querySelector('img')).toBeNull();
    // One link in the tab order still carries the name.
    expect(screen.getByRole('link', { name: /Harbour Summit/ })).toHaveAttribute('href', '/');
  });

  it('keeps the icon and the name in one link on phones where the icon stands in for the name', () => {
    // From 640px the name shows, so the stacked block applies; on a phone
    // the name yields to the icon and the date line is hidden, so the icon
    // and the name share one link there. Each copy is display: none where
    // the other applies (jsdom applies no stylesheet, so the classes are
    // what is asserted), which keeps it out of the accessibility tree.
    const { container } = renderHeader({ variant: 'standard', markKind: 'icon', identity: 'icon', mark: <img src="/branding/mark.svg" alt="" /> });
    const [stackedCopy, rowCopy] = container.querySelectorAll('.site-header-identity-block');
    expect(stackedCopy).toHaveClass('flex', 'max-sm:hidden');
    expect(stackedCopy.querySelector('a[aria-hidden="true"] img')).toBeTruthy();
    expect(rowCopy).toHaveClass('sm:hidden');
    expect(rowCopy.querySelector('a[aria-hidden]')).toBeNull();
    expect(rowCopy.querySelector('.site-header-identity span.inline-flex img')).toBeTruthy();
  });

  it('keeps the icon in the name row when there is no date line', () => {
    const { container } = renderHeader({ variant: 'standard', markKind: 'icon', identity: 'name', dates: null, place: null, mark: <img src="/branding/mark.svg" alt="" /> });
    expect(container.querySelector('.site-header-identity span.inline-flex img')).toBeTruthy();
  });

  it.each([...THEME_HEADERS])('%s never cuts a long name', (variant) => {
    const { container } = renderHeader({ variant, name: 'New Jersey Local News Day' });
    const title = container.querySelector('.site-header-title');
    expect(title.className).not.toMatch(/truncate|line-clamp|overflow-hidden/);
  });

  it('gives a long name its own row in the phone header only', () => {
    const long = 'North Carolina News, Information and Community Journalism Summit 2027';
    const treatment = (props) => renderHeader(props).container.querySelector('.site-header-treatment');
    expect(treatment({ name: long, phoneLayout: 'two-rows' })).toHaveAttribute('data-long-name');
    expect(treatment({ name: 'Rehearsal Summit', phoneLayout: 'two-rows' })).not.toHaveAttribute('data-long-name');
    expect(treatment({ name: long, phoneLayout: null })).not.toHaveAttribute('data-long-name');
  });

  describe('the name yields to the navigation from 1024px', () => {
    // jsdom has no layout: each nav link states where it sits, and the
    // second link sits on a second line until the name has stepped as far
    // as `wrapsUntil`.
    const FIT_ORDER = [undefined, 'step', 'two'];
    let wrapsUntil;
    let needsDateLines;
    const dateFit = () => document.querySelector('.nameplate__meta')?.dataset.fit;
    function renderFitting({ wide = true, ...props } = {}) {
      vi.stubGlobal('matchMedia', (query) => ({
        matches: wide && query === '(min-width: 1024px)', media: query, addEventListener() {}, removeEventListener() {},
      }));
      render(
        <MemoryRouter>
          <Header {...PROPS} {...props}>
            <nav className="site-header-nav" aria-label="Main">
              <ul>
                <li><a href="/schedule">Schedule</a></li>
                <li><a href="/speakers">Speakers</a></li>
              </ul>
            </nav>
          </Header>
        </MemoryRouter>,
      );
    }

    beforeEach(() => {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
        const bar = this.closest('.site-header-bar');
        const title = bar?.querySelector('.site-header-title');
        const step = title?.dataset.fit;
        const wrapped = this.matches('li') && this.previousElementSibling
          && ((needsDateLines && bar.querySelector('.nameplate__meta')?.dataset.fit !== 'two')
            || wrapsUntil === 'always' || FIT_ORDER.indexOf(step) < FIT_ORDER.indexOf(wrapsUntil));
        const top = wrapped ? 40 : 0;
        return { top, bottom: top + 20, height: 20, left: 0, right: 80, width: 80, x: 0, y: top };
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      wrapsUntil = undefined;
      needsDateLines = false;
    });

    it('leaves a name that fits at its own size', () => {
      renderFitting();
      expect(document.querySelector('.site-header-title').dataset.fit).toBeUndefined();
    });

    it('steps the name down once the navigation would wrap beside it', () => {
      wrapsUntil = 'step';
      renderFitting();
      expect(document.querySelector('.site-header-title').dataset.fit).toBe('step');
    });

    it('lets the name take two lines when one step is not enough', () => {
      wrapsUntil = 'two';
      renderFitting();
      expect(document.querySelector('.site-header-title').dataset.fit).toBe('two');
    });

    it('keeps the name at its own size when no step stops the navigation wrapping', () => {
      wrapsUntil = 'always';
      renderFitting();
      expect(document.querySelector('.site-header-title').dataset.fit).toBeUndefined();
    });

    it('gives the compact date line two lines when the name’s steps are not enough', () => {
      needsDateLines = true;
      renderFitting({ variant: 'compact' });
      expect(dateFit()).toBe('two');
      expect(document.querySelector('.site-header-title').dataset.fit).toBeUndefined();
    });

    it('keeps the date line on one line where a step of the name is enough', () => {
      wrapsUntil = 'two';
      renderFitting({ variant: 'compact' });
      expect(dateFit()).toBeUndefined();
      expect(document.querySelector('.site-header-title').dataset.fit).toBe('two');
    });

    it('steps the name too when the date line is not enough by itself', () => {
      needsDateLines = true;
      wrapsUntil = 'step';
      renderFitting({ variant: 'compact' });
      expect(dateFit()).toBe('two');
      expect(document.querySelector('.site-header-title').dataset.fit).toBe('step');
    });

    it('keeps the date line on one line when nothing stops the navigation wrapping', () => {
      wrapsUntil = 'always';
      renderFitting({ variant: 'compact' });
      expect(dateFit()).toBeUndefined();
      expect(document.querySelector('.site-header-title').dataset.fit).toBeUndefined();
    });

    it('does nothing below 1024px, where the navigation has a row of its own', () => {
      wrapsUntil = 'two';
      renderFitting({ wide: false });
      expect(document.querySelector('.site-header-title').dataset.fit).toBeUndefined();
    });
  });

  it.each([...THEME_HEADERS])('%s sets the name at one weight, the masthead’s', (variant) => {
    const { container } = renderHeader({ variant });
    expect(container.querySelector('.site-header-title')).toHaveClass('font-bold');
  });

  it('centres the icon on the name in the compact bar', () => {
    // The compact bar reuses the Nameplate row. A page's own Nameplate keeps
    // items-start for #252; the header asks for a one-line row.
    const { container } = renderHeader({ variant: 'compact', markKind: 'icon', mark: <img src="/branding/mark.svg" alt="" /> });
    const row = container.querySelector('.site-header-treatment .nameplate__name > a > span');
    expect(row, 'the compact name is not one linked row').toBeTruthy();
    expect(row.querySelector('img')).toBeTruthy();
    expect(row.className).toContain('items-center');
    expect(row.className).not.toContain('items-start');
    expect(row.querySelector('.site-header-title')).toBeTruthy();
  });

  it('renders no dateline at all rather than an empty line', () => {
    const { container } = renderHeader({ variant: 'standard', dates: null, place: null });
    expect(container.querySelectorAll('p')).toHaveLength(1);
  });
});

// The theme's nameplate mark rides with the name and never stands in for it.
describe('Header motif mark', () => {
  const markIn = (container) => container.querySelector('[data-motif-slot="nameplate-mark"]');
  const icon = <img src="/branding/mark.svg" alt="" />;

  it('renders nothing new unless asked', () => {
    const { container } = renderHeader();
    expect(markIn(container)).toBeNull();
    expect(container.querySelector('.site-header-named')).toBeNull();
  });

  it('sits beside the name, grouped with it', () => {
    const { container } = renderHeader({ motifMark: true });
    const group = container.querySelector('.site-header-named');
    expect(group).not.toBeNull();
    expect(group.contains(markIn(container))).toBe(true);
    expect(group.textContent).toBe('[Fixture] Harbour Summit');
  });

  it('stays out when the logo replaces the name or the name is blank', () => {
    expect(markIn(renderHeader({ motifMark: true, mark: icon, identity: 'logo' }).container)).toBeNull();
    expect(markIn(renderHeader({ motifMark: true, mark: icon, name: '' }).container)).toBeNull();
  });

  it('leaves with the name on phones when an icon stands in for it', () => {
    // The size and phone classes sit on the mark's box, which holds the
    // drawing and its tail layer (Motif.jsx).
    const box = (container) => markIn(container).closest('.site-header-motif-mark');
    const iconOnPhone = box(renderHeader({ motifMark: true, mark: icon }).container);
    expect(iconOnPhone.classList.contains('site-header-motif-mark--with-mark')).toBe(true);
    const nameShown = box(renderHeader({ motifMark: true, mark: icon, identity: 'both' }).container);
    expect(nameShown.classList.contains('site-header-motif-mark--with-mark')).toBe(false);
  });

  it('keeps the icon and the mark together in a compact header', () => {
    const { container } = renderHeader({ variant: 'compact', motifMark: true, mark: icon, identity: 'name' });
    expect(container.querySelector('img[src="/branding/mark.svg"]')).not.toBeNull();
    expect(container.querySelector('.site-header-named').contains(markIn(container))).toBe(true);
  });
});

// The four public headers (design brief §2.1).
//
// One contract, four treatments. Every one of them draws the site identity
// and the navigation, none of them is a heading, and none of them puts text
// over an image.
import { describe, expect, it } from 'vitest';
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

  it.each(['standard', 'masthead'])('%s centres the mark on the one-line name', (variant) => {
    // The header name never wraps: it truncates to one line, so the mark is
    // centred on that line. #252's start alignment is for a name that wraps,
    // which only the page's own Nameplate does (Nameplate.test.jsx).
    // jsdom lays flex out only through the class, so the classes are what is
    // asserted; e2e/public-header.spec.js measures the rendered boxes.
    const { container } = renderHeader({ variant, mark: <img src="/branding/mark.svg" alt="" /> });
    const row = container.querySelector('span.inline-flex');
    expect(row, 'the wordmark is not one flex row').toBeTruthy();
    expect(row.className).toContain('items-center');
    expect(row.className).not.toContain('items-start');
    expect(row.querySelector('.site-header-title')).toHaveClass('truncate');
  });

  it('centres the mark on the one-line name in the compact bar', () => {
    // The compact bar reuses the Nameplate row. A page's own Nameplate keeps
    // items-start for #252; the header asks for a one-line row.
    const { container } = renderHeader({ variant: 'compact', mark: <img src="/branding/mark.svg" alt="" /> });
    const row = container.querySelector('.site-header-treatment .nameplate__name > a > span');
    expect(row, 'the compact name is not one linked row').toBeTruthy();
    expect(row.querySelector('img')).toBeTruthy();
    expect(row.className).toContain('items-center');
    expect(row.className).not.toContain('items-start');
    expect(row.querySelector('.site-header-title')).toHaveClass('truncate');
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

  it('stacks the logo and the name on phones, both from the start edge (#1167)', () => {
    const row = renderHeader({ mark: icon, identity: 'both' }).container.querySelector('.site-header-wordmark--both');
    expect(row.className).toContain('max-sm:flex-col');
    expect(row.className).toContain('max-sm:items-start');
  });

  it('keeps the icon and the mark together in a compact header', () => {
    const { container } = renderHeader({ variant: 'compact', motifMark: true, mark: icon, identity: 'name' });
    expect(container.querySelector('img[src="/branding/mark.svg"]')).not.toBeNull();
    expect(container.querySelector('.site-header-named').contains(markIn(container))).toBe(true);
  });
});

// SectionHead — the section boundary, and the component that makes the
// eyebrow ban (design brief §2.4) structurally impossible to break.
//
// The folio must come AFTER the heading in the DOM and sit beside it on the
// rule. A folio stacked above a heading is an eyebrow, and it is rejected at
// every size, on every surface, in every preset — so that ordering is the
// assertion this file exists for.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import SectionHead from './SectionHead.jsx';
import EventConfigContext from '../../contexts/EventConfigContext.jsx';

const indexCss = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.css'),
  'utf8',
);

describe('SectionHead', () => {
  it('renders the title as a heading at the level it was given', () => {
    render(<SectionHead title="Dates" id="dates" level={2} />);
    const heading = screen.getByRole('heading', { level: 2, name: 'Dates' });
    expect(heading).toHaveAttribute('id', 'dates');
  });

  it('puts the folio after the heading, never above it', () => {
    const { container } = render(<SectionHead title="Day one" folio="Thursday, October 15" />);
    const nodes = [...container.querySelectorAll('h2, .folio')];
    expect(nodes[0].tagName).toBe('H2');
    expect(nodes[nodes.length - 1].textContent).toBe('Thursday, October 15');
  });

  it('opens the boundary with the strong section rule by default', () => {
    const { container } = render(<SectionHead title="Dates" />);
    expect(container.querySelector('.section-rule')).not.toBeNull();
  });

  // The page draws the divider once, above its first content block
  // (lib/openingDivider.js); a head never draws it, so a row of two sections
  // cannot draw it twice. With a divider on, every head opens on the hairline.
  it('opens on the hairline, never the drawing, when the owner uploaded a divider, and keeps the strong rule without one', () => {
    const withArt = (theme, props = {}) => render(
      <EventConfigContext.Provider value={{ theme }}><SectionHead title="Dates" {...props} /></EventConfigContext.Provider>,
    ).container;
    const uploaded = withArt({ motifArt: { divider: 'branding/a1b2/vine.png' } });
    expect(uploaded.querySelector('.section-rule')).toBeNull();
    expect(uploaded.querySelector('.section-boundary > .border-t-hairline')).not.toBeNull();
    expect(uploaded.querySelector('img')).toBeNull();
    expect(uploaded.querySelector('[data-motif-slot]')).toBeNull();

    expect(withArt({}).querySelector('.section-rule')).not.toBeNull();
    const hairline = withArt({ motifArt: { divider: 'branding/a1b2/vine.png' } }, { rule: 'hairline' });
    expect(hairline.querySelector('img')).toBeNull();
    expect(hairline.querySelector('[data-motif-slot]')).toBeNull();
  });

  it('opens on the hairline only when the site turns the set’s divider on and its set draws one', () => {
    const head = (theme) => render(
      <EventConfigContext.Provider value={{ theme }}><SectionHead title="Dates" /></EventConfigContext.Provider>,
    ).container;
    const on = head({ motifSet: 'windowsill', setDividers: true });
    expect(on.querySelector('.section-rule')).toBeNull();
    expect(on.querySelector('.section-boundary > .border-t-hairline')).not.toBeNull();
    expect(on.querySelector('[data-motif-slot]')).toBeNull();

    expect(head({ motifSet: 'windowsill' }).querySelector('.section-rule')).not.toBeNull();
    expect(head({ motifSet: 'windowsill', setDividers: 'true' }).querySelector('.section-rule')).not.toBeNull();
    expect(head({ motifSet: 'none', setDividers: true }).querySelector('.section-rule')).not.toBeNull();
    const upload = head({ motifSet: 'windowsill', setDividers: true, motifArt: { divider: 'branding/a1b2/vine.png' } });
    expect(upload.querySelector('.section-rule')).toBeNull();
    expect(upload.querySelector('img')).toBeNull();
  });

  it('draws a hairline or no rule at all when asked', () => {
    const { container: hairline } = render(<SectionHead title="Dates" rule="hairline" />);
    expect(hairline.querySelector('.section-rule')).toBeNull();
    expect(hairline.querySelector('.border-t-hairline')).not.toBeNull();

    const { container: none } = render(<SectionHead title="Dates" rule="none" />);
    expect(none.querySelector('.section-rule')).toBeNull();
    expect(none.querySelector('.border-t-hairline')).toBeNull();
  });

  it('sets the heading itself in the folio face for a standing head', () => {
    // The schedule day head: the folio IS the heading, so the label sits on
    // the rule and the document outline still has a real h2.
    render(<SectionHead variant="folio" title="Day one" folio="Thursday, October 15" />);
    expect(screen.getByRole('heading', { level: 2, name: 'Day one' })).toHaveClass('folio');
  });

  it('renders without a folio at all', () => {
    const { container } = render(<SectionHead title="Dates" />);
    expect(container.querySelectorAll('.folio')).toHaveLength(0);
  });

  it('clamps an out-of-range level rather than emitting a bogus tag', () => {
    render(<SectionHead title="Dates" level={9} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Dates' })).toBeInTheDocument();
  });

  // The section's one control (issue #198: the admin's edit link) follows
  // the heading, the running rule and the folio. It is never above them.
  it('draws the action last in the head row, after the heading and the folio', () => {
    const { container } = render(
      <SectionHead title="Dates" folio="Thursday" action={<a href="/admin">Edit section</a>} />,
    );
    const row = container.querySelector('.section-head');
    const children = [...row.children];
    expect(children[0].tagName).toBe('H2');
    expect(children.at(-1)).toBe(screen.getByRole('link', { name: 'Edit section' }));
    expect(children.at(-2)).toHaveClass('section-head__folio');
  });

  it('adds no node to the head row when there is no action', () => {
    const { container } = render(<SectionHead title="Dates" />);
    // The heading and the running rule, and nothing else.
    expect(container.querySelector('.section-head').children).toHaveLength(2);
  });

  it('carries no tabindex unless one is given (issue #14 jump-target contract)', () => {
    const { rerender } = render(<SectionHead title="Dates" />);
    expect(screen.getByRole('heading', { name: 'Dates' })).not.toHaveAttribute('tabindex');
    rerender(<SectionHead title="Dates" tabIndex={-1} />);
    expect(screen.getByRole('heading', { name: 'Dates' })).toHaveAttribute('tabindex', '-1');
  });

  it('draws one separator per boundary: the opening rule or divider, not the running rule too', () => {
    const strong = render(<SectionHead title="Dates" />).container.firstChild;
    expect(strong).toHaveClass('section-boundary');
    expect(strong.querySelector('.section-rule')).not.toBeNull();
    expect(strong.querySelector('.folio__rule')).toBeNull();
    // The spacer stays, so a folio or an action still sits at the trailing edge.
    expect(strong.querySelector('.section-head > span.flex-1[aria-hidden="true"]')).not.toBeNull();

    const divider = render(
      <EventConfigContext.Provider value={{ theme: { motifArt: { divider: 'branding/a1b2/vine.png' } } }}>
        <SectionHead title="Dates" />
      </EventConfigContext.Provider>,
    ).container.firstChild;
    expect(divider).toHaveClass('section-boundary');
    expect(divider.querySelector('.folio__rule')).toBeNull();

    // With no opening rule the running rule is the only separator, so it stays.
    const bare = render(<SectionHead title="Dates" rule="none" />).container.firstChild;
    expect(bare).not.toHaveClass('section-boundary');
    expect(bare.querySelector('.folio__rule')).not.toBeNull();
  });

  it('drops the top rule of the first row right under a boundary, but not of a card, outside any layer', () => {
    const rule = indexCss.match(/\n(\.section-boundary \+ ul > li:first-child:not\(\.site-card\),\n\.section-boundary \+ div > ul:first-child > li:first-child:not\(\.site-card\)) \{\n {2}border-block-start-width: 0;\n\}/);
    expect(rule).not.toBeNull();
    // Top level, outside every @layer, so it outranks the row's border
    // utility and the layered .session-block rule.
    const before = indexCss.slice(0, rule.index).replace(/\/\*[^]*?\*\//g, '');
    const depth = (before.match(/\{/g) || []).length - (before.match(/\}/g) || []).length;
    expect(depth).toBe(0);
  });

  it('clips the first row of a leading grid and drops a sub-section head\'s rule under a boundary', () => {
    expect(indexCss).toMatch(
      /\.section-boundary \+ div > \.info-cards,\n\.section-boundary \+ div > :first-child \.section-lead \{\n {2}clip-path: inset\(var\(--rule-strong-width\) -100vmax -100vmax\);\n\}/,
    );
    const tierRule = '.section-boundary + section > .section-boundary > :first-child';
    expect(indexCss).toContain(`${tierRule} {\n  display: none;\n}`);
    // Only a tier head right under the outer head loses its separator. A
    // lede between them (SponsorStrip) starts a new boundary, so the tier
    // keeps its rule or uploaded divider.
    const wall = (lede) => {
      const host = document.createElement('section');
      host.innerHTML = '<div class="section-boundary"><span></span></div>' + (lede ? '<p>Thanks to our sponsors.</p>' : '')
        + '<section><div class="section-boundary"><span class="tier-rule"></span></div></section>'
        + '<section><div class="section-boundary"><span class="tier-rule"></span></div></section>';
      return host.querySelectorAll(tierRule);
    };
    expect(wall(false)).toHaveLength(1);
    expect(wall(true)).toHaveLength(0);
  });
});

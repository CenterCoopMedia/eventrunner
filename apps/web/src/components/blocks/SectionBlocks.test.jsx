// Section layout (issue #1153): two columns split the section's blocks in
// reading order, the first half on the left and the rest on the right.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, waitFor } from '@testing-library/react';
import SectionBlocks from './SectionBlocks.jsx';

const text = (value) => ({ blockType: 'text', value });

function columnTexts(container) {
  const grid = container.querySelector('.section-blocks--columns');
  return [...grid.children].map((column) => column.textContent);
}

describe('SectionBlocks layout', () => {
  it('sizes a run of stats by its column: the column rule reaches each run grid', () => {
    const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'SectionBlocks.css'), 'utf8');
    const selector = css.match(/^(\.section-blocks--columns[^{]*\.grid) \{/m)?.[1];
    expect(selector).toBeTruthy();
    const stat = (n) => ({ id: `s${n}`, blockType: 'stat', value: String(n), label: `Stat ${n}` });
    const { container } = render(<SectionBlocks layout="columns" blocks={[stat(1), stat(2), stat(3), stat(4)]} />);
    expect(container.querySelectorAll(selector)).toHaveLength(2);
  });

  it('puts the first half on the left and the rest on the right', () => {
    const { container } = render(
      <SectionBlocks layout="columns" blocks={[text('One'), text('Two'), text('Three')]} />,
    );
    expect(columnTexts(container)).toEqual(['OneTwo', 'Three']);
  });

  it('counts blocks one by one, so four questions split two and two', () => {
    const faq = (n) => ({ id: `q${n}`, blockType: 'faq_item', question: `Question ${n}?`, answer: `<p>Answer ${n}.</p>` });
    const { container } = render(<SectionBlocks layout="columns" blocks={[faq(1), faq(2), faq(3), faq(4)]} />);
    const [left, right] = columnTexts(container);
    expect(left).toContain('Question 1?');
    expect(left).toContain('Question 2?');
    expect(right).toContain('Question 3?');
    expect(right).toContain('Question 4?');
    expect(left).not.toContain('Question 3?');
  });

  it('keeps a run of link groups in one column, one list per group', async () => {
    const link = (n, group) => ({ id: `l${n}`, blockType: 'link_group', group, label: `Link ${n}`, url: `https://example.org/${n}` });
    const { container } = render(
      <SectionBlocks layout="columns" blocks={[text('Intro'), link(1, 'A'), link(2, 'B'), link(3, 'A'), link(4, 'B')]} />,
    );
    // The run is drawn by the lazy LinkGroupBlock (#1201): wait for its links.
    await waitFor(() => expect(container.querySelectorAll('a')).toHaveLength(4));
    const [left] = columnTexts(container);
    expect(left).toBe('Intro');
    // The four links are one run on the right: one heading per group.
    expect([...container.querySelectorAll('.section-blocks__rest h3')].map((h) => h.textContent)).toEqual(['A', 'B']);
  });

  it('keeps the long read opening on the first block only', () => {
    const rich = (n) => ({ id: `r${n}`, blockType: 'richtext', value: `<p>Paragraph ${n}.</p>` });
    const { container } = render(
      <div className="long-read-opening"><SectionBlocks layout="columns" blocks={[rich(1), rich(2)]} /></div>,
    );
    // The selector index.css gives the opening.
    const opening = container.querySelectorAll('.long-read-opening .rich-text:first-child:not(.section-blocks__rest > *) > p:first-child');
    expect([...opening].map((p) => p.textContent)).toEqual(['Paragraph 1.']);
  });

  it('keeps a single block in one column', () => {
    const { container } = render(<SectionBlocks layout="columns" blocks={[text('Only')]} />);
    expect(columnTexts(container)).toEqual(['Only']);
    // The lone column spans both tracks (SectionBlocks.css).
    const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'SectionBlocks.css'), 'utf8');
    expect(css).toMatch(/\.section-blocks--columns > :only-child \{\s*grid-column: 1 \/ -1;/);
    expect(container.querySelector('.section-blocks--columns > :only-child')).not.toBeNull();
  });

  it('draws the reading width with no layout class when no layout is given', () => {
    const { container } = render(<SectionBlocks blocks={[text('One')]} />);
    expect(container.querySelector('.section-blocks')).toBeNull();
    expect(container.textContent).toBe('One');
  });

  it('marks a ruled run that opens the section as its lead, and nothing else', () => {
    const stat = (n) => ({ id: `s${n}`, blockType: 'stat', value: String(n), label: `Stat ${n}` });
    const faq = (n) => ({ id: `q${n}`, blockType: 'faq_item', question: `Q${n}`, answer: `A${n}` });
    const lead = (blocks, layout) => render(<SectionBlocks blocks={blocks} layout={layout} />)
      .container.querySelectorAll('.section-lead');
    const opening = lead([stat(1), stat(2), text('After')]);
    expect(opening).toHaveLength(1);
    expect(opening[0].querySelector('dl.grid')).not.toBeNull();
    // A run below other content is not at the boundary.
    expect(lead([text('Before'), stat(1)])).toHaveLength(0);
    // A run of questions is a closed box, so it keeps its top edge.
    expect(lead([faq(1), faq(2)])).toHaveLength(0);
    // Two columns: only the first column's opening run is the lead.
    expect(lead([stat(1), text('Two'), stat(3), stat(4)], 'columns')).toHaveLength(1);
  });
  it('marks the right column\'s opening run so it loses its rule only beside the left', () => {
    const stat = (n) => ({ id: `s${n}`, blockType: 'stat', value: String(n), label: `Stat ${n}` });
    const side = (blocks) => render(<SectionBlocks blocks={blocks} layout="columns" />)
      .container.querySelectorAll('.section-blocks__rest > .section-lead-side');
    // Four stats split two and two: both columns open on a ruled run.
    expect(side([stat(1), stat(2), stat(3), stat(4)])).toHaveLength(1);
    // A right column that opens on text has no ruled run to mark.
    expect(side([stat(1), stat(2), text('Three'), stat(4)])).toHaveLength(0);
    // The reading layout has no right column.
    expect(render(<SectionBlocks blocks={[stat(1), stat(2)]} />).container.querySelector('.section-lead-side')).toBeNull();
    // Clipped only inside the frame's side-by-side width, so a stacked right
    // column, which starts below the left, keeps its rule.
    const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'SectionBlocks.css'), 'utf8');
    expect(css).toMatch(/\.section-blocks-frame \{\s*container: section-blocks \/ inline-size;/);
    expect(css).toMatch(
      /@container section-blocks \(min-width: 40rem\) \{\s*\.section-boundary \+ div > :first-child \.section-lead-side \{\s*clip-path: inset\(var\(--rule-strong-width\) -100vmax -100vmax\);/,
    );
  });
});

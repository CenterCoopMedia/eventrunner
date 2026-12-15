// The nameplate device the `masthead` header draws (design brief §2.1).
//
// Two things are load-bearing here and both are checked below: the block is
// type and rules only (no banner, no background image), and its dates and
// edition line sit INSIDE the rule-bounded block, which is the one place
// brief §2.4 allows metadata near a title. The name is not a heading — the
// site identity repeats on every page, so each page keeps its own <h1>.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import Nameplate, { buildNameplate } from './Nameplate.jsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const indexCss = fs.readFileSync(path.resolve(here, '..', '..', 'index.css'), 'utf8');

function renderPlate(props) {
  return render(
    <MemoryRouter>
      <Nameplate {...props} />
    </MemoryRouter>,
  );
}

describe('buildNameplate', () => {
  const eventConfig = {
    name: '[Fixture] Harbour Summit',
    shortName: 'FX-SUMMIT',
    timezone: 'America/New_York',
    days: [{ date: '2026-10-14' }, { date: '2026-10-16' }],
    venue: { name: '[Fixture] Hall', city: 'Fixtureville', region: 'FX' },
  };

  it('builds the three lines from config/event', () => {
    expect(buildNameplate(eventConfig)).toEqual({
      name: '[Fixture] Harbour Summit',
      dates: 'October 14–16, 2026',
      edition: 'Fixtureville, FX',
    });
  });

  it('prefers the short name for the compact treatment', () => {
    expect(buildNameplate(eventConfig, { compact: true }).name).toBe('FX-SUMMIT');
  });

  it('falls back to the venue name when the venue has no city', () => {
    const venue = { name: '[Fixture] Hall' };
    expect(buildNameplate({ ...eventConfig, venue }).edition).toBe('[Fixture] Hall');
  });

  it('survives a malformed runtime config without throwing', () => {
    // config/event is a fail-soft overlay (ADR 0001, decision 4): a live write can
    // deliver a partial or wrongly typed document, and the shell that wraps
    // every route must still render.
    expect(buildNameplate({ name: 42, venue: 'not an object', days: null })).toEqual({
      name: '',
      dates: null,
      edition: null,
    });
    expect(buildNameplate(undefined).name).toBe('');
  });
});

describe('Nameplate', () => {
  it('renders the name, the dates, and the edition line inside one block', () => {
    const { container } = renderPlate({
      name: '[Fixture] Harbour Summit',
      dates: 'October 14–16, 2026',
      edition: 'Fixtureville, FX',
    });
    const block = container.querySelector('.nameplate');
    expect(block).not.toBeNull();
    expect(block.textContent).toContain('[Fixture] Harbour Summit');
    expect(block.textContent).toContain('October 14–16, 2026');
    expect(block.textContent).toContain('Fixtureville, FX');
  });

  it('sets the dateline in the mono face so the figures stay a column', () => {
    const { container } = renderPlate({ name: 'X', dates: 'October 14–16, 2026' });
    expect(container.querySelector('.font-mono').textContent).toBe('October 14–16, 2026');
  });

  it('is type and rules only — no image, no background', () => {
    const { container } = renderPlate({ name: 'X', dates: 'D', edition: 'E' });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[style*="background-image"]')).toBeNull();
  });

  it('is not a heading on a running header, so a page keeps one h1', () => {
    renderPlate({ name: '[Fixture] Harbour Summit', dates: 'D' });
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('can still carry a heading where a caller asks for one', () => {
    // The shell never asks: the header identity is a running site name. The
    // prop stays because a page whose subject IS the nameplate can use it.
    renderPlate({ name: '[Fixture] Harbour Summit', nameAs: 'h1', nameId: 'site-title' });
    const heading = screen.getByRole('heading', {
      level: 1,
      name: '[Fixture] Harbour Summit',
    });
    expect(heading).toHaveClass('nameplate__name');
    expect(heading).toHaveAttribute('id', 'site-title');
  });

  it('links the name home when a destination is given', () => {
    renderPlate({ name: '[Fixture] Harbour Summit', to: '/' });
    expect(
      screen.getByRole('link', { name: '[Fixture] Harbour Summit' }),
    ).toHaveAttribute('href', '/');
  });

  it('steps the name down for the compact treatment and keeps both rules', () => {
    const { container } = renderPlate({ name: 'X', variant: 'compact' });
    expect(container.querySelector('.nameplate')).toHaveClass('nameplate--compact');
  });

  it('renders the block with no dateline at all rather than an empty line', () => {
    const { container } = renderPlate({ name: 'X' });
    expect(container.querySelectorAll('.nameplate p')).toHaveLength(1);
  });

  it('has no fallback mark, and retains a client mark', () => {
    // A deployment without an uploaded mark keeps the title block clear.
    // A client's own branding mark remains part of the name lockup.
    const { container, rerender } = renderPlate({ name: 'X' });
    expect(container.querySelector('[data-motif-slot="nameplate-mark"]')).toBeNull();
    expect(container.querySelector('img')).toBeNull();

    rerender(
      <MemoryRouter>
        <Nameplate name="X" mark={<img src="/branding/mark.svg" alt="" />} />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-motif-slot="nameplate-mark"]')).toBeNull();
    expect(container.querySelector('img')).toHaveAttribute('src', '/branding/mark.svg');
  });

  it('closes the full treatment with the divider slot, and the running head without it', () => {
    // Atlas moment 1: a schematic line diagram closes the title block. A
    // running header is not a title block, so it carries no divider.
    const { container } = renderPlate({ name: 'X' });
    expect(container.querySelector('[data-motif-slot="divider"]')).not.toBeNull();

    const compact = renderPlate({ name: 'X', variant: 'compact' });
    expect(compact.container.querySelector('[data-motif-slot="divider"]')).toBeNull();
  });

  it('carries two coordinate marks, decorative and drawn at a token width', () => {
    const { container } = renderPlate({ name: 'X' });
    const marks = container.querySelectorAll('.nameplate__coordinate');
    expect(marks).toHaveLength(2);
    for (const mark of marks) expect(mark).toHaveAttribute('aria-hidden', 'true');
  });

  it('lets the wordmark break a word too long for the stage at 320px', () => {
    // MEASURED on a built demo, in headless Chromium at a viewport of
    // exactly 320px: the demo event's name holds "Harborlight", set at the
    // 44px nameplate size in each style's own face — 241px on Civic, 256px
    // on Field Guide — so with the mark and the gutter the row's minimum is
    // wider than the 272px stage. Field Guide is the style whose word also
    // crosses the viewport edge, and all six of its routes scrolled
    // sideways by 8px; the book's masthead figure, framed in a 224px box,
    // went 17px past on Civic and 16px on Newsroom.
    //
    // `wrap-anywhere` rather than `break-words`: break-word draws the break
    // but leaves the row's minimum at the whole word, so the row overflows
    // its box anyway. jsdom lays out nothing, so what is checked here is
    // the class that made the measurement come out at 272px.
    const { container } = renderPlate({ name: 'Harborlight Media Summit', to: '/' });
    const row = container.querySelector('.nameplate__name span');
    expect(row.className).toContain('inline-flex');
    expect(row.className).toContain('wrap-anywhere');
    expect(row.className).not.toContain('break-words');
  });

  it.each(['full', 'compact'])('keeps the mark beside the first line when the name wraps (%s)', (variant) => {
    // `items-start`, not `items-center` (issue #252): with centring, a name
    // that wrapped to two lines stranded the mark beside the middle of its
    // own row — the demo name rendered as "Harborlig / ht Media Summit" at
    // 320px with the mark floating between them. Starting the alignment
    // pins the mark to the first line at every width, and to the only line
    // when the name does not wrap, so the at-rest figure moves by at most
    // the mark's own overhang. jsdom lays flex out only through the class,
    // so the class is what is asserted, in both treatments and with both
    // the motif slot and a client mark.
    const motif = renderPlate({ name: 'Harborlight Media Summit', variant });
    const row = motif.container.querySelector('.nameplate__name span');
    expect(row.className).toContain('items-start');
    expect(row.className).not.toContain('items-center');

    const marked = renderPlate({
      name: 'Harborlight Media Summit',
      variant,
      mark: <img src="/branding/mark.svg" alt="" />,
    });
    const markedRow = marked.container.querySelector('.nameplate__name span');
    expect(markedRow.className).toContain('items-start');
  });

  it('centres the mark on a name that cannot wrap (oneLine, the running header)', () => {
    const { container } = renderPlate({
      name: 'Harborlight Media Summit',
      variant: 'compact',
      mark: <img src="/branding/mark.svg" alt="" />,
      oneLine: true,
    });
    const row = container.querySelector('.nameplate__name span');
    expect(row.className).toContain('items-center');
    expect(row.className).not.toContain('items-start');
  });

  it('lays the lockup out the way the Header style sets the block', () => {
    // A start-aligned masthead puts the name at one end of the measure and
    // the dateline at the other, which is space-between. A CENTRED one wants
    // neither end: with space-between, a dateline that wrapped under a long
    // centred name landed at the start of the row, reading as a stray line.
    // jsdom does not lay flex out, so the rule itself is what is checked.
    expect(indexCss).toMatch(
      /\.nameplate__lockup \{[^}]*justify-content: space-between;/,
    );
    expect(indexCss).toMatch(
      /@container style\(--nameplate-align: center\) \{\s*\.nameplate__lockup \{\s*justify-content: center;/,
    );
  });
});

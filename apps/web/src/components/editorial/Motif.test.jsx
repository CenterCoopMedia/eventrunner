// Motif — the rendered form of one motif slot (design brief §2.3, §3.8).
//
// Four things are load-bearing and all four are checked here: a motif is
// decorative to a screen reader, it never intercepts a pointer, it paints
// through a mask so it inherits theme ink, and the slot names it knows are
// the slot names the token source declares.
//
// The fifth rule — "renders nothing when the active set is `none`" — is CSS,
// not JavaScript: `data-motif-set` is the switch (§3.8), so the gate has to
// live where the attribute does or a preview frame and the page would
// disagree. It is asserted against index.css below rather than described.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import Motif, { MOTIF_SLOTS, useMotifArt } from './Motif.jsx';
import EventConfigContext from '../../contexts/EventConfigContext.jsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..', '..');
const motifs = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'design', 'tokens', 'motifs.json'), 'utf8'),
);
const indexCss = fs.readFileSync(path.resolve(here, '..', '..', 'index.css'), 'utf8');
// The section mark is drawn only in the specimen book, so its rule lives in
// the book's own stylesheet (#1992).
const specimenCss = fs.readFileSync(path.resolve(here, '..', '..', 'pages', 'specimen', 'Specimen.css'), 'utf8');

describe('Motif', () => {
  it('renders every declared slot and nothing else', () => {
    expect([...MOTIF_SLOTS]).toEqual(motifs.slots);
    for (const slot of MOTIF_SLOTS) {
      const { container } = render(<Motif slot={slot} />);
      expect(container.querySelector(`[data-motif-slot="${slot}"]`)).not.toBeNull();
      expect(container.querySelector(`.motif.motif--${slot}`)).not.toBeNull();
    }
    const { container } = render(<Motif slot="not-a-slot" />);
    expect(container.firstChild).toBeNull();
  });

  it('is decorative: hidden from the accessibility tree and inert to the pointer', () => {
    const { container } = render(<Motif slot="divider" />);
    expect(container.firstChild).toHaveAttribute('aria-hidden', 'true');
    expect(container.firstChild.textContent).toBe('');
    expect(indexCss).toMatch(/\.motif \{[^}]*pointer-events: none;/);
  });

  it('paints through a mask, so a drawing inherits theme ink in both modes', () => {
    // Brief §3.8 allows two forms and this is one of them. An <img> or a
    // url() fill cannot inherit --color-ink-motif, so neither may appear.
    expect(indexCss).toMatch(/\.motif \{[^}]*background-color: rgb\(var\(--color-ink-motif-rgb\)\);/);
    for (const slot of MOTIF_SLOTS) {
      expect(slot === 'section-mark' ? specimenCss : indexCss).toContain(`mask-image: var(--motif-${slot});`);
    }
    const { container } = render(<Motif slot="empty-state" />);
    expect(container.querySelector('img')).toBeNull();
  });

  it('is taken out of the layout entirely under the `none` set', () => {
    // The gate is attribute-scoped, not :root-only, so the admin's
    // live-preview frame resolves it the same way a whole page does.
    // An owner's SVG upload is the one mask that stays: it is the owner's.
    expect(indexCss).toMatch(/\[data-motif-set='none'\] \.motif:not\(\.motif--uploaded\) \{\s*display: none;\s*\}/);
  });

  it('has an asset or an explicit display gate for every supported slot', () => {
    // An absent mask must leave no painted box. Cartographic empty states
    // deliberately use only their rule and message; all other active slots
    // still require their declared asset.
    for (const [id, set] of Object.entries(motifs.sets)) {
      if (id === 'none') continue;
      for (const slot of motifs.slots) {
        if (id === 'cartographic' && slot === 'empty-state') {
          expect(set.slots[slot]).toBeNull();
          expect(indexCss).toMatch(/\[data-motif-set='cartographic'\] \.motif--empty-state:not\(\.motif--uploaded\) \{\s*display: none;\s*\}/);
          continue;
        }
        expect(set.slots[slot], `${id} declares the ${slot} slot`).toBeTruthy();
        expect(
          fs.existsSync(
            path.join(REPO_ROOT, 'apps', 'web', 'public', 'motifs', set.assetDir, set.slots[slot]),
          ),
          `${id}/${set.slots[slot]} exists`,
        ).toBe(true);
      }
    }
  });

  it('draws owner art as a decorative image in place of the mask, keeping its own colors', () => {
    const { container } = render(<Motif slot="empty-state" src="https://cdn.test/cat.png" />);
    const img = container.querySelector('img');
    expect(img).toHaveAttribute('src', 'https://cdn.test/cat.png');
    expect(img).toHaveAttribute('alt', '');
    expect(img).toHaveAttribute('aria-hidden', 'true');
    expect(img).toHaveClass('motif-art', 'motif-art--empty-state');
    expect(img).not.toHaveClass('motif');
    expect(indexCss).toMatch(/\.motif-art \{[^}]*pointer-events: none;/);
  });

  it('masks an uploaded SVG with the theme ink, so one-color line art shows on any ground', () => {
    const src = 'https://cdn.test/v0/b/site/o/branding%2Fa1b2%2Fvine.svg?alt=media';
    const { container } = render(<Motif slot="divider" src={src} />);
    const layer = container.firstChild;
    expect(container.querySelector('img')).toBeNull();
    expect(layer).toHaveClass('motif', 'motif--divider', 'motif--uploaded');
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    expect(layer.style.getPropertyValue('--motif-upload')).toBe(`url(${JSON.stringify(src)})`);
    expect(indexCss).toMatch(/\.motif\.motif--uploaded \{[^}]*mask-image: var\(--motif-upload\);/);
    const mark = render(<Motif slot="nameplate-mark" src={src} className="site-header-motif-mark" />).container.firstChild;
    expect(mark).toHaveClass('motif', 'motif--nameplate-mark', 'motif--uploaded', 'site-header-motif-mark');
  });

  it('reads only an uploaded path from config/theme.motifArt, and nothing outside a provider', () => {
    function Probe({ slot }) {
      return <span data-testid="art">{useMotifArt(slot) ?? 'bundled'}</span>;
    }
    const theme = { motifArt: { divider: 'branding/a1b2/vine.svg', 'empty-state': 'branding/flat.svg' } };
    const inside = (slot) => render(
      <EventConfigContext.Provider value={{ theme }}><Probe slot={slot} /></EventConfigContext.Provider>,
    ).container.textContent;
    expect(inside('divider')).toContain('branding%2Fa1b2%2Fvine.svg');
    expect(inside('empty-state')).toBe('bundled');
    expect(inside('nameplate-mark')).toBe('bundled');
    expect(render(<Probe slot="divider" />).container.textContent).toBe('bundled');
  });

  it('draws the nameplate mark and its tail as sibling layers, so the tail can turn alone', () => {
    const { container } = render(<Motif slot="nameplate-mark" className="site-header-motif-mark" />);
    const box = container.firstChild;
    expect(box).toHaveClass('motif-mark', 'site-header-motif-mark');
    expect(box).toHaveAttribute('aria-hidden', 'true');
    expect([...box.children].map((layer) => layer.className)).toEqual([
      'motif motif--nameplate-mark',
      'motif motif--nameplate-tail',
    ]);
    // The slot attribute marks the masked drawing, as for every other slot.
    expect(container.querySelector('[data-motif-slot="nameplate-mark"]')).toBe(box.firstChild);
    // A set without a tail leaves the layer out rather than painting an
    // unmasked box, and the `none` set removes the whole mark.
    expect(indexCss).toMatch(/\.motif--nameplate-tail \{[^}]*display: var\(--motif-nameplate-tail-display, none\);/);
    expect(indexCss).toMatch(/\[data-motif-set='none'\] \.motif-mark \{\s*display: none;/);
  });

  it('moves only under the site switch and never when the reader asks for less motion', () => {
    const blocks = [...indexCss.matchAll(/@media \(prefers-reduced-motion: no-preference\)[^{]*\{([\s\S]*?)\n {2}\}\n/g)]
      .map((match) => match[1])
      .filter((block) => block.includes('motif-motion'));
    const motion = blocks.join('\n');
    // Uploaded marks breathe too, as an SVG mask or as an image.
    expect(motion).toContain("[data-theme-options~='motif-motion'] :is(.motif-mark, .motif--nameplate-mark.motif--uploaded, .motif-art--nameplate-mark)");
    expect(motion).toContain("[data-theme-options~='motif-motion'] .motif--nameplate-tail");
    const outside = blocks.reduce((css, block) => css.replace(block, ''), indexCss);
    expect(outside).not.toMatch(/animation: motif-(?:breathe|tail-flick)/);
  });

  it('pins each set tail to a drawn file and a pivot', () => {
    for (const [id, set] of Object.entries(motifs.sets)) {
      if (!set.nameplateTail) continue;
      expect(set.nameplateTail.pivot, `${id} tail pivot`).toMatch(/^[\d.]+% [\d.]+%$/);
      expect(
        fs.existsSync(path.join(REPO_ROOT, 'apps', 'web', 'public', 'motifs', set.assetDir, set.nameplateTail.part)),
        `${id}/${set.nameplateTail.part} exists`,
      ).toBe(true);
    }
    expect(motifs.sets.windowsill.nameplateTail).toBeTruthy();
  });
});

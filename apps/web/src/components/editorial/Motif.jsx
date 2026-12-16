// Motif — one named slot of the active motif set (design brief §2.3, §3.8).
//
// A motif set is a group of small drawings a preset may enable. The four
// launch slots are `section-mark`, `divider`, `nameplate-mark`, and
// `empty-state`. Field Guide ships `botanical` on, Atlas ships
// `cartographic` on, and the other four presets ship `none`.
//
// HOW IT RENDERS. Brief §3.8 allows exactly two forms, and this is the first
// of them: the slot's asset is a CSS `mask-image` and the paint is
// `background-color: rgb(var(--color-ink-motif-rgb))`. That is what lets a
// drawing inherit theme ink in both modes. An external `<img>` cannot, and a
// CSS `url()` fill cannot, so neither is ever used here.
//
// WHICH ASSET. Nothing in this component names a file, a set, or a preset.
// The generated stylesheet emits one `[data-motif-set]` block per set, each
// resolving the four slot tokens to that set's assets, and `<html>` carries
// `data-motif-set` (EventConfigProvider writes it; the admin preview frame
// carries its own). So switching sets is an attribute change, exactly like
// switching a theme — see index.css for the `.motif` rules themselves.
//
// WHEN IT RENDERS NOTHING. Under the `none` set every slot resolves to
// `none`, and index.css takes the element out of the layout entirely
// (`[data-motif-set='none'] .motif { display: none }`). That gate is CSS
// rather than JavaScript on purpose: the attribute is the switch, so a
// preview frame or a live theme switch resolves the same way the page does,
// with no second source of truth. An unknown slot name renders nothing at
// all, here.
//
// DENSITY. Brief §2.3: at most three motifs on a page. That is held by
// wiring, not by this component — the site renders a motif in three places
// only (the nameplate's mark, the nameplate's closing divider, and the
// public empty state). One exception: section dividers (below), which a
// site chooses for that job.
//
// THE NAMEPLATE MARK is two masked layers in one box: the drawing and, for a
// set that draws it apart, the tail (motifs.json $nameplate-tail-note). Two
// layers, not one, because a mask clips its children: the tail has to be a
// sibling to turn on its own. index.css moves them only under the site's
// motifMotion switch and never under prefers-reduced-motion.
//
// OWNER ART. An owner may upload their own drawing for the three rendered
// slots (`config/theme.motifArt`). An SVG upload is line art like the
// sets' own, so it is a mask too and takes the theme's ink: a one-color
// drawing cannot vanish on a dark ground. A PNG, JPEG or WebP keeps its
// own colors, so it is the one case drawn as an <img>: a mask would paint
// an opaque raster as a solid block. Either shows whatever the active set
// is, because the upload is the owner's choice; an empty slot keeps the
// set's bundled drawing.
//
// SECTION DIVIDERS. With an uploaded divider, or with the site's
// setDividers switch and a set that draws one, a page draws the divider once,
// between its opening and its first section (lib/openingDivider.js, #2065),
// and every section head opens on the hairline (SectionHead.jsx).
//
// A motif is decorative. It is `aria-hidden`, it never carries meaning, and
// `pointer-events: none` keeps it out of the way of everything that does. A
// mark that carries meaning is an icon (see WayfindingIcon.jsx), not a
// motif.

import { resolveMotifSet } from 'shared/themeAppearance';
import { useContext } from 'react';
import EventConfigContext from '../../contexts/eventConfigContextObject.js';
import { uploadedBrandingSrc } from '../../lib/mediaSource.js';

/**
 * Slot → the class that draws it.
 *
 * Written out rather than built from the slot name, and it has to be:
 * Tailwind tree-shakes anything in `@layer components` whose class name it
 * cannot find as a literal string in the source it scans. A class assembled
 * from a template literal is not a literal string, so `motif--divider`
 * would be purged from the stylesheet — and an unmasked `.motif` paints as
 * a solid rectangle of ink, which is the worst possible way to fail.
 */
const SLOT_CLASS = Object.freeze({
  'section-mark': 'motif--section-mark',
  divider: 'motif--divider',
  'nameplate-mark': 'motif--nameplate-mark',
  'empty-state': 'motif--empty-state',
});

/** Slot → the class that sizes owner art. Literal strings, for the same reason. */
const ART_CLASS = Object.freeze({
  divider: 'motif-art--divider',
  'nameplate-mark': 'motif-art--nameplate-mark',
  'empty-state': 'motif-art--empty-state',
});

/** The launch slots (brief §3.8). Kept in step with design/tokens/motifs.json. */
export const MOTIF_SLOTS = Object.freeze(Object.keys(SLOT_CLASS));

/**
 * The owner's uploaded art for a slot, or null for the bundled drawing.
 * Only an uploaded media-library path counts (`uploadedBrandingSrc`).
 * Outside an EventConfigProvider (specimen pages, isolated renders) there
 * is no theme, so the bundled drawing shows.
 *
 * @param {string} slot
 * @returns {string|null}
 */
export function useMotifArt(slot) {
  return uploadedBrandingSrc(useOptionalTheme()?.motifArt?.[slot]);
}

/**
 * The provider's theme, or null outside one (specimen pages, a standalone
 * header). The context object comes from its own module, so this leaf
 * never loads the provider or its build snapshot.
 */
export function useOptionalTheme() {
  return useContext(EventConfigContext)?.theme ?? null;
}

/**
 * The page's divider: the owner's uploaded divider, the set's divider under
 * the setDividers switch, or nothing (section heads keep the strong rule).
 * With one, the page draws it once and section heads take the hairline. The
 * `none` set draws no divider, so it keeps the rule.
 *
 * @returns {{ src: string|null }|null}
 */
export function useSectionDivider() {
  const theme = useOptionalTheme();
  const src = uploadedBrandingSrc(theme?.motifArt?.divider);
  if (src) return { src };
  if (theme?.setDividers === true && resolveMotifSet(theme) !== 'none') return { src: null };
  return null;
}

/**
 * How the page's one opening ornament is drawn (lib/openingDivider.js,
 * index.css `[data-opening-divider]`): the set's own drawing, an uploaded
 * SVG masked in the page's ink like the set's, or an uploaded picture in
 * its own colors. Null when the site has no divider.
 *
 * @param {{ src: string|null }|null} divider useSectionDivider's answer
 * @returns {{ kind: 'set'|'mask'|'art', style?: object }|null}
 */
export function openingDividerDrawing(divider) {
  if (!divider) return null;
  if (!divider.src) return { kind: 'set' };
  const style = { '--opening-divider-art': `url(${JSON.stringify(divider.src)})` };
  return { kind: isSvgSrc(divider.src) ? 'mask' : 'art', style };
}

/** Whether an uploaded file is an SVG, from its URL's path. */
function isSvgSrc(src) {
  try {
    return decodeURIComponent(new URL(src, 'https://site.invalid').pathname).toLowerCase().endsWith('.svg');
  } catch {
    return false;
  }
}

/**
 * @param {{ slot: string, className?: string, src?: string|null }} props
 */
export default function Motif({ slot, className = '', src = null }) {
  const slotClass = SLOT_CLASS[slot];
  if (!slotClass) return null;
  if (src && ART_CLASS[slot] && isSvgSrc(src)) {
    return (
      <span
        aria-hidden="true"
        data-motif-slot={slot}
        className={['motif', slotClass, 'motif--uploaded', className].filter(Boolean).join(' ')}
        style={{ '--motif-upload': `url(${JSON.stringify(src)})` }}
      />
    );
  }
  if (src && ART_CLASS[slot]) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        data-motif-slot={slot}
        className={['motif-art', ART_CLASS[slot], className].filter(Boolean).join(' ')}
      />
    );
  }
  if (slot === 'nameplate-mark') {
    // `data-motif-slot` stays on the masked drawing, as on every other slot.
    return (
      <span aria-hidden="true" className={['motif-mark', className].filter(Boolean).join(' ')}>
        <span aria-hidden="true" data-motif-slot={slot} className="motif motif--nameplate-mark" />
        <span className="motif motif--nameplate-tail" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      data-motif-slot={slot}
      className={['motif', slotClass, className].filter(Boolean).join(' ')}
    />
  );
}

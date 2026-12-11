// AvatarArt — a drawn face for a person with no photo (#1830), from the
// Winkfold packs vendored in ./avatarArt (MIT; scripts/vendor-winkfold-avatars.mjs).
//
// Loaded on demand (Avatar.jsx), so a site that keeps the initial never
// downloads the art. Rendered locally: nothing here calls a hosted API.
//
// DETERMINISTIC BY NAME. The same name always gets the same face and the
// same tone, so a person looks the same on every page and every visit.
//
// THE COLOURS ARE THE SITE'S. The art names its colour slots with data
// attributes; avatarArt/paint.css paints them from the theme tokens through the tone
// class, so every client's avatars sit in its own brand.
//
// MOTION IS THE SITE'S CHOICE. avatarArt.css animates only under
// `data-theme-options~='avatar-motion'` (theme.avatarMotion) and only for
// readers who have not asked their device for less motion.
import { AVATAR_PACKS } from './avatarArt/packs.js';
import './avatarArt/paint.css';
import './avatarArt/avatarArt.css';

/** Brand tones per pack; avatarArt/paint.css defines `.avatar-art--<pack>.avatar-art--tone-<n>`. */
export const AVATAR_TONES = Object.freeze({ blocks: 3, doodles: 2 });

/** FNV-1a, 32 bit: the same hash Winkfold uses, so a name keeps its face. */
export function hashSeed(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * @param {'blocks'|'doodles'} pack
 * @param {string} name
 */
export function pickArt(pack, name) {
  const items = AVATAR_PACKS[pack];
  if (!items?.length) return null;
  const seed = (typeof name === 'string' ? name.trim() : '') || '?';
  return {
    item: items[hashSeed(seed) % items.length],
    tone: hashSeed(`${seed}::tone`) % AVATAR_TONES[pack],
  };
}

export default function AvatarArt({ pack, name }) {
  const art = pickArt(pack, name);
  if (!art) return null;
  // The markup is vendored constant art, checked by the vendoring script for
  // plain shapes only; no person's data reaches it (the name only picks).
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox={art.item.viewBox}
      className={`avatar-art avatar-art--${pack} avatar-art--tone-${art.tone}`}
      data-art={art.item.id}
      dangerouslySetInnerHTML={{ __html: art.item.markup }}
    />
  );
}

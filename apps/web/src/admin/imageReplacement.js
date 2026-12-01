// Caption and credit belong to the picture they were written for. When a
// save puts a different picture in a placement that already had one, the
// old caption and credit are reset unless staff changed them, so a new
// picture never goes out under the old photographer's name. The forms keep
// the fields as typed; only the save applies this rule.

const TEXT_KEYS = ['caption', 'credit'];
const trimmed = (value) => (typeof value === 'string' ? value.trim() : '');

/** True when the form's picture replaces a different stored one. */
export function replacesStoredImage(storedImage, currentImage) {
  const before = trimmed(storedImage);
  const after = trimmed(currentImage);
  return Boolean(before && after && before !== after);
}

/**
 * The caption and credit to send when a save replaces the stored picture,
 * or null when it does not. A field staff changed goes out as typed; an
 * untouched one that still holds the old picture's text goes out as `reset`.
 *
 * @param {object|null|undefined} stored  the placement as saved now
 * @param {object} current                the placement as the form will save it
 * @param {{ imageKey?: string, reset: unknown }} options
 */
export function replacedImageText(stored, current, { imageKey = 'url', reset }) {
  if (!replacesStoredImage(stored?.[imageKey], current?.[imageKey])) return null;
  const out = {};
  for (const key of TEXT_KEYS) {
    const typed = trimmed(current[key]);
    const old = trimmed(stored[key]);
    if (typed && typed !== old) out[key] = typed;
    else if (old) out[key] = reset;
  }
  return out;
}

const TRANSLATED_KEYS = ['alt', 'caption'];

/**
 * The translations to save when a save replaces the stored picture, or null
 * when it does not or nothing changes. A translated alt text or caption
 * that still matches the stored one was written for the old picture and is
 * dropped, so the page falls back to the source text; one staff changed is
 * kept. A language left with no fields is dropped.
 */
export function replacedImageTranslations(stored, current, { imageKey = 'url', image } = {}) {
  if (!replacesStoredImage(stored?.[imageKey], image)) return null;
  const before = stored?.translations ?? {};
  const after = current?.translations ?? {};
  let changed = false;
  const out = {};
  for (const [language, fields] of Object.entries(after)) {
    const kept = { ...(fields ?? {}) };
    for (const key of TRANSLATED_KEYS) {
      if (Object.hasOwn(kept, key) && trimmed(kept[key]) === trimmed(before?.[language]?.[key])) {
        delete kept[key];
        changed = true;
      }
    }
    if (Object.keys(kept).length) out[language] = kept;
  }
  return changed ? out : null;
}

export const REPLACED_IMAGE_NOTE = 'Saving with a different picture clears the old caption and credit, unless you change them.';

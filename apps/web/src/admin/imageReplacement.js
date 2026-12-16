// Caption and credit belong to the picture they were written for. When a
// save puts a different picture in a placement that already had one, the
// old caption and credit are reset unless staff changed them, so a new
// picture never goes out under the old photographer's name. The forms keep
// the fields as typed; the save and the preview of what it will save apply
// this rule (blockWithReplacedImage).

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
 * @param {{ imageKey?: string, darkKey?: string, reset: unknown }} options
 *   with `darkKey`, an untouched picture for dark mode goes out as `reset` too
 */
export function replacedImageText(stored, current, { imageKey = 'url', darkKey, reset }) {
  if (!replacesStoredImage(stored?.[imageKey], current?.[imageKey])) return null;
  const out = {};
  if (darkKey && dropsDarkImage(stored, current, { imageKey, darkKey })) out[darkKey] = reset;
  for (const key of TEXT_KEYS) {
    const typed = trimmed(current[key]);
    const old = trimmed(stored[key]);
    if (typed && typed !== old) out[key] = typed;
    else if (old) out[key] = reset;
  }
  return out;
}

/**
 * True when the form replaces the stored picture but still holds the stored
 * picture for dark mode (issue 2055). That picture was made for the old one,
 * so the save drops it, as it drops the old caption. A dark picture staff
 * chose or cleared after the change is theirs and is kept.
 */
export function dropsDarkImage(stored, current, { imageKey = 'url', darkKey = 'darkUrl' } = {}) {
  if (!replacesStoredImage(stored?.[imageKey], current?.[imageKey])) return false;
  const old = trimmed(stored?.[darkKey]);
  return Boolean(old && trimmed(current?.[darkKey]) === old);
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

/**
 * An image block's form content as a save will send it: with a different
 * picture than the stored block, the old picture's untouched caption,
 * credit, picture for dark mode and translated descriptions are dropped. Other content is returned
 * as it is.
 *
 * @param {{ blockType: string, values?: object, translations?: object }} content
 * @param {object|null|undefined} stored  the block as saved now
 */
export function blockWithReplacedImage(content, stored) {
  if (content.blockType !== 'image') return content;
  const text = replacedImageText(stored, content.values ?? {}, { darkKey: 'darkUrl', reset: '' });
  const translations = replacedImageTranslations(stored, content, { image: content.values?.url });
  if (!text && !translations) return content;
  return {
    ...content,
    values: { ...content.values, ...(text ?? {}) },
    ...(translations ? { translations } : {}),
  };
}

export const REPLACED_IMAGE_NOTE = 'Saving with a different picture clears the old caption and credit, unless you change them.';

export const DROPPED_DARK_IMAGE_NOTE = 'The picture for dark mode was removed with the old picture. Choose one for the new picture, or put the old picture back to keep both.';

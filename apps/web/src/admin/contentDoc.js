// cmsContent document helpers for the content-block editor (issue #61).
//
// A cmsContent doc is keyed `<section>__<field>` (functions/src/cms/
// content.cjs) and carries `section`, `field`, and `blockType` as ordinary
// content fields plus whatever value fields that block type's registry
// entry (shared/blockTypes) declares. This module gives the editor a stable,
// typed form shape and immediate field feedback. The server repeats the
// required-field contract at the write boundary.
import { GALLERY_MAX_IMAGES, blockTypeFor, blockTypeLabel } from 'shared/blockTypes';
import { blockSearchText } from '../lib/blockSearchText.js';
import { hasRichTextContent } from 'shared/richTextContent';
import { googleMapsEmbedUrl, safeUrlHref } from 'shared/urlSafety';
import { DEFAULT_LATEST_UPDATES_COUNT, MAX_LATEST_UPDATES_COUNT, validLatestUpdatesCount } from 'shared/update';
import { isSeedOwned } from 'shared/seed';
import { MAX_ALT_LENGTH } from 'shared/imageCaption';
import { blockWithReplacedImage } from './imageReplacement.js';
import { FOOTER_SECTION_ID } from '../components/FooterLinkGroups.jsx';
import { isNavigationLink, isPublicPage, isSectionShown, offSectionIds } from 'shared/page';

/**
 * Mirrors functions/src/cms/content.cjs's DELETE_FIELD_SENTINEL exactly (a
 * parity test in contentDoc.test.js pins the two literals together). A
 * cmsContent doc's fields are addressed generically — cmsUpdateContent
 * merges whatever `fields` a caller sends onto the prior draft/live doc's
 * fields, so a partial edit never has to resend everything — but that
 * means switching a block's type here would otherwise leave the OLD type's
 * value fields (an faq_item's `answer`, a cta's `url`, …) stranded on the
 * doc forever. Setting one of those stale keys to this sentinel tells the
 * server to drop it instead of carrying it forward.
 */
export const DELETE_FIELD_SENTINEL = '__cms_delete_field__';

const BARE_DOMAIN = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+([a-z]{2,63}|xn--[a-z\d-]{1,59})(?:[/?#]|$)/i;
const RELATIVE_FILE_EXTENSION = /^(?:html?|pdf|ics|csv|docx?|xlsx?|pptx?|txt|png|jpe?g|webp|gif|svg)$/i;

/** Return the HTTPS destination the editor will save for a bare domain. */
export function inferredHttpsDestination(value) {
  if (typeof value !== 'string') return '';
  const address = value.trim();
  const suffix = BARE_DOMAIN.exec(address)?.[1];
  if (!suffix || RELATIVE_FILE_EXTENSION.test(suffix) || /[\\\p{Cc}]/u.test(address)) return '';
  return safeUrlHref(`https://${address}`);
}

/**
 * A block type's EDITABLE value fields — everything the registry declares
 * except `order`. `order` is real registry data for stat/list_item/
 * link_group. The section list sets it for every block type, so the value
 * form does not render a second Order input bound to different state.
 *
 * @param {string} blockTypeId
 */
export function valueFieldsOf(blockTypeId) {
  const type = blockTypeFor(blockTypeId);
  return (type?.fields ?? []).filter((field) => field.id !== 'order');
}

/**
 * Switches that are on unless a block stores `false` (#1508), so blocks
 * saved before the switch existed keep their look.
 */
const ON_BY_DEFAULT = Object.freeze({ banner: Object.freeze(['gradient']) });

function isOnByDefault(blockTypeId, fieldId) {
  return ON_BY_DEFAULT[blockTypeId]?.includes(fieldId) ?? false;
}

function blankValue(field, blockTypeId) {
  if (field.type === 'boolean') return isOnByDefault(blockTypeId, field.id);
  if (field.type === 'images') return [];
  return '';
}

/** A gallery picture as the editor holds it: a library path and its alt text. */
function galleryImage(entry) {
  return {
    url: typeof entry?.url === 'string' ? entry.url : '',
    alt: typeof entry?.alt === 'string' ? entry.alt : '',
  };
}

/** A blank `values` map for a block type: '' for text-ish fields, false for booleans unless on by default. */
export function blankContentValues(blockTypeId) {
  const values = {};
  for (const field of valueFieldsOf(blockTypeId)) {
    values[field.id] = blankValue(field, blockTypeId);
  }
  if (blockTypeId === 'latest_updates') values.count = DEFAULT_LATEST_UPDATES_COUNT;
  return values;
}

/**
 * Editable form state for a stored (live or draft) cmsContent doc, or a
 * fresh one when `doc` is nullish. Reads the block type's fields off the
 * doc directly rather than assuming any particular set, so switching block
 * types never carries stale values from the previous type along.
 *
 * @param {object|null} doc
 * @param {string} [blockTypeId] overrides `doc.blockType` (e.g. when a
 *   block type is chosen before any doc exists)
 */
export function toEditableContent(doc, blockTypeId) {
  const resolvedType = blockTypeId ?? doc?.blockType ?? '';
  const values = blankContentValues(resolvedType);
  for (const field of valueFieldsOf(resolvedType)) {
    const raw = doc?.[field.id];
    if (field.type === 'boolean') values[field.id] = isOnByDefault(resolvedType, field.id) ? raw !== false : raw === true;
    else if (field.type === 'number') values[field.id] = typeof raw === 'number' ? raw : values[field.id];
    else if (field.type === 'images') values[field.id] = Array.isArray(raw) ? raw.map(galleryImage) : [];
    else values[field.id] = typeof raw === 'string' ? raw : '';
  }
  return {
    blockType: resolvedType,
    order: typeof doc?.order === 'number' ? doc.order : '',
    visible: doc?.visible !== false,
    values,
    ...(doc?.translations ? { translations: doc.translations } : {}),
  };
}

/** A blank editable state for the create form, optionally pre-selecting a block type. */
export function blankContent(blockTypeId = '') {
  const values = blankContentValues(blockTypeId);
  if (blockTypeId === 'gallery') values.layout = 'grid';
  return {
    blockType: blockTypeId,
    order: '',
    visible: true,
    values,
  };
}

/**
 * The `fields` object cmsCreateContent/cmsUpdateContent expect: blockType,
 * an optional numeric order, and each of the block type's own value fields
 * coerced from the form's string/boolean state. `visible` travels as a
 * separate top-level request field (ADR 0001, decision 4), not inside `fields`.
 *
 * @param {{ blockType: string, order: number|string, values: object }} content
 * @returns {object}
 */
// A stored block's identity and the store's own bookkeeping
// (functions/src/cms/store.cjs RESERVED_FIELDS, content.cjs SEED_FIELDS).
// A copy takes every other stored field, so content kept outside the block
// type's own fields, such as an image's descriptionOverride, goes with it.
const NOT_COPIED = new Set([
  'id', 'section', 'field', 'order', 'visible', 'status', 'revision', 'basedOnRevision', 'draftRevision',
  'updatedAt', 'updatedBy', 'publishedAt', 'publishedBy', 'materialCount', 'blockVisible', 'seeded', 'seededAt',
]);

/** The fields a duplicate of a stored block is created with, at `order`. */
export function copiedContentFields(doc, order) {
  const fields = Object.fromEntries(Object.entries(doc ?? {}).filter(([key]) => !NOT_COPIED.has(key)));
  return { ...fields, order };
}

/**
 * A block form as the stored document a preview draws: its fields without
 * the deletion markers a save sends, plus the stored fields the form does
 * not edit (an image's descriptionOverride).
 */
export function previewContentDoc(form, { section, field, stored = null, unchanged = false }) {
  // The preview draws what a save would send, so a replaced picture shows
  // without the old picture's caption and credit (imageReplacement.js).
  const content = blockWithReplacedImage(form, stored);
  const fields = Object.fromEntries(Object.entries(toContentFields(content))
    .filter(([, value]) => value !== DELETE_FIELD_SENTINEL));
  const kept = stored?.blockType === content.blockType && stored.descriptionOverride
    ? { descriptionOverride: stored.descriptionOverride } : {};
  // A block the seed wrote and nobody edited is still the seed's on the
  // public page (shared/seed isSeedOwned), which draws a seeded "when" fact
  // from the live event dates. The preview keeps that only while the form
  // is unchanged: an edit makes the block the organizer's.
  const seed = unchanged && stored && isSeedOwned(stored) ? { seeded: true } : {};
  return {
    ...kept,
    ...seed,
    ...fields,
    section,
    field,
    visible: content.visible !== false,
    order: typeof fields.order === 'number' ? fields.order : Number.MAX_SAFE_INTEGER,
  };
}

export function toContentFields(content) {
  const fields = { blockType: content.blockType };
  if (Object.hasOwn(content, 'translations')) {
    fields.translations = Object.keys(content.translations ?? {}).length ? content.translations : DELETE_FIELD_SENTINEL;
  }
  if (content.order !== '' && content.order !== null && content.order !== undefined) {
    const order = Number(content.order);
    fields.order = Number.isFinite(order) ? order : content.order;
  }
  for (const field of valueFieldsOf(content.blockType)) {
    const raw = content.values?.[field.id];
    if (field.id === 'embedUrl' && content.values?.useEventVenue) {
      fields[field.id] = DELETE_FIELD_SENTINEL;
    } else if (content.blockType === 'banner' && ['image', 'alt', 'gradient', 'imageSize', 'imageSide'].includes(field.id)
      && (content.values?.background || 'picture') !== 'picture') {
      // A banner on theme colors keeps no picture, so the media library does
      // not count it as in use.
      fields[field.id] = DELETE_FIELD_SENTINEL;
    } else if (field.type === 'boolean' && isOnByDefault(content.blockType, field.id)) {
      // Stored only when off, so the block keeps the default look otherwise.
      fields[field.id] = raw === false ? false : DELETE_FIELD_SENTINEL;
    } else if (field.type === 'boolean') {
      fields[field.id] = Boolean(raw);
    } else if (field.choices) {
      fields[field.id] = raw || DELETE_FIELD_SENTINEL;
    } else if (field.type === 'images') {
      fields[field.id] = (Array.isArray(raw) ? raw : []).map((entry) => {
        const image = galleryImage(entry);
        return { url: image.url.trim(), alt: image.alt.trim() };
      });
    } else if (field.type === 'number') {
      // A blank number is a deletion, not an omission. cmsUpdateContent
      // merges the payload onto the stored draft, so a key left out keeps
      // its old value: a cleared sponsor package limit went on printing
      // "Open to 3 sponsors", and a cleared focal point kept its crop. A
      // create drops the sentinel (omitDeletedFields), so a new block
      // simply has no value for the field.
      if (raw === '' || raw === null || raw === undefined) {
        fields[field.id] = DELETE_FIELD_SENTINEL;
        continue;
      }
      const n = Number(raw);
      fields[field.id] = Number.isFinite(n) ? n : raw;
    } else if (field.id === 'captionMode' || field.id === 'captionAlign') {
      fields[field.id] = raw || DELETE_FIELD_SENTINEL;
    } else if ((field.id === 'url' && (content.blockType === 'cta' || content.blockType === 'link_group'))
      || (field.id === 'buttonUrl' && content.blockType === 'banner')) {
      fields[field.id] = inferredHttpsDestination(raw) || (raw ?? '');
    } else {
      fields[field.id] = raw ?? '';
    }
  }
  return fields;
}

/**
 * DELETE_FIELD_SENTINEL entries for a PRIOR block type's value fields that
 * the NEW block type does not also declare — the payload addition that
 * makes switching a block's type actually drop the old type's now-stale
 * fields (an faq_item's `answer`, a cta's `url`, …) instead of leaving them
 * merged onto the draft by cmsUpdateContent forever. Nothing to clear when
 * there is no prior type, or it didn't change.
 *
 * @param {string|null} priorBlockTypeId the type last persisted for this doc
 * @param {string} nextBlockTypeId the type about to be saved
 * @returns {object} `{ [staleFieldId]: DELETE_FIELD_SENTINEL, ... }`
 */
export function staleFieldDeletions(priorBlockTypeId, nextBlockTypeId) {
  if (!priorBlockTypeId || priorBlockTypeId === nextBlockTypeId) return {};
  const keep = new Set(valueFieldsOf(nextBlockTypeId).map((field) => field.id));
  const deletions = {};
  for (const field of valueFieldsOf(priorBlockTypeId)) {
    if (!keep.has(field.id)) deletions[field.id] = DELETE_FIELD_SENTINEL;
  }
  return deletions;
}

/**
 * Client-side required-field check for the chosen block type's value
 * fields. The server applies the same registry contract, but this check
 * keeps an operator on the field instead of waiting for a request to fail.
 * Booleans are skipped: a checkbox always holds a definite true/false, so
 * "required" has no empty state to catch.
 *
 * @param {{ blockType: string, values: object }} content
 * @returns {Array<{ field: string, message: string }>}
 */
/** Names an organizer sees. The stored field id stays the registry id. */
const EDITORIAL_FIELD_LABELS = Object.freeze({
  text: { value: 'Text' },
  richtext: { value: 'Text' },
  image: {
    url: 'Image',
    darkUrl: 'Image for dark mode',
    alt: 'Alt text',
    caption: 'Caption',
    credit: 'Credit',
    captionMode: 'Caption display',
    captionAlign: 'Caption alignment',
    focalX: 'Horizontal focus',
    focalY: 'Vertical focus',
    size: 'Image size',
    alignment: 'Image alignment',
  },
  map: { useEventVenue: 'Use the event’s venue', embedUrl: 'Google Maps embed', label: 'Map label', address: 'Address' },
  cta: {
    label: 'Button text',
    url: 'Destination',
    external: 'Open in a new tab',
    size: 'Button size',
    corners: 'Corners',
    color: 'Button color',
    textColor: 'Text color',
  },
  banner: {
    heading: 'Heading',
    text: 'Text',
    background: 'Background',
    image: 'Picture',
    alt: 'Alt text',
    gradient: 'Gradient',
    imageSize: 'Picture size',
    imageSide: 'Picture side',
    buttonLabel: 'Button text',
    buttonUrl: 'Button destination',
  },
  stat: {
    value: 'Figure',
    label: 'Caption',
    takeaway: 'Finding',
    description: 'What it counts',
    source: 'Source',
    alt: 'Screen reader text',
  },
  fact: { label: 'Term', value: 'Fact', note: 'Note' },
  quote: { text: 'Quote', attribution: 'Attribution' },
  gallery: { images: 'Pictures', layout: 'Layout', label: 'Gallery name' },
  list_item: { text: 'Text' },
  faq_item: { question: 'Question', answer: 'Answer' },
  link_group: { group: 'Group', label: 'Link text', url: 'Destination' },
  latest_updates: { label: 'Heading', count: 'Number of updates' },
  sponsor_package: { name: 'Name', price: 'Price', limit: 'Limit', benefits: 'Benefits' },
});

const TITLE_KEYS = ['label', 'name', 'question', 'alt', 'text', 'attribution', 'caption', 'value'];

function plainContentText(value) {
  return String(value ?? '')
    .replace(/<\/?[a-z][\w:-]*(?=[\s/>])[^<>]*>/gi, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The control's accessible name. Storage keys such as `value` and `url` stay put. */
export function editorialFieldLabel(blockTypeId, fieldId) {
  return EDITORIAL_FIELD_LABELS[blockTypeId]?.[fieldId] ?? fieldId;
}

function titleValues(doc) {
  if (!doc) return {};
  return doc.values && typeof doc.values === 'object' ? doc.values : doc;
}

function contentTitleText(doc) {
  const values = titleValues(doc);
  for (const key of TITLE_KEYS) {
    const raw = doc?.blockType === 'richtext' && key === 'value'
      ? blockSearchText({ blockType: 'richtext', value: values[key] })
      : values[key];
    const text = plainContentText(raw);
    if (text) return text;
  }
  return '';
}

/** Public text that can name a new block, or the block type when the text is empty. */
export function contentIdSource(content) {
  return contentTitleText(content) || content?.blockType || 'block';
}

function humanizeId(id) {
  const words = String(id ?? '').replace(/[_-]+/g, ' ').trim();
  if (!words) return 'Content block';
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What the organizer reads in a list or heading. Not the stored field id. */
/**
 * Where a content block appears: one entry for each page whose sections
 * include the block's section, in the pages' order. A block reused across
 * pages has several; a block on no page has none (issue #2022).
 *
 * The marks say what visitors see, from the published page and its draft
 * (issue #2048). A place is shown when the public site publishes its page
 * (`isPublicPage`: visible, and its route's feature on) and its section is
 * not switched off (`publicContentDoc` leaves it off the public page). `liveOnly`: shown now, and the page draft removes or hides it.
 * `draftOnly`: not shown now; publishing the page draft shows it. `hidden`:
 * shown in neither. Home's footer section is the footer on every page
 * (Layout.jsx), so it is `siteWide`. Home draws its hero blocks even without
 * a hero section (as `OrphanedContent.jsx` counts it), so a hero block is
 * always on Home, and `implicit` when no section names it. Whether the hero
 * is off comes from `offSectionIds`, the calculation the public site makes,
 * over the published pages with this page's own revision in its place:
 * another visible page can keep the hero on. `inDraft` says the page draft has the section, which
 * is what the block editor opens.
 *
 * @param {{ section?: unknown } | null | undefined} block a block or a row with its `section`
 * @param {Array<{ id: string, current?: object, live?: object }>} pages useAdminPages rows
 * @param {Record<string, boolean>} [features] the event's feature switches; without them a route's feature counts as on
 * @returns {Array<{ pageId: string, page: string, sectionId: string, section: string, inDraft: boolean, liveOnly?: true, draftOnly?: true, hidden?: true, siteWide?: true, implicit?: true }>}
 */
export function blockPlacements(block, pages = [], features) {
  const sectionId = typeof block?.section === 'string' ? block.section : null;
  if (!sectionId) return [];
  const rows = pages ?? [];
  const find = (doc) => (doc?.sections ?? []).find((candidate) => candidate?.id === sectionId);
  const pageName = (doc) => [doc?.label, doc?.title].find((value) => typeof value === 'string' && value.trim())?.trim();
  const pageShown = (row, doc) => {
    if (!doc) return false;
    const page = { ...doc, id: row.id };
    if (features) return isPublicPage(page, features);
    return doc.visible === true && !isNavigationLink(page);
  };
  const homeHero = (row) => row?.id === 'home' && sectionId === 'hero';
  // Every page as published, with this row's own revision in its place:
  // the site after publishing this one page.
  const heroOff = (own, key) => offSectionIds(rows.flatMap((row) => {
    const doc = row === own ? row?.[key] : row?.live;
    return doc ? [{ ...doc, id: row.id }] : [];
  })).has('hero');
  const shownIn = (row, key) => {
    const doc = row?.[key];
    // The / route draws Home's hero even when Home's page is hidden.
    if (homeHero(row)) return Boolean(doc) && !heroOff(row, key);
    if (!pageShown(row, doc)) return false;
    const section = find(doc);
    return Boolean(section) && isSectionShown(section);
  };
  const places = rows.flatMap((row) => {
    const current = find(row?.current);
    const section = current ?? find(row?.live);
    if (!section && !homeHero(row)) return [];
    const label = typeof section?.label === 'string' && section.label.trim() ? section.label.trim() : (section ? humanizeId(sectionId) : 'Hero');
    const live = shownIn(row, 'live');
    const draft = shownIn(row, 'current');
    return [{
      pageId: row.id,
      page: pageName(row.current) ?? pageName(row.live) ?? 'Untitled page',
      sectionId,
      section: label,
      inDraft: Boolean(current),
      ...(live && !draft ? { liveOnly: true } : null),
      ...(!live && draft ? { draftOnly: true } : null),
      ...(!live && !draft ? { hidden: true } : null),
      ...(row.id === 'home' && sectionId === FOOTER_SECTION_ID ? { siteWide: true } : null),
      ...(section ? null : { implicit: true }),
    }];
  });
  if (sectionId === 'hero' && !places.some((place) => place.pageId === 'home')) {
    places.unshift({ pageId: 'home', page: 'Home', sectionId, section: 'Hero', inDraft: false, implicit: true });
  }
  return places;
}

export function contentBlockTitle(doc) {
  const text = contentTitleText(doc);
  if (text) return text.slice(0, 80);
  if (doc?.blockType === 'richtext') return blockTypeLabel(doc.blockType);
  if (doc?.field) return humanizeId(doc.field);
  return blockTypeFor(doc?.blockType) ? blockTypeLabel(doc.blockType) : 'Content block';
}

export function validateRequiredContent(content) {
  if (!content.blockType) {
    return [{ field: 'blockType', message: 'blockType: choose a block type before saving.' }];
  }
  const errors = [];
  for (const field of valueFieldsOf(content.blockType)) {
    if (!field.required || field.type === 'boolean') continue;
    if (field.id === 'embedUrl' && content.values?.useEventVenue) continue;
    const raw = content.values?.[field.id];
    const isEmpty = field.type === 'richtext'
      ? !hasRichTextContent(raw)
      : field.type === 'images'
        ? !Array.isArray(raw) || raw.length === 0
        : raw === undefined || raw === null || String(raw).trim() === '';
    if (isEmpty) {
      const name = editorialFieldLabel(content.blockType, field.id);
      errors.push({ field: field.id, message: `${name}: is required.` });
    } else if (content.blockType === 'map' && field.id === 'embedUrl' && googleMapsEmbedUrl(raw) !== raw) {
      errors.push({ field: field.id, message: 'Paste the embed code or link from Google Maps.' });
    }
  }
  if (content.blockType === 'banner') {
    // The same rules the server applies (blockTypes.cjs bannerErrors).
    const values = content.values ?? {};
    const filled = (id) => typeof values[id] === 'string' && values[id].trim() !== '';
    if ((values.background || 'picture') === 'picture') {
      if (!filled('image')) errors.push({ field: 'image', message: 'Picture: choose one, or pick another background.' });
      if (!filled('alt')) errors.push({ field: 'alt', message: 'Alt text: is required.' });
    }
    if (filled('buttonLabel') && !filled('buttonUrl')) {
      errors.push({ field: 'buttonUrl', message: 'Button destination: add where the button goes, or clear the button text.' });
    }
    if (filled('buttonUrl') && !filled('buttonLabel')) {
      errors.push({ field: 'buttonLabel', message: 'Button text: add it, or clear the destination.' });
    }
  }
  if (content.blockType === 'gallery') {
    const images = Array.isArray(content.values?.images) ? content.values.images : [];
    // The same limits the server applies (blockTypes.cjs galleryErrors),
    // checked here so the editor names the picture instead of failing the save.
    if (images.length > GALLERY_MAX_IMAGES) {
      errors.push({ field: 'images', message: `Pictures: a gallery holds at most ${GALLERY_MAX_IMAGES}.` });
    }
    const seen = new Set();
    images.forEach((image, index) => {
      if (seen.has(image?.url)) {
        errors.push({ field: `images.${index + 1}.url`, message: `Picture ${index + 1}: is already in the gallery. Remove it.` });
      }
      seen.add(image?.url);
      const alt = typeof image?.alt === 'string' ? image.alt.trim() : '';
      if (!alt) {
        errors.push({ field: `images.${index + 1}.alt`, message: `Picture ${index + 1}: needs alt text.` });
      } else if (alt.length > MAX_ALT_LENGTH) {
        errors.push({ field: `images.${index + 1}.alt`, message: `Picture ${index + 1}: keep alt text under ${MAX_ALT_LENGTH} characters.` });
      }
    });
  }
  // The page draws a sponsor package's limit only when it is a whole number
  // of 1 or more (functions/src/cms/content.cjs sponsorPackageErrors), so the
  // editor refuses any other value before the save.
  if (content.blockType === 'sponsor_package') {
    const raw = content.values?.limit;
    const text = raw === undefined || raw === null ? '' : String(raw).trim();
    const limit = Number(text);
    if (text !== '' && !(Number.isSafeInteger(limit) && limit >= 1)) {
      errors.push({ field: 'limit', message: 'limit: must be a whole number of 1 or more. Leave it empty for no limit.' });
    }
  }
  if (content.blockType === 'latest_updates') {
    const raw = content.values?.count;
    if (raw != null && String(raw).trim() !== '' && !validLatestUpdatesCount(Number(raw))) {
      errors.push({ field: 'count', message: `count: must be a whole number from 1 to ${MAX_LATEST_UPDATES_COUNT}.` });
    }
  }
  return errors;
}

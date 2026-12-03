// cmsPages document helpers shared by the page list and the page editor.
//
// The server (functions/src/cms/pages.cjs validatePageDoc) rejects unknown
// top-level keys BY NAME, and a stored doc carries keys it will not accept
// back: publish-model bookkeeping (status/revision/updatedAt/…) and seed
// bookkeeping (`seeded`, `seededAt`). So a doc loaded for editing is filtered
// down to the accepted key set before it goes back over the wire — otherwise
// every edit of a seeded page would fail with "seeded: unknown field".
import { lockEditorialId } from './editorialId.js';
import { builtInSectionBlockTypes, isNavigationLink } from 'shared/page';
import { recordStateOf } from './recordState.js';
import { DEFAULT_SECTION_SLOT, SECTION_LAYOUTS, slotOf, statedPageLayout } from '../lib/pageLayout.js';
import { templateOf } from '../lib/pageTemplates.js';

/** Keys a cmsPages doc may carry (mirrors PAGE_KEYS on the server). */
export const PAGE_KEYS = Object.freeze([
  'id',
  'label',
  'title',
  'path',
  'icon',
  'order',
  'visible',
  'systemPage',
  'sections',
  'layout',
  'template',
  'translations',
  'hideDates',
]);

export const SECTION_KEYS = Object.freeze([
  'id',
  'label',
  'description',
  'allowedBlocks',
  'maxBlocks',
  'reorderable',
  'hideLabel',
  'visible',
  'defaultBlocks',
  'slot',
  'layout',
  'translations',
]);

export const DEFAULT_BLOCK_KEYS = Object.freeze(['field', 'blockType', 'description']);

function pick(source, keys) {
  const out = {};
  for (const key of keys) {
    if (source && Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
  }
  return out;
}

/**
 * Editable form state from a stored (live or draft) cmsPages doc: only the
 * accepted keys, with the shape normalized so the editor's controlled inputs
 * never receive undefined.
 *
 * THE LAYOUT IS THE ONE PLACE ABSENCE IS LOAD-BEARING, so it is carried
 * here as what the document actually states and nothing more. A page that
 * never chose a density is following the active preset's (shared/theme
 * resolveShape, read by SystemPage through statedPageLayout); opening that
 * page filled in with `comfortable` and saving it back would silently
 * commit the page to a density the operator never picked, and it would stop
 * following the preset from then on — a theme change that used to move the
 * page would no longer reach it. One open-and-save of an untouched page did
 * that to all four variants.
 *
 * A missing key is therefore not filled in. The editor's selects show
 * PAGE_LAYOUT_DEFAULTS for whatever the page leaves unstated (the layout a
 * page with no stored value renders at, so the control still shows what the
 * reader sees), and setting one is what makes it stated: presence in this
 * map IS the record of the operator having chosen.
 *
 * @param {object|null} doc
 * @returns {object}
 */
export function toEditablePage(doc) {
  if (isNavigationLink(doc)) {
    return { id: doc.id, label: doc.label, url: doc.url, order: doc.order, visible: doc.visible, systemPage: false };
  }
  const base = pick(doc ?? {}, PAGE_KEYS);
  return {
    id: base.id ?? '',
    label: base.label ?? '',
    // Optional, and absence is the common case: a page with no title of its
    // own is headed by its label. The form carries '' for "unstated" so the
    // input stays controlled; toPagePayload turns that back into null.
    title: typeof base.title === 'string' ? base.title : '',
    path: base.path ?? '',
    icon: typeof base.icon === 'string' ? base.icon : null,
    order: typeof base.order === 'number' ? base.order : 0,
    visible: base.visible !== false,
    systemPage: base.systemPage === true,
    // What the document states, and only that — see above.
    layout: statedPageLayout(base),
    // The task the operator picked, or `null` where none was. NEVER
    // inferred from the layout values: a page whose three variants happen
    // to match "Long read" has not chosen Long read, and an editor that
    // showed one would be reporting a decision nobody made.
    template: templateOf(base),
    translations: base.translations ?? {},
    hideDates: base.hideDates === true,
    sections: Array.isArray(base.sections)
      ? base.sections.map((section) => {
          const s = pick(section ?? {}, SECTION_KEYS);
          return {
            id: s.id ?? '',
            label: s.label ?? '',
            description: typeof s.description === 'string' ? s.description : '',
            translations: s.translations ?? {},
            allowedBlocks: [...(builtInSectionBlockTypes(base, s) ?? [])],
            maxBlocks: Number.isInteger(s.maxBlocks) ? s.maxBlocks : 1,
            reorderable: s.reorderable !== false,
            hideLabel: s.hideLabel === true,
            visible: s.visible !== false,
            slot: slotOf(s),
            // Absent stays absent: a section that never chose keeps the
            // reading layout and stores nothing new on save.
            layout: SECTION_LAYOUTS.includes(s.layout) ? s.layout : null,
            defaultBlocks: Array.isArray(s.defaultBlocks)
              ? s.defaultBlocks.map((block) => {
                  const b = pick(block ?? {}, DEFAULT_BLOCK_KEYS);
                  return {
                    field: b.field ?? '',
                    blockType: b.blockType ?? '',
                    description: typeof b.description === 'string' ? b.description : '',
                  };
                })
              : [],
          };
        })
      : [],
  };
}

/** A blank page for the create form. */
export function blankPage() {
  // null lets a new page follow its label until the address is edited.
  return { ...toEditablePage({ id: '', label: '', order: 0, visible: true }), path: null };
}

/** A blank section accepts every block type. */
export function blankSection() {
  return {
    id: '',
    label: '',
    description: '',
    allowedBlocks: [],
    maxBlocks: 6,
    reorderable: true,
    hideLabel: false,
    visible: true,
    slot: DEFAULT_SECTION_SLOT,
    layout: null,
    defaultBlocks: [],
  };
}

/**
 * The wire payload for cmsSavePage. Types are coerced where a form control
 * can only produce strings (order, maxBlocks); `description` is sent as null
 * when blank because the server accepts `string | null` and an empty string
 * is not a meaningful description.
 *
 * @param {object} page editable form state
 * @returns {object} cmsPages doc
 */
export function toPagePayload(page) {
  const order = Number(page.order);
  if (isNavigationLink(page)) {
    return { id: page.id, label: String(page.label ?? '').trim(), url: String(page.url ?? '').trim(), order, visible: Boolean(page.visible), systemPage: false };
  }
  return {
    id: String(page.id ?? '').trim(),
    label: page.label ?? '',
    // Sent as null when blank rather than as '', the same rule a section's
    // description follows: the server accepts `string | null`, and an empty
    // string is not a heading.
    title: page.title ? String(page.title) : null,
    path: page.path ?? '',
    icon: page.icon ? String(page.icon) : null,
    order: Number.isFinite(order) ? order : page.order,
    visible: Boolean(page.visible),
    systemPage: Boolean(page.systemPage),
    // Only the variants the page states. A key the document never carried
    // stays absent unless the operator moved that control — saving a page
    // must not decide, on its behalf, four things it never said. `layout`
    // itself is always sent, empty map and all: the server accepts a page
    // that states nothing, and sending the key makes "states nothing" an
    // answer rather than an omission.
    layout: statedPageLayout(page),
    // Sent as null rather than omitted, for the same reason `layout` is
    // always sent: "no template" is an answer the server accepts, and
    // sending it makes clearing one possible at all.
    template: templateOf(page),
    ...(page.translations && Object.keys(page.translations).length ? { translations: page.translations } : {}),
    // Absent means the home page shows its dates, so a page that never
    // turned them off stores nothing new on save.
    ...(page.hideDates === true ? { hideDates: true } : {}),
    sections: (page.sections ?? []).map((section) => {
      const maxBlocks = Number(section.maxBlocks);
      return {
        id: section.id ?? '',
        label: section.label ?? '',
        description: section.description ? section.description : null,
        ...(section.translations && Object.keys(section.translations).length ? { translations: section.translations } : {}),
        allowedBlocks: [...(builtInSectionBlockTypes(page, section) ?? [])],
        maxBlocks: Number.isInteger(maxBlocks) ? maxBlocks : section.maxBlocks,
        reorderable: Boolean(section.reorderable),
        // Absent means shown, so a section that never hid its label stores
        // nothing new on save.
        ...(section.hideLabel === true ? { hideLabel: true } : {}),
        // Absent means on, so a section never switched off stores nothing new.
        ...(section.visible === false ? { visible: false } : {}),
        slot: slotOf(section),
        ...(SECTION_LAYOUTS.includes(section.layout) ? { layout: section.layout } : {}),
        defaultBlocks: (section.defaultBlocks ?? []).map((block) => ({
          field: block.field ?? '',
          blockType: block.blockType ?? '',
          description: block.description ?? '',
        })),
      };
    }),
  };
}

/** Stable comparison for the unsaved-edit guard. Editor-only keys are omitted. */
export function pageSnapshot(page) {
  return JSON.stringify({ ...toPagePayload(page), path: page.path });
}

/**
 * Fill empty page, section, and default-block ids once.
 * A non-empty id is kept, including one that a failed save already locked.
 * Section ids are unique against `sectionIds` and against siblings on this page.
 * Block field ids are unique inside their section. The public path is not copied
 * from the page id.
 *
 * Page ids follow the server contract: 1-64 of letters, digits, hyphen,
 * and underscore, and never the create route `new`.
 * @param {object} page
 * @param {{ pageIds?: Iterable<string>, sectionIds?: Iterable<string> }} taken
 */
export function assignPageIds(page, { pageIds = [], sectionIds = [] } = {}) {
  const usedPages = pageIds instanceof Set ? pageIds : new Set(pageIds);
  const usedSections = sectionIds instanceof Set ? sectionIds : new Set(sectionIds);
  const next = {
    ...page,
    id: lockEditorialId(page?.id, page?.label, usedPages, 'page', {
      maxLength: 64,
      reserved: ['new'],
    }),
    sections: (page?.sections ?? []).map((section) => {
      const id = lockEditorialId(section?.id, section?.label, usedSections, 'section');
      usedSections.add(id);
      const usedFields = new Set(
        (section?.defaultBlocks ?? [])
          .map((block) => String(block?.field ?? '').trim())
          .filter(Boolean),
      );
      return {
        ...section,
        id,
        defaultBlocks: (section?.defaultBlocks ?? []).map((block) => {
          const source = String(block?.description ?? '').trim() || block?.blockType || 'block';
          const field = lockEditorialId(block?.field, source, usedFields, block?.blockType || 'block');
          if (!String(block?.field ?? '').trim()) usedFields.add(field);
          return { ...block, field };
        }),
      };
    }),
  };
  return next;
}

/**
 * Publish state of one page, from its live doc and its draft sibling.
 * `dirty` is the draft's own status field (store.cjs writes 'dirty' on every
 * draft write and flips it to 'clean' at publish).
 *
 * The WORDS are the admin's three, and they live in one place
 * (admin/recordState.js) so pages, content, speakers, badges, and branding
 * cannot drift into four spellings of the same fact.
 *
 * @param {{ live: object|null, draft: object|null }} revisions
 */
export function publishStateOf({ live, draft }) {
  return recordStateOf({ live, draft });
}

/**
 * A live block held by a switched-off page section is stored hidden, with
 * its own choice in `blockVisible` (functions/src/cms/sectionVisibility.cjs).
 * The admin works with the block's own choice; the section says it is off.
 */
function withOwnVisibility(doc) {
  if (typeof doc?.blockVisible !== 'boolean') return doc;
  const { blockVisible, ...rest } = doc;
  return { ...rest, visible: blockVisible };
}

/**
 * Merge live + draft cmsPages rows into one list, newest-editable-first
 * fields taken from the draft (what an editor would open).
 *
 * @param {Array<object>|null} live
 * @param {Array<object>|null} drafts
 */
export function mergePageRevisions(live, drafts) {
  const rows = new Map();
  for (const doc of live ?? []) {
    rows.set(doc.id, { id: doc.id, live: withOwnVisibility(doc), draft: null });
  }
  for (const doc of drafts ?? []) {
    const existing = rows.get(doc.id) ?? { id: doc.id, live: null, draft: null };
    rows.set(doc.id, { ...existing, draft: doc });
  }
  return [...rows.values()]
    .map((row) => ({
      ...row,
      current: row.draft ?? row.live,
      state: publishStateOf(row),
    }))
    .sort((a, b) => {
      const orderA = a.current?.order ?? 0;
      const orderB = b.current?.order ?? 0;
      if (orderA !== orderB) return orderA - orderB;
      return String(a.id).localeCompare(String(b.id));
    });
}

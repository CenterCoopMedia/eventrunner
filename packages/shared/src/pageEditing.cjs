// The rules for editing a page: which blocks a section takes, and the revision
// an editor opens. They are apart from page.cjs, which every visitor's first
// download holds.

// These sections have dedicated renderers in Home, InfoCards, and
// FooterLinkGroups. Other sections use SectionBlocks and accept every type.
const HOME_SECTION_BLOCK_TYPES = Object.freeze({
  hero: Object.freeze(['text', 'cta', 'image']),
  info: Object.freeze(['fact', 'stat', 'list_item']),
  sponsors: Object.freeze(['text']),
  footer: Object.freeze(['link_group', 'richtext', 'image']),
});

function builtInSectionBlockTypes(page, section) {
  if (page?.id !== 'home' || page.systemPage !== true) return null;
  return Object.hasOwn(HOME_SECTION_BLOCK_TYPES, section?.id)
    ? HOME_SECTION_BLOCK_TYPES[section.id]
    : null;
}

/** Empty allowedBlocks means all types for sections with a generic renderer. */
function sectionBlockTypes(page, section, allTypes) {
  return builtInSectionBlockTypes(page, section) ?? allTypes;
}

// The built-in home hero draws one image as the lead picture beside its text
// (apps/web Home.jsx), not as a stacked item, so that image takes no place
// under the section's maxBlocks.
function hasLeadImageSlot(page, section) {
  return section?.id === 'hero' && builtInSectionBlockTypes(page, section) !== null;
}

/** @param {string[]} blockTypes @returns {number} blocks that use a place under maxBlocks */
function countedSectionBlocks(page, section, blockTypes) {
  const images = blockTypes.filter((type) => type === 'image').length;
  return blockTypes.length - (hasLeadImageSlot(page, section) && images > 0 ? 1 : 0);
}

/**
 * The block types a section holds, from each block's live and draft
 * revisions, for `sectionHasRoom`. A block's draft speaks for its type. In
 * the home hero, a published image whose draft changes type keeps the
 * picture place until that draft is published; other sections have no
 * picture place, so each block counts once.
 *
 * @param {Array<{ live?: object|null, draft?: object|null }>} blocks
 * @returns {string[]}
 */
function heldBlockTypes(blocks, page, section) {
  const types = blocks.map(({ live, draft }) => (draft ?? live)?.blockType);
  if (hasLeadImageSlot(page, section) && !types.includes('image')
    && blocks.some(({ live }) => live?.blockType === 'image')) types.push('image');
  return types;
}

/**
 * Whether a block of `newType` (omit it when the type is not chosen yet) can
 * join a section that holds `blockTypes`. The server and every admin control
 * that offers an addition ask this one rule. The home hero shows one picture
 * (Home.jsx draws the first image only), so it refuses a second image.
 * Home draws every hero text and action block, so those count under
 * maxBlocks like any other section's blocks.
 */
function sectionHasRoom(page, section, blockTypes, newType) {
  if (newType === 'image' && blockTypes.includes('image') && hasLeadImageSlot(page, section)) return false;
  if (!Number.isFinite(section?.maxBlocks)) return true;
  if (newType !== undefined
    && countedSectionBlocks(page, section, [...blockTypes, newType]) === countedSectionBlocks(page, section, blockTypes)) {
    return true;
  }
  return countedSectionBlocks(page, section, blockTypes) < section.maxBlocks;
}

/** Revision of the stored content an editor opens, preferring the draft. */
function pageEditRevision(draft, live) {
  if (draft?.draftRevision) return draft.draftRevision;
  if (draft) {
    const updatedAt = draft.updatedAt;
    return JSON.stringify(['draft', updatedAt?.toMillis?.() ?? updatedAt ?? null, draft.basedOnRevision ?? null]);
  }
  return live ? `live:${live.revision ?? 0}` : null;
}

module.exports = {
  builtInSectionBlockTypes,
  sectionBlockTypes,
  sectionHasRoom,
  heldBlockTypes,
  pageEditRevision,
};

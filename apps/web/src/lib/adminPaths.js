// Admin addresses for a page's sections and blocks. The page editor owns a
// page's blocks (issue #1153), so every link to a section or a block opens
// it there. This file sits outside src/admin so the public "Edit section"
// link can use it without the admin bundle (scripts/ci/bundle-budget.test.cjs).
//
// Page ids are URL-safe, but a section id only has to be non-empty and
// unique on its page, and a field id may be any stored id, so all are
// encoded.

const encode = encodeURIComponent;

/** The page editor, opened at one section. */
export function pageSectionPath(pageId, sectionId) {
  return `/admin/pages/${encode(pageId)}?section=${encode(sectionId)}`;
}

/** The id of an unplaced block's row on the Pages list, under "Not on any page". */
export function unplacedBlockAnchor(docId) {
  return `unplaced-${docId}`;
}

/** The editor for one block, or a new block when `field` is '_new'. */
export function blockEditorPath(pageId, sectionId, field) {
  return `/admin/pages/${encode(pageId)}/sections/${encode(sectionId)}/blocks/${encode(field)}`;
}

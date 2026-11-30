// The content a page preview draws (#1451): the site as it is, except the
// page being edited. That page is the editor's unsaved form, and its
// sections draw each block's newest saved draft, or the live block where
// there is no draft.
//
// It is a value for ContentContext, so the public routes, layout and
// renderers draw it exactly as they draw the site. Nothing here writes, and
// nothing outside the preview frame reads it.
import { isDrawable } from '../contexts/ContentContext.jsx';
import { publicContentDoc } from 'shared/seed';
import { toPagePayload } from './pageDoc.js';

const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);

/**
 * @param {object} content the site's ContentContext value
 * @param {{ page: object, path: string, contentRows: Array<{ current?: object }> }} edit
 *   the editor's form state, the address it will save under, and the
 *   admin's block rows (`current` is the draft, else the live block)
 * @returns {object} a ContentContext value
 */
export function pagePreviewContent(content, { page, path, contentRows }) {
  const payload = toPagePayload(page);
  // A section added since the last save has no id until the save assigns
  // one; it holds no blocks yet, so a placeholder id only keeps it apart.
  const sections = payload.sections.map((section, index) => ({ ...section, id: section.id || `preview-section-${index + 1}` }));
  // Shown in the preview even while the page is hidden: seeing it is the point.
  const edited = { ...payload, sections, path, visible: true };
  const isEdited = (idOrPath) => idOrPath === edited.id || idOrPath === edited.path;
  const ownSections = new Set(sections.map((section) => section.id));
  const blocks = contentRows
    .map((row) => (row.current ? publicContentDoc(row.current) : null))
    .filter((block) => block && ownSections.has(block.section));
  const timeline = content.timeline ?? [];

  const getSectionBlocks = (section, options) => (ownSections.has(section)
    ? blocks
      .filter((block) => block.section === section && isDrawable(block, options)
        && (block.blockType !== 'timeline' || timeline.length > 0))
      .sort(byOrder)
    : content.getSectionBlocks(section, options));
  const getBlock = (section, field) => {
    if (!ownSections.has(section)) return content.getBlock(section, field);
    const block = blocks.find((entry) => entry.section === section && entry.field === field) ?? null;
    return isDrawable(block) ? block : null;
  };

  return {
    ...content,
    pages: [edited, ...(content.pages ?? []).filter((entry) => entry.id !== edited.id)],
    getPage: (idOrPath) => (isEdited(idOrPath) ? edited : content.getPage(idOrPath)),
    getPublicPage: (idOrPath, features) => (isEdited(idOrPath) ? edited : content.getPublicPage(idOrPath, features)),
    getSectionBlocks,
    getBlock,
    pageHasTimelineBlock: (entry) => (entry?.id === edited.id
      ? blocks.some((block) => block.blockType === 'timeline' && isDrawable(block))
      : content.pageHasTimelineBlock?.(entry) ?? false),
  };
}

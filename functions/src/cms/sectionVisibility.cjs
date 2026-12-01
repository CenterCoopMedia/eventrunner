'use strict';

/**
 * Switched-off page sections (issue #1496).
 *
 * An organizer can switch a page section off until it is ready. The section
 * stays saved and editable in the admin, and visitors get nothing of it:
 * not its blocks and not its label, from the page, the public listeners,
 * the public content endpoint or the static snapshot.
 *
 * Every public reader reads only `visible == true` (firestore.rules,
 * getSiteContent, scripts/publish-site.cjs). So the live documents carry
 * the effect:
 *
 *   - A live page document keeps only the structural keys of an off
 *     section. Its words stay in the draft, which the editor opens.
 *   - A live block in an off section has `visible: false`, and its own
 *     choice is held in `blockVisible` until the section is on again.
 *     Drafts are never changed: the draft `visible` stays the block's own.
 *
 * The switch is a page edit, so it takes effect when the page publishes:
 * `syncSectionContent` runs after the pages publish and brings each live
 * block in line with the live pages. A block published while its section is
 * already off is held at once (`publicationOf` in store.cjs).
 *
 * A held block is released only into a section a live page shows. A block
 * whose off section was removed, or whose page was deleted, stays held: it
 * was never made ready, and nothing switched it on.
 */

const { isSectionShown, sectionStates } = require('shared/page');

const PAGES = 'cmsPages';
const CONTENT = 'cmsContent';
const WRITES_PER_BATCH = 400;
const MAX_ATTEMPTS = 3;
// Structural keys an off section keeps on the live page: the ids and limits
// that block moves and the orphan check read. No visitor-facing words.
const OFF_SECTION_KEYS = Object.freeze(['id', 'allowedBlocks', 'maxBlocks', 'reorderable', 'slot']);

/** The live (public) form of a page's sections. */
function liveSections(sections) {
  if (!Array.isArray(sections)) return sections;
  return sections.map((section) => {
    if (isSectionShown(section)) return section;
    const kept = { visible: false };
    for (const key of OFF_SECTION_KEYS) {
      if (section && Object.prototype.hasOwnProperty.call(section, key)) kept[key] = section[key];
    }
    return kept;
  });
}

/** A live block's own visibility, whether or not its section holds it. */
function ownVisible(doc) {
  return typeof doc?.blockVisible === 'boolean' ? doc.blockVisible : doc?.visible === true;
}

/** Section states of the live pages (shared/page sectionStates). */
async function liveSectionStates(db) {
  const snap = await db.collection(PAGES).get();
  return sectionStates(snap.docs.map((doc) => doc.data()));
}

/**
 * Whether a live block in `section` is held. `live` is its current live
 * document, if any: a held block stays held until a live page shows its
 * section.
 */
function holdsBlock(states, section, live = null) {
  if (states.off.has(section)) return true;
  return typeof live?.blockVisible === 'boolean' && !states.shown.has(section);
}

/** The live-block changes that bring cmsContent in line with `states`. */
async function plannedChanges(db, { off, shown }) {
  const changes = [];
  // Held blocks whose section a live page shows again: restore their own choice.
  const hidden = await db.collection(CONTENT).where('visible', '==', false).get();
  for (const doc of hidden.docs) {
    const data = doc.data();
    if (typeof data.blockVisible !== 'boolean' || !shown.has(data.section)) continue;
    changes.push({ doc, fields: { visible: data.blockVisible, blockVisible: null } });
  }
  // Shown blocks in an off section: hold them.
  const ids = [...off];
  for (let i = 0; i < ids.length; i += 30) {
    const snap = await db.collection(CONTENT).where('section', 'in', ids.slice(i, i + 30)).get();
    for (const doc of snap.docs) {
      if (doc.data().visible === true) changes.push({ doc, fields: { visible: false, blockVisible: true } });
    }
  }
  return changes;
}

/**
 * Hold or release live blocks to match the switched-off sections on the
 * live pages. Each update is conditional on the block not having changed
 * since it was read; a lost race re-reads and tries again.
 *
 * @param {{ db: FirebaseFirestore.Firestore }} args
 * @returns {Promise<{ held: number, released: number }>}
 */
async function syncSectionContent({ db }) {
  for (let attempt = 1; ; attempt += 1) {
    const changes = await plannedChanges(db, await liveSectionStates(db));
    try {
      for (let i = 0; i < changes.length; i += WRITES_PER_BATCH) {
        const batch = db.batch();
        for (const { doc, fields } of changes.slice(i, i + WRITES_PER_BATCH)) {
          batch.update(doc.ref, fields, { lastUpdateTime: doc.updateTime });
        }
        await batch.commit();
      }
      const held = changes.filter(({ fields }) => fields.visible === false).length;
      return { held, released: changes.length - held };
    } catch (err) {
      const raced = err?.code === 9 || err?.code === 5 || /FAILED_PRECONDITION|NOT_FOUND/i.test(String(err?.message || ''));
      if (!raced || attempt >= MAX_ATTEMPTS) throw err;
    }
  }
}

/**
 * A live page with its off sections' words taken back from the draft, for a
 * reader that needs the whole page, such as the event-template export. An
 * off section the draft no longer has stays as the live page holds it.
 */
function withOffSectionText(livePage, draftPage) {
  if (!Array.isArray(livePage?.sections)) return livePage;
  const drafted = new Map((Array.isArray(draftPage?.sections) ? draftPage.sections : [])
    .filter((section) => section?.id).map((section) => [section.id, section]));
  return {
    ...livePage,
    sections: livePage.sections.map((section) => (
      isSectionShown(section) || !drafted.has(section?.id) ? section : { ...drafted.get(section.id), visible: false }
    )),
  };
}

module.exports = { liveSections, ownVisible, liveSectionStates, holdsBlock, syncSectionContent, withOffSectionText };

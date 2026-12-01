'use strict';

/**
 * Switched-off page sections (issue #1496).
 *
 * An organizer can switch a page section off until it is ready. The section
 * stays saved and editable in the admin. The public site leaves it out
 * (shared/seed publicContentDoc), and its blocks stay out of every public
 * read: the page, the public listeners, the public content endpoint and
 * the static snapshot.
 *
 * The live page document keeps the off section whole with `visible: false`,
 * so its label and description stay readable there, as every section's
 * description already is. Stripping those words from the live page was
 * considered and rejected (issue #1496 review, coordinator ruling Dec. 1,
 * 2026): readers that need the whole page, such as the event-template
 * export, would have to rebuild the section from a draft that may no
 * longer hold it.
 *
 * Every public reader reads only `visible == true` (firestore.rules,
 * getSiteContent, scripts/publish-site.cjs). So a live block in an off
 * section has `visible: false`, and its own choice is held in
 * `blockVisible` until the section is on again. Drafts are never changed:
 * the draft `visible` stays the block's own.
 *
 * The switch is a page edit, so it takes effect when the page publishes:
 * `syncSectionContent` holds the blocks before the pages commit, and runs
 * again after they publish to bring each live block in line with them. A block published while its section is
 * already off is held at once (`publicationOf` in store.cjs).
 *
 * A held block is released only into a section a live page shows. A block
 * whose off section was removed, or whose page was deleted, stays held: it
 * was never made ready, and nothing switched it on.
 */

const { sectionStates } = require('shared/page');

const PAGES = 'cmsPages';
const CONTENT = 'cmsContent';
const WRITES_PER_BATCH = 400;
const MAX_ATTEMPTS = 3;
/** A live block's own visibility, whether or not its section holds it. */
function ownVisible(doc) {
  return typeof doc?.blockVisible === 'boolean' ? doc.blockVisible : doc?.visible === true;
}

/**
 * Section states of the live pages (shared/page sectionStates). `upcoming`
 * maps page ids to the documents about to replace their live copies.
 */
async function liveSectionStates(db, upcoming = null) {
  const snap = await db.collection(PAGES).get();
  const pages = new Map(snap.docs.map((doc) => [doc.id, doc.data()]));
  for (const [id, page] of upcoming ?? []) pages.set(id, page);
  return sectionStates([...pages.values()]);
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
 * With `upcoming` (page drafts about to publish) it only holds, for the
 * sections those drafts switch off. The publish runs it before the pages
 * commit, so a failure after that point can delay a release but never
 * leave an off section's blocks on the site.
 *
 * @param {{ db: FirebaseFirestore.Firestore, upcoming?: Map<string, object> }} args
 * @returns {Promise<{ held: number, released: number }>}
 */
async function syncSectionContent({ db, upcoming = null }) {
  for (let attempt = 1; ; attempt += 1) {
    const planned = await plannedChanges(db, await liveSectionStates(db, upcoming));
    const changes = upcoming ? planned.filter(({ fields }) => fields.visible === false) : planned;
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

module.exports = { ownVisible, liveSectionStates, holdsBlock, syncSectionContent };

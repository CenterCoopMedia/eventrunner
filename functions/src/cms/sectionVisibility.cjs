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
 * scripts/publish-site.cjs). So a live block in an off
 * section has `visible: false`, and its own choice is held in
 * `blockVisible` until the section is on again. Drafts are never changed:
 * the draft `visible` stays the block's own.
 *
 * The switch is a page edit, so it takes effect when the page publishes:
 * the batch that commits a page also holds the blocks of the sections it
 * switches off (store.cjs publishDocs), so the two cannot go out of step.
 * `syncSectionContent` then releases blocks whose section is on again. A block published while its section is
 * already off is held at once (`publicationOf` in store.cjs).
 *
 * A held block is released only into a section a live page shows. A block
 * whose off section was removed, or whose page was deleted, stays held: it
 * was never made ready, and nothing switched it on. The section token
 * records the ids of switched-off sections (`offSections`) until a visible
 * page shows them again, so a block first published after its off section
 * was removed is held too.
 */

const { sectionStates } = require('shared/page');
const { isStarterContent } = require('shared/seed');
const { raiseContentVersions } = require('./contentVersions.cjs');

const PAGES = 'cmsPages';
const CONTENT = 'cmsContent';
const WRITES_PER_BATCH = 400;
const MAX_ATTEMPTS = 5;

/**
 * THE ONE BINDING POINT. Every write that sets a live block's visibility
 * from the page state (a content publish chunk, a page publish chunk, the
 * release sync, an immediate block move) reads this document BEFORE it
 * reads the live pages, and commits with a write to it conditioned on that
 * read. Two such writes therefore cannot both commit on the same page
 * state: the later one fails its condition, reads the pages again and
 * recomputes. Its `offSections` field is written only by page changes
 * (publish and delete), in the same commit.
 */
function sectionTokenRef(db) {
  return db.collection('cmsMeta').doc('sections');
}

/** Create the token document once. Its contents do not matter. */
async function ensureSectionToken(db) {
  try {
    await sectionTokenRef(db).create({ updatedAt: new Date(0) });
  } catch (err) {
    if (!(err?.code === 6 || /ALREADY[-_ ]?EXISTS/i.test(String(err?.message || '')))) throw err;
  }
}

/** Add the conditioned token write to a batch built on `token` (a snapshot). */
function bindToSectionToken(batch, token, fields = {}) {
  batch.update(token.ref, { updatedAt: new Date(), ...fields }, { lastUpdateTime: token.updateTime });
}

/**
 * Section states (shared/page sectionStates) of the live pages, keyed by
 * page id, with the token's record: a section switched off stays off, even
 * after a page removes it, until a visible live page shows it.
 */
function visitorSectionStates(pages, token) {
  const { shown, off: pageOff } = sectionStates([...pages].map(([id, page]) => ({ ...page, id })));
  const recorded = token?.data?.()?.offSections;
  const off = new Set([...pageOff, ...(Array.isArray(recorded) ? recorded : [])]);
  for (const id of shown) off.delete(id);
  return { off, shown };
}

function isLostRace(err) {
  return err?.code === 9 || err?.code === 5 || /FAILED_PRECONDITION|NOT_FOUND/i.test(String(err?.message || ''));
}
/** A live block's own visibility, whether or not its section holds it. */
function ownVisible(doc) {
  return typeof doc?.blockVisible === 'boolean' ? doc.blockVisible : doc?.visible === true;
}

/** A read through the transaction when there is one. */
function read(tx, query) {
  return tx ? tx.get(query) : query.get();
}

/**
 * Section states of the live pages (shared/page sectionStates) with the
 * record in `token`, the section token snapshot read first. `upcoming` maps
 * page ids to the documents about to replace their live copies, or to null
 * for a page about to be deleted.
 */
async function liveSectionStates(db, token, upcoming = null, tx = null) {
  const snap = await read(tx, db.collection(PAGES));
  const pages = new Map(snap.docs.map((doc) => [doc.id, doc.data()]));
  for (const [id, page] of upcoming ?? []) {
    if (page) pages.set(id, page);
    else pages.delete(id);
  }
  return visitorSectionStates(pages, token);
}

/**
 * The holds a page change needs: `upcoming` maps page ids to their next
 * live document (null when deleted). Every section that is off after the
 * change is checked, so a section a page removes, deletes, hides or stops
 * showing implicitly (Home's hero) is held too when no visible page shows
 * it. The caller commits these with the page change and writes
 * `offSections`, the token's next record, to the section token in the same
 * commit.
 */
async function pageChangeHolds(db, upcoming, token, tx = null) {
  const { off } = await liveSectionStates(db, token, upcoming, tx);
  const holds = await holdChanges(db, off, tx);
  return { holds, offSections: [...off].sort() };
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

/** The live blocks in `sections` that visitors can read. */
async function shownBlocks(db, sections, tx = null) {
  const blocks = [];
  const ids = [...sections];
  for (let i = 0; i < ids.length; i += 30) {
    const snap = await read(tx, db.collection(CONTENT).where('section', 'in', ids.slice(i, i + 30)));
    blocks.push(...snap.docs.filter((doc) => doc.data().visible === true));
  }
  return blocks;
}

/**
 * Whether `pages` hold work: a shown block with more than starter text, or any
 * edit that waits to be published, also a half-finished one with [Replace] left.
 */
async function holdsWork(db, pages, tx = null) {
  const ids = pages.flatMap((page) => (page.sections ?? []).map((section) => section.id));
  if ((await shownBlocks(db, ids, tx)).some((doc) => !isStarterContent(doc.data()))) return true;
  for (let i = 0; i < ids.length; i += 30) {
    const snap = await read(tx, db.collection(`${CONTENT}_drafts`).where('section', 'in', ids.slice(i, i + 30)));
    if (snap.docs.some((doc) => doc.data().status === 'dirty' && doc.data().visible !== false)) return true;
  }
  return false;
}

/**
 * The live blocks in the `off` sections still shown, as hold changes.
 * Callers bind the writes to the section token (above).
 */
async function holdChanges(db, off, tx = null) {
  return (await shownBlocks(db, off, tx)).map((doc) => ({ doc, fields: { visible: false, blockVisible: true } }));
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
  return [...changes, ...await holdChanges(db, off)];
}

/**
 * Hold or release live blocks to match the switched-off sections on the
 * live pages. The page publish holds in its own batch (store.cjs
 * publishDocs); this releases blocks after the pages commit. Each batch is
 * bound to the section token, so it commits only on the page state it read;
 * a lost race reads again. A failure here delays a release.
 *
 * @param {{ db: FirebaseFirestore.Firestore }} args
 * @returns {Promise<{ held: number, released: number }>}
 */
async function syncSectionContent({ db }) {
  await ensureSectionToken(db);
  let held = 0;
  let released = 0;
  for (let lost = 0; ;) {
    const token = await sectionTokenRef(db).get();
    const changes = (await plannedChanges(db, await liveSectionStates(db, token))).slice(0, WRITES_PER_BATCH - 1);
    if (changes.length === 0) return { held, released };
    const batch = db.batch();
    for (const { doc, fields } of changes) batch.update(doc.ref, fields, { lastUpdateTime: doc.updateTime });
    raiseContentVersions(batch, db, CONTENT);
    bindToSectionToken(batch, token);
    try {
      await batch.commit();
    } catch (err) {
      lost += 1;
      if (!isLostRace(err) || lost >= MAX_ATTEMPTS) throw err;
      continue;
    }
    const heldNow = changes.filter(({ fields }) => fields.visible === false).length;
    held += heldNow;
    released += changes.length - heldNow;
  }
}

module.exports = {
  ownVisible, liveSectionStates, holdsBlock, pageChangeHolds, holdsWork, syncSectionContent,
  sectionTokenRef, ensureSectionToken, bindToSectionToken, visitorSectionStates,
};

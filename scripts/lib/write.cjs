'use strict';

/**
 * Firestore write paths for the seeding scripts (ADR 0001, decisions 2 and 4).
 *
 * Seeded CMS documents go through the SAME primitives the admin endpoints
 * use — `cms/store.cjs` `writeDraft` + `publishDocs` — rather than a
 * parallel writer of this script's own. That is what makes a seeded page
 * indistinguishable from an admin-authored one: it has a clean draft, a
 * live revision, and a `cmsVersionHistory` row, so the first thing an
 * editor does to a seeded block behaves exactly like editing anything
 * else. A hand-rolled `set()` here would create live docs with no draft,
 * and the first admin save would appear to conflict with a document that
 * was never published.
 *
 * Idempotency lives in `idempotency.cjs` and is applied before any write:
 * a document a client has edited (its `seeded` flag cleared) is skipped
 * and reported, never refreshed.
 */

const { decideSeedWrite, decideConfigWrite } = require('./idempotency.cjs');
const { draftCollectionFor } = require('../../functions/src/cms/blockTypes.cjs');
const { syncSectionContent } = require('../../functions/src/cms/sectionVisibility.cjs');

// The actor recorded on seeded writes; not a person, and deliberately
// visible. Defined once in shared/seed, because the functions and the web
// read it back to decide whose a document is (adversarial review, 2026-09-24).
const { SEED_ACTOR } = require('shared/seed');
const { countsAsSeeded } = require('shared/seedCount');
const { isLegalBlock } = require('shared/settingsContent');

/**
 * Write the `config/*` documents (§5.1 steps b–c).
 *
 * Returns both what happened and the EFFECTIVE documents — what the
 * project holds now, which for a skipped or partially preserved doc is
 * not what the caller passed in. Content seeding derives copy from
 * configuration (§5.5 legal templates read the auth and provider
 * settings), so it must build from what is stored, not from what init
 * proposed and the merge rules then declined to apply.
 *
 * `bootstrapAdditions` is what a RE-RUN may add to config/bootstrap: the
 * addresses named by explicit `--admin` / `--staff` flags, and nothing
 * else. On a fresh deployment the answers file's lists seed the document;
 * on a re-run they are NOT re-applied, because an operator may have
 * removed or demoted one of those addresses on the admin's Access page
 * since, and a re-run must never quietly put it back (issue #187 review).
 * The bootstrap result row carries `added` so the caller can say exactly
 * what a re-run granted. Omitting it keeps the older behavior of applying
 * every proposed bootstrap entry to an existing document; deployment seed
 * callers should pass explicit additions or omit the bootstrap document.
 *
 * @param {{ db: object, docs: object, force?: boolean, dryRun?: boolean,
 *           now?: () => number,
 *           bootstrapAdditions?: { adminEmails?: string[], staffEmails?: string[] }|null }} args
 * @returns {Promise<{ results: Array<{ docId: string, action: string, reason: string,
 *                                       added?: { adminEmails: string[], staffEmails: string[] } }>,
 *                     effective: object }>}
 */
async function writeConfigDocs({ db, docs, force = false, dryRun = false, now = Date.now, bootstrapAdditions = null }) {
  const results = [];
  const effective = {};
  for (const [docId, proposed] of Object.entries(docs)) {
    const ref = db.collection('config').doc(docId);
    const snap = await ref.get();
    const existing = snap.exists ? snap.data() : null;
    const next = docId === 'bootstrap' && existing != null && bootstrapAdditions
      ? { adminEmails: bootstrapAdditions.adminEmails ?? [], staffEmails: bootstrapAdditions.staffEmails ?? [] }
      : proposed;
    const decision = decideConfigWrite({ docId, existing, next, force });
    const row = { docId, action: decision.action, reason: decision.reason };
    if (docId === 'bootstrap' && existing != null) row.added = addedAccounts(existing, decision.value);
    results.push(row);
    effective[docId] = decision.value;
    if (decision.action === 'skip' || dryRun) continue;
    // An explicit answer must be distinguishable from the old seed's false default.
    const updatedBy = docId === 'features' && Object.hasOwn(decision.value, 'coreWebVitals')
      ? 'init-event-answers' : SEED_ACTOR.email;
    await ref.set({
      ...decision.value,
      updatedAt: new Date(now()),
      updatedBy,
    });
  }
  return { results, effective };
}

/**
 * The addresses a bootstrap merge added, per list, lowercased the way the
 * merge stores them.
 *
 * @param {object} existing the stored document
 * @param {{ adminEmails?: string[], staffEmails?: string[] }} merged the decided value
 * @returns {{ adminEmails: string[], staffEmails: string[] }}
 */
function addedAccounts(existing, merged) {
  const before = (list) => (Array.isArray(list) ? list : []).map((e) => String(e).trim().toLowerCase());
  const added = (field) => (merged?.[field] ?? []).filter((email) => !before(existing?.[field]).includes(email));
  return { adminEmails: added('adminEmails'), staffEmails: added('staffEmails') };
}

/**
 * Seed one publishable collection: draft write then publish, per document,
 * skipping anything a client has edited.
 *
 * `keepStored` names fields a refresh takes from the stored document rather
 * than from the seed. The page seed passes `visible`: a release that seeds a
 * page hidden (recap, guidelines, city guide) must not take that page off a
 * site an earlier release seeded it visible on. A refresh rewrites an
 * untouched document, and an untouched page's visibility is still the
 * site's own state. It also passes `showNow`: a stored page without that key
 * has it off, and stays off. A created document takes the seed's value.
 *
 * New words in the privacy policy or the terms are words nobody approved, so
 * an approved legal review opens again before they are published.
 *
 * @param {{ db: object, store: object, collection: string, docs: object[],
 *           dryRun?: boolean, now?: () => number, force?: boolean,
 *           keepStored?: readonly string[], readHistoryRevision?: Function }} args
 * @returns {Promise<{ created: string[], refreshed: string[],
 *                     skipped: Array<{ id: string, reason: string }>, legalReopened: boolean }>}
 */
async function seedCollection({
  db, store, collection, docs, dryRun = false, now = Date.now, force = false, keepStored = [], readHistoryRevision,
}) {
  const created = [];
  const refreshed = [];
  const skipped = [];
  const toPublish = [];
  let legalChanged = false;

  const draftCollection = draftCollectionFor(collection);
  for (const doc of docs) {
    const { id, ...seedFields } = doc;
    // Both revisions: unpublished editor work lives only in the draft, and
    // writeDraft + publishDocs below would overwrite it and then make the
    // placeholder live (§8.4).
    const [snap, draftSnap] = await Promise.all([
      db.collection(collection).doc(id).get(),
      db.collection(draftCollection).doc(id).get(),
    ]);
    const existing = snap.exists ? snap.data() : null;
    const draft = draftSnap.exists ? draftSnap.data() : null;
    const decision = decideSeedWrite(existing, { force, draft });
    if (decision.action === 'skip') {
      skipped.push({ id, reason: decision.reason });
      continue;
    }
    if (decision.action === 'create') created.push(id);
    else refreshed.push(id);
    if (collection === 'cmsContent' && isLegalBlock(seedFields) && existing?.value !== seedFields.value) legalChanged = true;
    if (dryRun) continue;
    const stored = existing ?? draft;
    const fields = { ...seedFields };
    if (decision.action !== 'create' && stored) {
      for (const key of keepStored) {
        if (Object.prototype.hasOwnProperty.call(stored, key)) fields[key] = stored[key];
        else if (key !== 'visible') delete fields[key];
      }
    }
    await store.writeDraft({
      db,
      collection,
      docId: id,
      fields,
      visible: fields.visible !== false,
      actor: SEED_ACTOR,
      now,
    });
    toPublish.push(id);
  }

  let legalReopened = false;
  if (legalChanged) {
    const eventRef = db.collection('config').doc('event');
    legalReopened = (await eventRef.get()).data()?.legal?.reviewRequired === false;
    if (legalReopened && !dryRun) await eventRef.set({ legal: { reviewRequired: true } }, { merge: true });
  }

  if (!dryRun && toPublish.length > 0) {
    // Seeds are published immediately: a fresh deployment whose pages sit
    // unpublished renders an empty site, and the operator's next step
    // (§5.1 step 5) is generating the build snapshot from PUBLISHED docs.
    await store.publishDocs({ db, collection, docIds: toPublish, actor: SEED_ACTOR, now, readHistoryRevision });
    // A page publish holds in its own batch; releasing blocks whose section
    // is on again follows it, as in the CMS publish (functions publish.cjs).
    if (collection === 'cmsPages') await syncSectionContent({ db });
  }
  return { created, refreshed, skipped, legalReopened };
}

/**
 * Delete the documents an EARLIER release seeded and this one no longer
 * emits (Codex review of the configured registration action: P1).
 *
 * THE MISSING HALF OF `seedCollection`. That function writes and refreshes;
 * it never deletes, and it only ever looks at the ids it was handed. So
 * dropping a block from the seed changes nothing on a site that already ran
 * init: the old document stays live, stays published, and keeps drawing the
 * control the release removed. Upgrading a deployment has to be able to
 * take something away, not only add to it.
 *
 * SAME OWNERSHIP RULE, SAME FUNCTION. `decideSeedWrite` already answers
 * "may the seed have this document back", reading BOTH revisions because
 * unpublished editor work lives only in the draft (§8.4). Deleting asks
 * exactly that question with more at stake, so it asks it the same way
 * rather than inventing a second test of what counts as seed-owned: a
 * document the seed may not overwrite is a document it may not delete. An
 * editor's own cta at the same id, and a seeded one they have since
 * edited, both stay — including under --force, which relaxes the run-level
 * refusal and never a client edit.
 *
 * Both revisions go together (`store.deleteBoth`). Deleting the live doc
 * alone would leave a draft that republishes the block the moment anybody
 * presses publish.
 *
 * @param {{ db: object, store: object, collection: string, docIds: readonly string[],
 *           dryRun?: boolean }} args
 * @returns {Promise<{ removed: string[], kept: Array<{ id: string, reason: string }> }>}
 */
async function removeObsoleteSeeds({ db, store, collection, docIds, dryRun = false }) {
  const removed = [];
  const kept = [];
  const draftCollection = draftCollectionFor(collection);
  for (const id of docIds) {
    // Ownership reads and both deletes share a transaction, so an operator
    // edit makes Firestore retry the decision before anything is removed.
    const result = await db.runTransaction(async (tx) => {
      const [snap, draftSnap] = await tx.getAll(
        db.collection(collection).doc(id),
        db.collection(draftCollection).doc(id),
      );
      const existing = snap.exists ? snap.data() : null;
      const draft = draftSnap.exists ? draftSnap.data() : null;
      if (existing == null && draft == null) return null;
      const decision = decideSeedWrite(existing, { draft });
      if (decision.action === 'skip') return { reason: decision.reason };
      if (!dryRun) await store.deleteBoth({ db, tx, collection, docId: id });
      return { removed: true };
    });
    if (result?.removed) removed.push(id);
    else if (result) kept.push({ id, reason: result.reason });
  }
  return { removed, kept };
}

/** Whether a seeded document is placeholder copy an operator has to replace. */
function isPlaceholder(fields) {
  return Object.values(fields).some((value) => typeof value === 'string' && value.includes('[Replace]'));
}

/**
 * The upgrade rule for content this release seeds and the site does not yet
 * have (adversarial review of the 2026-09-10 wave).
 *
 * `seedCollection` decides document by document, by the id it was handed,
 * and it has no idea that `info__where` says the same thing two older
 * documents say. On a launched site those two are the client's (they were
 * placeholders the client filled), so `removeObsoleteSeeds` rightly keeps
 * them — and the seed would then CREATE the replacement beside them: the
 * venue stated twice on the home page. And a brand-new placeholder, created
 * and published into a section a client has already written, is a
 * "[Replace]" line on a live home page that nobody asked for.
 *
 * So, for a document NEITHER revision holds yet:
 *
 *   - a replacement (`replacedBy[id]` names its predecessors) is withheld
 *     while any predecessor survives as client-edited, and those predecessors
 *     are reported as protected so the caller keeps them out of the obsolete
 *     removal — deleting the still-seeded address line while keeping the
 *     client's venue line would lose the address;
 *   - a placeholder is withheld when its section already holds a document
 *     the seed may not touch, in either revision. A section the client has
 *     written is theirs to add to from the palette. An unpublished draft
 *     would be a block the operator never wrote, waiting to ride the next
 *     publish, so the placeholder is not created at all.
 *
 * A document the site already has is passed through untouched:
 * `seedCollection` refreshes or skips it under the ownership rule it has
 * always applied. Nothing here writes.
 *
 * @param {{ db: object, collection: string, docs: object[],
 *           replacedBy?: Record<string, readonly string[]> }} args
 * @returns {Promise<{ docs: object[], withheld: Array<{ id: string, reason: string }>,
 *                     protected: string[] }>}
 */
async function withholdUpgradeSeeds({ db, collection, docs, replacedBy = {} }) {
  const draftCollection = draftCollectionFor(collection);
  const readBoth = async (id) => {
    const [snap, draftSnap] = await Promise.all([
      db.collection(collection).doc(id).get(),
      db.collection(draftCollection).doc(id).get(),
    ]);
    return {
      existing: snap.exists ? snap.data() : null,
      draft: draftSnap.exists ? draftSnap.data() : null,
    };
  };
  const present = ({ existing, draft }) => existing != null || draft != null;
  const clientOwned = (both) => present(both) && decideSeedWrite(both.existing, { draft: both.draft }).action === 'skip';

  // Whether a section holds anything the seed may not touch, asked once per
  // section: every document of the section in both revisions, paired by id.
  const editedSections = new Map();
  async function sectionEdited(sectionId) {
    if (editedSections.has(sectionId)) return editedSections.get(sectionId);
    const [live, drafts] = await Promise.all([
      db.collection(collection).where('section', '==', sectionId).get(),
      db.collection(draftCollection).where('section', '==', sectionId).get(),
    ]);
    const byId = new Map();
    for (const doc of live.docs) byId.set(doc.id, { existing: doc.data(), draft: null });
    for (const doc of drafts.docs) {
      const entry = byId.get(doc.id) ?? { existing: null, draft: null };
      entry.draft = doc.data();
      byId.set(doc.id, entry);
    }
    const edited = [...byId.values()].some(clientOwned);
    editedSections.set(sectionId, edited);
    return edited;
  }

  const out = [];
  const withheld = [];
  const protectedIds = new Set();
  for (const doc of docs) {
    const { id, ...fields } = doc;
    if (present(await readBoth(id))) {
      out.push(doc);
      continue;
    }
    const survivors = [];
    const held = [];
    for (const predecessor of replacedBy[id] ?? []) {
      const both = await readBoth(predecessor);
      if (present(both)) held.push(predecessor);
      if (clientOwned(both)) survivors.push(predecessor);
    }
    if (survivors.length > 0) {
      // Every predecessor the site holds stays, edited or not — but only
      // those it holds, or init would report "kept" for a document that
      // does not exist.
      for (const predecessor of held) protectedIds.add(predecessor);
      withheld.push({
        id,
        reason: `replaces ${survivors.join(' and ')}, which the client has edited`,
      });
      continue;
    }
    if (isPlaceholder(fields) && typeof fields.section === 'string' && (await sectionEdited(fields.section))) {
      withheld.push({
        id,
        reason: `a placeholder, and the ${fields.section} section already holds client-edited blocks`,
      });
      continue;
    }
    out.push(doc);
  }
  return { docs: out, withheld, protected: [...protectedIds] };
}

/**
 * Path-collision preflight for the page seed (Codex review, seed a recap
 * page and a guidelines page: P1).
 *
 * `seedCollection`'s existing-document check only ever looks at
 * `cmsPages/{id}` — it decides purely by DOC ID. A page's route is its
 * `path`, not its id, so that check is blind to the one collision that
 * actually breaks the site: an operator who has moved a live page to a
 * different id but kept the SAME path, or drafted a brand-new page at a
 * path a seeded id also wants. Nothing stops `seedCollection` from writing
 * a second `cmsPages` document at that path, and `getPage`
 * (apps/web/src/contexts/ContentContext.jsx) resolves the collision
 * arbitrarily from then on — whichever of the two documents its snapshot
 * happens to read first.
 *
 * Reads BOTH live and draft `cmsPages`, because a path claimed only in an
 * unpublished draft becomes a live collision the moment that draft
 * publishes, and this preflight is the only chance to catch it before a
 * seed write ever lands. Live ownership wins when a path is claimed in
 * both revisions — that is the route as it actually resolves today.
 *
 * @param {{ db: object, pages: object[] }} args pages carry at least
 *   `{ id, path }` — the DEFAULT_PAGES() shape, or any subset of it.
 * @returns {Promise<Map<string, { path: string, ownerId: string }>>}
 *   keyed by the SEEDED page id that collides; empty when nothing does.
 */
async function findPagePathCollisions({ db, pages }) {
  const [liveSnap, draftSnap] = await Promise.all([
    db.collection('cmsPages').get(),
    db.collection('cmsPages_drafts').get(),
  ]);
  const owners = new Map(); // path -> the doc id that currently owns it
  for (const snap of [liveSnap, draftSnap]) {
    for (const doc of snap.docs) {
      const data = doc.data();
      const docPath = data?.path;
      if (typeof docPath === 'string' && !owners.has(docPath)) {
        owners.set(docPath, doc.id);
      }
    }
  }
  const collisions = new Map();
  for (const page of pages) {
    const ownerId = owners.get(page.path);
    if (ownerId && ownerId !== page.id) {
      collisions.set(page.id, { path: page.path, ownerId });
    }
  }
  return collisions;
}

/**
 * Section-id collision preflight for the page seed (Codex review, seed a
 * city guide page: P2).
 *
 * cmsContent is keyed globally by `${section}__${field}` (seed.cjs), not
 * scoped to a page — a page merely NAMES which section ids belong to it in
 * its own `sections` array. Nothing stops two different pages from naming
 * the same section id, and nothing stops content surviving under a section
 * id whose page was later deleted (deleting a page removes the page
 * document, not the cmsContent filed under its sections). Either way,
 * seeding a page whose section ids already resolve to someone else's
 * content would make that content show up on, and become editable from,
 * the seeded page — a real page take-over, not merely stale data. This is
 * the same class of bug findPagePathCollisions closes for `path`, one
 * level down: a doc id is not the only key a seed can collide on.
 *
 * Two distinct ownership problems, both checked here, per section id:
 *   - a DIFFERENT page (live or draft) already lists this section id among
 *     its own `sections` — the id is doing real work for someone else's
 *     page right now; or
 *   - no page (live or draft) claims this section id at all, but cmsContent
 *     (live or draft) still carries a doc filed under it — content orphaned
 *     by an earlier page deletion, sitting there ownerless until something
 *     reuses the id.
 *
 * Reads all four collections — live and draft cmsPages, live and draft
 * cmsContent — for the same reason findPagePathCollisions does: an
 * unpublished claim on either side becomes a live collision the moment it
 * publishes, and this preflight is the only chance to catch it first.
 *
 * @param {{ db: object, pages: object[] }} args pages carry at least
 *   `{ id, sections: [{ id }] }` — the DEFAULT_PAGES() shape, or any
 *   subset of it.
 * @returns {Promise<Map<string, { sectionId: string, ownerId?: string }>>}
 *   keyed by the SEEDED page id that collides; `ownerId` is present only
 *   for a page-owned collision and absent for an orphaned-content one;
 *   empty when nothing does.
 */
async function findPageSectionCollisions({ db, pages }) {
  const [liveSnap, draftSnap, contentSnap, contentDraftSnap] = await Promise.all([
    db.collection('cmsPages').get(),
    db.collection('cmsPages_drafts').get(),
    db.collection('cmsContent').get(),
    db.collection('cmsContent_drafts').get(),
  ]);

  // section id -> the doc id of the page that currently lists it as one of
  // its own sections, in either revision. First writer (live, then draft)
  // wins the same way findPagePathCollisions' owners map does.
  const sectionOwners = new Map();
  for (const snap of [liveSnap, draftSnap]) {
    for (const doc of snap.docs) {
      const sections = doc.data()?.sections;
      if (!Array.isArray(sections)) continue;
      for (const section of sections) {
        const sectionId = section?.id;
        if (typeof sectionId === 'string' && !sectionOwners.has(sectionId)) {
          sectionOwners.set(sectionId, doc.id);
        }
      }
    }
  }

  // Section ids cmsContent still carries a doc under, in either revision —
  // what makes an ownerless id "orphaned" rather than simply unused.
  const contentSectionIds = new Set();
  for (const snap of [contentSnap, contentDraftSnap]) {
    for (const doc of snap.docs) {
      const sectionId = doc.data()?.section;
      if (typeof sectionId === 'string') contentSectionIds.add(sectionId);
    }
  }

  const collisions = new Map();
  for (const page of pages) {
    const sections = Array.isArray(page.sections) ? page.sections : [];
    for (const section of sections) {
      const sectionId = section?.id;
      if (typeof sectionId !== 'string') continue;
      const ownerId = sectionOwners.get(sectionId);
      if (ownerId && ownerId !== page.id) {
        collisions.set(page.id, { sectionId, ownerId });
        break;
      }
      if (!ownerId && contentSectionIds.has(sectionId)) {
        collisions.set(page.id, { sectionId });
        break;
      }
    }
  }
  return collisions;
}

/**
 * Seed the `email_templates/{id}` overrides (ADR 0001, decision 9). A flat
 * document write, not the CMS draft/publish path `seedCollection` uses —
 * `email_templates` is a code-default registry with an OPTIONAL override
 * doc (functions/src/email/templates.cjs `loadTemplate`), not a
 * publishable content collection, so there is no draft revision to protect
 * and no publish step to run. The `seeded`-flag idempotency rule is the
 * same one every other seed follows (idempotency.cjs `decideSeedWrite`):
 * unedited, still-seeded docs refresh on re-run; anything a human touched
 * is left alone, even under `--force`.
 *
 * @param {{ db: object, docs: object[], dryRun?: boolean, now?: () => number,
 *           force?: boolean }} args
 * @returns {Promise<{ created: string[], refreshed: string[],
 *                     skipped: Array<{ id: string, reason: string }> }>}
 */
async function seedEmailTemplateOverrides({ db, docs, dryRun = false, now = Date.now, force = false }) {
  const created = [];
  const refreshed = [];
  const skipped = [];
  for (const doc of docs) {
    const { id, ...fields } = doc;
    const ref = db.collection('email_templates').doc(id);
    const snap = await ref.get();
    const existing = snap.exists ? snap.data() : null;
    const decision = decideSeedWrite(existing, { force });
    if (decision.action === 'skip') {
      skipped.push({ id, reason: decision.reason });
      continue;
    }
    if (decision.action === 'create') created.push(id);
    else refreshed.push(id);
    if (dryRun) continue;
    await ref.set({
      ...fields,
      updatedAt: new Date(now()),
      updatedBy: SEED_ACTOR.email,
    });
  }
  return { created, refreshed, skipped };
}

/**
 * Count live `cmsContent` docs the launch-readiness seeded-content row
 * (§5.1.1) counts (shared/seed countsAsSeeded). A seeded block filled from
 * config/event (the When fact, the venue) stays the seed's on purpose:
 * editing it would stop the home page reading the dates live (#2007 review).
 *
 * @param {{ db: object, event?: object, collection?: string }} args
 * @returns {Promise<number>}
 */
async function countSeeded({ db, event, collection = 'cmsContent' }) {
  const snap = await db.collection(collection).where('seeded', '==', true).get();
  return snap.docs.filter((doc) => countsAsSeeded(doc.data(), event)).length;
}

/**
 * Load the config documents a readiness check needs.
 *
 * @param {{ db: object }} args
 * @returns {Promise<{ event: object|null, providers: object|null,
 *                     theme: object|null, bootstrap: object|null,
 *                     features: object|null, template: object|null }>}
 */
async function readConfig({ db }) {
  // `template` exists only on a project made from an event template (issue #328).
  const ids = ['event', 'providers', 'theme', 'bootstrap', 'features', 'template'];
  const snaps = await db.getAll(...ids.map((id) => db.collection('config').doc(id)));
  const out = {};
  ids.forEach((id, i) => {
    out[id] = snaps[i].exists ? snaps[i].data() : null;
  });
  return out;
}

module.exports = {
  writeConfigDocs,
  seedCollection,
  removeObsoleteSeeds,
  withholdUpgradeSeeds,
  findPagePathCollisions,
  findPageSectionCollisions,
  seedEmailTemplateOverrides,
  countSeeded,
  readConfig,
  addedAccounts,
  SEED_ACTOR,
};

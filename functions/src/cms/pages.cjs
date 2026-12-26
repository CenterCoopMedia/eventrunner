'use strict';

const { ConfirmationConflict, mergeOpenedFields } = require('../core/confirmation.cjs');

/**
 * Pages-as-data admin endpoints (ADR 0001, decision 4; issue #13).
 *
 *   cmsSavePage   POST { page, expectedRevision } — validate and write
 *                 the DRAFT revision only (cmsPages_drafts, status 'dirty');
 *                 refuses to flip systemPage true -> false so the delete
 *                 guard below cannot be laundered via save -> publish;
 *                 refuses to move a systemPage's `path`, which names a route
 *                 declared in App.jsx and so is not the document's to change;
 *                 a generic page's `path` must be root-level, normalized, not
 *                 reserved (shared/routing, issue #52), and not already
 *                 claimed by another page (draft or live).
 *                 POST { navigationLink } applies the supplied label, URL
 *                 and visibility of an existing link in one transaction.
 *   cmsDeletePage POST { id }   — remove live + draft in one transaction; refuses
 *                 to delete a systemPage (those own a dedicated React route;
 *                 deleting the doc would strand the route's content).
 *
 * Editing never touches the live cmsPages collection — publish (cms/publish)
 * is the only writer of live docs (§8.4 two-revision model). Draft writes,
 * deletes, and admin_logs rows go through cms/store.cjs, injected as `store`
 * so tests drive fakes:
 *
 *   store.writeDraft({ db, collection, docId, fields, visible, actor, now })
 *   store.deleteBoth({ db, collection, docId })
 *   store.logAdminAction({ db, action, docPath, actor, now, log })
 *
 * `allowedBlocks` and `defaultBlocks[].blockType` are validated against the
 * code-resident BLOCK_TYPES registry; unknown ids are rejected BY NAME so an
 * admin sees which block id is wrong, not a generic shape error.
 */

const { isDeepStrictEqual } = require('node:util');
const { isKnownBlockType } = require('shared/blockTypes');
const { contentFieldsOf, draftStamp, isAlreadyExistsError, requireSeenRecord } = require('./store.cjs');
const { publisherNotificationSecrets, requestRemovalRebuild, withPublisherNotifier } = require('./publisher.cjs');
const { raiseContentVersions } = require('./contentVersions.cjs');
const { pageChangeHolds, sectionTokenRef, ensureSectionToken } = require('./sectionVisibility.cjs');
const { PAGE_TEMPLATE_IDS, isKnownPageTemplate } = require('shared/pageTemplates');
const { requireAdmin } = require('../core/auth.cjs');
const { sendError, badRequest, forbidden, methodNotAllowed, internal } = require('../core/errors.cjs');
const { isEventsPath } = require('shared/smallEvent');
const { PAGE_PATH_SEGMENT_RE, SYSTEM_PAGE_ROUTES, isReservedPathSegment } = require('shared/routing');
const { isNavigationLink, navigationLinkUrl } = require('shared/page');
const { builtInSectionBlockTypes, pageEditRevision } = require('shared/pageEditing');
const { collectionVariantErrors } = require('shared/contentLanguages');

const PAGES_COLLECTION = 'cmsPages';
const PAGES_DRAFTS = 'cmsPages_drafts';

/** Doc ids are URL-path and Firestore-path safe; no slashes, no dots. */
const DOC_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

// One normalized path segment: lowercase slug, no leading/trailing hyphen.
// It lives in shared/routing (PAGE_PATH_SEGMENT_RE) beside the reserved
// segment list, because the renderers have to ask the same question of data
// this validator never saw — anything written before it landed, or written
// straight into Firestore around it.

/** Keys a cmsPages doc may carry — anything else is rejected by name. */
const PAGE_KEYS = Object.freeze(['id', 'label', 'title', 'path', 'icon', 'order', 'visible', 'systemPage', 'sections', 'layout', 'template', 'translations', 'hideDates', 'showNow']);
const NAVIGATION_EDIT_KEYS = Object.freeze(['id', 'label', 'url', 'visible']);
const NAVIGATION_LINK_KEYS = Object.freeze([...NAVIGATION_EDIT_KEYS, 'order', 'systemPage']);
const SECTION_KEYS = Object.freeze(['id', 'label', 'description', 'allowedBlocks', 'maxBlocks', 'reorderable', 'hideLabel', 'visible', 'defaultBlocks', 'slot', 'layout', 'translations']);
const DEFAULT_BLOCK_KEYS = Object.freeze(['field', 'blockType', 'description']);

/**
 * The page-level layout variants (design brief §6.1, §6.2). A system page
 * changes shape from data: no code edit, no new component, no new class.
 *
 * Mirrored in apps/web/src/lib/pageLayout.js, which the admin editor and the
 * public renderer both read; pageDoc.test.js pins the two together.
 */
const PAGE_LAYOUT_KEYS = Object.freeze(['header', 'arrangement', 'density', 'navPlacement']);

/**
 * `navPlacement` IS THE PAGE-LEVEL EXCEPTION TO A SITE-LEVEL SETTING.
 *
 * Where the navigation sits is normally a property of the site, not of one
 * page: a reader who meets a top nav on the home page and a side rail on
 * the schedule has lost the shell that told them where they are. So the
 * ordinary answer lives in config/theme.navPlacement, beside the rest of
 * the site's structure, and covers every page.
 *
 * A page may still overrule it, which is why this key is accepted here and
 * offered in the page editor's Advanced disclosure. The exception is real
 * work — one directory that wants a rail beside it, one landing page that
 * wants only a top row — and the renderer reads the page's value FIRST
 * (apps/web/src/components/Layout.jsx), then the site's, then the default.
 * A stated exception the site setting could overrule would not be an
 * exception; it would be a value the editor accepts and the shell ignores.
 *
 * Reading the page first is also what keeps deployments that set it per
 * page, before the site setting existed, rendering exactly what they
 * rendered.
 */

/**
 * What each variant may say. Every value is checked on write and an unknown
 * one is rejected BY NAME, so a typo fails at the save rather than degrading
 * silently in the renderer.
 *
 * `header` carries no `none` (brief §6.2): every public page has a nameplate
 * (§5.1), so `nameplate-compact` is the minimum. A page that renders no
 * header at all is not a layout variant.
 */
const PAGE_LAYOUT_VALUES = Object.freeze({
  header: Object.freeze(['nameplate', 'nameplate-compact']),
  arrangement: Object.freeze(['grid', 'list']),
  density: Object.freeze(['tight', 'comfortable', 'loose']),
  navPlacement: Object.freeze(['top', 'side']),
});

/**
 * Where a section renders relative to the core feature component
 * (brief §6.2). `main` is the default and it has stated semantics: the order
 * down a system page is nameplate, `above` sections, the core component,
 * `main` sections, `below` sections.
 *
 * That default is what keeps existing data working. A section stored before
 * this schema landed carries no `slot`, so it reads as `main` and renders in
 * the old position — no migration runs, and no seeded page changes shape.
 */
const SECTION_SLOTS = Object.freeze(['above', 'main', 'below']);

/**
 * How a section sets its blocks (issue #1153): `reading` (one column across
 * the section) or `columns` (two columns, one on a phone). Optional; absent
 * reads as `reading`. A section stored as `wide` before issue #1469 reads as
 * `reading` too, and the editor saves it as no value.
 */
const SECTION_LAYOUTS = Object.freeze(['reading', 'columns']);

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Validate a full cmsPages doc against its shape. Pure — no db,
 * no clock. Returns every error, not the first one, each naming the
 * offending field (and for block ids, the unknown id itself).
 *
 * @param {unknown} doc
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validatePageDoc(doc) {
  const errors = [];
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { ok: false, errors: ['page: must be an object'] };
  }
  const navigationLink = isNavigationLink(doc);
  const allowedKeys = navigationLink ? NAVIGATION_LINK_KEYS : PAGE_KEYS;
  if (!navigationLink) errors.push(...collectionVariantErrors(doc, PAGES_COLLECTION));
  for (const key of Object.keys(doc)) {
    if (!allowedKeys.includes(key)) errors.push(`${key}: unknown field`);
  }
  if (!isNonEmptyString(doc.id) || !DOC_ID_RE.test(doc.id)) {
    errors.push('id: must be 1-64 chars of letters, digits, hyphen, underscore');
  }
  if (!isNonEmptyString(doc.label)) errors.push('label: must be a non-empty string');
  if (typeof doc.order !== 'number' || !Number.isFinite(doc.order)) errors.push('order: must be a finite number');
  if (typeof doc.visible !== 'boolean') errors.push('visible: must be a boolean');
  if (typeof doc.systemPage !== 'boolean') errors.push('systemPage: must be a boolean');
  if (navigationLink) {
    if (doc.systemPage !== false || (typeof doc.id === 'string' && Object.hasOwn(SYSTEM_PAGE_ROUTES, doc.id))) {
      errors.push('systemPage: navigation links need their own id');
    }
    if (doc.label?.length > 80) errors.push('label: use at most 80 characters');
    if (doc.url?.length > 2048 || !navigationLinkUrl(doc.url)) errors.push('url: choose an internal page or enter an https URL');
    return { ok: errors.length === 0, errors };
  }
  // The heading, and OPTIONAL: a page that states no title is headed by its
  // label (shared/page pageHeading). `null` is how the editor sends "no
  // title", so it has to be accepted as readily as the key being absent —
  // otherwise clearing the field would be the one edit nobody could save.
  if (doc.title !== undefined && doc.title !== null && !isNonEmptyString(doc.title)) {
    errors.push('title: must be a non-empty string or null');
  }
  // Home only reads it: true takes the event days off the home page's
  // summary row (issue #1574). Absent means shown.
  if (doc.hideDates !== undefined && typeof doc.hideDates !== 'boolean') {
    errors.push('hideDates: must be a boolean');
  }
  // Home only reads it: true shows what is on now and next while the event
  // runs (issue #2379). Absent means off.
  if (doc.showNow !== undefined && typeof doc.showNow !== 'boolean') {
    errors.push('showNow: must be a boolean');
  }
  if (!isNonEmptyString(doc.path) || !doc.path.startsWith('/')) {
    errors.push("path: must be a string starting with '/'");
  } else if (doc.path === '/') {
    // '/' is the home page's route (index route in App.jsx) — reserved for
    // the systemPage that owns it, never assignable to a generic page.
    if (doc.systemPage !== true) {
      errors.push("path: '/' is reserved for the home page");
    }
  } else if (doc.path.endsWith('/')) {
    errors.push('path: must not end with a trailing slash');
  } else if (doc.path.includes('//')) {
    errors.push('path: must not contain empty segments (//)');
  } else {
    const segments = doc.path.slice(1).split('/');
    segments.forEach((segment) => {
      if (!PAGE_PATH_SEGMENT_RE.test(segment)) {
        errors.push(
          `path: segment '${segment}' must be lowercase letters, digits, and hyphens, with no leading or trailing hyphen`,
        );
      }
    });
    // Reserved first-segment collision (issue #52): every statically
    // mounted App.jsx route (plus the retired /p/ prefix) owns its first
    // segment. System pages ARE those routes, so they're exempt — this
    // only blocks a generic page from claiming one.
    if (doc.systemPage !== true && isReservedPathSegment(segments[0])) {
      errors.push(`path: '${segments[0]}' is a reserved route and cannot be used by a page`);
    }
  }
  if (doc.icon !== null && !isNonEmptyString(doc.icon)) {
    errors.push('icon: must be a non-empty string or null');
  }

  // `template` is the task the operator picked, and it is optional twice
  // over: a document written before templates existed carries none, and an
  // operator may still set the variants by hand without naming a template.
  // Null and absent both mean "no template", which is a fact about the
  // page rather than a gap — nothing infers one from the layout values.
  if (doc.template !== undefined && doc.template !== null) {
    if (!isKnownPageTemplate(doc.template)) {
      errors.push(
        `template: must be one of ${PAGE_TEMPLATE_IDS.join(', ')}, got ${JSON.stringify(doc.template)}`,
      );
    }
  }

  // `layout` is optional: a document written before this schema landed
  // carries none, reads as the default layout, and keeps working with no
  // migration (brief §6.2). What it does carry is checked key by key.
  if (doc.layout !== undefined) {
    if (typeof doc.layout !== 'object' || doc.layout === null || Array.isArray(doc.layout)) {
      errors.push('layout: must be an object');
    } else {
      for (const key of Object.keys(doc.layout)) {
        if (!PAGE_LAYOUT_KEYS.includes(key)) errors.push(`layout.${key}: unknown field`);
      }
      for (const key of PAGE_LAYOUT_KEYS) {
        const value = doc.layout[key];
        if (value === undefined) continue;
        if (!PAGE_LAYOUT_VALUES[key].includes(value)) {
          errors.push(
            `layout.${key}: must be one of ${PAGE_LAYOUT_VALUES[key].join(', ')}, ` +
            `got ${JSON.stringify(value)}`,
          );
        }
      }
    }
  }

  if (!Array.isArray(doc.sections)) {
    errors.push('sections: must be an array');
    return { ok: errors.length === 0, errors };
  }
  const seenSectionIds = new Set();
  doc.sections.forEach((section, i) => {
    const at = `sections[${i}]`;
    if (typeof section !== 'object' || section === null || Array.isArray(section)) {
      errors.push(`${at}: must be an object`);
      return;
    }
    for (const key of Object.keys(section)) {
      if (!SECTION_KEYS.includes(key)) errors.push(`${at}.${key}: unknown field`);
    }
    if (!isNonEmptyString(section.id)) {
      errors.push(`${at}.id: must be a non-empty string`);
    } else if (seenSectionIds.has(section.id)) {
      errors.push(`${at}.id: duplicate section id '${section.id}'`);
    } else {
      seenSectionIds.add(section.id);
    }
    if (!isNonEmptyString(section.label)) errors.push(`${at}.label: must be a non-empty string`);
    if (section.description !== null && typeof section.description !== 'string') {
      errors.push(`${at}.description: must be a string or null`);
    }
    const builtInTypes = builtInSectionBlockTypes(doc, section);
    if (!Array.isArray(section.allowedBlocks)) {
      errors.push(`${at}.allowedBlocks: must be an array of block type ids`);
    } else {
      section.allowedBlocks.forEach((blockId, j) => {
        if (!isKnownBlockType(blockId)) {
          errors.push(`${at}.allowedBlocks[${j}]: unknown block type '${String(blockId)}'`);
        } else if (builtInTypes && !builtInTypes.includes(blockId)) {
          errors.push(`${at}.allowedBlocks[${j}]: this built-in section cannot show '${blockId}'`);
        }
      });
      if (builtInTypes && section.allowedBlocks.length === 0) {
        errors.push(`${at}.allowedBlocks: must list the types this built-in section can show`);
      }
    }
    if (!Number.isInteger(section.maxBlocks) || section.maxBlocks < 1) {
      errors.push(`${at}.maxBlocks: must be an integer >= 1`);
    }
    if (typeof section.reorderable !== 'boolean') {
      errors.push(`${at}.reorderable: must be a boolean`);
    }
    // Optional, and absent means the label shows as the section's public
    // heading (issue #1461).
    if (section.hideLabel !== undefined && typeof section.hideLabel !== 'boolean') {
      errors.push(`${at}.hideLabel: must be a boolean`);
    }
    // Optional, and absent means visitors see the section (issue #1496).
    if (section.visible !== undefined && typeof section.visible !== 'boolean') {
      errors.push(`${at}.visible: must be a boolean`);
    }
    // Optional, and absent means `main`. A custom page ignores the slot
    // because it has no core component, but the value is still checked
    // there: a page that stops being a system page must not carry a slot
    // nothing would ever accept back.
    if (section.slot !== undefined && !SECTION_SLOTS.includes(section.slot)) {
      errors.push(
        `${at}.slot: must be one of ${SECTION_SLOTS.join(', ')}, got ${JSON.stringify(section.slot)}`,
      );
    }
    if (section.layout !== undefined && !SECTION_LAYOUTS.includes(section.layout)) {
      errors.push(
        `${at}.layout: must be one of ${SECTION_LAYOUTS.join(', ')}, got ${JSON.stringify(section.layout)}`,
      );
    }
    if (!Array.isArray(section.defaultBlocks)) {
      errors.push(`${at}.defaultBlocks: must be an array`);
      return;
    }
    section.defaultBlocks.forEach((block, j) => {
      const bat = `${at}.defaultBlocks[${j}]`;
      if (typeof block !== 'object' || block === null || Array.isArray(block)) {
        errors.push(`${bat}: must be an object`);
        return;
      }
      for (const key of Object.keys(block)) {
        if (!DEFAULT_BLOCK_KEYS.includes(key)) errors.push(`${bat}.${key}: unknown field`);
      }
      if (!isNonEmptyString(block.field)) errors.push(`${bat}.field: must be a non-empty string`);
      if (!isKnownBlockType(block.blockType)) {
        errors.push(`${bat}.blockType: unknown block type '${String(block.blockType)}'`);
      } else if (builtInTypes && !builtInTypes.includes(block.blockType)) {
        errors.push(`${bat}.blockType: this built-in section cannot show '${block.blockType}'`);
      }
      if (typeof block.description !== 'string') {
        errors.push(`${bat}.description: must be a string`);
      }
    });
  });
  return { ok: errors.length === 0, errors };
}

/**
 * Best-effort admin_logs row via store.logAdminAction — never fails the
 * call (house rule): a logging outage must not turn a committed mutation
 * into a client error. The store's own implementation already swallows
 * write failures; the try/catch here keeps the promise even against a
 * misbehaving injected fake.
 */
async function writeAdminLog({ db, store, now, log }, { action, docPath, uid, email }) {
  try {
    await store.logAdminAction({ db, action, docPath, actor: { uid, email }, now, log });
  } catch (err) {
    log.warn('admin_logs write failed', err);
  }
}

/** Whether a stored draft is this page. The draft keeps its own menu order (writeDraft). */
function holdsPage(draft, page) {
  return draft.visible === page.visible
    && isDeepStrictEqual({ ...contentFieldsOf(draft), order: null }, { ...contentFieldsOf(page), order: null });
}

async function finishPageSave(context, res, gate, id, revision, savedAt) {
  await writeAdminLog(context, {
    action: 'cmsSavePage',
    docPath: `${PAGES_DRAFTS}/${id}`,
    uid: gate.uid,
    email: gate.email,
  });
  return res.status(200).json({ id, status: 'dirty', savedAt, ...(revision === undefined ? {} : { revision }) });
}

async function saveNavigationLinkEdit(context, res, gate, edit, expected) {
  const { db, store, now, log } = context;
  if (!edit || typeof edit !== 'object' || Array.isArray(edit) ||
      typeof edit.id !== 'string' || !DOC_ID_RE.test(edit.id) ||
      Object.keys(edit).some((key) => !NAVIGATION_EDIT_KEYS.includes(key))) {
    return badRequest(res, 'Enter a valid navigation link ID and edit only its label, destination, or visibility.');
  }
  if (expected !== undefined && (!expected || typeof expected !== 'object' || Array.isArray(expected))) {
    return badRequest(res, 'expected: must be an object');
  }

  const { id } = edit;
  let savedAt;
  try {
    const failure = await db.runTransaction(async (tx) => {
      const snapshots = await tx.getAll(db.collection(PAGES_DRAFTS).doc(id), db.collection(PAGES_COLLECTION).doc(id));
      const revisions = snapshots.filter((snapshot) => snapshot.exists).map((snapshot) => snapshot.data());
      const current = revisions[0];
      if (!current) return { status: 404, code: 'not-found', message: 'That navigation link no longer exists.' };
      if (revisions.some((revision) => revision.systemPage === true || !isNavigationLink(revision))) {
        return { status: 403, code: 'forbidden', message: 'A page and a navigation link must use separate records.' };
      }

      const { id: _id, ...sent } = edit;
      // `expected` holds the label, url and visible values the editor opened. Omitted: last save wins.
      const merged = mergeOpenedFields({ sent, expected, stored: { ...current, visible: current.visible === true } });
      const page = {
        label: current.label, url: current.url, visible: current.visible === true,
        order: current.order, systemPage: false, ...merged, id,
      };
      const verdict = validatePageDoc(page);
      if (!verdict.ok) return { status: 400, code: 'bad-request', message: `Invalid page: ${verdict.errors.join('; ')}` };

      ({ savedAt } = await store.writeDraft({
        db, tx, collection: PAGES_COLLECTION, docId: id,
        fields: { ...page, label: page.label.trim(), url: navigationLinkUrl(page.url) },
        visible: page.visible, actor: { uid: gate.uid, email: gate.email }, now,
      }));
      return null;
    });
    if (failure) return sendError(res, failure.status, failure.code, failure.message);
  } catch (err) {
    if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message, err.details);
    if (err?.httpError) return sendError(res, err.httpError.status, err.httpError.code, err.httpError.message);
    log.error('cmsSavePage draft write failed', err);
    return internal(res, 'The page could not be saved. Keep this page open and contact support for help.');
  }
  return finishPageSave(context, res, gate, id, undefined, savedAt);
}

/**
 * @param {{ db: object,
 *           auth: { verifyIdToken: (t: string) => Promise<object> },
 *           getConfig: () => Promise<object>,
 *           store: { writeDraft: Function, logAdminAction: Function },
 *           now?: () => number, log?: Pick<Console, 'warn'|'error'> }} deps
 */
function createSavePageHandler({ db, auth, getConfig, store, now = Date.now, log = console }) {
  const context = { db, store, now, log };
  return async function cmsSavePage(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const edit = req.body?.navigationLink;
    if (edit !== undefined) {
      if (req.body.page !== undefined || req.body.create === true) {
        return badRequest(res, 'Send a navigation link edit on its own.');
      }
      return saveNavigationLinkEdit(context, res, gate, edit, req.body.expected);
    }

    const page = req.body?.page;
    const verdict = validatePageDoc(page);
    if (!verdict.ok) return badRequest(res, `Invalid page: ${verdict.errors.join('; ')}`);
    const navigationLink = isNavigationLink(page);

    const creating = req.body.create === true;
    const expectedRevision = req.body.expectedRevision;
    try {
      const result = await db.runTransaction(async (tx) => {
        const drafts = db.collection(PAGES_DRAFTS);
        const live = db.collection(PAGES_COLLECTION);
        const [draftSnap, liveSnap] = await tx.getAll(drafts.doc(page.id), live.doc(page.id));
        const draft = draftSnap.data();
        const published = liveSnap.data();
        const currentRevision = pageEditRevision(draft, published);
        const fields = navigationLink ? { ...page, label: page.label.trim(), url: navigationLinkUrl(page.url) } : page;
        if (creating ? expectedRevision !== null : currentRevision === null || expectedRevision !== currentRevision) {
          // This page is stored already: a save whose answer was lost is sent again.
          if (!creating && expectedRevision && draft && holdsPage(draft, fields)) return { draftRevision: currentRevision, savedAt: draftStamp(draft) };
          return { status: 409, code: 'page-revision-conflict', message: 'This page changed. Load the latest version before saving.' };
        }

        const revisions = [draft, published].filter(Boolean);
        if (page.systemPage === false) {
          if (revisions.some((revision) => revision.systemPage === true)) {
            return { status: 403, code: 'forbidden', message: 'systemPage: a system page cannot be changed into a regular page.' };
          }
          if (revisions.some((revision) => isNavigationLink(revision) !== navigationLink)) {
            if (creating) return { status: 409, code: 'already-exists', message: `id: '${page.id}' already belongs to a page or navigation link` };
            return { status: 403, code: 'forbidden', message: 'A page and a navigation link must use separate records.' };
          }
        } else {
          if (revisions.some(isNavigationLink)) {
            return { status: 403, code: 'forbidden', message: 'A navigation link cannot become a system page.' };
          }
          // The published path identifies the mounted route. A draft supplies
          // it only before the first publish.
          const storedPath = published?.path || draft?.path;
          if (storedPath && storedPath !== page.path) {
            return { status: 403, code: 'forbidden', message: `path: a system page keeps the route it is mounted at; '${storedPath}' cannot be changed.` };
          }
        }

        // The event list owns this address only while its feature is on
        // (admin/config.cjs pagesUnderEvents), so it is not in the fixed list.
        if (!navigationLink && isEventsPath(page.path)
          && (await tx.get(db.collection('config').doc('features'))).data()?.events === true) {
          return { status: 400, code: 'bad-request', message: "path: '/events' is the event list on this site. Choose another address" };
        }

        if (!navigationLink) {
          const [draftPaths, livePaths] = await Promise.all([
            tx.get(drafts.where('path', '==', page.path)),
            tx.get(live.where('path', '==', page.path)),
          ]);
          const collision = [...draftPaths.docs, ...livePaths.docs].find((doc) => doc.id !== page.id);
          if (collision) {
            return { status: 400, code: 'bad-request', message: `path: '${page.path}' is already used by page '${collision.id}'` };
          }
        }

        return store.writeDraft({
          db, tx, collection: PAGES_COLLECTION, docId: page.id,
          fields,
          visible: page.visible, actor: { uid: gate.uid, email: gate.email }, now,
          createOnly: creating, rejectLive: creating,
        });
      });
      if (result.code) return sendError(res, result.status, result.code, result.message);
      return finishPageSave(context, res, gate, page.id, result.draftRevision, result.savedAt);
    } catch (err) {
      if (err?.httpError) return sendError(res, err.httpError.status, err.httpError.code, err.httpError.message);
      if (creating && isAlreadyExistsError(err)) {
        return sendError(res, 409, 'already-exists', `id: '${page.id}' already belongs to a page`);
      }
      log.error('cmsSavePage draft write failed', err);
      return internal(res, 'The page could not be saved. Keep this page open and contact support for help.');
    }
  };
}

/**
 * @param {{ db: object,
 *           auth: { verifyIdToken: (t: string) => Promise<object> },
 *           getConfig: () => Promise<object>,
 *           store: { deleteBoth: Function, logAdminAction: Function },
 *           now?: () => number, log?: Pick<Console, 'warn'|'error'> }} deps
 */
function createDeletePageHandler({
  db, auth, getConfig, store, env = process.env, fetchImpl, notifyOperator, now = Date.now, log = console,
}) {
  return async function cmsDeletePage(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const id = req.body?.id;
    if (!isNonEmptyString(id) || !DOC_ID_RE.test(id)) {
      return badRequest(res, 'id: must be a valid page id');
    }

    let deleted;
    try {
      await ensureSectionToken(db);
      deleted = await db.runTransaction(async (tx) => {
        // Deleting a page changes which sections a visible page shows, so it
        // is bound to the section token and commits the holds it needs
        // (sectionVisibility.cjs). Reads first: the token, then the pages.
        const [draft, live, token] = await tx.getAll(
          db.collection(PAGES_DRAFTS).doc(id),
          db.collection(PAGES_COLLECTION).doc(id),
          sectionTokenRef(db),
        );
        if (!draft.exists && !live.exists) return 'missing';
        if (draft.data()?.systemPage === true || live.data()?.systemPage === true) return 'system';
        const { holds, offSections } = live.exists
          ? await pageChangeHolds(db, new Map([[id, null]]), token, tx)
          : { holds: [], offSections: null };
        const result = await store.deleteBoth({
          db, tx, collection: PAGES_COLLECTION, docId: id,
          verify: (stored) => requireSeenRecord({ seen: req.body.expected, ...stored }),
          actor: gate,
          now,
        });
        for (const { doc, fields } of holds) tx.update(doc.ref, fields);
        if (holds.length > 0) raiseContentVersions(tx, db, 'cmsContent');
        tx.update(token.ref, { updatedAt: new Date(now()), ...(offSections ? { offSections } : {}) });
        return result;
      });
    } catch (err) {
      if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
      log.error('cmsDeletePage failed', err);
      return internal(res, 'The page could not be deleted. Keep this page open and contact support for help.');
    }
    // Already gone: an earlier press deleted it, so this one gets the same
    // success and records nothing (#1790). No revision: there is nothing
    // this press could undo, so the page offers no Undo.
    if (deleted === 'missing') return res.status(200).json({ id, deleted: true, publishedRevision: null });
    if (deleted === 'system') return forbidden(res, 'System pages cannot be deleted.');
    await writeAdminLog({ db, store, now, log }, {
      action: 'cmsDeletePage',
      docPath: `${PAGES_COLLECTION}/${id}`,
      uid: gate.uid,
      email: gate.email,
    });
    await requestRemovalRebuild({ db, queueId: deleted.queueId, env, fetchImpl, notifyOperator, now, log });
    res.status(200).json({ id, deleted: true, publishedRevision: deleted.publishedRevision });
  };
}

/** Deployable exports: cmsSavePage, cmsDeletePage. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const store = require('./store.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }), store };
  };

  const { withEventCors } = require('../core/http.cjs');

  return {
    cmsSavePage: onRequest({ region }, withEventCors(async (req, res) => {
      await createSavePageHandler(buildDeps())(req, res);
    })),
    cmsDeletePage: onRequest({ region, secrets: publisherNotificationSecrets() }, withEventCors(async (req, res) => {
      await createDeletePageHandler(withPublisherNotifier(buildDeps()))(req, res);
    })),
  };
}

module.exports = {
  validatePageDoc,
  createSavePageHandler,
  createDeletePageHandler,
  get handlers() {
    return buildHandlers();
  },
  PAGE_LAYOUT_KEYS,
  PAGE_LAYOUT_VALUES,
  SECTION_SLOTS,
  SECTION_LAYOUTS,
  internals: { writeAdminLog, DOC_ID_RE, PAGE_KEYS, SECTION_KEYS, DEFAULT_BLOCK_KEYS },
};

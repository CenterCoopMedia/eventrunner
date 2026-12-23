// The Unpublished changes page's helpers (issue #196).
//
// The state word and the row set are checked against documents the real
// server writer produces (functions/src/cms/store.cjs writeDraft, on the
// in-memory Firestore fake), and the rows against the server's own reader
// of unpublished work (listDirty, the set cmsPublish { all: true } takes),
// so the page cannot count a different set from the one that publishes.
import { describe, expect, it } from 'vitest';
import { makeFakeDb } from '../../../../functions/src/cms/firestoreFake.cjs';
import * as storeCjs from '../../../../functions/src/cms/store.cjs';
import {
  draftStateOf,
  editorPathFor,
  groupPending,
  mergeRuns,
  summarizeAll,
} from './pendingChanges.js';
import { runSummary, toMillis } from './publishRunWords.js';
import { sectionTier } from './AdminLayout.jsx';

const ACTOR = { uid: 'admin-1', email: 'admin@example.org' };
const NOW = Date.UTC(2026, 8, 23, 18, 2);

/** What the browser's listener sees: the seam's query on the same fake. */
async function dirtyDocs(db, collection) {
  const snap = await db.collection(`${collection}_drafts`).where('status', '==', 'dirty').get();
  return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

describe('draftStateOf, on drafts the real writer writes', () => {
  it('reads a never-published draft as Draft and a draft forked from a live doc as Live with unpublished changes', async () => {
    const db = makeFakeDb({ 'cmsContent/hero__title': { value: 'live', visible: true, revision: 3 } });
    await storeCjs.writeDraft({
      db, collection: 'cmsContent', docId: 'hero__subtitle',
      fields: { value: 'new', section: 'hero', field: 'subtitle' }, actor: ACTOR, now: () => NOW,
    });
    await storeCjs.writeDraft({
      db, collection: 'cmsContent', docId: 'hero__title',
      fields: { value: 'edited', section: 'hero', field: 'title' }, actor: ACTOR, now: () => NOW,
    });
    const drafts = await dirtyDocs(db, 'cmsContent');
    const byId = Object.fromEntries(drafts.map((draft) => [draft.id, draftStateOf(draft)]));
    expect(byId['hero__subtitle']).toEqual({ id: 'draft', label: 'Draft' });
    expect(byId['hero__title']).toEqual({ id: 'dirty', label: 'Live with unpublished changes' });
  });

  it('reads a draft published and then edited again as Live with unpublished changes', async () => {
    const db = makeFakeDb();
    const args = { db, collection: 'cmsPages', docId: 'home', actor: ACTOR, now: () => NOW };
    await storeCjs.writeDraft({ ...args, fields: { label: 'Home' } });
    await storeCjs.publishDocs({ db, collection: 'cmsPages', docIds: ['home'], actor: ACTOR, now: () => NOW });
    expect(await dirtyDocs(db, 'cmsPages')).toEqual([]);
    await storeCjs.writeDraft({ ...args, fields: { label: 'Home, again' } });
    const [draft] = await dirtyDocs(db, 'cmsPages');
    expect(draftStateOf(draft).label).toBe('Live with unpublished changes');
  });
});

describe('groupPending', () => {
  it('lists exactly the drafts listDirty publishes, per collection', async () => {
    const db = makeFakeDb({
      'cmsContent_drafts/a__one': { value: '1', status: 'dirty', section: 'a', field: 'one' },
      'cmsContent_drafts/a__two': { value: '2', status: 'clean', basedOnRevision: 1 },
      'cmsContent_drafts/a__three': { value: '3' },
      'cmsContent_drafts/a__four': { value: '4', status: 'DIRTY' },
      'cmsPages_drafts/home': { label: 'Home', status: 'dirty', basedOnRevision: 2 },
      'cmsSchedule_drafts/opening': { title: 'Opening', status: 'clean' },
    });
    const docsByCollection = {};
    for (const collection of ['cmsContent', 'cmsPages', 'cmsSchedule', 'cmsOrganizations', 'cmsUpdates', 'cmsTimeline', 'cmsEvents']) {
      docsByCollection[collection] = await dirtyDocs(db, collection);
    }
    const groups = groupPending(docsByCollection);
    for (const { choice, rows } of groups) {
      expect(rows.map((row) => row.id).sort(), choice.id).toEqual(
        (await storeCjs.listDirty({ db, collection: choice.id })).sort(),
      );
    }
    expect(groups.map((group) => group.choice.id)).toEqual([
      'cmsContent', 'cmsPages', 'cmsSchedule', 'cmsOrganizations', 'cmsUpdates', 'cmsTimeline', 'cmsEvents',
    ]);
    expect(groups[0].rows.map((row) => row.id)).toEqual(['a__one']);
  });

  it('orders by the newest save, then by id, and reads a Timestamp', () => {
    const stamp = (ms) => ({ toMillis: () => ms, toDate: () => new Date(ms) });
    const [content] = groupPending({
      cmsContent: [
        { id: 'b', updatedAt: stamp(1000) },
        { id: 'c', updatedAt: new Date(3000) },
        { id: 'a', updatedAt: stamp(1000) },
        { id: 'z' },
        { id: 'd', updatedAt: 2000 },
      ],
    });
    expect(content.rows.map((row) => row.id)).toEqual(['c', 'd', 'a', 'b', 'z']);
    expect(content.rows[0].savedAt).toBe(3000);
    expect(content.rows[2].savedAt).toBe(1000);
    expect(content.rows[4].savedAt).toBeNull();
  });

  it('carries the state, the hidden flag, the section and field, and who saved it', () => {
    const [content] = groupPending({
      cmsContent: [{
        id: 'a__b__c', section: 'a__b', field: 'c', visible: false,
        basedOnRevision: null, updatedBy: 'staff@example.org', updatedAt: new Date(NOW),
      }],
    });
    expect(content.rows[0]).toEqual({
      id: 'a__b__c',
      state: { id: 'draft', label: 'Draft' },
      hidden: true,
      section: 'a__b',
      field: 'c',
      savedAt: NOW,
      savedBy: 'staff@example.org',
    });
  });
});

describe('toMillis', () => {
  it('takes a Timestamp through toMillis', () => {
    expect(toMillis({ toMillis: () => NOW })).toBe(NOW);
  });
});

describe('editorPathFor', () => {
  const pages = [
    { id: 'home', current: { sections: [{ id: 'hero' }, { id: 'a__b' }] } },
    { id: 'about page', current: { sections: [{ id: 'story' }] } },
  ];

  it('links pages and sessions to their editors', () => {
    expect(editorPathFor('cmsPages', { id: 'home' }, pages)).toBe('/admin/pages/home');
    expect(editorPathFor('cmsSchedule', { id: 'opening' }, pages)).toBe('/admin/sessions/opening');
  });

  it('links a content block to its block editor through the page that lists its section', () => {
    expect(
      editorPathFor('cmsContent', { id: 'hero__subtitle', section: 'hero', field: 'subtitle' }, pages),
    ).toBe('/admin/pages/home/sections/hero/blocks/subtitle');
    // The section comes from the draft, never from splitting the id.
    expect(editorPathFor('cmsContent', { id: 'a__b__c', section: 'a__b', field: 'c' }, pages)).toBe(
      '/admin/pages/home/sections/a__b/blocks/c',
    );
    expect(editorPathFor('cmsContent', { id: 'story__lead', section: 'story', field: 'lead' }, pages)).toBe(
      '/admin/pages/about%20page/sections/story/blocks/lead',
    );
  });

  it('sends a content block no page lists to its row on the pages list', () => {
    expect(editorPathFor('cmsContent', { id: 'gone__x', section: 'gone', field: 'x' }, pages)).toBe('/admin/pages#unplaced-gone__x');
    expect(editorPathFor('cmsContent', { id: 'odd' }, pages)).toBe('/admin/pages#unplaced-odd');
  });

  it('sends a hero block to the bare pages list when no page has the section, because Home still draws it', () => {
    expect(editorPathFor('cmsContent', { id: 'hero__x', section: 'hero', field: 'x' }, [])).toBe('/admin/pages');
  });

  it('sends a block that only the published page has to that page', () => {
    const faq = { id: 'faq', live: { visible: true, sections: [{ id: 'hours' }] }, current: { visible: true, sections: [] } };
    expect(editorPathFor('cmsContent', { id: 'hours__x', section: 'hours', field: 'x' }, [faq])).toBe('/admin/pages/faq');
  });

  it('encodes every segment, and gives no link where a segment would leave its section', () => {
    expect(editorPathFor('cmsPages', { id: 'a b#c?d' }, pages)).toBe('/admin/pages/a%20b%23c%3Fd');
    // Firestore ids never hold a slash; one that did could not route, so
    // it gets no link rather than a path into another section.
    expect(editorPathFor('cmsPages', { id: '../branding' }, pages)).toBeNull();
    expect(editorPathFor('cmsSchedule', { id: 'a/b' }, pages)).toBeNull();
  });

  // The rule, not a list of which editors have landed: the editors arrive
  // one branch at a time, and a test that names them breaks on each one.
  it('links a record to its editor exactly when the docket owns that editor as staff work', () => {
    const segments = { cmsPages: 'pages', cmsSchedule: 'sessions', cmsUpdates: 'updates', cmsOrganizations: 'organizations', cmsTimeline: 'timeline' };
    for (const [collection, segment] of Object.entries(segments)) {
      const path = `/admin/${segment}/x1`;
      expect(editorPathFor(collection, { id: 'x1' }, pages), collection).toBe(sectionTier(path) === 'staff' ? path : null);
    }
    expect(editorPathFor('cmsUnknown', { id: 'x' }, pages)).toBeNull();
  });
});

describe('runSummary', () => {
  it('names a site launch row by what it did, not by a record count', () => {
    expect(runSummary({ id: 'q-open', status: 'done', request: {}, progress: {}, launch: 'open' }).sentence)
      .toBe('Opened the site to visitors.');
    expect(runSummary({ id: 'q-close', status: 'done', request: {}, progress: {}, launch: 'coming-soon' }).sentence)
      .toBe('Showed the coming-soon page again.');
  });

  it('names a saved settings row by the settings, not by a record count', () => {
    for (const [config, sentence] of [['theme', 'Saved Branding.'], ['event', 'Saved the event settings.'], ['features', 'Saved Features.']]) {
      expect(runSummary({ id: `q-${config}`, status: 'done', request: {}, progress: {}, config }).sentence).toBe(sentence);
    }
    expect(runSummary({ id: 'q-speakers', status: 'done', request: {}, progress: {}, speakers: true }).sentence).toBe('Updated the public speakers.');
    expect(runSummary({ id: 'q-removed', status: 'done', request: {}, progress: {}, removed: 'cmsUpdates/u1' }).sentence).toBe('Took one record off the site.');
  });

  const request = { cmsContent: ['a', 'b', 'c'], cmsPages: ['home'] };

  it('reads a done run, with any skipped changes', () => {
    expect(runSummary({
      id: 'q1', status: 'done', request,
      progress: { cmsContent: { published: ['a', 'b', 'c'], skipped: [] }, cmsPages: { published: ['home'], skipped: [] } },
    })).toEqual({ id: 'q1', word: 'Done', tone: 'done', sentence: '4 of 4 published.' });
    expect(runSummary({
      id: 'q2', status: 'done', request,
      progress: { cmsContent: { published: ['a', 'b'], skipped: [{ docId: 'c', reason: 'conflict' }] }, cmsPages: { published: ['home'] } },
    }).sentence).toBe('3 of 4 published. 1 skipped.');
  });

  it('reads a running run and a failed one', () => {
    const progress = { cmsContent: { published: ['a'], skipped: [] } };
    expect(runSummary({ id: 'q3', status: 'running', request, progress })).toEqual({
      id: 'q3', word: 'Running', tone: 'info', sentence: '1 of 4 published so far.',
    });
    expect(runSummary({
      id: 'q4', status: 'failed', request, progress, error: 'Boom.', note: 'Marked by hand.',
    })).toEqual({ id: 'q4', word: 'Failed', tone: 'error', sentence: '1 of 4 published before it stopped.' });
    expect(runSummary({ id: 'q5', status: 'failed', request: { cmsContent: ['a'] } }).sentence).toBe(
      '0 of 1 published before it stopped.',
    );
    expect(runSummary({
      id: 'q6', status: 'failed', request,
      progress: { cmsContent: { published: ['a'], skipped: [{ docId: 'b', reason: 'conflict' }] } },
    }).sentence).toBe('1 of 4 published before it stopped. 1 skipped.');
  });

  it('says Unknown for any other status', () => {
    expect(runSummary({ id: 'q6', status: 'complete' })).toEqual({ id: 'q6', word: 'Unknown', tone: 'neutral', sentence: null });
    expect(runSummary({ id: 'q7' }).word).toBe('Unknown');
  });

  it('counts committed draft and published placements in a replacement receipt', () => {
    const mediaReplacement = {
      places: [{ docPath: 'cmsContent/hero' }, { docPath: 'cmsContent_drafts/hero' }, { docPath: 'config/theme' }],
      completed: { 'cmsContent/hero': true },
    };
    expect(runSummary({ id: 'replace', status: 'failed', mediaReplacement }).sentence)
      .toBe('2 of 3 image placements updated before it stopped.');
  });
});

describe('mergeRuns', () => {
  it('keeps each run once, newest request first', () => {
    const at = (ms) => ({ toMillis: () => ms });
    const recent = [
      { id: 'r3', status: 'done', requestedAt: at(3000) },
      { id: 'f1', status: 'failed', requestedAt: at(2000) },
    ];
    const failed = [
      { id: 'f1', status: 'failed', requestedAt: at(2000) },
      { id: 'f0', status: 'failed', requestedAt: new Date(500) },
    ];
    expect(mergeRuns(recent, failed).map((row) => row.id)).toEqual(['r3', 'f1', 'f0']);
    expect(mergeRuns(null, failed).map((row) => row.id)).toEqual(['f1', 'f0']);
    expect(mergeRuns(null, null)).toEqual([]);
  });
});

describe('summarizeAll', () => {
  it.each(['kept', 'retry'])('reports an original file with status %s as unfinished', (status) => {
    const message = 'The original could not be deleted.';
    expect(summarizeAll({ failed: [], deletion: { status, message } })).toEqual({ ok: false, message });
  });

  it('says so when nothing was waiting', () => {
    expect(summarizeAll({ queueId: null, status: 'done', results: {} })).toEqual({
      ok: true, message: 'Nothing was waiting to be published.',
    });
  });

  it('counts every change published', () => {
    expect(summarizeAll({
      results: {
        cmsContent: { published: ['a', 'b'], skipped: [] },
        cmsPages: { published: ['home', 'about', 'faq'], skipped: [] },
      },
    })).toEqual({ ok: true, message: 'Published 5 changes. The public site picks them up live.' });
    expect(summarizeAll({ results: { cmsContent: { published: ['a'], skipped: [] } } }).message).toBe(
      'Published 1 change. The public site picks it up live.',
    );
  });

  it('names a change edited while publishing', () => {
    const verdict = summarizeAll({
      results: {
        cmsContent: { published: ['a'], skipped: [{ docId: 'b', reason: 'conflict' }] },
        cmsPages: { published: ['home'], skipped: [] },
      },
    });
    expect(verdict.ok).toBe(false);
    // The page that went out is reported too: two of the three changes are live.
    expect(verdict.message).toBe(
      'Published 1 of 2 content blocks. Not published: One item was edited while publishing, so its newer draft stayed unpublished. Published 1 page.',
    );
  });

  it('reports every collection that went out in full beside the one that did not, in choice order', () => {
    const verdict = summarizeAll({
      results: {
        cmsSchedule: { published: ['s1', 's2'], skipped: [] },
        cmsContent: { published: [], skipped: [{ docId: 'b', reason: 'no-draft' }] },
        cmsUpdates: { published: [], skipped: [] },
        cmsPages: { published: ['home'], skipped: [] },
      },
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toBe('Nothing was published: One item had nothing new to publish. Published 1 page, 2 sessions.');
  });
});

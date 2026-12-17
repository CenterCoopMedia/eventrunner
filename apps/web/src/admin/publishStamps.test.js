import { expect, it } from 'vitest';
import { reviewedAt, reviewedAtOfGroups, reviewedOrder } from './publishStamps.js';

const at = (ms) => ({ toMillis: () => ms });

it('sends each named draft its updatedAt in milliseconds, and null without one', () => {
  const rows = [
    { id: 'a', live: null, draft: { updatedAt: at(1000) } },
    { id: 'b', live: { revision: 1 }, draft: { updatedAt: new Date(2000) } },
    { id: 'c', live: { revision: 1 }, draft: null },
    { id: 'skipped', live: null, draft: { updatedAt: at(3000) } },
  ];
  expect(reviewedAt('cmsUpdates', ['a', 'b', 'c'], rows)).toEqual({ cmsUpdates: { a: 1000, b: 2000, c: null } });
});

it('takes the Unpublished changes stamps from each non-empty group', () => {
  const groups = [
    { choice: { id: 'cmsContent' }, rows: [{ id: 'x', savedAt: 5 }, { id: 'y', savedAt: null }] },
    { choice: { id: 'cmsPages' }, rows: [] },
  ];
  expect(reviewedAtOfGroups(groups)).toEqual({ cmsContent: { x: 5, y: null } });
});

it('names every live and draft position the Pages list shows, as the server reads them', () => {
  const rows = [
    { id: 'home', live: { order: 0 }, draft: { order: 1 } },
    { id: 'link', live: { url: 'https://example.org' }, draft: null },
    { id: 'new', live: null, draft: { order: 2 } },
  ];
  expect(reviewedOrder(rows)).toEqual({ live: { home: 0, link: null }, drafts: { home: 1, new: 2 } });
});

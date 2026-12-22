import { expect, it } from 'vitest';
import { contentError } from './contentError.js';
import { recordSeen } from './recordSeen.js';

const at = (ms) => ({ toMillis: () => ms });

it('names the shown edit and the published revision, as the server reads them', () => {
  expect(recordSeen({ draft: { updatedAt: at(1000), basedOnRevision: 2 }, live: { revision: 3 } }))
    .toEqual({ edit: '["draft",1000,2]', live: 3 });
  expect(recordSeen({ draft: { draftRevision: 'abc', updatedAt: at(1000) }, live: null })).toEqual({ edit: 'abc', live: null });
  expect(recordSeen({ draft: null, live: { revision: 3 } })).toEqual({ edit: 'live:3', live: 3 });
});

it('sends nothing for a record the screen does not hold, which the server refuses', () => {
  expect(recordSeen(undefined)).toBeUndefined();
  expect(recordSeen(null)).toBeUndefined();
});

it('shows the refusal in the server’s own words on the content screens', () => {
  const message = 'Someone changed this since you opened it, so nothing was changed. “Map” is published now. Check it, then try again.';
  expect(contentError({ status: 409, code: 'stale-confirmation', message }, { fallback: 'Try again.' }).message).toBe(message);
});

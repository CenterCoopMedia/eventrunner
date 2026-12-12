import { describe, expect, it } from 'vitest';
import { STORAGE_ORIGIN, storagePreconnectTags } from '../storagePreconnect.js';

describe('storagePreconnectTags', () => {
  it('opens a no-cors Storage connection for every hosted build, and none for a demo', () => {
    expect(storagePreconnectTags({ bucket: 'client-bucket' }).map((tag) => tag.attrs)).toEqual([{ rel: 'preconnect', href: STORAGE_ORIGIN }]);
    expect(storagePreconnectTags({ bucket: 'client-bucket', demo: true })).toEqual([]);
    expect(storagePreconnectTags({ bucket: ' ' })).toEqual([]);
    expect(storagePreconnectTags({})).toEqual([]);
  });
});

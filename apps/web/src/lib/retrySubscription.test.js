import { describe, expect, it, vi } from 'vitest';
import { skipEmptyCache } from './retrySubscription.js';

// The collection readers are covered in contentSource.test.js. This pins the
// document shape the config readers use (#1878).
describe('skipEmptyCache on a document', () => {
  const missing = (fromCache) => ({ exists: () => false, metadata: { fromCache } });

  it('drops a missing document from the cache and passes one the server confirms', () => {
    const onNext = vi.fn();
    const next = skipEmptyCache(onNext);

    next(missing(true));
    expect(onNext).not.toHaveBeenCalled();

    next(missing(false));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('passes a cached document that exists', () => {
    const onNext = vi.fn();
    const snapshot = { exists: () => true, metadata: { fromCache: true } };
    skipEmptyCache(onNext)(snapshot);
    expect(onNext).toHaveBeenCalledWith(snapshot);
  });
});

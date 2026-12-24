import { describe, expect, it, vi } from 'vitest';
import { afterServerConfirms, skipEmptyCache } from './retrySubscription.js';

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

  it('says that the server cannot be reached, and only then', () => {
    const onUnanswered = vi.fn();
    const next = skipEmptyCache(vi.fn(), onUnanswered);
    next(missing(false));
    next({ exists: () => true, metadata: { fromCache: true } });
    expect(onUnanswered).not.toHaveBeenCalled();
    next(missing(true));
    expect(onUnanswered).toHaveBeenCalledTimes(1);
  });

  it('never gives cached rows to a list that waits for the server', () => {
    const onNext = vi.fn();
    const onUnanswered = vi.fn();
    const next = afterServerConfirms(onNext, onUnanswered);
    next({ docs: [{ id: 'a' }], metadata: { fromCache: true } });
    expect(onUnanswered).not.toHaveBeenCalled();
    next({ docs: [], metadata: { fromCache: true } });
    expect(onUnanswered).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();
  });

  it('passes a cached document that exists', () => {
    const onNext = vi.fn();
    const snapshot = { exists: () => true, metadata: { fromCache: true } };
    skipEmptyCache(onNext)(snapshot);
    expect(onNext).toHaveBeenCalledWith(snapshot);
  });
});

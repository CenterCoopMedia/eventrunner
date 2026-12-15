import { beforeEach, describe, expect, it, vi } from 'vitest';

const listeners = [];
vi.mock('../firebase.js', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  doc: (db, ...path) => path.join('/'),
  getDoc: vi.fn(),
  onSnapshot: (ref, options, next) => {
    listeners.push({ ref, options, next });
    return () => {};
  },
}));

const { subscribeRegistrationForm } = await import('./registrationFormSource.js');

const snapshot = (data, fromCache) => ({
  exists: () => data !== null,
  data: () => data,
  metadata: { fromCache },
});

beforeEach(() => { listeners.length = 0; });

describe('subscribeRegistrationForm, issue 2058', () => {
  it('waits on a form missing only from the cache, and asks nothing once the server says it is missing', () => {
    const onNext = vi.fn();
    subscribeRegistrationForm(onNext);
    const [{ ref, options, next }] = listeners;
    expect(ref).toBe('config/registration_form');
    // Metadata changes, so a server answer that only confirms the cache still arrives.
    expect(options).toEqual({ includeMetadataChanges: true });

    next(snapshot(null, true));
    expect(onNext).not.toHaveBeenCalled();

    next(snapshot(null, false));
    expect(onNext).toHaveBeenCalledWith(null);
  });

  it('passes a cached form that exists', () => {
    const onNext = vi.fn();
    const form = { revision: 3, custom: [] };
    subscribeRegistrationForm(onNext);
    listeners[0].next(snapshot(form, true));
    expect(onNext).toHaveBeenCalledWith(form);
  });
});

// Representatives and their pending edits: each store keeps its own failure (useOrganizationRepresentatives.js).
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const listeners = new Map();
vi.mock('./adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    listeners.set(name, { onNext, onError });
    return () => {};
  },
}));

const { useOrganizationRepresentatives } = await import('./useOrganizationRepresentatives.js');
const { noteAdminWrite, readStamp } = await import('./adminWriteClock.js');

const SERVER = { fromCache: false, hasPendingWrites: false };

describe('the representatives stores', () => {
  it('keeps one store failed, and its rows behind, until that store comes from the server', () => {
    const { result } = renderHook(() => useOrganizationRepresentatives());
    act(() => {
      listeners.get('organization_representatives').onNext([], SERVER);
      listeners.get('organization_edit_requests').onNext([], SERVER);
    });
    act(() => { noteAdminWrite(); });
    act(() => listeners.get('organization_edit_requests').onError(new Error('down')));
    // The other store's delivery clears neither the failure nor the catch-up.
    act(() => listeners.get('organization_representatives').onNext([], SERVER));
    expect(result.current.error).toBeInstanceOf(Error);
    const behind = result.current.lastServerRead;
    expect(behind).toBeLessThan(readStamp());
    act(() => listeners.get('organization_edit_requests').onNext([], SERVER));
    expect(result.current.error).toBeNull();
    expect(result.current.lastServerRead).toBeGreaterThan(behind);
  });

  it('shows a person once while the server moves their waiting address to their account', () => {
    const { result } = renderHook(() => useOrganizationRepresentatives());
    const row = { email: 'ana@example.test', organizationId: 'desk' };
    const waiting = { id: 'waiting-1', waiting: true, ...row };
    const own = { id: 'uid-1', uid: 'uid-1', ...row };
    const deliver = (docs, fromCache) => act(() => listeners.get('organization_representatives').onNext(docs, { fromCache, hasPendingWrites: false }));
    const shown = () => result.current.grantsFor('desk').map(({ id }) => id);
    deliver([waiting], true);
    expect(shown()).toEqual(['waiting-1']);
    deliver([waiting], false);
    deliver([own, waiting], true);
    expect(shown()).toEqual(['waiting-1']);
    deliver([own], false);
    expect(shown()).toEqual(['uid-1']);
  });
});

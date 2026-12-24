// useMyBookmarks — a listener error must not leave `loading` stuck true
// forever (issue #16 follow-up). No Firebase, no network;
// mocks lib/bookmarksSource.js directly and drives its callbacks.
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import AuthContext from '../contexts/AuthContext.jsx';
import ProfileContext from '../contexts/ProfileContext.jsx';
import { accountHash, chooseKeptSchedule, getKeptSchedule } from '../lib/keptSchedule.js';
import { rememberSignedIn } from '../lib/signedInHint.js';
import { useMyBookmarks } from './useMyBookmarks.js';

let capturedOnNext;
let capturedOnError;
const subscribeMyBookmarksMock = vi.fn((_uid, onNext, onError) => {
  capturedOnNext = onNext;
  capturedOnError = onError;
  return () => {};
});
vi.mock('../lib/bookmarksSource.js', () => ({
  subscribeMyBookmarks: (...args) => subscribeMyBookmarksMock(...args),
}));

const ATTENDEE = { attendeeAccess: true, profileReady: true };

function wrapper({ children, user = { uid: 'u1' }, profile = ATTENDEE }) {
  return (
    <AuthContext.Provider value={{ user }}>
      <ProfileContext.Provider value={profile}>{children}</ProfileContext.Provider>
    </AuthContext.Provider>
  );
}

describe('useMyBookmarks', () => {
  it('starts loading for a signed-in user and clears on the first snapshot', () => {
    const { result } = renderHook(() => useMyBookmarks(), { wrapper });
    expect(result.current.loading).toBe(true);
    act(() => capturedOnNext(new Set(['s1'])));
    expect(result.current.loading).toBe(false);
    expect(result.current.bookmarkedIds).toEqual(new Set(['s1']));
  });

  it('clears `loading` on a listener error too, without inventing bookmark data', () => {
    const { result } = renderHook(() => useMyBookmarks(), { wrapper });
    expect(result.current.loading).toBe(true);
    act(() => capturedOnError(new Error('permission denied')));
    expect(result.current.loading).toBe(false);
    expect(result.current.unread).toBe(true);
    // Fail soft: bookmarkedIds is untouched (still the initial empty set),
    // not fabricated from the error.
    expect(result.current.bookmarkedIds).toEqual(new Set());
  });

  it('does not resurrect loading once a later error arrives after a successful snapshot', () => {
    const { result } = renderHook(() => useMyBookmarks(), { wrapper });
    act(() => capturedOnNext(new Set(['s1'])));
    expect(result.current.loading).toBe(false);
    act(() => capturedOnError(new Error('stream error')));
    expect(result.current.loading).toBe(false);
    expect(result.current.unread).toBe(false);
    expect(result.current.bookmarkedIds).toEqual(new Set(['s1']));
  });

  it('clears bookmark ids when the signed-in account changes', () => {
    let user = { uid: 'u1' };
    function accountWrapper({ children }) {
      return wrapper({ children, user });
    }
    const { result, rerender } = renderHook(() => useMyBookmarks(), { wrapper: accountWrapper });
    act(() => capturedOnNext(new Set(['s1'])));
    expect(result.current.bookmarkedIds).toEqual(new Set(['s1']));

    const previousOnNext = capturedOnNext;
    user = { uid: 'u2' };
    rerender();
    expect(result.current.loading).toBe(true);
    expect(result.current.bookmarkedIds).toEqual(new Set());

    act(() => previousOnNext(new Set(['s1'])));
    expect(result.current.bookmarkedIds).toEqual(new Set());

    act(() => capturedOnError(new Error('permission denied')));
    expect(result.current.loading).toBe(false);
    expect(result.current.bookmarkedIds).toEqual(new Set());

    act(() => capturedOnNext(new Set(['s2'])));
    expect(result.current.loading).toBe(false);
    expect(result.current.bookmarkedIds).toEqual(new Set(['s2']));

    user = null;
    rerender();
    expect(result.current.loading).toBe(false);
    expect(result.current.bookmarkedIds).toEqual(new Set());
  });

  it('keeps the answers of the server on this device after a yes, and only with attendee access', () => {
    localStorage.clear();
    rememberSignedIn(true);
    let profile = ATTENDEE;
    const { rerender } = renderHook(() => useMyBookmarks(), { wrapper: ({ children }) => wrapper({ children, profile }) });
    act(() => capturedOnNext(new Set(['s1']), true));
    expect(getKeptSchedule()).toBeNull();

    act(() => chooseKeptSchedule(accountHash('u1'), true));
    expect(getKeptSchedule().list.ids).toEqual(['s1']);
    act(() => capturedOnNext(new Set(['s1', 's2']), false));
    expect(getKeptSchedule().list.ids).toEqual(['s1']);
    act(() => capturedOnNext(new Set(['s1', 's2']), true));
    expect(getKeptSchedule().list.ids).toEqual(['s1', 's2']);

    profile = { attendeeAccess: false, profileReady: true };
    rerender();
    act(() => capturedOnNext(new Set(['s3']), true));
    expect(getKeptSchedule().list.ids).toEqual(['s1', 's2']);
    localStorage.clear();
  });
});

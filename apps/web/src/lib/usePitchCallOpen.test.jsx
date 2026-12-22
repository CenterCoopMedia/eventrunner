import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const deployed = vi.hoisted(() => ({ pitchCall: null }));
const live = vi.hoisted(() => ({ next: null, fail: null }));

vi.mock('@generated/eventConfig.js', () => ({
  get pitchCall() { return deployed.pitchCall; },
}));
vi.mock('./demoMode.js', () => ({ IS_DEMO: false }));
vi.mock('./pitchSource.js', () => ({
  subscribePitchCall: (onNext, onError) => { live.next = onNext; live.fail = onError; return () => {}; },
}));

const { usePitchCallOpen } = await import('./usePitchCallOpen.js');

describe('usePitchCallOpen', () => {
  beforeEach(() => {
    deployed.pitchCall = null;
    live.next = null;
    live.fail = null;
  });

  it('draws the deployed open call on the first render, before the listener answers', () => {
    deployed.pitchCall = { enabled: true, closesAt: null };
    const { result } = renderHook(() => usePitchCallOpen());
    expect(result.current).toBe(true);
  });

  it('lets the live call close a call that was open at the deploy', () => {
    deployed.pitchCall = { enabled: true, closesAt: null };
    const { result } = renderHook(() => usePitchCallOpen());
    act(() => live.next({ enabled: false }));
    expect(result.current).toBe(false);
  });

  it('opens a call published after the deploy when the listener answers', () => {
    deployed.pitchCall = { enabled: false, closesAt: null };
    const { result } = renderHook(() => usePitchCallOpen());
    expect(result.current).toBe(false);
    act(() => live.next({ enabled: true, closesAt: null }));
    expect(result.current).toBe(true);
  });

  it('closes on a read error, as before', () => {
    deployed.pitchCall = { enabled: true, closesAt: null };
    const { result } = renderHook(() => usePitchCallOpen());
    act(() => live.fail(new Error('denied')));
    expect(result.current).toBe(false);
  });

  it('reads a deployed deadline that has passed as closed', () => {
    deployed.pitchCall = { enabled: true, closesAt: '2000-01-01T00:00:00.000Z' };
    const { result } = renderHook(() => usePitchCallOpen());
    expect(result.current).toBe(false);
  });

  describe('with a call the server put in the page', () => {
    const serve = (content) => {
      const meta = document.createElement('meta');
      meta.name = 'eventrunner-pitch-call';
      meta.content = content;
      document.head.append(meta);
    };
    afterEach(() => document.head.querySelector('meta[name="eventrunner-pitch-call"]')?.remove());

    it('never draws the action of a call closed since the build', () => {
      deployed.pitchCall = { enabled: true, closesAt: null };
      serve('{"enabled":false,"closesAt":null}');
      const { result } = renderHook(() => usePitchCallOpen());
      expect(result.current).toBe(false);
    });

    it('draws the action of a call opened since the build on the first render', () => {
      deployed.pitchCall = { enabled: false, closesAt: null };
      serve('{"enabled":true,"closesAt":null}');
      const { result } = renderHook(() => usePitchCallOpen());
      expect(result.current).toBe(true);
    });

    it('keeps the built-in call when the served one cannot be read', () => {
      deployed.pitchCall = { enabled: true, closesAt: null };
      serve('{');
      const { result } = renderHook(() => usePitchCallOpen());
      expect(result.current).toBe(true);
    });
  });
});

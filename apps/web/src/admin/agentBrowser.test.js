import { describe, expect, it } from 'vitest';
import { AGENT_EDIT_FLAG, claimsOnOpen } from './agentBrowser.js';

const blocked = { getItem: () => { throw new DOMException('blocked', 'SecurityError'); } };

describe('claimsOnOpen', () => {
  it('claims for a person, for the emulator suite and for a flagged agent, and survives blocked storage', () => {
    expect(claimsOnOpen({ automated: false, emulators: false, storage: blocked })).toBe(true);
    expect(claimsOnOpen({ automated: true, emulators: true, storage: blocked })).toBe(true);
    expect(claimsOnOpen({ automated: true, emulators: false, storage: blocked })).toBe(false);
    expect(claimsOnOpen({ automated: true, emulators: false, storage: { getItem: (key) => (key === AGENT_EDIT_FLAG ? '1' : null) } })).toBe(true);
    expect(claimsOnOpen({ automated: true, emulators: false, storage: null })).toBe(false);
  });
});

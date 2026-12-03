// How old rows merged from several listeners are, for the catch-up warning (useRevisionPair.js).
import { describe, expect, it } from 'vitest';
import { combinedServerRead } from './useRevisionPair.js';

describe('the server read merged rows are as old as', () => {
  it('is the oldest read among stale listeners, and the latest read when none is stale', () => {
    const down = true;
    expect(combinedServerRead([[3, false], [7, down]])).toBe(7);
    expect(combinedServerRead([[3, down], [7, down]])).toBe(3);
    expect(combinedServerRead([[3, false], [7, false]])).toBe(7);
    expect(combinedServerRead([[undefined, false], [undefined, false]])).toBeUndefined();
  });

  it('moves on when the stale listener comes from the server again, even if the other never sends again', () => {
    const down = true;
    // Drafts failed after a move; live had nothing new to send.
    expect(combinedServerRead([[3, false], [5, down]])).toBe(5);
    // Drafts reattached and came from the server at 9.
    expect(combinedServerRead([[3, false], [9, false]])).toBe(9);
  });
});

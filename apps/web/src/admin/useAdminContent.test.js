// How old the merged content rows are, for the catch-up warning (useAdminContent.js).
import { describe, expect, it } from 'vitest';
import { combinedServerRead } from './useAdminContent.js';

describe('the server read the merged content rows are as old as', () => {
  it('is the oldest read among failed listeners, and the latest read when none failed', () => {
    const down = new Error('down');
    expect(combinedServerRead([[3, null], [7, down]])).toBe(7);
    expect(combinedServerRead([[3, down], [7, down]])).toBe(3);
    expect(combinedServerRead([[3, null], [7, null]])).toBe(7);
    expect(combinedServerRead([[undefined, null], [undefined, null]])).toBeUndefined();
  });

  it('moves on when the failed listener recovers, even if the other never sends again', () => {
    const down = new Error('down');
    // Drafts failed after a move; live had nothing new to send.
    expect(combinedServerRead([[3, null], [5, down]])).toBe(5);
    // Drafts reattached and came from the server at 9.
    expect(combinedServerRead([[3, null], [9, null]])).toBe(9);
  });
});

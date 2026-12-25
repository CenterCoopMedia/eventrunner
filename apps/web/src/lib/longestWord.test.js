import { describe, expect, it } from 'vitest';
import { longestWord } from './longestWord.js';

describe('longestWord', () => {
  it.each([
    ['Budget day', 6],
    ['Hojas de cálculo internacionalizadas', 19],
    ['A follow-the-money workshop', 8],
    ['', 1],
    [undefined, 1],
  ])('%s: %i', (title, length) => {
    expect(longestWord(title)).toBe(length);
  });
});

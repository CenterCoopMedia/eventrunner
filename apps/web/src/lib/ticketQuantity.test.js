import { describe, expect, it } from 'vitest';
import { mostOfType, pressedQuantity } from './ticketQuantity.js';

const type = (id, patch = {}) => ({ id, available: true, minPerOrder: 1, maxPerOrder: 10, remaining: 10, ...patch });

describe('ticket quantity presses', () => {
  it('starts at the minimum and clears below it', () => {
    const pair = type('pair', { minPerOrder: 2 });
    const catalog = { maxPerOrder: 6, ticketTypes: [pair] };
    expect(pressedQuantity(pair, {}, catalog, 1)).toBe(2);
    expect(pressedQuantity(pair, { pair: 2 }, catalog, -1)).toBe(0);
    expect(pressedQuantity(pair, {}, catalog, -1)).toBe(0);
  });

  it.each([
    ['the type limit', { maxPerOrder: 3 }, {}, 3],
    ['the tickets left', { remaining: 2 }, {}, 2],
    ['the order limit with other tickets', {}, { other: 4 }, 2],
    ['a minimum that no longer fits', { minPerOrder: 3 }, { other: 4 }, 0],
    ['a type that is not on sale', { available: false }, {}, 0],
  ])('stops at %s', (_name, patch, quantities, most) => {
    const chosen = type('chosen', patch);
    const catalog = { maxPerOrder: 6, ticketTypes: [chosen, type('other')] };
    expect(mostOfType(chosen, quantities, catalog)).toBe(most);
    expect(pressedQuantity(chosen, { ...quantities, chosen: most }, catalog, 1)).toBe(most);
  });

  it('steps down to what is left after others bought tickets', () => {
    const chosen = type('chosen', { remaining: 2 });
    expect(pressedQuantity(chosen, { chosen: 5 }, { maxPerOrder: 6, ticketTypes: [chosen] }, -1)).toBe(2);
  });
});

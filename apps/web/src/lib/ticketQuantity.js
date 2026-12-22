// How many tickets of one type a buyer may choose, for the plus and minus
// buttons. Checkout checks every limit again before it holds a seat.

/** The most tickets one order may hold. */
export function orderLimit(catalog) {
  return Math.min(catalog?.maxPerOrder || 20, 20);
}

/** The most of one type this order can hold beside its other tickets. 0 when its minimum no longer fits. */
export function mostOfType(type, quantities, catalog) {
  if (!type.available) return 0;
  const others = catalog.ticketTypes.reduce((sum, other) => sum + (other.id === type.id ? 0 : quantities[other.id] || 0), 0);
  const most = Math.min(type.maxPerOrder || 20, orderLimit(catalog) - others, Number.isInteger(type.remaining) ? type.remaining : 20);
  return most >= (type.minPerOrder || 1) ? most : 0;
}

/**
 * The quantity after one press. The first press adds the type's minimum, and
 * a press below the minimum clears it. A press past a limit changes nothing.
 */
export function pressedQuantity(type, quantities, catalog, step) {
  const quantity = quantities[type.id] || 0;
  const least = type.minPerOrder || 1;
  const most = mostOfType(type, quantities, catalog);
  if (step > 0) return quantity < most ? Math.max(least, quantity + 1) : quantity;
  return quantity <= least ? 0 : Math.min(quantity - 1, most);
}

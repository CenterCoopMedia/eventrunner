// The overview's figure primitives (issues #179 to #181), shared by the page
// and its panels so every number on the overview is set the same way.

/** One word or the other, by count: "1 account", "2 accounts". */
export function plural(count, one, many) {
  return count === 1 ? one : many;
}

/**
 * A number from the getEventStats response, bold and tabular in the
 * interface face (a count is language, not a code), printed exactly as it
 * came. Missing reads as 0, and 0 is always printed: a figure is never left
 * out because it is zero.
 *
 * `pending` draws a still bar of the same height in the figure's place
 * while the first answer is on its way, so the panels hold their size from
 * the first frame. The bar is not text: copy, find in page and a screen
 * reader skip it, and the page's status line says what is loading.
 */
export function Figure({ value, pending = false }) {
  if (pending) return <span aria-hidden="true" className="admin-figure-pending" />;
  return <span className="admin-figure font-bold tabular-nums">{String(value ?? 0)}</span>;
}

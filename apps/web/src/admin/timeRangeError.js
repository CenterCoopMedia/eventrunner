/** Check a pair of parsed instants or values on the same local clock. */
export function timeRangeError(start, end) {
  if (start == null || end == null || start === '' || end === '') return undefined;
  return end <= start ? 'The end must be after the start.' : undefined;
}

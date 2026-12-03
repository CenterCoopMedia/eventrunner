/** "A, B and C" from a list of labels; one label stands alone. */
export function listWords(labels) {
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}

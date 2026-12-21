// The event's tracks. The schedule's loading frame reads this module, so it is
// in every page's first download (components/PageShape.jsx). What only the
// loaded schedule needs belongs in lib/scheduleGrid.js.

/**
 * The event's lines, in the order the grid draws them.
 *
 * `config/event` is runtime data a live write can replace with anything, so
 * every entry is type checked. A letter is normalized to upper case once,
 * here, and matched against `session.track` the same way — that is the one
 * place the two halves of the join have to agree. A line with no name is
 * still a line: "Line B" is the plainest name the story allows, and a mark
 * without a word beside it is a puzzle rather than a sign (§4.6).
 *
 * @param {object|null} eventConfig
 * @returns {Array<{ letter: string, name: string }>}
 */
export function resolveTracks(eventConfig) {
  const stored = Array.isArray(eventConfig?.tracks) ? eventConfig.tracks : [];
  const seen = new Set();
  const tracks = [];
  for (const track of stored) {
    const letter =
      typeof track?.letter === 'string' ? track.letter.trim().toUpperCase() : '';
    if (!letter || seen.has(letter)) continue;
    seen.add(letter);
    const name = typeof track?.name === 'string' && track.name.trim() ? track.name.trim() : '';
    tracks.push({ letter, name: name || `Line ${letter}` });
  }
  return tracks;
}

// The committed speakers snapshot stays out of the initial chunk: only
// routes that show speakers render them, and those routes load it beside
// their page chunk (routes.jsx), so it is present when they first render.

let speakers = null;
let pending = null;
const listeners = new Set();

/**
 * The public record routeMeta serves in a directly opened speaker page's
 * HTML (#1907), or null. It is read from Firestore on each request, so it is
 * never older than the snapshot, which is as old as the last deploy. Builds
 * without routeMeta, such as the demo, serve none.
 *
 * @param {string} [slug] only this speaker's record
 */
export function readServedSpeaker(slug) {
  try {
    const served = JSON.parse(globalThis.document?.getElementById('speaker-outline')?.textContent || 'null');
    return served?.slug && (slug === undefined || served.slug === slug) ? served : null;
  } catch {
    return null;
  }
}

// The served record's fields replace the snapshot's for that speaker, so a
// name or credit edited since the deploy does not show its old text until
// the live speakers answer (#1907). Matched by id, not slug: a slug freed by
// a rename or delete can belong to another speaker by now.
function withServedSpeaker(list) {
  const served = readServedSpeaker();
  return served?.id ? list.map((speaker) => (speaker.id === served.id ? { ...speaker, ...served } : speaker)) : list;
}

/** @returns {Promise<void>} resolves once the snapshot is available */
export function loadSpeakerSnapshot() {
  pending ??= import('@generated/speakersData.js').then((module) => {
    speakers = withServedSpeaker(module.speakers);
    for (const listener of listeners) listener();
  }, (error) => {
    // A later navigation tries again; the route shows the chunk failure.
    pending = null;
    throw error;
  });
  return pending;
}

/** @returns {object[]|null} the snapshot, or null before it loads */
export function readSpeakerSnapshot() {
  return speakers;
}

export function subscribeSpeakerSnapshot(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

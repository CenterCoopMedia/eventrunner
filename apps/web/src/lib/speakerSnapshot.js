// The committed speakers snapshot stays out of the initial chunk: only
// routes that show speakers render them, and those routes load it beside
// their page chunk (routes.jsx), so it is present when they first render.

let speakers = null;
let pending = null;
const listeners = new Set();

/** @returns {Promise<void>} resolves once the snapshot is available */
export function loadSpeakerSnapshot() {
  pending ??= import('@generated/speakersData.js').then((module) => {
    speakers = module.speakers;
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

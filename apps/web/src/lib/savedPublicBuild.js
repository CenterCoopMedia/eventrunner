export function readSavedPublicBuild() {
  const marker = globalThis.document?.querySelector('meta[name="eventrunner-saved-build"]');
  if (!marker) return null;
  const [id, savedAt, generatedAt] = marker.content.split('|');
  return { id, savedAt, generatedAt };
}

export const LIVE_RELOAD_PARAM = 'eventrunner-live';

export function reloadPublicPageFromNetwork() {
  const url = new URL(globalThis.location.href);
  url.searchParams.set(LIVE_RELOAD_PARAM, '1');
  // Replacing a URL with a fragment by the same URL only scrolls.
  if (url.href === globalThis.location.href) globalThis.location.reload();
  else globalThis.location.replace(url);
}

/** Each dataset's last server read; lib/stalePublicReads.js judges its age. */
export const confirmations = new Map();

export function recordPublicRead(dataset, status) {
  if (!readSavedPublicBuild()) return;
  if (status === 'server') confirmations.set(dataset, { at: Date.now(), current: true });
  else if (status === 'cache') confirmations.delete(dataset);
  else if (status === 'interrupted' && confirmations.has(dataset)) {
    confirmations.set(dataset, { ...confirmations.get(dataset), current: false });
  }
}

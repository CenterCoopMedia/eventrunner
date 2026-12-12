export const STORAGE_ORIGIN = 'https://firebasestorage.googleapis.com';

/**
 * A preconnect to the Storage origin for a hosted build (#626). The hero,
 * the header logo or mark, and a logo in the hero load from Storage, and
 * those requests start only after the app's script has run, so the
 * connection can be open by then. Which of them a page draws can change after
 * the build (the live content and theme overlays), so the build does not
 * guess: a build with a bucket gets the hint, a demo build has no bucket.
 * Images are no-cors requests, so the hint carries no crossorigin.
 *
 * @param {{ bucket?: string, demo?: boolean }} build
 */
export function storagePreconnectTags({ bucket, demo = false }) {
  if (demo || !bucket?.trim()) return [];
  return [{ tag: 'link', injectTo: 'head-prepend', attrs: { rel: 'preconnect', href: STORAGE_ORIGIN } }];
}

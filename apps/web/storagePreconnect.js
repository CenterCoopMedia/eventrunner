import { resolveHeaderLogo } from 'shared/themeAppearance';
import { isMediaLibraryPath, storageObjectPath } from 'shared/venueFields';

export const STORAGE_ORIGIN = 'https://firebasestorage.googleapis.com';

/**
 * A preconnect to the Storage origin, for a build whose first screen draws a
 * Storage image: the uploaded header logo, or a media-library hero (#626).
 * Those requests start only after the app's script has run, so the connection
 * can be open by then. A build without them would open a connection it never
 * uses. Images are no-cors requests, so the hint carries no crossorigin.
 *
 * @param {{ siteContent?: object, theme?: object, bucket?: string }} snapshot
 */
export function storagePreconnectTags({ siteContent, theme, bucket }) {
  if (!bucket?.trim()) return [];
  // An uploaded logo is `branding/{assetId}/{name}`; a flat path ships in the bundle.
  const uploadedLogo = storageObjectPath(theme?.logos?.primary)?.split('/').length > 2
    && resolveHeaderLogo(theme, true) !== 'name';
  const libraryHero = Object.values(siteContent || {}).some((block) => block?.section === 'hero'
    && block.blockType === 'image' && isMediaLibraryPath(storageObjectPath(block.url)));
  return uploadedLogo || libraryHero
    ? [{ tag: 'link', injectTo: 'head-prepend', attrs: { rel: 'preconnect', href: STORAGE_ORIGIN } }]
    : [];
}

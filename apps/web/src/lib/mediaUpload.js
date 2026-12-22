// Upload checks for profile photos, speaker photos and the media library.
// Only the upload forms import this module, so it stays out of the public
// first paint. Showing media is lib/mediaSource.js; the server is the
// boundary for every upload (see the header there).
import { DEFAULT_AVATAR_PREFIX } from './mediaSource.js';

/** Mirrors functions/src/users/photos.cjs input limits. */
export const PROFILE_PHOTO_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);
export const PROFILE_PHOTO_MAX_BYTES = 2 * 1024 * 1024;

/** Mirrors functions/src/media/upload.cjs FOLDERS — keep in step. */
export const MEDIA_FOLDERS = Object.freeze({
  'cms-images': Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  branding: Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']),
});
export const MEDIA_MAX_BYTES = 5 * 1024 * 1024;

/** `image/png` → `PNG`, for an accept hint a person can read. */
export function typeLabel(contentType) {
  return String(contentType).replace(/^image\//, '').replace('+xml', '').toUpperCase();
}

/** The neutral defaults, in the order the picker offers them. */
export const DEFAULT_AVATARS = Object.freeze(
  ['avatar-01', 'avatar-02', 'avatar-03', 'avatar-04', 'avatar-05', 'avatar-06'].map((name) => ({
    path: `${DEFAULT_AVATAR_PREFIX}${name}.svg`,
    label: `Default avatar ${name.slice(-2)}`,
  })),
);

/** A size a person can read: `840 KB`, `1.4 MB`. */
export function formatBytes(size) {
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Client-side pre-check for one upload. Never the boundary — the rules and
 * the endpoint are — but a person choosing a 12 MB TIFF deserves to hear
 * why before a slow upload fails.
 *
 * `exclusive` matches the bound on the OTHER side of the wire, so the
 * pre-check and the enforcement agree on the edge case. storage.rules says
 * `request.resource.size < 2 * 1024 * 1024` for profile photos — strictly
 * less — so a file of exactly the cap is refused there and must be refused
 * here too, or the upload fails after the bytes have been sent. The media
 * endpoint's own cap is inclusive (`size > MAX_UPLOAD_BYTES` rejects), so
 * that path passes `exclusive: false`.
 *
 * @param {File} file
 * @param {{ types: readonly string[], maxBytes: number, exclusive?: boolean }} limits
 * @param {(english: string, spanish: string) => string} [limits.text] English by default
 * @returns {string|null} an error message, or null when the file is fine
 */
export function checkFile(file, { types, maxBytes, exclusive = false, text = (english) => english }) {
  if (!file) return text('Choose a file to upload.', 'Elige un archivo para subir.');
  if (!types.includes(file.type)) {
    const accepted = types.map(typeLabel).join(', ');
    return text(
      `That file is a ${file.type || 'unknown type'}. Use ${accepted}.`,
      `Ese archivo es de tipo ${file.type || 'desconocido'}. Usa ${accepted}.`,
    );
  }
  const tooBig = exclusive ? file.size >= maxBytes : file.size > maxBytes;
  if (tooBig) {
    return text(
      `That file is ${formatBytes(file.size)}. The limit is ${exclusive ? 'under ' : ''}${formatBytes(maxBytes)}.`,
      `Ese archivo pesa ${formatBytes(file.size)}. ${exclusive ? 'Debe pesar menos de' : 'El límite es de'} ${formatBytes(maxBytes)}.`,
    );
  }
  return null;
}

/**
 * Read a File as base64 with no data: prefix (the endpoint accepts either;
 * sending the bare payload keeps the request smaller).
 *
 * @param {File} file
 * @returns {Promise<string>}
 */
export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}

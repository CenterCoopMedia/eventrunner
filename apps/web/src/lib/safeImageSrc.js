// An image address an admin can type reaches an <img src>. Only web, local
// file and page-relative addresses may: any other scheme draws no image.
// Quotes and angle brackets are percent-encoded, which a browser does to them
// in a URL anyway, so the address can never close the attribute it sits in.
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'blob:']);

/**
 * The address when it is safe to draw, with <>"' percent-encoded, or null.
 *
 * @param {unknown} src
 * @returns {string|null}
 */
export function safeImageSrc(src) {
  if (typeof src !== 'string' || src.trim() === '') return null;
  let url;
  try {
    url = new URL(src, globalThis.location?.href ?? 'http://localhost/');
  } catch {
    return null;
  }
  if (!SAFE_PROTOCOLS.has(url.protocol)) return null;
  return src.replace(/[<>"']/g, (mark) => `%${mark.charCodeAt(0).toString(16).toUpperCase()}`);
}

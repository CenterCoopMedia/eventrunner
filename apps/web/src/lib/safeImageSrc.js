// An image address an admin can type reaches an <img src>. Only web, local
// file and page-relative addresses may: any other scheme draws no image.
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'blob:']);

/**
 * The address when it is safe to draw, or null.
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
  return SAFE_PROTOCOLS.has(url.protocol) ? src : null;
}

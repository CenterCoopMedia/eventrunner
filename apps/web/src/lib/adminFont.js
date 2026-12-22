// How long the admin's code, once loaded, waits for its text font.
export const FONT_WAIT_MS = 1000;

/**
 * Load the admin's text font beside its code, so the first text is drawn in
 * the font it keeps (#2282). A browser asks for a font only when some text
 * uses it, which is one round trip after that text is on the screen: lines
 * then wrap again and the page moves. The local stand-in in the font stack
 * keeps that small when the font takes longer than the wait, or fails.
 *
 * @template T
 * @param {Promise<T>} code
 * @returns {Promise<T>}
 */
export async function withAdminFont(code) {
  const font = loadAdminFont();
  const loaded = await code;
  let timer;
  await Promise.race([font, new Promise((resolve) => { timer = setTimeout(resolve, FONT_WAIT_MS); })]);
  clearTimeout(timer);
  return loaded;
}

async function loadAdminFont() {
  try {
    const stack = getComputedStyle(document.documentElement).getPropertyValue('--admin-font-ui');
    await document.fonts.load(`16px ${stack}`);
  } catch {
    // The stand-in draws the text; a font never stops the admin.
  }
}

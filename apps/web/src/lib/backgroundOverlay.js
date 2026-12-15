// The least opacity of the surface-colored layer over a background image
// at which the text on it still reads at AA: the coming-soon page's
// background layout and the home hero's full-image layout. Loaded only
// when a page draws one (lib/useOverlayOpacity.js), so the public first
// load does not carry it.

// WCAG AA for body text, with a little room for the browser's rounding.
const TEXT_CONTRAST = 4.6;
// The text colors drawn over the image, links included.
const TEXT_TOKENS = ['--color-text-primary-rgb', '--color-text-secondary-rgb', '--color-accent-rgb', '--color-accent-strong-rgb'];

function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map((channel) => {
    const c = Math.max(0, Math.min(255, channel)) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function blend(over, under, alpha) {
  return over.map((channel, i) => channel * alpha + under[i] * (1 - alpha));
}

/**
 * The least layer opacity at which every text color reads at AA over any
 * image. Any pixel blends to a luminance between a black and a white pixel,
 * so text outside that range that clears its nearer end clears every image.
 *
 * @param {number[]} surface [r, g, b] the layer's color
 * @param {number[][]} texts [r, g, b] of each text color drawn on it
 * @returns {number} 0 to 1
 */
export function minimumBackgroundOverlay(surface, texts) {
  const passes = (alpha) => {
    const darkest = relativeLuminance(blend(surface, [0, 0, 0], alpha));
    const lightest = relativeLuminance(blend(surface, [255, 255, 255], alpha));
    return texts.every((textColor) => {
      const own = relativeLuminance(textColor);
      if (own >= darkest && own <= lightest) return false;
      const nearest = own < darkest ? darkest : lightest;
      return (Math.max(own, nearest) + 0.05) / (Math.min(own, nearest) + 0.05) >= TEXT_CONTRAST;
    });
  };
  if (!passes(1)) return 1;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i += 1) {
    const mid = (low + high) / 2;
    if (passes(mid)) high = mid;
    else low = mid;
  }
  return Math.ceil(high * 100) / 100;
}

function tokenRgb(style, name) {
  const parts = style.getPropertyValue(name).trim().split(/[\s,/]+/).map(Number);
  return parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n)) ? parts.slice(0, 3) : null;
}

/**
 * Reports the minimum for the colors `node` draws with now, and again when
 * the theme or the light or dark mode changes: on the root's attributes,
 * or in a stylesheet the live theme rewrites in the head
 * (event-theme-runtime). Colors it cannot read report 1, an opaque layer.
 *
 * @returns {() => void} stops watching
 */
export function watchMinimumOverlay(node, onMinimum) {
  const doc = node.ownerDocument;
  const view = doc.defaultView;
  const read = () => {
    const style = view.getComputedStyle(node);
    const surface = tokenRgb(style, '--color-surface-rgb');
    const texts = TEXT_TOKENS.map((name) => tokenRgb(style, name)).filter(Boolean);
    onMinimum(surface && texts.length ? minimumBackgroundOverlay(surface, texts) : 1);
  };
  read();
  const scheme = view.matchMedia?.('(prefers-color-scheme: dark)');
  scheme?.addEventListener?.('change', read);
  const themeChange = new view.MutationObserver(read);
  themeChange.observe(doc.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-mode'] });
  if (doc.head) themeChange.observe(doc.head, { childList: true, subtree: true, characterData: true });
  return () => {
    scheme?.removeEventListener?.('change', read);
    themeChange.disconnect();
  };
}

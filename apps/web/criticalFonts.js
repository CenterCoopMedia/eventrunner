import { resolveSiteStyle } from 'shared/themeAppearance';

// The face siteLook.css sets the handwritten headline accent in. The accent
// marks a word of the hero headline, so a late swap moves the hero.
const ACCENT_FAMILY = 'Caveat';

/**
 * Preload the snapshot's heading, body and data faces, and the accent face
 * when the snapshot theme turns the handwritten accent on; leave other
 * faces lazy.
 */
export function criticalFontTags(css, theme) {
  const families = new Set();
  if (resolveSiteStyle(theme).headlineAccent === 'handwritten') families.add(ACCENT_FAMILY);
  for (const role of ['heading', 'body', 'data']) {
    const value = new RegExp(`--font-${role}:\\s*([^;]+);`).exec(css)?.[1];
    if (value && !value.trim().startsWith('var(')) {
      families.add(value.split(',')[0].trim().replace(/^['"]|['"]$/g, ''));
    }
  }
  const files = new Set();
  for (const [, block] of css.matchAll(/@font-face\s*\{([^}]+)\}/g)) {
    const family = /font-family:\s*['"]([^'"]+)['"]/.exec(block)?.[1];
    if (!families.has(family)) continue;
    const file = /url\(['"]?(\/fonts\/[a-z0-9-]+\.woff2)['"]?\)/.exec(block)?.[1];
    if (file) files.add(file);
  }
  return [...files].map((href) => ({ tag: 'link', injectTo: 'head',
    attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: '', href } }));
}

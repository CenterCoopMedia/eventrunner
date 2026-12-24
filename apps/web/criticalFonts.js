import { resolveSiteStyle } from 'shared/themeAppearance';
import { OPEN_PREFIXES } from './src/lib/openPrefixes.js';

// The face siteLook.css sets the handwritten headline accent in. The accent
// marks a word of the hero headline, so a late swap moves the hero.
const ACCENT_FAMILY = 'Caveat';

/** The `/fonts/` files of the named families in the snapshot's stylesheet. */
function fontFiles(css, families) {
  const files = new Set();
  for (const [, block] of css.matchAll(/@font-face\s*\{([^}]+)\}/g)) {
    const family = /font-family:\s*['"]([^'"]+)['"]/.exec(block)?.[1];
    if (!families.has(family)) continue;
    const file = /url\(['"]?(\/fonts\/[a-z0-9-]+\.woff2)['"]?\)/.exec(block)?.[1];
    if (file) files.add(file);
  }
  return [...files];
}

/**
 * The faces that a first screen draws: `everyPage` holds the snapshot's
 * heading, body and data faces, and `headline` the accent face when the
 * snapshot theme turns the handwritten accent on. Other faces stay lazy.
 */
export function criticalFontFiles(css, theme) {
  const families = new Set();
  for (const role of ['heading', 'body', 'data']) {
    const value = new RegExp(`--font-${role}:\\s*([^;]+);`).exec(css)?.[1];
    if (value && !value.trim().startsWith('var(')) {
      families.add(value.split(',')[0].trim().replace(/^['"]|['"]$/g, ''));
    }
  }
  const everyPage = fontFiles(css, families);
  const accent = resolveSiteStyle(theme).headlineAccent === 'handwritten' ? fontFiles(css, new Set([ACCENT_FAMILY])) : [];
  return { everyPage, headline: accent.filter((file) => !everyPage.includes(file)) };
}

/**
 * The preload tags. The accent face is on the first screen of the front page
 * and the schedule, and of the coming-soon page, which takes the place of
 * every page that does not stay open. Only there does the browser ask for it
 * beside the styles that each page waits for (#2676).
 */
export function criticalFontTags(css, { theme, launch, base = '/' } = {}) {
  const { everyPage, headline } = criticalFontFiles(css, theme);
  const attributes = (href) => ({ rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: '', href });
  const tags = everyPage.map((href) => ({ tag: 'link', injectTo: 'head', attrs: attributes(href) }));
  if (!headline.length) return tags;
  const drawsAccent = launch?.comingSoon === true
    ? `!${JSON.stringify(OPEN_PREFIXES)}.includes(path.split('/')[0])` : "['', 'schedule'].includes(path)";
  return [...tags, {
    tag: 'script',
    injectTo: 'head',
    children: `(() => {
  const path = location.pathname.slice(${JSON.stringify(base)}.length).replace(/\\/$/, '');
  if (!(${drawsAccent})) return;
  for (const attributes of ${JSON.stringify(headline.map((file) => attributes(`${base}${file.slice(1)}`)))}) {
    const link = document.createElement('link');
    for (const name in attributes) link.setAttribute(name, attributes[name]);
    document.head.append(link);
  }
})();`,
  }];
}

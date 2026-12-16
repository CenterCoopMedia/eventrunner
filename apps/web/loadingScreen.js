import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_MODE_POLICY, THEME_MODE_POLICIES, resolveSiteStyle } from 'shared/themeAppearance';
import { STORAGE_ORIGIN } from './storagePreconnect.js';

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The intro's own rules. It is drawn before the app's script runs, so it
// lives in the served HTML; the theme stylesheet in <head> is already
// applied, so the tokens resolve. It never takes the pointer: a tap passes
// to the page and ends the intro in the same press.
const STYLE = `
#site-intro { position: fixed; inset: 0; z-index: 2147483000; display: grid; place-content: center; justify-items: center; gap: var(--space-md, 16px); pointer-events: none; color: rgb(var(--color-text-primary-rgb)); background: rgb(var(--color-surface-rgb)); }
#site-intro img { inline-size: min(40vw, 10rem); block-size: auto; }
#site-intro .site-intro__name { font-family: var(--font-heading, serif); font-size: clamp(1.5rem, 4vw, 2.5rem); font-weight: 600; text-align: center; max-inline-size: 20ch; }
#site-intro[data-intro-state='leaving'] { opacity: 0; }
@media (prefers-reduced-motion: no-preference) {
  #site-intro .site-intro__mark { animation: site-intro-mark var(--motion-reveal, 800ms) var(--motion-settle, ease-out) both; }
  #site-intro .site-intro__name { animation: site-intro-name var(--motion-signature, 560ms) var(--motion-settle, ease-out) both; }
  #site-intro .site-intro__mark + .site-intro__name { animation-delay: calc(var(--motion-reveal, 800ms) / 2); }
  #site-intro[data-intro-state='leaving'] { transition: opacity var(--motion-signature, 560ms) var(--motion-ease, ease-out); }
}
@keyframes site-intro-mark { from { opacity: 0; transform: scale(0.4) rotate(-180deg); } 60% { opacity: 1; transform: scale(1.06) rotate(8deg); } to { opacity: 1; transform: none; } }
@keyframes site-intro-name { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }
@media print { #site-intro { display: none; } }
`;

// Runs at once, before the page paints. It removes the intro for a reader
// who asked for less motion, a later page of the same visit, a link into a
// section, and a crawler; otherwise it ends the intro when the app has
// drawn its first screen and the entrance has played, or at the first
// scroll, tap or key, whichever comes first. No timer decides anything.
const SCRIPT = `(() => {
  const intro = document.getElementById('site-intro');
  if (!intro) return;
  let seen = false;
  try { seen = sessionStorage.getItem('site-intro-seen') === '1'; sessionStorage.setItem('site-intro-seen', '1'); } catch { seen = false; }
  const crawler = /bot|crawl|spider|slurp|facebookexternalhit|embedly|preview/i.test(navigator.userAgent);
  const reduced = !matchMedia('(prefers-reduced-motion: no-preference)').matches;
  if (seen || crawler || reduced || location.hash.length > 1) { intro.remove(); return; }
  const inputs = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
  let ended = false;
  // Input ends the screen at once, even while it fades out.
  const remove = () => {
    inputs.forEach((type) => removeEventListener(type, endNow, true));
    document.removeEventListener('visibilitychange', endNow);
    intro.remove();
  };
  const end = (now) => {
    if (now) { observer.disconnect(); remove(); return; }
    if (ended) return;
    ended = true;
    observer.disconnect();
    if (!matchMedia('(prefers-reduced-motion: no-preference)').matches) { remove(); return; }
    intro.addEventListener('transitionend', remove, { once: true });
    intro.dataset.introState = 'leaving';
    if (getComputedStyle(intro).transitionDuration.split(',').every((d) => parseFloat(d) === 0)) remove();
  };
  const endNow = () => end(true);
  inputs.forEach((type) => addEventListener(type, endNow, { capture: true, passive: true }));
  document.addEventListener('visibilitychange', endNow);
  const entrance = typeof intro.getAnimations === 'function'
    ? Promise.all(intro.getAnimations({ subtree: true }).map((animation) => animation.finished)).catch(() => {})
    : Promise.resolve();
  const drawn = () => !document.getElementById('app-boot');
  let ready;
  const appDrawn = new Promise((resolve) => { ready = resolve; });
  // A boot screen that offers its reload button is stuck: the intro gives
  // way at once so the reader can see the message and the button.
  const stuck = () => document.querySelector('#app-boot button:not([hidden])');
  const observer = new MutationObserver(() => { if (drawn()) ready(); else if (stuck()) end(true); });
  // This runs before the parser reaches #app-boot, so the check waits
  // until the document is parsed; the app may already have drawn by then.
  const watch = () => {
    if (drawn()) ready();
    else if (stuck()) end(true);
    else observer.observe(document.getElementById('root') || document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch, { once: true }); else watch();
  Promise.all([entrance, appDrawn]).then(() => end(false));
})();`;

/**
 * The intro markup for a build, or '' when the site has not turned it on.
 * It shows the uploaded primary logo, the one the header draws, with the
 * event's name under it.
 *
 * @param {{ theme?: object, eventName?: string, bucket?: string }} build
 * @returns {string}
 */
export function loadingScreenHtml({ theme, eventName = '', bucket = '' }) {
  if (resolveSiteStyle(theme).loadingScreen !== 'logo') return '';
  const name = typeof eventName === 'string' ? eventName.trim() : '';
  const logo = typeof theme?.logos?.primary === 'string' ? theme.logos.primary.trim() : '';
  const uploaded = logo.split('/').length > 2 && bucket.trim();
  const src = uploaded
    ? `${STORAGE_ORIGIN}/v0/b/${encodeURIComponent(bucket.trim())}/o/${encodeURIComponent(logo)}?alt=media`
    : '';
  if (!src && !name) return '';
  const mark = src
    // A logo deleted since the build shows no broken image: the name stays.
    ? `<img class="site-intro__mark" src="${escapeHtml(src)}" alt="" decoding="async" fetchpriority="high" onerror="this.remove()">`
    : '';
  const label = name ? `<span class="site-intro__name">${escapeHtml(name)}</span>` : '';
  // The visitor's mode from the first paint, set the way modeRuntime.js
  // sets it. The app then finds the mode already in place, so it neither
  // flashes light nor cancels the entrance with its mode-swap reset.
  const policy = THEME_MODE_POLICIES.includes(theme?.mode) ? theme.mode : DEFAULT_MODE_POLICY;
  const mode = `<script>(() => { const policy = ${JSON.stringify(policy)}; let mode = policy; if (policy === 'system') { try { mode = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch { mode = 'light'; } } const root = document.documentElement; root.dataset.mode = mode; root.style.colorScheme = mode; })();</script>`;
  return `${mode}<div id="site-intro" aria-hidden="true"><style>${STYLE}</style>${mark}${label}</div><script>${SCRIPT}</script>`;
}

/** Vite plugin: writes the mode script into <head> and the intro at the top of <body> for a built site. */
export default function loadingScreen({ generatedDir, bucket = '' }) {
  return {
    name: 'loading-screen',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      async handler(html) {
        const { eventConfig, theme } = await import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, 'eventConfig.js')).href);
        const intro = loadingScreenHtml({ theme, eventName: eventConfig?.name, bucket });
        if (!intro) return html;
        // The mode script goes in <head>, so no paint can come before it;
        // the screen itself opens <body>. Callbacks, so `$&` in a name stays
        // literal text.
        const at = intro.indexOf('<div id="site-intro"');
        return html
          .replace('</head>', () => `  ${intro.slice(0, at)}\n  </head>`)
          .replace('<body>', () => `<body>\n    ${intro.slice(at)}`);
      },
    },
  };
}

'use strict';

const { DEFAULT_MODE_POLICY, THEME_MODE_POLICIES, resolveSiteStyle } = require('./themeAppearance.cjs');

// The loading screen's markup, shared by the build (apps/web/loadingScreen.js),
// the server, which writes the present one into each page (og.cjs), and the
// Branding preview, which plays the same screen inside its frame.

const STORAGE_ORIGIN = 'https://firebasestorage.googleapis.com';

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The intro's own rules. It is drawn before the app's script runs, so it
// lives in the served HTML; the theme stylesheet in <head> is already
// applied, so the tokens resolve. It never takes the pointer: a tap passes
// to the page and ends the intro in the same press.
const STYLE = `
#site-intro { position: fixed; inset: 0; z-index: 2147483000; display: grid; place-content: center; justify-items: center; gap: var(--space-md, 16px); pointer-events: none; color: rgb(var(--color-text-primary-rgb)); background: rgb(var(--color-surface-rgb)); }
#site-intro img { inline-size: min(40vw, 10rem); block-size: auto; }
#site-intro .site-intro__name { font-family: var(--font-heading, serif); font-size: clamp(1.5rem, 4vw, 2.5rem); font-weight: 600; text-align: center; max-inline-size: 20ch; }
#site-intro .site-intro__wait { margin: 0; min-block-size: 1.5em; font: 1rem/1.5 var(--font-body, system-ui, sans-serif); text-align: center; }
#site-intro[data-intro-state='leaving'] { opacity: 0; }
@media (prefers-reduced-motion: no-preference) {
  #site-intro .site-intro__mark { animation: site-intro-mark var(--motion-reveal, 800ms) var(--motion-settle, cubic-bezier(0, 0, 0.58, 1)) both; }
  #site-intro .site-intro__name { animation: site-intro-name var(--motion-signature, 560ms) var(--motion-settle, cubic-bezier(0, 0, 0.58, 1)) both; }
  #site-intro .site-intro__mark + .site-intro__name { animation-delay: calc(var(--motion-reveal, 800ms) / 2); }
  #site-intro[data-intro-state='leaving'] { transition: opacity var(--motion-signature, 560ms) var(--motion-ease, cubic-bezier(0, 0, 0.58, 1)); }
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
  // Per site: several sites can share one host, each under its own mount.
  const key = 'site-intro-seen:' + (intro.dataset.site || '');
  try { seen = sessionStorage.getItem(key) === '1'; sessionStorage.setItem(key, '1'); } catch { seen = false; }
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
    intro.dataset.introState = 'leaving';
    // The fade is the intro's own transition. It is gone once that ends or
    // is cancelled, and at once when no fade started (a print preview hides
    // the intro, so it has none).
    const fades = typeof intro.getAnimations === 'function' ? intro.getAnimations() : [];
    Promise.all(fades.map((fade) => fade.finished.catch(() => {}))).then(remove);
  };
  const endNow = () => end(true);
  inputs.forEach((type) => addEventListener(type, endNow, { capture: true, passive: true }));
  document.addEventListener('visibilitychange', endNow);
  // A lost logo cancels its own animation; the rest still play out.
  const entrance = typeof intro.getAnimations === 'function'
    ? Promise.all(intro.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})))
    : Promise.resolve();
  // This runs before the parser reaches #app-boot, so the app has drawn
  // only once the boot screen has been seen and is gone, or the document
  // is parsed without one.
  let bootSeen = false;
  const drawn = () => {
    if (document.getElementById('app-boot')) { bootSeen = true; return false; }
    return bootSeen || document.readyState !== 'loading';
  };
  let ready;
  const appDrawn = new Promise((resolve) => { ready = resolve; });
  // A boot screen that offers its reload button is stuck: the intro gives
  // way at once so the reader can see the message and the button.
  const stuck = () => document.querySelector('#app-boot button:not([hidden])');
  // The boot screen's wait message, which the intro covers, is shown on the
  // intro too, in a line kept for it so nothing moves when it appears.
  const wait = document.createElement('p');
  wait.className = 'site-intro__wait';
  intro.append(wait);
  const mirror = () => {
    const words = document.querySelector('#app-boot > p')?.textContent ?? '';
    if (wait.textContent !== words) wait.textContent = words;
  };
  // Watched from the start, not from DOMContentLoaded: a stalled module
  // request holds that event back, and the boot screen's late message and
  // reload button must still come through.
  // A boot screen that offers the light version ends the intro after its
  // entrance, so the reader can see that link.
  const offersLight = () => document.querySelector('#app-boot > p:not([hidden]) > a');
  const check = () => { if (drawn()) ready(); else if (stuck()) end(true); else { mirror(); if (offersLight()) ready(); } };
  const observer = new MutationObserver(check);
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check, { once: true });
  check();
  Promise.all([entrance, appDrawn]).then(() => end(false));
})();`;

// Each mode policy as a fixed script literal, so no theme text is written
// into the script.
const MODE_LITERALS = Object.freeze({ light: "'light'", dark: "'dark'", system: "'system'" });

/**
 * The intro markup for a site, or '' when the site has not turned it on.
 * It shows the event's uploaded logo, the one the header draws, with the
 * event's name under it.
 *
 * With `preview`, it is the screen alone, for the Branding preview: that
 * frame runs no script and sets its own mode, so the editor plays and ends
 * the screen itself.
 *
 * @param {{ theme?: object, eventName?: string, bucket?: string, site?: string, preview?: boolean }} site
 * @returns {string}
 */
function loadingScreenHtml({ theme, eventName = '', bucket = '', site = '', preview = false }) {
  if (resolveSiteStyle(theme).loadingScreen !== 'logo') return '';
  const name = typeof eventName === 'string' ? eventName.trim() : '';
  // The uploaded primary logo, else the uploaded square mark, the order the
  // header uses. A seeded placeholder is not the event's own logo.
  const logo = [theme?.logos?.primary, theme?.logos?.mark]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .find((value) => value.split('/').length > 2) ?? '';
  const uploaded = logo && bucket.trim();
  const src = uploaded
    ? `${STORAGE_ORIGIN}/v0/b/${encodeURIComponent(bucket.trim())}/o/${encodeURIComponent(logo)}?alt=media`
    : '';
  if (!src && !name) return '';
  const mark = src
    // A logo deleted since shows no broken image: the name stays.
    ? `<img class="site-intro__mark" src="${escapeHtml(src)}" alt="" decoding="async" fetchpriority="high" onerror="this.remove()">`
    : '';
  const label = name ? `<span class="site-intro__name">${escapeHtml(name)}</span>` : '';
  // The visitor's mode from the first paint, set the way modeRuntime.js
  // sets it. The app then finds the mode already in place, so it neither
  // flashes light nor cancels the entrance with its mode-swap reset.
  const policy = THEME_MODE_POLICIES.includes(theme?.mode) ? theme.mode : DEFAULT_MODE_POLICY;
  const mode = `<script>(() => { const policy = ${MODE_LITERALS[policy] ?? MODE_LITERALS[DEFAULT_MODE_POLICY]}; let mode = policy; if (policy === 'system') { try { mode = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch { mode = 'light'; } } const root = document.documentElement; root.dataset.mode = mode; root.style.colorScheme = mode; })();</script>`;
  if (preview) return `<div id="site-intro" aria-hidden="true"><style>${STYLE}</style>${mark}${label}</div>`;
  const mount = typeof site === 'string' && site.trim() ? ` data-site="${escapeHtml(site.trim())}"` : '';
  return `${mode}<div id="site-intro" aria-hidden="true"${mount}><style>${STYLE}</style>${mark}${label}</div><script>${SCRIPT}</script>`;
}

// The document without the part of the loading screen that starts at `open`.
// Both parts end with their own script.
function without(html, open) {
  const from = html.indexOf(open);
  if (from < 0) return html;
  const end = html.indexOf('</script>', from) + '</script>'.length;
  return html.slice(0, from) + html.slice(end).trimStart();
}

/**
 * The document with this site's loading screen in place of any screen it
 * already has: the mode script at the end of <head>, so no paint can come
 * before it, and the screen at the top of <body>.
 *
 * @param {string} html
 * @param {Parameters<typeof loadingScreenHtml>[0]} site
 * @returns {string}
 */
function writeLoadingScreen(html, site) {
  const bare = without(without(html, '<script>(() => { const policy = '), '<div id="site-intro"');
  const intro = loadingScreenHtml(site);
  if (!intro) return bare;
  const at = intro.indexOf('<div id="site-intro"');
  // Callbacks, so `$&` in a name stays literal text.
  return bare
    .replace('</head>', () => `${intro.slice(0, at)}\n  </head>`)
    .replace('<body>', () => `<body>\n    ${intro.slice(at)}\n    `);
}

module.exports = { loadingScreenHtml, writeLoadingScreen };

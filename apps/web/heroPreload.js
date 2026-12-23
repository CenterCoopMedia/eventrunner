import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadEnv } from 'vite';
import { imageSizeCopyPath, imageSizePaths } from 'shared/imageSizes';
import { offSectionIds } from 'shared/page';
import { siteHasRoute } from 'shared/routing';
import { isStarterContent } from 'shared/seed';
import { THEME_MODE_POLICIES } from 'shared/themeAppearance';
import { isMediaLibraryPath, storageObjectPath } from 'shared/venueFields';
import { isDemoModeFlag } from './src/lib/demoModeFlag.js';

const STORAGE_ORIGIN = 'https://firebasestorage.googleapis.com';

/** The build plugin: reads the snapshot the app is built with. */
export function heroPreload({ generatedDir, envDir }) {
  let base = '/';
  let mode = 'production';
  return {
    name: 'hero-preload',
    apply: 'build',
    configResolved(config) {
      base = config.base;
      mode = config.mode;
    },
    transformIndexHtml: {
      order: 'pre',
      async handler() {
        const env = loadEnv(mode, envDir, 'VITE_');
        const load = (name) => import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, name)).href);
        const [{ siteContent, imageSizes }, { pagesData }, { features, theme, launch }] = await Promise.all([
          load('siteContent.js'), load('pagesData.js'), load('eventConfig.js'),
        ]);
        return heroPreloadTags({
          siteContent, pages: pagesData, imageSizes, eventConfig: { features, theme, launch }, base,
          bucket: env.VITE_FIREBASE_STORAGE_BUCKET, storageOrigin: storageOrigin(env), demo: isDemoModeFlag(env.VITE_DEMO_MODE),
        });
      },
    },
  };
}

// The same origin the app reads its images from (src/lib/firebaseSettings.js).
function storageOrigin(env) {
  if (env.VITE_E2E_EMULATOR_BUILD !== 'true' || env.VITE_USE_EMULATORS !== 'true') return STORAGE_ORIGIN;
  const { emulators } = JSON.parse(readFileSync(new URL('../../firebase.json', import.meta.url), 'utf8'));
  return `http://127.0.0.1:${Number(env.VITE_STORAGE_EMULATOR_PORT || emulators.storage.port)}`;
}

/**
 * Start the hero picture's download with the page on a hosted build (#1877).
 * On `/` and `/schedule` the hero is the largest thing on a phone's first
 * screen, and React draws it only after the first script has run. The
 * build knows the published hero and its sizes (#1938), so the page asks
 * for the copy the app will pick, with the same srcset and sizes
 * (components/EventHero.jsx, lib/mediaSource.js). The browser then reuses
 * that download for the app's image.
 *
 * Nothing is asked for when the app would not draw that picture: a demo,
 * no hero picture, a picture without alt text, one whose sizes the publish
 * did not read, the coming-soon page, an organization site's front page,
 * or a site without the schedule. A hero changed after the build is
 * corrected by the app, as the snapshot text is, and costs one download.
 *
 * @returns {{ tag: string, injectTo: string, children: string }[]}
 */
export function heroPreloadTags({ siteContent, pages, imageSizes, eventConfig, bucket, storageOrigin, base, demo = false }) {
  if (demo || !bucket?.trim() || eventConfig?.launch?.comingSoon === true) return [];
  const links = heroPictureLinks({ siteContent, pages, imageSizes, theme: eventConfig?.theme, bucket, storageOrigin });
  if (!links.length) return [];
  const features = eventConfig?.features ?? {};
  const routes = [...(features.events === true ? [] : ['']), ...(features.schedule === true && siteHasRoute('schedule', features) ? ['schedule'] : [])];
  if (!routes.length) return [];
  return [{
    tag: 'script',
    injectTo: 'head',
    children: `(() => {
  const path = location.pathname.slice(${JSON.stringify(base)}.length).replace(/\\/$/, '');
  if (!${JSON.stringify(routes)}.includes(path)) return;
  for (const [srcset, media] of ${JSON.stringify(links)}) {
    const link = document.createElement('link');
    const attributes = { rel: 'preload', as: 'image', imagesrcset: srcset, imagesizes: '100vw', ...(media ? { media } : {}) };
    for (const name in attributes) link.setAttribute(name, attributes[name]);
    document.head.append(link);
  }
})();`,
  }];
}

/** Each [srcset, media] pair for the hero picture the page shows. */
export function heroPictureLinks({ siteContent, pages, imageSizes, theme, bucket, storageOrigin }) {
  const off = offSectionIds(pages ?? []);
  const hero = Object.values(siteContent ?? {})
    .filter((block) => block?.section === 'hero' && !off.has('hero') && block.blockType === 'image'
      && block.visible !== false && !isStarterContent(block))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0];
  const alt = typeof hero?.alt === 'string' ? hero.alt.trim() : '';
  if (!alt) return [];
  const url = (value) => `${storageOrigin}/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(value)}?alt=media`;
  const srcSet = (value) => {
    const object = storageObjectPath(value);
    const read = object && isMediaLibraryPath(object) && object.split('/').length > 2 && imageSizePaths(object)
      ? imageSizes?.[object] : null;
    if (!read?.sizes?.length) return null;
    const candidates = read.sizes.map((size) => {
      const copy = imageSizeCopyPath(object, read.generation, size.target);
      return copy ? `${url(copy)} ${size.width}w` : null;
    });
    return candidates.includes(null) ? null : [...candidates, `${url(object)} ${read.width}w`].join(', ');
  };
  const day = srcSet(hero.url);
  const policy = THEME_MODE_POLICIES.includes(theme?.mode) ? theme.mode : 'light';
  const night = policy !== 'light' && typeof hero.darkUrl === 'string' && hero.darkUrl.trim() ? hero.darkUrl.trim() : null;
  if (!night) return day ? [[day, null]] : [];
  // A dark picture whose sizes are unknown is shown as the original, which
  // is not worth asking for before the app does.
  const dark = srcSet(night);
  if (policy === 'dark') return dark ? [[dark, null]] : [];
  return [
    ...(day ? [[day, 'not all and (prefers-color-scheme: dark)']] : []),
    ...(dark ? [[dark, '(prefers-color-scheme: dark)']] : []),
  ];
}

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { siteLookInUse } from 'shared/themeAppearance';

// The look stylesheet (src/components/siteLookSheet.js, #2055) is linked in
// the first HTML only when the build-time snapshot turns a look option on,
// so the page paints with it and nothing shifts. A site that keeps today's
// look ships the file but never asks for it.
export function siteLookTags({ generatedDir }) {
  let base = '/';
  return {
    name: 'snapshot-look-css',
    apply: 'build',
    configResolved(config) { base = config.base; },
    transformIndexHtml: {
      order: 'post',
      async handler(html, { bundle }) {
        const { theme } = await import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, 'eventConfig.js')).href);
        if (!siteLookInUse(theme)) return html;
        const asset = Object.keys(bundle ?? {}).find((file) => /(^|\/)siteLook-[\w-]+\.css$/.test(file));
        if (!asset) throw new Error('snapshot-look-css: the look stylesheet is missing from the bundle');
        return [{ tag: 'link', attrs: { rel: 'stylesheet', href: `${base}${asset}`, 'data-site-look': true }, injectTo: 'head' }];
      },
    },
  };
}

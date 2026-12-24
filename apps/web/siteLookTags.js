import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { siteLookInUse } from 'shared/themeAppearance';

// The look stylesheet (src/components/siteLookSheet.js, #2055) is linked in
// the first HTML only when the build-time snapshot turns a look option on,
// so the page paints with it and nothing shifts. A site that keeps today's
// look ships the file but never asks for it. The development server does the
// same, with the source file.
export function siteLookTags({ generatedDir }) {
  let base = '/';
  return {
    name: 'snapshot-look-css',
    configResolved(config) { base = config.base; },
    transformIndexHtml: {
      order: 'post',
      async handler(html, { bundle, server }) {
        const snapshot = pathToFileURL(path.join(generatedDir, 'eventConfig.js'));
        // A development server outlives a snapshot: each new one has its own address.
        if (server) snapshot.search = `?at=${fs.statSync(snapshot).mtimeMs}`;
        const { theme } = await import(/* @vite-ignore */ snapshot.href);
        if (!siteLookInUse(theme)) return html;
        const link = (file) => [{ tag: 'link', attrs: { rel: 'stylesheet', href: `${base}${file}`, 'data-site-look': true }, injectTo: 'head' }];
        if (server) return link('src/components/siteLook.css?direct');
        const asset = Object.keys(bundle ?? {}).find((file) => /(^|\/)siteLook-[\w-]+\.css$/.test(file));
        if (!asset) throw new Error('snapshot-look-css: the look stylesheet is missing from the bundle');
        return link(asset);
      },
    },
  };
}

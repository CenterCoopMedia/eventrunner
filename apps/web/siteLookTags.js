import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { siteLookInUse, themePresetId } from 'shared/themeAppearance';

/** The styles with a stylesheet of their own. */
const STYLE_SHEETS = ['listings', 'playbill', 'mosaic'];

// The look stylesheet (src/components/siteLookSheet.js, #2055) is linked in
// the first HTML only when the build-time snapshot turns a look option on,
// so the page paints with it and nothing shifts. A site that keeps today's
// look ships the file but never asks for it. The development server does the
// same, with the source file. A style with a stylesheet of its own
// (siteLookListings.css) has it linked after that one.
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
        const link = (sheet, file) => ({ tag: 'link', attrs: { rel: 'stylesheet', href: `${base}${file}`, 'data-site-look': sheet }, injectTo: 'head' });
        const preset = themePresetId(theme) ?? '';
        return ['', ...STYLE_SHEETS.filter((id) => id === preset)].map((sheet) => {
          const name = `siteLook${sheet && sheet[0].toUpperCase() + sheet.slice(1)}`;
          if (server) return link(sheet, `src/components/${name}.css?direct`);
          const asset = Object.keys(bundle ?? {}).find((file) => new RegExp(`(^|/)${name}-[\\w-]+\\.css$`).test(file));
          if (!asset) throw new Error(`snapshot-look-css: ${name}.css is missing from the bundle`);
          return link(sheet, asset);
        });
      },
    },
  };
}

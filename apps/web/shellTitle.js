import path from 'node:path';
import { pathToFileURL } from 'node:url';

const escapeHtml = (value) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The served shell's title (#957). Account routes are served this file as is
 * (app-shell.html), so its title is what a screen reader reads as the page
 * loads. Write the event's name from the build snapshot, as EventConfigProvider
 * does at boot; the app's first render puts the route's name in front
 * (DeferredPage, src/lib/routeNames.js). A head script that named the route
 * from the first byte cost about 150 ms of Lighthouse LCP on every page, over
 * its 2,500 ms limit. The dev server keeps the neutral title.
 */
export default function shellTitle({ generatedDir }) {
  return {
    name: 'shell-title',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      async handler(html) {
        const { eventConfig } = await import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, 'eventConfig.js')).href);
        const event = typeof eventConfig?.name === 'string' ? eventConfig.name.trim() : '';
        if (!event) return html;
        // A callback, so `$&` in a name stays literal text.
        return html.replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(event)}</title>`);
      },
    },
  };
}

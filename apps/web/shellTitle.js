import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROUTE_NAMES, routeNameFor } from './src/lib/routeNames.js';

const escapeHtml = (value) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// JSON inside an inline script: `<` would let a name close the script.
const scriptJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * The served shell's title (#957). Account routes are served this file as is
 * (app-shell.html), so its title is what a screen reader reads as the page
 * loads. Write the event's name from the build snapshot, as EventConfigProvider
 * does at boot, and a first-byte script that puts the route's name in front
 * (src/lib/routeNames.js) in the shape the app keeps. Routes the server
 * serves replace the title and have no entry, so the script leaves them.
 * The dev server keeps the neutral title.
 */
export default function shellTitle({ generatedDir }) {
  let base = '/';
  return {
    name: 'shell-title',
    apply: 'build',
    configResolved(config) {
      base = config.base || '/';
    },
    transformIndexHtml: {
      order: 'pre',
      async handler(html) {
        const { eventConfig } = await import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, 'eventConfig.js')).href);
        const event = typeof eventConfig?.name === 'string' ? eventConfig.name.trim() : '';
        if (!event) return html;
        const names = Object.fromEntries(Object.entries(ROUTE_NAMES).map(([key, [english]]) => [key, [english]]));
        const script = `(() => {
  const base = ${scriptJson(base)};
  const path = location.pathname.startsWith(base) ? location.pathname.slice(base.length - 1) : location.pathname;
  const name = (${routeNameFor.toString()})(${scriptJson(names)}, path);
  if (name) document.title = name + ' · ' + ${scriptJson(event)};
})();`;
        return {
          html: html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(event)}</title>`),
          tags: [{ tag: 'script', children: script, injectTo: 'head' }],
        };
      },
    },
  };
}

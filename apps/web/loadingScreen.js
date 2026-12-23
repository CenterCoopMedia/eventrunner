import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeLoadingScreen } from 'shared/loadingScreen';

/**
 * Vite plugin: writes the loading screen into a built site's HTML. The server
 * replaces it with the present one on each public page (og.cjs); the account
 * pages are served as built.
 */
export default function loadingScreen({ generatedDir, bucket = '', site = '' }) {
  return {
    name: 'loading-screen',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      async handler(html) {
        const { eventConfig, theme } = await import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, 'eventConfig.js')).href);
        return writeLoadingScreen(html, { theme, eventName: eventConfig?.name, bucket, site });
      },
    },
  };
}

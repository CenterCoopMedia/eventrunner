import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Writes when the built-in copy of the content was read into the built HTML.
 * routeMeta (functions/src/public/og.cjs) compares it with the last public
 * change and marks an old copy, which the app then holds back (#2253,
 * src/lib/oldCopy.js). The committed snapshot has no time, so it has no stamp.
 */
export function copyStamp({ generatedDir }) {
  return {
    name: 'copy-stamp',
    apply: 'build',
    async transformIndexHtml() {
      const { snapshotGeneratedAt } = await import(/* @vite-ignore */ pathToFileURL(path.join(generatedDir, 'updatesData.js')).href);
      if (!snapshotGeneratedAt) return [];
      return [{ tag: 'meta', attrs: { name: 'eventrunner-copy', content: snapshotGeneratedAt }, injectTo: 'head' }];
    },
  };
}

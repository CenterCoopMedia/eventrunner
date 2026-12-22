import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { copyStamp } from './copyStamp.js';

// Inside the package, so the test loader resolves the snapshot module.
const here = path.dirname(fileURLToPath(import.meta.url));
let dir;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it.each([
  ['2026-12-20T12:00:00.000Z', [{ tag: 'meta', attrs: { name: 'eventrunner-copy', content: '2026-12-20T12:00:00.000Z' }, injectTo: 'head' }]],
  [null, []],
])('stamps the built HTML with the time its content was read: %s', async (time, tags) => {
  dir = mkdtempSync(path.join(here, '.copy-stamp-'));
  writeFileSync(path.join(dir, 'updatesData.js'), `export const snapshotGeneratedAt = ${JSON.stringify(time)};\n`);
  expect(await copyStamp({ generatedDir: dir }).transformIndexHtml()).toEqual(tags);
});

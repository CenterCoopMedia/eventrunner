import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import shellTitle from './shellTitle.js';

const SHELL = '<!doctype html><html><head><title>Event site</title></head><body></body></html>';
// Inside the package, so the test loader resolves the snapshot module.
const here = path.dirname(fileURLToPath(import.meta.url));
let dir;

async function transform(name) {
  dir = mkdtempSync(path.join(here, '.shell-title-'));
  writeFileSync(path.join(dir, 'eventConfig.js'), `export const eventConfig = ${JSON.stringify({ name })};\n`);
  return shellTitle({ generatedDir: dir }).transformIndexHtml.handler(SHELL);
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('shellTitle (issue 957)', () => {
  it('names the event in the served shell, not "Event site"', async () => {
    const html = await transform('Rehearsal Summit 2027');
    expect(html).toContain('<title>Rehearsal Summit 2027</title>');
    expect(html).not.toContain('Event site');
  });

  it('writes markup and replacement tokens in an event name as text', async () => {
    expect(await transform('A </script><b>B</b> & "C" $&')).toContain(
      '<title>A &#60;/script&#62;&#60;b&#62;B&#60;/b&#62; &#38; &#34;C&#34; $&#38;</title>');
  });

  it('leaves the neutral shell alone when the snapshot has no event name', async () => {
    expect(await transform('  ')).toBe(SHELL);
  });
});

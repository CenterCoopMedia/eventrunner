import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import shellTitle from './shellTitle.js';

const SHELL = '<!doctype html><html><head><title>Event site</title></head><body></body></html>';
// Inside the package, so the test loader resolves the snapshot module.
const here = path.dirname(fileURLToPath(import.meta.url));
let dir;

async function transform(name, base = '/') {
  dir = mkdtempSync(path.join(here, '.shell-title-'));
  writeFileSync(path.join(dir, 'eventConfig.js'), `export const eventConfig = ${JSON.stringify({ name })};\n`);
  const plugin = shellTitle({ generatedDir: dir });
  plugin.configResolved({ base });
  return plugin.transformIndexHtml.handler(SHELL);
}

// The first-byte script, run against a given address.
function titleAt(result, pathname) {
  const document = { title: result.html.match(/<title>([^<]*)<\/title>/)[1] };
  new Function('location', 'document', result.tags[0].children)({ pathname }, document);
  return document.title;
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('shellTitle (issue 957)', () => {
  it("names the event and the account route from the first byte, in the app's shape", async () => {
    const result = await transform('Rehearsal Summit 2027');
    expect(result.html).toContain('<title>Rehearsal Summit 2027</title>');
    expect(result.html).not.toContain('Event site');
    expect(titleAt(result, '/tickets/mine')).toBe('Your tickets · Rehearsal Summit 2027');
    expect(titleAt(result, '/speaker/profile/details')).toBe('Your speaker profile · Rehearsal Summit 2027');
    // A route the server names, or one with no entry, keeps what it was served.
    expect(titleAt(result, '/schedule')).toBe('Rehearsal Summit 2027');
  });

  it('reads the route below a mounted event base', async () => {
    const result = await transform('Summit', '/events/summit/');
    expect(titleAt(result, '/events/summit/dashboard')).toBe('Dashboard · Summit');
  });

  it('keeps markup in an event name out of the page and the script', async () => {
    const result = await transform('A </script><b>B</b> & "C"');
    expect(result.html).toContain('<title>A &#60;/script&#62;&#60;b&#62;B&#60;/b&#62; &#38; &#34;C&#34;</title>');
    expect(result.tags[0].children).not.toContain('</script>');
    expect(titleAt(result, '/signin')).toBe('Sign in · A </script><b>B</b> & "C"');
  });

  it('leaves the neutral shell alone when the snapshot has no event name', async () => {
    expect(await transform('  ')).toBe(SHELL);
  });
});

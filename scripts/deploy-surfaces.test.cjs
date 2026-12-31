'use strict';

// .github/deploy-surfaces.json says which paths need which deploy. Two
// readers share it: scripts/functions-changed.cjs (git pathspecs), and Oathgate's
// `eventrunner needs-deploy` (jamditis/jawn-ops), which implements only the
// small glob grammar checked here. A pattern outside that grammar would be
// read differently by the two, so it fails this test first.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const surfaces = JSON.parse(fs.readFileSync(path.join(root, '.github/deploy-surfaces.json'), 'utf8'));

const SEGMENT = '[A-Za-z0-9._@-]+';
// A literal path, `dir/**` (anything under dir/), or one `*` in the last segment.
const GLOB_RE = new RegExp(`^(?:${SEGMENT}/)*(?:${SEGMENT}|\\*\\*|[A-Za-z0-9._@-]*\\*[A-Za-z0-9._@-]*)$`);

test('the surfaces file has exactly the four surfaces Oathgate maps environments to', () => {
  assert.deepEqual(Object.keys(surfaces), ['functions', 'web', 'rules', 'console']);
  for (const [name, globs] of Object.entries(surfaces)) {
    assert.ok(Array.isArray(globs) && globs.length > 0, name);
    assert.equal(new Set(globs).size, globs.length, `${name} has a duplicate`);
  }
});

test('every pattern uses the shared glob grammar and names a path that exists', () => {
  for (const [name, globs] of Object.entries(surfaces)) {
    for (const glob of globs) {
      assert.match(glob, GLOB_RE, `${name}: ${glob}`);
      assert.ok(!glob.includes('**') || glob.endsWith('/**'), `${name}: ** only as the last segment: ${glob}`);
      const fixed = glob.endsWith('/**') ? glob.slice(0, -3) : glob.includes('*') ? path.dirname(glob) : glob;
      assert.ok(fs.existsSync(path.join(root, fixed)), `${name}: ${glob} names nothing in the repository`);
    }
  }
});

test('the client deploy uses the functions surface for its function deploy scripts', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/deploy-client.yml'), 'utf8').replace(/\r\n/g, '\n');
  const changed = fs.readFileSync(path.join(root, 'scripts/functions-changed.cjs'), 'utf8');
  assert.match(changed, /'deploy-surfaces\.json'\)[^\n]*\.functions/);
  const changes = workflow.split('\n  changes:\n')[1].split(/\n {2}[a-z-]+:\n/)[0];
  assert.match(changes, /run: node scripts\/functions-changed\.cjs/);
  // Index steps have their own change check. The other steps and their local
  // dependencies must count as functions changes.
  const functions = workflow.split('\n  functions:\n')[1].split(/\n {2}[a-z-]+:\n/)[0];
  const scripts = [...functions.matchAll(/node (scripts\/[\w.-]+\.cjs)/g)]
    .map((match) => match[1])
    .filter((script) => script !== 'scripts/firestore-indexes.cjs');
  assert.ok(scripts.length >= 2);
  for (const script of [...scripts]) {
    const source = fs.readFileSync(path.join(root, script), 'utf8');
    for (const [, local] of source.matchAll(/require\('\.\/([\w.-]+\.cjs)'\)/g)) scripts.push(`scripts/${local}`);
  }
  for (const script of scripts) assert.ok(surfaces.functions.includes(script), `${script} is not in the functions surface`);
  // Only a successful comparison can skip function deployment.
  assert.match(functions, /needs\.changes\.outputs\.functions != 'false'/);
  assert.ok(surfaces.functions.includes('.github/workflows/deploy-client.yml'));
});

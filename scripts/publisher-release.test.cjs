'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { comparePublisher, imageForUpdate, updateArgs } = require('./publisher-release.cjs');

const commit = 'a'.repeat(40);
const project = 'fixture';
const region = 'us-central1';
const serviceAccount = 'publisher@fixture.example';
const imageBase = `${region}-docker.pkg.dev/${project}/run-of-show/site-publisher`;
const tag = `${imageBase}:${commit}`;
const digest = `sha256:${'b'.repeat(64)}`;
const image = `${imageBase}@${digest}`;
const wanted = { EVENT_PUBLIC_URL: 'https://example.test', EVENT_HTTP_ROUTES: '{"page":"siteHttpExample"}', EVENT_OFFLINE_COPY: '' };

function fixture(t) {
  const artifactDir = mkdtempSync(path.join(os.tmpdir(), 'publisher-workspace-'));
  t.after(() => rmSync(artifactDir, { recursive: true }));
  writeFileSync(path.join(artifactDir, 'shared.tgz'), 'archive');
  const job = {
    metadata: { generation: 12, labels: {} },
    status: { observedGeneration: 12, conditions: [{ type: 'Ready', status: 'True' }] },
    spec: { template: { spec: { taskCount: 1, parallelism: 1, template: { spec: {
      maxRetries: 0, timeoutSeconds: '1800', serviceAccountName: serviceAccount,
      containers: [{ image, resources: { limits: { cpu: '2', memory: '4Gi' } },
        env: Object.entries(wanted).reverse().map(([name, value]) => (value === '' ? { name } : { name, value })) }],
    } } } } },
  };
  const calls = [];
  const messages = [];
  const read = (args) => {
    calls.push(args);
    if (args[0] === 'run') return job;
    return { image_summary: { digest, fully_qualified_digest: image } };
  };
  const compare = (overrides) => comparePublisher({ commit, artifactDir, project, region, serviceAccount, tag,
    readWanted: () => wanted, read, log: { log: (line) => messages.push(line) }, ...overrides });
  const seed = compare();
  assert.equal(seed.update, true);
  job.metadata.labels['eventrunner-publisher-inputs'] = seed.key;
  calls.length = 0;
  return { artifactDir, compare, job, read, calls, messages, key: seed.key };
}

test('skip a ready publisher only when the job and commit-tagged digest match', (t) => {
  const { compare, job, read, calls, key } = fixture(t);
  assert.match(key, /^[0-9a-f]{63}$/);
  assert.deepEqual(compare(), { update: false, key });
  assert.deepEqual(calls, [
    ['run', 'jobs', 'describe', 'site-publisher', '--region', region, '--project', project],
    ['artifacts', 'docker', 'images', 'describe', tag, '--project', project],
  ]);
  const args = updateArgs({ image, region, project, serviceAccount, envFile: '/publisher-env.json', key });
  assert.equal(args[args.indexOf('--update-labels') + 1], `eventrunner-publisher-inputs=${key}`);
  const [container] = job.spec.template.spec.template.spec.containers;
  container.image = tag;
  assert.equal(compare({ read }).update, true);
  container.image = image;
  assert.equal(compare({ read: (args) => args[0] === 'run' ? job : { image_summary: {
    digest: `sha256:${commit}${'1'.repeat(24)}`, fully_qualified_digest: `${imageBase}@sha256:${commit}${'1'.repeat(24)}`,
  } } }).update, true);
  job.status.observedGeneration = 11;
  assert.equal(compare().update, true);
});

test('rebuild after a version, generated file, setting or job template change', (t) => {
  const { compare, artifactDir, job } = fixture(t);
  assert.equal(compare({ commit: 'c'.repeat(40) }).update, true);
  assert.equal(compare({ readWanted: () => ({ ...wanted, EVENT_HTTP_ROUTES: '{}' }) }).update, true);
  const [container] = job.spec.template.spec.template.spec.containers;
  const routes = container.env.find(({ name }) => name === 'EVENT_HTTP_ROUTES');
  routes.value = '{}';
  assert.equal(compare().update, true);
  routes.value = wanted.EVENT_HTTP_ROUTES;
  const blank = container.env.find(({ name }) => name === 'EVENT_OFFLINE_COPY');
  blank.valueFrom = { secretKeyRef: { name: 'placeholder', key: 'latest' } };
  assert.equal(compare().update, true);
  delete blank.valueFrom;
  container.resources.limits.memory = '2Gi';
  assert.equal(compare().update, true);
  container.resources.limits.memory = '4Gi';
  assert.equal(compare().update, false);
  writeFileSync(path.join(artifactDir, 'shared.tgz'), 'new archive');
  assert.equal(compare().update, true);
});

test('unreadable inputs and provider state use the existing update path', (t) => {
  const { compare, messages } = fixture(t);
  const inaccessible = () => { throw new Error('provider response'); };
  assert.deepEqual(compare({ readWanted: inaccessible }), { update: true, key: '' });
  assert.equal(compare({ read: inaccessible }).update, true);
  assert.ok(messages.every((line) => !line.includes('provider response')));
  assert.equal(imageForUpdate({ tag, project, read: inaccessible, log: { log() {} } }), tag);
  assert.equal(imageForUpdate({ tag, project, read: () => ({ image_summary: { digest, fully_qualified_digest: image } }) }), image);
  const args = updateArgs({ image: tag, project, region, serviceAccount, key: '', envFile: '/publisher-env.json' });
  assert.equal(args[args.indexOf('--update-labels') + 1], 'eventrunner-publisher-inputs=unverified');
});

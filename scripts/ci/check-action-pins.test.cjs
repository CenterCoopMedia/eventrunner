'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  hasWritePermission,
  inspectDirectory,
  inspectSources,
  inspectWorkflow,
} = require('./check-action-pins.cjs');

const SHA = '0123456789abcdef0123456789abcdef01234567';

test('write-capable workflows reject mutable Actions and preserve local calls', () => {
  const source = `permissions:
  contents: read
  id-token: write
jobs:
  deploy:
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@${SHA} # v4.4.0
      - uses: './.github/actions/local'
      - uses: "google-github-actions/auth@v2"
      - { uses: dorny/paths-filter@v3, id: filter }
`;

  assert.deepEqual(inspectWorkflow('deploy.yml', source), [
    { file: 'deploy.yml', line: 7, reference: 'actions/checkout@v4' },
    { file: 'deploy.yml', line: 10, reference: 'google-github-actions/auth@v2' },
    { file: 'deploy.yml', line: 11, reference: 'dorny/paths-filter@v3' },
  ]);
});

test('compact flow steps cannot hide mutable references', () => {
  const source = 'permissions: write-all\nsteps: [{ "uses": "actions/checkout@v4" }]\n';
  assert.deepEqual(inspectWorkflow('flow.yml', source), [
    { file: 'flow.yml', line: 2, reference: 'actions/checkout@v4' },
  ]);
});

test('block, flow, and write-all permissions enter the protected boundary', () => {
  assert.equal(hasWritePermission('permissions:\n  pull-requests: "write"\n'), true);
  assert.equal(hasWritePermission('permissions: { contents: read, issues: write }\n'), true);
  assert.equal(hasWritePermission('permissions: write-all\n'), true);
  assert.equal(hasWritePermission('permissions: *shared-permissions\n'), true);
  assert.equal(hasWritePermission('permissions: &shared\n  id-token: write\n'), true);
  assert.equal(hasWritePermission('permissions:\n  <<: *shared-permissions\n'), true);
});

test('read-only workflows remain outside the privileged policy', () => {
  const source = 'permissions:\n  contents: read\nsteps:\n  - uses: actions/checkout@v4\n';
  assert.equal(hasWritePermission(source), false);
  assert.deepEqual(inspectWorkflow('read-only.yml', source), []);
});

test('local reusable workflows inherit the protected boundary', () => {
  const sources = [
    {
      file: '.github/workflows/deploy.yml',
      source: 'permissions:\n  id-token: write\njobs:\n  deploy:\n    uses: ./.github/workflows/helper.yml\n',
    },
    {
      file: '.github/workflows/helper.yml',
      source: 'permissions:\n  contents: read\njobs:\n  helper:\n    steps:\n      - uses: actions/checkout@v4\n',
    },
  ];
  assert.deepEqual(inspectSources(sources), [
    { file: '.github/workflows/helper.yml', line: 6, reference: 'actions/checkout@v4' },
  ]);
});

test('repository write-capable workflows pin every external Action', () => {
  const root = path.resolve(__dirname, '..', '..');
  assert.deepEqual(inspectDirectory(root), []);
});

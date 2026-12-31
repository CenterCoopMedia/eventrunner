'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkDeployIdentity } = require('./check-deploy-identity.cjs');

test('retry the first permission read after a 403 and stop when Google grants access', async () => {
  const errors = ['ERROR 403', 'ERROR PERMISSION_DENIED', ''];
  const waits = [];
  const code = await checkDeployIdentity({
    projectId: 'test-project', credentials: '/test/wif.json',
    run(command, args) {
      assert.equal(command, 'gcloud');
      assert.deepEqual(args, ['projects', 'describe', 'test-project', '--format=value(projectNumber)']);
      const stderr = errors.shift();
      return { status: stderr ? 1 : 0, stderr };
    },
    sleep: async (ms) => { waits.push(ms); }, log: { log() {}, error: assert.fail },
  });
  assert.equal(code, 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(waits, [30_000, 30_000]);
});

test('the first cloud read stops on missing credentials or an unrelated error', async () => {
  let reads = 0;
  const errors = [];
  const deps = {
    projectId: 'test-project',
    run() { reads += 1; return { status: 1, stderr: '401 Invalid credential' }; },
    sleep: assert.fail, log: { error: (error) => errors.push(error) },
  };
  assert.equal(await checkDeployIdentity(deps), 1);
  assert.equal(reads, 0);
  assert.equal(await checkDeployIdentity({ ...deps, credentials: '/test/wif.json' }), 1);
  assert.equal(reads, 1);
  assert.equal(errors.length, 2);
});

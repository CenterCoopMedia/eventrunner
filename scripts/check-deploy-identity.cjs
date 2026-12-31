'use strict';

const { spawnSync } = require('node:child_process');
const { retryHttp } = require('../console/functions/src/retryHttp.cjs');

async function checkDeployIdentity({ projectId, credentials, run = spawnSync, sleep, log = console }) {
  if (!projectId || !credentials) {
    log.error('Cannot check deploy permissions without a project and its workload identity credentials.');
    return 1;
  }
  const result = await retryHttp(() => {
    const read = run('gcloud', ['projects', 'describe', projectId, '--format=value(projectNumber)'], {
      encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'],
    });
    if (read.status === 0) return { status: 200 };
    const denied = /\b403\b|\bPERMISSION_DENIED\b|\bdoes not have permission\b/i.test(read.stderr || '');
    return { status: denied ? 403 : 1 };
  }, {
    attempts: 12, sleep, backoff: () => 30_000, retryStatus: (status) => status === 403,
    onRetry: () => log.log('Google has not granted the deploy account access yet. Check again.'),
  });
  if (result.status === 200) return 0;
  log.error(result.status === 403
    ? 'Google still refuses access to the project for the deploy account (403).'
    : 'Cannot read the project with the deploy account. Check the workload identity configuration.');
  return 1;
}

if (require.main === module) {
  checkDeployIdentity({
    projectId: process.env.EVENT_FIREBASE_PROJECT_ID,
    credentials: process.env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE,
  }).then((code) => { process.exitCode = code; });
}

module.exports = { checkDeployIdentity };

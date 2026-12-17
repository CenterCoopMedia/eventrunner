#!/usr/bin/env node
'use strict';

const { readFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { retainHostingReleases, retainPublisherImages } = require('./lib/release-retention.cjs');

async function main() {
  const { values: { apply = false, 'dry-run': dryRun = false }, positionals } = parseArgs({
    options: { apply: { type: 'boolean' }, 'dry-run': { type: 'boolean' } }, allowPositionals: true,
  });
  const [resource, project, target] = positionals;
  const name = /^[a-z0-9][a-z0-9-]*$/;
  if (positionals.length !== 3 || !name.test(project) || !name.test(target)
    || !['hosting', 'publisher'].includes(resource) || (dryRun && (!apply || resource !== 'publisher'))) {
    throw new Error('Pipe a gcloud access token on stdin. Use hosting PROJECT SITE or publisher PROJECT REGION, with --apply to write and --apply --dry-run for a publisher dry run.');
  }
  const token = readFileSync(0, 'utf8').trim();
  if (!token) throw new Error('Supply a Google Cloud access token on stdin');

  async function google(label, url, { method = 'GET', json, allow = [] } = {}) {
    const response = await fetch(url, {
      method, redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        'x-goog-user-project': project,
        ...(json ? { 'Content-Type': 'application/json' } : {}),
      },
      body: json ? JSON.stringify(json) : undefined,
    });
    if (allow.includes(response.status)) return null;
    if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
    return response.json();
  }

  if (resource === 'hosting') {
    const { before, after, changed } = await retainHostingReleases(google, target, apply);
    console.log(JSON.stringify({
      site: target, changed, previous: before.retainedReleaseCount, current: after.retainedReleaseCount,
      liveBefore: before.release?.name, liveAfter: after.release?.name,
    }));
  } else {
    const repositories = `https://artifactregistry.googleapis.com/v1/projects/${project}/locations/${target}/repositories`;
    const { before, after, changed } = await retainPublisherImages(google, repositories, { apply, dryRun });
    console.log(JSON.stringify({
      project, region: target, changed, exists: Boolean(before),
      cleanupPolicies: after?.cleanupPolicies, dryRun: after?.cleanupPolicyDryRun ?? false,
    }));
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

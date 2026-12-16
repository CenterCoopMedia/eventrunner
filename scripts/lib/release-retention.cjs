'use strict';

const { isDeepStrictEqual } = require('node:util');

const PREVIOUS_HOSTING_RELEASES = 3;
const PUBLISHER_REPOSITORY = 'run-of-show';
const PUBLISHER_POLICIES = {
  'delete-older-images': { action: 'DELETE', condition: { tagState: 'ANY' } },
  'keep-recent-images': { action: 'KEEP', mostRecentVersions: { keepCount: 4 } },
};

async function retainHostingReleases(google, site, apply = true) {
  const url = `https://firebasehosting.googleapis.com/v1beta1/sites/${site}/channels/live`;
  const before = await google('read live Hosting release retention', url);
  if (!apply || before.retainedReleaseCount === PREVIOUS_HOSTING_RELEASES) {
    return { before, after: before, changed: false };
  }
  await google('limit live Hosting release retention', `${url}?updateMask=retainedReleaseCount`, {
    method: 'PATCH', json: { retainedReleaseCount: PREVIOUS_HOSTING_RELEASES },
  });
  const after = await google('confirm live Hosting release retention', url);
  if (after.retainedReleaseCount !== PREVIOUS_HOSTING_RELEASES) {
    throw new Error('Live Hosting release retention is unconfirmed');
  }
  return { before, after, changed: true };
}

function hasPublisherRetention(repository, dryRun = false) {
  if (!repository || Boolean(repository.cleanupPolicyDryRun) !== dryRun) return false;
  const policies = Object.fromEntries(Object.entries(repository.cleanupPolicies ?? {})
    .map(([id, { id: _id, ...policy }]) => [id, policy]));
  return isDeepStrictEqual(policies, PUBLISHER_POLICIES);
}

async function retainPublisherImages(google, repositoriesUrl, { apply = false, dryRun = false } = {}) {
  const url = `${repositoriesUrl}/${PUBLISHER_REPOSITORY}`;
  const before = await google('read the publisher repository', url, { allow: [404] });
  if (!before || !apply || hasPublisherRetention(before, dryRun)
    || (dryRun && hasPublisherRetention(before))) {
    return { before, after: before, changed: false };
  }
  if (before.format !== 'DOCKER' || before.dockerConfig?.immutableTags) {
    throw new Error('Publisher cleanup requires a Docker repository with mutable tags');
  }
  await google('limit publisher image retention', `${url}?updateMask=cleanupPolicies,cleanupPolicyDryRun`, {
    method: 'PATCH', json: { cleanupPolicies: PUBLISHER_POLICIES, cleanupPolicyDryRun: dryRun },
  });
  const after = await google('confirm publisher image retention', url);
  if (!hasPublisherRetention(after, dryRun)) throw new Error('Publisher image retention is unconfirmed');
  return { before, after, changed: true };
}

module.exports = { PUBLISHER_REPOSITORY, PUBLISHER_POLICIES, hasPublisherRetention, retainHostingReleases, retainPublisherImages };

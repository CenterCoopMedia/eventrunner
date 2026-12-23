'use strict';

const { isDeepStrictEqual } = require('node:util');

const PREVIOUS_HOSTING_RELEASES = 3;
const PUBLISHER_REPOSITORY = 'run-of-show';
const PUBLISHER_IMAGE = 'site-publisher';
const PUBLISHER_KEEP_COUNT = 4;
const PUBLISHER_POLICIES = {
  'delete-older-images': { action: 'DELETE', condition: { tagState: 'ANY' } },
  'keep-recent-images': { action: 'KEEP', mostRecentVersions: { keepCount: PUBLISHER_KEEP_COUNT } },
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

// One manifest per image. A kept index would lose the untagged manifests it points to.
const SINGLE_IMAGE_TYPES = ['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'];
const lastPart = (name) => String(name).split('/').at(-1);

/** The versions the policy keeps, as of a time: the most recent uploads. */
function keptVersions(versions, asOf = Infinity) {
  return versions.filter((version) => version.uploaded <= asOf)
    .sort((a, b) => b.uploaded - a.uploaded).slice(0, PUBLISHER_KEEP_COUNT);
}

/**
 * Say what stops the publisher cleanup from deleting for real. The keep rule
 * protects the newest uploads only, so it does not protect the image the job
 * runs when that image is older (after a rollback, for example).
 *
 * `deletions` are the provider's own dry-run deletion log entries. Each one is
 * checked against the images that were the newest when it was written. `null`
 * means the log could not be read.
 * @returns {{ active: boolean, kept: object[], current: object|undefined, problems: string[] }}
 */
function reviewPublisherCleanup({ repository, versions: found, jobImage, imageBase, deletions }) {
  const problems = [];
  const active = hasPublisherRetention(repository);
  if (!active && !hasPublisherRetention(repository, true)) problems.push('the cleanup policy is not in dry-run mode');

  const versions = found.map((version) => ({
    digest: lastPart(version.name),
    tags: (version.relatedTags || []).map((tag) => decodeURIComponent(lastPart(tag.name))),
    mediaType: version.metadata?.mediaType,
    uploaded: Date.parse(version.createTime),
  }));
  if (versions.some((version) => !Number.isFinite(version.uploaded))) problems.push('an image has no upload time');
  const kept = keptVersions(versions);
  if (kept.length === 0) problems.push('there are no publisher images');
  if (kept.some((version) => version.tags.length === 0)) problems.push(`one of the newest ${PUBLISHER_KEEP_COUNT} images has no tag`);
  if (kept.some((version) => !SINGLE_IMAGE_TYPES.includes(version.mediaType))) {
    problems.push(`one of the newest ${PUBLISHER_KEEP_COUNT} images is not a single image`);
  }

  const reference = typeof jobImage === 'string' && jobImage.startsWith(imageBase) ? jobImage.slice(imageBase.length) : '';
  const current = versions.find(({ digest, tags }) => (
    reference.includes('@') ? reference.endsWith(`@${digest}`) : tags.some((tag) => reference === `:${tag}`)
  ));
  if (!current) problems.push('the image the publisher job uses is not in the repository');
  else if (!kept.includes(current)) problems.push(`the image the publisher job uses is not among the newest ${PUBLISHER_KEEP_COUNT}`);

  if (!active) {
    if (!deletions) problems.push('the dry-run deletion log cannot be read');
    else if (deletions.length === 0) problems.push('the dry-run deletion log has no entries');
    for (const entry of deletions || []) {
      const at = Date.parse(entry.timestamp);
      const names = entry.protoPayload?.request?.names;
      if (!Number.isFinite(at) || !Array.isArray(names) || names.length === 0) {
        problems.push('a dry-run deletion log entry cannot be read');
      } else {
        const keptThen = keptVersions(versions, at).map(({ digest }) => digest);
        if (names.some((name) => keptThen.includes(lastPart(name)))) {
          problems.push(`the dry run of ${entry.timestamp} would delete one of the newest ${PUBLISHER_KEEP_COUNT} images`);
        }
      }
    }
  }
  return { active, kept, current, problems };
}

module.exports = { PUBLISHER_IMAGE, reviewPublisherCleanup, PUBLISHER_REPOSITORY, PUBLISHER_POLICIES, hasPublisherRetention, retainHostingReleases, retainPublisherImages };

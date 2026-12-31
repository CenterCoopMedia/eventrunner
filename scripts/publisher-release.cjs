'use strict';

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { appendFileSync, readdirSync, readFileSync, statSync } = require('node:fs');
const path = require('node:path');

const LABEL = 'eventrunner-publisher-inputs';
const LIMITS = { cpu: '2', memory: '4Gi' };
const TASK = { taskCount: 1, parallelism: 1, maxRetries: 0, timeoutSeconds: '1800' };

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function envHash(variables) {
  return hash(JSON.stringify(Object.entries(variables).sort(([a], [b]) => a.localeCompare(b))));
}

function inputsHash({ commit, artifactDir, wanted, serviceAccount }) {
  const files = readdirSync(artifactDir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => {
      if (!entry.isFile()) throw new Error('publisher artifact has an unsupported entry');
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(artifactDir, file), statSync(file).mode & 0o777, hash(readFileSync(file))];
    })
    .sort(([a], [b]) => a.localeCompare(b));
  if (!files.length) throw new Error('publisher artifact is empty');
  // Cloud Run labels are limited to 63 characters.
  return hash(JSON.stringify([commit, files, envHash(wanted), serviceAccount, TASK, LIMITS])).slice(0, 63);
}

function matchesJob(job, { key, wanted, serviceAccount }) {
  const metadata = job.metadata;
  const status = job.status;
  if (metadata?.labels?.[LABEL] !== key || !metadata.generation || metadata.generation !== status?.observedGeneration
    || !status.conditions?.some(({ type, status: state }) => type === 'Ready' && state === 'True')) return false;

  const task = job.spec?.template?.spec;
  const template = task?.template?.spec;
  if (template?.containers?.length !== 1 || template.serviceAccountName !== serviceAccount
    || task.taskCount !== TASK.taskCount || task.parallelism !== TASK.parallelism
    || template.maxRetries !== TASK.maxRetries || template.timeoutSeconds !== TASK.timeoutSeconds) return false;

  const [container] = template.containers;
  const variables = container.env;
  if (container.command?.length || container.args?.length || container.resources?.limits?.cpu !== LIMITS.cpu
    || container.resources?.limits?.memory !== LIMITS.memory || !Array.isArray(variables)
    || variables.length !== Object.keys(wanted).length
    || variables.some(({ value, valueFrom }) => valueFrom !== undefined || (value !== undefined && typeof value !== 'string'))) return false;
  // Cloud Run may omit the value field for a literal empty string.
  return envHash(Object.fromEntries(variables.map(({ name, value = '' }) => [name, value]))) === envHash(wanted);
}

function gcloudJson(args) {
  return JSON.parse(execFileSync('gcloud', [...args, '--format=json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
}

function pinnedImage({ tag, project, read = gcloudJson }) {
  const { image_summary: summary } = read(['artifacts', 'docker', 'images', 'describe', tag, '--project', project]);
  const digest = summary?.digest;
  const image = `${tag.slice(0, tag.lastIndexOf(':'))}@${digest}`;
  if (!/^sha256:[0-9a-f]{64}$/.test(digest) || summary.fully_qualified_digest !== image) {
    throw new Error('publisher image digest is unavailable');
  }
  return image;
}

function comparePublisher({ artifactDir, readWanted, commit, project, region, serviceAccount, tag, read = gcloudJson, log = console }) {
  let key = '';
  try {
    const wanted = readWanted();
    key = inputsHash({ commit, artifactDir, wanted, serviceAccount });
    const job = read(['run', 'jobs', 'describe', 'site-publisher', '--region', region, '--project', project]);
    if (matchesJob(job, { key, wanted, serviceAccount })
      && job.spec.template.spec.template.spec.containers[0].image === pinnedImage({ tag, project, read })) {
      log.log('Skip publisher update: the ready job matches the current inputs.');
      return { update: false, key };
    }
    log.log('Update publisher: the live job does not match the current inputs.');
  } catch {
    log.log('Update publisher: could not verify the current inputs and live job.');
  }
  return { update: true, key };
}

function updateArgs({ image, region, project, serviceAccount, envFile, key }) {
  return ['run', 'jobs', 'update', 'site-publisher', '--image', image, '--command=', '--region', region,
    '--project', project, '--service-account', serviceAccount, '--env-vars-file', envFile,
    `--task-timeout=${TASK.timeoutSeconds}s`, `--max-retries=${TASK.maxRetries}`, `--parallelism=${TASK.parallelism}`,
    `--tasks=${TASK.taskCount}`, `--cpu=${LIMITS.cpu}`, `--memory=${LIMITS.memory}`, '--update-labels', `${LABEL}=${key || 'unverified'}`];
}

function imageForUpdate({ tag, project, read = gcloudJson, log = console }) {
  try {
    return pinnedImage({ tag, project, read });
  } catch {
    log.log('Publisher image digest is unavailable. Deploy the pushed commit tag.');
    return tag;
  }
}

function main([action, envFile, artifactDir], env = process.env) {
  const project = env.EVENT_FIREBASE_PROJECT_ID;
  const region = env.EVENT_FIREBASE_REGION || 'us-central1';
  const serviceAccount = env.EVENT_PUBLISHER_SERVICE_ACCOUNT;
  const commit = env.EVENT_DEPLOY_SHA;
  const tag = `${region}-docker.pkg.dev/${project}/run-of-show/site-publisher:${commit}`;
  if (action === 'check') {
    const readWanted = () => JSON.parse(readFileSync(envFile, 'utf8'));
    const { update, key } = comparePublisher({ artifactDir, readWanted, commit, project, region, serviceAccount, tag });
    appendFileSync(env.GITHUB_OUTPUT, `update=${update}\nkey=${key}\n`);
    return;
  }
  if (action !== 'update') throw new Error('Choose check or update for the publisher release.');
  const image = imageForUpdate({ tag, project });
  const key = image !== tag && /^[0-9a-f]{63}$/.test(env.PUBLISHER_INPUTS_KEY) ? env.PUBLISHER_INPUTS_KEY : '';
  execFileSync('gcloud', updateArgs({ image, region, project, serviceAccount, envFile, key }), { stdio: 'inherit' });
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { comparePublisher, imageForUpdate, updateArgs };

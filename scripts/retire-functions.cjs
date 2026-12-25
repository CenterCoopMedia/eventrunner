'use strict';

/**
 * Retire deployed functions whose export left the code (issue #1863).
 *
 * A deploy leaves such a function as it is, so it keeps running its old code
 * until it is deleted. Every functions deploy names the ones it finds. It
 * deletes only those the operator passed by exact name, and only after the
 * deploy finished and was verified, so a failed deploy deletes nothing.
 *
 * This script does not know whether anybody still calls a function. Reading the
 * last request in the project's logs is the operator's step (runbook, "Removed
 * Functions").
 */

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const functionsBackend = require('firebase-tools/lib/deploy/functions/backend.js');
const { DEFAULT_CODEBASE } = require('firebase-tools/lib/functions/projectConfig.js');

const label = ({ id, region }) => `${id}(${region})`;

function requestedNames(value = '') {
  return [...new Set(value.split(/[\s,]+/).filter(Boolean))];
}

/** The deployed functions of this codebase whose export left the code. */
function removedFunctions(inventory, localFunctions, codebase) {
  const localIds = new Set(localFunctions.map(({ id }) => id));
  return inventory.filter((fn) => (fn.codebase || DEFAULT_CODEBASE) === codebase && !localIds.has(fn.id));
}

/** The commit at the head of main, read from the remote. */
function readMainHead() {
  const { status, stdout } = spawnSync('git', ['ls-remote', 'origin', 'refs/heads/main'], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8', timeout: 60_000,
  });
  return status === 0 ? stdout.split(/\s/)[0] : '';
}

/** Why this request must stop the run before anything is deployed, or null. */
function refuseRetirement({ names, inventory, localFunctions, codebase, env, mainHead = readMainHead }) {
  if (!names.every((name) => /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(name))) return 'every entry must be the exact name of a function';
  const localIds = new Set(localFunctions.map(({ id }) => id));
  const inCode = names.filter((name) => localIds.has(name));
  if (inCode.length > 0) return `still in the code: ${inCode.join(', ')}`;
  const byHand = removedFunctions(inventory, localFunctions, codebase).filter((fn) => names.includes(fn.id)
    && (fn.platform !== 'gcfv2' || !(fn.httpsTrigger || fn.callableTrigger || fn.scheduleTrigger || fn.eventTrigger)));
  if (byHand.length > 0) return `must be deleted by hand, because of their type: ${byHand.map(label).join(', ')}`;
  // An older commit lacks the functions that a newer one added.
  if (env.EVENT_ALLOW_OLDER_SHA !== 'false') return 'a deploy that allows an older commit deletes nothing';
  if (!/^[0-9a-f]{40}$/.test(env.EVENT_DEPLOY_SHA || '') || env.EVENT_DEPLOY_SHA !== mainHead()) return 'this commit is not the newest one on main';
  return null;
}

function loadGoogle() {
  const { functionsV2Origin } = require('firebase-tools/lib/api.js');
  const { deleteJob, jobNameForEndpoint } = require('firebase-tools/lib/gcp/cloudscheduler.js');
  const { API_VERSION, deleteFunction } = require('firebase-tools/lib/gcp/cloudfunctionsv2.js');
  const { pollOperation } = require('firebase-tools/lib/operation-poller.js');
  return {
    deleteJob: (endpoint) => deleteJob(jobNameForEndpoint(endpoint, endpoint.region)),
    // `firebase functions:delete` also matches every function in a group of
    // that name, so this names the exact regional resource.
    deleteFunction: async (endpoint) => {
      const operation = await deleteFunction(functionsBackend.functionName(endpoint));
      await pollOperation({
        apiOrigin: functionsV2Origin(), apiVersion: API_VERSION, operationResourceName: operation.name, masterTimeout: 25 * 60_000,
      });
    },
  };
}

/** Name what left the code and delete what was asked for. Returns the exit code for the deploy. */
async function retireFunctions({ projectId, names, inventory, localFunctions, codebase, verifyCompleteInventory, log, google = loadGoogle() }) {
  const removed = removedFunctions(inventory, localFunctions, codebase);
  const retire = removed.filter(({ id }) => names.includes(id));
  const kept = removed.filter(({ id }) => !names.includes(id));
  for (const endpoint of kept) {
    log.log(`::warning title=Function no longer in the code::${label(endpoint)} still runs its old code`
      + `${endpoint.runServiceId ? ` as the Cloud Run service ${endpoint.runServiceId}` : ''}. It was not deleted.`);
  }
  if (kept.length > 0) {
    log.log('deploy-functions: this script does not check whether anybody still calls these functions. An operator reads the last '
      + 'request of each one in the logs first, then '
      // Only the client site's Deploy workflow has the input.
      + (codebase === DEFAULT_CODEBASE
        ? 'runs Deploy with the exact names in retire_functions.'
        : 'deletes it by hand (runbook §11.2).'));
  }
  for (const name of names.filter((id) => !removed.some((fn) => fn.id === id))) {
    log.log(`::warning title=Function not deployed::${name} is not deployed, so there was nothing to delete.`);
  }
  if (retire.length === 0) return 0;

  for (const found of retire) {
    const endpoint = { ...found, project: projectId };
    try {
      if (endpoint.scheduleTrigger) {
        // The job goes first, so it never calls a function that is gone.
        await google.deleteJob(endpoint).catch((error) => { if (error.status !== 404) throw error; });
      }
      await google.deleteFunction(endpoint);
    } catch (error) {
      log.error(`deploy-functions: the deploy finished, but ${label(endpoint)} could not be deleted`
        + `${Number.isInteger(error.status) ? ` (${error.status})` : ''}. Later deletions did not start.`);
      return 1;
    }
    log.log(`deploy-functions: deleted ${label(endpoint)}`);
  }

  const wanted = new Set(retire.map(label));
  let left;
  try {
    left = (await verifyCompleteInventory(projectId)).map(label).filter((name) => wanted.has(name));
  } catch {
    log.error('deploy-functions: the deletions finished, but the inventory could not be read to check them');
    return 1;
  }
  if (left.length > 0) {
    log.error(`deploy-functions: still deployed after deletion: ${left.join(', ')}`);
    return 1;
  }
  return 0;
}

module.exports = { removedFunctions, requestedNames, refuseRetirement, retireFunctions };

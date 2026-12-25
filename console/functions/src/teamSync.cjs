'use strict';

/**
 * When the team sync runs (provision-client.yml with team_sync). `team_sync/state`:
 *   change    a new id for each saved change that can alter access on a site.
 *             markTeamChange writes it in the transaction of that change.
 *   synced    the `change` that the last sync without a failure had read before it
 *             read any team. That sync writes it (scripts/provision-client.cjs).
 *   syncedAt  when that sync ended
 *
 * While the two ids differ a sync is owed. The write of a new id starts one at
 * once, and runTeamSyncDispatch starts one again until a sync succeeds, so a
 * start or a run that failed does not lose a removal. A day after the last
 * sync it starts one without a change.
 */
const { randomUUID } = require('node:crypto');
const { toMillis } = require('./access.cjs');

const DAY_MS = 24 * 60 * 60 * 1000;
const STATE_DOCUMENT = 'team_sync/state';
const stateRef = (db) => db.doc(STATE_DOCUMENT);

/** Call it in the transaction that writes the change, after its reads. */
function markTeamChange(db, tx) {
  tx.set(stateRef(db), { change: randomUUID() }, { merge: true });
}

const readChange = async (db) => (await stateRef(db).get()).data()?.change ?? null;

const recordTeamSync = (db, change, at) => stateRef(db).set({ synced: change, syncedAt: at }, { merge: true });

async function startOwedTeamSync({ db, now = Date.now, dispatchWorkflow }) {
  const { change = null, synced = null, syncedAt } = (await stateRef(db).get()).data() || {};
  if (change === synced && now() - toMillis(syncedAt) < DAY_MS) return;
  await dispatchWorkflow('teamSync');
}

module.exports = { STATE_DOCUMENT, markTeamChange, readChange, recordTeamSync, startOwedTeamSync };

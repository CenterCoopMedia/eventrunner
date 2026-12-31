'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '.github/workflows', name), 'utf8').replace(/\r\n/g, '\n');
const workflow = read('provision-client.yml');
const deletion = read('decommission-client.yml');
const application = read('decommission-client-application.yml');
const guard = workflow.slice(workflow.indexOf('\n  guard:'), workflow.indexOf('\n  provision:'));
const guardCommand = guard.match(/- name: Check the application id[\s\S]*?run: \|\n([\s\S]*)/)[1];

test('a team_sync dispatch runs only the team sync, in its own concurrency group', () => {
  assert.match(workflow, /team_sync:\s+description: [^\n]+\s+required: false\s+type: boolean\s+default: false/);
  assert.doesNotMatch(workflow, /\n {2}schedule:/);
  const workflowSettings = workflow.slice(0, workflow.indexOf('jobs:'));
  assert.ok(workflowSettings.includes("group: provision-${{ inputs.team_sync && 'team-sync' || inputs.sync_owners && 'owner-sync' || inputs.application_id }}"));
  assert.match(workflow, /name: Guard the run\n\s+if: github\.event_name == 'workflow_dispatch' && !inputs\.team_sync && !inputs\.sync_owners && !inputs\.connect_stripe\n/);
  assert.match(workflow, /name: Sync console teams to sites\n\s+if: inputs\.team_sync && !github\.event\.repository\.fork\n/);
  assert.match(workflow, /provision:\n\s+name: Build the site\n\s+needs: guard\n/);
});

test('the build reuses its dependencies for the capacity check before creating site resources', () => {
  const build = workflow.slice(workflow.indexOf('\n  provision:'), workflow.indexOf('\n  connect-stripe:'));
  assert.match(guard, /Refuse to run outside refs\/heads\/main/);
  assert.doesNotMatch(guard, /actions\/checkout|npm ci|--check-capacity/);
  assert.match(build, /needs: guard[\s\S]*environment: provisioning[\s\S]*run: npm ci[\s\S]*Authenticate to Google Cloud[\s\S]*Guard the provision attempt/);
  assert.match(build, /else\n\s+node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --check-capacity\n\s+if \[ "\$TEST_MODE" = "true" \]; then/);
  assert.equal((build.match(/npm ci/g) || []).length, 1);
});

test('existing-site access sync uses the provisioner identity without build finalization', () => {
  assert.match(workflow, /sync_access:\s+description: Repair configured support signer access on one completed client\.\s+required: false\s+type: boolean\s+default: false/);
  assert.match(workflow, /if \[ "\$SYNC_ACCESS" = "true" \]; then\s+node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --sync-access/);
  const stopped = workflow.match(/- name: Record a run that stopped([\s\S]*?)(?=\n\n {2}sync-owners:)/)?.[1] || '';
  assert.ok(stopped.includes('!inputs.sync_access'));
  assert.match(workflow, /Sync access \{0\}/);
});

test('publisher setup runs alone as the provisioner, without capacity or build records', () => {
  assert.match(workflow, /sync_publisher:\s+description: [^\n]+\s+required: false\s+type: boolean\s+default: false/);
  assert.match(workflow, /elif \[ "\$SYNC_PUBLISHER" = "true" \]; then\s+node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --sync-publisher/);
  assert.match(workflow, /if \[ "\$SYNC_PUBLISHER" = "true" \] && \{ \[ "\$TEST_MODE" = "true" \] \|\| \[ "\$SYNC_ACCESS" = "true" \] \|\| \[ "\$SYNC_EVENT_MOUNT" = "true" \]; \}; then/);
  const stopped = workflow.match(/- name: Record a run that stopped([\s\S]*?)(?=\n\n {2}sync-owners:)/)?.[1] || '';
  assert.ok(stopped.includes('!inputs.sync_publisher'));
  assert.match(workflow, /Set up the site publisher \{0\}/);
});

test('publisher image cleanup runs alone, with one of three known actions', () => {
  assert.match(workflow, /publisher_cleanup:\s+description: [^\n]+\s+required: false\s+type: string/);
  assert.match(workflow, /elif \[ -n "\$PUBLISHER_CLEANUP" \]; then\s+node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --publisher-cleanup "\$PUBLISHER_CLEANUP"/);
  const stopped = workflow.match(/- name: Record a run that stopped([\s\S]*?)(?=\n\n {2}sync-owners:)/)?.[1] || '';
  assert.ok(stopped.includes('!inputs.publisher_cleanup'));
  const run = (env) => spawnSync('bash', ['-c', guardCommand], { env: { PATH: process.env.PATH, APPLICATION_ID: 'a1', ...env } }).status;
  for (const action of ['', 'check', 'prepare', 'apply']) assert.equal(run({ PUBLISHER_CLEANUP: action }), 0, action);
  assert.equal(run({ PUBLISHER_CLEANUP: 'delete' }), 1);
  for (const other of [{ TEST_MODE: 'true' }, { SYNC_ACCESS: 'true' }, { SYNC_EVENT_MOUNT: 'true' }, { SYNC_PUBLISHER: 'true' }, { PROVISION_ATTEMPT_ID: 'x' }]) {
    assert.equal(run({ PUBLISHER_CLEANUP: 'check', ...other }), 1, Object.keys(other)[0]);
  }
});

test('the Editor role removal runs alone, with one of two known actions', () => {
  assert.match(workflow, /editor_removal:\s+description: [^\n]+\s+required: false\s+type: string/);
  assert.match(workflow, /elif \[ -n "\$EDITOR_REMOVAL" \]; then\s+node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --editor-removal "\$EDITOR_REMOVAL"/);
  const stopped = workflow.match(/- name: Record a run that stopped([\s\S]*?)(?=\n\n {2}sync-owners:)/)?.[1] || '';
  assert.ok(stopped.includes('!inputs.editor_removal'));
  const run = (env) => spawnSync('bash', ['-c', guardCommand], { env: { PATH: process.env.PATH, APPLICATION_ID: 'a1', ...env } }).status;
  for (const action of ['', 'check', 'apply']) assert.equal(run({ EDITOR_REMOVAL: action }), 0, action);
  assert.equal(run({ EDITOR_REMOVAL: 'delete' }), 1);
  for (const other of [{ TEST_MODE: 'true' }, { SYNC_ACCESS: 'true' }, { SYNC_EVENT_MOUNT: 'true' }, { SYNC_PUBLISHER: 'true' }, { PUBLISHER_CLEANUP: 'check' }, { PROVISION_ATTEMPT_ID: 'x' }]) {
    assert.equal(run({ EDITOR_REMOVAL: 'check', ...other }), 1, Object.keys(other)[0]);
  }
});

test('the address log rule runs alone, with one of two known actions', () => {
  assert.match(workflow, /address_log_rule:\s+description: [^\n]+\s+required: false\s+type: string/);
  assert.match(workflow, /elif \[ -n "\$ADDRESS_LOG_RULE" \]; then\s+node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --address-log-rule "\$ADDRESS_LOG_RULE"/);
  const stopped = workflow.match(/- name: Record a run that stopped([\s\S]*?)(?=\n\n {2}sync-owners:)/)?.[1] || '';
  assert.ok(stopped.includes('!inputs.address_log_rule'));
  const run = (env) => spawnSync('bash', ['-c', guardCommand], { env: { PATH: process.env.PATH, APPLICATION_ID: 'a1', ...env } }).status;
  for (const action of ['', 'check', 'apply']) assert.equal(run({ ADDRESS_LOG_RULE: action }), 0, action);
  assert.equal(run({ ADDRESS_LOG_RULE: 'delete' }), 1);
  for (const other of [{ TEST_MODE: 'true' }, { SYNC_ACCESS: 'true' }, { SYNC_EVENT_MOUNT: 'true' }, { SYNC_PUBLISHER: 'true' }, { PUBLISHER_CLEANUP: 'check' }, { EDITOR_REMOVAL: 'check' }, { PROVISION_ATTEMPT_ID: 'x' }]) {
    assert.equal(run({ ADDRESS_LOG_RULE: 'check', ...other }), 1, Object.keys(other)[0]);
  }
});

test('site mail runs alone, with one of two known actions', () => {
  assert.match(workflow, /site_mail:\s+description: [^\n]+\s+required: false\s+type: string/);
  assert.match(workflow, /elif \[ -n "\$SITE_MAIL" \]; then\s+node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --site-mail "\$SITE_MAIL"/);
  const stopped = workflow.match(/- name: Record a run that stopped([\s\S]*?)(?=\n\n {2}sync-owners:)/)?.[1] || '';
  assert.ok(stopped.includes('!inputs.site_mail'));
  const run = (env) => spawnSync('bash', ['-c', guardCommand], { env: { PATH: process.env.PATH, APPLICATION_ID: 'a1', ...env } }).status;
  for (const action of ['', 'check', 'apply']) assert.equal(run({ SITE_MAIL: action }), 0, action);
  assert.equal(run({ SITE_MAIL: 'delete' }), 1);
  for (const other of [{ TEST_MODE: 'true' }, { SYNC_ACCESS: 'true' }, { SYNC_EVENT_MOUNT: 'true' }, { SYNC_PUBLISHER: 'true' }, { PUBLISHER_CLEANUP: 'check' }, { EDITOR_REMOVAL: 'check' }, { ADDRESS_LOG_RULE: 'check' }, { PROVISION_ATTEMPT_ID: 'x' }]) {
    assert.equal(run({ SITE_MAIL: 'check', ...other }), 1, Object.keys(other)[0]);
  }
});

test('an owner sync runs alone on main as the provisioner, with no application id', () => {
  assert.match(workflow, /sync_owners:\s+description: [^\n]+\s+required: false\s+type: boolean\s+default: false/);
  const job = workflow.match(/\n {2}sync-owners:\n([\s\S]*?)(?=\n {2}[a-z0-9-]+:\n)/)?.[1] || '';
  assert.match(job, /if: github\.event_name == 'workflow_dispatch' && inputs\.sync_owners && !inputs\.team_sync && !github\.event\.repository\.fork && github\.ref == 'refs\/heads\/main'/);
  assert.match(job, /environment: provisioning/);
  assert.match(job, /run: node scripts\/provision-client\.cjs --sync-owners/);
  assert.deepEqual(job.match(/secrets\.\w+/g), ['secrets.EVENT_PROJECT_OWNER_EMAILS']);
});

// A default here is printed in every public run log.
test('the operator addresses come from secrets, with no default and no address in the file', () => {
  for (const name of ['EVENT_SUPPORT_ADMIN_EMAILS', 'EVENT_SUPPORT_OPERATOR_EMAILS', 'EVENT_PROJECT_OWNER_EMAILS', 'EVENT_ALERT_EMAIL']) {
    const values = [...workflow.matchAll(new RegExp(`^ +${name}: (.*)$`, 'gm'))].map((match) => match[1]);
    assert.ok(values.length > 0, name);
    for (const value of values) assert.equal(value, `\${{ secrets.${name} }}`);
  }
  assert.doesNotMatch(workflow, /@[a-z0-9-]+\.(com|org|edu|net)\b/i);
});

test('connecting Stripe runs alone on main, and a run that stops tells the site', () => {
  assert.match(workflow, /connect_stripe:\s+description: [^\n]+\s+required: false\s+type: boolean\s+default: false/);
  const job = workflow.match(/\n {2}connect-stripe:\n([\s\S]*?)(?=\n {2}[a-z0-9-]+:\n)/)?.[1] || '';
  assert.match(job, /if: github\.event_name == 'workflow_dispatch' && inputs\.connect_stripe && !inputs\.team_sync && !inputs\.sync_owners && !github\.event\.repository\.fork && github\.ref == 'refs\/heads\/main'/);
  assert.match(job, /environment: provisioning/);
  assert.match(job, /run: node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --connect-stripe\n/);
  assert.match(job, /\n {6}actions: write /, 'a first connection starts a deploy of the site');
  assert.match(job, /\n {6}deployments: read /);
  assert.match(job, /if: \$\{\{ \(failure\(\) \|\| cancelled\(\)\) && steps\.auth\.outcome == 'success' \}\}[\s\S]*--connect-stripe-stopped\n/);
  assert.doesNotMatch(job, /run:[^\n]*\$\{\{/, 'no input goes straight into a script');
});

test('decommission holds the per-application lock through deletion', () => {
  const caller = deletion.slice(deletion.indexOf('\n  decommission:'));
  assert.ok(caller.includes('group: provision-${{ matrix.application_id }}'));
  assert.match(caller, /uses: \.\/\.github\/workflows\/decommission-client-application.yml/);
  assert.match(application, /--purge-due --application "\$APPLICATION_ID"/);
});

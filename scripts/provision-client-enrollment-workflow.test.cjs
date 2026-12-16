'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '.github/workflows', name), 'utf8').replace(/\r\n/g, '\n');
const workflow = read('provision-client.yml');
const writer = read('auto-deploy-enrollment.yml');
const deletion = read('decommission-client.yml');
const application = read('decommission-client-application.yml');
const enrollment = workflow.match(/\n {2}enroll-auto-deploy:\n([\s\S]*?)(?=\n {2}[a-z0-9-]+:\n|$)/)?.[1] || '';

test('only the short post-build enrollment job serializes the shared client-list update', () => {
  assert.match(enrollment, /needs: provision/);
  assert.ok(enrollment.includes("needs.provision.result == 'success'"));
  assert.ok(enrollment.includes('!inputs.test_mode'));
  assert.ok(enrollment.includes('!inputs.sync_access'));
  assert.match(enrollment, /uses: \.\/\.github\/workflows\/auto-deploy-enrollment.yml/);
  assert.match(enrollment, /operation: enroll/);
  assert.match(writer, /concurrency:\s+group: auto-deploy-environments\s+cancel-in-progress: false\s+queue: max/);
  const workflowSettings = workflow.slice(0, workflow.indexOf('jobs:'));
  assert.ok(workflowSettings.includes("group: provision-${{ (github.event_name == 'schedule' || inputs.team_sync) && 'team-sync' || inputs.sync_owners && 'owner-sync' || inputs.application_id }}"));
  assert.match(writer, /--application "\$APPLICATION_ID" --enroll-auto-deploy/);
  assert.match(writer, /--application "\$APPLICATION_ID" --remove-auto-deploy/);
});

test('a team_sync dispatch runs only the team sync, in the same group as the scheduled one', () => {
  assert.match(workflow, /team_sync:\s+description: [^\n]+\s+required: false\s+type: boolean\s+default: false/);
  assert.match(workflow, /name: Guard the run\n\s+if: github\.event_name == 'workflow_dispatch' && !inputs\.team_sync && !inputs\.sync_owners\n/);
  assert.match(workflow, /name: Sync console teams to sites\n\s+if: \(github\.event_name == 'schedule' \|\| inputs\.team_sync\) && !github\.event\.repository\.fork\n/);
  assert.match(workflow, /provision:\n\s+name: Build the site\n\s+needs: guard\n/);
});

test('the capacity check runs in the trusted guard before the job that creates site resources', () => {
  const guard = workflow.slice(workflow.indexOf('\n  guard:'), workflow.indexOf('\n  provision:'));
  assert.match(guard, /environment: provisioning/);
  assert.match(guard, /Refuse to run outside refs\/heads\/main[\s\S]*Authenticate the capacity check[\s\S]*--check-capacity/);
  assert.match(guard, /prepare-functions\.cjs --copy[\s\S]*Install capacity check dependencies/);
  assert.match(guard, /name: Check capacity before provisioning\n\s+if: \$\{\{ !inputs\.sync_access && !inputs\.sync_event_mount && !inputs\.sync_publisher \}\}/);
  assert.match(workflow, /provision:\n\s+name: Build the site\n\s+needs: guard\n/);
});

test('existing-site access sync uses the provisioner identity without build finalization or enrollment', () => {
  assert.match(workflow, /sync_access:\s+description: Repair configured support signer access on one completed client\.\s+required: false\s+type: boolean\s+default: false/);
  assert.match(workflow, /if \[ "\$SYNC_ACCESS" = "true" \]; then\s+node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --sync-access/);
  const stopped = workflow.match(/- name: Record a run that stopped([\s\S]*?)(?=\n\n {2}enroll-auto-deploy:)/)?.[1] || '';
  assert.ok(stopped.includes('!inputs.sync_access'));
  assert.ok(enrollment.includes('!inputs.sync_access'));
  assert.match(workflow, /Sync access \{0\}/);
});

test('publisher setup runs alone as the provisioner, without capacity, build records or enrollment', () => {
  assert.match(workflow, /sync_publisher:\s+description: [^\n]+\s+required: false\s+type: boolean\s+default: false/);
  assert.match(workflow, /elif \[ "\$SYNC_PUBLISHER" = "true" \]; then\s+node scripts\/provision-client\.cjs --application "\$APPLICATION_ID" --sync-publisher/);
  assert.match(workflow, /if \[ "\$SYNC_PUBLISHER" = "true" \] && \{ \[ "\$TEST_MODE" = "true" \] \|\| \[ "\$SYNC_ACCESS" = "true" \] \|\| \[ "\$SYNC_EVENT_MOUNT" = "true" \]; \}; then/);
  const stopped = workflow.match(/- name: Record a run that stopped([\s\S]*?)(?=\n\n {2}enroll-auto-deploy:)/)?.[1] || '';
  assert.ok(stopped.includes('!inputs.sync_publisher'));
  assert.ok(enrollment.includes('!inputs.sync_publisher'));
  assert.match(workflow, /Set up the site publisher \{0\}/);
});

test('an owner sync runs alone on main as the provisioner, with no application id', () => {
  assert.match(workflow, /sync_owners:\s+description: [^\n]+\s+required: false\s+type: boolean\s+default: false/);
  const job = workflow.match(/\n {2}sync-owners:\n([\s\S]*?)(?=\n {2}[a-z0-9-]+:\n)/)?.[1] || '';
  assert.match(job, /if: github\.event_name == 'workflow_dispatch' && inputs\.sync_owners && !inputs\.team_sync && !github\.event\.repository\.fork && github\.ref == 'refs\/heads\/main'/);
  assert.match(job, /environment: provisioning/);
  assert.match(job, /run: node scripts\/provision-client\.cjs --sync-owners/);
  assert.doesNotMatch(job, /secrets\./);
});

test('enrollment uses the existing trusted identity and exposes only its App key', () => {
  assert.match(writer, /environment: provisioning/);
  assert.match(writer, /id-token: write/);
  assert.match(writer, /workload_identity_provider: \$\{\{ vars.WIF_PROVIDER \}\}/);
  assert.match(writer, /service_account: \$\{\{ vars.WIF_SERVICE_ACCOUNT \}\}/);
  assert.match(writer, /PROVISIONER_APP_PRIVATE_KEY: \$\{\{ secrets.PROVISIONER_APP_PRIVATE_KEY \}\}/);
  assert.doesNotMatch(writer, /CLOUDFLARE_API_TOKEN|POSTMARK_ACCOUNT_TOKEN|CONSOLE_POSTMARK_TOKEN|GITHUB_TOKEN:/);
});

test('decommission holds the per-application lock through automatic removal and deletion', () => {
  const caller = deletion.slice(deletion.indexOf('\n  decommission:'));
  assert.ok(caller.includes('group: provision-${{ matrix.application_id }}'));
  assert.match(caller, /uses: \.\/\.github\/workflows\/decommission-client-application.yml/);
  const removal = application.match(/\n {2}remove-auto-deploy:\n([\s\S]*?)(?=\n {2}decommission:)/)?.[1] || '';
  assert.match(removal, /inputs.event_name == 'schedule'.*inputs.mode == 'archive'.*inputs.mode == 'purge-now'/);
  assert.match(removal, /uses: \.\/\.github\/workflows\/auto-deploy-enrollment.yml/);
  assert.ok(removal.includes("inputs.event_name == 'schedule' && 'remove-due' || inputs.mode == 'archive' && 'archive' || 'remove'"));
  assert.match(writer, /if \[ "\$OPERATION" = "archive" \]; then args\+=\(--for-archive\); fi/);
  assert.ok(removal.includes("inputs.mode == 'purge-now' && inputs.confirm_site"));
  const destructive = application.slice(application.indexOf('\n  decommission:'), application.indexOf('\n  restore-auto-deploy:'));
  assert.match(destructive, /needs: remove-auto-deploy/);
  assert.ok(destructive.includes("needs.remove-auto-deploy.result == 'success'"));
  assert.ok(destructive.includes("needs.remove-auto-deploy.result == 'skipped'"));
  assert.ok(!destructive.includes("result == 'failure'"));
  assert.match(destructive, /--purge-due --application "\$APPLICATION_ID"/);
});

test('a successful restore returns through the same serialized list writer', () => {
  const restored = application.slice(application.indexOf('\n  restore-auto-deploy:'));
  assert.match(restored, /needs: decommission/);
  assert.ok(restored.includes("inputs.mode == 'restore' && needs.decommission.result == 'success'"));
  assert.match(restored, /uses: \.\/\.github\/workflows\/auto-deploy-enrollment.yml/);
  assert.match(restored, /operation: restore/);
  assert.match(writer, /--restore-auto-deploy/);
});

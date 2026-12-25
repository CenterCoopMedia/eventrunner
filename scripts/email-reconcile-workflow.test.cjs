'use strict';

// The email-reconcile workflow's log is public: it may never show an order's
// ID, a client site or its count, or any part of an unexpected answer.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');
const { load } = require('js-yaml');

const workflow = load(fs.readFileSync(path.join(__dirname, '..', '.github/workflows/email-reconcile.yml'), 'utf8'));
const [emails, siteErrors] = workflow.jobs.reconcile.steps;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'email-reconcile-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

/** Runs one step with stand-ins for curl and gh; `answer` is what the console returns. */
function runStep(step, answer, { status = 200, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'step-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(dir, 'answer'), typeof answer === 'string' ? answer : JSON.stringify(answer));
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/gh"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/bash
case "$*" in *audience=*) echo '{"value":"oidc-token"}'; exit 0 ;; esac
printf '%s\\n' "$*" > "$HOME/call"
out=
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; @-) cat > "$HOME/body" ;; esac; shift; done
cp "$HOME/answer" "$out"
printf ${status}
`, { mode: 0o755 });
  const result = spawnSync('bash', ['-c', step.run], {
    cwd: dir, encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`, HOME: dir, CONSOLE_PUBLIC_URL: 'https://console.example.org/', GITHUB_REPOSITORY: 'owner/repo',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'r', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.org/?v=1',
      GITHUB_STEP_SUMMARY: path.join(dir, 'summary'), DRY_RUN: 'false', START_FROM: '', CLOSES_SINCE: '', ...env,
    },
  });
  return { ...result, log: result.stdout + result.stderr, read: (name) => fs.readFileSync(path.join(dir, name), 'utf8') };
}

const orderMiss = (project, order) => ({
  errorId: `order-confirmation:${project}:${order}`, email: 'ticket order confirmation', record: `${project}/ticket_orders/${order}`, state: 'failed',
});
const reportMiss = { errorId: 'report-received:abc', email: 'report received', record: 'problem_report_receipts/abc', state: 'failed' };

const checkMiss = {
  errorId: 'order-check:event-c', email: 'ticket order confirmation check', record: 'event-c/orderEmailCheck', state: 'the site did not answer (HTTP 503)',
};

test('a miss on a client site is logged once, without the site, the order or how many', () => {
  const misses = [orderMiss('event-a', 'ord_one'), orderMiss('event-a', 'ord_two'), orderMiss('event-b', 'ord_three'), checkMiss, reportMiss];
  const run = runStep(emails, { misses, skipped: [], alerted: misses.map((m) => m.errorId), unsent: ['order-confirmation:event-a:ord_one'] });
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.log, /ord_|event-/);
  assert.deepEqual(run.log.split('\n').filter((line) => line.startsWith('::error::')).sort(), [
    '::error::order-check: missed, see the Console',
    '::error::order-confirmation: missed, see the Console',
    '::error::report-received:abc: report received email not accepted (failed)',
  ]);
});

test('a dry run does not log them either', () => {
  const misses = [orderMiss('event-a', 'ord_one'), orderMiss('event-b', 'ord_two'), checkMiss, reportMiss];
  const run = runStep(emails, { dryRun: true, since: 'x', misses, skipped: [], wouldAlert: misses.map((m) => m.errorId) }, { env: { DRY_RUN: 'true' } });
  assert.equal(run.status, 0, run.log);
  assert.doesNotMatch(run.log + run.read('summary'), /ord_|event-/);
  assert.match(run.log, /3 entries would alert/);
});

test('a refused email check logs only its status', () => {
  const run = runStep(emails, { error: 'event-a broke' }, { status: 503 });
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.log, /event-a/);
  assert.match(run.log, /\(HTTP 503\)/);
});

test('the console names the start of the read, and without it the run reads 30 days', () => {
  const clean = { misses: [], skipped: [], alerted: [], unsent: [] };
  const later = runStep(emails, clean, { env: { CLOSES_SINCE: '2026-12-25T11:50:00.123Z' } });
  assert.equal(later.status, 0, later.log);
  assert.match(later.read('gh'), /&since=2026-12-25T11:50:00Z&/);
  assert.equal(JSON.parse(later.read('reconcile.json')).closesSince, '2026-12-25T11:50:00.123Z');
  const all = runStep(emails, clean);
  const since = Date.parse(all.read('gh').match(/&since=([^&]+)&/)[1]);
  assert.ok(Math.abs(Date.now() - 30 * 86400000 - since) < 3 * 3600000);
  assert.equal(JSON.parse(all.read('reconcile.json')).closesSince, undefined);
});

test('a clean run stays green', () => {
  assert.equal(runStep(emails, { misses: [], skipped: [], alerted: [], unsent: [] }).status, 0);
});

test('the site error step logs one line and sends the site token in the body', () => {
  const run = runStep(siteErrors, { attention: true, checkedAt: '2026-12-23T22:00:00.000Z' });
  assert.equal(run.status, 0, run.log);
  assert.deepEqual(run.log.split('\n').filter((line) => line && !line.startsWith('::add-mask::')),
    ['site-errors attention=yes checked=2026-12-23T22:00:00.000Z']);
  assert.deepEqual(JSON.parse(run.read('body')), { siteErrorToken: 'oidc-token' });
  assert.match(run.read('call'), /https:\/\/console\.example\.org\/api\/siteErrors/);
  assert.match(runStep(siteErrors, { attention: false, checkedAt: '2026-12-23T22:00:00.000Z' }).log, /attention=no /);
});

test('the site error step fails without repeating an unexpected answer', () => {
  for (const [answer, options] of [
    [{ error: 'event-a broke' }, { status: 503 }], ['<html>event-a</html>', {}],
    [{ attention: 'event-a', checkedAt: '2026' }, {}], [{ attention: true, checkedAt: 'event-a' }, {}],
  ]) {
    const run = runStep(siteErrors, answer, options);
    assert.equal(run.status, 1);
    assert.doesNotMatch(run.log, /event-a/);
    assert.match(run.log, /::error::The console did not run the site error check/);
  }
});

test('the site error step runs after a failed email step', () => {
  assert.equal(siteErrors.if, '${{ !cancelled() }}');
});

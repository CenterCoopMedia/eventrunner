// The Pages deploy gets a second attempt when GitHub Pages answers slowly
// (#1970), and only the first attempt may fail without failing the job.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/pages.yml'), 'utf8');
const deployJob = workflow.slice(workflow.indexOf('\n  deploy:\n'));
// Each step, from its "- name:" line to the next one.
const steps = deployJob.split(/\n {6}- name: /).slice(1).map((step) => `name: ${step}`);
const PIN = /uses: (actions\/deploy-pages@[0-9a-f]{40}) # v[\d.]+/;

test('the deploy job tries the same artifact twice, and only the first attempt is soft', () => {
  assert.equal(steps.length, 3);
  const [first, note, again] = steps;

  assert.match(first, /^name: Deploy\n\s+id: deployment\n\s+continue-on-error: true\n/);
  const pin = first.match(PIN)?.[1];
  assert.ok(pin, 'the first attempt uses the pinned deploy-pages');

  // The second attempt runs only after a failed first one, with the same
  // pinned action, and its failure fails the job.
  assert.match(again, /\bid: again\n/);
  assert.match(again, /if: steps\.deployment\.outcome == 'failure'\n/);
  assert.equal(again.match(PIN)?.[1], pin);
  assert.doesNotMatch(again, /continue-on-error/);

  // A retried deploy is never silent.
  assert.match(note, /if: steps\.deployment\.outcome == 'failure'\n/);
  assert.match(note, /run: echo "::warning /);

  assert.match(deployJob, /url: \$\{\{ steps\.deployment\.outputs\.page_url \|\| steps\.again\.outputs\.page_url \}\}/);
  assert.equal((workflow.match(/continue-on-error/g) ?? []).length, 1);
});

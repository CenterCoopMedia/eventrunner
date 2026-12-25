'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { describeStripeAccount } = require('./stripeAccount.cjs');

test('Stripe\'s open requirements become the few groups that the page has words for', () => {
  const missing = (account) => describeStripeAccount({ charges_enabled: false, details_submitted: true, ...account }).missing;
  const due = (...fields) => missing({ requirements: { currently_due: fields } });
  assert.deepEqual(due('individual.verification.document'), ['identity']);
  assert.deepEqual(due('person_1Abc.verification.additional_document', 'person_1Abc.dob.day'), ['identity', 'person']);
  assert.deepEqual(due('representative.first_name', 'company.tax_id', 'business_profile.url'), ['person', 'organization']);
  assert.deepEqual(due('external_account', 'tos_acceptance.date'), ['bank', 'terms']);
  assert.deepEqual(due('documents.company_license.files', 'external_account'), ['bank', 'other']);
  assert.deepEqual(missing({ requirements: { past_due: ['external_account'], disabled_reason: 'requirements.past_due' } }), ['bank']);
  assert.deepEqual(missing({ details_submitted: false, requirements: { currently_due: ['external_account'] } }), ['setup']);
  assert.deepEqual(missing({ requirements: { pending_verification: ['company.tax_id'], disabled_reason: 'requirements.pending_verification' } }), ['review']);
  assert.deepEqual(missing({ requirements: { disabled_reason: 'under_review' } }), ['review']);
  assert.deepEqual(missing({ requirements: { currently_due: ['external_account'], disabled_reason: 'rejected.other' } }), ['refused']);
  for (const requirements of [undefined, null, {}, { disabled_reason: 'platform_paused' }]) assert.deepEqual(missing({ requirements }), []);
});

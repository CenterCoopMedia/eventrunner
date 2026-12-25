'use strict';

/**
 * What the Ticketing page says about the connected Stripe account: its name,
 * whether it can take payments, and what Stripe still wants before it can.
 * Stripe's field names (`person_x.dob.day`) become the few groups that the
 * page has words for. The account's id never leaves the server.
 */
const PERSON = '(individual|person_[^.]*|representative|owners|directors|executives|relationship)';
const GROUPS = [
  ['identity', new RegExp(`^${PERSON}\\.verification`)],
  ['person', new RegExp(`^${PERSON}(\\.(?!verification)|$)`)],
  ['organization', /^(business_|company)/],
  ['bank', /^external_account/],
  ['terms', /^tos_acceptance/],
];

function missingDetails({ details_submitted: submitted, requirements }) {
  const { disabled_reason: reason, currently_due: due, past_due: late, pending_verification: pending } = requirements || {};
  if (reason?.startsWith('rejected.')) return ['refused'];
  if (submitted === false) return ['setup'];
  const fields = [...(due || []), ...(late || [])];
  if (!fields.length) return pending?.length || reason === 'under_review' ? ['review'] : [];
  const groups = GROUPS.filter(([, pattern]) => fields.some((field) => pattern.test(field))).map(([name]) => name);
  return fields.every((field) => GROUPS.some(([, pattern]) => pattern.test(field))) ? groups : [...groups, 'other'];
}

/** @returns {{ chargesEnabled: boolean, name: string|null, missing: string[] }|null} null when Stripe's answer does not say */
function describeStripeAccount(account) {
  if (typeof account?.charges_enabled !== 'boolean') return null;
  return {
    chargesEnabled: account.charges_enabled,
    name: account.settings?.dashboard?.display_name || account.business_profile?.name || null,
    missing: account.charges_enabled ? [] : missingDetails(account),
  };
}

module.exports = { describeStripeAccount };

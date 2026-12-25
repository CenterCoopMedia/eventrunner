/** The words for what the server found missing (functions/src/ticketing/stripeAccount.cjs). */
const NEEDS = {
  identity: 'an identity document from the person responsible for the account',
  person: 'details about the person responsible for the account',
  organization: 'details about the organization',
  bank: 'a bank account for payouts',
  terms: 'agreement to Stripe’s terms',
  other: 'other details',
};
/** What is wrong, and the words around the link to the Stripe Dashboard. */
const STATES = {
  refused: ['Stripe does not accept this account.', 'Your', ' says why. To use another Stripe account, contact support.'],
  review: ['Stripe is checking the details of the account.', 'Your', ' says when it is done.'],
  setup: ['The account is not set up yet.', 'Finish it in your', '.'],
};
const list = new Intl.ListFormat('en', { type: 'conjunction' });

/** What Stripe still wants before this account can take payments, and where an Owner does it. */
export default function StripeMissing({ missing = [], isOperator }) {
  const needs = missing.map((name) => NEEDS[name]).filter(Boolean);
  const [what, before, after] = STATES[missing[0]]
    || (needs.length ? [`Stripe still needs ${list.format(needs)}.`, 'Add this in your', '.'] : ['', 'Your', ' says what is missing.']);
  if (!isOperator) return <>{what} An Owner can see this in the Stripe Dashboard.</>;
  return <>{what} {before} <a href="https://dashboard.stripe.com/" target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">Stripe Dashboard</a>{after}</>;
}

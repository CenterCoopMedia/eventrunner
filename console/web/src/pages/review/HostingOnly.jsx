import PageHeading from '../../PageHeading.jsx';
import { Link } from 'react-router';

/** What a reader who is not on the hosting team sees on a review page. */
export default function HostingOnly() {
  return (
    <section className="panel" aria-labelledby="hosting-only-title">
      <PageHeading id="hosting-only-title" tabIndex={-1}>This page is for the hosting team</PageHeading>
      <p><Link to="/">Go to your organizations</Link></p>
    </section>
  );
}

/** Shown to a person whose account may read the console and change nothing. The server refuses the changes. */
export function ViewOnlyLine() {
  return <p className="muted">Your account can view the console, but it cannot make changes.</p>;
}

/** True when the server refused because the reader is not an operator. */
export function isNotOperator(error) {
  return error?.code === 'not-operator';
}

/** Shown to a person whose account may read the console and change nothing. The server refuses the changes. */
export default function ViewOnlyLine() {
  return <p className="muted">Your account can view the console, but it cannot make changes.</p>;
}

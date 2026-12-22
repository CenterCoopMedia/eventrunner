// The word "Cancelled" after a session title that sits in running text or a
// short list: a talk in its block, a speaker's sessions, My sessions (#2274).
import { sessionCancelled } from 'shared/sessionCancelled';
import SessionState from './SessionState.jsx';

/** @param {{ session: { cancelled?: boolean } }} props */
export default function CancelledWord({ session }) {
  return sessionCancelled(session) ? <>{' '}<SessionState state="cancelled" /></> : null;
}

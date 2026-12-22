// A session's title as lists draw it. A cancelled session's title is struck
// through (#2274). The line only repeats the word "Cancelled", which every
// caller draws beside the title (SessionState). The session's own page keeps
// the title plain, because a line through a large heading is hard to read.
import { sessionCancelled } from 'shared/sessionCancelled';

/** @param {{ session: { title?: string, cancelled?: boolean } }} props */
export default function SessionTitle({ session }) {
  return sessionCancelled(session) ? <s>{session.title}</s> : <>{session.title}</>;
}

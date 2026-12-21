// The speaker record of the signed-in account, for the speaker pages.
//
// users/{uid}.speakerId names it. At a first verified sign-in the server is
// still linking the record (functions/src/speakers/accountLink.cjs), so an
// account with no speakerId is `pending` until that request answers. The
// answer names the record itself, so the page opens without waiting for the
// account listener. Every speaker endpoint checks ownership on the server.
import { useAuth } from '../contexts/AuthContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';

/** @returns {{ speakerId: string | null, pending: boolean }} */
export function useOwnSpeaker() {
  const { accountLinks } = useAuth();
  const { profile } = useProfile();
  if (profile?.speakerId) return { speakerId: profile.speakerId, pending: false };
  // Staff removed this speaker after the sign-in answer.
  const linked = accountLinks?.speakerId ?? null;
  const speakerId = linked && linked !== profile?.removedSpeakerId ? linked : null;
  return { speakerId, pending: accountLinks?.pending === true };
}
